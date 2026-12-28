import { Injectable } from '@nestjs/common';
import {
  type Prisma,
  StockLocation,
  StockMovementType,
} from '../../generated/cnc-client';
import { AuditService, type AuditActor } from '../audit/audit.service';
import { parseKitchenLines, type KitchenLine } from '../kitchen/kitchen-rules';
import { readKitchenMappings } from '../stock/kitchen-mapping.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { docketRef, parseDocketItems } from './docket-items';
import { kitchenReturn } from './kitchen-return-rules';

type Tx = Prisma.TransactionClient;

/** The docket revision just written. */
export interface RevisedDocket {
  orderId: string;
  orderNumber: string;
  revision: number;
  staffId: string | null;
}

/**
 * Puts kitchen stock back when an order is cancelled or a sent item is
 * voided (the founder's new fixes of 2026-12-28). Until then the kitchen's
 * entry stood until somebody corrected it by hand, and the stock stayed
 * used.
 *
 * `DocketsService.write` calls it for every revision after the first, in
 * the command's own transaction, so every way a docket loses a dish is
 * covered: `order.cancel`, a sent line lowered or removed and sent again,
 * and a web order's cancel, edit and refund. The approval is the command's
 * own: only a Manager or the Owner may cancel an order or lower a line the
 * kitchen has been sent.
 *
 * Locks: the command holds the order's row, then this takes the entry's row,
 * then the balances. `kitchen.save` takes them in the same order.
 */
@Injectable()
export class KitchenReturnsService {
  constructor(
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
  ) {}

  async forDocket(tx: Tx, docket: RevisedDocket): Promise<void> {
    const ref = docketRef(docket.orderNumber);
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "KitchenEntry" WHERE "docketRef" = ${ref} FOR UPDATE`;

    // Nothing recorded, so nothing was taken off stock.
    if (locked === undefined) return;

    const entry = await tx.kitchenEntry.findUniqueOrThrow({
      where: { id: locked.id },
      select: { id: true, orderId: true, revision: true, lines: true },
    });

    // An entry filed under another order's ref is the crosscheck's to flag.
    if (entry.orderId !== docket.orderId) return;

    const revisions = await tx.docket.findMany({
      where: {
        orderId: docket.orderId,
        revision: { gte: entry.revision, lte: docket.revision },
      },
      orderBy: { revision: 'asc' },
      select: { items: true },
    });
    const dishes = revisions.map((row) => parseDocketItems(row.items));
    const recipes = await readKitchenMappings(tx, [
      ...new Set(dishes.flat().map((item) => item.menuItemId)),
    ]);
    const before = parseKitchenLines(entry.lines);
    const change = kitchenReturn(before, dishes, recipes);

    if (change.returned.length === 0 && !change.current) return;

    await tx.kitchenEntry.update({
      where: { id: entry.id },
      data: {
        lines: change.lines.map((line) => ({ ...line })),
        ...(change.current ? { revision: docket.revision } : {}),
        // A correction open on another device now names a version that moved.
        version: { increment: 1 },
      },
      select: { id: true },
    });

    for (const line of change.returned) {
      await this.ledger.move(tx, {
        stockItemId: line.stockItemId,
        location: StockLocation.KITCHEN,
        qty: line.qty,
        type: StockMovementType.KITCHEN_RETURN,
        ref,
        staffId: docket.staffId,
      });
    }

    if (change.returned.length === 0) return;

    await this.audit.record(
      {
        actor: await this.actorOf(tx, docket.staffId),
        action: 'kitchen.return',
        ref,
        after: { stockReturned: await this.named(tx, change.returned) },
      },
      tx,
    );
  }

  private async actorOf(tx: Tx, staffId: string | null): Promise<AuditActor> {
    if (staffId === null) return { kind: 'SYSTEM', name: 'System' };

    const staff = await tx.staff.findUniqueOrThrow({
      where: { id: staffId },
      select: { id: true, name: true, role: true },
    });

    return { kind: 'STAFF', staff };
  }

  /** What went back, by name, for the history's sentence. */
  private async named(
    tx: Tx,
    lines: readonly KitchenLine[],
  ): Promise<{ item: string; qty: number }[]> {
    const items = await tx.stockItem.findMany({
      where: { id: { in: lines.map((line) => line.stockItemId) } },
      select: { id: true, name: true },
    });
    const names = new Map(items.map((item) => [item.id, item.name]));

    return lines.map((line) => ({
      item: names.get(line.stockItemId) ?? '',
      qty: line.qty,
    }));
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  StaffRole,
  StockCountStatus,
  StockLocation,
  StockMovementType,
} from '../../generated/cnc-client';
import { AuditService, staffActor } from '../audit/audit.service';
import type { StaffPrincipal } from '../auth/staff-principal';
import { isManager } from '../auth/staff-roles';
import {
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
} from '../common/dto/pagination.query';
import { decimalQty, roundQty, toQty } from '../common/stock-qty';
import {
  LIMITED_DECISIONS,
  MoneyControlService,
} from '../money-control/money-control.service';
import { CncPrismaService } from '../prisma/cnc-prisma.service';
import { claimVersion } from '../prisma/optimistic-version';
import { drawNumber } from '../prisma/sequences';
import type {
  AcceptStockCountRequest,
  StockCountRequest,
} from './dto/stock.request';
import type {
  StockCountPageResponse,
  StockCountReportRowResponse,
  StockCountResponse,
  StockCountsQuery,
} from './dto/stock.response';
import { StockLedgerService } from './stock-ledger.service';
import { locationHolds } from './stock-locations';
import {
  COUNT_ACCEPTED_MESSAGE,
  COUNT_ROLE_MESSAGE,
  countOutdatedMessage,
  LOCATION_ITEM_MESSAGE,
  STOCK_COUNT_NOT_FOUND_MESSAGE,
  STOCK_ITEM_NOT_FOUND_MESSAGE,
} from './stock-messages';
import { stockValueAtKobo } from './stock-value';

type Tx = Prisma.TransactionClient;

/** The columns a count is answered from, its lines in the order counted. */
const COUNT_COLUMNS = {
  id: true,
  number: true,
  location: true,
  status: true,
  note: true,
  createdAt: true,
  acceptedAt: true,
  version: true,
  createdBy: { select: { name: true } },
  acceptedBy: { select: { name: true } },
  lines: {
    orderBy: { position: Prisma.SortOrder.asc },
    select: {
      stockItemId: true,
      name: true,
      measure: true,
      recorded: true,
      counted: true,
    },
  },
} satisfies Prisma.StockCountSelect;

type CountRow = Prisma.StockCountGetPayload<{ select: typeof COUNT_COLUMNS }>;

const differenceOf = (line: {
  recorded: Prisma.Decimal;
  counted: Prisma.Decimal;
}): number => roundQty(toQty(line.counted) - toQty(line.recorded));

/**
 * Stock counts (`stock.count`, plan §7.6), as the founder's new fixes of
 * 2026-12-29 changed them: **saving a count moves no stock**. It keeps each
 * item with what the system held at that moment and what was counted, for
 * the summary, the print and the export. A manager's Accept Changes applies
 * the differences through the ledger, once, and locks the count.
 *
 * - The Storekeeper counts the Store and managers count anywhere. Only a
 *   manager accepts: a Storekeeper counts blind (the founder's new fixes of
 *   2026-12-28), and accepting is a decision on differences they are not
 *   shown.
 * - Accepting writes the **difference** found when the count was saved, not
 *   the counted figure: goods sold or issued since then have left the shelf
 *   too, so the difference is still what is missing.
 * - A count is refused once one of its differences has been put right some
 *   other way (another count accepted, or a balance corrected): applying it
 *   would correct the same shortage twice.
 */
@Injectable()
export class StockCountsService {
  constructor(
    private readonly prisma: CncPrismaService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
    private readonly money: MoneyControlService,
  ) {}

  /**
   * Checked before the idempotency service runs, as Correct Balance's Owner
   * rule is.
   */
  assertMayCount(actor: StaffPrincipal, location: StockLocation): void {
    const storekeeperAtStore =
      actor.role === StaffRole.STOREKEEPER && location === StockLocation.STORE;

    if (!isManager(actor.role) && !storekeeperAtStore) {
      throw new ForbiddenException(COUNT_ROLE_MESSAGE);
    }
  }

  /**
   * `stock.count` (Save Count). Runs inside the idempotency service's
   * transaction, so a retry after a lost response saves one count. The
   * balances are locked while they are read, so the recorded figures are of
   * one moment.
   */
  async save(
    tx: Tx,
    actor: StaffPrincipal,
    request: StockCountRequest,
    ipAddress: string,
  ): Promise<StockCountResponse> {
    this.assertMayCount(actor, request.location);

    const ids = request.counts.map((line) => line.stockItemId);
    const items = await tx.stockItem.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, kind: true, unit: true, pack: true },
    });
    const byId = new Map(items.map((item) => [item.id, item]));

    const counted = request.counts.map((line) => {
      const item = byId.get(line.stockItemId);

      if (item === undefined) {
        throw new NotFoundException(STOCK_ITEM_NOT_FOUND_MESSAGE);
      }

      if (!locationHolds(item.kind, request.location)) {
        throw new BadRequestException(LOCATION_ITEM_MESSAGE);
      }

      return { item, counted: line.counted };
    });

    const recorded = await this.ledger.lockBalances(tx, ids, request.location);

    const row = await tx.stockCount.create({
      data: {
        number: await drawNumber(tx, 'stockCount'),
        location: request.location,
        note: request.reason ?? '',
        createdById: actor.id,
        lines: {
          create: counted.map((line, position) => ({
            position,
            stockItemId: line.item.id,
            name: line.item.name,
            measure:
              request.location === StockLocation.STORE
                ? line.item.pack
                : line.item.unit,
            recorded: decimalQty(recorded.get(line.item.id) ?? 0),
            counted: decimalQty(line.counted),
          })),
        },
      },
      select: COUNT_COLUMNS,
    });

    await this.audit.record(
      {
        actor: staffActor(actor),
        action: 'stock.count',
        ref: row.number,
        after: {
          location: row.location,
          items: row.lines.length,
          changes: this.changesOf(row),
        },
        reason: request.reason ?? null,
        ipAddress,
      },
      tx,
    );

    return this.answer(row, actor);
  }

  /**
   * `stock.count.accept` (Accept Changes): the count's differences become
   * Stock Count movements under its number, and the count is locked.
   *
   * **Q28's default:** the differences are valued as waste is valued
   * (`stockValueAtKobo`) and checked like a money decision: above the Owner
   * Approval Limit only the Owner may accept them, and the value counts
   * toward the Daily Approval Limit. A count with no difference decides
   * nothing and is never limited. A Store count is in packs, so its
   * difference is valued per pack (Q25), as a Store write-off is.
   *
   * No Idempotency-Key: a retry names the version the first attempt moved
   * and is refused as stale.
   */
  async accept(
    actor: StaffPrincipal,
    id: string,
    request: AcceptStockCountRequest,
    ipAddress: string,
  ): Promise<StockCountResponse> {
    return this.prisma.$transaction(async (tx) => {
      await claimVersion(tx, {
        table: 'StockCount',
        id,
        version: request.version,
        notFound: STOCK_COUNT_NOT_FOUND_MESSAGE,
      });

      const count = await tx.stockCount.findUniqueOrThrow({
        where: { id },
        select: COUNT_COLUMNS,
      });

      if (count.status !== StockCountStatus.WAITING) {
        throw new ConflictException(COUNT_ACCEPTED_MESSAGE);
      }

      const changed = count.lines
        .map((line) => ({ ...line, difference: differenceOf(line) }))
        .filter((line) => line.difference !== 0);

      const held = await this.ledger.lockBalances(
        tx,
        changed.map((line) => line.stockItemId),
        count.location,
      );

      await this.assertCurrent(tx, count, changed, held);

      const items = await tx.stockItem.findMany({
        where: { id: { in: changed.map((line) => line.stockItemId) } },
        select: { id: true, kind: true, factor: true, menuItemId: true },
      });
      const byId = new Map(items.map((item) => [item.id, item]));
      let valueKobo = 0;

      for (const line of changed) {
        const item = byId.get(line.stockItemId);

        // The line's foreign key keeps its item.
        if (item === undefined) continue;

        // The Store counts packs; the Kitchen and the Bar count units.
        // `stockValueAtKobo` values each as its location holds it, as a
        // write-off of the same goods is valued (Q25).
        valueKobo += await stockValueAtKobo(
          tx,
          item,
          count.location,
          line.difference,
        );
      }

      if (changed.length > 0) {
        await this.money.withinLimit(tx, actor, {
          amountKobo: valueKobo,
          what: LIMITED_DECISIONS.stockCount,
          count: true,
          action: 'stock.count',
          ref: count.number,
        });
      }

      for (const line of changed) {
        await this.ledger.move(tx, {
          stockItemId: line.stockItemId,
          location: count.location,
          qty: line.difference,
          type: StockMovementType.STOCK_COUNT,
          ref: count.number,
          staffId: actor.id,
        });
      }

      const accepted = await tx.stockCount.update({
        where: { id },
        data: {
          status: StockCountStatus.ACCEPTED,
          acceptedAt: new Date(),
          acceptedById: actor.id,
        },
        select: COUNT_COLUMNS,
      });

      await this.audit.record(
        {
          actor: staffActor(actor),
          action: 'stock.count.accept',
          ref: count.number,
          before: { status: count.status },
          after: {
            status: accepted.status,
            location: count.location,
            changes: this.changesOf(count),
          },
          ipAddress,
        },
        tx,
      );

      return this.answer(accepted, actor);
    });
  }

  /**
   * Refuse a count whose differences no longer hold: an item counted again
   * and accepted, or its balance corrected, since this count was saved; or
   * more has left since than the difference leaves room for.
   */
  private async assertCurrent(
    tx: Tx,
    count: CountRow,
    changed: readonly {
      stockItemId: string;
      name: string;
      difference: number;
    }[],
    held: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (changed.length === 0) return;

    const corrected = await tx.stockMovement.findFirst({
      where: {
        stockItemId: { in: changed.map((line) => line.stockItemId) },
        location: count.location,
        type: {
          in: [
            StockMovementType.STOCK_COUNT,
            StockMovementType.ADMIN_ADJUSTMENT,
          ],
        },
        createdAt: { gt: count.createdAt },
      },
      orderBy: { createdAt: 'desc' },
      select: { stockItem: { select: { name: true } } },
    });

    if (corrected !== null) {
      throw new ConflictException(
        countOutdatedMessage(corrected.stockItem.name),
      );
    }

    const short = changed.find(
      (line) =>
        line.difference < 0 &&
        roundQty((held.get(line.stockItemId) ?? 0) + line.difference) < 0,
    );

    if (short !== undefined) {
      throw new ConflictException(countOutdatedMessage(short.name));
    }
  }

  /** `GET /staff/stock/counts`: newest first; a Storekeeper reads the Store's. */
  async list(
    actor: StaffPrincipal,
    query: StockCountsQuery,
  ): Promise<StockCountPageResponse> {
    const page = query.page ?? DEFAULT_PAGE;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const location = isManager(actor.role)
      ? query.location
      : StockLocation.STORE;
    const where: Prisma.StockCountWhereInput = {
      ...(location ? { location } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const rows = await this.prisma.stockCount.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: COUNT_COLUMNS,
    });
    const total = await this.prisma.stockCount.count({ where });

    return {
      data: rows.map((row) => {
        const { lines, ...count } = this.answer(row, actor);

        return {
          ...count,
          items: lines.length,
          differences: isManager(actor.role)
            ? lines.filter((line) => line.difference !== 0).length
            : null,
        };
      }),
      page,
      pageSize,
      total,
    };
  }

  /** `GET /staff/stock/counts/:id`. */
  async read(actor: StaffPrincipal, id: string): Promise<StockCountResponse> {
    const row = await this.prisma.stockCount.findUnique({
      where: { id },
      select: COUNT_COLUMNS,
    });

    if (
      row === null ||
      (!isManager(actor.role) && row.location !== StockLocation.STORE)
    ) {
      throw new NotFoundException(STOCK_COUNT_NOT_FOUND_MESSAGE);
    }

    return this.answer(row, actor);
  }

  /** Reports → Stock Counts: every item counted in the range, newest count first. */
  async reportPage(
    savedIn: { start: Date; end: Date },
    page: number,
    pageSize: number,
  ): Promise<{ data: StockCountReportRowResponse[]; total: number }> {
    const where: Prisma.StockCountLineWhereInput = {
      stockCount: { createdAt: { gte: savedIn.start, lt: savedIn.end } },
    };

    const rows = await this.prisma.stockCountLine.findMany({
      where,
      orderBy: [
        { stockCount: { createdAt: 'desc' } },
        { stockCountId: 'desc' },
        { position: 'asc' },
      ],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        name: true,
        measure: true,
        recorded: true,
        counted: true,
        stockCount: {
          select: {
            number: true,
            location: true,
            status: true,
            createdAt: true,
            createdBy: { select: { name: true } },
          },
        },
      },
    });
    const total = await this.prisma.stockCountLine.count({ where });

    return {
      data: rows.map((row) => ({
        number: row.stockCount.number,
        at: row.stockCount.createdAt.toISOString(),
        location: row.stockCount.location,
        status: row.stockCount.status,
        staffName: row.stockCount.createdBy.name,
        name: row.name,
        measure: row.measure,
        recorded: toQty(row.recorded),
        counted: toQty(row.counted),
        difference: differenceOf(row),
      })),
      total,
    };
  }

  /** What the history shows of a count: the items that differed. */
  private changesOf(row: CountRow) {
    return row.lines
      .filter((line) => differenceOf(line) !== 0)
      .map((line) => ({
        item: line.name,
        recorded: toQty(line.recorded),
        counted: toQty(line.counted),
        difference: differenceOf(line),
      }));
  }

  /**
   * What was recorded, and so what differed, is for the Manager and the
   * Owner (the founder's new fixes of 2026-12-28): a Storekeeper counts
   * blind and is not told what the count found either.
   */
  private answer(row: CountRow, actor: StaffPrincipal): StockCountResponse {
    const shown = isManager(actor.role);

    return {
      id: row.id,
      number: row.number,
      location: row.location,
      status: row.status,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
      createdByName: row.createdBy.name,
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      acceptedByName: row.acceptedBy?.name ?? null,
      version: row.version,
      lines: row.lines.map((line) => ({
        stockItemId: line.stockItemId,
        name: line.name,
        measure: line.measure,
        recorded: shown ? toQty(line.recorded) : null,
        counted: toQty(line.counted),
        difference: shown ? differenceOf(line) : null,
      })),
    };
  }
}

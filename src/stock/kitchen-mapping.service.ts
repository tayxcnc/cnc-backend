import { BadRequestException, Injectable } from '@nestjs/common';
import { Department, type Prisma, StockKind } from '../../generated/cnc-client';
import { AuditService, staffActor } from '../audit/audit.service';
import type { StaffPrincipal } from '../auth/staff-principal';
import {
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  type PaginationQuery,
} from '../common/dto/pagination.query';
import { decimalQty, toQty } from '../common/stock-qty';
import { CncPrismaService } from '../prisma/cnc-prisma.service';
import {
  type KitchenMappingLineResponse,
  type KitchenMappingPageResponse,
  type KitchenMappingResponse,
  mappingOption,
  type SaveKitchenMappingRequest,
} from './dto/kitchen-mapping.dto';
import {
  MAPPING_FOOD_MESSAGE,
  MAPPING_OPTION_MESSAGE,
  MAPPING_PORTION_MESSAGE,
} from './stock-messages';

type Tx = Prisma.TransactionClient;
type Reader = Pick<Tx, 'kitchenMapping' | 'stockItem'>;

/** A dish a recipe may be written for, as a save locks and reads it. */
export interface RecipeDishRow {
  id: string;
  slug: string;
  name: string;
  choiceOptions: string[];
}

/** One recipe line to store; `option` is `''` for every serving. */
export interface NewRecipeLine {
  stockItemId: string;
  option: string;
  qty: number;
}

/**
 * The recipes of some dishes, by menu item id: the lines every serving uses
 * first, then each option's, by creation then id. Two plain queries awaited in turn
 * (see `readMenuItems`), so it runs inside a transaction too: the staff
 * shell's reference read, the kitchen's entries, the crosscheck (C4-6) and
 * the stock a cancellation returns read the recipes through it.
 */
export async function readKitchenMappings(
  client: Reader,
  menuItemIds?: readonly string[],
): Promise<Map<string, KitchenMappingLineResponse[]>> {
  const rows = await client.kitchenMapping.findMany({
    where: menuItemIds ? { menuItemId: { in: [...menuItemIds] } } : {},
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { menuItemId: true, stockItemId: true, option: true, qty: true },
  });

  if (rows.length === 0) return new Map();

  const items = await client.stockItem.findMany({
    where: { id: { in: [...new Set(rows.map((row) => row.stockItemId))] } },
    select: { id: true, name: true },
  });
  const names = new Map(items.map((item) => [item.id, item.name]));
  const byMenuItem = new Map<string, KitchenMappingLineResponse[]>();

  const shared = rows.filter((row) => row.option === '');
  const optional = rows.filter((row) => row.option !== '');

  for (const row of [...shared, ...optional]) {
    const lines = byMenuItem.get(row.menuItemId) ?? [];

    lines.push({
      stockItemId: row.stockItemId,
      stockItemName: names.get(row.stockItemId) ?? '',
      option: row.option,
      qty: toQty(row.qty),
    });
    byMenuItem.set(row.menuItemId, lines);
  }

  return byMenuItem;
}

/** What an audit row records of a rule: each portion by name. */
function auditLines(lines: KitchenMappingLineResponse[]) {
  return {
    lines: lines.map((line) => ({
      item: line.stockItemName,
      qty: line.qty,
      ...(line.option === '' ? {} : { option: line.option }),
    })),
  };
}

/**
 * Settings → Recipes ("Kitchen Comparison Rules" until the founder's fixes
 * of 2026-12-18; plan §5.4; card C4-2): the demo's
 * `mapping.save`, managers only. A rule names the Kitchen portions one
 * Restaurant dish is expected to use, some of them for one option only (the
 * founder's new fixes of 2026-12-28); the kitchen's form fills them in and
 * the crosscheck (C4-6) compares the kitchen's entries with them. Saving a
 * rule moves no stock.
 */
@Injectable()
export class KitchenMappingService {
  constructor(
    private readonly prisma: CncPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** `GET /staff/kitchen-mappings`: the dishes that have a rule, by name. */
  async list(query: PaginationQuery): Promise<KitchenMappingPageResponse> {
    const page = query.page ?? DEFAULT_PAGE;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const where: Prisma.MenuItemWhereInput = { kitchenMappings: { some: {} } };

    const dishes = await this.prisma.menuItem.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, slug: true, name: true },
    });
    const total = await this.prisma.menuItem.count({ where });
    const rules = await readKitchenMappings(
      this.prisma,
      dishes.map((dish) => dish.id),
    );

    return {
      data: dishes.map((dish) => ({
        menuItemId: dish.id,
        menuItemSlug: dish.slug,
        menuItemName: dish.name,
        lines: rules.get(dish.id) ?? [],
      })),
      page,
      pageSize,
      total,
    };
  }

  /**
   * `mapping.save`: replace a Restaurant dish's or a made drink's whole
   * rule.
   *
   * The dish's row is locked first (`FOR UPDATE`), so two managers saving
   * the same dish's rule run one after the other and the second replaces
   * the first whole, never interleaving their portions. The rule carries no
   * `version`: A8 does not list it, and a rule is replaced, not edited.
   */
  async save(
    actor: StaffPrincipal,
    menuItemId: string,
    request: SaveKitchenMappingRequest,
    ipAddress: string,
  ): Promise<KitchenMappingResponse> {
    return this.prisma.$transaction(async (tx) => {
      const dish = await this.lockDish(tx, menuItemId);

      if (dish === null) throw new BadRequestException(MAPPING_FOOD_MESSAGE);

      const ids = request.lines.map((line) => line.stockItemId);
      const portions = await tx.stockItem.findMany({
        where: { id: { in: ids } },
        select: { id: true, kind: true },
      });
      const kinds = new Map(portions.map((item) => [item.id, item.kind]));

      for (const id of ids) {
        if (kinds.get(id) !== StockKind.KITCHEN) {
          throw new BadRequestException(MAPPING_PORTION_MESSAGE);
        }
      }

      const lines = request.lines.map((line): NewRecipeLine => {
        const option = mappingOption(line.option);

        if (
          typeof option !== 'string' ||
          (option !== '' && !dish.choiceOptions.includes(option))
        ) {
          throw new BadRequestException(MAPPING_OPTION_MESSAGE);
        }

        return { stockItemId: line.stockItemId, option, qty: line.qty };
      });

      return {
        menuItemId: dish.id,
        menuItemSlug: dish.slug,
        menuItemName: dish.name,
        lines: await this.replace(tx, actor, dish, lines, ipAddress),
      };
    });
  }

  /**
   * A food item, or a made drink, whose ingredients the kitchen records
   * against its docket (the founder's correction #2 of 2026-12-10), with
   * its row locked; null for anything else.
   */
  async lockDish(tx: Tx, menuItemId: string): Promise<RecipeDishRow | null> {
    const [dish] = await tx.$queryRaw<
      (RecipeDishRow & { department: Department; made: boolean })[]
    >`
      SELECT "id", "slug", "name", "choiceOptions", "department", "made"
        FROM "MenuItem"
       WHERE "id" = ${menuItemId}
         FOR UPDATE`;

    if (
      dish === undefined ||
      (dish.department !== Department.RESTAURANT && !dish.made)
    ) {
      return null;
    }

    return {
      id: dish.id,
      slug: dish.slug,
      name: dish.name,
      choiceOptions: dish.choiceOptions,
    };
  }

  /** Replace a locked dish's recipe with checked lines, and audit it. */
  async replace(
    tx: Tx,
    actor: StaffPrincipal,
    dish: RecipeDishRow,
    lines: readonly NewRecipeLine[],
    ipAddress: string,
    reason?: string,
  ): Promise<KitchenMappingLineResponse[]> {
    const before = (await readKitchenMappings(tx, [dish.id])).get(dish.id);

    await tx.kitchenMapping.deleteMany({ where: { menuItemId: dish.id } });
    await tx.kitchenMapping.createMany({
      data: lines.map((line) => ({
        menuItemId: dish.id,
        stockItemId: line.stockItemId,
        option: line.option,
        qty: decimalQty(line.qty),
      })),
    });

    const after = (await readKitchenMappings(tx, [dish.id])).get(dish.id) ?? [];

    await this.audit.record(
      {
        actor: staffActor(actor),
        action: 'mapping.save',
        ref: dish.slug,
        before: auditLines(before ?? []),
        after: auditLines(after),
        reason: reason ?? null,
        ipAddress,
      },
      tx,
    );

    return after;
  }
}

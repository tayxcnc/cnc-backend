import {
  Department,
  type Prisma,
  Prisma as PrismaSql,
} from '../../generated/cnc-client';

/**
 * Made drinks (the founder's correction #2 of 2026-12-10): a juice or an
 * Affogato the kitchen makes. It stays a Bar sale, but:
 *
 * - **it goes on a kitchen docket**, like food, so the kitchen can record
 *   the ingredients it used from Kitchen stock against the docket's number
 *   and the crosscheck compares them with the drink's comparison rules;
 * - **it takes nothing from the Bar**: its paired Bar stock item never
 *   moves (no Bar sale, reversal or web sale) and is left out of the Bar's
 *   stock reads (balances, low stock, the checkout's short-drink check).
 *
 * A bought drink (a Coke) is unchanged: no docket, and its Bar stock moves.
 * `MenuItem.made` marks the drink once; a CHECK allows it on Bar items only.
 */

type MenuReader = Pick<Prisma.TransactionClient, 'menuItem'>;

/** The made drinks among `menuItemIds`. */
export async function madeDrinkIds(
  client: MenuReader,
  menuItemIds: Iterable<string>,
): Promise<Set<string>> {
  const ids = [...new Set(menuItemIds)];

  if (ids.length === 0) return new Set();

  const rows = await client.menuItem.findMany({
    where: { id: { in: ids }, made: true },
    select: { id: true },
  });

  return new Set(rows.map((row) => row.id));
}

/**
 * Whether a line goes on a kitchen docket: every Restaurant line, and a Bar
 * line of a made drink.
 */
export function goesOnDocket(
  line: { department: Department; menuItemId: string },
  made: ReadonlySet<string>,
): boolean {
  return line.department === Department.RESTAURANT || made.has(line.menuItemId);
}

/**
 * Whether a line's drink leaves the Bar's stock: a Bar line of a drink
 * that is not made.
 */
export function movesBarStock(
  line: { department: Department; menuItemId: string },
  made: ReadonlySet<string>,
): boolean {
  return line.department === Department.BAR && !made.has(line.menuItemId);
}

/**
 * A Prisma filter for stock items that are not the paired stock of a made
 * drink: the Bar's stock reads leave those out. A Kitchen item (no menu
 * item) passes.
 */
export const NOT_MADE_DRINK_STOCK = {
  NOT: { menuItem: { is: { made: true } } },
} satisfies Prisma.StockItemWhereInput;

/**
 * The same filter in raw SQL, over a `"StockItem"` aliased `s`: the low
 * stock reads (the bell and the overview) are raw queries.
 */
export const NOT_MADE_DRINK_STOCK_SQL = PrismaSql.sql`NOT EXISTS (
  SELECT 1 FROM "MenuItem" made
   WHERE made."id" = s."menuItemId" AND made."made")`;

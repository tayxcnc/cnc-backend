import { roundQty } from '../common/stock-qty';
import type { KitchenLine } from '../kitchen/kitchen-rules';
import {
  expectedPortions,
  type RecipeDish,
  type RecipeLine,
} from '../stock/recipe-rules';

/**
 * What a kitchen entry becomes when its docket changes under it (the
 * founder's new fixes of 2026-12-28: a cancelled or voided item puts its
 * stock back). Pure, so the rule is tested without a database.
 */
export interface KitchenReturn {
  /** The entry's lines after the return. */
  lines: KitchenLine[];
  /** What goes back to the Kitchen, in stock item id order; may be empty. */
  returned: KitchenLine[];
  /**
   * True when what the entry now holds covers the whole of the newest
   * docket, so the entry follows it. False when the docket also asks for
   * something the kitchen has not recorded, or a dish with no recipe
   * changed: the entry keeps its revision and stays flagged for the kitchen.
   */
  current: boolean;
}

/** The portions of dishes with no recipe, by dish and option. */
function unmappedKey(dishes: readonly RecipeDish[]): string {
  const totals = new Map<string, number>();

  for (const dish of dishes) {
    const key = JSON.stringify([dish.menuItemId, dish.option ?? '']);
    totals.set(key, (totals.get(key) ?? 0) + dish.qty);
  }

  return JSON.stringify([...totals].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * - `lines`: what the kitchen's entry holds now.
 * - `dockets`: the dishes of every docket revision from the one the entry
 *   was recorded against to the newest, oldest first. At least one.
 * - `recipes`: the dishes' recipes, by menu item id.
 *
 * A docket with nothing on it (a cancelled order) returns everything the
 * entry holds. Otherwise the recipe amount of the dishes taken off goes
 * back, never more than the entry holds, so an extra portion the kitchen
 * recorded for a dish still on the bill stays used.
 *
 * What is still covered is the least each item was expected at in any of
 * those revisions. A dish added and then taken off again before the kitchen
 * recorded it therefore returns nothing, and a second change never returns
 * what the first already did.
 */
export function kitchenReturn(
  lines: readonly KitchenLine[],
  dockets: readonly (readonly RecipeDish[])[],
  recipes: ReadonlyMap<string, readonly RecipeLine[]>,
): KitchenReturn {
  const latest = dockets[dockets.length - 1];

  if (latest === undefined) {
    throw new Error('A kitchen return needs the docket it was recorded for.');
  }

  const byId = (a: KitchenLine, b: KitchenLine) =>
    a.stockItemId < b.stockItemId ? -1 : 1;

  if (latest.length === 0) {
    return {
      lines: [],
      returned: lines.map((line) => ({ ...line })).sort(byId),
      current: true,
    };
  }

  const expected = dockets.map((dishes) => expectedPortions(dishes, recipes));
  const now = expected[expected.length - 1];
  const least = (upTo: number, stockItemId: string) =>
    Math.min(
      ...expected
        .slice(0, upTo)
        .map(({ portions }) => portions.get(stockItemId) ?? 0),
    );

  const returned: KitchenLine[] = [];
  const kept: KitchenLine[] = [];

  for (const line of lines) {
    // With one revision there is nothing before it to compare with.
    const before = least(Math.max(1, expected.length - 1), line.stockItemId);
    const after = least(expected.length, line.stockItemId);
    const back = roundQty(Math.min(line.qty, Math.max(0, before - after)));
    const left = roundQty(line.qty - back);

    if (back > 0) returned.push({ stockItemId: line.stockItemId, qty: back });
    if (left > 0) kept.push({ stockItemId: line.stockItemId, qty: left });
  }

  const covered = [...now.portions].every(
    ([stockItemId, qty]) => least(expected.length, stockItemId) === qty,
  );

  return {
    lines: kept,
    returned: returned.sort(byId),
    current:
      covered &&
      unmappedKey(expected[0].unmapped) === unmappedKey(now.unmapped),
  };
}

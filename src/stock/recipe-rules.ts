import { roundQty } from '../common/stock-qty';

/**
 * How a recipe is read for one line of a docket (the founder's new fixes of
 * 2026-12-28, "the recipe follows the option chosen"). Pure, so the
 * kitchen's form, its flags, the Kitchen Crosscheck and the stock a
 * cancellation returns all expect the same amounts.
 */

/** One line of a recipe: a kitchen item and how much of it a serving uses. */
export interface RecipeLine {
  stockItemId: string;
  qty: number;
  /** `''` (or missing): every serving uses it; otherwise that option only. */
  option?: string;
}

/** A dish on a docket, as a recipe is applied to it. */
export interface RecipeDish {
  menuItemId: string;
  /** The option the guest chose; `''` when the dish has no choice. */
  option?: string;
  qty: number;
}

/**
 * The lines a dish served with `option` uses: the ones every serving uses,
 * then the option's own. Undefined when the recipe says nothing about it (no
 * recipe, or lines for other options only), which is flagged, never passed.
 */
export function recipeLinesFor(
  recipe: readonly RecipeLine[] | undefined,
  option: string | undefined,
): readonly RecipeLine[] | undefined {
  const lines = recipe?.filter(
    (line) => !line.option || line.option === (option ?? ''),
  );

  return lines === undefined || lines.length === 0 ? undefined : lines;
}

/** What a docket's dishes should use, by stock item, and those with no recipe. */
export interface ExpectedPortions<Dish> {
  portions: Map<string, number>;
  unmapped: Dish[];
}

/**
 * Each dish's recipe lines × its quantity, summed per stock item, in the
 * order the items are met. Stock takes decimals, so every sum is rounded to
 * three places.
 */
export function expectedPortions<Dish extends RecipeDish>(
  dishes: readonly Dish[],
  recipes: ReadonlyMap<string, readonly RecipeLine[]>,
): ExpectedPortions<Dish> {
  const portions = new Map<string, number>();
  const unmapped: Dish[] = [];

  for (const dish of dishes) {
    const lines = recipeLinesFor(recipes.get(dish.menuItemId), dish.option);

    if (lines === undefined) {
      unmapped.push(dish);
      continue;
    }

    for (const line of lines) {
      portions.set(
        line.stockItemId,
        roundQty((portions.get(line.stockItemId) ?? 0) + line.qty * dish.qty),
      );
    }
  }

  return { portions, unmapped };
}

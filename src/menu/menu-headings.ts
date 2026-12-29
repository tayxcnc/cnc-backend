/**
 * A customer category's dishes with the ones under one heading together, the
 * headings in the order they are first met and each one's dishes in the order
 * given. The website starts a heading wherever it changes, so a drink added
 * later (it sorts last in Drinks) would otherwise repeat its heading at the
 * foot of the list. Dishes with no heading keep together too.
 */
export function underHeadings<Dish extends { group: string | null }>(
  dishes: readonly Dish[],
): Dish[] {
  const headings = new Map<string | null, Dish[]>();

  for (const dish of dishes) {
    const together = headings.get(dish.group);

    if (together === undefined) headings.set(dish.group, [dish]);
    else together.push(dish);
  }

  return [...headings.values()].flat();
}

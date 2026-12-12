import { Prisma } from '../../generated/cnc-client';

/**
 * Stock quantities with decimals (the founder's correction #3 of
 * 2026-12-10): every stock quantity, at every location, takes up to three
 * decimal places, so 2.5 kg, 0.25 of a bag and 1.125 litres are all one
 * figure. The columns are `numeric(14, 3)`; this module is the one place a
 * quantity crosses between them and JavaScript.
 *
 * - **Prisma returns a `Decimal`**, and a raw `numeric` column comes back as
 *   one too: `toQty` turns either into a plain number for the wire.
 * - **JavaScript sums drift** (0.1 + 0.2 is not 0.3), so every sum or
 *   product of quantities goes through `roundQty` before it is compared,
 *   stored or answered.
 * - **SQL is given a `Decimal`, never a float** (`decimalQty`): a float
 *   parameter would make `"qty" + $1 >= 0` a floating-point comparison, and
 *   the last 0.3 of an item could be refused as 0.3 less a rounding error.
 */

/** Decimal places a stock quantity keeps. */
export const QTY_PLACES = 3;

/**
 * The largest stock quantity a request may carry: far above any real
 * figure, and inside `numeric(14, 3)` even when multiplied by a pack's
 * conversion and summed.
 */
export const QTY_MAX = 99_999_999;

const SCALE = 10 ** QTY_PLACES;

/** A number rounded to three decimal places (and never -0). */
export function roundQty(value: number): number {
  const rounded = Math.round(value * SCALE) / SCALE;

  return rounded === 0 ? 0 : rounded;
}

/** A stored quantity (a `Decimal`, a raw `numeric`, or null) as a number. */
export function toQty(
  value: Prisma.Decimal | number | string | bigint | null | undefined,
): number {
  if (value === null || value === undefined) return 0;

  return roundQty(Number(value));
}

/** A quantity as SQL should receive it: an exact decimal. */
export function decimalQty(value: number): Prisma.Decimal {
  return new Prisma.Decimal(roundQty(value).toFixed(QTY_PLACES));
}

/** True for a finite number with no more than three decimal places. */
export function hasQtyPlaces(value: number): boolean {
  return (
    Number.isFinite(value) &&
    Math.abs(value * SCALE - Math.round(value * SCALE)) < 1e-6
  );
}

/**
 * A request's stock quantity: a number of `min` or more, no more than
 * three decimal places, and not above `QTY_MAX`. `min` is 0 for a count;
 * for a quantity that must be above zero, `positive` refuses zero itself.
 */
export function isStockQty(
  value: unknown,
  { positive }: { positive: boolean },
): value is number {
  return (
    typeof value === 'number' &&
    hasQtyPlaces(value) &&
    (positive ? value > 0 : value >= 0) &&
    value <= QTY_MAX
  );
}

/** A quantity as a sentence shows it: `2.5`, `12`, `0.125`. */
export function formatQty(value: number): string {
  return String(roundQty(value));
}

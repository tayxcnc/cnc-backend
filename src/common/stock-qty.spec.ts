import { Prisma } from '../../generated/cnc-client';
import {
  decimalQty,
  formatQty,
  hasQtyPlaces,
  isStockQty,
  QTY_MAX,
  roundQty,
  toQty,
} from './stock-qty';

describe('stock quantities with decimals (the founder’s correction #3)', () => {
  it('rounds sums that drift in JavaScript to three places', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
    expect(roundQty(2.5 * 12)).toBe(30);
    expect(roundQty(1 - 0.7 - 0.3)).toBe(0);
    expect(Object.is(roundQty(-0.0001), 0)).toBe(true);
  });

  it('reads a stored decimal, a raw numeric, or nothing as a number', () => {
    expect(toQty(new Prisma.Decimal('2.500'))).toBe(2.5);
    expect(toQty('0.125')).toBe(0.125);
    expect(toQty(3)).toBe(3);
    expect(toQty(null)).toBe(0);
    expect(toQty(undefined)).toBe(0);
  });

  it('hands SQL an exact decimal, never a float', () => {
    const value = decimalQty(0.1 + 0.2);

    expect(value).toBeInstanceOf(Prisma.Decimal);
    expect(value.toFixed(3)).toBe('0.300');
    expect(decimalQty(-1.5).toFixed(3)).toBe('-1.500');
  });

  it('allows up to three decimal places and no more', () => {
    for (const ok of [0, 1, 2.5, 0.25, 1.125, 0.001, 1234.567]) {
      expect(hasQtyPlaces(ok)).toBe(true);
    }

    for (const bad of [1.2345, 0.0001, NaN, Infinity]) {
      expect(hasQtyPlaces(bad)).toBe(false);
    }
  });

  it('takes a count of zero, and a quantity only above zero', () => {
    expect(isStockQty(0, { positive: false })).toBe(true);
    expect(isStockQty(0, { positive: true })).toBe(false);
    expect(isStockQty(2.5, { positive: true })).toBe(true);
    expect(isStockQty(-0.5, { positive: false })).toBe(false);
    expect(isStockQty('2', { positive: true })).toBe(false);
    expect(isStockQty(QTY_MAX, { positive: true })).toBe(true);
    expect(isStockQty(QTY_MAX + 1, { positive: true })).toBe(false);
  });

  it('shows a quantity without trailing zeros', () => {
    expect(formatQty(2.5)).toBe('2.5');
    expect(formatQty(12)).toBe('12');
    expect(formatQty(0.1 + 0.2)).toBe('0.3');
  });
});

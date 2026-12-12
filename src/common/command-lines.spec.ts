import {
  LINES_DUPLICATE_MESSAGE,
  LINES_EMPTY_MESSAGE,
  LINES_QTY_MESSAGE,
  lineProblem,
  POSITIVE_STOCK_LINES,
  STOCK_LINES_QTY_MESSAGE,
  type LineRules,
} from './command-lines';
import { INT4_MAX } from '../prisma/int4';
import { QTY_MAX } from './stock-qty';

const RULES: LineRules = {
  ...POSITIVE_STOCK_LINES,
  idMessage: 'Choose a kitchen portion.',
};

describe('lineProblem (the demo positiveLines)', () => {
  it('accepts whole quantities above zero for distinct items', () => {
    expect(
      lineProblem(
        [
          { stockItemId: 'a', qty: 1 },
          { stockItemId: 'b', qty: 3 },
        ],
        RULES,
      ),
    ).toBeNull();
  });

  it.each([[undefined], [null], ['x'], [[]]])(
    'refuses %p as no items',
    (value) => {
      expect(lineProblem(value, RULES)).toBe(LINES_EMPTY_MESSAGE);
    },
  );

  it('allows an empty list when the command decides', () => {
    expect(lineProblem([], { ...RULES, allowEmpty: true })).toBeNull();
  });

  it('refuses the same item twice before looking at quantities', () => {
    expect(
      lineProblem(
        [
          { stockItemId: 'a', qty: 0 },
          { stockItemId: 'a', qty: 1 },
        ],
        RULES,
      ),
    ).toBe(LINES_DUPLICATE_MESSAGE);
  });

  it.each([[0], [1.2345], [-1], ['2'], [QTY_MAX + 1], [undefined], [NaN]])(
    'refuses a stock quantity of %p',
    (qty) => {
      expect(lineProblem([{ stockItemId: 'a', qty }], RULES)).toBe(
        STOCK_LINES_QTY_MESSAGE,
      );
    },
  );

  it.each([[1.5], [0.25], [2.125], [0.001]])(
    'accepts a stock quantity of %p, up to 3 places (correction #3)',
    (qty) => {
      expect(lineProblem([{ stockItemId: 'a', qty }], RULES)).toBeNull();
    },
  );

  it.each([[0], [1.5], [-1], ['2'], [INT4_MAX + 1], [undefined]])(
    'keeps a menu line whole: refuses %p',
    (qty) => {
      expect(
        lineProblem([{ menuItemId: 'a', qty }], {
          idKey: 'menuItemId',
          idMessage: null,
          qtyKey: 'qty',
          minQty: 1,
          qtyMessage: LINES_QTY_MESSAGE,
          emptyMessage: LINES_EMPTY_MESSAGE,
        }),
      ).toBe(LINES_QTY_MESSAGE);
    },
  );

  it('refuses a missing item id with the command sentence', () => {
    expect(lineProblem([{ qty: 1 }], RULES)).toBe('Choose a kitchen portion.');
    expect(lineProblem([{ stockItemId: ' ', qty: 1 }], RULES)).toBe(
      'Choose a kitchen portion.',
    );
  });

  it('leaves the item id to the command when it has no id sentence', () => {
    const own = { ...RULES, idMessage: null };

    expect(lineProblem([{ stockItemId: '', qty: 1 }], own)).toBeNull();
    expect(lineProblem([{ qty: 1 }], own)).toBeNull();
    // The list's own rules still apply.
    expect(lineProblem([{ stockItemId: '', qty: 0 }], own)).toBe(
      STOCK_LINES_QTY_MESSAGE,
    );
  });

  it('allows zero when the rules count from zero', () => {
    expect(
      lineProblem([{ stockItemId: 'a', counted: 0 }], {
        ...RULES,
        qtyKey: 'counted',
        minQty: 0,
      }),
    ).toBeNull();
  });

  it('takes a count of 2.5 and refuses one below zero (correction #3)', () => {
    const count = { ...RULES, qtyKey: 'counted', minQty: 0 as const };

    expect(lineProblem([{ stockItemId: 'a', counted: 2.5 }], count)).toBeNull();
    expect(lineProblem([{ stockItemId: 'a', counted: -0.5 }], count)).toBe(
      STOCK_LINES_QTY_MESSAGE,
    );
  });
});

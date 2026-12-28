import type { RecipeDish, RecipeLine } from '../stock/recipe-rules';
import { kitchenReturn } from './kitchen-return-rules';

const RICE = 'rice';
const CHICKEN = 'chicken';
const MASH = 'mash';

/** Jollof: rice and chicken. Harissa: chicken, and rice or mash. */
const RECIPES = new Map<string, RecipeLine[]>([
  [
    'jollof',
    [
      { stockItemId: RICE, qty: 1 },
      { stockItemId: CHICKEN, qty: 0.5 },
    ],
  ],
  [
    'harissa',
    [
      { stockItemId: CHICKEN, qty: 1 },
      { stockItemId: RICE, qty: 1, option: 'Rice' },
      { stockItemId: MASH, qty: 1, option: 'Mash' },
    ],
  ],
]);

const jollof = (qty: number): RecipeDish => ({
  menuItemId: 'jollof',
  option: '',
  qty,
});
const harissa = (option: string, qty = 1): RecipeDish => ({
  menuItemId: 'harissa',
  option,
  qty,
});
const soup = (qty: number): RecipeDish => ({ menuItemId: 'soup', qty });
const line = (stockItemId: string, qty: number) => ({ stockItemId, qty });

describe('the stock a changed docket puts back (new fixes of 2026-12-28)', () => {
  it('returns everything recorded when the order is cancelled, extras and all', () => {
    expect(
      kitchenReturn(
        [line(RICE, 2), line(CHICKEN, 1.5), line('plantain', 1)],
        [[jollof(2)], []],
        RECIPES,
      ),
    ).toEqual({
      lines: [],
      returned: [line(CHICKEN, 1.5), line('plantain', 1), line(RICE, 2)],
      current: true,
    });
  });

  it('returns the recipe amount of the portions taken off', () => {
    expect(
      kitchenReturn(
        [line(RICE, 3), line(CHICKEN, 1.5)],
        [[jollof(3)], [jollof(2)]],
        RECIPES,
      ),
    ).toEqual({
      lines: [line(RICE, 2), line(CHICKEN, 1)],
      returned: [line(CHICKEN, 0.5), line(RICE, 1)],
      current: true,
    });
  });

  it('follows the option: taking off the mash returns no rice', () => {
    expect(
      kitchenReturn(
        [line(RICE, 1), line(CHICKEN, 2), line(MASH, 1)],
        [[harissa('Rice'), harissa('Mash')], [harissa('Rice')]],
        RECIPES,
      ),
    ).toEqual({
      lines: [line(RICE, 1), line(CHICKEN, 1)],
      returned: [line(CHICKEN, 1), line(MASH, 1)],
      current: true,
    });
  });

  it('never returns more than was recorded', () => {
    expect(
      kitchenReturn([line(RICE, 0.5)], [[jollof(2)], [jollof(1)]], RECIPES),
    ).toEqual({ lines: [], returned: [line(RICE, 0.5)], current: true });
  });

  it('a dish added and taken off again before it was recorded returns nothing', () => {
    expect(
      kitchenReturn(
        [line(RICE, 1), line(CHICKEN, 0.5)],
        [[jollof(1)], [jollof(2)], [jollof(1)]],
        RECIPES,
      ),
    ).toEqual({
      lines: [line(RICE, 1), line(CHICKEN, 0.5)],
      returned: [],
      current: true,
    });
  });

  it('a second change never returns what the first one did', () => {
    // Recorded for three; one taken off and a harissa added (one rice was
    // returned then); now the harissa comes off again.
    const recorded = [line(RICE, 2), line(CHICKEN, 1.5)];

    expect(
      kitchenReturn(
        recorded,
        [[jollof(3)], [jollof(2), harissa('Mash')], [jollof(2)]],
        RECIPES,
      ).returned,
    ).toEqual([line(CHICKEN, 0.5)]);
  });

  it('stays flagged while the docket asks for something not recorded', () => {
    expect(
      kitchenReturn(
        [line(RICE, 2), line(CHICKEN, 1)],
        [[jollof(2)], [jollof(1), harissa('Mash')]],
        RECIPES,
      ),
    ).toEqual({
      // Chicken is still needed for the harissa, so none goes back.
      lines: [line(RICE, 1), line(CHICKEN, 1)],
      returned: [line(RICE, 1)],
      current: false,
    });
  });

  it('leaves a dish with no recipe to the kitchen, and flags it', () => {
    expect(
      kitchenReturn(
        [line(RICE, 1), line('egusi', 2)],
        [
          [jollof(1), soup(2)],
          [jollof(1), soup(1)],
        ],
        RECIPES,
      ),
    ).toEqual({
      lines: [line(RICE, 1), line('egusi', 2)],
      returned: [],
      current: false,
    });
  });
});

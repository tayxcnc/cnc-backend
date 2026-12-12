import { Department } from '../../generated/cnc-client';
import { goesOnDocket, movesBarStock } from './made-drinks';

describe('made drinks (the founder’s correction #2)', () => {
  const made = new Set(['affogato']);
  const food = { department: Department.RESTAURANT, menuItemId: 'rice' };
  const coke = { department: Department.BAR, menuItemId: 'coke' };
  const affogato = { department: Department.BAR, menuItemId: 'affogato' };

  it('puts food and made drinks on the docket, never a bought drink', () => {
    expect(goesOnDocket(food, made)).toBe(true);
    expect(goesOnDocket(affogato, made)).toBe(true);
    expect(goesOnDocket(coke, made)).toBe(false);
  });

  it('takes only bought drinks from the Bar', () => {
    expect(movesBarStock(coke, made)).toBe(true);
    expect(movesBarStock(affogato, made)).toBe(false);
    expect(movesBarStock(food, made)).toBe(false);
  });

  it('treats a drink as bought until it is marked', () => {
    expect(goesOnDocket(affogato, new Set())).toBe(false);
    expect(movesBarStock(affogato, new Set())).toBe(true);
  });
});

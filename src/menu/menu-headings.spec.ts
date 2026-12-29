import { underHeadings } from './menu-headings';

const dish = (name: string, group: string | null) => ({ name, group });

describe('underHeadings', () => {
  it('puts a dish added later with the others under its heading', () => {
    expect(
      underHeadings([
        dish('Mojito', 'The Classics'),
        dish('Orange Juice', 'Fresh Juices'),
        dish('Big Coke', 'Bottles and Cans'),
        dish('Guava Juice', 'Fresh Juices'),
      ]).map((d) => d.name),
    ).toEqual(['Mojito', 'Orange Juice', 'Guava Juice', 'Big Coke']);
  });

  it('changes nothing in a category without headings', () => {
    const grill = [dish('Ribeye', null), dish('Lamb Chops', null)];

    expect(underHeadings(grill)).toEqual(grill);
  });
});

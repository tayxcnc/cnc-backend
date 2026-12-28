import {
  type ExistingStockItem,
  nameKey,
  parseCsv,
  planRecipes,
  planStockItems,
  type UploadDish,
} from './bulk-upload-rules';
import {
  UPLOAD_EMPTY_MESSAGE,
  UPLOAD_ITEM_BOUGHT_AS_MESSAGE,
  UPLOAD_ITEM_FACTOR_MESSAGE,
  UPLOAD_ITEM_MINIMUM_MESSAGE,
  UPLOAD_ITEM_NAME_MESSAGE,
  UPLOAD_NOT_CSV_MESSAGE,
  UPLOAD_QTY_MESSAGE,
} from './stock-messages';

const file = (...rows: string[]) => Buffer.from(rows.join('\r\n'), 'utf8');

const ITEMS_HEADER = 'Name,Used As,Bought As,How Many In One,Reorder Level';
const RECIPES_HEADER = 'Menu Item,Option,Stock Item,Quantity';

const RICE: ExistingStockItem = {
  id: 'rice',
  name: 'Rice',
  unit: 'portion',
  pack: 'bag',
  factor: 50,
  minimum: 20,
  isKitchen: true,
};
const LAGER: ExistingStockItem = {
  ...RICE,
  id: 'lager',
  name: 'Lager',
  isKitchen: false,
};

describe('parseCsv', () => {
  it('reads quoted cells, doubled quotes, commas and line breaks inside them', () => {
    expect(parseCsv('a,"b, ""c""\r\nd",e\r\n\r\nf', ',')).toEqual([
      ['a', 'b, "c"\r\nd', 'e'],
      [''],
      ['f'],
    ]);
  });
});

describe('planStockItems', () => {
  it('adds new items, changes different ones and leaves the same ones alone', () => {
    const { plan, problems } = planStockItems(
      file(
        ITEMS_HEADER,
        '  rice ,portion,bag,50,20',
        'Chicken Thigh,piece,pack,"1,000",2.5',
        'Mash,portion,tray,10,',
      ),
      [RICE, LAGER],
    );

    expect(problems).toEqual([]);
    expect(plan).toEqual({
      create: [
        {
          name: 'Chicken Thigh',
          unit: 'piece',
          pack: 'pack',
          factor: 1000,
          minimum: 2.5,
        },
        { name: 'Mash', unit: 'portion', pack: 'tray', factor: 10, minimum: 0 },
      ],
      change: [],
      unchanged: 1,
    });
    expect(
      planStockItems(file(ITEMS_HEADER, 'RICE,portion,bag,25,20'), [RICE]).plan
        .change,
    ).toEqual([
      {
        id: 'rice',
        name: 'Rice',
        unit: 'portion',
        pack: 'bag',
        factor: 25,
        minimum: 20,
      },
    ]);
  });

  it('names every problem by the row the spreadsheet shows', () => {
    const { problems } = planStockItems(
      file(
        ITEMS_HEADER,
        ',portion,bag,50,20',
        '',
        'Beans,cup,,1.5,-1',
        'Lager,bottle,crate,12,5',
        'Yam,slice,tuber,8,4',
        'yam,slice,tuber,8,4',
      ),
      [RICE, LAGER],
    );

    expect(problems).toEqual([
      { row: 2, message: UPLOAD_ITEM_NAME_MESSAGE },
      { row: 4, message: UPLOAD_ITEM_BOUGHT_AS_MESSAGE },
      { row: 4, message: UPLOAD_ITEM_FACTOR_MESSAGE },
      { row: 4, message: UPLOAD_ITEM_MINIMUM_MESSAGE },
      {
        row: 5,
        message:
          'Lager is a bar item. Bar items are changed in Menu And Prices and Units.',
      },
      { row: 7, message: 'yam is in the file more than once.' },
    ]);
  });

  it('reads what Excel saves: a byte order mark, semicolons, tabs, Windows-1252 and UTF-16', () => {
    const rows = (delimiter: string) =>
      [ITEMS_HEADER, 'Crème,portion,tub,10,1']
        .join('\n')
        .replace(/,/g, delimiter);
    const files = [
      Buffer.from(`\uFEFF${rows(',')}`, 'utf8'),
      Buffer.from(rows(';'), 'utf8'),
      Buffer.from(rows(','), 'latin1'),
      Buffer.from(`\uFEFF${rows('\t')}`, 'utf16le'),
    ];

    for (const bytes of files) {
      const { plan, problems } = planStockItems(bytes, []);

      expect(problems).toEqual([]);
      expect(plan.create.map((item) => item.name)).toEqual(['Crème']);
    }
  });

  it('refuses a workbook, a file without the headings and one with no rows', () => {
    const problemOf = (bytes: Buffer) =>
      planStockItems(bytes, []).problems.map((problem) => problem.message);

    expect(problemOf(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toEqual([
      UPLOAD_NOT_CSV_MESSAGE,
    ]);
    expect(problemOf(file('Item,Unit', 'Rice,portion'))).toEqual([
      'The first row must hold the template’s headings: Name, Used As, ' +
        'Bought As, How Many In One, Reorder Level.',
    ]);
    expect(problemOf(file(ITEMS_HEADER, ',,,,'))).toEqual([
      UPLOAD_EMPTY_MESSAGE,
    ]);
  });
});

describe('planRecipes', () => {
  const dishes: UploadDish[] = [
    {
      id: 'harissa',
      name: 'Coconut Harissa Chicken',
      choiceOptions: ['Rice', 'Mash'],
      lines: [],
    },
    {
      id: 'jollof',
      name: 'Chef’s Jollof',
      choiceOptions: [],
      lines: [{ stockItemId: 'rice', option: '', qty: 1 }],
    },
    { id: 'soup-1', name: 'Soup', choiceOptions: [], lines: [] },
    { id: 'soup-2', name: 'Soup', choiceOptions: [], lines: [] },
  ];
  const items = [
    { id: 'rice', name: 'Rice' },
    { id: 'chicken', name: 'Chicken' },
    { id: 'mash', name: 'Mash' },
  ];

  it('reads a recipe with a line for one option only, and skips dishes left blank', () => {
    const { plan, problems } = planRecipes(
      file(
        RECIPES_HEADER,
        'Coconut Harissa Chicken,,Chicken,1',
        'Coconut Harissa Chicken,rice,Rice,0.25',
        'Coconut Harissa Chicken,Mash,Mash,1',
        'Chef’s Jollof,,,',
        'Soup,,,',
      ),
      dishes,
      items,
    );

    expect(problems).toEqual([]);
    expect(plan).toEqual({
      recipes: [
        {
          menuItemId: 'harissa',
          name: 'Coconut Harissa Chicken',
          isNew: true,
          lines: [
            { stockItemId: 'chicken', option: '', qty: 1 },
            { stockItemId: 'rice', option: 'Rice', qty: 0.25 },
            { stockItemId: 'mash', option: 'Mash', qty: 1 },
          ],
        },
      ],
      unchanged: 0,
    });
  });

  it('counts a recipe that is already the same as unchanged', () => {
    expect(
      planRecipes(
        file(RECIPES_HEADER, "Chef's Jollof,,Rice,1.000"),
        dishes,
        items,
      ).plan,
    ).toEqual({ recipes: [], unchanged: 1 });
  });

  it('names every problem by row', () => {
    const { problems } = planRecipes(
      file(
        RECIPES_HEADER,
        'Jollof,,Rice,1',
        'Coconut Harissa Chicken,Chips,Rice,1',
        'Chef’s Jollof,Rice,Rice,1',
        'Chef’s Jollof,,Ryce,1',
        'Chef’s Jollof,,Rice,none',
        'Soup,,Rice,1',
        'Coconut Harissa Chicken,,Rice,1',
        'Coconut Harissa Chicken,,rice,2',
      ),
      dishes,
      items,
    );

    expect(problems).toEqual([
      {
        row: 2,
        message: 'Jollof is not a food item or a made drink on the menu.',
      },
      { row: 3, message: 'Option must be blank or one of: Rice, Mash.' },
      {
        row: 4,
        message: 'Chef’s Jollof has no options. Leave Option blank.',
      },
      {
        row: 5,
        message:
          'Ryce is not a kitchen stock item. Add it first, or check its spelling.',
      },
      { row: 6, message: UPLOAD_QTY_MESSAGE },
      {
        row: 7,
        message:
          'More than one menu item is called Soup. Set this recipe in Settings.',
      },
      {
        row: 9,
        message:
          'Rice is listed twice for the same option. Combine the two quantities.',
      },
    ]);
  });

  it('refuses the template sent back with nothing filled in', () => {
    expect(
      planRecipes(file(RECIPES_HEADER, 'Soup,,,'), dishes, items).problems,
    ).toEqual([{ row: null, message: UPLOAD_EMPTY_MESSAGE }]);
  });
});

it('nameKey matches a name however its quotes and spaces were typed', () => {
  expect(nameKey("  Chef's   Jollof ")).toBe(nameKey('chef’s jollof'));
});

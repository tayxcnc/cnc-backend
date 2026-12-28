import { isStockQty } from '../common/stock-qty';
import { INT4_MAX } from '../prisma/int4';
import {
  STOCK_TEXT_MAX_LENGTH,
  UPLOAD_DISH_MISSING_MESSAGE,
  UPLOAD_EMPTY_MESSAGE,
  UPLOAD_ITEM_BOUGHT_AS_MESSAGE,
  UPLOAD_ITEM_FACTOR_MESSAGE,
  UPLOAD_ITEM_MINIMUM_MESSAGE,
  UPLOAD_ITEM_NAME_MESSAGE,
  UPLOAD_ITEM_USED_AS_MESSAGE,
  UPLOAD_MAX_ROWS,
  UPLOAD_NOT_CSV_MESSAGE,
  UPLOAD_QTY_MESSAGE,
  UPLOAD_STOCK_ITEM_MISSING_MESSAGE,
  UPLOAD_TEXT_LENGTH_MESSAGE,
  uploadDishAmbiguousMessage,
  uploadDishUnknownMessage,
  uploadHeadersMessage,
  uploadItemBarMessage,
  uploadItemRepeatedMessage,
  uploadLineRepeatedMessage,
  uploadOptionUnknownMessage,
  uploadStockItemUnknownMessage,
  uploadTooManyRowsMessage,
} from './stock-messages';

/**
 * Reading an uploaded spreadsheet of stock items or recipes (the founder's
 * new fixes of 2026-12-28). Pure: a file's bytes and what the database holds
 * go in, and either what to save or every problem, by row, comes out. Nothing
 * is saved from a file with a problem in it.
 */

/** The stock items template's headings, in order. */
export const STOCK_ITEM_HEADERS = [
  'Name',
  'Used As',
  'Bought As',
  'How Many In One',
  'Reorder Level',
] as const;

/** The recipes template's headings, in order. */
export const RECIPE_HEADERS = [
  'Menu Item',
  'Option',
  'Stock Item',
  'Quantity',
] as const;

/** Something to put right, and the spreadsheet row it is on (null: the file). */
export interface UploadProblem {
  row: number | null;
  message: string;
}

/** A row under its headings, with the number the spreadsheet shows for it. */
interface SheetRow {
  row: number;
  cells: string[];
}

/**
 * The file's text. Excel saves "CSV UTF-8" with a byte order mark, plain
 * "CSV" in Windows-1252, and "Unicode Text" as UTF-16; all three are read.
 * Null for a file that is not text, an `.xlsx` renamed to `.csv` included.
 */
export function decodeSheet(bytes: Buffer): string | null {
  // `PK`, a zip: an Excel workbook.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03) return null;

  let text: string;

  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes);
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }

  return text.includes('\u0000') ? null : text;
}

/** RFC 4180 rows. Blank lines are kept, so row numbers match the sheet's. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }

  if (cell !== '' || row.length > 0) rows.push([...row, cell]);

  return rows;
}

/** Trimmed, inner spaces single, and without the template's formula guard. */
function clean(cell: string | undefined): string {
  return (cell ?? '')
    .replace(/^'(?=[=+\-@])/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Names are matched without regard to case, spacing or the style of quote. */
export function nameKey(name: string): string {
  return clean(name).replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').toLowerCase();
}

/**
 * The sheet's filled rows under the expected headings. The headings may be in
 * any order and any case; another column beside them is ignored. A comma, a
 * semicolon (Excel in much of Europe) or a tab may separate the cells.
 */
function readSheet(
  bytes: Buffer,
  headers: readonly string[],
): { rows: SheetRow[] } | { problem: string } {
  const text = decodeSheet(bytes);

  if (text === null) return { problem: UPLOAD_NOT_CSV_MESSAGE };

  for (const delimiter of [',', ';', '\t']) {
    const [first, ...rest] = parseCsv(text, delimiter);
    const titles = (first ?? []).map(nameKey);
    const columns = headers.map((header) => titles.indexOf(nameKey(header)));

    if (columns.includes(-1)) continue;

    const rows = rest
      .map((cells, index) => ({
        row: index + 2,
        cells: columns.map((column) => clean(cells[column])),
      }))
      .filter(({ cells }) => cells.some((cell) => cell !== ''));

    if (rows.length === 0) return { problem: UPLOAD_EMPTY_MESSAGE };
    if (rows.length > UPLOAD_MAX_ROWS) {
      return { problem: uploadTooManyRowsMessage() };
    }

    return { rows };
  }

  return { problem: uploadHeadersMessage(headers) };
}

/** `1,000` and `2.5` as numbers; NaN for anything else. */
function sheetNumber(cell: string): number {
  const plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cell)
    ? cell.replace(/,/g, '')
    : cell;

  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
}

/** A stock item as the upload compares and writes it. */
export interface SheetStockItem {
  name: string;
  unit: string;
  pack: string;
  factor: number;
  minimum: number;
}

export interface ExistingStockItem extends SheetStockItem {
  id: string;
  isKitchen: boolean;
}

export interface StockItemsPlan {
  create: SheetStockItem[];
  change: (SheetStockItem & { id: string })[];
  unchanged: number;
}

/** What an uploaded stock item sheet would do, or everything wrong with it. */
export function planStockItems(
  bytes: Buffer,
  existing: readonly ExistingStockItem[],
): { plan: StockItemsPlan; problems: UploadProblem[] } {
  const plan: StockItemsPlan = { create: [], change: [], unchanged: 0 };
  const problems: UploadProblem[] = [];
  const sheet = readSheet(bytes, STOCK_ITEM_HEADERS);

  if ('problem' in sheet) {
    return { plan, problems: [{ row: null, message: sheet.problem }] };
  }

  const held = new Map(existing.map((item) => [nameKey(item.name), item]));
  const seen = new Set<string>();

  for (const { row, cells } of sheet.rows) {
    const [name, unit, pack, factorText, minimumText] = cells;
    const factor = sheetNumber(factorText);
    // A blank reorder level is no reorder level.
    const minimum = minimumText === '' ? 0 : sheetNumber(minimumText);
    const refuse = (message: string) => problems.push({ row, message });

    if (name === '') {
      refuse(UPLOAD_ITEM_NAME_MESSAGE);
      continue;
    }

    const key = nameKey(name);
    const current = held.get(key);
    const before = problems.length;

    if (seen.has(key)) refuse(uploadItemRepeatedMessage(name));
    seen.add(key);

    if (current?.isKitchen === false) refuse(uploadItemBarMessage(name));
    if (unit === '') refuse(UPLOAD_ITEM_USED_AS_MESSAGE);
    if (pack === '') refuse(UPLOAD_ITEM_BOUGHT_AS_MESSAGE);
    if (
      [name, unit, pack].some((text) => text.length > STOCK_TEXT_MAX_LENGTH)
    ) {
      refuse(UPLOAD_TEXT_LENGTH_MESSAGE);
    }
    if (!Number.isInteger(factor) || factor < 1 || factor > INT4_MAX) {
      refuse(UPLOAD_ITEM_FACTOR_MESSAGE);
    }
    if (!isStockQty(minimum, { positive: false })) {
      refuse(UPLOAD_ITEM_MINIMUM_MESSAGE);
    }

    if (problems.length > before) continue;

    // An existing item keeps its own name: only its units change here.
    if (current === undefined) {
      plan.create.push({ name, unit, pack, factor, minimum });
    } else if (
      current.unit !== unit ||
      current.pack !== pack ||
      current.factor !== factor ||
      current.minimum !== minimum
    ) {
      plan.change.push({
        id: current.id,
        name: current.name,
        unit,
        pack,
        factor,
        minimum,
      });
    } else plan.unchanged += 1;
  }

  return { plan, problems };
}

/** A dish that can have a recipe, and the recipe it has now. */
export interface UploadDish {
  id: string;
  name: string;
  choiceOptions: readonly string[];
  lines: readonly { stockItemId: string; option: string; qty: number }[];
}

export interface PlannedRecipe {
  menuItemId: string;
  name: string;
  isNew: boolean;
  lines: { stockItemId: string; option: string; qty: number }[];
}

export interface RecipesPlan {
  recipes: PlannedRecipe[];
  unchanged: number;
}

/** A recipe as text, whatever order its lines are in. */
function recipeKey(
  lines: readonly { stockItemId: string; option: string; qty: number }[],
): string {
  return JSON.stringify(
    lines.map((l) => JSON.stringify([l.option, l.stockItemId, l.qty])).sort(),
  );
}

/**
 * What an uploaded recipe sheet would do, or everything wrong with it.
 *
 * Each dish with a filled line gets exactly the lines in the file: its old
 * recipe is replaced whole, as saving it in Settings does. A dish whose rows
 * are all blank (the template lists every dish) keeps the recipe it has.
 */
export function planRecipes(
  bytes: Buffer,
  dishes: readonly UploadDish[],
  stockItems: readonly { id: string; name: string }[],
): { plan: RecipesPlan; problems: UploadProblem[] } {
  const plan: RecipesPlan = { recipes: [], unchanged: 0 };
  const problems: UploadProblem[] = [];
  const sheet = readSheet(bytes, RECIPE_HEADERS);

  if ('problem' in sheet) {
    return { plan, problems: [{ row: null, message: sheet.problem }] };
  }

  const byName = new Map<string, UploadDish[]>();
  for (const dish of dishes) {
    const key = nameKey(dish.name);
    byName.set(key, [...(byName.get(key) ?? []), dish]);
  }
  const items = new Map(stockItems.map((item) => [nameKey(item.name), item]));
  const planned = new Map<string, PlannedRecipe>();
  let filled = 0;

  for (const { row, cells } of sheet.rows) {
    const [dishName, optionText, itemName, qtyText] = cells;
    const refuse = (message: string) => problems.push({ row, message });

    // A row of the template nobody filled in.
    if (itemName === '' && qtyText === '') continue;
    filled += 1;

    if (dishName === '') {
      refuse(UPLOAD_DISH_MISSING_MESSAGE);
      continue;
    }

    const matches = byName.get(nameKey(dishName)) ?? [];

    if (matches.length !== 1) {
      refuse(
        matches.length === 0
          ? uploadDishUnknownMessage(dishName)
          : uploadDishAmbiguousMessage(dishName),
      );
      continue;
    }

    const [dish] = matches;
    const before = problems.length;
    const option =
      optionText === ''
        ? ''
        : dish.choiceOptions.find(
            (choice) => nameKey(choice) === nameKey(optionText),
          );
    const item = items.get(nameKey(itemName));
    const qty = sheetNumber(qtyText);

    if (option === undefined) {
      refuse(uploadOptionUnknownMessage(dish.name, dish.choiceOptions));
    }
    if (itemName === '') refuse(UPLOAD_STOCK_ITEM_MISSING_MESSAGE);
    else if (item === undefined)
      refuse(uploadStockItemUnknownMessage(itemName));
    if (!isStockQty(qty, { positive: true })) refuse(UPLOAD_QTY_MESSAGE);

    if (
      problems.length > before ||
      item === undefined ||
      option === undefined
    ) {
      continue;
    }

    const recipe = planned.get(dish.id) ?? {
      menuItemId: dish.id,
      name: dish.name,
      isNew: dish.lines.length === 0,
      lines: [],
    };

    if (
      recipe.lines.some(
        (line) => line.stockItemId === item.id && line.option === option,
      )
    ) {
      refuse(uploadLineRepeatedMessage(item.name));
      continue;
    }

    recipe.lines.push({ stockItemId: item.id, option, qty });
    planned.set(dish.id, recipe);
  }

  if (filled === 0) {
    return { plan, problems: [{ row: null, message: UPLOAD_EMPTY_MESSAGE }] };
  }

  const current = new Map(dishes.map((dish) => [dish.id, dish.lines]));

  for (const recipe of planned.values()) {
    if (
      recipeKey(recipe.lines) ===
      recipeKey(current.get(recipe.menuItemId) ?? [])
    ) {
      plan.unchanged += 1;
    } else plan.recipes.push(recipe);
  }

  return { plan, problems };
}

import { StockLocation } from '../../generated/cnc-client';

/**
 * The stock commands' sentences, byte for byte from `staff/lib/domain.ts`
 * (A7): `move`, `stock.issue`, `stock.count`, `stock.adjust`,
 * `stockitem.create`, `stockitem.save`, `mapping.save` and (from C5-2)
 * `request.create`, `request.issue` and `request.reject`. The screens show
 * them as they stand. The list sentences (`positiveLines`) are in
 * `src/common/command-lines.ts`, the reason sentence in
 * `src/common/admin-reason.ts`, the Owner and limit sentences in
 * `MoneyControlService`.
 */

/** A stock item id that names nothing (404). */
export const STOCK_ITEM_NOT_FOUND_MESSAGE = 'Stock item not found.';

/**
 * A stock item, or a new Bar item's paired stock item, whose name another
 * stock item already holds, ignoring case (409).
 */
export const STOCK_ITEM_EXISTS_MESSAGE = 'This stock item already exists.';

/**
 * The demo's `move` refusal: a decrement that would take a balance below
 * zero (409, a state conflict). "Insufficient kitchen stock for Rice."
 */
export function insufficientStockMessage(
  location: StockLocation,
  itemName: string,
): string {
  return `Insufficient ${location.toLowerCase()} stock for ${itemName}.`;
}

/**
 * `stock.issue` and `request.create`: a destination other than the Kitchen
 * or the Bar.
 */
export const ISSUE_LOCATION_MESSAGE = 'Choose Kitchen or Bar.';

/**
 * `stock.issue` and `request.create`: no item, or one the destination does
 * not hold.
 */
export const ISSUE_ITEM_MESSAGE = 'Select an item for this stock location.';

/**
 * `request.create`: packs that are not above zero or have more than three
 * decimal places. Was "Enter a whole quantity above zero." until stock
 * quantities took decimals (the founder's correction #3 of 2026-12-10).
 */
export const REQUEST_QTY_MESSAGE =
  'Enter a quantity above zero, with up to 3 decimal places.';

/**
 * `request.issue` and `request.reject` on a request that is Issued or
 * Rejected (409, a state conflict).
 */
export const REQUEST_NOT_OPEN_MESSAGE = 'This request is no longer open.';

/**
 * `request.issue`: packs that are not above zero, have more than three
 * decimal places, or are more than the request still wants. "Enter a
 * number of bags above zero, within the remaining request." The demo
 * pluralises the item's "Bought As" with an `s`, and so does this. "Whole"
 * left the sentence with the founder's correction #3 of 2026-12-10.
 */
export function issueWithinRequestMessage(pack: string): string {
  return `Enter a number of ${pack}s above zero, within the remaining request.`;
}

/** `request.reject` without a reason. */
export const REJECT_REASON_MESSAGE = 'Enter a rejection reason.';

/**
 * A stock request id that names nothing (404). New: the demo answered a
 * missing request with "This request is no longer open."; the server's
 * version claim needs one not-found sentence, in the form of "Stock item
 * not found.".
 */
export const STOCK_REQUEST_NOT_FOUND_MESSAGE = 'Stock request not found.';

/** A requests filter naming an unknown status (400). New. */
export const REQUEST_STATUS_FILTER_MESSAGE = 'Choose a request status.';

/**
 * `stock.issue` and `stock.adjust`: a quantity that is not above zero or
 * has more than three decimal places (the founder's correction #3; was
 * "Enter a whole number above zero.").
 */
export const WHOLE_ABOVE_ZERO_MESSAGE =
  'Enter a number above zero, with up to 3 decimal places.';

/** `stock.count` and `stock.adjust`: no location, or an unknown one. */
export const STOCK_LOCATION_MESSAGE = 'Choose a stock location.';

/** `stock.count` by anyone but a manager, or the storekeeper at the Store (403). */
export const COUNT_ROLE_MESSAGE =
  'Only the storekeeper counts the store. Managers count any location.';

/** `stock.count` with no figures. */
export const COUNT_EMPTY_MESSAGE = 'Enter at least one counted figure.';

/**
 * `stock.count` with a figure below zero or with more than three decimal
 * places: 2.5 kg is a count (the founder's correction #3 of 2026-12-10;
 * was "Counted figures must be whole numbers of zero or more.").
 */
export const COUNT_WHOLE_MESSAGE =
  'Counted figures must be zero or more, with up to 3 decimal places.';

/*
 * Accepting a saved count (the founder's new fixes of 2026-12-29). New: the
 * demo corrected the balances as it saved the count.
 */

/** A stock count id that names nothing, or one the actor may not read (404). */
export const STOCK_COUNT_NOT_FOUND_MESSAGE = 'Stock count not found.';

/** Accept Changes on a count already accepted (409). */
export const COUNT_ACCEPTED_MESSAGE =
  'This stock count was already accepted. It cannot be changed.';

/** Accept Changes when an item's balance no longer fits the count (409). */
export function countOutdatedMessage(itemName: string): string {
  return `The stock of ${itemName} has changed since this count, so it cannot be accepted. Count it again.`;
}

/** A counts filter naming an unknown status (400). */
export const COUNT_STATUS_FILTER_MESSAGE = 'Choose a count status.';

/** `stock.adjust` (and, on the server, `stock.count`): an item the location does not hold. */
export const LOCATION_ITEM_MESSAGE = 'Choose an item for this location.';

/**
 * `stock.adjust` with no direction. New: the demo read a missing direction
 * as a signed quantity, and the API takes the direction the screen always
 * sends.
 */
export const ADJUST_DIRECTION_MESSAGE = 'Choose Add or Remove.';

/** `stockitem.create`: a blank name, unit or pack. */
export const ITEM_NAME_UNITS_MESSAGE = 'Enter an item name and units.';

/** `stockitem.create`: a conversion or reorder level that is not whole. */
export const ITEM_CONVERSION_MESSAGE =
  'Enter a whole conversion above zero and a non-negative minimum.';

/** `stockitem.save`: blank units, or a conversion or reorder level that is not whole. */
export const ITEM_UNITS_MESSAGE =
  'Enter units, a whole conversion above zero and a non-negative minimum.';

/**
 * `mapping.save`: a menu item that is missing, or neither a Restaurant item
 * nor a made drink (the founder's correction #2 of 2026-12-10; was "Choose
 * a food menu item.").
 */
export const MAPPING_FOOD_MESSAGE = 'Choose a food menu item or a made drink.';

/** `mapping.save`: a stock item that is missing or not a Kitchen item. */
export const MAPPING_PORTION_MESSAGE = 'Choose a kitchen portion.';

/** `mapping.save`: an option the dish does not offer. New. */
export const MAPPING_OPTION_MESSAGE =
  'Choose one of this item’s options, or Every Option.';

/*
 * Bulk upload of stock items and recipes (the founder's new fixes of
 * 2026-12-28). New: the demo has none. Each names what to change in the
 * spreadsheet; the row number is shown beside it.
 */

/** The multipart field a spreadsheet is sent in. */
export const UPLOAD_FIELD = 'file';

/** The largest spreadsheet accepted. */
export const UPLOAD_MAX_BYTES = 1024 * 1024;

/** The most rows read from one spreadsheet, the headings not counted. */
export const UPLOAD_MAX_ROWS = 5000;

export const UPLOAD_MISSING_MESSAGE = 'Choose a CSV file to upload.';
export const UPLOAD_TOO_LARGE_MESSAGE = 'The file must be 1MB or smaller.';
export const UPLOAD_NOT_CSV_MESSAGE =
  'This is not a CSV file. In Excel or Google Sheets, save or download the sheet as CSV, then upload that file.';
export const UPLOAD_EMPTY_MESSAGE =
  'The file has no rows to upload. Fill in the template and try again.';

export function uploadTooManyRowsMessage(): string {
  return `The file has more than ${UPLOAD_MAX_ROWS} rows. Split it into smaller files.`;
}

export function uploadHeadersMessage(headers: readonly string[]): string {
  return `The first row must hold the template’s headings: ${headers.join(', ')}.`;
}

export const UPLOAD_ITEM_NAME_MESSAGE = 'Enter the item’s name.';
export const UPLOAD_ITEM_USED_AS_MESSAGE =
  'Enter what the kitchen uses it as, for example portion.';
export const UPLOAD_ITEM_BOUGHT_AS_MESSAGE =
  'Enter what the store buys it as, for example tray.';
export const UPLOAD_ITEM_FACTOR_MESSAGE =
  'How Many In One must be a whole number above zero.';
export const UPLOAD_ITEM_MINIMUM_MESSAGE =
  'Reorder Level must be zero or more, with up to 3 decimal places.';
export const UPLOAD_TEXT_LENGTH_MESSAGE =
  'Names and units must be 120 characters or fewer.';

export function uploadItemRepeatedMessage(name: string): string {
  return `${name} is in the file more than once.`;
}

export function uploadItemBarMessage(name: string): string {
  return `${name} is a bar item. Bar items are changed in Menu And Prices and Units.`;
}

export function uploadDishUnknownMessage(name: string): string {
  return `${name} is not a food item or a made drink on the menu.`;
}

export function uploadDishAmbiguousMessage(name: string): string {
  return `More than one menu item is called ${name}. Set this recipe in Settings.`;
}

export const UPLOAD_DISH_MISSING_MESSAGE = 'Enter the menu item’s name.';

export function uploadOptionUnknownMessage(
  dish: string,
  options: readonly string[],
): string {
  return options.length === 0
    ? `${dish} has no options. Leave Option blank.`
    : `Option must be blank or one of: ${options.join(', ')}.`;
}

export function uploadStockItemUnknownMessage(name: string): string {
  return `${name} is not a kitchen stock item. Add it first, or check its spelling.`;
}

export const UPLOAD_STOCK_ITEM_MISSING_MESSAGE = 'Enter the stock item’s name.';
export const UPLOAD_QTY_MESSAGE =
  'Quantity must be above zero, with up to 3 decimal places.';

export function uploadLineRepeatedMessage(item: string): string {
  return `${item} is listed twice for the same option. Combine the two quantities.`;
}

/** Longest stock item name, unit or pack accepted; new (the demo has none). */
export const STOCK_TEXT_MAX_LENGTH = 120;

/** Longest note on a direct issue; new. */
export const STOCK_NOTE_MAX_LENGTH = 500;

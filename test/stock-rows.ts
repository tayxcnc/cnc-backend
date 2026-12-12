import { Prisma } from '../generated/cnc-client';

/**
 * Stock quantities are `numeric(14, 3)` since the founder's correction #3,
 * so Prisma reads them back as a `Decimal`. A test comparing a row read
 * straight from the database with a plain figure turns the quantity into a
 * number first, as the wire does (`toQty` in `src/common/stock-qty.ts`).
 */
export function plainQty<T extends { qty: Prisma.Decimal }>(
  row: T,
): Omit<T, 'qty'> & { qty: number } {
  return { ...row, qty: row.qty.toNumber() };
}

/** `plainQty` over a list of rows. */
export function plainQtys<T extends { qty: Prisma.Decimal }>(
  rows: T[],
): (Omit<T, 'qty'> & { qty: number })[] {
  return rows.map(plainQty);
}

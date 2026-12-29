import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { StockLocation } from '../generated/cnc-client';
import type { StockCountResponse } from '../src/stock/dto/stock.response';

/** One counted item, as `POST /staff/stock/counts` takes it. */
export interface CountedItem {
  stockItemId: string;
  counted: number;
}

/**
 * A stock count saved and then accepted, so the balances hold the counted
 * figures: how the suites record an opening balance (Q11). Saving alone
 * moves nothing (the founder's new fixes of 2026-12-29).
 *
 * `saver` may be the Storekeeper at the Store; `accepter` is a manager or
 * the Owner, within the approval limits. Returns the accepted count.
 */
export async function countAndAccept(
  server: App,
  location: StockLocation,
  counts: readonly CountedItem[],
  accepter: Record<string, string>,
  saver: Record<string, string> = accepter,
): Promise<StockCountResponse> {
  const saved = (
    await request(server)
      .post('/api/v1/staff/stock/counts')
      .set(saver)
      .set('Idempotency-Key', randomUUID())
      .send({ location, counts })
      .expect(201)
  ).body as StockCountResponse;

  const accepted = await request(server)
    .post(`/api/v1/staff/stock/counts/${saved.id}/accept`)
    .set(accepter)
    .send({ version: saved.version })
    .expect(200);

  return accepted.body as StockCountResponse;
}

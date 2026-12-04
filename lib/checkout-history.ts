import { completedCheckoutsSince } from './checkouts';
import { recordSale } from './db';
import { cacheReceipt } from './transactions';
import type { PosSale } from './types';

/** First catch-up on a till with no saved position looks back this far. Older receipts load from Transactions. */
const FIRST_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES = 10;

/**
 * Recover payments that completed while the till was closed or offline.
 * Fetches only checkouts completed since the last one this till saw (the server's own
 * `confirmedAt`, saved per device and cashier), never the whole history.
 */
export async function recoverCheckoutReceipts(deviceId: string, cashierId = ''): Promise<PosSale[]> {
  const key = `pos.checkouts.completedSince:${deviceId}:${cashierId}`;
  let since = localStorage.getItem(key) || new Date(Date.now() - FIRST_LOOKBACK_MS).toISOString();
  const receipts: PosSale[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await completedCheckoutsSince(since);
    for (const row of result.data) if (row.receipt) {
      await cacheReceipt(row.receipt);
      if (row.receipt.deviceId === deviceId) { await recordSale(row.receipt); receipts.push(row.receipt); }
    }
    const last = result.data.at(-1)?.confirmedAt;
    // The query is inclusive (>=), so the last receipt comes back once more next time; recordSale ignores repeats.
    if (last) localStorage.setItem(key, last);
    if (!result.hasMore || !last || last === since) break;
    since = last;
  }
  return receipts;
}

/**
 * IndexedDB layer ??? the till's local database.
 *
 * Every write in the app goes through here; components never touch IDB directly.
 * A sale is written to `sales` AND enqueued in `outbox` inside ONE transaction,
 * so a sale can never be recorded without also being queued for sync.
 */

import { PosProduct, PosCustomer, PosSale, OutboxItem, StoreProfile, Cashier, Shift, SyncState, HeldSale, StockCount, AssistRequest } from './types';

const DB_NAME = 'fudfarmer-pos';
const DB_VERSION = 4;

export const STORES = {
  settings: 'settings',
  catalog: 'catalog',
  customers: 'customers',
  sales: 'sales',
  outbox: 'outbox',
  cashiers: 'cashiers',
  shifts: 'shifts',
  held: 'held',
  stockCounts: 'stockCounts',
  assists: 'assists',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof window === 'undefined') return Promise.reject(new Error('IndexedDB unavailable on server'));
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.settings)) db.createObjectStore(STORES.settings, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.catalog)) {
        const s = db.createObjectStore(STORES.catalog, { keyPath: 'id' });
        s.createIndex('category', 'category');
      }
      if (!db.objectStoreNames.contains(STORES.customers)) db.createObjectStore(STORES.customers, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.sales)) {
        const s = db.createObjectStore(STORES.sales, { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
        s.createIndex('syncState', 'syncState');
      }
      if (!db.objectStoreNames.contains(STORES.outbox)) {
        const s = db.createObjectStore(STORES.outbox, { keyPath: 'id' });
        s.createIndex('state', 'state');
        s.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(STORES.cashiers)) db.createObjectStore(STORES.cashiers, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.shifts)) db.createObjectStore(STORES.shifts, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.held)) db.createObjectStore(STORES.held, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.stockCounts)) db.createObjectStore(STORES.stockCounts, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.assists)) db.createObjectStore(STORES.assists, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// ?????? generic helpers ??????
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export const getAll = <T>(store: string) => tx<T[]>(store, 'readonly', (s) => s.getAll());
export const getOne = <T>(store: string, key: string) => tx<T | undefined>(store, 'readonly', (s) => s.get(key));
export const put = <T>(store: string, value: T) => tx<IDBValidKey>(store, 'readwrite', (s) => s.put(value));
export const del = (store: string, key: string) => tx<undefined>(store, 'readwrite', (s) => s.delete(key));

export async function putMany<T>(store: string, values: T[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    values.forEach((v) => os.put(v));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// ?????? domain accessors ??????
export const getStore = () => getOne<StoreProfile>(STORES.settings, 'store');
export const saveStore = (p: StoreProfile) => put(STORES.settings, p);

export const getCatalog = () => getAll<PosProduct>(STORES.catalog);
export const saveCatalog = (items: PosProduct[]) => putMany(STORES.catalog, items);
export const saveProduct = (p: PosProduct) => put(STORES.catalog, p);

export const getCustomers = () => getAll<PosCustomer>(STORES.customers);
export const saveCustomers = (items: PosCustomer[]) => putMany(STORES.customers, items);

export const getCashiers = () => getAll<Cashier>(STORES.cashiers);
export const saveCashiers = (items: Cashier[]) => putMany(STORES.cashiers, items);

export async function replaceAll<T>(store: string, values: T[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    const clearReq = os.clear();
    clearReq.onsuccess = () => {
      values.forEach((v) => os.put(v));
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export const replaceCashiers = (items: Cashier[]) => replaceAll(STORES.cashiers, items);
export const replaceCatalog = (items: PosProduct[]) => replaceAll(STORES.catalog, items);

export const getSales = () => getAll<PosSale>(STORES.sales);
export const getShifts = () => getAll<Shift>(STORES.shifts);

export const getAssists = () => getAll<AssistRequest>(STORES.assists);

export async function saveAssist(a: AssistRequest): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.assists, STORES.outbox], 'readwrite');
    t.objectStore(STORES.assists).put(a);
    t.objectStore(STORES.outbox).put({
      id: `ob-assist-${a.id}-${a.status}`,
      type: 'assist',
      refId: `${a.id}:${a.status}`,
      payload: a,
      attempts: 0,
      createdAt: new Date().toISOString(),
      state: 'pending' as SyncState,
    } satisfies OutboxItem);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export const getStockCounts = () => getAll<StockCount>(STORES.stockCounts);

export async function saveStockCount(c: StockCount): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.stockCounts, STORES.outbox], 'readwrite');
    t.objectStore(STORES.stockCounts).put(c);
    t.objectStore(STORES.outbox).put({
      id: `ob-count-${c.id}`,
      type: 'stock_count',
      refId: c.id,
      payload: c,
      attempts: 0,
      createdAt: new Date().toISOString(),
      state: 'pending' as SyncState,
    } satisfies OutboxItem);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export const getHeld = () => getAll<HeldSale>(STORES.held);
export const saveHeld = (h: HeldSale) => put(STORES.held, h);
export const deleteHeld = (id: string) => del(STORES.held, id);

export const getOutbox = () => getAll<OutboxItem>(STORES.outbox);

/** Persist a shift AND queue it for sync in one transaction. */
export async function saveShift(shift: Shift): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.shifts, STORES.outbox], 'readwrite');
    t.objectStore(STORES.shifts).put(shift);
    t.objectStore(STORES.outbox).put({
      id: `ob-shift-${shift.id}-${shift.status}`,
      type: 'shift',
      refId: `${shift.id}:${shift.status}`,
      payload: shift,
      attempts: 0,
      createdAt: new Date().toISOString(),
      state: 'pending' as SyncState,
    } satisfies OutboxItem);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/**
 * Record a sale: writes the sale AND its outbox entry atomically.
 * If the transaction fails, neither lands ??? never a sale without a queue entry.
 */
export async function recordSale(sale: PosSale): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.sales, STORES.outbox, STORES.catalog], 'readwrite');
    const existing = t.objectStore(STORES.sales).get(sale.id);
    existing.onsuccess = () => {
      if (existing.result) {
        // Enrich a receipt without consuming stock twice or undoing a refund.
        if (sale.receiptPayment) t.objectStore(STORES.sales).put({ ...existing.result, receiptPayment: sale.receiptPayment });
        return;
      }
      t.objectStore(STORES.sales).put(sale);
      if (sale.syncState !== 'synced') t.objectStore(STORES.outbox).put({
        id: `ob-${sale.id}`,
        type: 'sale',
        refId: sale.id,
        payload: sale,
        attempts: 0,
        createdAt: sale.createdAt,
        state: 'pending' as SyncState,
      } satisfies OutboxItem);

      // decrement local stock estimate (server remains the truth)
      const cat = t.objectStore(STORES.catalog);
      (sale.kind === 'repayment' ? [] : sale.lines).forEach((l) => {
        const req = cat.get(l.productId);
        req.onsuccess = () => {
          const p = req.result as PosProduct | undefined;
          if (p && p.trackStock && typeof p.stock === 'number') {
            cat.put({ ...p, stock: p.stock - l.qty });
          }
        };
      });
    };

    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/** Mark an outbox item + its sale after a sync attempt. */
export async function markSynced(item: OutboxItem, state: SyncState, error?: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.outbox, STORES.sales], 'readwrite');
    const ob = t.objectStore(STORES.outbox);
    if (state === 'synced') {
      ob.delete(item.id); // drained
    } else {
      ob.put({ ...item, state, attempts: item.attempts + 1, lastError: error });
    }
    if (item.type === 'sale') {
      const sreq = t.objectStore(STORES.sales).get(item.refId);
      sreq.onsuccess = () => {
        const sale = sreq.result as PosSale | undefined;
        if (sale) t.objectStore(STORES.sales).put({ ...sale, syncState: state });
      };
    }
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/**
 * Drop an outbox item without sending it. Used for refund/void items queued
 * before reversals moved to the CRM: the server no longer accepts them. The
 * local reversal record stays, marked failed, so it is not shown as synced.
 */
export async function dropOutboxItem(item: OutboxItem): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORES.outbox, STORES.sales], 'readwrite');
    t.objectStore(STORES.outbox).delete(item.id);
    const sreq = t.objectStore(STORES.sales).get(item.refId);
    sreq.onsuccess = () => {
      const sale = sreq.result as PosSale | undefined;
      if (sale) t.objectStore(STORES.sales).put({ ...sale, syncState: 'failed' as SyncState });
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/** Wipe everything (dev/demo reset). */
export async function resetDb(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const names = Array.from(db.objectStoreNames);
    const t = db.transaction(names, 'readwrite');
    names.forEach((n) => t.objectStore(n).clear());
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

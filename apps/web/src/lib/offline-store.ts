/**
 * A tiny key-value store in IndexedDB for what the app keeps on this device:
 * the API answers for offline use (per account) and the outbox of changes
 * made without a connection. Every call fails soft: private windows and
 * blocked storage just mean nothing is kept.
 */
const DB_NAME = "trippr-offline";
const STORE = "kv";

let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export const offlineStore = {
  get: <T>(key: string) => run<T>("readonly", (s) => s.get(key) as IDBRequest<T>),
  set: (key: string, value: unknown) => run("readwrite", (s) => s.put(value, key)).then(() => undefined),
  remove: (key: string) => run("readwrite", (s) => s.delete(key)).then(() => undefined),
  /** Forget everything (tests). */
  clear: () => run("readwrite", (s) => s.clear()).then(() => undefined),
  /** Forget everything except keys starting with `keep` (signing out keeps the outbox of unsent changes). */
  async clearExcept(keep: string): Promise<void> {
    const keys = (await run<IDBValidKey[]>("readonly", (s) => s.getAllKeys())) ?? [];
    for (const key of keys) if (!String(key).startsWith(keep)) await run("readwrite", (s) => s.delete(key));
  },
};

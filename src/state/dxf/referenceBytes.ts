/**
 * Out-of-band storage for reference file bytes (DXF for now), keyed by the
 * Reference id. The bytes are kept in IndexedDB rather than in the SceneModel so
 * the model stays small, JSON-serialisable, and cheap to clone for undo. The
 * model holds only metadata + placement; this is the file content behind it.
 *
 * Project export/import only carries the JSON model, so bytes do not travel with
 * a `.json` to another device — a re-imported reference whose bytes are absent
 * renders as "file data not found" (handled by the DXF cache).
 */

const DB_NAME = 'ownplan';
const DB_VERSION = 1;
const STORE = 'referenceBytes';

let dbPromise: Promise<IDBDatabase> | null = null;

const openDb = (): Promise<IDBDatabase> => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
};

const tx = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const req = run(transaction.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
};

export const putReferenceBytes = (id: string, bytes: ArrayBuffer): Promise<void> =>
  tx('readwrite', (s) => s.put(bytes, id)).then(() => undefined);

export const getReferenceBytes = (id: string): Promise<ArrayBuffer | null> =>
  tx<ArrayBuffer | undefined>('readonly', (s) => s.get(id)).then((v) => v ?? null);

export const deleteReferenceBytes = (id: string): Promise<void> =>
  tx('readwrite', (s) => s.delete(id)).then(() => undefined);

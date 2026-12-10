/**
 * Готовые WAV фраз между перезагрузками страницы.
 *
 * Синтез описания упражнения занимает 1–3 секунды, а загрузка модели при
 * старте ещё 2–3. Сохраняя результат в IndexedDB, мы озвучиваем знакомые
 * фразы сразу, даже не поднимая модель.
 */
export interface PhraseStore {
  get(key: string): Promise<ArrayBuffer | undefined>;
  put(key: string, wav: ArrayBuffer): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'exercaise-tts';
const STORE = 'phrases';

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = op(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB-хранилище. Любая ошибка (приватный режим, квота) просто означает промах. */
export function createIndexedDbPhraseStore(): PhraseStore {
  let dbPromise: Promise<IDBDatabase> | null | undefined;
  const db = () => {
    if (dbPromise === undefined) dbPromise = openDb()?.catch(() => null as never) ?? null;
    return dbPromise;
  };

  return {
    async get(key) {
      try {
        const d = await db();
        if (!d) return undefined;
        const value = await run(d, 'readonly', (s) => s.get(key));
        return value instanceof ArrayBuffer ? value : undefined;
      } catch {
        return undefined;
      }
    },
    async put(key, wav) {
      try {
        const d = await db();
        if (d) await run(d, 'readwrite', (s) => s.put(wav, key));
      } catch {
        // Не сохранили, значит в следующий раз синтезируем заново
      }
    },
    async clear() {
      try {
        const d = await db();
        if (d) await run(d, 'readwrite', (s) => s.clear());
      } catch {
        // ignore
      }
    },
  };
}

/** Хранилище в памяти для тестов. */
export function createMemoryPhraseStore(): PhraseStore & { data: Map<string, ArrayBuffer> } {
  const data = new Map<string, ArrayBuffer>();
  return {
    data,
    async get(key) {
      return data.get(key);
    },
    async put(key, wav) {
      data.set(key, wav);
    },
    async clear() {
      data.clear();
    },
  };
}

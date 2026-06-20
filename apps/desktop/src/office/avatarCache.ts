// 形象帧的持久缓存(IndexedDB)：抠好背景的帧存成 PNG blob，跨次启动直接读，免重复抠图
const DB_NAME = 'iwork-avatars';
const STORE = 'frames';

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function getCachedFrame(key: string): Promise<Blob | undefined> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result instanceof Blob ? r.result : undefined);
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

export async function putCachedFrame(key: string, blob: Blob): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const r = db.transaction(STORE, 'readwrite').objectStore(STORE).put(blob, key);
      r.onsuccess = () => resolve();
      r.onerror = () => resolve();
    });
  } catch {
    // 忽略：缓存失败不影响功能，只是下次还得重抠
  }
}

// 形象变更时清掉该 agent 的旧帧缓存(key 含 agentId)
export async function pruneCachedFrames(match: (key: string) => boolean): Promise<void> {
  try {
    const db = await openDb();
    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
    const r = store.getAllKeys();
    r.onsuccess = () => {
      for (const k of r.result) {
        if (typeof k === 'string' && match(k)) store.delete(k);
      }
    };
  } catch {
    // 忽略
  }
}

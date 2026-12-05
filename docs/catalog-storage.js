// A Studio export can exceed the localStorage limit. Wait for the IndexedDB transaction to commit.
async function catalogTransaction(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('ffr-companion-game-data', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('catalog')) request.result.createObjectStore('catalog');
    };
    request.onblocked = () => reject(new Error('Browser storage is busy in another tab. Close other tabs of this app and try again.'));
    request.onsuccess = () => {
      const conn = request.result;
      conn.onversionchange = () => conn.close();
      resolve(conn);
    };
    request.onerror = () => reject(request.error || new Error('Could not open browser storage.'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('catalog', mode);
      const req = operation(tx.objectStore('catalog'));
      let settled = false;
      const fail = err => { if (!settled) { settled = true; reject(err); } };
      tx.oncomplete = () => { if (!settled) { settled = true; resolve(req.result); } };
      tx.onabort = () => fail(tx.error || req.error || new Error('Storage transaction aborted.'));
      tx.onerror = () => fail(tx.error || req.error || new Error('Storage transaction failed.'));
      req.onerror = () => fail(req.error || tx.error || new Error('Storage operation failed.'));
    });
  } finally { db.close(); }
}

export const readInstalledCatalog = () => catalogTransaction('readonly', store => store.get('active'));
export const writeInstalledCatalog = record => catalogTransaction('readwrite', store =>
  record ? store.put(record, 'active') : store.delete('active'));

export function catalogCoverage(resonances, visions) {
  const owned = new Set(resonances.map(row => Number(row.id)).filter(id => Number.isSafeInteger(id) && id > 0));
  const missing = [...owned].filter(id => !visions.has(id)).sort((a, b) => a - b);
  return {total: owned.size, recognized: owned.size - missing.length, missing};
}

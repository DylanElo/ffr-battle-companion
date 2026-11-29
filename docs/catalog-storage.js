// A Studio export can exceed the localStorage limit. Wait for the IndexedDB transaction to commit.
async function catalogTransaction(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('ffr-companion-game-data', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('catalog');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('catalog', mode);
      const req = operation(tx.objectStore('catalog'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || req.error);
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

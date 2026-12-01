// IndexedDB adapter. One transaction per user action, so a sale/purchase/transfer is saved fully or not at all.
import { STORES, emptyState } from './logic.js';

export function openDb(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      [...STORES, 'settings', 'safety'].forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}
const all = (db, store) => new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function loadState(db) {
  const st = emptyState();
  for (const s of STORES) (await all(db, s)).forEach(o => { st[s][o.id] = o; });
  const set = await all(db, 'settings'); st.settings = set.find(x => x.id === 'main') || {};
  return st;
}
export function commit(db, ops, settings) {
  return new Promise((resolve, reject) => {
    const names = [...new Set(ops.map(o => o[0]))]; if (settings) names.push('settings');
    if (!names.length) return resolve();
    const tx = db.transaction(names, 'readwrite');
    ops.forEach(([s, o]) => tx.objectStore(s).put(o));
    if (settings) tx.objectStore('settings').put({ ...settings, id: 'main' });
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}
// Replace everything (restore). Keeps the previous data as a safety snapshot first, inside the same transaction.
export function replaceAll(db, newState, snapshotJson) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...STORES, 'settings', 'safety'], 'readwrite');
    const safety = tx.objectStore('safety');
    safety.clear(); safety.put({ id: 'before-restore', ts: new Date().toISOString(), json: snapshotJson });
    STORES.forEach(s => { const os = tx.objectStore(s); os.clear(); Object.values(newState[s]).forEach(o => os.put(o)); });
    tx.objectStore('settings').put({ ...newState.settings, id: 'main' });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}
export async function getSafety(db) { return (await all(db, 'safety'))[0] || null; }

// Pictures of the journal, kept in the browser's IndexedDB (localStorage is
// too small for photos). Each picture is a small JPEG data URL under a key.

const DB = 'fbp-photos';
const STORE = 'photos';

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run(mode, fn) {
  return db().then(
    (d) =>
      new Promise((resolve, reject) => {
        const tx = d.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = () => reject(tx.error);
      }),
  );
}

export const putPhoto = (key, dataUrl) => run('readwrite', (s) => s.put(dataUrl, key)).catch(() => null);
export const getPhoto = (key) => run('readonly', (s) => s.get(key)).catch(() => null);
export const deletePhoto = (key) => run('readwrite', (s) => s.delete(key)).catch(() => null);

/** A JPEG data URL of `canvas`, at most `maxWidth` pixels wide. */
export function shrink(canvas, maxWidth = 720, quality = 0.75) {
  const w = Math.min(maxWidth, canvas.width);
  const h = Math.round((canvas.height * w) / canvas.width);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(canvas, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}

// storage.js - 保存の口。IndexedDB（頁と sw.js で同じ開き方）と、試験用のメモリを、同じ形で。
//   get(store, key) / getAll(store) / put(store, key, value) / del(store, key)
//   update(store, key, fn) … 読んで書くを1つの取引で。fn(old) の戻り値: undefined＝変えない・null＝消す・それ以外＝書く
//     戻り値 { old, new, changed }
// 蔵: meta（設定・鍵・時計など）・events・members・devices・outbox（自分の変更の控え・seq が鍵）・parts（分割の途中）
export const DB_NAME = 'tsunagu';
export const STORES = ['meta', 'events', 'members', 'devices', 'outbox', 'parts'];

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

function sortKeyed(entries) {
  return entries.sort((a, b) => {
    const x = a[0], y = b[0];
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
  });
}

export function createMemoryStorage() {
  const data = {};
  for (const s of STORES) data[s] = new Map();
  const m = (s) => {
    if (!data[s]) throw new Error('知らない蔵: ' + s);
    return data[s];
  };
  return {
    kind: 'memory',
    async get(s, k) { return clone(m(s).get(k)); },
    async getAll(s) { return sortKeyed([...m(s).entries()]).map((e) => clone(e[1])); },
    async put(s, k, v) { m(s).set(k, clone(v)); },
    async del(s, k) { m(s).delete(k); },
    async update(s, k, fn) {
      const old = clone(m(s).get(k));
      const res = fn(clone(old));
      if (res === undefined) return { old, new: old, changed: false };
      if (res === null) { m(s).delete(k); return { old, new: undefined, changed: true }; }
      m(s).set(k, clone(res));
      return { old, new: clone(res), changed: true };
    },
  };
}

export function createIdbStorage(name = DB_NAME) {
  let dbp = null;
  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { db.close(); dbp = null; };
          db.onclose = () => { dbp = null; };
          resolve(db);
        };
        req.onerror = () => { dbp = null; reject(req.error); };
        req.onblocked = () => { /* 他の頁が閉じるのを待つ */ };
      });
    }
    return dbp;
  }
  /** work(store) の中で要求を出し、取引が終わった時に result() を返す。 */
  async function run(storeName, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      let out;
      const tx = db.transaction(storeName, mode);
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('取引が中止されました'));
      work(tx.objectStore(storeName), (v) => { out = v; });
    });
  }
  return {
    kind: 'idb',
    get(s, k) {
      return run(s, 'readonly', (os, set) => {
        const r = os.get(k);
        r.onsuccess = () => set(r.result);
      });
    },
    getAll(s) {
      return run(s, 'readonly', (os, set) => {
        const r = os.getAll();
        r.onsuccess = () => set(r.result);
      });
    },
    put(s, k, v) {
      return run(s, 'readwrite', (os) => { os.put(v, k); });
    },
    del(s, k) {
      return run(s, 'readwrite', (os) => { os.delete(k); });
    },
    update(s, k, fn) {
      return run(s, 'readwrite', (os, set) => {
        const r = os.get(k);
        r.onsuccess = () => {
          const old = r.result;
          const res = fn(old === undefined ? undefined : structuredClone(old));
          if (res === undefined) { set({ old, new: old, changed: false }); return; }
          if (res === null) { os.delete(k); set({ old, new: undefined, changed: true }); return; }
          os.put(res, k);
          set({ old, new: res, changed: true });
        };
      });
    },
  };
}

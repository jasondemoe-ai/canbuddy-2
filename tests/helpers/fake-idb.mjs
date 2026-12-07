// Just enough of IndexedDB (in memory) for js/db.js to run under Node.
const dbs = new Map();
const later = fn => setTimeout(fn, 0);
function request(run) { const r = {}; later(() => { r.result = run(); r.onsuccess && r.onsuccess(); }); return r; }
globalThis.indexedDB = {
  open(name) {
    const req = {};
    later(() => {
      let stores = dbs.get(name); const fresh = !stores;
      if (fresh) { stores = new Map(); dbs.set(name, stores); }
      const db = {
        objectStoreNames: { contains: n => stores.has(n) },
        createObjectStore: (n, opts) => { stores.set(n, { key: opts && opts.keyPath, rows: new Map() }); },
        transaction(names) {
          const tx = {};
          tx.objectStore = n => {
            const st = stores.get(n);
            return {
              put: (row, key) => { st.rows.set(st.key ? row[st.key] : key, structuredClone(row)); },
              getAll: () => request(() => [...st.rows.values()].map(r => structuredClone(r))),
              get: key => request(() => st.rows.get(key)),
            };
          };
          later(() => later(() => tx.oncomplete && tx.oncomplete()));
          return tx;
        },
      };
      req.result = db;
      if (fresh && req.onupgradeneeded) req.onupgradeneeded();
      req.onsuccess && req.onsuccess();
    });
    return req;
  },
};

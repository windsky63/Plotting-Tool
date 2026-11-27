// Session-scoped OCR results. Each transaction closes its connection; old
// sessions expire so this reload cache cannot grow indefinitely on disk.
const openDatabase = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('识别结果磁盘缓存不可用'));
    return;
  }
  const request = indexedDB.open('luotu-recognition-results', 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('pages', { keyPath: 'key' });
    store.createIndex('savedAt', 'savedAt');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('识别结果磁盘缓存被占用'));
});

const transaction = async (mode, run) => {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('pages', mode);
      let value;
      run(tx.objectStore('pages'), result => { value = result; });
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('识别结果缓存事务已取消'));
    });
  } finally {
    db.close();
  }
};

export const recognitionDiskStore = {
  write(key, data) {
    return transaction('readwrite', store => {
      store.put({ key, data, savedAt: Date.now() });
    });
  },
  read(key) {
    return transaction('readonly', (store, done) => {
      const request = store.get(key);
      request.onsuccess = () => done(request.result?.data ?? null);
    });
  },
  prune() {
    return transaction('readwrite', store => {
      const request = store.index('savedAt').openCursor(
        IDBKeyRange.upperBound(Date.now() - 3 * 24 * 60 * 60 * 1000)
      );
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
    });
  }
};

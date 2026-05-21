// Service Worker — Control Horario Rótulos Avanti
const CACHE_NAME = 'control-horario-v1';
const OFFLINE_QUEUE_KEY = 'offline-fichajes-queue';

const ASSETS_TO_CACHE = [
  './',
  './index.html'
];

// ─── Install: cache app shell ───────────────────────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

// ─── Activate: clean old caches ─────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// ─── Fetch: serve from cache, pass API requests through ─────
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // API requests to Google Apps Script: try network, queue if offline
  if (url.hostname === 'script.google.com') {
    if (event.request.method === 'POST') {
      event.respondWith(handleApiPost(event.request.clone()));
    }
    // GET requests to API: always try network
    return;
  }

  // App shell: cache-first
  event.respondWith(
    caches.match(event.request)
      .then(cached => cached || fetch(event.request))
      .catch(() => caches.match('./index.html'))
  );
});

async function handleApiPost(request) {
  try {
    const response = await fetch(request);
    return response;
  } catch (err) {
    // Offline: enqueue the request
    const body = await request.text();
    await enqueueRequest(request.url, body);
    return new Response(
      JSON.stringify({
        ok: false,
        offline: true,
        mensaje: 'Sin conexión. El fichaje se guardará y enviará automáticamente cuando recuperes la conexión.'
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

async function enqueueRequest(url, body) {
  const db = await openDB();
  const tx = db.transaction('queue', 'readwrite');
  const store = tx.objectStore('queue');
  store.add({ url, body, timestamp: Date.now() });
  return tx.complete;
}

// ─── Background Sync: send queued fichajes ──────────────────
self.addEventListener('sync', event => {
  if (event.tag === 'sync-fichajes') {
    event.waitUntil(syncQueue());
  }
});

async function syncQueue() {
  const db = await openDB();
  const tx = db.transaction('queue', 'readwrite');
  const store = tx.objectStore('queue');
  const items = await getAllFromStore(store);

  for (const item of items) {
    try {
      const response = await fetch(item.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: item.body
      });
      if (response.ok) {
        const tx2 = db.transaction('queue', 'readwrite');
        tx2.objectStore('queue').delete(item.id);
      }
    } catch (err) {
      // Still offline, keep in queue
    }
  }

  // Notify clients
  const clients = await self.clients.matchAll();
  clients.forEach(client => client.postMessage({ type: 'SYNC_COMPLETE' }));
}

// ─── Message: manual sync trigger ───────────────────────────
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SYNC_NOW') {
    syncQueue();
  }
});

// ─── IndexedDB helpers ───────────────────────────────────────
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('control-horario-offline', 1);
    request.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('queue')) {
        const store = db.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
        store.createIndex('timestamp', 'timestamp');
      }
    };
    request.onsuccess = e => resolve(e.target.result);
    request.onerror = e => reject(e.target.error);
  });
}

function getAllFromStore(store) {
  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onsuccess = e => resolve(e.target.result);
    request.onerror = e => reject(e.target.error);
  });
}

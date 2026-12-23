// Only static files listed by tools/cache_manifest.py. No page URLs or launch data.
const ROOT = self.registration.scope;
const STORE = 'phenome-assets-v1:' + new URL(ROOT).pathname;
const LIMIT = 128 * 1024 * 1024;
let current;
let inventory;
let writes = Promise.resolve();

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function loadIndex() {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2500);
  try {
    const response = await fetch(new URL('cache-index.json', ROOT), {
      cache: 'no-cache', signal: abort.signal, referrerPolicy: 'no-referrer'
    });
    if (!response.ok) return null;
    const files = await response.json();
    if (!Array.isArray(files['map.svg'])) return null;
    return files;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function refresh(event) {
  current = loadIndex();
  const snapshot = current;
  event.waitUntil(snapshot.then(files => {
    if (files && current === snapshot) return enqueue(() => reconcile(files));
  }));
}

function enqueue(task) {
  writes = writes.then(task).catch(() => { inventory = null; });
  return writes;
}

// FIFO by insertion, measured in uncompressed response bytes. Rebuild on worker restart.
async function reconcile(files) {
  const cache = await caches.open(STORE);
  const entries = new Map();
  let bytes = 0;
  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    const name = decodeURIComponent(url.pathname.slice(new URL(ROOT).pathname.length));
    const item = files[name];
    if (!item || item[0] !== url.searchParams.get('h')) {
      await cache.delete(request);
    } else {
      entries.set(request.url, item[1]);
      bytes += item[1];
    }
  }
  inventory = {cache, entries, bytes, files};
}

async function save(key, response, files, digest, size) {
  if (size > LIMIT || !response.ok || response.status !== 200 || response.redirected) return;
  const data = await response.clone().arrayBuffer();
  if (data.byteLength !== size) return;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  if (btoa(String.fromCharCode(...hash.slice(0, 16))).slice(0, 22) !== digest) return;
  await enqueue(async () => {
    if (files !== await current) return;
    if (inventory?.files !== files) await reconcile(files);
    const state = inventory;
    state.bytes -= state.entries.get(key) || 0;
    state.entries.delete(key);
    while (state.bytes + size > LIMIT && state.entries.size) {
      const [old, length] = state.entries.entries().next().value;
      await state.cache.delete(old);
      state.entries.delete(old);
      state.bytes -= length;
    }
    await state.cache.put(key, response);
    state.entries.set(key, size);
    state.bytes += size;
  });
}

async function serve(request, name, url, snapshot) {
  const files = await snapshot;
  const item = files?.[name];
  if (!Array.isArray(item)) return {response: await fetch(request)};
  const [digest, size] = item;
  // A new ?v= can arrive before the corresponding index during a Pages update.
  // Only fold a 3D asset version when this exact release confirms its digest.
  if (url.search) {
    const versions = files['@versions'] || {};
    const zone = Object.keys(versions).find(prefix => name.startsWith(prefix));
    if (url.searchParams.get('v') !== versions[zone]) {
      return {response: await fetch(request, {cache: 'no-cache'})};
    }
    if (name.startsWith('sys3d/assets/')) url.search = '';
  }
  url.searchParams.set('h', digest);
  const key = url.href;
  if (request.cache !== 'reload') {
    try {
      const hit = await (await caches.open(STORE)).match(key);
      if (hit) return {response: hit};
    } catch { /* Storage disabled or evicted. */ }
  }
  const response = await fetch(request, {cache: 'no-cache'});
  return {response, write: save(key, response.clone(), files, digest, size).catch(() => {})};
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(ROOT)) return;
  if (request.mode === 'navigate') {
    refresh(event);
    return;
  }
  if (request.cache === 'no-store' || request.headers.has('range')) return;
  const url = new URL(request.url);
  let name;
  try { name = decodeURIComponent(url.pathname.slice(new URL(ROOT).pathname.length)); }
  catch { return; }
  if (!/^(map\.svg$|(?:js|css|fonts|planshet|ship|sys3d)\/)/.test(name)) return;
  if (/^ship\/.*\.(svg|json)$/.test(name) && /^\?\d{13}$/.test(url.search)) url.search = '';
  if (url.search && !/^\?v=[\w.-]+$/.test(url.search)) return;
  if (!current) refresh(event);
  const result = serve(request, name, url, current);
  event.respondWith(result.then(r => r.response));
  event.waitUntil(result.then(r => r.write, () => {}));
});

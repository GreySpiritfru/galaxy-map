// Only static files listed by tools/cache_manifest.py. No page URLs or launch data.
const ROOT = self.registration.scope;
const STORE = 'phenome-assets-v1:' + new URL(ROOT).pathname;
const LIMIT = 128 * 1024 * 1024;
const PENDING_LIMIT = 8 * 1024 * 1024;
let pendingBytes = 0;
let current;
let inventory;
let writes = Promise.resolve();

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function loadIndex(signal) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener('abort', stop, {once: true});
  const timer = setTimeout(() => abort.abort(), 12000);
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
    signal.removeEventListener('abort', stop);
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function refresh(event) {
  current?.cancel.abort();
  const cancel = new AbortController();
  const first = loadIndex(cancel.signal);
  // One shared deadline per navigation, never a new delay for each module.
  const snapshot = current = {
    gate: Promise.race([first, delay(2500)]),
    retryAt: Infinity,
    cancel
  };
  snapshot.index = first.then(async files => {
    if (!files) {
      await delay(1000);
      if (current !== snapshot) return null;
      files = await loadIndex(cancel.signal);
    }
    snapshot.files = files;
    if (!files) {
      snapshot.retryAt = Date.now() + 15000;
      snapshot.cancel.abort();
    }
    return files;
  });
  event.waitUntil(snapshot.index.then(files => {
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
    if (files !== current.files) return;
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

function cacheKey(name, url, files) {
  const item = files[name];
  if (!Array.isArray(item)) return null;
  const [digest] = item;
  // A new ?v= can arrive before the corresponding index during a Pages update.
  // Only fold a 3D asset version when this exact release confirms its digest.
  if (url.search) {
    const versions = files['@versions'] || {};
    const zone = Object.keys(versions).find(prefix => name.startsWith(prefix));
    if (url.searchParams.get('v') !== versions[zone]) {
      return null;
    }
    if (name.startsWith('sys3d/assets/')) url.search = '';
  }
  url.searchParams.set('h', digest);
  return url.href;
}

// Keep only a bounded amount of early responses while the index catches up.
// The page reads its own branch immediately. Preserve the original Response
// (including its URL and MIME type) for Cache.put.
async function saveEarly(response, name, url, snapshot) {
  const reader = response.clone().body.getReader();
  const signal = snapshot.cancel.signal;
  let bytes = 0;
  const cancel = () => {
    reader.cancel().catch(() => {});
    response.body.cancel().catch(() => {});
    pendingBytes -= bytes;
    bytes = 0;
  };
  signal.addEventListener('abort', cancel, {once: true});
  const timer = setTimeout(cancel, 30000);
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (signal.aborted || response.bodyUsed) return;
      if (done) break;
      if (pendingBytes + value.byteLength > PENDING_LIMIT) return cancel();
      bytes += value.byteLength;
      pendingBytes += value.byteLength;
    }
    const files = await snapshot.index;
    if (!files || signal.aborted || response.bodyUsed) return;
    const key = cacheKey(name, url, files);
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    if (key) await save(key, response, files, ...files[name]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    pendingBytes -= bytes;
  }
}

async function serve(request, name, url, snapshot) {
  await snapshot.gate;
  if (!snapshot.files) {
    const response = await fetch(request, {cache: 'no-cache'});
    if (snapshot === current && !snapshot.cancel.signal.aborted &&
        response.status === 200 && response.body && pendingBytes < PENDING_LIMIT) {
      return {response, write: saveEarly(response.clone(), name, url, snapshot).catch(() => {})};
    }
    return {response};
  }
  const files = snapshot.files;
  const key = cacheKey(name, url, files);
  if (!key) return {response: await fetch(request, {cache: 'no-cache'})};
  if (request.cache !== 'reload') {
    try {
      const hit = await (await caches.open(STORE)).match(key);
      if (hit) return {response: hit};
    } catch { /* Storage disabled or evicted. */ }
  }
  const response = await fetch(request, {cache: 'no-cache'});
  return {response, write: save(key, response.clone(), files, ...files[name]).catch(() => {})};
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
  if (!current || Date.now() >= current.retryAt) refresh(event);
  const result = serve(request, name, url, current);
  event.respondWith(result.then(r => r.response));
  event.waitUntil(result.then(r => r.write, () => {}));
});

export function captureWikiGasConfig() {
  try {
    const raw = new URLSearchParams(location.hash.slice(1)).get('gas') ||
      sessionStorage.getItem('wiki-gas-config');
    if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const {u, t} = JSON.parse(atob(raw.replaceAll('-', '+').replaceAll('_', '/')));
    if (typeof u !== 'string' || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) ||
        typeof t !== 'string' || !/^\d+\.[0-9a-f]{64}$/.test(t)) return null;
    try { sessionStorage.setItem('wiki-gas-config', raw); } catch { /* The fragment still works. */ }
    return {u, t, raw};
  } catch {
    return null;
  }
}

// A map reply-keyboard launch can submit the first packet in the same WebView.
export function mapArticleUrl(article, module = '') {
  return mapDraftUrl({article, module}, [article, module]);
}

function mapDraftStorage(scope, keyParts) {
  return {
    storage: /^[a-f0-9]{32}$/.test(scope) ? localStorage : sessionStorage,
    key: 'wiki-map-draft:' + JSON.stringify([scope, ...keyParts]),
  };
}

export function restartMapWikiDraft() {
  const url = new URL(location.href);
  const params = url.searchParams;
  const character = params.get('character');
  const parts = character ? ['character', character] : [params.get('article') || '', params.get('module') || ''];
  const {storage, key} = mapDraftStorage(params.get('draftScope') || '', parts);
  const run = newRun();
  storage.setItem(key, run);
  params.set('run', run);
  location.replace(url.href);
}

function mapDraftUrl(selection, keyParts) {
  const url = new URL('wiki-editor/', location.href);
  const scope = new URLSearchParams(location.search).get('draftScope') || '';
  let run;
  try {
    const {storage, key} = mapDraftStorage(scope, keyParts);
    run = storage.getItem(key);
    const draft = JSON.parse(localStorage.getItem('wiki-editor:' + run) || 'null');
    if (!/^[a-f0-9]{24}$/.test(run || '') || !draft || draft.packets ||
        (!draft.gasPacket && Object.entries(selection).some(([field, value]) => draft[field] !== value))) {
      run = newRun();
      storage.setItem(key, run);
    }
  } catch {
    run = newRun();
  }
  url.search = new URLSearchParams({run, from:'map', ...selection});
  if (/^[a-f0-9]{32}$/.test(scope)) url.searchParams.set('draftScope', scope);
  const gas = captureWikiGasConfig();
  if (gas) url.hash = 'gas=' + gas.raw;
  return url.href;
}

export function openMapArticle(article, module) {
  if (window.dispatchEvent(new Event('wiki-editor-open', {cancelable: true}))) {
    location.assign(mapArticleUrl(article, module));
  }
}

export function openMapSheet(character) {
  if (window.dispatchEvent(new Event('wiki-editor-open', {cancelable: true}))) {
    location.assign(mapDraftUrl({character}, ['character', character]));
  }
}

function newRun() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashWikiBytes(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function packWikiRequest(request, run = newRun()) {
  const bytes = new TextEncoder().encode(JSON.stringify(request));
  const chunkSize = 2800;
  const n = Math.ceil(bytes.length / chunkSize);
  if (n > 512) throw Error('Правка превышает 1,4 МБ. Предложи её отдельными разделами.');
  const hash = await hashWikiBytes(bytes);
  return Array.from({length: n}, (_, i) => {
    const data = btoa(String.fromCharCode(...bytes.subarray(i * chunkSize, (i + 1) * chunkSize)));
    return {t:'wiki_article', run, i:i+1, n, hash, data};
  });
}

// A map reply-keyboard launch can submit the first packet in the same WebView.
export function mapArticleUrl(article, module = '') {
  return mapDraftUrl({article, module}, [article, module]);
}

function mapDraftUrl(selection, keyParts) {
  const url = new URL('wiki-editor/', location.href);
  const scope = new URLSearchParams(location.search).get('draftScope') || '';
  const key = 'wiki-map-draft:' + JSON.stringify([scope, ...keyParts]);
  let run;
  try {
    const storage = /^[a-f0-9]{32}$/.test(scope) ? localStorage : sessionStorage;
    run = storage.getItem(key);
    const draft = JSON.parse(localStorage.getItem('wiki-editor:' + run) || 'null');
    if (!/^[a-f0-9]{24}$/.test(run || '') || !draft || draft.packets ||
        Object.entries(selection).some(([field, value]) => draft[field] !== value)) {
      run = newRun();
      storage.setItem(key, run);
    }
  } catch {
    run = newRun();
  }
  url.search = new URLSearchParams({run, from:'map', ...selection});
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

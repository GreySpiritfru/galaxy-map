// A map reply-keyboard launch can submit the first packet in the same WebView.
export function mapArticleUrl(article, module = '') {
  const url = new URL('wiki-editor/', location.href);
  const scope = new URLSearchParams(location.search).get('draftScope') || '';
  const key = 'wiki-map-draft:' + JSON.stringify([scope, article, module]);
  let run;
  try {
    const storage = /^[a-f0-9]{32}$/.test(scope) ? localStorage : sessionStorage;
    run = storage.getItem(key);
    const draft = JSON.parse(localStorage.getItem('wiki-editor:' + run) || 'null');
    if (!/^[a-f0-9]{24}$/.test(run || '') || !draft || draft.packets || draft.article !== article || draft.module !== module) {
      run = newRun();
      storage.setItem(key, run);
    }
  } catch {
    run = newRun();
  }
  url.search = new URLSearchParams({run, from:'map', article, module});
  return url.href;
}

export function openMapArticle(article, module) {
  if (window.dispatchEvent(new Event('wiki-editor-open', {cancelable: true}))) {
    location.assign(mapArticleUrl(article, module));
  }
}

function newRun() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
}

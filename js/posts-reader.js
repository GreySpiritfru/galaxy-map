const SESSION_KEY = 'phenomeReaderSession';
const STATE_KEY = 'phenomeReaderState';
const GAS_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const ALLOWED_GAS_SHA256 = '4e99f4048edd8cccdab88ae9537659a9df5cc05c177e83a932f2e315d3a5195e';
const TOPICS = {bezdna: 'Бездна', politics: 'Политическая', povsednev: 'Повседневность'};
const PAGE_SIZE = 30;
const NEW_PASS = 'Новый пропуск можно получить командой «посты» в личке бота.';
const INVALID_SESSION = new Set(['revoked', 'session_expired', 'invalid_session']);

let entry = window.__takeReaderEntry?.() ?? null;

const validGasUrl = url => typeof url === 'string' && GAS_URL.exec(url)?.[0] === url;

async function isAllowedGasUrl(url) {
  if (!validGasUrl(url) || !crypto?.subtle) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return hex === ALLOWED_GAS_SHA256;
}

function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function writeStorage(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function validSession(s) {
  return !!s && validGasUrl(s.u) &&
    typeof s.token === 'string' && /^[0-9a-f]{64,128}$/.exec(s.token)?.[0] === s.token &&
    ['sessionId', 'tag', 'role'].every(key => typeof s[key] === 'string' && s[key].length > 0) &&
    Number.isSafeInteger(s.exp) && s.exp > Math.floor(Date.now() / 1000) && s.exp <= 8.64e12;
}

function getSession() {
  const saved = readStorage(SESSION_KEY);
  if (validSession(saved)) return saved;
  writeStorage(SESSION_KEY, null);
  return null;
}

export const hasReaderSession = () => !!getSession();

function sameSession(a, b) {
  return !!a && !!b && a.token === b.token && a.u === b.u;
}

function readPosition() {
  const saved = readStorage(STATE_KEY);
  return {
    topic: Object.hasOwn(TOPICS, saved?.topic) ? saved.topic : 'bezdna',
    scrollByTopic: Object.fromEntries(Object.keys(TOPICS).map(topic => {
      const top = saved?.scrollByTopic?.[topic];
      return [topic, Number.isFinite(top) && top > 0 ? top : 0];
    })),
  };
}

async function request(url, body) {
  if (!await isAllowedGasUrl(url)) throw new Error('invalid_url');
  const response = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'text/plain;charset=UTF-8'},
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('unavailable');
  const data = await response.json();
  if (data?.ok !== true) throw new Error(data?.error || 'unavailable');
  return data;
}

const overlay = document.getElementById('postsReaderOverlay');
const close = document.getElementById('readerCloseBtn');
const refresh = document.getElementById('readerRefreshBtn');
const logout = document.getElementById('readerLogoutBtn');
const confirmation = document.getElementById('readerLogoutConfirm');
const status = document.getElementById('readerStatus');
const tabs = document.getElementById('readerTopics');
const feed = document.getElementById('readerFeed');
const list = document.getElementById('readerPosts');
const footer = document.getElementById('readerFooter');
const position = readPosition();
let cache = freshCache(null);
let exchanging = false;
let screenMessage = '';
let opener;
let saveTimer;

function freshCache(session) {
  return {session, manifest: null, manifestRequest: null, pages: new Map()};
}

function updateSession(session) {
  writeStorage(SESSION_KEY, session);
  cache = freshCache(session);
  document.dispatchEvent(new Event('reader-state-change'));
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  node.className = className;
  if (value != null) node.textContent = value;
  return node;
}

function button(label, action) {
  const node = element('button', 'reader-button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

const date = new Intl.DateTimeFormat('ru-RU', {day: '2-digit', month: '2-digit'});
const timestamp = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function postCard(post) {
  const card = element('article', 'reader-post');
  const meta = element('header', 'reader-post-meta');
  const author = element('strong', post.isAnonymous ? 'reader-anonymous' : '', post.author);
  const time = new Date(post.created * 1000);
  meta.append(author);
  if (Number.isFinite(time.getTime())) {
    const label = element('time', '', timestamp.format(time));
    label.dateTime = time.toISOString();
    meta.append(label);
  }
  if (post.edited) meta.append(element('span', '', 'ред.'));
  if (post.src === 'vk') meta.append(element('span', '', 'VK'));
  card.append(meta, element('div', 'reader-post-text', post.text));
  if (post.filesCount > 0 || post.media) {
    const media = element('div', 'reader-media');
    media.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m3 17 5-4 3 2 4-5 6 6"/></svg>';
    media.append(post.filesCount > 0 ? 'Фото: ' + post.filesCount : 'Вложение');
    card.append(media);
  }
  return card;
}

const tabButtons = Object.entries(TOPICS).map(([topic, label], index) => {
  const tab = button(label, () => selectTopic(topic));
  const count = element('span', 'reader-topic-count');
  tab.append(count);
  tab.id = 'readerTopic-' + topic;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', feed.id);
  tab.addEventListener('keydown', event => {
    const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabButtons.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabButtons[(next + tabButtons.length) % tabButtons.length];
    selectTopic(target.topic);
    target.tab.focus();
  });
  tabs.append(tab);
  return {topic, tab, count};
});

function renderHeader() {
  const session = screenMessage ? null : cache.session;
  status.textContent = session ? session.tag + ' · до ' + date.format(session.exp * 1000) : '';
  tabs.hidden = refresh.hidden = logout.hidden = !session;
  for (const {topic, tab, count} of tabButtons) {
    const selected = position.topic === topic;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    count.textContent = cache.manifest?.topics?.[topic]?.count ?? '';
  }
  if (session) {
    feed.setAttribute('role', 'tabpanel');
    feed.setAttribute('aria-labelledby', 'readerTopic-' + position.topic);
  } else {
    feed.removeAttribute('role');
    feed.removeAttribute('aria-labelledby');
  }
}

function message(text) {
  return element('p', 'reader-message', text);
}

function renderFeed(restore = false) {
  if (!isPostsReaderOpen()) return;
  renderHeader();
  const topic = position.topic;
  const page = cache.pages.get(topic);
  if (footer.contains(document.activeElement)) feed.focus({preventScroll: true});
  if (restore || screenMessage) list.replaceChildren(...(screenMessage ? [] : page?.cards || []));
  footer.replaceChildren();
  if (screenMessage) {
    footer.append(message(screenMessage));
    if (!exchanging && hasReaderSession()) footer.append(button('Открыть текущую сессию', openPostsReader));
    return;
  }
  if (page?.busy) {
    if (page.ready) {
      const loading = button('Загрузка…', () => {});
      loading.disabled = true;
      footer.append(loading);
    } else footer.append(message('Загрузка…'));
  } else if (page?.error) {
    footer.append(message(page.error), button('Повторить', () => loadPage(topic, page.restore)));
  } else if (page?.cursor) {
    footer.append(button('Загрузить ещё 30 постов', () => loadPage(topic)));
  } else if (page?.ready) {
    footer.append(message('Начало темы — показаны все посты'));
  }
  if (restore) feed.scrollTop = position.scrollByTopic[topic];
}

async function sessionRequest(session, body) {
  try {
    return await request(session.u, {...body, token: session.token});
  } catch (error) {
    if (INVALID_SESSION.has(error.message) && sameSession(session, cache.session)) {
      if (sameSession(session, readStorage(SESSION_KEY))) updateSession(null);
      else cache = freshCache(null);
      screenMessage = 'Пропуск отозван или истёк. ' + NEW_PASS;
      confirmation.hidden = true;
      renderFeed(true);
    }
    throw error;
  }
}

async function ensureManifest(current) {
  if (current.manifest) return;
  current.manifestRequest ??= sessionRequest(current.session, {action: 'manifest'})
    .then(({manifest}) => { current.manifest = manifest; })
    .finally(() => { current.manifestRequest = null; });
  await current.manifestRequest;
}

async function loadPage(topic, restore = false) {
  const current = cache;
  if (!current.session || screenMessage) return;
  if (!sameSession(current.session, getSession())) {
    openPostsReader();
    return;
  }
  let page = current.pages.get(topic);
  if (!page) {
    page = {cards: [], cursor: null, ready: false};
    current.pages.set(topic, page);
  }
  if (page.busy) return;
  page.busy = true;
  page.error = '';
  page.restore = restore;
  const visible = () => current === cache && position.topic === topic && isPostsReaderOpen();
  const targetTop = restore ? position.scrollByTopic[topic] : 0;
  if (visible()) renderFeed();
  try {
    await ensureManifest(current);
    if (current !== cache) return;
    do {
      const data = await sessionRequest(current.session, {
        action: 'page', topic, limit: PAGE_SIZE, ...page.cursor,
      });
      if (current !== cache) return;
      const cards = data.posts.map(postCard);
      page.cards.push(...cards);
      page.ready = true;
      page.cursor = data.hasMore ? data.nextCursor : null;
      if (!visible()) break;
      list.append(...cards);
      // Load earlier pages when the previous position is beyond the first page.
    } while (restore && page.cursor && list.offsetHeight < targetTop + feed.clientHeight);
    page.restore = restore && !visible() && !!page.cursor;
  } catch {
    page.error = 'Не удалось загрузить посты. Проверь подключение и попробуй снова.';
  } finally {
    page.busy = false;
    if (visible()) renderFeed(restore);
  }
}

function showTopic(topic) {
  position.topic = topic;
  renderFeed(true);
  const page = cache.pages.get(topic);
  if (!page || (page.restore && !page.error)) void loadPage(topic, true);
}

function savePosition() {
  clearTimeout(saveTimer);
  if (!isPostsReaderOpen()) return;
  const page = cache.pages.get(position.topic);
  if (!screenMessage && page?.ready && !page.restore) {
    position.scrollByTopic[position.topic] = feed.scrollTop;
  }
  writeStorage(STATE_KEY, position);
}

function selectTopic(topic) {
  savePosition();
  showTopic(topic);
  writeStorage(STATE_KEY, position);
}

export const isPostsReaderOpen = () => overlay.classList.contains('open');

function showReader() {
  if (!isPostsReaderOpen()) {
    opener = document.activeElement;
    overlay.classList.add('open');
    document.dispatchEvent(new Event('reader-change'));
  }
}

export function openPostsReader() {
  showReader();
  if (exchanging) return;
  confirmation.hidden = true;
  const session = getSession();
  if (!sameSession(cache.session, session)) cache = freshCache(session);
  screenMessage = session ? '' : 'Пропуск истёк или отсутствует. ' + NEW_PASS;
  if (session) showTopic(position.topic);
  else {
    document.dispatchEvent(new Event('reader-state-change'));
    renderFeed(true);
  }
  if (!overlay.contains(document.activeElement)) close.focus({preventScroll: true});
}

export function closePostsReader() {
  if (!isPostsReaderOpen()) return;
  savePosition();
  confirmation.hidden = true;
  overlay.classList.remove('open');
  list.replaceChildren();
  footer.replaceChildren();
  if (!opener?.isConnected || !opener.getClientRects().length || opener.closest('.p-menu')) {
    opener = document.getElementById('planshetBrand');
  }
  opener?.focus({preventScroll: true});
  document.dispatchEvent(new Event('reader-change'));
}

async function exchange(value) {
  exchanging = true;
  screenMessage = 'Вход в читалку…';
  showReader();
  renderFeed(true);
  let link;
  try {
    if (!/^[\w-]+={0,2}$/.test(value)) throw new Error('invalid_code');
    link = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')));
    if (!await isAllowedGasUrl(link?.u) ||
        typeof link.c !== 'string' || /^[0-9a-f]{32,128}$/.exec(link.c)?.[0] !== link.c) throw new Error('invalid_code');
  } catch {
    exchanging = false;
    screenMessage = 'Ссылка входа повреждена. ' + NEW_PASS;
    renderFeed(true);
    return;
  }
  try {
    const {token, sessionId, tag, role, exp} = await request(link.u, {action: 'exchange', code: link.c});
    const session = {u: link.u, token, sessionId, tag, role, exp};
    if (!validSession(session)) throw new Error('unavailable');
    exchanging = false;
    updateSession(session);
    if (!hasReaderSession()) {
      screenMessage = 'Браузер не смог сохранить пропуск. ' + NEW_PASS;
      renderFeed(true);
    } else if (isPostsReaderOpen()) openPostsReader();
  } catch (error) {
    exchanging = false;
    const linkError = ['invalid_code', 'code_expired', 'invalid_url'].includes(error.message);
    screenMessage = (linkError ? 'Ссылка уже использована или просрочена. ' : 'Не удалось войти в читалку. ') + NEW_PASS;
    renderFeed(true);
  }
}

export function initPostsReader() {
  getSession();
  refresh.addEventListener('click', () => {
    position.scrollByTopic[position.topic] = 0;
    writeStorage(STATE_KEY, position);
    cache = freshCache(cache.session);
    openPostsReader();
  });
  logout.addEventListener('click', () => {
    confirmation.hidden = false;
    document.getElementById('readerLogoutCancel').focus();
  });
  document.getElementById('readerLogoutCancel').addEventListener('click', () => {
    confirmation.hidden = true;
    logout.focus();
  });
  document.getElementById('readerLogoutSubmit').addEventListener('click', () => {
    const session = getSession();
    closePostsReader();
    updateSession(null);
    if (session) void request(session.u, {action: 'logout', token: session.token}).catch(() => {});
  });
  overlay.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const stops = [...overlay.querySelectorAll('button:not(:disabled), [tabindex="0"]')]
      .filter(node => node.tabIndex >= 0 && node.getClientRects().length);
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (event.target !== edge) return;
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
  });
  feed.addEventListener('scroll', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePosition, 120);
  }, {passive: true});
  window.addEventListener('pagehide', () => { if (isPostsReaderOpen()) savePosition(); });
  window.addEventListener('storage', event => {
    if (event.key !== SESSION_KEY && event.key !== null) return;
    cache = freshCache(getSession());
    document.dispatchEvent(new Event('reader-state-change'));
    if (isPostsReaderOpen() && !exchanging) {
      confirmation.hidden = true;
      openPostsReader();
    }
  });
  const value = entry;
  entry = null;
  if (value !== null) void exchange(value);
}

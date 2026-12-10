import { wakePanel } from './panel-idle.js?v=279';

const SESSION_KEY = 'phenomeReaderSession';
const STATE_KEY = 'phenomeReaderState';
const GAS_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const ALLOWED_GAS_SHA256 = '4e99f4048edd8cccdab88ae9537659a9df5cc05c177e83a932f2e315d3a5195e';
const TOPICS = {bezdna: 'Бездна', politics: 'Бундовая', povsednev: 'Повседневность'};
const PAGE_SIZES = [10, 20, 50, 100];
const DEFAULT_PAGE_SIZE = 20;
const API_MAX_LIMIT = 50;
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
    topic: (saved?.topic === 'all' || Object.hasOwn(TOPICS, saved?.topic)) ? saved.topic : 'bezdna',
    pageSize: PAGE_SIZES.includes(saved?.pageSize) ? saved.pageSize : DEFAULT_PAGE_SIZE,
    bottomByTopic: Object.fromEntries([...Object.keys(TOPICS), 'all'].map(topic => {
      const bottom = saved?.bottomByTopic?.[topic];
      return [topic, Number.isFinite(bottom) && bottom > 0 ? bottom : 0];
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


const byId = id => document.getElementById(id);
const overlay = byId('postsReaderOverlay');
const close = byId('readerCloseBtn');
const filter = byId('readerFilter');
const filterButton = byId('readerFilterBtn');
const confirmation = byId('readerLogoutConfirm');
const topicInput = byId('readerTopics');
const search = byId('readerSearch');
const clear = byId('readerClear');
const term = byId('readerTerm');
const feed = byId('readerFeed');
const older = byId('readerOlder');
const list = byId('readerPosts');
const jumpBtn = byId('readerJumpBtn');
const pageSizeInput = byId('readerPageSize');
const footer = byId('readerFooter');
const topicNames = {all: 'Все темы', ...TOPICS};
const position = readPosition();
let cache = freshCache(null);
let query = '';
let applied = emptyCriteria(position.topic);
let draft;
let active;
let exchanging = false;
let screenMessage = '';
let opener;
let saveTimer;
let searchTimer;
let scrollReference = 0;
let lastScrollTop = 0;
let jumpUntil = 0;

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
const timeOfDay = new Intl.DateTimeFormat('ru-RU', {hour: '2-digit', minute: '2-digit'});
const normalize = value => value.normalize('NFKC').replace(/[’‘ʼ\x60＇]/g, "'").toLowerCase().replace(/ё/g, 'е');
const wordPattern = /[\p{L}\p{N}]+(?:['’‘ʼ\x60＇][\p{L}\p{N}]+)*/gu;
// Keep the stemmer aligned with GAS reader-ru-v1 so inflected hits can anchor a snippet.
function russianStem(word) {
  const vowel = /[аеиоуыэюя]/;
  const first = word.search(vowel);
  if (first < 0) return word;
  const rv = first + 1;
  const nextRegion = start => {
    const boundary = word.slice(start).search(/[аеиоуыэюя][^аеиоуыэюя]/);
    return boundary < 0 ? word.length : start + boundary + 2;
  };
  const r2 = nextRegion(nextRegion(0));
  let tail = word.slice(rv);
  function remove(suffix, needsAYa) {
    const match = tail.match(suffix);
    if (!match || (needsAYa && !/[ая]$/.test(tail.slice(0, match.index)))) return false;
    tail = tail.slice(0, match.index);
    return true;
  }
  if (!remove(/(?:ившись|ывшись|ивши|ывши|ив|ыв)$/)
      && !remove(/(?:вшись|вши|в)$/, true)) {
    remove(/(?:ся|сь)$/);
    if (remove(/(?:ими|ыми|его|ого|ему|ому|ее|ие|ые|ое|ей|ий|ый|ой|ем|им|ым|ом|их|ых|ую|юю|ая|яя|ою|ею)$/)) {
      if (!remove(/(?:ивш|ывш|ующ)$/)) remove(/(?:ем|нн|вш|ющ|щ)$/, true);
    } else if (!remove(/(?:ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю)$/)
        && !remove(/(?:ете|йте|ешь|нно|ла|на|ли|й|л|ем|н|ло|но|ет|ют|ны|ть)$/, true)) {
      remove(/(?:иями|ями|ами|ией|иям|ием|иях|ев|ов|ие|ье|еи|ии|ей|ой|ий|ям|ем|ам|ом|ах|ях|ию|ью|ия|ья|а|е|и|й|о|у|ы|ь|ю|я)$/);
    }
  }
  remove(/и$/);
  const derivation = tail.match(/ость?$/);
  if (derivation && rv + derivation.index >= r2) tail = tail.slice(0, derivation.index);
  if (!/нн$/.test(tail) && !remove(/ь$/)) remove(/ейше?$/);
  if (/нн$/.test(tail)) tail = tail.slice(0, -1);
  return word.slice(0, rv) + tail;
}
function wordKey(word) {
  const key = normalize(word);
  return /^[а-я]+$/.test(key) ? russianStem(key) : key;
}

function wordKeys(value) {
  return new Set((normalize(value).match(wordPattern) || []).map(wordKey));
}

function matchingSpans(value, keys) {
  if (!keys.size) return [];
  return [...value.matchAll(wordPattern)].filter(match => keys.has(wordKey(match[0])));
}

function highlighted(value, keys) {
  const fragment = document.createDocumentFragment();
  let end = 0;
  for (const match of matchingSpans(value, keys)) {
    fragment.append(value.slice(end, match.index), element('mark', '', match[0]));
    end = match.index + match[0].length;
  }
  fragment.append(value.slice(end));
  return fragment;
}

function textWindow(value, q) {
  if (!q || value.length <= 480) return value;
  const hit = matchingSpans(value, wordKeys(q))[0];
  const index = hit?.index ?? 0;
  const paragraph = value.lastIndexOf('\n', index - 1) + 1;
  let start = Math.max(paragraph, index - 140);
  if (start > paragraph) {
    const boundary = value.indexOf(' ', start);
    if (boundary >= 0 && boundary < index) start = boundary + 1;
  }
  const nextParagraph = value.indexOf('\n', index);
  const twoParagraphs = nextParagraph < 0 ? -1 : value.indexOf('\n', nextParagraph + 1);
  const end = Math.min(value.length, twoParagraphs < 0 ? Infinity : twoParagraphs,
    Math.max(start + 440, index + (hit?.[0].length ?? 0)));
  return (start ? '…' : '') + value.slice(start, end).trim() + (end < value.length ? '…' : '');
}

function postMeta(post, topic, merged, tag = 'header') {
  const meta = element(tag, 'reader-post-meta');
  meta.append(element('strong', post.isAnonymous ? 'reader-anonymous' : '', post.author));
  const when = new Date(post.created * 1000);
  if (Number.isFinite(when.getTime())) {
    const label = element('time', '', date.format(when) + ' ' + timeOfDay.format(when) +
      (merged ? ' · ' + TOPICS[topic] : ''));
    label.dateTime = when.toISOString();
    meta.append(label);
  }
  if (post.edited) meta.append(element('span', '', 'ред.'));
  if (post.src === 'vk') meta.append(element('span', '', 'VK'));
  return meta;
}

function postCard(post, topic, state) {
  const card = element('article', 'reader-post');
  const value = post.text ?? '';
  const snippet = textWindow(value, state.q);
  const body = element('div', 'reader-post-text');
  body.append(highlighted(snippet, state.keys));
  card.append(postMeta(post, topic, state.merged));
  const names = state.criteria.chars.filter(id => post.acting?.includes(id))
    .map(id => state.characters.get(id)).filter(Boolean);
  if (names.length) card.append(element('div', 'reader-role',
    (names.length === 1 ? 'Персонаж: ' : 'Персонажи: ') + names.join(', ')));
  card.append(body);
  if (snippet !== value) {
    let expanded = false;
    const toggle = button('Развернуть целиком', () => {
      expanded = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? 'Свернуть' : 'Развернуть целиком';
      body.replaceChildren(highlighted(expanded ? value : snippet, state.keys));
      if (!expanded && card.getBoundingClientRect().top < feed.getBoundingClientRect().top) {
        card.scrollIntoView({block: 'start'});
      }
    });
    toggle.setAttribute('aria-expanded', 'false');
    card.append(toggle);
  }
  if (post.filesCount > 0 || post.media) {
    card.append(element('div', 'reader-media', post.filesCount > 0 ? 'Фото: ' + post.filesCount : 'Вложение'));
  }
  return card;
}

function preview(post, topic, state) {
  const toggle = button('', () => {
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!expanded));
    arrow.textContent = expanded ? '▾' : '▴';
    if (expanded && toggle.getBoundingClientRect().top < feed.getBoundingClientRect().top) {
      toggle.scrollIntoView({block: 'nearest'});
    }
  });
  const meta = postMeta(post, topic, false, 'span');
  const body = element('span', 'reader-preview-text');
  body.append(highlighted(post.text ?? '', state.keys));
  const arrow = element('span', 'reader-preview-arrow', '▾');
  arrow.setAttribute('aria-hidden', 'true');
  toggle.classList.add('reader-preview');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.append(meta, body, arrow);
  if (post.filesCount > 0 || post.media) {
    const media = element('span', 'reader-preview-media', post.filesCount > 0 ? 'Фото: ' + post.filesCount : 'Вложение');
    toggle.append(media);
  }
  return toggle;
}

const plural = new Intl.PluralRules('ru');
function rangeBlock(state, prev, next) {
  const {topic} = prev;
  const stream = state.streams.get(topic);
  let fromOrd = prev.post.ord + 1;
  let toOrd = next.post.ord - 1;
  const count = toOrd - fromOrd + 1;
  const rev = stream.rev;
  const region = element('div', 'reader-gap');
  const line = element('div', 'reader-gap-line');
  const previews = element('div', 'reader-previews');
  const controls = element('div', 'reader-range-controls');
  const label = '+' + count + ' ' + ({one: 'пост', few: 'поста'}[plural.select(count)] || 'постов') + ' ▾';
  let more = true;
  let loaded = false;
  let busy = false;
  let error = false;
  const toggle = button(label, () => {
    previews.hidden = !previews.hidden;
    toggle.textContent = previews.hidden ? label : 'Свернуть ▴';
    toggle.setAttribute('aria-expanded', String(!previews.hidden));
    if (!previews.hidden && !loaded && !busy) void load();
  });
  toggle.setAttribute('aria-expanded', 'false');
  previews.hidden = true;
  previews.append(controls);
  line.append(toggle);
  region.append(line, previews);

  async function load() {
    busy = true;
    controls.replaceChildren(message('Загрузка…'));
    try {
      const data = await sessionRequest(state.owner.session, {action: 'range', topic, rev, fromOrd, toOrd, order: 'asc', limit: 30});
      if (state.owner !== cache) return;
      const asc = data.order === 'asc';
      const items = (asc ? data.posts : data.posts.slice().reverse()).map(post => preview(post, topic, state));
      if (asc || !loaded) controls.before(...items);
      else previews.prepend(...items);
      more = data.hasMore;
      if (asc) fromOrd = data.nextFromOrd;
      else toOrd = data.nextToOrd;
      loaded = true;
      error = false;
    } catch (reason) {
      if (reason.message === 'stale_cursor' && isCurrent(state)) {
        reloadArchive(state);
        return;
      }
      error = true;
    } finally {
      busy = false;
      controls.replaceChildren();
      if (error) controls.append(message('Не удалось загрузить пропущенные посты'));
      if (error || more) controls.append(button(error ? 'Повторить' : 'Показать ещё', load));
    }
  }
  return region;
}

function emptyCriteria(topic) {
  return {topic, pageSize: position.pageSize, chars: [], terms: [], mode: 'any'};
}

const maxScrollTop = () => Math.max(0, feed.scrollHeight - feed.clientHeight);
const bottomOffset = () => Math.max(0, maxScrollTop() - feed.scrollTop);

function updateHeaderVisibility() {
  overlay.classList.remove('reader-header-hidden');
  scrollReference = lastScrollTop = feed.scrollTop;
}

function updateJumpButton() {
  const session = screenMessage ? null : cache.session;
  const max = maxScrollTop();
  const visible = !!session && !!active?.rows.length && max > 24;
  jumpBtn.hidden = !visible;
  if (!visible) return;
  const dir = feed.scrollTop > max * 0.5 ? 'up' : 'down';
  jumpBtn.dataset.dir = dir;
  jumpBtn.setAttribute('aria-label', dir === 'up' ? 'К старым постам' : 'К новым постам');
}

function capabilities(topic) {
  return topic === 'all' ? Object.keys(TOPICS).some(key => capabilities(key)) :
    !!cache.manifest?.topics?.[topic]?.search;
}

function renderHeader() {
  const session = screenMessage ? null : cache.session;
  const searchable = !!session && capabilities(applied.topic);
  byId('readerSearchBox').hidden = !searchable;
  byId('readerHeading').hidden = searchable;
  filterButton.hidden = !session || !cache.manifest;
  filterButton.textContent = searchable ? 'Фильтр' : 'Темы';
  const criteria = filter.hidden ? applied : draft;
  const count = criteria.chars.length + criteria.terms.length;
  if (searchable && count) filterButton.textContent += ' · ' + count;
  search.placeholder = 'Поиск · ' + topicNames[applied.topic];
  clear.hidden = !search.value;
  byId('readerStatus').textContent = session ? session.tag + ' · до ' + date.format(session.exp * 1000) : '';
  updateJumpButton();
}

function renderDraft() {
  byId('readerCriteria').hidden = !capabilities(draft.topic);
  renderHeader();
  const canScene = draft.chars.length > 0;
  for (const node of modes.children) {
    node.disabled = node.dataset.mode === 'scene' && !canScene;
    node.setAttribute('aria-pressed', String(node.dataset.mode === draft.mode));
  }
  const chips = byId('readerChips');
  const entries = [
    ...draft.chars.map(id => ['chars', id, byId('readerCharacterOptions').querySelectorAll('input')]),
    ...draft.terms.map(value => ['terms', value, null]),
  ];
  chips.replaceChildren(...entries.map(([key, value, options]) => {
    const option = options && [...options].find(input => input.value === value);
    const label = option?.parentElement.textContent || value;
    const chip = button(label + ' ×', () => {
      draft[key] = draft[key].filter(item => item !== value);
      if (option) option.checked = false;
      if (!draft.chars.length && draft.mode === 'scene') draft.mode = 'any';
      renderDraft();
      (chips.querySelector('button') || byId('readerCharacters').querySelector('summary')).focus();
    });
    chip.classList.add('reader-chip');
    chip.setAttribute('aria-label', 'Убрать ' + label);
    return chip;
  }));
  for (const input of byId('readerCharacterOptions').querySelectorAll('input')) {
    input.disabled = !input.checked && draft.chars.length >= 8;
  }
}

function setFilter(open) {
  if (open) {
    search.blur();
    draft = structuredClone(applied);
    const topics = cache.manifest?.topics ?? {};
    const counts = Object.keys(TOPICS).map(topic => topics[topic]?.count);
    topicInput.replaceChildren(...Object.entries(topicNames).map(([topic, label]) => {
      const count = topic === 'all' && counts.every(Number.isFinite)
        ? counts.reduce((sum, value) => sum + value, 0) : topics[topic]?.count;
      const option = element('option', '', label + (Number.isFinite(count) ? ' · ' + count : ''));
      option.value = topic;
      return option;
    }));
    topicInput.value = draft.topic;
    pageSizeInput.value = String(draft.pageSize);
    byId('readerCharacterOptions').replaceChildren(...(cache.manifest?.characters ?? [])
      .filter(character => !character.historical).map(({id, name}) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = id;
        input.checked = draft.chars.includes(id);
        input.addEventListener('change', () => {
          draft.chars = input.checked ? [...draft.chars, id] : draft.chars.filter(value => value !== id);
          if (!draft.chars.length && draft.mode === 'scene') draft.mode = 'any';
          renderDraft();
        });
        const option = element('label', 'reader-character');
        option.append(input, name);
        return option;
      }));
    byId('readerCharacters').open = false;
    byId('readerTermError').hidden = true;
    term.value = '';
    renderDraft();
  }
  confirmation.hidden = true;
  filter.hidden = !open;
  feed.inert = open;
  if (open) filter.scrollTop = 0;
  filterButton.setAttribute('aria-expanded', String(open));
  updateHeaderVisibility();
  renderHeader();
  if (!open && filter.contains(document.activeElement) && !filterButton.hidden) filterButton.focus();
  document.dispatchEvent(new Event('reader-change'));
}

function message(value) {
  return element('p', 'reader-message', value);
}

function createState(criteria, q) {
  const merged = criteria.topic === 'all';
  return {
    owner: cache, criteria, q, merged, pageSize: criteria.pageSize, busy: false,
    bottom: 0, targetBottom: null,
    search: !!(q || criteria.chars.length || criteria.terms.length),
    keys: wordKeys([q, ...criteria.terms].join(' ')),
    characters: new Map((cache.manifest?.characters ?? []).map(({id, name}) => [id, name])),
    rows: [], gaps: new Map(),
    streams: new Map((merged ? Object.keys(TOPICS) : [criteria.topic]).map(topic =>
      [topic, {cursor: null, more: true, rows: [], error: false}])),
  };
}

function isCurrent(state) {
  return !!state && state === active && state.owner === cache && !screenMessage && isPostsReaderOpen();
}

function renderFooter(state = active) {
  if (!isPostsReaderOpen()) return;
  if (older.contains(document.activeElement) || footer.contains(document.activeElement)) {
    feed.focus({preventScroll: true});
  }
  const hasRows = !!state?.rows.length;
  const target = hasRows && !screenMessage ? older : footer;
  older.replaceChildren();
  footer.replaceChildren();
  if (screenMessage) {
    footer.append(message(screenMessage));
    if (!exchanging && hasReaderSession()) footer.append(button('Открыть текущую сессию', openPostsReader));
    return;
  }
  if (!state) {
    if (!cache.manifest) footer.append(message('Загрузка…'));
    return;
  }
  if (state.busy) {
    target.append(message('Загрузка…'));
    return;
  }
  for (const [topic, stream] of state.streams) {
    if (!stream.error) continue;
    const label = state.merged ? TOPICS[topic] + ' не ответила · Повторить' : 'Не удалось загрузить посты · Повторить';
    target.append(button(label, () => loadResults(state, topic)));
  }
  if ([...state.streams.values()].some(stream => stream.more && !stream.error)) {
    target.append(button('Загрузить более старые посты', () => loadResults(state)));
  } else if (![...state.streams.values()].some(stream => stream.error)) {
    target.append(message(hasRows ? (state.search ? 'Показаны все найденные посты' : 'Начало темы')
      : state.search ? 'Ничего не найдено' : 'Постов пока нет'));
  }
}

function comparePosts(a, b) {
  return b.post.created - a.post.created || b.post.id - a.post.id;
}

// Withhold older rows beyond the earliest pagination boundary so merged topics stay consistent.
function mergeRows(state) {
  const available = [...state.streams.values()];
  if (!state.merged) return available[0].rows;
  const limits = available.filter(stream => !stream.error && stream.more && stream.rows.length)
    .map(stream => stream.rows.at(-1)).sort(comparePosts);
  const frontier = limits[0];
  const heads = available.map(() => 0);
  const rows = [];
  while (true) {
    let best = -1;
    for (let i = 0; i < available.length; i++) {
      const candidate = available[i].rows[heads[i]];
      if (candidate && (best < 0 || comparePosts(candidate, available[best].rows[heads[best]]) < 0)) best = i;
    }
    if (best < 0) break;
    const row = available[best].rows[heads[best]++];
    if (frontier && comparePosts(row, frontier) > 0) break;
    rows.push(row);
  }
  return rows;
}

function renderRows(state) {
  const display = state.rows.slice().reverse();
  const children = [];
  let previous;
  for (const row of display) {
    const stream = state.streams.get(row.topic);
    if (state.search && stream.rev && previous?.topic === row.topic && row.post.ord - previous.post.ord > 1) {
      const key = row.topic + ':' + previous.post.ord + ':' + row.post.ord;
      if (!state.gaps.has(key)) state.gaps.set(key, rangeBlock(state, previous, row));
      children.push(state.gaps.get(key));
    } else if (previous) children.push(row.separator ??= element('hr', 'reader-divider'));
    children.push(row.card ??= postCard(row.post, row.topic, state));
    previous = row;
  }
  const existing = list.children.length;
  const wasEmpty = existing === 0;
  const oldHeight = feed.scrollHeight;
  const oldTop = feed.scrollTop;
  const prefix = children.length - existing;
  // Prepending older posts keeps existing DOM cards and anchors the user's current scroll position.
  const prepend = existing > 0 && prefix >= 0 &&
    [...list.children].every((node, i) => node === children[prefix + i]);
  if (prepend) {
    if (prefix > 0) list.prepend(...children.slice(0, prefix));
  } else {
    list.replaceChildren(...children);
  }
  if (!children.length) return;
  if (wasEmpty || state.targetBottom !== null) {
    const target = state.targetBottom ?? 0;
    feed.scrollTop = Math.max(0, maxScrollTop() - target);
  } else if (feed.scrollHeight !== oldHeight) {
    feed.scrollTop = oldTop + (feed.scrollHeight - oldHeight);
  }
  updateJumpButton();
}

async function sessionRequest(session, body) {
  try {
    return await request(session.u, {...body, token: session.token});
  } catch (error) {
    if (INVALID_SESSION.has(error.message) && sameSession(session, cache.session)) {
      if (sameSession(session, readStorage(SESSION_KEY))) updateSession(null);
      else cache = freshCache(null);
      screenMessage = 'Пропуск отозван или истёк. ' + NEW_PASS;
      if (!filter.hidden) setFilter(false);
      renderHeader();
      older.replaceChildren();
      list.replaceChildren();
      renderFooter();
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

function reloadArchive(state) {
  if (!isCurrent(state)) return;
  cache = freshCache(cache.session);
  void startResults(true);
}

async function loadResults(state, retryTopic) {
  if (state.busy || state.owner !== cache) return;
  if (!sameSession(state.owner.session, getSession())) {
    openPostsReader();
    return;
  }
  state.busy = true;
  if (isCurrent(state)) renderFooter(state);
  const startCount = state.rows.length;
  const maxRounds = retryTopic ? 1 : (state.merged ? Math.ceil(state.pageSize / 20) : Math.ceil(state.pageSize / API_MAX_LIMIT));
  let rounds = 0;
  try {
    do {
      const batch = [...state.streams].filter(([topic, stream]) =>
        retryTopic ? retryTopic === topic : stream.more && !stream.error);
      if (!batch.length) break;
      const limit = state.merged
        ? Math.min(API_MAX_LIMIT, Math.max(10, Math.ceil(state.pageSize / 2)))
        : Math.min(API_MAX_LIMIT, state.pageSize);
      const results = await Promise.allSettled(batch.map(([topic, stream]) => {
        if (!state.search) return sessionRequest(state.owner.session, {action: 'page', topic, limit, order: 'desc', ...stream.cursor});
        const {chars, terms, mode} = state.criteria;
        return sessionRequest(state.owner.session, {
          action: 'search', topic, q: state.q, chars, terms, mode, scope: 'any', order: 'desc', limit, cursor: stream.cursor,
        });
      }));
      if (state.owner !== cache) return;
      if (results.some(result => result.reason?.message === 'stale_cursor') && !state.recovered) {
        if (isCurrent(state)) reloadArchive(state);
        return;
      }
      results.forEach((result, index) => {
        const [topic, stream] = batch[index];
        stream.error = result.status === 'rejected';
        if (stream.error) return;
        const data = result.value;
        stream.more = data.hasMore && !!data.nextCursor;
        stream.cursor = stream.more ? data.nextCursor : null;
        stream.rev = data.rev;
        stream.rows.push(...data.posts.map(post => ({topic, post})));
      });
      state.rows = mergeRows(state);
      if (!isCurrent(state)) break;
      renderRows(state);
      updateHeaderVisibility();
      rounds++;
      if (state.targetBottom !== null && maxScrollTop() >= state.targetBottom) state.targetBottom = null;
    } while (!retryTopic && (state.targetBottom !== null || (rounds < maxRounds && state.rows.length - startCount < state.pageSize)));
    if (isCurrent(state)) state.targetBottom = null;
  } finally {
    state.busy = false;
    if (isCurrent(state)) {
      const oldHeight = feed.scrollHeight;
      const oldTop = feed.scrollTop;
      const anchor = oldTop > 0 && list.children.length > 0;
      renderFooter(state);
      if (anchor && feed.scrollHeight !== oldHeight) feed.scrollTop = oldTop + (feed.scrollHeight - oldHeight);
      updateJumpButton();
    }
  }
}

let selection = 0;
async function startResults(recovered = false, reuse = false) {
  const generation = ++selection;
  const current = cache;
  if (!current.session || screenMessage) return;
  if (!reuse || !isCurrent(active)) {
    active = null;
    older.replaceChildren();
    list.replaceChildren();
    renderFooter();
  }
  try {
    await ensureManifest(current);
  } catch {
    if (generation === selection && current === cache && isPostsReaderOpen()) {
      older.replaceChildren();
      footer.replaceChildren(message('Не удалось загрузить темы'), button('Повторить', () => startResults()));
    }
    return;
  }
  if (generation !== selection || current !== cache || !isPostsReaderOpen()) return;
  const criteria = capabilities(applied.topic) ? applied : emptyCriteria(applied.topic);
  const q = capabilities(criteria.topic) ? query : '';
  const filtered = !!(q || criteria.chars.length || criteria.terms.length);
  const previous = active;
  active = filtered ? (reuse && previous?.search ? previous : createState(criteria, q)) :
    current.pages.get(criteria.topic) ?? createState(criteria, q);
  if (!filtered) current.pages.set(criteria.topic, active);
  const state = active;
  state.recovered = recovered;
  state.targetBottom = state.search ? state.bottom : position.bottomByTopic[criteria.topic];
  renderHeader();
  renderRows(state);
  updateHeaderVisibility();
  renderFooter(state);
  if (state.rows.length && maxScrollTop() >= state.targetBottom) state.targetBottom = null;
  const canLoad = [...state.streams.values()].some(stream => stream.more && !stream.error);
  if (canLoad && (!state.rows.length || state.targetBottom !== null)) void loadResults(state);
  if (!canLoad) state.targetBottom = null;
  updateJumpButton();
}

function savePosition() {
  clearTimeout(saveTimer);
  if (!active || !isCurrent(active) || !active.rows.length || active.targetBottom !== null) return;
  active.bottom = bottomOffset();
  if (!active.search) {
    position.bottomByTopic[active.criteria.topic] = active.bottom;
    writeStorage(STATE_KEY, position);
  }
}

export const isPostsReaderOpen = () => overlay.classList.contains('open');
export const postsReaderDepth = () => isPostsReaderOpen() ?
  1 + Number(!filter.hidden) + Number(!confirmation.hidden) : 0;

export function postsReaderBack() {
  if (!isPostsReaderOpen()) return false;
  if (!confirmation.hidden) dismissConfirmation();
  else if (!filter.hidden) setFilter(false);
  else closePostsReader();
  return true;
}

function showReader() {
  if (!isPostsReaderOpen()) {
    opener = document.activeElement;
    overlay.classList.add('open');
    wakePanel(overlay.querySelector('.reader-header'));
    document.dispatchEvent(new Event('reader-change'));
  }
}

export function openPostsReader() {
  showReader();
  if (exchanging) return;
  confirmation.hidden = true;
  const session = getSession();
  const reuse = sameSession(cache.session, session);
  if (!reuse) {
    cache = freshCache(session);
    active = null;
    applied = emptyCriteria(position.topic);
    search.value = query = '';
  }
  screenMessage = session ? '' : 'Пропуск истёк или отсутствует. ' + NEW_PASS;
  renderHeader();
  if (session) void startResults(false, reuse);
  else {
    document.dispatchEvent(new Event('reader-state-change'));
    renderFooter();
  }
  if (!overlay.contains(document.activeElement)) close.focus({preventScroll: true});
}

export function closePostsReader(restoreFocus = true) {
  if (!isPostsReaderOpen()) return;
  savePosition();
  ++selection;
  clearTimeout(searchTimer);
  search.value = query;
  search.setCustomValidity('');
  if (!filter.hidden) setFilter(false);
  overlay.classList.remove('open');
  updateHeaderVisibility();
  older.replaceChildren();
  list.replaceChildren();
  footer.replaceChildren();
  updateJumpButton();
  if (restoreFocus) {
    if (!opener?.isConnected || !opener.getClientRects().length || opener.closest('.p-menu')) {
      opener = byId('planshetBrand');
    }
    opener?.focus({preventScroll: true});
  }
  document.dispatchEvent(new Event('reader-change'));
}

async function exchange(value) {
  exchanging = true;
  screenMessage = 'Вход в читалку…';
  showReader();
  renderHeader();
  renderFooter();
  let link;
  try {
    if (!/^[\w-]+={0,2}$/.test(value)) throw new Error('invalid_code');
    link = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')));
    if (!await isAllowedGasUrl(link?.u) ||
        typeof link.c !== 'string' || /^[0-9a-f]{32,128}$/.exec(link.c)?.[0] !== link.c) throw new Error('invalid_code');
  } catch {
    exchanging = false;
    screenMessage = 'Ссылка входа повреждена. ' + NEW_PASS;
    renderHeader();
    renderFooter();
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
      renderHeader();
      renderFooter();
    } else if (isPostsReaderOpen()) openPostsReader();
  } catch (error) {
    exchanging = false;
    const linkError = ['invalid_code', 'code_expired', 'invalid_url'].includes(error.message);
    screenMessage = (linkError ? 'Ссылка уже использована или просрочена. ' : 'Не удалось войти в читалку. ') + NEW_PASS;
    renderHeader();
    renderFooter();
  }
}


const modes = byId('readerModes');
function dismissConfirmation() {
  confirmation.hidden = true;
  byId('readerLogoutBtn').focus();
  document.dispatchEvent(new Event('reader-change'));
}

function applyFilter(criteria) {
  savePosition();
  clearTimeout(searchTimer);
  const sizeChanged = criteria.pageSize !== position.pageSize;
  if (sizeChanged) {
    position.pageSize = criteria.pageSize;
    cache.pages.clear();
  }
  applied = capabilities(criteria.topic) ? criteria : emptyCriteria(criteria.topic);
  query = capabilities(criteria.topic) && wordKeys(search.value).size ? search.value.trim() : '';
  if (!capabilities(criteria.topic)) search.value = '';
  position.topic = criteria.topic;
  writeStorage(STATE_KEY, position);
  setFilter(false);
  renderHeader();
  void startResults();
}

function searchChanged(immediate = false) {
  clearTimeout(searchTimer);
  clear.hidden = !search.value;
  search.setCustomValidity(wordKeys(search.value).size > 8 ? 'Введи до восьми разных слов' : '');
  if (!search.checkValidity()) {
    search.reportValidity();
    return;
  }
  const value = wordKeys(search.value).size ? search.value.trim() : '';
  if (value === query) return;
  const apply = () => {
    savePosition();
    query = value;
    void startResults();
  };
  if (immediate) apply();
  else searchTimer = setTimeout(apply, 300);
}

function toggleOrder() {
  savePosition();
  position.order = position.order === 'asc' ? 'desc' : 'asc';
  const key = applied.topic + ':' + position.order;
  position.scrollByTopic[key] = 0;
  cache.pages.delete(key);
  writeStorage(STATE_KEY, position);
  feed.scrollTop = 0;
  renderHeader();
  void startResults();
}

export function initPostsReader() {
  getSession();
  filterButton.addEventListener('click', () => setFilter(filter.hidden));
  for (const [mode, label] of [['any', 'Любое'], ['scene', 'Общая сцена'], ['all', 'Все вместе']]) {
    const node = button(label, () => { draft.mode = mode; renderDraft(); });
    node.dataset.mode = mode;
    modes.append(node);
  }
  search.addEventListener('input', event => { if (!event.isComposing) searchChanged(); });
  overlay.querySelector('.reader-header').addEventListener('focusin', updateHeaderVisibility);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    searchChanged(true);
    if (search.checkValidity()) search.blur();
  });
  clear.addEventListener('click', () => {
    search.value = '';
    search.focus();
    searchChanged(true);
  });
  topicInput.addEventListener('change', () => { draft.topic = topicInput.value; renderDraft(); });
  pageSizeInput.addEventListener('change', () => {
    const value = Number(pageSizeInput.value);
    if (PAGE_SIZES.includes(value)) draft.pageSize = value;
  });
  jumpBtn.addEventListener('click', () => {
    if (!active?.rows.length) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const target = jumpBtn.dataset.dir === 'up' ? 0 : maxScrollTop();
    jumpUntil = reduced ? 0 : performance.now() + 900;
    feed.scrollTo({top: target, behavior: reduced ? 'auto' : 'smooth'});
    updateHeaderVisibility();
    updateJumpButton();
  });
  byId('readerTermForm').addEventListener('submit', event => {
    event.preventDefault();
    const value = term.value.trim();
    const keys = [...wordKeys(value)].sort().join(' ');
    const error = byId('readerTermError');
    const invalid = !keys || wordKeys(value).size > 4 || Array.from(value).length > 64;
    const duplicate = draft.terms.some(existing => [...wordKeys(existing)].sort().join(' ') === keys);
    error.textContent = invalid ? 'Введи от одного до четырёх слов' : duplicate ? 'Это слово уже добавлено' : 'Можно добавить до восьми своих слов';
    error.hidden = !invalid && !duplicate && draft.terms.length < 8;
    if (error.hidden) {
      draft.terms.push(value);
      term.value = '';
      renderDraft();
    }
    term.focus();
  });
  byId('readerApply').addEventListener('click', () => {
    if (wordKeys(search.value).size > 8) {
      setFilter(false);
      search.focus();
      search.reportValidity();
      return;
    }
    applyFilter(draft);
  });
  byId('readerReset').addEventListener('click', () => {
    search.value = '';
    search.setCustomValidity('');
    applyFilter(emptyCriteria(applied.topic));
  });
  byId('readerRefreshBtn').addEventListener('click', () => {
    savePosition();
    setFilter(false);
    cache = freshCache(cache.session);
    void startResults();
  });
  byId('readerLogoutBtn').addEventListener('click', () => {
    confirmation.hidden = false;
    byId('readerLogoutCancel').focus();
    document.dispatchEvent(new Event('reader-change'));
  });
  byId('readerLogoutCancel').addEventListener('click', dismissConfirmation);
  byId('readerLogoutSubmit').addEventListener('click', () => {
    const session = getSession();
    closePostsReader();
    updateSession(null);
    if (session) void request(session.u, {action: 'logout', token: session.token}).catch(() => {});
  });
  feed.addEventListener('scroll', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePosition, 120);
    const top = feed.scrollTop;
    const atBottom = maxScrollTop() - top <= 16;
    if (!filter.hidden || document.activeElement === search || top <= 0 || atBottom
        || performance.now() < jumpUntil || top < lastScrollTop) {
      updateHeaderVisibility();
    } else if (top - scrollReference > 32) {
      overlay.classList.add('reader-header-hidden');
      scrollReference = top;
    }
    lastScrollTop = top;
    updateJumpButton();
  }, {passive: true});
  const dock = document.querySelector('.map-dock');
  const fitDock = () => {
    const box = dock.getBoundingClientRect();
    if (box.height) overlay.style.setProperty('--reader-dock', Math.max(0, innerHeight - box.top) + 'px');
    updateJumpButton();
  };
  new ResizeObserver(fitDock).observe(dock);
  window.addEventListener('resize', fitDock);
  window.addEventListener('pagehide', savePosition);
  window.addEventListener('storage', event => {
    if (event.key !== SESSION_KEY && event.key !== null) return;
    cache = freshCache(null);
    document.dispatchEvent(new Event('reader-state-change'));
    if (isPostsReaderOpen() && !exchanging) {
      if (!filter.hidden) setFilter(false);
      openPostsReader();
    }
  });
  const value = entry;
  entry = null;
  if (value !== null) void exchange(value);
}

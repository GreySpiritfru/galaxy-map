/* ============================================================
   Редактор карты: персонажи и СВОИ маркеры — игрокам, все точки — владельцу.

   Как это устроено целиком (подробно — раздел «Редактор» в CLAUDE.md):
   - игрок пишет боту @phenome2_bot в личку «редактор»; бот проверяет, что он
     в группе, и присылает кнопку клавиатуры с картой по ссылке
     `?edit=1&mine=<id персонажей и своих маркеров через запятую>` (владельцу — `mine=*`);
   - внизу карты кнопка «✏️ Мои персонажи» (у владельца «✏️ Редактор») —
     список всего, что можно править; в окне персонажа — вкладка «✏️ Правка»;
   - «Сохранить» отправляет изменения боту через Telegram.WebApp.sendData
     (работает ТОЛЬКО у карты, открытой кнопкой клавиатуры; окно при этом
     закрывается), бот ещё раз проверяет права и поля и коммитит JSON в
     репозиторий;
   - отправленная правка сразу накладывается на карту этого игрока, не
     дожидаясь GitHub Pages (см. «Отправленные правки» ниже).

   ⚠️ `mine` из адреса — только подсказка, какие вкладки показывать. Защитой
   он НЕ является (адрес можно переписать руками): право на правку проверяет
   бот при получении данных, по своей таблице привязок на сервере.
   ============================================================ */
import { modalContent, escapeHtml, openIframeModal, openModal } from './modal.js?v=278';
import { whenRegistryReady } from './open-record.js?v=278';
import { mirrorOf } from './reader.js?v=278';
import { captureWikiGasConfig, openMapArticle, openMapSheet, packWikiRequest } from './wiki-editor-entry.js?v=278';

const params = new URLSearchParams(location.search);
const EDIT_MODE = params.get('edit') === '1';
if (EDIT_MODE) captureWikiGasConfig();
const MINE = new Set((params.get('mine') || '').split(',').map(s => s.trim()).filter(Boolean));
// `mine=*` бот ставит владельцу группы — ему можно править всё.
const ALL = MINE.has('*');

// Лимиты — те же, что проверяет бот (map_editor.py). Менять в обоих местах.
const URL_MAX = 300;
const LINKS_MAX = 10;
const TITLE_MAX = 80;
const SHORT_TITLE_MAX = 30;
const CODE_MAX = 10;
const COLOR_MAX = 40;
// Набор игроков у точки (плашка над описанием). Продублирован в map_editor.py.
const RECRUIT_MAX = 300;
// Больше sendData не примет.
const SEND_MAX_BYTES = 4096;

const FIELD_LABELS = {
  character: {
    name: 'Имя', race: 'Раса', role: 'Роль', sheetUrl: 'Анкета', parent: 'Привязка', links: 'Союзники',
    x: 'Место на карте', y: 'Место на карте', submapX: 'Место на карте локации', submapY: 'Место на карте локации',
  },
  node: {
    title: 'Название', shortTitle: 'Короткое название', code: 'Номер',
    articleUrl: 'Статья', color: 'Цвет',
    beacon: 'Маяк', completed: 'Статус', wide: 'Ширина маркера', pinned: 'Закреплено',
    story: 'Сюжет', location: 'Локация', alliance: 'Альянс', recruit: 'Набор', draft: 'Черновик игрока',
    parent: 'Привязка', links: 'Связи', x: 'Место на карте', y: 'Место на карте',
    systemX: 'Место в системе', systemY: 'Место в системе',
  },
};

function fieldLabels(kind, keys) {
  const table = FIELD_LABELS[kind === 'character' ? 'character' : 'node'];
  return [...new Set(keys.map(key => table[key] || key))];
}

export function canEdit(id) {
  return EDIT_MODE && (ALL || MINE.has(id));
}

// Владелец группы: все точки и все поля.
export function canEditNodes() {
  return EDIT_MODE && ALL;
}

/* Маркеры игроков (13.11.2026): игрок с тегом создаёт маркер у бота («создать
   маркер <Название>») и правит его здесь. Место, связи, цвет и ширину маркера бот
   сохраняет сразу; название, описание, арт и привязка копятся у бота черновиком и
   попадают на карту одной пачкой после «Принять» владельца. Галочки и набор — только владелец. */
function ownMarkers() {
  if (!hooks || ALL) return [];
  return [...MINE].map(id => hooks.graph.get(id)).filter(n => n && n.kind === 'world');
}

/* Всё, что знает только map.js (граф, камера, окна локаций), приходит сюда
   через initEditor — editor.js сам ничего не открывает на карте и не двигает. */
let hooks = null;

export const isEditMode = () => EDIT_MODE;

export function initEditor(h) {
  hooks = h;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* Поля точки в том виде, в каком их показывает и отправляет форма: пустое
   поле — '', нет координат — null. По ним же сравниваются черновик с данными
   и отправленная правка со скачанным файлом. */
function fieldsOf(kind, d) {
  const common = {
    parent: d.parent || '',
    links: Array.isArray(d.links) ? [...d.links] : [],
    x: typeof d.x === 'number' ? d.x : null,
    y: typeof d.y === 'number' ? d.y : null,
  };
  if (kind === 'character') {
    return {
      name: d.name || '', race: d.race || '', role: d.role || '', sheetUrl: d.sheetUrl || '', ...common,
      submapX: typeof d.submapX === 'number' ? d.submapX : null,
      submapY: typeof d.submapY === 'number' ? d.submapY : null,
    };
  }
  // Место внутри системы — у точки с "parent": "system:<слаг>".
  const inSystem = {
    systemX: typeof d.systemX === 'number' ? d.systemX : null,
    systemY: typeof d.systemY === 'number' ? d.systemY : null,
  };
  /* Мировая точка — один набор полей на все точки (23.09.2026): локация,
     фракция, корабль и сюжет отличаются только тем, что заполнено. */
  return {
    title: d.title || '', ...common, ...inSystem,
    shortTitle: d.shortTitle || '', code: d.code || '',
    articleUrl: (d.article && d.article.url) || '',
    color: d.color || '',
    beacon: d.beacon === true, completed: d.completed === true, wide: d.wide === true,
    pinned: d.pinned === true,
    story: d.story === true, location: d.location === true, alliance: d.alliance === true,
    draft: d.draft === true,
    recruit: d.recruit || '',
  };
}

/* ============================================================
   Отправленные правки — видны в карте сразу.

   Бот коммитит JSON в репозиторий, а GitHub Pages отдаёт новую версию только
   через минуту-две (сборка + кэш). Всё это время игрок, открывший карту заново,
   видел бы СТАРЫЕ данные и думал, что правка не сохранилась. Поэтому каждая
   отправленная правка запоминается в localStorage и при загрузке карты
   накладывается поверх скачанных JSON (applyPendingEdits, до раскладки графа),
   пока файл не догонит.

   Для каждого поля помним новое значение (to) и прежние (before). В скачанном
   файле одно из прежних — правка ещё не доехала, показываем новое; совпало с
   to — доехала, поле забываем; ни то ни другое — после нас поле успел поменять
   кто-то ещё (владелец группы), его правку не затираем. Через PENDING_TTL
   запись забывается в любом случае: если бот правку отклонил, он написал об
   этом в личке. Видно это только на устройстве, с которого сохраняли.
   ============================================================ */
const PENDING_KEY = 'galaxyMapPendingEdits';
const PENDING_TTL = 30 * 60 * 1000;
// Что наложено при этой загрузке: 'kind:id' -> запись. Для подсказок в формах и списке.
let pendingNow = new Map();

function readPending() {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    return Array.isArray(list)
      ? list.filter(e => e && typeof e.id === 'string' && typeof e.at === 'number' && e.fields && typeof e.fields === 'object')
      : [];
  } catch (e) {
    return [];
  }
}

function writePending(list) {
  try {
    if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list));
    else localStorage.removeItem(PENDING_KEY);
  } catch (e) {}
}

function rememberPending(kind, id, before, set) {
  const list = readPending().filter(e => Date.now() - e.at < PENDING_TTL);
  let entry = list.find(e => e.kind === kind && e.id === id);
  if (!entry) {
    entry = {kind, id, fields: {}};
    list.push(entry);
  }
  entry.at = Date.now();
  Object.keys(set).forEach(key => {
    const old = entry.fields[key];
    // Вторая правка того же поля до того, как доехала первая: и исходное
    // значение, и первое новое — оба «ещё не доехало».
    const was = old ? [...old.before, old.to] : [before[key]];
    entry.fields[key] = {
      to: set[key],
      before: was.filter((v, i) => !same(v, set[key]) && was.findIndex(w => same(w, v)) === i),
    };
  });
  writePending(list);
  pendingNow.set(kind + ':' + id, entry);
}

/* lists — {world, character}, прямо скачанные массивы: правки пишутся в них
   на месте. Возвращает, сколько точек показано с ещё не доехавшими правками. */
export function applyPendingEdits(lists) {
  const now = Date.now();
  const keep = [];
  pendingNow = new Map();
  readPending().forEach(entry => {
    /* v=201 (аудит): запись проверяется целиком и накладывается под try —
       одна кривая запись (kind не world/character, время из будущего, чужой
       тип значения) бросала внутри graphReady, и на карте пропадали ВСЕ
       маркеры. Такая запись просто выбрасывается. */
    if (entry.kind !== 'world' && entry.kind !== 'character') return;
    if (!(entry.at <= now) || now - entry.at >= PENDING_TTL) return;
    try {
      const list = Array.isArray(lists[entry.kind]) ? lists[entry.kind] : [];
      const item = list.find(it => it && it.id === entry.id);
      // Файл не скачался или точки в нём нет — ничего не накладываем, но и не
      // забываем: при следующей загрузке файл может оказаться на месте.
      if (!item) { keep.push(entry); return; }
      const current = fieldsOf(entry.kind, item);
      const fields = {};
      Object.entries(entry.fields).forEach(([key, f]) => {
        if (!f || !Object.prototype.hasOwnProperty.call(current, key) || same(current[key], f.to)) return;
        if (!Array.isArray(f.before) || !f.before.some(v => same(v, current[key]))) return;
        // Значение того же типа, что у поля (строка к строке и т.д.), иначе — мимо.
        if (f.to !== null && current[key] !== null && typeof f.to !== typeof current[key]
            && !(Array.isArray(f.to) && Array.isArray(current[key]))) return;
        const empty = f.to === null || f.to === false || f.to === '';
        if (key === 'articleUrl') {
          /* В форме это поле плоское, а в данных — article.url (v=201, аудит):
             раньше писалось item.articleUrl, которое карта не читает, и вкладка
             «Статья» до коммита бота не появлялась. */
          /* ref (статья справочника) и label при смене ссылки остаются — как в боте (02.11.2026). */
          if (empty) { if (item.article) { delete item.article.url; if (!item.article.ref) delete item.article; } }
          else item.article = {...(item.article || {}), url: f.to};
        } else if (empty) delete item[key];
        else item[key] = Array.isArray(f.to) ? [...f.to] : f.to;
        fields[key] = f;
      });
      if (Object.keys(fields).length) {
        const rest = {...entry, fields};
        keep.push(rest);
        pendingNow.set(entry.kind + ':' + entry.id, rest);
      }
    } catch (e) { /* испорченная запись — выбрасываем */ }
  });
  writePending(keep);
  return pendingNow.size;
}

function pendingHint(kind, id) {
  const entry = pendingNow.get(kind + ':' + id);
  if (!entry) return '';
  const labels = fieldLabels(kind, Object.keys(entry.fields));
  return `<div class="editor-pending">⏳ Недавно сохранено: ${escapeHtml(labels.join(', '))}. `
    + 'Ты уже видишь новое, у остальных появится через минуту-две.</div>';
}

const toast = document.getElementById('editorToast');
let toastTimer = 0;
export function showPendingToast() {
  if (!toast || !pendingNow.size) return;
  toast.textContent = '⏳ Твои последние правки уже на карте — у остальных появятся через минуту-две.';
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 7000);
}
toast?.addEventListener('click', () => { toast.hidden = true; });

/* ============================================================
   Черновики, отправка, проверки
   ============================================================ */

// Черновики живут, пока открыта страница: игрок может уйти тапать место на
// карте и вернуться к форме, не потеряв остальные правки.
// Ключ — 'character:<id>' / 'story:<id>' / 'location:<id>'.
const drafts = new Map();

function draftFor(kind, data) {
  const key = kind + ':' + data.id;
  if (!drafts.has(key)) drafts.set(key, {kind, data, draft: fieldsOf(kind, data)});
  return drafts.get(key).draft;
}

function changesOf(kind, data, draft) {
  const orig = fieldsOf(kind, data);
  const set = {};
  Object.keys(orig).forEach(key => { if (!same(orig[key], draft[key])) set[key] = draft[key]; });
  // Координаты уходят только парой: бот не примет одну без другой (новое место
  // могло совпасть со старым по одной из осей).
  if ('x' in set || 'y' in set) { set.x = draft.x; set.y = draft.y; }
  if (kind === 'character' && 'parent' in set) { set.submapX = draft.submapX; set.submapY = draft.submapY; }
  if ('submapX' in set || 'submapY' in set) { set.submapX = draft.submapX; set.submapY = draft.submapY; }
  if ('systemX' in set || 'systemY' in set) { set.systemX = draft.systemX; set.systemY = draft.systemY; }
  return set;
}

function telegram() {
  const tg = window.Telegram && window.Telegram.WebApp;
  // platform 'unknown' — страница открыта не в Telegram (обычный браузер,
  // локальная проверка): отправлять некуда.
  return tg && tg.platform !== 'unknown' && typeof tg.sendData === 'function' ? tg : null;
}

/* Есть несохранённые правки — Telegram переспросит, если закрыть карту свайпом
   или крестиком (Bot API 6.2+). Перед sendData выключается: окно закрывает сам бот. */
let closingConfirmation = false;
function setClosingConfirmation(on) {
  const tg = telegram();
  if (!tg || on === closingConfirmation) return;
  if (typeof tg.isVersionAtLeast !== 'function' || !tg.isVersionAtLeast('6.2')) return;
  try {
    if (on) tg.enableClosingConfirmation();
    else tg.disableClosingConfirmation();
    closingConfirmation = on;
  } catch (e) {}
}

function hasUnsavedChanges() {
  for (const {kind, data, draft} of drafts.values()) {
    if (Object.keys(changesOf(kind, data, draft)).length) return true;
  }
  return false;
}

function syncClosingConfirmation() {
  setClosingConfirmation(hasUnsavedChanges());
}

window.addEventListener('wiki-editor-open', event => {
  if (hasUnsavedChanges() && !window.confirm('Открыть статью? Несохранённые изменения карты могут потеряться.')) {
    event.preventDefault();
  }
});

/* remember — запомнить правку как отправленную. Вызывается ДО sendData: окно
   закрывается сразу, и код после него может уже не выполниться. */
function sendToBot(payload, remember) {
  const json = JSON.stringify(payload);
  if (new TextEncoder().encode(json).length > SEND_MAX_BYTES) {
    return {ok: false, error: 'Слишком много изменений за раз — сохрани часть, потом остальное.'};
  }
  const tg = telegram();
  if (!tg) return {ok: false, preview: json};
  let snapshot = null;
  try { snapshot = localStorage.getItem(PENDING_KEY); } catch (e) {}
  try {
    if (remember) remember();
    setClosingConfirmation(false);
    tg.sendData(json);
    return {ok: true};
  } catch (e) {
    // Не отправилось — и запоминать нечего.
    try {
      if (snapshot === null) localStorage.removeItem(PENDING_KEY);
      else localStorage.setItem(PENDING_KEY, snapshot);
    } catch (e2) {}
    return {ok: false, error: `Не отправилось: ${e.message || e}`};
  }
}

// Как normalize_name у бота: регистр, ё/е, кавычки и лишние пробелы не важны.
function normalizeName(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/["'’ʼ`«»]/g, '').replace(/\s+/g, ' ').trim();
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/* Номера банковских карт и телефонов в публичные файлы карты не пишем — та же
   проверка у бота (find_sensitive в map_editor.py). Только явные случаи:
   13–19 цифр с верной контрольной суммой карты и российский номер телефона.
   ⚠️ Без lookbehind в регулярках: старые iOS его не знают, и модуль упал бы
   целиком вместе с картой. */
function findSensitive(text) {
  const s = String(text || '');
  for (const m of s.matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (luhn(digits)) return 'номер карты';
  }
  if (/(?:^|[^\d+])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/.test(s)) return 'номер телефона';
  return '';
}

/* Общие для обеих форм проверки текстовых полей: символы " < > (бот их не
   пропускает — см. _check_markup в map_editor.py) и номера карт/телефонов. */
function textProblem(kind, set, keys, sensitiveKeys) {
  for (const key of keys) {
    if (key in set && /["<>]/.test(set[key])) return `${fieldLabels(kind, [key])[0]}: символы " < > нельзя.`;
  }
  for (const key of sensitiveKeys) {
    const what = key in set && findSensitive(set[key]);
    if (what) return `${fieldLabels(kind, [key])[0]}: похоже на ${what} — такое на карту не пишем.`;
  }
  return '';
}

function nodeLabel(node) {
  return node.data.shortTitle || node.data.title || node.data.name || node.id;
}

// Полное название — для списка и заголовков, где места хватает.
function fullTitle(node) {
  const d = node.data;
  if (node.kind === 'world' && d.code) return [d.code, d.title].filter(Boolean).join('. ') || node.id;
  return d.title || d.name || node.id;
}

function statusHelpers(form) {
  const status = form.querySelector(':scope > .editor-status');
  const say = (text, isError) => {
    status.textContent = text;
    status.classList.toggle('is-error', !!isError);
  };
  const report = (res) => {
    // Обычно окно после sendData уже закрыто — это на случай, если нет.
    if (res.ok) say('Отправлено боту — ответ придёт в личку.');
    else if (res.error) say(res.error, true);
    else say(`Не в Telegram — боту ушло бы: ${res.preview}`);
  };
  return {say, report};
}

function teletypeSheetUrl(value) {
  try {
    const url = new URL(value.trim());
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '');
    if (url.protocol === 'https:' && url.host === 'teletype.in' && !url.username && !url.password &&
        /^\/@[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_-]+$/u.test(path)) {
      return 'https://teletype.in' + path;
    }
  } catch {}
  return '';
}

function wireSheetImport(form, char) {
  const toggle = form.querySelector('[data-sheet-import]');
  const panel = form.querySelector('#editor-sheet-import');
  const input = panel.querySelector('input');
  const submit = panel.querySelector('[data-import-send]');
  const cancel = panel.querySelector('[data-import-cancel]');
  const status = panel.querySelector('.editor-status');
  const setOpen = open => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    status.textContent = '';
    status.classList.remove('is-error');
    (open ? input : toggle).focus();
  };
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  cancel.addEventListener('click', () => setOpen(false));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      submit.focus();
    }
  });
  submit.addEventListener('click', async () => {
    const url = teletypeSheetUrl(input.value);
    status.classList.toggle('is-error', !url);
    if (!url) {
      status.textContent = 'Вставь ссылку на анкету в Teletype.';
      input.focus();
      return;
    }
    if (hasUnsavedChanges() && !window.confirm('Отправить импорт? Несохранённые изменения карты могут потеряться.')) return;
    submit.disabled = true;
    cancel.disabled = true;
    toggle.disabled = true;
    status.textContent = 'Готовлю заявку…';
    try {
      const current = char.sheetUrl ? await mirrorOf(char.sheetUrl) : null;
      const [packet] = await packWikiRequest({
        kind: 'sheet', character: char.id, import: url, replace: Boolean(char.sheetUrl),
        base: {url: char.sheetUrl || '', hash: current?.hash || '', source: char.sheetSource || ''},
      });
      const res = sendToBot(packet);
      if (!res.ok) throw Error(res.error || 'Открой карту из лички Картографа, чтобы отправить заявку.');
      status.textContent = 'Заявка отправлена Картографу. Ответ придёт в личку.';
    } catch (error) {
      syncClosingConfirmation();
      status.textContent = error.message;
      status.classList.add('is-error');
      submit.disabled = false;
    } finally {
      cancel.disabled = false;
      toggle.disabled = false;
    }
  });
}

// Отметки союзников/связей: собираем заново из формы при каждом клике.
function wireLinks(form, draft, say, what) {
  form.addEventListener('input', (e) => {
    const el = e.target;
    if (el.name !== 'links') return;
    draft.links = [...form.querySelectorAll('input[name="links"]:checked:not(:disabled)')].map(i => i.value);
    if (draft.links.length > LINKS_MAX) {
      el.checked = false;
      draft.links = draft.links.filter(id => id !== el.value);
      say(`Не больше ${LINKS_MAX} ${what}.`, true);
    }
  });
}

function linkChip(n, draft, incoming, label) {
  const own = draft.links.includes(n.id);
  const locked = incoming.has(n.id);
  return `<label class="editor-link${locked ? ' is-locked' : ''}">
    <input type="checkbox" name="links" value="${escapeHtml(n.id)}"${own || locked ? ' checked' : ''}${locked ? ' disabled' : ''}>
    <span>${escapeHtml(label)}</span>
  </label>`;
}

/* ============================================================
   Список «✏️ Мои персонажи» / «✏️ Редактор»
   ============================================================ */
function articleRow(article, module, title, subtitle = '') {
  return `<button type="button" class="editor-item editor-wiki-item" data-article="${escapeHtml(article)}"
    data-module="${escapeHtml(module)}" data-search="${escapeHtml(normalizeName(title + ' ' + subtitle))}">
    <span class="editor-item-text"><span class="editor-item-name">${escapeHtml(title)}</span>
    ${subtitle ? `<span class="editor-item-sub">${escapeHtml(subtitle)}</span>` : ''}</span></button>`;
}

function openArticleRow(btn) {
  openMapArticle(btn.dataset.article, btn.dataset.module);
}

function wikiRows(reg, node = null) {
  const articles = new Map();
  for (const entry of reg.entryByUrl.values()) {
    if (entry.own) articles.set(entry.file.slice(9, -5), entry.title);
  }
  const refs = node && reg.byId.get(node.id)?.content.moduleRefs || [];
  if (node) {
    const direct = node.data.article;
    const art = direct?.ref ? reg.refAlias[direct.ref] : null;
    const file = reg.entryByUrl.get((direct?.url || '').split('#')[0])?.file;
    const id = art?.id || file?.slice(9, -5);
    const rows = refs.filter(r => articles.has(r.recordId)).map(r => {
      const section = reg.modules[r.moduleId];
      return articleRow(r.recordId, section ? r.moduleId : '', section?.title || articles.get(r.recordId),
        section ? articles.get(r.recordId) : '');
    });
    if (id && articles.has(id)) rows.push(articleRow(id, '', articles.get(id)));
    return [...new Set(rows)].join('');
  }
  const sorted = [...articles].sort((a,b) => a[1].localeCompare(b[1], 'ru'));
  const sections = Object.entries(reg.modules).filter(([,m]) => articles.has(m.articleId))
    .sort((a,b) => a[1].title.localeCompare(b[1].title, 'ru'));
  const locations = new Map();
  for (const point of reg.records) {
    for (const ref of point.content.moduleRefs) {
      if (!ref.moduleId) continue;
      if (!locations.has(ref.moduleId)) locations.set(ref.moduleId, new Set());
      locations.get(ref.moduleId).add(point.title);
    }
  }
  return sorted.map(([id,title]) => articleRow(id, '', title)).join('') +
    sections.map(([id,m]) => articleRow(m.articleId, id, m.title,
      [...locations.get(id) || [], articles.get(m.articleId)].join(' · '))).join('');
}

export function showEditorList() {
  if (!hooks || !EDIT_MODE) return;
  const nodes = [...hooks.graph.values()];
  const byTitle = (a, b) => fullTitle(a).localeCompare(fullTitle(b), 'ru');
  const chars = nodes.filter(n => n.kind === 'character' && canEdit(n.id)).sort(byTitle);
  const marks = ownMarkers().sort(byTitle);
  const sections = [['Персонажи', chars]];
  const createLabel = ALL ? 'Создать точку' : 'Создать маркер';
  const createRow = `<button type="button" class="editor-item editor-wiki-item" data-create-node=""
    data-search="${ALL ? 'создать точку маркер' : 'создать маркер точку'}">${createLabel}</button>`;
  if (!ALL) {
    const hint = marks.some(n => n.data.draft === true)
      ? '<div class="editor-hint">Прежний маркер ещё не подтверждён</div>' : '';
    sections.push(['Мои маркеры', marks, createRow + hint]);
  }
  if (canEditNodes()) {
    // Мировые точки — одним списком: делить их на «сюжеты/локации/события»
    // больше незачем, это одна и та же точка с разными галочками (23.09.2026).
    sections.push(['Точки на карте', nodes.filter(n => n.kind === 'world').sort(byTitle), createRow]);
  }

  const row = (n) => {
    const title = fullTitle(n);
    const image = n.data.image || '';
    const sub = n.kind === 'character' ? (n.parent ? fullTitle(n.parent) : 'отдельно на карте') : '';
    const pending = pendingNow.has(n.kind + ':' + n.id);
    return `<button type="button" class="editor-item" data-id="${escapeHtml(n.id)}" data-search="${escapeHtml(normalizeName(title))}">
      <span class="editor-item-avatar${n.kind === 'character' ? '' : ' is-round'}">
        <span>${escapeHtml(title.trim().charAt(0).toUpperCase() || '?')}</span>
        ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      </span>
      <span class="editor-item-text">
        <span class="editor-item-name">${escapeHtml(title)}${pending ? ' <span title="Недавно сохранено">⏳</span>' : ''}</span>
        ${sub ? `<span class="editor-item-sub">${escapeHtml(sub)}</span>` : ''}
      </span>
    </button>`;
  };

  openModal(`
    <div class="editor-list">
      <div class="modal-title">Редактор карты</div>
      <input class="editor-search" type="search" aria-label="Поиск по названию" placeholder="Статья, раздел, персонаж или точка" autocomplete="off">
      <div class="editor-list-section"><div class="editor-list-title">Статьи вики</div>
        ${articleRow('', '', 'Создать статью')}
        <div data-wiki-list>Загружаю статьи…</div></div>
      ${sections.filter(([, list, action]) => list.length || action).map(([label, list, action]) => `
        <div class="editor-list-section">
          <div class="editor-list-title">${label}</div>
          ${action || ''}
          ${list.map(row).join('')}
        </div>`).join('')}
      <div class="editor-hint" data-no-match hidden>Ничего не найдено</div>
    </div>`);

  const list = modalContent.querySelector('.editor-list');
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('.editor-item');
    if (btn?.hasAttribute('data-article')) { openArticleRow(btn); return; }
    if (btn?.hasAttribute('data-create-node')) { showCreateNodeEditor(); return; }
    const node = btn && hooks.graph.get(btn.dataset.id);
    if (!node) return;
    if (node.kind === 'character') hooks.openCharacterEditor(node);
    else showNodeEditor(node);
  });
  const search = list.querySelector('.editor-search');
  function filterList() {
    const q = normalizeName(search.value);
    let count = 0;
    list.querySelectorAll('.editor-list-section').forEach(section => {
      let visible = 0;
      section.querySelectorAll('.editor-item').forEach(item => {
        item.hidden = q ? !item.dataset.search.includes(q) : !!item.dataset.module;
        if (!item.hidden) visible++;
      });
      section.hidden = !visible;
      count += visible;
    });
    list.querySelector('[data-no-match]').hidden = count > 0;
  }
  search.addEventListener('input', filterList);
  whenRegistryReady().then(reg => {
    if (!list.isConnected) return;
    list.querySelector('[data-wiki-list]').innerHTML = wikiRows(reg);
    filterList();
  });
}

/* ============================================================
   Персонаж
   ============================================================ */

// Ближайший предок (по черновому parent), у которого есть своя карта
// (submap — схема корабля) — туда и ставится персонаж «внутри локации».
function submapLocationFor(draft) {
  if (!hooks) return null;
  let node = draft.parent ? hooks.graph.get(draft.parent) : null;
  const seen = new Set();
  while (node && !seen.has(node)) {
    seen.add(node);
    if (node.kind === 'world' && node.data.submap && node.data.submap.type === 'ship') return node;
    node = node.parent;
  }
  return null;
}

export function showEditor(char) {
  if (!hooks || !canEdit(char.id)) return;
  const draft = draftFor('character', char);
  const graph = hooks.graph;
  const selfNode = graph.get(char.id);
  const parents = [...graph.values()].filter(n => n.kind === 'world' && (n.onMap !== false || n.id === draft.parent));
  const option = n => `<option value="${escapeHtml(n.id)}"${draft.parent === n.id ? ' selected' : ''}>${escapeHtml(nodeLabel(n))}</option>`;

  // Союз двусторонний (см. graph.js): если связь записана у ДРУГОГО
  // персонажа, снять её отсюда нельзя — показываем отмеченной и неактивной.
  const incoming = new Set(selfNode ? selfNode.links.map(n => n.id) : []);
  draft.links.forEach(id => incoming.delete(id));
  const others = [...graph.values()].filter(n => n.kind === 'character' && n.id !== char.id);
  // Союзники — по сюжетам/локациям, свой (по черновой привязке) первым: союзники
  // чаще всего там, а сплошной ряд из всех персонажей карты читать неудобно.
  const groups = new Map();
  others.forEach(n => {
    const key = n.parent ? n.parent.id : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n);
  });
  const groupKeys = [...groups.keys()].sort((a, b) => (b === draft.parent) - (a === draft.parent));

  const loc = submapLocationFor(draft);
  const parent = graph.get(draft.parent);
  const place = !draft.parent
    ? `<div class="editor-place">
         <div>Карта галактики: <b>${draft.x == null ? 'не указано' : `${draft.x}, ${draft.y}`}</b></div>
         <button type="button" class="editor-btn" data-act="pick-map">📍 Указать на карте</button>
       </div>`
    : `<div class="editor-hint">На карте галактики персонаж стоит рядом с «${escapeHtml(parent ? fullTitle(parent) : draft.parent)}».</div>`;
  const submapPlace = loc
    ? `<div class="editor-place">
         <div>Карта «${escapeHtml(nodeLabel(loc))}»: <b>${draft.submapX == null ? 'не указано' : `${draft.submapX}, ${draft.submapY}`}</b></div>
         <button type="button" class="editor-btn" data-act="pick-submap">🏙 Указать на карте локации</button>
         ${draft.submapX == null ? '' : '<button type="button" class="editor-btn editor-btn--ghost" data-act="clear-submap">Убрать</button>'}
       </div>`
    : '';

  // Форма — в полноэкранном модале поверх окна персонажа, как у точки
  // (24.09.2026; раньше писалась прямо в модал анкеты, где жило само окно).
  openIframeModal('', null);
  modalContent.innerHTML = `
    <form class="editor" autocomplete="off">
      <div class="editor-title">✏️ ${escapeHtml(char.name || char.id)}</div>
      ${pendingHint('character', char.id)}

      <fieldset class="editor-section">
        <legend>Анкета</legend>
        <div class="editor-sheet-actions">
          <button type="button" class="editor-btn" data-act="sheet">${char.sheetUrl ? 'Редактировать анкету' : 'Заполнить анкету'}</button>
          <button type="button" class="editor-btn editor-btn--ghost" data-sheet-import aria-expanded="false" aria-controls="editor-sheet-import">${char.sheetUrl ? 'Обновить из Teletype' : 'Импортировать из Teletype'}</button>
        </div>
        <div id="editor-sheet-import" hidden>
          <label class="editor-field">Ссылка на анкету в Teletype
            <input type="text" inputmode="url" maxlength="${URL_MAX}" value="${escapeHtml(char.sheetSource || teletypeSheetUrl(char.sheetUrl || ''))}" placeholder="https://teletype.in/@…" spellcheck="false">
          </label>
          <p class="editor-hint">${char.sheetUrl
            ? 'После одобрения текст, портрет и арты анкеты заменятся копией из Teletype. Правки из редактора анкеты будут перезаписаны.'
            : 'Картограф отправит копию анкеты на проверку. Она появится на карте после одобрения.'}</p>
          <div class="editor-sheet-actions">
            <button type="button" class="editor-btn editor-btn--primary" data-import-send>${char.sheetUrl ? 'Отправить замену на проверку' : 'Отправить импорт на проверку'}</button>
            <button type="button" class="editor-btn editor-btn--ghost" data-import-cancel>Отмена</button>
          </div>
          <div class="editor-status" role="status"></div>
        </div>
      </fieldset>

      <fieldset class="editor-section">
        <legend>Аватар маркера</legend>
        <div class="editor-avatar-row">
          <div class="editor-avatar">
            ${char.image ? `<img src="${escapeHtml(char.image)}" alt="" onerror="this.remove()">` : ''}
            <span>${escapeHtml((char.name || '?').trim().charAt(0).toUpperCase())}</span>
          </div>
          <div>
            <div class="editor-hint">Картограф попросит прислать фото в личку.</div>
            <button type="button" class="editor-btn" data-act="avatar">Сменить аватар</button>
          </div>
        </div>
      </fieldset>

      <fieldset class="editor-section">
        <legend>Привязка и место</legend>
        <label class="editor-field">Где персонаж
          <select name="parent">
            <option value=""${draft.parent ? '' : ' selected'}>Отдельно на карте</option>
            ${parents.map(option).join('')}
          </select>
        </label>
        ${place}
        ${submapPlace}
      </fieldset>

      <fieldset class="editor-section">
        <legend>Союзники</legend>
        ${groupKeys.map(key => `
          <div class="editor-links-group">
            <div class="editor-links-title">${escapeHtml(key ? fullTitle(graph.get(key)) : 'Отдельно на карте')}</div>
            <div class="editor-links">${groups.get(key).map(n => linkChip(n, draft, incoming, n.data.name || n.id)).join('')}</div>
          </div>`).join('')}
        <div class="editor-hint">Серые отметки — союз указан у другого персонажа, снять его может только его игрок.</div>
      </fieldset>
      ${canEditNodes() ? dangerBox('Персонаж исчезнет с карты, привязка к игроку снимется. Анкета и аватар останутся лежать в репозитории.') : ''}

      <div class="editor-status" role="status"></div>
      <div class="editor-actions">
        <button type="button" class="editor-btn editor-btn--ghost" data-act="reset">Сбросить</button>
        <button type="submit" class="editor-btn editor-btn--primary">💾 Сохранить</button>
      </div>
    </form>`;

  const form = modalContent.querySelector('form');
  const {say, report} = statusHelpers(form);
  wireSheetImport(form, char);
  wireLinks(form, draft, say, 'союзников');
  form.addEventListener('input', syncClosingConfirmation);
  form.querySelector('select[name="parent"]').addEventListener('change', e => {
    draft.parent = e.target.value;
    const nextLoc = submapLocationFor(draft);
    if (nextLoc?.id !== loc?.id) {
      const positions = draft.submapPositions ||= new Map();
      if (loc) positions.set(loc.id, [draft.submapX, draft.submapY]);
      [draft.submapX, draft.submapY] = positions.get(nextLoc?.id) || [null, null];
    }
    syncClosingConfirmation();
    showEditor(char);
  });

  const submit = (next) => {
    const set = changesOf('character', char, draft);
    const hasSet = Object.keys(set).length > 0;
    if (!hasSet && !next) { say('Изменений нет.'); return; }
    const payload = hasSet ? {v: 1, t: 'char', id: char.id, set} : {v: 1, t: next, id: char.id};
    if (hasSet && next) payload.next = next;
    const before = fieldsOf('character', char);
    report(sendToBot(payload, hasSet ? () => rememberPending('character', char.id, before, set) : null));
  };

  form.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'sheet') {
      openMapSheet(char.id);
    } else if (act === 'avatar') {
      submit('avatar');
    } else if (act === 'pick-map') {
      hooks.pickOnMap(char, (p) => { draft.x = Math.round(p.x); draft.y = Math.round(p.y); syncClosingConfirmation(); });
    } else if (act === 'pick-submap') {
      hooks.pickOnSubmap(char, loc, (p) => { draft.submapX = Math.round(p.x); draft.submapY = Math.round(p.y); syncClosingConfirmation(); });
    } else if (act === 'clear-submap') {
      draft.submapX = null; draft.submapY = null;
      syncClosingConfirmation();
      showEditor(char);
    } else if (act === 'reset') {
      drafts.delete('character:' + char.id);
      syncClosingConfirmation();
      showEditor(char);
    } else if (act === 'del') {
      // showEditor получает ДАННЫЕ персонажа (не узел графа) — имя лежит прямо тут.
      armDelete(form, char.name || char.id);
    } else if (act === 'del-no') {
      resetDelete(form);
    } else if (act === 'del-yes') {
      // Правки формы при удалении не сохраняем — точки всё равно не будет.
      setClosingConfirmation(false);
      report(sendToBot({v: 1, t: 'del', id: char.id}, null));
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
}

/* ============================================================
   Удаление точки (20.09.2026) — только у владельца группы (mine=*), и
   персонажей тоже: это не правка своего, а убирание точки с карты насовсем.

   Подтверждения ДВА и в разных местах: кнопка сначала меняется на «Удалить
   навсегда» прямо в форме, а после отправки бот ещё раз переспрашивает кнопкой
   в личке — и там же пишет, что уедет вместе с точкой (привязанные к ней точки
   остаются на карте отдельно, рядом с её местом).
   ============================================================ */
function dangerBox(hint) {
  return `
      <fieldset class="editor-section">
        <legend>Удаление</legend>
        <div class="editor-hint">${escapeHtml(hint)}</div>
        <div data-del-row>
          <button type="button" class="editor-btn editor-btn--danger" data-act="del">🗑 Удалить</button>
        </div>
      </fieldset>`;
}

function armDelete(form, name) {
  const row = form.querySelector('[data-del-row]');
  if (!row) return;
  row.innerHTML = `
    <div class="editor-hint">Точно удалить «${escapeHtml(name)}»? Бот переспросит ещё раз в личке.</div>
    <button type="button" class="editor-btn editor-btn--ghost" data-act="del-no">Оставить</button>
    <button type="button" class="editor-btn editor-btn--danger" data-act="del-yes">Удалить навсегда</button>`;
}

function resetDelete(form) {
  const row = form.querySelector('[data-del-row]');
  if (row) row.innerHTML = '<button type="button" class="editor-btn editor-btn--danger" data-act="del">🗑 Удалить</button>';
}

/* ============================================================
   Мировая точка — одна форма на все точки world.json. Владелец группы
   (mine=*) видит всё; игрок на СВОЁМ маркере (id в mine) — только место, связи,
   привязку, описание и арт (13.11.2026). Локация, фракция, корабль и сюжет больше не разные сущности с
   разными формами (23.09.2026, по просьбе игрока «привести к общему
   знаменателю»): это одна точка, а разница — в том, что заполнено.
   Галочка «маяк» отвечает ровно за одно — точка мигает на карте; «сюжет»,
   «локация», «альянс» — независимые признаки (02.11.2026), их ставит владелец.

   У игрока привязка, описание и арт не сохраняются сразу: бот копит их
   черновиком и после «Отправить на подтверждение» показывает владельцу одной
   карточкой. Поэтому привязку из формы игрока «отправленной правкой»
   (applyPendingEdits) не запоминаем — на карте она появится только после решения.

   Описание и картинку форма НЕ отправляет сама: sendData ограничен 4096
   байтами, а описание бывает длиннее (у «Переворота» ~5 КБ в UTF-8).
   Кнопки «Изменить описание»/«Сменить картинку» закрывают карту (сохранив
   заодно поля формы), и бот ждёт текст или фото следующим сообщением в личке.
   ============================================================ */
function nodeProblemOf(set) {
  if ('title' in set && !set.title) return 'Название не может быть пустым.';
  const problem = textProblem('world', set, ['title', 'shortTitle', 'code', 'articleUrl', 'recruit'], ['title', 'shortTitle', 'recruit']);
  if (problem) return problem;
  if (set.articleUrl && !/^https:\/\/\S+$/i.test(set.articleUrl)) return 'Ссылка на статью должна начинаться с https:// и быть без пробелов.';
  if (set.color && !/^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(set.color)) return 'Цвет: например #ffd76a (или пусто — цвет по умолчанию).';
  return '';
}

// Игроку — только это; остальное бот у него не примет (PLAYER_FIELDS в player_markers.py).
const PLAYER_KEYS = ['title', 'color', 'wide', 'parent', 'links', 'x', 'y', 'systemX', 'systemY'];

export function showNodeEditor(node) {
  if (!hooks || !node || node.kind !== 'world' || !canEdit(node.id)) return;
  const full = canEditNodes();
  const draft = draftFor(node.kind, node.data);
  const graph = hooks.graph;
  // Описание правится у всех точек, и у Фенома со схемой (02.11.2026: довод
  // «окно занято тайлами» устарел, схема — во вкладке «Карта»).
  const submap = node.data.submap;

  // Привязать к себе или к своему же потомку нельзя — получится цикл.
  const descendants = new Set();
  (function collect(n) { n.children.forEach(ch => { descendants.add(ch.id); collect(ch); }); })(node);
  const targets = [...graph.values()].filter(n =>
    n.kind === 'world' && n.id !== node.id && !descendants.has(n.id));
  const groups = [
    ['Точки на карте', targets],
    // Системы с картой (systems/manifest.json) — не точки графа, а список из map.js.
    ['Системы', (hooks.systems || []).map(s => ({id: s.id, data: {title: '🪐 ' + s.title}}))],
  ];
  const option = (n) => `<option value="${escapeHtml(n.id)}"${draft.parent === n.id ? ' selected' : ''}>${escapeHtml(nodeLabel(n))}</option>`;
  const system = draft.parent.startsWith('system:') ? (hooks.systems || []).find(s => s.id === draft.parent) : null;
  const linkTargets = [...graph.values()].filter(n => n.kind === 'world' && n.id !== node.id);
  const incoming = new Set(node.links.map(n => n.id));
  draft.links.forEach(id => incoming.delete(id));

  const image = node.data.image || (node.data.images || [])[0] || '';
  const input = (name, label, max, extra = '') =>
    `<label class="editor-field">${label}<input name="${name}" maxlength="${max}" value="${escapeHtml(draft[name])}" ${extra}></label>`;

  openIframeModal('', null);
  modalContent.innerHTML = `
    <form class="editor" autocomplete="off">
      <div class="editor-title">✏️ ${full ? 'Точка' : 'Маркер'}: ${escapeHtml(node.data.title || node.id)}</div>
      <fieldset class="editor-section" data-wiki-materials hidden><legend>Статьи и разделы вики</legend><div></div></fieldset>
      ${pendingHint(node.kind, node.id)}
      ${full && node.data.draft ? `<div class="editor-hint">Маркер игрока, ещё не подтверждён: описание и арт придут карточкой от бота.</div>
        <label class="editor-check">
          <input type="checkbox" name="draft"${draft.draft ? ' checked' : ''}>
          <span>Черновик игрока <small>— снять = подтвердить вручную, без карточки</small></span>
        </label>` : ''}
      ${full ? '' : `<div class="editor-hint">Место, связи, цвет и ширина сохраняются сразу. Название, описание, арт и привязка копятся у бота черновиком и появятся на карте, когда владелец их примет${node.data.draft ? ' — до этого новый маркер создать нельзя' : ''}.</div>

      <fieldset class="editor-section">
        <legend>Основное</legend>
        ${input('title', 'Название (сменится после решения владельца)', TITLE_MAX)}
        ${input('color', 'Цвет маркера (пусто — по умолчанию)', COLOR_MAX, 'placeholder="#ffd76a"')}
        ${submap ? '' : `
        <label class="editor-check">
          <input type="checkbox" name="wide"${draft.wide ? ' checked' : ''}>
          <span>Широкий маркер <small>— под горизонтальный арт</small></span>
        </label>`}
      </fieldset>`}

      ${!full ? '' : `
      <fieldset class="editor-section">
        <legend>Основное</legend>
        ${input('title', 'Название', TITLE_MAX)}
        ${input('shortTitle', 'Короткое название (для вкладки в окне родителя)', SHORT_TITLE_MAX)}
        ${input('code', 'Номер (например 2 или К.3)', CODE_MAX)}
        ${input('articleUrl', 'Ссылка на статью', URL_MAX, 'type="url" placeholder="https://…"')}
        ${input('color', 'Цвет маркера (пусто — по умолчанию)', COLOR_MAX, 'placeholder="#ffd76a"')}
        <label class="editor-check">
          <input type="checkbox" name="story"${draft.story ? ' checked' : ''}>
          <span>Сюжет <small>— вкладка «Игра», раздел сюжетов в планшете и вики</small></span>
        </label>
        <label class="editor-check">
          <input type="checkbox" name="beacon"${draft.beacon ? ' checked' : ''}>
          <span>Маяк <small>— маркер мигает и зовёт к себе</small></span>
        </label>
        <label class="editor-check">
          <input type="checkbox" name="completed"${draft.completed ? ' checked' : ''}>
          <span>Завершено <small>— маркер станет серым и без маяка</small></span>
        </label>
        ${submap ? '' : `
        <label class="editor-check">
          <input type="checkbox" name="wide"${draft.wide ? ' checked' : ''}>
          <span>Широкий маркер <small>— под горизонтальный арт</small></span>
        </label>`}
        <label class="editor-check">
          <input type="checkbox" name="pinned"${draft.pinned ? ' checked' : ''}>
          <span>Закрепить <small>— первой в ряду переходов у родителя</small></span>
        </label>
        <label class="editor-check">
          <input type="checkbox" name="location"${draft.location ? ' checked' : ''}>
          <span>Локация <small>— место, куда можно попасть</small></span>
        </label>
        <label class="editor-check">
          <input type="checkbox" name="alliance"${draft.alliance ? ' checked' : ''}>
          <span>Альянс <small>— сторона, государство, организация</small></span>
        </label>
      </fieldset>

      <fieldset class="editor-section">
        <legend>Набор игроков</legend>
        <label class="editor-field">Кого ищем
          <textarea name="recruit" maxlength="${RECRUIT_MAX}" rows="3" placeholder="Например: 2 места на сторону администрации — дипломат, охрана">${escapeHtml(draft.recruit)}</textarea>
        </label>
        <div class="editor-hint">Плашка «Набор открыт» в окне точки над описанием. Пусто — набора нет. У завершённой не показывается.</div>
      </fieldset>`}

      <fieldset class="editor-section">
        <legend>${full ? 'Описание и картинка' : 'Описание и арт'}</legend>
        <div class="editor-avatar-row">
          <div class="editor-avatar">
            ${image ? `<img src="${escapeHtml(image)}" alt="" onerror="this.remove()">` : ''}
            <span>${escapeHtml((node.data.title || '?').trim().charAt(0).toUpperCase())}</span>
          </div>
          <div>
            <div class="editor-hint">${full
              ? 'Окно закроется, бот попросит прислать текст или фото в личку. Правки формы сохранятся заодно. Текущее описание бот пришлёт — его можно скопировать и поправить.'
              : 'Окно закроется, бот попросит прислать текст или фото в личку и положит их в черновик. Нужны и описание, и арт — без арта владелец маркер не примет.'}</div>
            <button type="button" class="editor-btn" data-act="text">📝 ${full ? 'Изменить описание' : 'Описание'}</button>
            <button type="button" class="editor-btn" data-act="image">🖼 ${full ? 'Сменить картинку' : 'Арт'}</button>
          </div>
        </div>
      </fieldset>

      <fieldset class="editor-section">
        <legend>Привязка и место</legend>
        <label class="editor-field">Где находится
          <select name="parent">
            <option value=""${draft.parent ? '' : ' selected'}>— Отдельно, своё место на карте —</option>
            ${groups.map(([label, list]) => list.length ? `<optgroup label="${label}">${list.map(option).join('')}</optgroup>` : '').join('')}
          </select>
        </label>
        ${full ? '' : '<div class="editor-hint">Привязка уйдёт владельцу вместе с описанием и артом; на карте маркер переедет после его решения.</div>'}
        ${system
          ? `<div class="editor-place">
               <div>В системе «${escapeHtml(system.title)}»: <b>${draft.systemX == null ? 'место не указано' : `${draft.systemX}, ${draft.systemY}`}</b></div>
               <button type="button" class="editor-btn" data-act="pick-system">🪐 Указать в системе</button>
               ${draft.systemX == null ? '' : '<button type="button" class="editor-btn editor-btn--ghost" data-act="clear-system">Убрать</button>'}
             </div>
             <div class="editor-hint">На карте галактики — значок у названия системы, в окне системы — маркер и вкладка.</div>`
          : draft.parent
          ? '<div class="editor-hint">На карте галактики стоит рядом со своей привязкой.</div>'
          : `<div class="editor-place">
               <div>Карта галактики: <b>${draft.x == null ? 'не указано' : `${draft.x}, ${draft.y}`}</b></div>
               <button type="button" class="editor-btn" data-act="pick-map">📍 Указать на карте</button>
             </div>`}
      </fieldset>

      <fieldset class="editor-section">
        <legend>Связи</legend>
        <div class="editor-links">
          ${linkTargets.map(n => linkChip(n, draft, incoming, nodeLabel(n))).join('')}
        </div>
        <div class="editor-hint">Серые отметки — связь записана у другой точки, снимается в её правке.</div>
      </fieldset>
      ${full ? dangerBox('Точка исчезнет с карты. Привязанные к ней останутся, но уже сами по себе, рядом с этим местом.') : `
      <fieldset class="editor-section">
        <legend>Подтверждение</legend>
        <div class="editor-hint">Когда в черновике есть и описание, и арт — отправь всё владельцу одной карточкой. Правки формы сохранятся заодно.</div>
        <button type="button" class="editor-btn" data-act="send">📨 Отправить на подтверждение</button>
      </fieldset>`}

      <div class="editor-status" role="status"></div>
      <div class="editor-actions">
        <button type="button" class="editor-btn editor-btn--ghost" data-act="reset">Сбросить</button>
        <button type="submit" class="editor-btn editor-btn--primary">💾 Сохранить</button>
      </div>
    </form>`;

  const form = modalContent.querySelector('form');
  const {say, report} = statusHelpers(form);
  wireLinks(form, draft, say, 'связей');
  whenRegistryReady().then(reg => {
    if (!form.isConnected) return;
    const rows = wikiRows(reg, node);
    if (!rows) return;
    const field = form.querySelector('[data-wiki-materials]');
    field.querySelector('div').innerHTML = rows;
    field.hidden = false;
    field.addEventListener('click', e => {
      const btn = e.target.closest('[data-article]');
      if (btn) openArticleRow(btn);
    });
  });

  const CHECKS = ['draft', 'story', 'beacon', 'completed', 'wide', 'pinned', 'location', 'alliance'];
  form.addEventListener('input', (e) => {
    const el = e.target;
    if (el.type === 'checkbox' && CHECKS.includes(el.name)) draft[el.name] = el.checked;
    else if (el.name !== 'links' && el.name in draft) draft[el.name] = el.value.trim();
    syncClosingConfirmation();
  });
  // Старые WebView не шлют input у чекбоксов — только change.
  CHECKS.forEach(name => {
    form.querySelector(`input[name="${name}"]`)?.addEventListener('change', (e) => {
      draft[name] = e.target.checked;
      syncClosingConfirmation();
    });
  });
  form.querySelector('select[name="parent"]').addEventListener('change', () => {
    // Место внутри системы имеет смысл только у точки в системе.
    if (!draft.parent.startsWith('system:')) { draft.systemX = null; draft.systemY = null; }
    syncClosingConfirmation();
    showNodeEditor(node);
  });

  // next — 'text' / 'image': после полей бот ждёт описание или картинку;
  // 'send' (игрок) — отправить черновик владельцу на подтверждение.
  const submit = (next) => {
    const set = changesOf(node.kind, node.data, draft);
    if (!full) Object.keys(set).forEach(key => { if (!PLAYER_KEYS.includes(key)) delete set[key]; });
    const hasSet = Object.keys(set).length > 0;
    if (!hasSet && !next) { say('Изменений нет.'); return; }
    const problem = hasSet ? nodeProblemOf(set) : '';
    if (problem) { say(problem, true); return; }
    const payload = hasSet ? {v: 1, t: 'node', id: node.id, set} : {v: 1, t: next, id: node.id};
    if (hasSet && next) payload.next = next;
    const before = fieldsOf(node.kind, node.data);
    // У игрока сразу сохраняются место, связи, цвет и ширина: название и привязка
    // (и место в системе, если оно пришло вместе с ней) ждут решения владельца.
    const now = {...set};
    if (!full && 'parent' in now) ['parent', 'systemX', 'systemY'].forEach(key => delete now[key]);
    if (!full) delete now.title;
    const hasNow = Object.keys(now).length > 0;
    report(sendToBot(payload, hasNow ? () => rememberPending(node.kind, node.id, before, now) : null));
  };

  form.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'pick-map') {
      hooks.pickPlace(node.data.title || 'точка', (p) => {
        draft.x = Math.round(p.x);
        draft.y = Math.round(p.y);
        syncClosingConfirmation();
      }, () => showNodeEditor(node));
    } else if (act === 'pick-system') {
      hooks.pickInSystem(node.data.title || 'точка', draft.parent, (p) => {
        draft.systemX = Math.round(p.x);
        draft.systemY = Math.round(p.y);
        syncClosingConfirmation();
      }, () => showNodeEditor(node));
    } else if (act === 'clear-system') {
      draft.systemX = null;
      draft.systemY = null;
      syncClosingConfirmation();
      showNodeEditor(node);
    } else if (act === 'reset') {
      drafts.delete(node.kind + ':' + node.id);
      syncClosingConfirmation();
      showNodeEditor(node);
    } else if (act === 'text' || act === 'image' || (act === 'send' && !full)) {
      submit(act);
    } else if (!full) {
      return;                                   // удаление — только владелец
    } else if (act === 'del') {
      armDelete(form, node.data.title || node.id);
    } else if (act === 'del-no') {
      resetDelete(form);
    } else if (act === 'del-yes') {
      setClosingConfirmation(false);
      report(sendToBot({v: 1, t: 'del', id: node.id}, null));
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(null);
  });
}

function showCreateNodeEditor() {
  const full = canEditNodes();
  const key = 'new:world';
  if (!drafts.has(key)) drafts.set(key, {kind: 'world', data: {}, draft: fieldsOf('world', {})});
  const {data, draft} = drafts.get(key);
  const targets = [...hooks.graph.values()].filter(n => n.kind === 'world');
  const systems = hooks.systems || [];
  const noIncoming = new Set();
  const system = systems.find(s => s.id === draft.parent);
  const createLabel = full ? 'Создать точку' : 'Создать маркер';
  const placeTitle = full ? 'Новая точка' : 'Новый маркер';
  const option = (id, label) =>
    `<option value="${escapeHtml(id)}"${draft.parent === id ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  const input = (name, label, max, extra = '') =>
    `<label class="editor-field">${label}<input name="${name}" maxlength="${max}" value="${escapeHtml(draft[name])}" ${extra}></label>`;
  const check = (name, label) =>
    `<label class="editor-check"><input type="checkbox" name="${name}"${draft[name] ? ' checked' : ''}>${label}</label>`;

  openIframeModal('', null);
  modalContent.innerHTML = `
    <form class="editor editor-create-node" autocomplete="off">
      <div class="editor-title">${placeTitle}</div>
      <fieldset class="editor-section">
        <legend>Основное</legend>
        ${input('title', 'Название', TITLE_MAX, 'required')}
        ${full ? input('shortTitle', 'Короткое название', SHORT_TITLE_MAX) : ''}
        ${full ? input('code', 'Номер', CODE_MAX) : ''}
        ${full ? input('articleUrl', 'Ссылка на статью', URL_MAX, 'type="url" placeholder="https://…"') : ''}
        ${input('color', 'Цвет маркера', COLOR_MAX, 'placeholder="#ffd76a"')}
        ${check('wide', 'Широкий маркер')}
        ${full ? [
          ['story', 'Сюжет'], ['beacon', 'Маяк'], ['completed', 'Завершено'],
          ['pinned', 'Закрепить'], ['location', 'Локация'], ['alliance', 'Альянс'],
        ].map(([name, label]) => check(name, label)).join('') : ''}
      </fieldset>
      ${full ? `
      <fieldset class="editor-section">
        <legend>Набор игроков</legend>
        <label class="editor-field">Кого ищем
          <textarea name="recruit" maxlength="${RECRUIT_MAX}" rows="3">${escapeHtml(draft.recruit)}</textarea>
        </label>
      </fieldset>` : ''}
      <fieldset class="editor-section">
        <legend>Привязка и место</legend>
        <label class="editor-field">Где находится
          <select name="parent">
            ${option('', 'Отдельно на карте')}
            ${targets.length ? `<optgroup label="Точки на карте">${targets.map(n => option(n.id, nodeLabel(n))).join('')}</optgroup>` : ''}
            ${systems.length ? `<optgroup label="Системы">${systems.map(s => option(s.id, s.title)).join('')}</optgroup>` : ''}
          </select>
        </label>
        ${system ? `<div class="editor-place">
          <div>Место в системе: <b>${draft.systemX == null ? 'не указано' : `${draft.systemX}, ${draft.systemY}`}</b></div>
          <button type="button" class="editor-btn" data-act="pick-system">Указать в системе</button>
          ${draft.systemX == null ? '' : '<button type="button" class="editor-btn editor-btn--ghost" data-act="clear-system">Убрать место</button>'}
        </div>` : !draft.parent ? `<div class="editor-place">
          <div>Карта галактики: <b>${draft.x == null ? 'рядом с Феномом' : `${draft.x}, ${draft.y}`}</b></div>
          <button type="button" class="editor-btn" data-act="pick-map">Указать на карте</button>
          ${draft.x == null ? '' : '<button type="button" class="editor-btn editor-btn--ghost" data-act="clear-map">Убрать место</button>'}
        </div>` : ''}
        ${!full && draft.parent ? '<div class="editor-hint">Привязка появится на карте после подтверждения</div>' : ''}
      </fieldset>
      <fieldset class="editor-section">
        <legend>Связи</legend>
        <div class="editor-links">
          ${targets.map(n => linkChip(n, draft, noIncoming, nodeLabel(n))).join('')}
        </div>
      </fieldset>
      <fieldset class="editor-section">
        <legend>Описание и ${full ? 'картинка' : 'арт'}</legend>
        <div class="editor-hint">${full
          ? 'После создания бот попросит прислать описание или фото в личку'
          : 'Бот попросит текст или фото в личку. Для подтверждения понадобятся оба'}</div>
        <div class="editor-place">
          <button type="button" class="editor-btn" data-act="text">📝 Создать и описание</button>
          <button type="button" class="editor-btn" data-act="image">🖼 Создать и ${full ? 'картинку' : 'арт'}</button>
        </div>
      </fieldset>
      <div class="editor-status" role="status"></div>
      <div class="editor-actions">
        <button type="button" class="editor-btn editor-btn--ghost" data-act="back">Назад</button>
        <button type="button" class="editor-btn editor-btn--ghost" data-act="reset">Сбросить</button>
        <button type="submit" class="editor-btn editor-btn--primary">${createLabel}</button>
      </div>
    </form>`;

  const form = modalContent.querySelector('form');
  const {say, report} = statusHelpers(form);
  wireLinks(form, draft, say, 'связей');

  form.addEventListener('input', ({target: el}) => {
    if (el.name !== 'links' && el.name !== 'parent' && Object.prototype.hasOwnProperty.call(draft, el.name)) {
      draft[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
    }
    syncClosingConfirmation();
  });
  form.addEventListener('change', ({target: el}) => {
    if (el.name === 'parent') {
      if (draft.parent !== el.value) draft.systemX = draft.systemY = null;
      draft.parent = el.value;
      syncClosingConfirmation();
      showCreateNodeEditor();
    } else if (el.type === 'checkbox' && el.name !== 'links') {
      draft[el.name] = el.checked;
      syncClosingConfirmation();
    }
  });

  function submit(next) {
    const set = changesOf('world', data, draft);
    if (!draft.title) { say('Название не может быть пустым.', true); return; }
    if (targets.some(n => normalizeName(n.data.title || n.data.name || n.id) === normalizeName(draft.title))) {
      say('Точка с таким названием уже есть на карте.', true);
      return;
    }
    if (!full && /@|tg:\/\/|(?:\bt|telegram)\.me\//i.test(draft.title)) {
      say('В названии не должно быть @имён и ссылок на Telegram.', true);
      return;
    }
    if (set.parent) { delete set.x; delete set.y; }
    if (!set.parent?.startsWith('system:')) { delete set.systemX; delete set.systemY; }
    delete set.draft;
    if (!full) Object.keys(set).forEach(name => { if (!PLAYER_KEYS.includes(name)) delete set[name]; });
    const problem = nodeProblemOf(set);
    if (problem) { say(problem, true); return; }
    const result = sendToBot({v: 1, t: 'create_node', set, ...(next ? {next} : {})}, null);
    if (result.ok) drafts.delete(key);
    else syncClosingConfirmation();
    report(result);
  }

  form.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') {
      showEditorList();
    } else if (act === 'reset') {
      drafts.delete(key);
      syncClosingConfirmation();
      showCreateNodeEditor();
    } else if (act === 'pick-map' || act === 'pick-system') {
      const title = draft.title || placeTitle;
      const onPick = (x, y) => (point) => {
        draft[x] = Math.round(point.x);
        draft[y] = Math.round(point.y);
        syncClosingConfirmation();
      };
      if (act === 'pick-map') hooks.pickPlace(title, onPick('x', 'y'), showCreateNodeEditor);
      else hooks.pickInSystem(title, draft.parent, onPick('systemX', 'systemY'), showCreateNodeEditor);
    } else if (act === 'clear-map' || act === 'clear-system') {
      if (act === 'clear-map') draft.x = draft.y = null;
      else draft.systemX = draft.systemY = null;
      syncClosingConfirmation();
      showCreateNodeEditor();
    } else if (act === 'text' || act === 'image') {
      submit(act);
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit(null);
  });
}

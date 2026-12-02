import {draftBackup, isDraftObject} from './draft-backup.js?v=9';
import {build} from '../js/reader.js?v=272';
import {resolveModule} from '../js/records.js?v=272';
import {captureWikiGasConfig, hashWikiBytes, packWikiRequest, restartMapWikiDraft} from '../js/wiki-editor-entry.js?v=272';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const run = params.get('run') || '';
const key = 'wiki-editor:' + run;
const tg = window.Telegram?.WebApp;
const encoder = new TextEncoder();
const gas = captureWikiGasConfig();
const writable = new Set(['p', 'blockquote', 'ul', 'ol', 'figure']);
let draft, catalog, modules, wikiConfig, current, protectedIds, busy = false;
const live = /^[a-f0-9]{24}$/.test(run) && tg?.platform && tg.platform !== 'unknown';

function status(s) { $('status').textContent = s; }
function element(tag, text, cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(label, fn) {
  const el = element('button', label);
  el.type = 'button';
  el.onclick = fn;
  return el;
}
function store() {
  try { draft.saved = Date.now(); localStorage.setItem(key, JSON.stringify(draft)); return true; }
  catch { status('Не удалось сохранить черновик на устройстве. Оставь это окно открытым.'); return false; }
}
function normalized(obj) {
  if (Array.isArray(obj)) return obj.map(normalized);
  if (!obj || typeof obj !== 'object') return obj;
  return Object.fromEntries(Object.keys(obj).sort().map(k => [k, normalized(obj[k])]));
}
async function signature(node) {
  const v = {t:node.t, c:node.c || []};
  if (node.t === 'figure') Object.assign(v, {src:node.src || '', cap:node.cap || []});
  return hashWikiBytes(encoder.encode(JSON.stringify(normalized(v))));
}
function plain(node) {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(plain).join('');
  if (node.t === 'br') return '\n';
  if (node.t === 'ul' || node.t === 'ol') return (node.c || []).map(plain).join('\n');
  return plain((node.t === 'figure' ? node.cap : node.c) || []);
}
function flatten(nodes) {
  return nodes.flatMap(n => n?.t === 'section' ? flatten(n.c || []) : n?.t === 'toc' ? [] : [n]);
}
function textarea(parent, value, label, fn) {
  const input = element('textarea');
  input.value = value;
  input.setAttribute('aria-label', label);
  input.placeholder = label;
  input.rows = Math.min(18, Math.max(3, Math.ceil(value.length / 64)));
  input.oninput = () => { fn(input.value); store(); };
  parent.append(input);
  return input;
}
function additions(box, id) {
  const rows = draft.add[id] || [];
  for (const [i, row] of rows.entries()) {
    const el = element('div', '', 'addition');
    const label = {p:'Новый абзац', h3:'Новый заголовок', photo:'Подпись к фото'}[row.type];
    el.append(element('span', label, 'hint'));
    textarea(el, row.text, label, text => { row.text = text; });
    el.append(button('Убрать', () => { rows.splice(i, 1); store(); render(); }));
    box.append(el);
  }
  const actions = element('div', '', 'actions');
  const add = button('Вставить после…', () => {
    actions.replaceChildren();
    for (const [type, name] of [['p','Абзац'],['h3','Заголовок'],['photo','Фото']]) {
      actions.append(button(name, () => {
        (draft.add[id] ||= []).push({type, text:''});
        store(); render();
        const added = document.getElementById('block-' + id).querySelectorAll('.addition textarea');
        added[added.length - 1]?.focus();
      }));
    }
  });
  if (!id) add.textContent = 'Добавить в статью…';
  actions.append(add);
  box.append(actions);
}
function render() {
  const box = $('blocks');
  box.replaceChildren();
  for (const n of current) {
    const id = n?.id;
    const row = element('section', '', 'block');
    if (id) row.id = 'block-' + id;
    const change = id && draft.changes[id];
    const body = element('div', '', 'body' + (change?.kind === 'del' ? ' deleted' : ''));
    build([n], body);
    for (const img of body.querySelectorAll('img')) img.src = '../' + img.getAttribute('src');
    row.append(body);
    if (id && writable.has(n.t) && !protectedIds.has(id)) {
      const controls = element('div', '', 'actions');
      if (change?.kind === 'set') textarea(row, change.text, 'Текст правки', text => { change.text = text; });
      if (change) controls.append(button('Отменить правку', () => { delete draft.changes[id]; store(); render(); }));
      else {
        controls.append(button('Изменить', () => {
          draft.changes[id] = {kind:'set', text:plain(n)}; store(); render();
          document.getElementById('block-' + id).querySelector('textarea').focus();
        }), button('Удалить', () => { draft.changes[id] = {kind:'del'}; store(); render(); }));
      }
      row.append(controls);
    }
    if (id && !protectedIds.has(id)) additions(row, id);
    box.append(row);
  }
  if (!current.length) {
    const row = element('section'); row.id = 'block-';
    additions(row, ''); box.append(row);
  }
}
function articleBlocks(moduleId) {
  const module = modules[moduleId];
  let nodes = draft.doc.c;
  const conf = wikiConfig.groups.flatMap(g => g.articles || []).find(c => c.id === draft.article);
  const protectedIds = new Set();
  let inIndex = false;
  function inspect(seq, alias) {
    for (const [i, b] of seq.entries()) {
      if (b.t === 'section') { inspect(b.c || [], b.id); continue; }
      const wrapper = i === 0 && alias;
      if (conf?.index && (b.id === conf.index || wrapper === conf.index)) inIndex = true;
      else if (wrapper || /^h[1-6]$/.test(b.t)) inIndex = false;
      if (inIndex || (b.t === 'figure' && plain(b).trim() === '>|end|<') ||
          (b.t === 'p' && /^к списку\.?$/iu.test(plain(b).trim()))) protectedIds.add(b.id);
    }
  }
  inspect(nodes);
  if (module) {
    const part = resolveModule(draft.doc, module.selector);
    if (part.status !== 'ok') throw Error('Границы раздела изменились. Открой статью целиком.');
    nodes = part.blocks;
  }
  return {current: flatten(nodes), protectedIds};
}
function selectModule() {
  ({current, protectedIds} = articleBlocks(draft.module));
  render();
}
async function get(path) {
  const response = await fetch('../' + path, {cache:'no-cache'});
  if (!response.ok) throw Error('Не удалось загрузить справочник.');
  return response.json();
}
function option(select, value, text) { select.add(new Option(text, value)); }
async function openArticle(article, preserve = false, initialModule = '') {
  const entry = catalog.find(e => e.id === article);
  const doc = preserve ? draft.doc : entry ? await get(entry.file + '?h=' + encodeURIComponent(entry.hash)) : {c:[]};
  if (!preserve) draft = {article, title:'', module:initialModule, doc, changes:{}, add:{}};
  $('article').value = article;
  $('titleRow').hidden = !!article;
  $('title').value = draft.title;
  $('module').replaceChildren();
  option($('module'), '', 'Вся статья');
  for (const [id, m] of Object.entries(modules)) {
    if (m.articleId === article) option($('module'), id, m.title);
  }
  $('moduleRow').hidden = $('module').options.length < 2;
  $('module').value = draft.module;
  selectModule();
  store();
}
function dirty() {
  return !!draft.title || Object.keys(draft.changes).length || Object.values(draft.add).some(v => v.length);
}
function articleEdits(changes, add, blocks, protectedIds) {
  const anchors = new Map(blocks.filter(node => node?.id && !protectedIds.has(node.id))
    .map(node => [node.id, node.t]));
  if (!blocks.length) anchors.set('', '');
  const edits = Object.entries(changes).flatMap(([id, edit]) => {
    if (!writable.has(anchors.get(id)) || !isDraftObject(edit)) return [];
    if (edit.kind === 'del') return [[id, {kind: 'del'}]];
    if (edit.kind === 'set' && typeof edit.text === 'string') return [[id, {kind: 'set', text: edit.text}]];
    return [];
  });
  const additions = Object.entries(add).flatMap(([id, rows]) => {
    if (!anchors.has(id) || !Array.isArray(rows)) return [];
    const valid = rows.filter(row => isDraftObject(row) && ['p', 'h3', 'photo'].includes(row.type) &&
      typeof row.text === 'string').map(({type, text}) => ({type, text}));
    return valid.length ? [[id, valid]] : [];
  });
  return {changes: Object.fromEntries(edits), add: Object.fromEntries(additions)};
}
function prepareArticleBackup(data) {
  if (data.kind !== 'article') throw Error('Этот файл от анкеты. Открой нужного персонажа.');
  if (typeof data.article !== 'string' || typeof data.module !== 'string' ||
      typeof data.title !== 'string' || data.title.length > 150 ||
      !isDraftObject(data.changes) || !isDraftObject(data.add)) {
    throw Error('В файле повреждены данные черновика статьи.');
  }
  if (data.article !== draft.article) {
    const entry = catalog.find(e => e.id === data.article);
    if (data.article && !entry) throw Error('Статьи из черновика больше нет в справочнике.');
    throw Error('Этот файл от другой статьи. Выбери «' + (entry?.title || 'Новая статья') + '» и загрузи файл снова.');
  }
  if (data.module && (!Object.hasOwn(modules, data.module) || modules[data.module].articleId !== draft.article)) {
    throw Error('Раздел из черновика больше недоступен в этой статье.');
  }
  const view = articleBlocks(data.module);
  const next = articleEdits(data.changes, data.add, view.current, view.protectedIds);
  const skipped = Object.keys(data.changes).length !== Object.keys(next.changes).length ||
    Object.entries(data.add).some(([id, rows]) => !Array.isArray(rows) ||
      rows.length !== (Object.hasOwn(next.add, id) ? next.add[id].length : 0));
  const title = draft.article ? '' : data.title;
  if (skipped && !title && !Object.keys(next.changes).length && !Object.keys(next.add).length) {
    throw Error('Правки из черновика не подходят к открытому тексту статьи.');
  }
  return () => {
    Object.assign(draft, next, {title, module: data.module});
    delete draft.packets;
    delete draft.gasPacket;
    $('new-draft').hidden = true;
    $('title').value = title;
    $('module').value = draft.module;
    ({current, protectedIds} = view);
    const saved = store();
    render();
    return 'Черновик восстановлен.' + (skipped ? ' Некоторые правки пропущены: проверь текст статьи.' : '') +
      (saved ? '' : ' Не удалось сохранить его на устройстве.');
  };
}
async function request() {
  const ops = [];
  for (const node of (current.length ? current : [{id:''}])) {
    if (node.id === undefined) continue;
    const id = node.id, edit = draft.changes[id], rows = draft.add[id] || [];
    if (!edit && !rows.length) continue;
    const base = id ? await signature(node) : '';
    if (edit?.kind === 'del') ops.push({kind:'del', id, base});
    if (edit?.kind === 'set' && edit.text.trim() !== plain(node).trim()) {
      if (!edit.text.trim()) throw Error('Для удаления абзаца нажми «Удалить».');
      ops.push({kind:'set', id, base, text:edit.text.trim()});
    }
    if (rows.length) {
      const blocks = rows.flatMap(r => r.type === 'p' ? r.text.trim().split(/\n\s*\n/u).map(text => ({type:'p',text})) : [r]);
      if (blocks.some(r => r.type !== 'photo' && !r.text.trim())) throw Error('Заполни или убери пустой блок.');
      ops.push({kind:'insert', id, base, blocks});
    }
  }
  if (!draft.article && !draft.title.trim()) throw Error('Введи название новой статьи.');
  if (!ops.length) throw Error('В черновике пока нет изменений.');
  return {article:draft.article, title:draft.title.trim(), module:draft.module, ops};
}
function send(i) {
  const packet = draft?.packets?.[i - 1];
  if (!packet) throw Error('На этом устройстве нет этой части. Вернись к черновику на исходном устройстве.');
  if (!live) throw Error('Открой редактор кнопкой Картографа в личке через /wiki_editor.');
  if (encoder.encode(packet).length > 4096) throw Error('Часть слишком велика для Telegram.');
  tg.sendData(packet);
}
function transfer(i, notice = '') {
  $('form').hidden = true;
  const n = draft?.packets?.length;
  if (!n || !Number.isInteger(i) || i < 1 || i > n) throw Error('Черновик для передачи не найден на этом устройстве.');
  status(notice || 'Передача правки · часть ' + i + ' из ' + n);
  const retry = $('resend');
  retry.hidden = false;
  retry.onclick = () => { try { send(i); } catch (e) { status(e.message); } };
  if (!params.has('manual')) retry.click();
}
async function uploadDraft(raw, size, hash) {
  if (size > 262144) throw Error('Черновик превышает 256 КБ.');
  const id = run + '_' + hash.slice(0, 12);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const resp = await fetch(gas.u, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=UTF-8'},
      body: JSON.stringify({action: 'put', ticket: gas.t, id, sha256: hash, body: raw}),
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    });
    const data = await resp.json();
    if (!resp.ok || data?.ok !== true || data.sha256 !== hash || data.bytes !== size || data.id !== id) {
      throw Error('Хранилище не подтвердило отправку черновика.');
    }
    const packet = JSON.stringify({t: 'wiki_article_gas', run, id, hash, bytes: size});
    if (encoder.encode(packet).length > 4096) throw Error('Квитанция слишком велика для Telegram.');
    return packet;
  } finally {
    clearTimeout(timeout);
  }
}
async function save(buildRequest = request) {
  if (busy || $('form').inert) return;
  busy = true;
  $('form').inert = true;
  $('new-draft').disabled = true;
  try {
    if (!live) throw Error(draft.character ? 'Открой редактор кнопкой карты в личке Картографа.'
      : 'Открой /wiki_editor в личке Картографа для отправки.');
    const req = await buildRequest();
    const raw = JSON.stringify(req);
    const bytes = encoder.encode(raw);
    let notice = '';
    if (gas && bytes.length > 2800) {
      status('Отправляю черновик…');
      let packet;
      try {
        packet = await uploadDraft(raw, bytes.length, await hashWikiBytes(bytes));
      } catch {
        notice = 'Быстрая отправка не сработала — передаю частями через Telegram…';
        status(notice);
      }
      if (packet) {
        draft.gasPacket = packet;
        if (!store()) return;
        tg.sendData(draft.gasPacket);
        return;
      }
    }
    delete draft.gasPacket;
    draft.packets = (await packWikiRequest(req, run)).map(packet => JSON.stringify(packet));
    if (!store()) { delete draft.packets; return; }
    transfer(1, notice);
  } catch (e) { status(e.message); $('status').scrollIntoView(); }
  finally {
    $('form').inert = false;
    $('new-draft').disabled = false;
    busy = false;
  }
}
async function start() {
  tg?.ready(); tg?.expand();
  for (const old of Object.keys(localStorage).filter(k => k.startsWith('wiki-editor:') && k !== key)) {
    const saved = JSON.parse(localStorage.getItem(old) || '{}').saved || 0;
    if (Date.now() - saved > 7 * 86400000) localStorage.removeItem(old);
  }
  draft = JSON.parse(localStorage.getItem(key) || 'null');
  const revise = params.get('revise');
  const correcting = revise && draft && draft.revise !== revise;
  if (correcting) {
    delete draft.packets;
    delete draft.gasPacket;
    draft.revise = revise;
  }
  if (params.has('part') || draft?.packets) return transfer(Number(params.get('part') || 1));
  if (params.get('from') === 'map' && draft?.gasPacket) {
    $('new-draft').hidden = false;
    $('new-draft').onclick = () => {
      try { restartMapWikiDraft(); } catch { status('Не удалось начать новый черновик на этом устройстве.'); }
    };
  }
  if (params.has('character') || draft?.character) {
    const {openSheetEditor} = await import('./sheet-editor.js?v=9');
    const character = params.get('character') || draft.character;
    await openSheetEditor({character, draft, get, live, correcting,
      store(next) { draft = next; return store(); }, send: save, status});
    if (params.get('from') === 'map') {
      $('back').hidden = false;
      $('back').onclick = () => history.back();
    }
    return;
  }
  const [index, mod, conf] = await Promise.all([get('articles/index.json'), get('modules.json'), get('wiki.json')]);
  wikiConfig = conf;
  catalog = Object.values(index.articles).filter(e => e.own && /^articles\/(own|tt)\/[\w.@/-]+\.json$/.test(e.file) && !e.file.includes('..'))
    .map(e => ({...e, id:e.file.slice(9, -5)})).sort((a,b) => a.title.localeCompare(b.title, 'ru'));
  modules = mod.modules;
  option($('article'), '', 'Новая статья');
  for (const e of catalog) option($('article'), e.id, e.title);
  const selected = catalog.find(e => e.hash === params.get('entry')) || catalog[0];
  if (correcting && draft.article) {
    const fresh = catalog.find(e => e.id === draft.article);
    if (fresh) draft.doc = await get(fresh.file + '?h=' + encodeURIComponent(fresh.hash));
  }
  const fromMap = params.get('from') === 'map';
  const picked = fromMap ? params.get('article') || '' : selected?.id || '';
  const section = fromMap ? params.get('module') || '' : '';
  if (!draft && ((picked && !catalog.some(e => e.id === picked)) || (section && modules[section]?.articleId !== picked))) {
    throw Error('Эта статья или её раздел изменились. Вернись в поиск карты и выбери их снова.');
  }
  await openArticle(draft?.article ?? picked, !!draft, section);
  if (fromMap) {
    $('back').hidden = false;
    $('back').onclick = () => history.back();
  }
  $('title').oninput = () => { draft.title = $('title').value; store(); };
  $('article').onchange = async () => {
    const id = $('article').value;
    if (dirty() && !confirm('Перейти к другой статье и сбросить эти изменения?')) { $('article').value = draft.article; return; }
    $('form').inert = true;
    try { await openArticle(id); } catch (e) { status(e.message); $('article').value = draft.article; }
    finally { $('form').inert = false; }
  };
  $('module').onchange = () => {
    if (dirty() && !confirm('Открыть другой раздел и сбросить эти изменения?')) { $('module').value = draft.module; return; }
    draft.module = $('module').value; draft.changes = {}; draft.add = {};
    selectModule(); store();
  };
  draftBackup({
    snapshot: () => ({kind: 'article', article: draft.article, module: draft.module, title: draft.title,
      ...articleEdits(draft.changes, draft.add, current, protectedIds)}),
    prepare: prepareArticleBackup, dirty,
  });
  $('save').onclick = () => save();
  $('form').hidden = false;
  status(correcting ? 'Сверь свой черновик с текущим текстом статьи и отправь исправленную версию.' :
    live ? 'Измени нужные абзацы. На место картинки вставь «Фото» и прикрепи её позже в чате.' :
    'Для отправки правки открой /wiki_editor в личке Картографа.');
}
start().catch(e => status(e.message));

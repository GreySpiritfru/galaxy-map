// Одна панель для обеих карт, систем и графа. Вкладки принадлежат конкретному
// открытию, чтобы «Назад» из анкеты возвращало к прежнему месту в списке.
import { whenRegistryReady, openRecord } from './open-record.js?v=337';

let panel = null;
const changed = () => document.dispatchEvent(new Event('marker-group-change'));
export const groupDepth = () => panel?.pages.length || 0;
export const groupFocus = () => panel?.pages.at(-1)?.querySelector('.mg-close');
export function closeGroup() {
  if (!panel) return;
  panel.layer.remove();
  panel = null;
  changed();
}
export function backGroup() {
  if (!panel) return false;
  if (panel.pages.length === 1) closeGroup();
  else {
    panel.pages.pop().remove();
    panel.pages.at(-1).hidden = false;
    changed();
  }
  return true;
}

const iconPaths = {
  people: '<circle cx="10" cy="8" r="3.5"/><path d="M3 20v-1a7 5 0 0 1 14 0v1M16 5a3.5 3.5 0 0 1 0 6M18 14q4 1 4 5"/>',
  map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2Zm6-2v16m6-14v16"/>',
  book: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6m-6 4h6m-6 4h4"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/>',
  branch: '<circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><path d="M12 8v4H5v4m7-4h7v4"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
};
function element(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function icon(name) {
  const el = element('span', 'mg-icon');
  el.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + iconPaths[name] + '</svg>';
  return el;
}
function button(cls, title, action) {
  const btn = element('button', cls);
  btn.type = 'button';
  btn.setAttribute('aria-label', title);
  btn.addEventListener('click', action);
  return btn;
}
const children = node => node.children.filter(c => c.onMap);
function people(node) {
  return children(node).flatMap(c => c.kind === 'character' ? [c, ...people(c)] : people(c));
}
export function markerCount(node) {
  if (node.kind === 'system') return 0;
  return people(node).length || children(node).length;
}

export function openGroup(root, {portrait, title, open, onMap, selected}) {
  closeGroup();
  const layer = element('div', 'marker-group');
  const pages = [];
  panel = {layer, pages};
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.addEventListener('click', e => { if (e.target === layer) closeGroup(); });
  layer.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const buttons = [...pages.at(-1).querySelectorAll('button:not(:disabled)')];
    if (e.shiftKey && e.target === buttons[0]) { e.preventDefault(); buttons.at(-1)?.focus(); }
    if (!e.shiftKey && e.target === buttons.at(-1)) { e.preventDefault(); buttons[0]?.focus(); }
  });
  document.body.append(layer);
  const label = n => title(n).trim();
  function page(heading, wheel = false) {
    if (pages.length) pages.at(-1).hidden = true;
    const card = element('section', wheel ? 'mg-page mg-wheel' : 'mg-page mg-card');
    const bar = element('header', 'mg-bar');
    if (pages.length) {
      const back = button('mg-back', 'Назад', backGroup);
      back.append(icon('back'));
      bar.append(back);
    }
    bar.append(element('h2', 'mg-title', heading));
    const close = button('mg-close', 'Закрыть', closeGroup);
    close.append(icon('close'));
    bar.append(close);
    const body = element('div', 'mg-body');
    card.append(bar, body);
    pages.push(card);
    layer.append(card);
    layer.setAttribute('aria-label', label(root));
    changed();
    return body;
  }
  function actionRow(body, text, art, fn, count) {
    const btn = button('mg-row', text, fn);
    btn.append(art, element('span','mg-name',text));
    if (count) btn.append(element('span','mg-number',count));
    btn.append(icon('next'));
    body.append(btn);
    return btn;
  }
  function roster(node, target) {
    const list = people(node);
    const body = page((node === root ? 'Персонажи' : label(node)) + ' · ' + list.length);
    const sub = button('mg-owner', 'Описание · ' + label(node), () => open(node));
    sub.append(portrait(node),element('span','mg-name',label(node)),icon('book'));
    body.append(sub);
    const grid = element('div','mg-grid');
    for (const person of list) {
      const full = person.data.name || label(person);
      const btn = button('mg-person',full,()=>open(person));
      btn.dataset.person = person.id;
      btn.title = full;
      btn.append(portrait(person),element('span','mg-caption',person.data.shortTitle || full));
      if (person === target) btn.setAttribute('aria-current','true');
      grid.append(btn);
    }
    body.append(grid);
    if (target) grid.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
  }
  function branch(node, target) {
    if (!markerCount(node)) return open(node);
    if (!node.data.submap && children(node).every(c => c.kind === 'character')) return roster(node,target);
    wheel(node);
  }
  function places(node) {
    const body = page('Локации');
    const visit = id => openRecord(id, '', {fromGroup:true});
    body.textContent = 'Загрузка…';
    whenRegistryReady().then(reg => {
      if (!body.isConnected) return;
      body.replaceChildren();
      const records = (id,kind) => (reg.children.get(id)||[]).map(k=>reg.byId.get(k)).filter(r=>r?.kind===kind);
      const zones = records(node.id,'zone');
      if (!zones.length) {
        actionRow(body,'Открыть схему',icon('map'),()=>onMap(node));
        return;
      }
      for (const zone of zones) {
        const buildings = records(zone.id,'building');
        actionRow(body,zone.title,icon('pin'),()=>{
          if (!buildings.length) return visit(zone.id);
          const nested = page(zone.title);
          actionRow(nested,'О районе',icon('book'),()=>visit(zone.id));
          for (const item of buildings) actionRow(nested,item.title,icon('pin'),()=>visit(item.id));
        },buildings.length);
      }
    });
  }
  function wheel(node) {
    const list = people(node);
    const nodes = children(node).filter(c=>c.kind!=='character');
    const entries = [];
    const add = (name,art,action,count) => entries.push({name,art,action,count});
    if (list.length) add('Персонажи',icon('people'),()=>roster(node),list.length);
    const inside = () => {
      const body = page('Внутри · ' + label(node));
      nodes.forEach(c=>actionRow(body,label(c),portrait(c),()=>branch(c),markerCount(c)));
    };
    const hasMap = !!node.data.submap;
    if (nodes.length > 6 - entries.length - (hasMap ? 3 : 1)) add('Внутри',icon('branch'),inside,nodes.length);
    else for (const c of nodes) add(label(c),portrait(c),()=>branch(c),markerCount(c));
    if (hasMap) add('Локации',icon('pin'),()=>places(node));
    add('Описание',icon('book'),()=>open(node));
    if (hasMap) add('Схема',icon('map'),()=>onMap(node));
    const body = page(label(node), true);
    const dial = element('div','mg-dial');
    const center = button('mg-core','Открыть · '+label(node),()=>open(node));
    center.append(portrait(node));
    dial.append(center);
    entries.forEach(({name,art,action,count},i)=>{
      const item = button('mg-spoke',count?name+' · '+count:name,action);
      const angle = i*2*Math.PI/entries.length;
      item.style.left = (50 + 34*Math.sin(angle))+'%';
      item.style.top = (50 - 34*Math.cos(angle))+'%';
      const face = element('span','mg-disc');
      face.append(art);
      if (count) face.append(element('span','mg-count',count));
      item.append(face,element('span','mg-label',name));
      dial.append(item);
    });
    body.append(dial);
  }
  branch(root, selected);
  if (selected && selected!==root && pages[0]?.classList.contains('mg-wheel')) {
    if (selected.kind==='character') roster(root,selected);
    else branch(selected);
  }
}

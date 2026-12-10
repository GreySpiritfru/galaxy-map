/* ============================================================
   Анкета персонажа по шаблону (02.11.2026, перенос планшета, шаг 4.3; вид —
   макет N5, из mock/n6/cards.js characterCard).

   Сверху — имя, прозвища, Раса / Возраст / Роль / Сюжет и арт; дальше пункты
   шаблона 1.4–4.2 (названия из шаблона, длинные — «Читать полностью»);
   «Остальное из анкеты» — преамбула, неизвестные пункты, повторы; «Арты» —
   все картинки анкеты. Ничего не теряется:
   разбор (js/sheet-parser.js) — индекс поверх исходника, нераспознанное — в
   «Остальном из анкеты». Блока «Анкета целиком» (исходник ещё раз) с v=243 нет —
   владелец: всё уже написано выше. Не узнан ни один пункт — null, окно
   показывает анкету целиком, как раньше.
   Текст — тем же белым списком, что статьи (js/reader.js build).
   ============================================================ */
import { parseSheet, sheetImages, sheetText, SHEET_TEMPLATE, ZW } from './sheet-parser.js?v=277';
import { build, wireLinks } from './reader.js?v=277';
import { viewImages } from './viewer.js?v=277';

const LONG = 700;   // знаков в пункте — дальше свёрнуто
const hasFigure = b => b && typeof b === 'object' && ['figure', 'img'].includes(b.t);
const fieldText = list => (list || []).flatMap(f => f.blocks.filter(b => !hasFigure(b)).map(sheetText))
  .join(' ').replace(ZW, '').replace(/\s+/g, ' ').trim();

function el(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (v == null || v === false) return;
    if (k === 'onclick') node.addEventListener('click', v);
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  });
  kids.flat().forEach(k => { if (k != null && k !== false) node.append(k); });
  return node;
}
function blocks(list) {
  const box = el('div', {class: 'mirror-article pc-text'});
  build(list, box);
  return box;
}
function expandable(content, text) {
  if (text.length <= LONG) return content;
  const box = el('div', {class: 'pc-long'}, content);
  const more = el('button', {type: 'button', class: 'pc-more', 'aria-expanded': 'false', onclick() {
    const on = box.classList.toggle('open');
    more.textContent = on ? 'Свернуть' : 'Читать полностью';
    more.setAttribute('aria-expanded', String(on));
  }}, 'Читать полностью');
  return [box, more];
}

export function sheetAliases(value, title) {
  // В анкете апостроф и точка в конце имени бывают другие («Гил’ви.»).
  const same = n => n.toLowerCase().replace(/[’‘ʼ`]/g, "'").replace(/[.\s]+$/, '');
  return value.replace(/\s+/g,' ').trim().split(/\s*[/|]\s*|,\s+(?=[«"А-ЯЁ])/).filter(n => n && same(n) !== same(title))
    .join(', ').replace(/\.$/, '');
}

/* doc — копия анкеты (AST), url — её адрес, char — {name, race, role, image},
   parent — {title, story}. В редакторе значения отмечены для правки на месте. */
export function renderSheetCard(doc, url, char, parent, scroller, edit) {
  const parsed = parseSheet(doc);
  if (parsed.fallback && !edit) return null;
  const {fields} = parsed;
  const value = (key, fallback = '') => edit?.changes[key] ?? fallback;
  const fieldAttrs = (key, label, placeholder = 'Добавить') => edit ? {
    'data-sheet-edit-field': key, 'data-field-label': label, 'data-placeholder': placeholder,
  } : {};
  const title = value('displayName', char.name || '');
  const imgs = sheetImages(doc);
  const srcs = [...new Set([...imgs, ...(imgs.length ? [] : [char.image])].filter(Boolean))];
  const imageSizes = new Map();
  const captions = new Map();
  function collectSizes(nodes) {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      if (n.src && n.w > 0 && n.h > 0) imageSizes.set(n.src, {w: n.w, h: n.h});
      if (doc.characterSheet && hasFigure(n) && n.src && n.cap?.length) {
        const earlier = captions.get(n.src);
        captions.set(n.src, earlier ? [...earlier, {t:'br'}, ...n.cap] : n.cap);
      }
      if (Array.isArray(n.c)) collectSizes(n.c);
      if (Array.isArray(n.cap)) collectSizes(n.cap);
    }
  }
  collectSizes(doc.c);
  const galleryImages = srcs.map(src => ({src, ...imageSizes.get(src)}));

  const alias = sheetAliases(value('name', fieldText(fields.name)), title);
  const fact = (key, label, text) => {
    if (edit) {
      const editable = key !== 'parent';
      return el('div', {class: editable ? 'pc-edit-fact editable' : 'pc-edit-fact'}, el('dt', {}, label),
        el('dd', editable ? fieldAttrs(key, label) : {}, text));
    }
    return text ? [el('dt', {}, label), el('dd', {class: text.length > 70 ? 'clamp' : null,
      onclick(e) { e.currentTarget.classList.remove('clamp'); }}, text)] : null;
  };
  const src = edit ? edit.imageUrl(edit.gallery[0]?.src || (!edit.gallery.length && char.image)) : srcs[0];
  const portrait = src || edit ? el('button', {type: 'button', class: src ? 'pc-art' : 'pc-art ph',
    style: src ? `background-image:url("${encodeURI(src)}")` : null, 'data-sheet-photo': edit ? 0 : null,
    'aria-label': edit ? 'Изменить портрет' : `Арт: ${title}, открыть`,
    onclick: edit ? null : () => viewImages(galleryImages)},
    src ? '' : edit.gallery.length ? el('span', {class:'pc-photo-pending'}, 'Новое фото') : title.charAt(0))
    : el('div', {class: 'pc-art ph', 'aria-hidden': 'true'}, title.charAt(0));
  const top = el('div', {class: 'pc-top', 'data-sheet-template': parsed.templateId},
    el('div', {}, el('h1', {class: 'pc-name', ...fieldAttrs('displayName', 'Имя на карте')}, title),
      alias || edit ? el('div', {class: 'pc-alias', ...fieldAttrs('name', 'Имя/Прозвище', 'Добавить прозвище')}, alias) : null,
      el('dl', {class: 'pc-facts'}, fact('race', 'Раса', value('race', fieldText(fields.race) || char.race)),
        fact('age', 'Возраст', value('age', fieldText(fields.age))), fact('role', 'Роль', value('role', char.role)),
        parent ? fact('parent', parent.story ? 'Сюжет' : 'Где', parent.title) : null)),
    edit ? el('div', {}, portrait, el('div', {'data-sheet-portrait-actions': '', hidden: ''})) : portrait);

  const field = f => {
    const text = fieldText([f]);
    const list = f.blocks.filter(b => !hasFigure(b));
    if (!edit && !text && !list.some(b => b && b.t && !['p', 'anchor'].includes(b.t))) return null;
    const content = blocks(list);
    // «Голос» — обычно ссылка на запись: подпись короче адреса.
    if (f.key === 'voice') content.querySelectorAll('a[href]').forEach(a => {
      if (/^https?:/i.test(a.getAttribute('href'))) { a.classList.add('pc-voice'); if (/^https?:/i.test(a.textContent.trim())) a.textContent = 'Послушать →'; }
    });
    for (const [k,v] of Object.entries(fieldAttrs(f.key, f.templateTitle, 'Добавить текст'))) content.setAttribute(k, v);
    return el('section', {class: 'pc-sec', 'data-sheet-field': f.key}, el('h2', {}, f.templateTitle),
      edit ? content : expandable(content, text));
  };
  const body = SHEET_TEMPLATE.fields.filter(f => !['name', 'race', 'age'].includes(f.key))
    .flatMap(f => {
      if (!edit) return (fields[f.key] || []).map(field);
      const blocks = f.key in edit.changes ? edit.changes[f.key].split(/\n\s*\n/u).filter(Boolean).map(t => ({t:'p', c:[t]}))
        : (fields[f.key] || []).flatMap(part => part.blocks).filter(n => n?.t !== 'p' || sheetText(n).trim());
      return field({key:f.key, templateTitle:f.title, blocks});
    });

  // Преамбула, неизвестные пункты, подписи к картинкам и повторы имени/расы/возраста — видно, не теряется.
  const rest = [
    ...parsed.preamble,
    ...parsed.rest.flatMap(s => s.blocks),
    ...(!doc.characterSheet ? parsed.segments.filter(s => s.key).flatMap(s => s.blocks.filter(b => hasFigure(b) && b.cap && b.cap.length).map(b => ({t: 'blockquote', c: b.cap}))) : []),
    ...['name', 'race', 'age'].flatMap(key => (fields[key] || []).flatMap((f, i) =>
      i > 0 || (!doc.characterSheet && f.blocks.some(b => hasFigure(b) && b.cap && b.cap.length)) ? [{t: 'h3', c: [f.templateTitle]}, ...f.blocks] : [])),
  ].filter(b => !hasFigure(b));
  const restOn = rest.some(b => sheetText(b).replace(ZW, '').trim());
  const restNode = restOn ? edit
    ? el('section', {class: 'pc-sec'}, el('h2', {}, 'Остальное из анкеты'), blocks(rest))
    : el('details', {class: 'sheet-rest'}, el('summary', {}, 'Остальное из анкеты'), blocks(rest)) : null;

  const galleryCaptions = images => images.filter(src => captions.has(src)).map(src => blocks([{t:'p', c:captions.get(src)}]));
  const gallery = edit ? el('section', {class: 'pc-arts'}, el('h2', {}, 'Арты'), el('div', {class: 'pc-gallery'},
    edit.gallery.slice(1).map((art, i) => {
      const path = edit.imageUrl(art.src);
      return el('button', {type: 'button', 'data-sheet-photo': i+1, 'aria-label': `Изменить арт ${i+1}`}, path
        ? el('img', {src: path, alt: '', loading: 'lazy'}) : el('span', {class:'pc-photo-pending'}, 'Новое фото'));
    }), el('button', {type:'button', 'data-sheet-add-art':'', disabled:edit.gallery.length >= edit.limit ? '' : null}, 'Добавить арт')),
    el('div', {'data-sheet-art-actions':'', hidden:''}), galleryCaptions(edit.gallery.map(art => art.src)))
    : srcs.length > 1 || captions.size ? el('section', {class: 'pc-arts'}, el('h2', {}, 'Арты'),
    el('div', {class: 'pc-gallery'}, srcs.slice(1).map((src, i) => el('button', {type: 'button',
      'aria-label': `Арт ${i + 2} из ${srcs.length}, открыть`, onclick: () => viewImages(galleryImages, i + 1)},
      el('img', {src, alt: '', loading: 'lazy'})))),
    galleryCaptions(srcs)) : null;
  const card = el('article', {class: 'pc-card'}, top, body, restNode, gallery);
  if (!edit) wireLinks(card, url, scroller);
  return card;
}

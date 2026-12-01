import {normalizeUrl} from '../js/reader.js?v=268';
import {parseSheet, sheetImages, sheetText, SHEET_TEMPLATE, ZW} from '../js/sheet-parser.js?v=268';

const $ = id => document.getElementById(id);
const template = SHEET_TEMPLATE.fields.map(f => ({key: f.key, label: f.title}));
const fields = [
  {key: 'displayName', label: 'Имя на карте'}, ...template.slice(0, 3),
  {key: 'role', label: 'Роль'}, {key: 'parent', label: 'Сюжет или место'}, ...template.slice(3),
];
const shortFields = new Set(['displayName', 'race', 'age', 'role', 'name']);
const imgRef = /^(?:articles\/img|images)\/[\w./-]+$/;

function el(tag, label, cls) {
  const node = document.createElement(tag);
  if (label) node.textContent = label;
  if (cls) node.className = cls;
  return node;
}

function button(text, fn) {
  const btn = el('button', text);
  btn.type = 'button';
  btn.onclick = fn;
  return btn;
}

function artUrl(value) {
  const path = (value || '').split('?')[0];
  return imgRef.test(path) && !path.includes('..') ? '../' + value : '';
}

function initialFields(doc, char) {
  const parsed = parseSheet(doc);
  const values = Object.fromEntries(SHEET_TEMPLATE.fields.map(({key}) => [key, (parsed.fields[key] || [])
    .flatMap(f => f.blocks.map(b => sheetText(b).replace(ZW, '').trim())).filter(Boolean).join('\n\n')]));
  return {...values, race: values.race || char.race || '', displayName: char.name || '',
    role: char.role || '', parent: char.parent || ''};
}

export async function openSheetEditor({character, draft, get, live, correcting, store, send, status}) {
  document.title = 'Правка анкеты · Феном';
  const header = document.querySelector('header');
  header.querySelector('span').textContent = 'Персонажи Фенома';
  header.querySelector('h1').textContent = 'Редактор анкеты';
  status('Загружаю анкету…');
  if (!/^[\w-]{1,64}$/.test(character) || (draft && draft.character !== character)) {
    throw Error('Персонаж не найден. Открой редактор из карты.');
  }
  const [characters, index, world] = await Promise.all([get('characters.json'), get('articles/index.json'), get('world.json')]);
  const char = characters.find(p => p.id === character);
  if (!char) throw Error('Персонажа уже нет на карте.');
  const entry = char.sheetUrl && index.articles[normalizeUrl(char.sheetUrl)];
  if (char.sheetUrl && (!entry || !/^articles\/(tt|tg|own)\/[\w.@/-]+\.json$/.test(entry.file) || entry.file.includes('..'))) {
    throw Error('Копия анкеты пока недоступна на карте.');
  }
  const doc = entry ? await get(entry.file + '?h=' + encodeURIComponent(entry.hash || '')) : {c: []};
  const values = initialFields(doc, char);
  const base = {url: char.sheetUrl || '', hash: entry?.hash || '', name: char.name || '',
    race: char.race || '', role: char.role || '', parent: char.parent || '', image: char.image || ''};
  const originalArt = sheetImages(doc).map(src => ({src}));
  const galleryChanged = gallery => JSON.stringify(gallery) !== JSON.stringify(originalArt);
  const work = draft || {character, base, changes: {}, gallery: [...originalArt], baseGallery: originalArt};
  const rebasedGallery = correcting && galleryChanged(work.baseGallery);
  if (correcting) {
    work.base = base;
    if (rebasedGallery) {
      work.gallery = [...originalArt, ...work.gallery.filter(art => !art.src)];
      work.baseGallery = originalArt;
    }
  }
  store(work);
  $('article').closest('label').hidden = true;
  const content = $('blocks');
  content.className = 'sheet-edit';
  const title = el('h2', '', 'sheet-edit-name');
  const subtitle = el('p', '', 'sheet-edit-sub');
  const hero = el('div', '', 'sheet-edit-top');
  const identity = el('div');
  const portrait = el('div', '', 'sheet-edit-portrait');
  identity.append(title, subtitle);
  hero.append(identity, portrait);
  content.append(hero);
  const value = key => work.changes[key] ?? values[key];
  const places = new Map(world.map(p => [p.id, p.title || p.id]));
  const placeName = id => places.get(id) || id;

  function updateHeader() {
    title.textContent = value('displayName') || char.name || char.id;
    subtitle.textContent = [value('race'), value('age'), value('role'), placeName(value('parent'))].filter(Boolean).join(' · ');
    const first = work.gallery[0];
    const src = first?.src ? artUrl(first.src) : !first ? artUrl(char.image) : '';
    portrait.replaceChildren();
    if (src) {
      const img = el('img');
      img.src = src;
      img.alt = 'Портрет персонажа';
      portrait.append(img);
    } else portrait.textContent = first ? 'Новый портрет' : title.textContent.charAt(0);
  }

  for (const {key, label} of fields) {
    const section = el('details', '', 'sheet-edit-section');
    const line = el('summary');
    const preview = el('span', '', 'sheet-edit-preview');
    const refresh = () => { preview.textContent = (key === 'parent' ? placeName(value(key)) : value(key)) || 'Пусто'; };
    refresh();
    line.append(el('span', label), preview);
    const input = el(key === 'parent' ? 'select' : shortFields.has(key) ? 'input' : 'textarea');
    input.setAttribute('aria-label', label);
    if (key === 'parent') {
      input.add(new Option('Отдельно на карте', ''));
      [...places].sort((a, b) => a[1].localeCompare(b[1], 'ru')).forEach(([id, name]) => input.add(new Option(name, id)));
    } else {
      input.maxLength = ['displayName', 'race', 'role'].includes(key) ? 60 : 25000;
    }
    input.value = value(key);
    const change = () => {
      const next = input.value.trim();
      if (next === values[key]) delete work.changes[key];
      else work.changes[key] = next;
      store(work);
      refresh();
      updateHeader();
    };
    input.addEventListener(key === 'parent' ? 'change' : 'input', change);
    section.append(line, input);
    content.append(section);
  }

  const artSection = el('section', '', 'sheet-edit-arts');
  const grid = el('div', '', 'sheet-edit-grid');
  const add = button('Добавить арт', () => {
    work.gallery.push({caption: ''});
    saveGallery();
    grid.lastElementChild.querySelector('input')?.focus();
  });
  artSection.append(el('h2', 'Арты'), grid, add);
  content.append(artSection);

  const avatar = el('div', '', 'sheet-edit-avatar');
  const avatarRow = el('div', '', 'sheet-edit-avatar-row');
  const avatarSrc = artUrl(char.image);
  if (avatarSrc) {
    const img = el('img');
    img.src = avatarSrc;
    img.alt = 'Текущий аватар маркера';
    avatarRow.append(img);
  }
  const replaceAvatar = button('', () => {
    work.avatar = !work.avatar;
    store(work);
    drawAvatar();
  });
  const avatarStatus = el('p', '', 'hint');
  avatarRow.append(replaceAvatar);
  avatar.append(el('h2', 'Аватар маркера'), avatarRow, avatarStatus);
  content.insertBefore(avatar, artSection);

  function drawAvatar() {
    replaceAvatar.textContent = work.avatar ? 'Отменить замену' : 'Заменить аватар';
    avatarStatus.hidden = !work.avatar;
    avatarStatus.textContent = 'Картограф попросит новое фото после отправки анкеты.';
  }

  function drawGallery() {
    grid.replaceChildren();
    work.gallery.forEach((art, i) => {
      const item = el('div', '', 'sheet-edit-art');
      item.append(el('span', i === 0 ? 'Портрет' : `Арт ${i}`));
      if (art.src) {
        const img = el('img');
        const src = artUrl(art.src);
        if (src) img.src = src;
        img.alt = i === 0 ? 'Портрет' : 'Арт персонажа';
        item.append(img);
      } else {
        const caption = el('input');
        caption.maxLength = 300;
        caption.placeholder = 'Подпись к фото';
        caption.setAttribute('aria-label', `Подпись к фото ${i + 1}`);
        caption.value = art.caption;
        caption.oninput = () => { art.caption = caption.value; store(work); };
        item.append(caption);
      }
      if (i) item.append(button('Сделать портретом', () => {
        work.gallery.unshift(work.gallery.splice(i, 1)[0]);
        saveGallery();
      }));
      item.append(button('Убрать', () => { work.gallery.splice(i, 1); saveGallery(); }));
      grid.append(item);
    });
    add.disabled = work.gallery.length >= Math.max(45, originalArt.length);
  }

  function saveGallery() {
    store(work);
    updateHeader();
    drawGallery();
  }

  updateHeader();
  drawGallery();
  drawAvatar();
  $('save').onclick = () => send(() => {
    const changedArt = JSON.stringify(work.gallery) !== JSON.stringify(work.baseGallery);
    if (!Object.keys(work.changes).length && !changedArt && !work.avatar) throw Error('В анкете пока нет изменений.');
    if ('displayName' in work.changes && !work.changes.displayName) throw Error('Введи имя персонажа.');
    return {kind: 'sheet', character, base: work.base, fields: work.changes,
      ...(changedArt ? {gallery: work.gallery} : {}), ...(work.avatar ? {avatar: true} : {})};
  });
  $('form').hidden = false;
  status(rebasedGallery ? 'Галерея обновилась. Проверь порядок артов перед повторной отправкой.' : correcting
    ? 'Сверь правки с текущей анкетой перед повторной отправкой.' : live
    ? 'Правки появятся в анкете после проверки. Новые фото Картограф попросит в чате.'
    : 'Для отправки открой редактор кнопкой карты в личке Картографа.');
}

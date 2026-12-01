import {normalizeUrl} from '../js/reader.js?v=269';
import {parseSheet, sheetImages, sheetText, SHEET_TEMPLATE, ZW} from '../js/sheet-parser.js?v=269';
import {renderSheetCard, sheetAliases} from '../js/sheet-card.js?v=269';

const $ = id => document.getElementById(id);
const shortFields = new Set(['displayName', 'race', 'role']);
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

function grow(input) {
  input.style.height = '0px';
  input.style.height = `${input.scrollHeight + 2}px`;
}

export async function openSheetEditor({character, draft, get, live, correcting, store, send, status}) {
  document.title = 'Правка анкеты · Феном';
  document.body.classList.add('sheet-editor-page');
  const header = document.querySelector('header');
  header.querySelector('span').hidden = true;
  header.querySelector('h1').hidden = true;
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
      work.gallery = [...originalArt, ...work.gallery.filter(art => !art.src).map(({caption}) => ({caption}))];
      work.baseGallery = originalArt;
    }
  }
  store(work);
  $('article').closest('label').hidden = true;
  const content = $('blocks');
  content.className = 'sheet-edit';
  const value = key => work.changes[key] ?? values[key];
  const places = new Map(world.map(p => [p.id, p]));
  const placeTitle = id => {
    const place = places.get(id);
    return place?.title ? [place.code, place.title].filter(Boolean).join('. ') : id;
  };
  const gallery = () => work.gallery.map(art => art.src ? {src:art.src} : {caption:art.caption});
  const limit = Math.max(45, originalArt.length);
  let photo = null;
  let baseline;

  function originalNodes(key) {
    baseline ||= renderSheetCard(doc, char.sheetUrl, char, null, content,
      {changes:{}, gallery:originalArt, imageUrl:artUrl, limit});
    return [...baseline.querySelector(`[data-sheet-edit-field="${key}"]`).childNodes].map(node => node.cloneNode(true));
  }

  function displayValue(key) {
    if (key === 'name') return sheetAliases(value(key), value('displayName'));
    if (key === 'parent') return placeTitle(value(key));
    return value(key);
  }

  function connectField(host) {
    const key = host.dataset.sheetEditField;
    const label = host.dataset.fieldLabel;
    const header = host.parentElement.querySelector(':scope > h2, :scope > dt');
    const shown = [...host.childNodes];
    const wasChanged = key in work.changes;
    const isPlace = key === 'parent';
    const ready = () => {
      host.setAttribute('role', 'button');
      host.setAttribute('aria-label', `Изменить «${label}»`);
      host.tabIndex = 0;
    };
    ready();

    function begin(event) {
      if (host.classList.contains('pc-editing')) return;
      event.preventDefault();
      event.stopPropagation();
      const input = el(isPlace ? 'select' : 'textarea', '', 'pc-field-input');
      input.setAttribute('aria-label', label);
      if (isPlace) {
        input.add(new Option('Отдельно на карте', ''));
        [...places.keys()].sort((a,b) => placeTitle(a).localeCompare(placeTitle(b), 'ru'))
          .forEach(id => input.add(new Option(placeTitle(id), id)));
      } else {
        input.rows = 1;
        input.maxLength = shortFields.has(key) ? 60 : 25000;
      }
      input.value = value(key);
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
      host.tabIndex = -1;
      host.classList.add('pc-editing');
      host.replaceChildren(input);
      let observer;
      if (!isPlace) {
        grow(input);
        let width = input.clientWidth;
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => {
            if (!input.isConnected) { observer.disconnect(); return; }
            if (input.clientWidth !== width) {
              width = input.clientWidth;
              grow(input);
            }
          });
          observer.observe(input);
        }
      }
      input.focus();
      if (isPlace && typeof input.showPicker === 'function') {
        try { input.showPicker(); } catch { /* The focused native control can still be opened. */ }
      }
      input.addEventListener(isPlace ? 'change' : 'input', () => {
        const next = input.value.trim();
        if (next === values[key]) delete work.changes[key];
        else work.changes[key] = next;
        store(work);
        if (!isPlace) grow(input);
      });
      input.addEventListener('blur', () => {
        observer?.disconnect();
        host.classList.remove('pc-editing');
        if (!(key in work.changes) && !['name', 'parent'].includes(key)) {
          host.replaceChildren(...(wasChanged ? originalNodes(key) : shown));
        }
        else if (host.classList.contains('pc-text')) host.replaceChildren(...displayValue(key).split(/\n\s*\n/u)
          .filter(Boolean).map(text => el('p', text)));
        else host.textContent = displayValue(key);
        if (key === 'displayName') {
          const alias = content.querySelector('[data-sheet-edit-field="name"]');
          if (alias && !alias.classList.contains('pc-editing')) alias.textContent = displayValue('name');
        }
        if (isPlace && header) {
          const place = places.get(value(key));
          header.textContent = place ? (place.story ? 'Сюжет' : 'Где') : 'Сюжет или место';
        }
        ready();
      }, {once:true});
      input.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        input.blur();
        host.focus({preventScroll:true});
      });
    }
    host.addEventListener('click', begin);
    header?.addEventListener('click', begin);
    host.addEventListener('keydown', event => {
      if (event.target === host && (event.key === 'Enter' || event.key === ' ')) begin(event);
    });
  }

  function saveGallery(selected, focusCaption = false) {
    store(work);
    photo = selected;
    render();
    if (focusCaption) content.querySelector('.pc-photo-actions input')?.focus();
  }

  function drawPhotoActions(card) {
    const portrait = card.querySelector('[data-sheet-portrait-actions]');
    const galleryBox = card.querySelector('[data-sheet-art-actions]');
    for (const pane of [portrait, galleryBox]) {
      pane.hidden = true;
      pane.replaceChildren();
      pane.className = 'pc-photo-actions';
    }
    for (const btn of card.querySelectorAll('[data-sheet-photo]')) {
      btn.setAttribute('aria-expanded', String(Number(btn.dataset.sheetPhoto) === photo));
    }
    if (photo === null) return;
    const index = photo;
    const pane = index === 0 ? portrait : galleryBox;
    const art = work.gallery[index];
    pane.hidden = false;
    if (art?.src || !art) {
      pane.append(button(art ? 'Заменить фото' : 'Добавить портрет', () => {
        work.gallery[index] = {caption:'', ...(art?.src ? {previous:art.src} : {})};
        saveGallery(index, true);
      }));
    } else {
      const caption = el('input');
      caption.maxLength = 300;
      caption.placeholder = 'Подпись к фото';
      caption.setAttribute('aria-label', 'Подпись к фото');
      caption.value = art.caption || '';
      caption.oninput = () => { art.caption = caption.value; store(work); };
      pane.append(caption, el('small', 'Фото пришлёшь Картографу после отправки.', 'hint'));
      if (art.previous) pane.append(button('Отменить замену', () => {
        work.gallery[index] = {src:art.previous};
        saveGallery(null);
      }));
    }
    if (art && index) pane.append(button('Сделать портретом', () => {
      work.gallery.unshift(work.gallery.splice(index, 1)[0]);
      saveGallery(0);
    }));
    if (art) pane.append(button('Убрать', () => {
      work.gallery.splice(index, 1);
      saveGallery(null);
    }));
  }

  function avatarControls() {
    const box = el('section', '', 'pc-sec pc-edit-avatar');
    box.append(el('h2', 'Аватар маркера'));
    const toggle = button('', () => {
      work.avatar = !work.avatar;
      store(work);
      draw();
    });
    const draw = () => {
      toggle.replaceChildren();
      const src = artUrl(char.image);
      if (src) {
        const img = el('img');
        img.src = src;
        img.alt = '';
        toggle.append(img);
      }
      toggle.append(work.avatar ? 'Отменить замену' : 'Заменить аватар');
      toggle.setAttribute('aria-pressed', String(Boolean(work.avatar)));
    };
    draw();
    box.append(toggle);
    return box;
  }

  function render() {
    const position = content.querySelector('.pc-gallery')?.scrollLeft || 0;
    const chosen = value('parent');
    const parent = chosen ? {title:placeTitle(chosen), story:places.get(chosen)?.story} : null;
    const card = renderSheetCard(doc, char.sheetUrl, char, parent, content,
      {changes:work.changes, gallery:work.gallery, imageUrl:artUrl, limit});
    card.querySelector('.pc-arts').before(avatarControls());
    for (const img of card.querySelectorAll('.pc-text img[src]')) {
      const src = artUrl(img.getAttribute('src'));
      if (src) img.src = src;
    }
    for (const host of card.querySelectorAll('[data-sheet-edit-field]')) connectField(host);
    card.addEventListener('click', event => {
      if (event.target.closest('a')) event.preventDefault();
      const trigger = event.target.closest('[data-sheet-photo]');
      if (trigger) {
        const index = Number(trigger.dataset.sheetPhoto);
        photo = photo === index ? null : index;
        drawPhotoActions(card);
      } else if (event.target.closest('[data-sheet-add-art]') && work.gallery.length < limit) {
        work.gallery.push({caption:''});
        saveGallery(work.gallery.length - 1, true);
      }
    });
    content.replaceChildren(card);
    card.querySelector('.pc-gallery').scrollLeft = position;
    drawPhotoActions(card);
  }

  render();
  $('save').onclick = () => send(() => {
    const proposedGallery = gallery();
    const changedArt = JSON.stringify(proposedGallery) !== JSON.stringify(work.baseGallery);
    if (!Object.keys(work.changes).length && !changedArt && !work.avatar) throw Error('В анкете пока нет изменений.');
    if ('displayName' in work.changes && !work.changes.displayName) throw Error('Введи имя персонажа.');
    return {kind: 'sheet', character, base: work.base, fields: work.changes,
      ...(changedArt ? {gallery: proposedGallery} : {}), ...(work.avatar ? {avatar: true} : {})};
  });
  $('form').hidden = false;
  status(rebasedGallery ? 'Галерея обновилась. Проверь порядок артов перед повторной отправкой.' : correcting
    ? 'Сверь правки с текущей анкетой перед повторной отправкой.' : live ? ''
    : 'Для отправки открой редактор кнопкой карты в личке Картографа.');
}

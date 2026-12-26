import buildings from './planet-buildings.js?v=311';

const types = {
  continental: 'Континентальный мир', arid: 'Засушливый мир', ocean: 'Океанический мир',
  alpine: 'Высокогорный мир', gaia: 'Идеальный мир', city: 'Экуменополис',
  frozen: 'Ледяной мир', gas_giant: 'Газовый гигант', food_giant: 'Пищевой гигант',
  barren: 'Безжизненный мир', barren_cold: 'Холодный безжизненный мир',
  molten: 'Расплавленный мир', asteroid: 'Астероид', ice_asteroid: 'Ледяной астероид',
  broken: 'Расколотый мир', toxic: 'Токсичный мир', shrouded: 'Окутанный мир',
  habitat: 'Орбитальное поселение', black_hole: 'Чёрная дыра',
};
function kind(b) {
  const key = b.planetClass.replace(/^pc_/, '');
  return types[key] || (b.isStar ? 'Звезда класса ' + key[0].toUpperCase() : 'Небесное тело');
}
const worldNotes = {
  pc_continental: 'Океаны разделяют крупные массивы суши. От побережий к центру материков влажный климат сменяется более сухим.',
  pc_frozen: 'Под слоем льда скрыта твёрдая поверхность. На дневной стороне ледяные поля отражают свет местной звезды.',
  pc_gas_giant: 'Видимую поверхность образуют верхние слои облаков. Ниже газ становится всё плотнее, чёткой границы для посадки нет.',
  pc_molten: 'Лава выходит на поверхность сквозь трещины коры. Остывшие участки соседствуют с раскалёнными породами.',
  pc_arid: 'На открытых равнинах преобладают сухие степи и пустыни. Вода определяет, где могут появиться поселения.',
  pc_ocean: 'Почти всю поверхность занимает океан. Суша встречается отдельными островами и архипелагами.',
  pc_alpine: 'Горные хребты разделяют пригодные для жизни долины. Выше границы снегов лежат ледники.',
  pc_barren: 'Поверхность состоит из открытых горных пород. Плотная атмосфера и устойчивые водоёмы отсутствуют.',
  pc_barren_cold: 'Холодная каменистая поверхность почти лишена атмосферы. Следы ударов метеоритов сохраняются здесь очень долго.',
  pc_toxic: 'Плотная атмосфера содержит токсичные соединения. Для работы на поверхности требуется герметичное снаряжение.',
  pc_city: 'Городская застройка охватывает всю планету. Транспортные сети связывают жилые и промышленные уровни.',
  pc_habitat: 'Искусственное поселение на орбите. Условия для жизни внутри жилых модулей поддерживают инженерные системы.',
  pc_black_hole: 'Светящийся диск образован разогретым веществом вокруг чёрной дыры. Вблизи неё искривляются траектории света.',
  pc_asteroid: 'Небольшое каменистое тело неправильной формы. Его тяготения недостаточно, чтобы удерживать плотную атмосферу.',
  pc_ice_asteroid: 'Лёд и каменные породы образуют небольшое тело неправильной формы.',
};
function isPlanet(b) {
  return !b.isStar && !b.isMoon && !b.isDwarfPlanet && !b.structure &&
    b.planetClass !== 'pc_habitat' && !b.planetClass.includes('asteroid');
}

function illustration(key) {
  const pos = ['capital', 'holo_theatres', 'commercial_zone', 'factory_1'].indexOf(key.slice(9));
  if (pos < 0) return null;
  const pic = el('div', 'pv-art');
  pic.style.backgroundPosition = (pos % 2 ? '100%' : '0') + ' ' + (pos > 1 ? '100%' : '0');
  return pic;
}

const info = {
  capital: 'Здесь работают органы управления колонией и городские службы.',
  major_capital: 'Центр управления развитой колонией. Здесь координируют работу планетарных служб.',
  colony_shelter: 'На первых этапах освоения мира корабль служит домом для колонистов и центром поселения.',
  commercial_zone: 'Торговые кварталы объединяют магазины, рынки и службы доставки.',
  factory_1: 'Здесь выпускают товары повседневного спроса для жителей колонии.',
  holo_theatres: 'Зрители могут оказаться внутри представления благодаря объёмным проекциям.',
  medical_1: 'Врачи центра заботятся о здоровье жителей колонии.',
  stronghold: 'Укреплённая база гарнизона планетарной обороны.',
  temple: 'Место проведения религиозных церемоний и встреч общины.',
  research_lab_1: 'Исследовательские группы проводят здесь опыты и обрабатывают результаты наблюдений.',
  precinct_house: 'Здесь располагаются службы охраны общественного порядка.',
  fe_sky_dome: 'Под куполом обустроено пространство для отдыха жителей.',
  primitive_capital: 'В этих городах находятся местные органы власти.',
  primitive_farm: 'Сельские хозяйства снабжают местных жителей продовольствием.',
  primitive_factory: 'Предприятия перерабатывают сырьё и выпускают готовые изделия.',
  primitive_mine: 'В шахтах добывают полезные ископаемые.',
  primitive_power_plant: 'Станция вырабатывает электроэнергию для поселений и производств.',
  urban_dwellings: 'Жилые кварталы городской застройки.',
};
const icons = {
  book: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  pin: 'M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  city: 'M3 21V10h7V3h10v18H3Zm7-11v11m4-14h2m-2 4h2m-2 4h2M6 14h1m-1 3h1',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  close: 'M6 6l12 12M6 18 18 6', back: 'M10 5 3 12l7 7M3 12h18',
};
function el(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function action(text, icon, fn, cls = '') {
  const btn = el('button', cls);
  btn.type = 'button';
  btn.setAttribute('aria-label', text);
  if (icon) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[icon]);
    svg.append(path);
    btn.append(svg);
  }
  if (cls !== 'pv-icon') btn.append(el('span', '', text));
  btn.onclick = fn;
  return btn;
}

// Navigation owns the outer selection. The inspector owns only its inner pages.
export function createInspector({host, change, choose, overview, camera, version}) {
  const root = el('section', 'planet-view');
  root.setAttribute('aria-label', 'Выбранный объект');
  host.append(root);
  let sys, body, graphics, bodies, sites, relatives, page = '', index = -1;
  let pins = [], dialog;
  let lift = 0, shift = 0;
  const measure = new ResizeObserver(entries => {
    const sheet = entries[0]?.target;
    if (!sheet?.isConnected || !graphics) return;
    const rect = sheet.getBoundingClientRect();
    const wide = matchMedia('(min-aspect-ratio: 6/5)').matches;
    shift = wide ? Math.round((innerWidth - rect.left) / 2) : 0;
    lift = wide ? 0 : Math.round((innerHeight - rect.top) / 2);
  });
  function show(next = '', at = -1) {
    if (!page) root.dataset.opener = next;
    page = next;
    index = at;
    render();
    change();
    if (!page) root.querySelector('[data-page="' + root.dataset.opener + '"]')?.focus({preventScroll: true});
  }
  function back() {
    if (!page) return false;
    if (index >= 0) show(page);
    else show();
    return true;
  }
  function heading(title, dismiss) {
    const h = el('div', 'pv-heading');
    h.append(el('h3', '', title), action('Закрыть', 'close', dismiss, 'pv-icon'));
    return h;
  }
  function title() {
    const h = el('header', 'pv-title');
    h.append(el('h2', '', body.name), el('p', '', kind(body)));
    return h;
  }
  function list(parent, values, callback, pictures = false) {
    const rows = el('div','pv-rows');
    values.forEach((value, i) => {
      const row = action(value, null, () => callback(i), 'pv-row');
      const art = pictures && illustration(sites[i]);
      row.prepend(art || el('b','', i + 1));
      row.append(el('span', 'pv-more', '›'));
      rows.append(row);
    });
    parent.append(rows);
  }
  function article() {
    dialog = el('dialog', 'pv-article');
    dialog.setAttribute('aria-label', body.name);
    dialog.oncancel = e => { e.preventDefault(); back(); };
    const content = el('article','pv-content');
    const close = action('Вернуться к объекту', 'back', back, 'pv-icon');
    const bar = el('div', 'pv-bar');
    bar.append(close, el('strong','',sys.name));
    const globe = el('div', 'pv-globe');
    if (body.texture) globe.style.backgroundImage = 'url("sys3d/preview/' + body.texture + '?v=' + version + '")';
    else globe.classList.add(body.planetClass === 'pc_black_hole' ? 'pv-black' : 'pv-light');
    const hero = el('div','pv-hero');
    hero.append(globe, title());
    content.append(hero);
    const parent = bodies.find(b => b.id === body.moonOf);
    const planets = bodies.filter(isPlanet);
    const stars = bodies.filter(b => b.isStar);
    const ordinal = planets.indexOf(body);
    const intro = [];
    if (parent) {
      intro.push((body.isMoon ? 'Естественный спутник' : kind(body)) + ' на орбите объекта «' + parent.name + '».');
    } else if (body.isStar) {
      intro.push('Система «' + sys.name + '». Звёздных объектов — ' + stars.length + ', планет — ' + planets.length + '.');
    } else if (ordinal >= 0 && stars.length === 1) {
      const order = ['Первая','Вторая','Третья','Четвёртая','Пятая','Шестая','Седьмая','Восьмая','Девятая','Десятая'];
      intro.push((order[ordinal] || (ordinal + 1) + '-я') + ' планета системы «' + sys.name + '».');
    } else intro.push(kind(body) + ' в системе «' + sys.name + '».');
    if (body.hasRing) intro.push('Вокруг планеты видны кольца.');
    if (body.rawName === 'NAME_Earth') intro.push('Её единственный естественный спутник — Луна.');
    else if (body.colonized && body.planetClass !== 'pc_habitat') intro.push('На поверхности есть поселения.');
    if (worldNotes[body.planetClass]) intro.push(worldNotes[body.planetClass]);
    content.append(el('p','pv-intro',intro.join(' ')));
    const stats = el('dl','pv-stats');
    function fact(k,v) { stats.append(el('dt','',k),el('dd','',v)); }
    if (!body.isStar && body.size) fact('Размер в игре', body.size);
    if (!body.isStar && !body.structure && !body.planetClass.includes('asteroid')) fact('Колония', body.colonized ? 'Есть' : 'Нет');
    if (body.buildings) fact('Здания', body.buildings);
    if (isPlanet(body) && !relatives.length) fact('Спутники', 'Нет');
    if (stats.childElementCount) content.append(stats);
    if (relatives.length) {
      content.append(el('h3','',body.isStar ? 'Планеты системы' : 'Спутники'));
      list(content, relatives.map(b => b.name), i => choose(relatives[i]));
    }
    if (parent) content.append(action(parent.name, 'moon', () => choose(parent), 'pv-link'));
    if (sites.length) {
      content.append(el('h3','','Здания'));
      for (const key of sites) {
        const art = illustration(key);
        if (art) content.append(art);
        content.append(el('strong','pv-building',buildings.titles[key]));
        content.append(el('p','pv-description',info[key.slice(9)]));
      }
    }
    dialog.append(bar,content);
    root.append(dialog);
    dialog.showModal();
  }
  function render() {
    dialog?.close();
    dialog = null;
    measure.disconnect();
    lift = shift = 0;
    pins = [];
    root.replaceChildren();
    root.hidden = !body;
    if (!body) return;
    root.classList.toggle('pv-flat', !graphics);
    root.classList.toggle('pv-open', !!page);
    if (page === 'article') return article();
    const hasSurface = graphics && !body.structure && body.planetClass !== 'pc_habitat';
    const orbit = el('div', 'pv-orbit');
    const actions = el('div','pv-actions');
    const tool = (label, icon, key) => {
      const btn = action(label, icon, () => show(key));
      btn.dataset.page = key;
      return btn;
    };
    if (!page) {
      orbit.append(title());
      const tools = [tool('Статья','book','article')];
      if (sites.length) {
        if (hasSurface) tools.push(tool('Локации','pin','surface'));
        tools.push(tool('Здания','city','buildings'));
      } else if (relatives.length) {
        tools.push(tool(body.isStar ? 'Планеты' : 'Спутники','moon','moons'));
      }
      if (tools.length === 1) tools.push(action('Обзор','back',overview));
      actions.append(...tools);
      orbit.append(actions);
      root.append(orbit);
      return;
    }
    const panel = el('div','pv-sheet');
    const surface = page === 'surface';
    if (surface) {
      pins = sites.map((key,i) => {
        const pin = action(String(i+1), null, () => show(page,i), 'pv-pin');
        pin.setAttribute('aria-label', buildings.titles[key]);
        pin.hidden = true;
        if (i === index) pin.setAttribute('aria-current','true');
        root.append(pin);
        return pin;
      });
    }
    if (index >= 0) {
      const key = sites[index];
      const art = illustration(key);
      if (art) panel.append(art);
      panel.append(heading(buildings.titles[key], () => show()), el('p','pv-description',info[key.slice(9)]));
      const links = el('div','pv-links');
      links.append(action(surface ? 'Все локации' : 'Все здания', 'back', back, 'pv-link'));
      if (!surface && hasSurface) links.append(action('На планете', 'pin', () => {
        show('surface', index);
        camera()?.faceSite(index);
      }, 'pv-link'));
      panel.append(links);
    } else {
      const moons = page === 'moons';
      const label = moons ? (body.isStar ? 'Планеты' : 'Спутники') : surface ? 'Локации' : 'Здания';
      panel.append(heading(label + ' · ' + body.name, back));
      if (surface) panel.append(el('p','pv-caption','Положение объектов условное'));
      if (moons) list(panel, relatives.map(b => b.name), i => choose(relatives[i]));
      else list(panel, sites.map(key => buildings.titles[key]), i => {
        if (surface) camera()?.faceSite(i);
        show(page,i);
      }, !surface);
    }
    root.append(panel);
    measure.observe(panel);
    panel.querySelector('button').focus({preventScroll:true});
  }
  return {
    sync(opened, data, is3d) {
      const next = opened?.selectedBody;
      if (next === body && sys === opened && graphics === is3d) return;
      sys = opened;
      body = next;
      graphics = is3d;
      bodies = data?.bodies || [];
      page = '';
      index = -1;
      if (body) {
        sites = body.colonized ? buildings.groups[body.id] || [] : [];
        relatives = body.isStar ? bodies.filter(isPlanet) : bodies.filter(b => b.isMoon && b.moonOf === body.id);
      }
      render();
    },
    depth: () => page ? (index >= 0 ? 2 : 1) : 0,
    back,
    lift: () => lift,
    shift: () => shift,
    active: () => !!body && graphics,
    frame(compact) {
      if (body && graphics && !page) root.classList.toggle('pv-flat', compact);
    },
    pinCount: () => pins.length,
    pin(i,x,y,visible) {
      const p = pins[i];
      if (!p) return;
      p.hidden = !visible;
      if (visible) p.style.transform = 'translate3d(' + Math.round(x-24) + 'px,' + Math.round(y-24) + 'px,0)';
    },
    reading: () => page === 'article',
  };
}

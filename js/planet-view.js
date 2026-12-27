import { openRecord } from './open-record.js?v=319';
import buildings from './planet-buildings.js?v=319';

const types = {
  continental: 'Континентальный мир', arid: 'Засушливый мир', ocean: 'Океанический мир',
  alpine: 'Высокогорный мир', gaia: 'Идеальный мир', city: 'Экуменополис',
  frozen: 'Ледяной мир', gas_giant: 'Газовый гигант', food_giant: 'Пищевой гигант',
  barren: 'Безжизненный мир', barren_cold: 'Холодный безжизненный мир',
  molten: 'Расплавленный мир', asteroid: 'Астероид', ice_asteroid: 'Ледяной астероид',
  broken: 'Расколотый мир', toxic: 'Токсичный мир', shrouded: 'Окутанный мир',
  habitat: 'Орбитальное поселение', black_hole: 'Чёрная дыра',
};
export function kind(b) {
  if (b.isShip) return b.role || 'Корабль';
  if (b.worldMarker) {
    if (b.subtitle) return b.subtitle;
    if (b.markerKind === 'character') return 'Персонаж';
    if (b.isStory) return 'Сюжет';
    if (b.hasSubmap) return 'Локация с картой';
    if (b.isLocation) return 'Локация';
    return 'Маркер';
  }
  const key = (b.planetClass || '').replace(/^pc_/, '');
  return types[key] || (b.isStar ? 'Звезда класса ' + (key[0] || '').toUpperCase() : 'Небесное тело');
}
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
export function createInspector({host, change, choose, overview, camera, openArticle, openSubmap, openSiteArticle, selectId}) {
  const root = el('section', 'planet-view');
  root.setAttribute('aria-label', 'Выбранный объект');
  host.append(root);
  let sys, body, graphics, bodies, sites, siteItems = [], relatives, page = '', index = -1, filter = 'all';
  let pins = [], pinsAllowed = true;
  let lift = 0, shift = 0;
  const measure = new ResizeObserver(entries => {
    const sheet = entries[0]?.target;
    if (!sheet?.isConnected || !graphics) return;
    const rect = sheet.getBoundingClientRect();
    shift = 0;
    lift = Math.round((innerHeight - rect.top) / 2);
  });
  function createPin(site, i) {
    const pin = action(site.title, null, () => {
      if (graphics) camera()?.faceSite(i);
      show('surface', i);
    }, 'pv-pin');
    pin.dataset.kind = site.kind || 'place';
    pin.hidden = true;
    if (page === 'surface' && i === index) pin.setAttribute('aria-current', 'true');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'pv-pin-mark');
    svg.setAttribute('aria-hidden', 'true');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', site.kind === 'story' ? '12,2 22,12 12,22 2,12' : '12,2 21,7 21,17 12,22 3,17 3,7');
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', '12');
    dot.setAttribute('cy', '12');
    dot.setAttribute('r', '2.4');
    svg.append(poly, dot);
    pin.replaceChildren(svg);
    return pin;
  }
  function show(next = '', at = -1) {
    if (!page) {
      root.dataset.opener = next;
      if (graphics && next) camera()?.resumeFollow();
    }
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
  function list(parent, values, callback, {numbered = true, pictures = false, metas = null, items = null} = {}) {
    const rows = el('div','pv-rows');
    values.forEach((value, i) => {
      const item = items?.[i];
      const row = action(value, null, () => callback(i), item ? 'pv-row pv-site-row' : 'pv-row');
      if (item) row.style.setProperty('--pv-stripe', item.kind === 'story' ? '#ffd27d' : '#afeeee');
      const art = pictures && illustration(item ? item.key : sites[i]);
      if (numbered && art) row.prepend(el('b', '', i + 1), art);
      else row.prepend(art || el('b', '', i + 1));
      if (metas?.[i]) row.append(el('span', 'pv-meta', metas[i]));
      row.append(el('span', 'pv-more', '›'));
      rows.append(row);
    });
    parent.append(rows);
  }
  let orbitUI;
  function frame(radius, w, h, dx=0, dy=0, drift=0, zoom=1, closeFade=1) {
    if (page && zoom === 0) show();
    pinsAllowed = zoom > .35;
    if (!orbitUI) return;
    const {orbit, tools, lines, arcs, leader, heading, actions, dots, companion, link} = orbitUI;
    const wide = w >= h * 1.2;
    const open = zoom*zoom*(3-2*zoom);
    const reveal = Math.max(0, Math.min(1,(open-.36)/.54));
    const hudReveal = reveal * closeFade;
    const r = Math.round(Math.min(radius+7+open*3, Math.min(w,h)*.49));
    dx = Math.round(dx);
    dy = Math.round(dy);
    const key = [r,w,h,dx,dy,Math.round(open*500),Math.round(closeFade*100)].join('/');
    if (orbitUI.key === key) return;
    orbitUI.key = key;
    orbit.style.translate = dx+'px '+dy+'px';
    orbit.style.opacity = Math.min(1, (.15-drift)/.05) * closeFade;
    orbit.style.setProperty('--pv-d', 2*r+'px');
    orbit.style.visibility = 'visible';
    const bottom = parseFloat(getComputedStyle(root).getPropertyValue('--dock-top')) || 80;
    const cx = w/2+dx, cy = h/2+dy;
    const titleWidth = Math.min(w-24, wide ? w*.43 : w*.81,
      Math.max(68, body.name.length*10+12) + Math.min(1,open*2)*(wide ? 136 : 102));
    const tx = Math.min(w-cx-titleWidth-12, r*.72+16+open*22);
    const ty = Math.max(40-cy, -r*(wide ? .75 : 1)-18-open*(wide ? 14 : 41));
    // On narrow screens the diagonal must approach the caption from the left.
    const angle = Math.atan2(ty, tx - (wide ? 0 : 54*open));
    const sx = Math.cos(angle)*r, sy = Math.sin(angle)*r;
    heading.style.cssText = 'left:calc(50% + '+tx+'px);top:calc(50% + '+ty+'px);width:'+titleWidth+'px;font-size:'+(14+open*(wide ? 10 : 7))+'px';
    heading.lastChild.style.opacity = hudReveal;
    leader.setAttribute('d','M'+sx+' '+sy+' L'+tx+' '+ty+' h'+titleWidth);
    arcs.forEach((arc,i) => {
      const rad = i<2 ? r : r*.93;
      const start = angle + (i%2)*Math.PI - .24 - open*.36;
      const end = start + .58 + open*(i<2 ? 2.26 : 1.64);
      arc.setAttribute('d','M'+rad*Math.cos(start)+' '+rad*Math.sin(start)+' A'+rad+' '+rad+' 0 0 1 '+rad*Math.cos(end)+' '+rad*Math.sin(end));
      arc.style.opacity = i<2 ? 1 : .48*open;
    });
    actions.style.opacity = hudReveal;
    actions.inert = hudReveal < .65;
    orbitUI.expanded = open > .25 && closeFade > .35;
    orbit.classList.toggle('pv-tracking', !orbitUI.expanded);
    orbitUI.blocked = [[cx+tx+titleWidth/2,cy+ty,titleWidth/2,26],[cx,cy,r,r]];
    orbitUI.bottom = h-bottom;
    orbitUI.r = r;
    if (hudReveal < .65) {
      companion.hidden = true;
      link.removeAttribute('d');
    }
    const below = !wide || (body.hasRing && h/2-bottom > r+66);
    const width = Math.min(90, (w-8)/tools.length);
    const spread = Math.min((w-width-6)/2, Math.max((tools.length-1)*width/2, r*.88));
    const startY = Math.max(85-cy,ty+56);
    const endY = h-bottom-30-cy;
    const split = !below && h-bottom < 135+54*(tools.length-1);
    const rows = split ? Math.ceil(tools.length/2) : tools.length;
    const step = Math.max(50, Math.min(Math.max(54,r*.52),(endY-startY)/Math.max(1,rows-1)));
    tools.forEach((btn, i) => {
      const t = tools.length > 1 ? 2*i/(tools.length-1)-1 : 0;
      const portraitAngle = Math.PI/2 - t*.72;
      btn.style.width = width+'px';
      const side = split && i < Math.floor(tools.length/2) ? -1 : 1;
      const row = split ? (side<0 ? i : i-Math.floor(tools.length/2)) : i;
      const x = below ? t*spread-dx : side*Math.min((side<0 ? cx : w-cx)-48, r+76-Math.abs(t)*12);
      const span = step*(rows-1);
      const y = below ? Math.min(endY,Math.sin(portraitAngle)*r+62+(body.hasRing ? 28 : 0)) :
        Math.min(endY-span,Math.max(startY,-span/2))+row*step;
      if (hudReveal > 0) orbitUI.blocked.push([cx+x,cy+y,width/2,26]);
      btn.style.left = x+'px';
      btn.style.top = y+'px';
      const bx = below ? x : x-side*37, by = below ? y-29 : y;
      const a = below ? portraitAngle : Math.atan2(by,bx);
      const ax = Math.cos(a)*r, ay = Math.sin(a)*r;
      lines[i].setAttribute('d', 'M'+ax+' '+ay+' L'+(below ? bx : bx-side*14)+' '+(below ? by-10 : by)+' L'+bx+' '+by);
      lines[i].style.strokeDashoffset = 1-reveal;
      lines[i].style.opacity = dots[i].style.opacity = hudReveal;
      dots[i].setAttribute('cx',ax);
      dots[i].setAttribute('cy',ay);
    });
  }
  function render() {
    orbitUI = null;
    measure.disconnect();
    lift = shift = 0;
    pins = [];
    root.replaceChildren();
    root.hidden = !body;
    document.body.classList.toggle('pv-docked', !!(body && (!graphics || page)));
    if (!body) return;
    root.classList.toggle('pv-flat', !graphics);
    root.classList.toggle('pv-open', !!page);
    const isWorldOrShip = !!(body.isShip || body.worldMarker);
    const isChar = !!(body.worldMarker && body.markerKind === 'character');
    const hasSurface = graphics && !isWorldOrShip && !body.structure && body.planetClass !== 'pc_habitat';
    if (hasSurface && siteItems.length && (!page || page === 'surface')) {
      pins = siteItems.map((site, i) => {
        const pin = createPin(site, i);
        root.append(pin);
        return pin;
      });
    }
    const orbit = el('div', 'pv-orbit');
    const actions = el('div','pv-actions');
    const tool = (label, icon, key) => {
      const btn = action(label, icon, () => show(key));
      btn.dataset.page = key;
      return btn;
    };
    const articleFn = () => {
      if (openArticle && isWorldOrShip) openArticle(body);
      else openRecord('planet:' + sys.slug + ':' + body.id);
    };
    if (!page) {
      orbit.append(title());
      const tools = [];
      if (isChar) {
        tools.push(action('Анкета', 'book', articleFn));
        if (body.parentId && selectId) {
          const parentBtn = action('Локация', 'pin', () => selectId(body.parentId));
          if (body.parentName) parentBtn.setAttribute('aria-label', 'Локация · ' + body.parentName);
          tools.push(parentBtn);
        }
      } else if (isWorldOrShip) {
        tools.push(action('Статья', 'book', articleFn));
        if (body.hasSubmap && openSubmap) {
          tools.push(action('Локация', 'pin', () => openSubmap(body)));
        } else {
          tools.push(tool('Локация', 'pin', 'location'));
        }
      } else {
        tools.push(action('Статья', 'book', articleFn));
        if (sites.length) {
          tools.push(tool('Локации', 'pin', 'surface'));
        } else if (relatives.length) {
          tools.push(tool(body.isStar ? 'Планеты' : 'Спутники', 'moon', 'moons'));
        }
      }
      tools.push(action('Обзор', 'back', overview));
      if (graphics) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns,'svg');
        svg.setAttribute('class','pv-leaders');
        svg.setAttribute('aria-hidden','true');
        const add = tag => svg.appendChild(document.createElementNS(ns,tag));
        const arcs = Array.from({length:4},()=>add('path'));
        const leader = add('path');
        const heading = orbit.querySelector('.pv-title');
        const lines = tools.map(() => {
          const line = add('path');
          line.setAttribute('pathLength','1');
          line.setAttribute('stroke-dasharray','1');
          return line;
        });
        const dots = tools.map(() => {
          const dot = add('circle');
          dot.setAttribute('r','2');
          dot.setAttribute('fill','#afeeee');
          return dot;
        });
        orbit.append(svg);
        orbit.style.visibility = 'hidden';
        const companion = action('', 'book', () => {
          openRecord('planet:' + sys.slug + ':' + orbitUI.relatedId);
        }, 'pv-companion');
        companion.hidden = true;
        const link = svg.appendChild(document.createElementNS(ns,'path'));
        link.setAttribute('stroke-dasharray','3 5');
        root.append(companion);
        orbitUI = {orbit, tools, lines, companion, link, arcs, leader, heading, actions, dots};
      }
      actions.append(...tools);
      orbit.append(actions);
      root.append(orbit);
      return;
    }
    const panel = el('div','pv-sheet');
    const surface = page === 'surface';
    const isLocationPage = page === 'location';
    if (isLocationPage) {
      const contents = Array.isArray(body.contents) ? body.contents : [];
      panel.append(heading('Локация · ' + body.name, back));
      if (contents.length) {
        list(
          panel,
          contents.map(item => item.name || item.title || item.id),
          i => {
            const target = contents[i];
            if (!target) return;
            if (selectId) selectId(target.id);
            else if (openArticle) openArticle(target);
          },
          { numbered: true, metas: contents.map(item => item.kindLabel || '') },
        );
      } else {
        if (body.note) panel.append(el('p', 'pv-description', body.note));
        panel.append(el('p', 'pv-caption', 'Карта и содержимое этой локации ещё не добавлены'));
      }
    } else if (index >= 0) {
      const site = siteItems[index];
      const art = illustration(site.key);
      if (art) panel.append(art);
      panel.append(heading(site.title, () => show()), el('p','pv-description', site.description));
      const links = el('div','pv-links');
      if (openSiteArticle) links.append(action('Статья', 'book', () => openSiteArticle(site, body), 'pv-link pv-link-primary'));
      links.append(action('Все локации', 'back', back, 'pv-link'));
      panel.append(links);
    } else {
      const moons = page === 'moons';
      const label = moons ? (body.isStar ? 'Планеты' : 'Спутники') : 'Локации';
      panel.append(heading(label + ' · ' + body.name, back));
      if (surface) {
        const stories = siteItems.filter(s => s.kind === 'story').length;
        const places = siteItems.length - stories;
        if (stories > 0 && places > 0) {
          const tabs = el('div', 'pv-tabs');
          [['all', 'Все · ' + siteItems.length], ['story', 'Сюжеты · ' + stories], ['place', 'Места · ' + places]].forEach(([k, text]) => {
            const tab = action(text, null, () => { filter = k; render(); }, 'pv-tab');
            tab.setAttribute('aria-pressed', String(filter === k));
            tabs.append(tab);
          });
          panel.append(tabs);
        }
        if (hasSurface) panel.append(el('p','pv-caption','Положение объектов условное'));
      }
      if (moons) list(panel, relatives.map(b => b.name), i => choose(relatives[i]));
      else {
        const visible = filter === 'all' ? siteItems : siteItems.filter(s => s.kind === filter);
        list(
          panel,
          visible.map(s => s.title),
          i => {
            const targetIndex = siteItems.indexOf(visible[i]);
            if (hasSurface) camera()?.faceSite(targetIndex);
            show(page, targetIndex);
          },
          { numbered: false, pictures: true, items: visible, metas: visible.map(s => s.kind === 'story' ? 'Сюжет' : '') },
        );
      }
    }
    if (graphics) panel.querySelector('.pv-icon').before(action('Обзор','back',overview,'pv-exit'));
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
      filter = 'all';
      pinsAllowed = true;
      if (body) {
        const isWorldOrShip = !!(body.isShip || body.worldMarker);
        sites = (!isWorldOrShip && body.colonized) ? buildings.groups[body.id] || [] : [];
        siteItems = sites.map(key => ({
          key,
          title: buildings.titles[key] || key,
          kind: 'place',
          description: info[key.slice(9)] || '',
        }));
        relatives = isWorldOrShip ? [] : (body.isStar ? bodies.filter(isPlanet) : bodies.filter(b => b.isMoon && b.moonOf === body.id));
      } else {
        sites = [];
        siteItems = [];
      }
      render();
    },
    depth: () => page ? (index >= 0 ? 2 : 1) : 0,
    back,
    lift: () => lift,
    shift: () => shift,
    active: () => !!body && graphics,
    frame,
    gestureRoot: root,
    labelLayout: () => orbitUI?.blocked ? orbitUI : null,
    companion(candidates, cx, cy, w) {
      if (!orbitUI || orbitUI.actions.inert) return;
      const {companion,link,blocked,bottom,r} = orbitUI;
      for (const {body:b,x,y,size} of candidates) {
        const d = Math.hypot(x-cx,y-cy);
        if (d < r+size+6) continue;
        const mid = Math.max(60, Math.min(w-60,x));
        for (const [left,top] of [[mid,y-size-32],[mid,y+size+32],[x+size+62,y],[x-size-62,y]]) {
          if (left < 60 || left > w-60) continue;
          if (top < 56 || top > bottom-32 || Math.hypot(left-cx,top-cy)<r+50) continue;
          if (blocked.some(([a,b,hw,hh]) => Math.abs(a-left)<hw+62 && Math.abs(b-top)<hh+28)) continue;
          if (orbitUI.relatedId !== b.id) {
            orbitUI.relatedId = b.id;
            companion.lastChild.textContent = b.name;
            companion.setAttribute('aria-label','Статья · '+b.name);
          }
          companion.style.transform = 'translate('+Math.round(left-56)+'px,'+Math.round(top-24)+'px)';
          companion.hidden = false;
          const ux = (x-cx)/d, uy = (y-cy)/d;
          link.setAttribute('d','M'+ux*r+' '+uy*r+' L'+ux*(d-size)+' '+uy*(d-size));
          return;
        }
      }
      companion.hidden = true;
      link.removeAttribute('d');
    },
    pinCount: () => pins.length,
    pin(i,x,y,visible) {
      const p = pins[i];
      if (!p) return;
      const showPin = visible && pinsAllowed;
      p.hidden = !showPin;
      if (showPin) p.style.transform = 'translate3d(' + Math.round(x-24) + 'px,' + Math.round(y-24) + 'px,0)';
    },
  };
}

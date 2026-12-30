/* ============================================================
   П.3: полноэкранный просмотр системы (2D SVG «Схема» + 3D «Графика»)
   ============================================================ */
import { createInspector } from './planet-view.js?v=337';
import { createPanZoom } from './panzoom.js?v=337';
import { openIframeModal, closeModal, isDockedWith, escapeHtml } from './modal.js?v=337';
import { fetchT } from './net.js?v=337';

export const SYS3D_VERSION = 70;
const SYSTEM_MODE_KEY = 'galaxySystemViewMode';

const systemOverlay = document.getElementById('systemOverlay');
const systemContainer = document.getElementById('systemContainer');
const system3dContainer = document.getElementById('system3dContainer');
const systemToast = document.getElementById('systemToast');
const systemMapTab = document.getElementById('systemMapTab');
const systemLoreBtn = document.getElementById('systemLore');
const systemLoreLabel = systemLoreBtn.querySelector('.tabbar-btn-label');
const systemToolbarEl = document.querySelector('.system-toolbar');
let systemViewMode = null;
try {
  const saved = localStorage.getItem(SYSTEM_MODE_KEY);
  if (saved === 'scheme' || saved === 'graphics') systemViewMode = saved;
} catch (e) {}

let defaultModeProvider = null;
let lastSystemName = null;
let systemNodesOpen = false;
let modeToken = 0;
let systemLabelsHidden = false;
let view3d = null;
let view3dSlug = null;
let system3dModulePromise = null;
let manifest3dPromise = null;
const sys3dDataCache = new Map();
let markers3dProvider = null;
let ships3dPromise = null;
let toastTimer = 0;

function showSystemToast(text) {
  if (!systemToast) return;
  systemToast.textContent = text;
  systemToast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { systemToast.hidden = true; }, 2400);
}

function load3dManifest() {
  if (!manifest3dPromise) {
    manifest3dPromise = fetchT(`sys3d/data/manifest.json?v=${SYS3D_VERSION}`, { cache: 'no-cache' })
      .then(r => (r.status === 404 || r.status >= 400) ? {} : r.json())
      .then(data => (data && typeof data === 'object' ? data : {}))
      .catch(() => ({}));
  }
  return manifest3dPromise;
}

function load3dShips() {
  if (!ships3dPromise) {
    ships3dPromise = fetchT(`sys3d/data/ships.json?v=${SYS3D_VERSION}`, { cache: 'no-cache' })
      .then(r => (r.status === 404 || r.status >= 400) ? { ships: [] } : r.json())
      .then(d => (Array.isArray(d?.ships) ? d.ships : []).map(s => ({
        ...s,
        x: typeof s.x === 'number' ? s.x : (s.pos?.[0] ?? 0),
        y: typeof s.y === 'number' ? s.y : (s.pos?.[2] ?? 0),
      })))
      .catch(() => []);
  }
  return ships3dPromise;
}

async function load3dSystemData(slug) {
  if (sys3dDataCache.has(slug)) return sys3dDataCache.get(slug);
  const manifest = await load3dManifest();
  const file = manifest[slug];
  if (!file) return null;
  const resp = await fetchT(`sys3d/data/${encodeURIComponent(file)}?v=${SYS3D_VERSION}`, { cache: 'no-cache' });
  if (resp.status === 404 || resp.status >= 400) return null;
  const data = await resp.json();
  sys3dDataCache.set(slug, data);
  return data;
}

function load3dModule() {
  if (!system3dModulePromise) {
    system3dModulePromise = import(`../sys3d/sys3d-view.js?v=${SYS3D_VERSION}`);
  }
  return system3dModulePromise;
}

function getMarkerApi(opened = current) {
  if (!opened || !markers3dProvider) return null;
  if (!opened.markerApi) {
    const provided = markers3dProvider(opened.slug);
    opened.markerApi = provided;
    opened.worldMarkers = provided?.markers || [];
  }
  return opened.markerApi;
}

export const inspector = createInspector({
  host: systemOverlay, change: notifySystemChange, choose: selectSystemBody,
  overview: () => {
    if (view3d) view3d.nearbyOverview();
    const pz = current?.pz;
    const frame = !view3d && pz?.getViewBox();
    resetSystemSelection(false);
    if (frame) pz.focusOn(frame.x+frame.w/2, frame.y+frame.h/2,
      Math.min(pz.getInitialViewBox().w, frame.w*2.4), 360);
  },
  camera: () => view3d,
  openArticle: body => {
    if (!current || !body) return;
    const api = getMarkerApi(current);
    if (body.isShip) api?.openShipArticle?.(body, current.slug);
    else if (body.worldMarker) api?.openMarker?.(body.id);
    else openRecord('planet:' + current.slug + ':' + body.id);
  },
  openSubmap: body => {
    if (!current || !body) return;
    getMarkerApi(current)?.openMarker?.(body.id, { submap: true });
  },
  openSiteArticle: (site, body) => {
    if (!current || !site || !body) return;
    getMarkerApi(current)?.openLocationArticle?.(site, body, current.slug);
  },
  selectId: id => {
    if (!current || !id) return;
    const api = getMarkerApi(current);
    const marker = (current.worldMarkers || []).find(m => m.id === id);
    if (marker) { selectSystemBody(marker); return; }
    const ship = (current.ships || []).find(s => s.id === id);
    if (ship) { selectSystemBody(ship); return; }
    const body = (sys3dDataCache.get(current.slug)?.bodies || []).find(b => b.id === id);
    if (body) { selectSystemBody(body); return; }
    api?.openMarker?.(id);
  },
});
function notifySystemChange() {
  inspector.sync(systemNodesOpen ? null : current, sys3dDataCache.get(current?.slug),
    getSystemViewMode() === 'graphics');
  document.dispatchEvent(new CustomEvent('system-change'));
}

function hasBlockingOverlay() {
  return !!document.querySelector(
    '.marker-group, #planshet:not([hidden]).searching, #planshet:not([hidden]) .p-menu:not([hidden]), .phenom-overlay.open, .story-overlay.open, .char-overlay.open, .modal-backdrop.open, #tourOverlay.open, #flappyOverlay.open, .posts-reader-overlay.open'
  );
}

function resolveSystemMode() {
  if (systemViewMode === 'scheme' || systemViewMode === 'graphics') return systemViewMode;
  return defaultModeProvider?.() === 'graphics' ? 'graphics' : 'scheme';
}

export function setSystemDefaultModeProvider(fn) {
  defaultModeProvider = fn;
}

export function getLastSystemName() {
  return lastSystemName;
}

export function sync3DPause() {
  if (!view3d) return;
  const shouldPause = document.hidden
    || !isSystemOpen()
    || resolveSystemMode() !== 'graphics'
    || systemNodesOpen
    || hasBlockingOverlay();
  view3d.setPaused(shouldPause);
}

document.addEventListener('visibilitychange', sync3DPause);
document.addEventListener('marker-group-change', sync3DPause);
document.addEventListener('planshet-change', sync3DPause);
document.addEventListener('reader-change', sync3DPause);
document.addEventListener('system-change', sync3DPause);
const overlayObserver = new MutationObserver(sync3DPause);
['phenomOverlay', 'storyOverlay', 'charOverlay', 'modalBackdrop', 'tourOverlay', 'flappyOverlay'].forEach(id => {
  const el = document.getElementById(id);
  if (el) overlayObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
});

export function showSystemMap() {
  if (isDockedWith(systemToolbarEl)) closeModal();
  systemMapTab.classList.add('active');
  systemLoreBtn.classList.remove('active');
}

export function isSystemLoreOpen() {
  return isSystemOpen() && isDockedWith(systemToolbarEl);
}
systemMapTab.addEventListener('click', showSystemMap);
const LORE_PATH = 'systems/lore.json';
const loreDataPromise = (async () => {
  try {
    const resp = await fetchT(LORE_PATH, { cache: 'no-cache' });
    const data = await resp.json();
    return (data && typeof data === 'object') ? data : {};
  } catch (e) {
    return {};
  }
})();

export function isSystemOpen() {
  return systemOverlay.classList.contains('open');
}

export function isSystemNodesOpen() {
  return isSystemOpen() && systemNodesOpen;
}

export function setSystemNodesOpen(on, focusId) {
  ++modeToken;
  const next = !!on && isSystemOpen();
  if (systemNodesOpen === next) return;
  systemNodesOpen = next;
  document.body.classList.toggle('system-nodes', systemNodesOpen);
  notifySystemChange();
  if (!next && current && current.has3d !== false && resolveSystemMode() === 'graphics' && !view3d) {
    void setSystemViewMode('graphics', { focusId, silent: true });
  }
}

export function getSystemViewMode() {
  return current?.has3d && resolveSystemMode() === 'graphics' ? 'graphics' : 'scheme';
}

export function setSystem3DMarkersProvider(fn) {
  markers3dProvider = fn;
}

export function areSystemLabelsHidden() {
  return systemLabelsHidden;
}

export function setSystemLabelsHidden(on) {
  systemLabelsHidden = !!on;
  if (current?.svg) current.svg.classList.toggle('system-labels-hidden', systemLabelsHidden);
  if (view3d) view3d.setLabelsVisible(!systemLabelsHidden);
}

function dispose3D() {
  if (view3d) {
    view3d.dispose();
    view3d = null;
  }
  view3dSlug = null;
  if (system3dContainer) {
    system3dContainer.innerHTML = '';
    system3dContainer.hidden = true;
  }
}

export function closeSystem() {
  ++modeToken;
  closeModal();
  dispose3D();
  systemOverlay.classList.remove('open');
  document.body.classList.remove('system-open', 'system-nodes');
  if (systemToast) systemToast.hidden = true;
  clearTimeout(toastTimer);
  systemNodesOpen = false;
  systemContainer.innerHTML = '';
  systemContainer.hidden = false;
  document.dispatchEvent(new CustomEvent('layer-closed', { detail: 'system' }));
  systemLoreBtn.classList.remove('visible');
  systemLoreBtn.onclick = null;
  current = null;
  notifySystemChange();
  if (systemPickHandler) {
    const abort = systemPickAbort;
    systemPickHandler = systemPickAbort = null;
    if (abort) abort();
  }
}

let systemDecorator = null;
export function setSystemDecorator(fn) { systemDecorator = fn; }

let current = null;
export function getOpenSystem() { return current; }

export function setSystemTabs(items, onSelect) {
  if (current) current.points = {items, onSelect};
}

export async function systemBodies(opened) {
  await opened.schemeReady;
  return (await load3dSystemData(opened.slug))?.bodies || [];
}

export async function systemShips(opened) {
  if (!opened || opened.slug !== 'солнце') return [];
  const ships = await load3dShips();
  if (current === opened) opened.ships = ships;
  return ships;
}

export function systemMarkers(opened) {
  if (!opened || !markers3dProvider) return [];
  const provided = markers3dProvider(opened.slug);
  const list = provided?.markers || [];
  if (current === opened) {
    opened.markerApi = provided;
    opened.worldMarkers = list;
  }
  return list;
}

export function selectSystemMarker(id) {
  if (!current || !id) return false;
  const api = markers3dProvider?.(current.slug);
  if (api) {
    current.markerApi = api;
    current.worldMarkers = api.markers || [];
  }
  const found = (current.worldMarkers || []).find(m => m.id === id);
  if (found) {
    selectSystemBody(found);
    return true;
  }
  api?.openMarker?.(id);
  return false;
}

function trackBody(body) {
  if (!current) return;
  current.selectedBody = body;
  const pz = current.pz;
  current.selectionRing?.remove();
  if (pz && body && typeof body.x === 'number' && typeof body.y === 'number') {
    const share = body.isMoon ? 0.065 : (body.worldMarker || body.isShip) ? 0.35 : 0.12;
    pz.focusOn(body.x, body.y, pz.getInitialViewBox().w * share, 0);
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    const r = Math.max(body.isMoon ? 2 : 5, pz.getViewBox().w * 0.045);
    for (const [key, val] of Object.entries({cx: body.x, cy: body.y, r, fill: 'none',
      stroke: '#afeeee', 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke',
      'stroke-dasharray': '11 4', 'pointer-events': 'none'})) ring.setAttribute(key, val);
    current.svg.append(ring);
    current.selectionRing = ring;
  }
  notifySystemChange();
}

export function selectSystemBody(body) {
  if (body.worldMarker && body.groupSize) {
    getMarkerApi()?.openGroup(body.id);
    return;
  }
  trackBody(body);
  view3d?.focusById(body.id);
}

export function resetSystemSelection(resetCamera = true) {
  if (!current?.selectedBody) return false;
  current.selectionRing?.remove();
  current.selectedBody = null;
  current.focusId = null;
  const pz = current.pz;
  if (pz) {
    const {x, y, w, h} = pz.getInitialViewBox();
    pz.focusOn(x + w / 2, y + h / 2, w, 0);
  }
  if (resetCamera) view3d?.resetView();
  notifySystemChange();
  return true;
}

let systemPickHandler = null;
let systemPickAbort = null;
export function setSystemPickHandler(fn, onAbort) {
  systemPickHandler = fn;
  systemPickAbort = fn ? (onAbort || null) : null;
}
export function isSystemPicking() { return !!systemPickHandler; }
export function trySystemPick(p) {
  if (!systemPickHandler) return false;
  const handler = systemPickHandler;
  systemPickHandler = systemPickAbort = null;
  handler(p);
  return true;
}

export function slugify(name) {
  return name.trim().toLowerCase()
    .replace(/['"«»]/g, '')
    .replace(/[\\/:*?<>|]/g, '_')
    .replace(/\s+/g, '_');
}

const systemCache = {};

const SAFE_SVG_TAGS = new Set(['svg', 'g', 'defs', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline',
  'polygon', 'text', 'tspan', 'textpath', 'title', 'desc', 'use', 'symbol', 'clippath', 'mask', 'pattern',
  'marker', 'lineargradient', 'radialgradient', 'stop', 'image', 'filter', 'fegaussianblur', 'feoffset',
  'femerge', 'femergenode', 'feflood', 'fecomposite', 'feblend', 'fecolormatrix']);
const FOREIGN_URL = /url\(\s*(?!['"]?#)/i;
function sanitizeSvg(svgText) {
  const tpl = document.createElement('template');
  tpl.innerHTML = svgText;
  tpl.content.querySelectorAll('*').forEach(el => {
    if (!SAFE_SVG_TAGS.has(el.localName.toLowerCase())) { el.remove(); return; }
    [...el.attributes].forEach(attr => {
      const name = attr.name.toLowerCase();
      const value = attr.value.replace(/\s+/g, '').toLowerCase();
      const isHref = name === 'href' || name === 'xlink:href';
      if (name.startsWith('on') || value.includes('javascript:') || value.includes('@import')
          || (isHref && !value.startsWith('#') && !value.startsWith('data:image/'))
          || FOREIGN_URL.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    });
  });
  return tpl.content;
}

async function mount3DView(opened, focusId, token) {
  const isCurrent = () => current === opened && resolveSystemMode() === 'graphics' && token === modeToken;
  if (!isCurrent()) return false;
  try {
    if (!view3d || view3dSlug !== opened.slug) {
      await opened.schemeReady;
      if (!isCurrent()) return false;
      const sysData = await load3dSystemData(opened.slug);
      if (!isCurrent()) return false;
      if (!sysData) throw new Error('Missing 3D system data');
      const [{ createSystem3DView }, ships] = await Promise.all([
        load3dModule(),
        opened.slug === 'солнце' ? load3dShips() : Promise.resolve([]),
      ]);
      if (!isCurrent()) return false;

      dispose3D();
      const provided = markers3dProvider ? markers3dProvider(opened.slug) : { markers: [] };
      opened.ships = ships;
      opened.worldMarkers = provided.markers || [];
      opened.markerApi = provided;
      system3dContainer.hidden = false;
      view3d = createSystem3DView(system3dContainer, sysData, {
        assetBase: 'sys3d/', inspector,
        dprCap: 1.5,
        ships,
        showDemoPhenom: false,
        worldMarkers: opened.worldMarkers,
        labelsVisible: !systemLabelsHidden,
        isPicking: isSystemPicking,
        onPickPlane: p => trySystemPick(p),
        onSelect: hit => {
          if (hit.worldMarker && hit.groupSize) {
            provided.openGroup(hit.id);
            return;
          }
          const found = sysData.bodies.find(b => b.id === hit.id)
            || ships.find(s => s.id === hit.id)
            || opened.worldMarkers.find(m => m.id === hit.id)
            || ((hit.isShip || hit.worldMarker) ? hit : null);
          if (found) trackBody(found);
          else resetSystemSelection(false);
        },
        onOverview: () => resetSystemSelection(false),
        onContextLost: () => {
          if (current !== opened) return;
          // Пауза оставляет старый холст для возврата из 2D. При потере
          // контекста он непригоден: следующий вход должен создать сцену заново.
          dispose3D();
          if (resolveSystemMode() !== 'graphics') return;
          showSystemToast('3D-контекст потерян, переключено на схему');
          void setSystemViewMode('scheme');
        },
      });
      view3dSlug = opened.slug;
      focusId ??= opened.focusId;
    }
    system3dContainer.hidden = false;
    systemContainer.hidden = true;
    view3d.setLabelsVisible(!systemLabelsHidden);
    sync3DPause();
    if (opened.selectedBody) view3d.focusById(opened.selectedBody.id);
    else if (focusId) view3d.focusById(getMarkerApi(opened)?.focusMarker?.(focusId) ?? focusId);
    return true;
  } catch {
    if (!isCurrent()) return false;
    dispose3D();
    systemViewMode = 'scheme';
    systemContainer.hidden = false;
    showSystemToast('Не удалось запустить 3D, открыта схема');
    notifySystemChange();
    return false;
  }
}

export async function setSystemViewMode(mode, opts = {}) {
  const token = ++modeToken;
  const next = mode === 'graphics' ? 'graphics' : 'scheme';
  if (!current) {
    systemViewMode = next;
    try { localStorage.setItem(SYSTEM_MODE_KEY, next); } catch (e) {}
    notifySystemChange();
    return true;
  }
  const opened = current;
  if (next === 'graphics') {
    const manifest = await load3dManifest();
    if (current !== opened || token !== modeToken) return false;
    opened.has3d = !!manifest[opened.slug];
    if (!opened.has3d) {
      if (!opts.silent) showSystemToast(`3D-режим для «${opened.name}» ещё собирается`);
      return false;
    }
    systemViewMode = 'graphics';
    const ok = await mount3DView(opened, opts.focusId, token);
    if (!ok || current !== opened || token !== modeToken) return false;
    try { localStorage.setItem(SYSTEM_MODE_KEY, 'graphics'); } catch (e) {}
    notifySystemChange();
    return true;
  }

  systemViewMode = 'scheme';
  try { localStorage.setItem(SYSTEM_MODE_KEY, 'scheme'); } catch (e) {}
  if (system3dContainer) system3dContainer.hidden = true;
  systemContainer.hidden = false;
  if (view3d) view3d.setPaused(true);
  notifySystemChange();
  return true;
}

export async function openSystem(name, opts = {}) {
  const token = ++modeToken;
  const slug = slugify(name);
  if (isSystemOpen() && current && current.slug === slug) {
    if (opts.focusId) {
      resetSystemSelection();
      current.focusId = opts.focusId;
    }
    const fromNodes = systemNodesOpen;
    if (fromNodes) setSystemNodesOpen(false, opts.focusId);
    if (systemDecorator) systemDecorator({ slug, svg: current.svg, pz: current.pz, focusId: opts.focusId });
    if (resolveSystemMode() === 'graphics') {
      if (view3d && opts.focusId) view3d.focusById(getMarkerApi()?.focusMarker?.(opts.focusId) ?? opts.focusId);
      else if (!view3d && !fromNodes && current.has3d !== false) {
        await setSystemViewMode('graphics', { focusId: opts.focusId, silent: true });
      }
    }
    return;
  }
  dispose3D();
  systemOverlay.classList.add('open');
  document.body.classList.add('system-open');
  document.body.classList.remove('system-nodes');
  systemNodesOpen = false;
  if (systemToast) systemToast.hidden = true;
  systemContainer.innerHTML = '';
  systemContainer.hidden = false;
  lastSystemName = name;
  current = { slug, name, svg: null, pz: null, has3d: null, focusId: opts.focusId };
  const opened = current;
  systemMapTab.classList.add('active');
  systemLoreBtn.classList.remove('active');
  opened.schemeReady = loadSystemScheme(opened);
  notifySystemChange();

  const manifestPromise = load3dManifest();
  const hasScheme = await opened.schemeReady;
  if (!hasScheme || current !== opened) return;
  const manifest = await manifestPromise;
  if (current !== opened) return;
  opened.has3d = !!manifest[slug];
  if (token !== modeToken) return;
  if (resolveSystemMode() === 'graphics' && opened.has3d) {
    const ok = await mount3DView(opened, opened.focusId, token);
    if (!ok || current !== opened || token !== modeToken) return;
  }
  notifySystemChange();
}

async function loadSystemScheme(opened) {
  const {slug, name} = opened;
  const loreData = await loreDataPromise;
  if (current !== opened) return;
  const lore = loreData && Object.prototype.hasOwnProperty.call(loreData, slug) ? loreData[slug] : null;
  if (lore && lore.url) {
    systemLoreLabel.textContent = lore.label || 'Контролирующая раса';
    systemLoreBtn.classList.add('visible');
    systemLoreBtn.onclick = () => {
      if (isDockedWith(systemToolbarEl)) return;
      systemMapTab.classList.remove('active');
      openIframeModal(lore.url, systemToolbarEl, systemLoreBtn);
    };
  } else {
    systemLoreBtn.classList.remove('visible');
    systemLoreBtn.onclick = null;
  }

  let svgText = systemCache[slug];
  if (!svgText) {
    try {
      const resp = await fetchT(`systems/${encodeURIComponent(slug)}.svg`, { cache: 'no-cache' });
      if (resp.status === 404) throw new Error('not found');
      svgText = await resp.text();
      if (resp.status >= 400 || !/<svg[\s>]/i.test(svgText.slice(0, 4000))) throw new Error('not svg');
      systemCache[slug] = svgText;
    } catch (err) {
      if (current !== opened) return;
      systemContainer.innerHTML = `
        <div class="system-placeholder">
          <div>
            <div style="font-size:18px;font-weight:700;margin-bottom:8px;">${escapeHtml(name)}</div>
            <div>Карта этой системы не исследована игроками, либо ещё не готова.</div>
          </div>
        </div>`;
      if (systemDecorator) systemDecorator({ slug, svg: null, pz: null, focusId: null });
      return;
    }
  }
  if (current !== opened) return;

  systemContainer.appendChild(sanitizeSvg(svgText));
  const innerSvg = systemContainer.querySelector('svg');
  if (innerSvg) {
    // Stellaris embeds grammatical variants in some exported labels.
    for (const label of innerSvg.querySelectorAll('textPath')) {
      if (label.textContent.includes('|||')) label.textContent = label.textContent.split('|||')[0];
    }
    innerSvg.style.width = '100%';
    innerSvg.style.height = '100%';
    innerSvg.style.display = 'block';
    innerSvg.style.touchAction = 'none';
    innerSvg.style.userSelect = 'none';
    innerSvg.style.webkitUserSelect = 'none';
    innerSvg.classList.toggle('system-labels-hidden', systemLabelsHidden);
    const pz = createPanZoom(innerSvg, {
      zoomOutLimit: 1,
      zoomInLimit: 0.05,
      onViewBox: box => {
        // Keep SVG labels legible when focusing on a planet and its moons.
        innerSvg.style.setProperty('--system-label-size', Math.min(10, box.w / 25) + 'px');
      },
      boundsPad: 0,
      tapAssist: () => !systemPickHandler,
      onClick: (p) => { trySystemPick(p); },
    });
    current.svg = innerSvg;
    current.pz = pz;
  }
  if (systemDecorator) systemDecorator({ slug, svg: opened.svg, pz: opened.pz, focusId: opened.focusId });
  return true;
}

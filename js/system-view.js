/* ============================================================
   П.3: полноэкранный просмотр системы (2D SVG «Схема» + 3D «Графика»)
   ============================================================ */
import { createPanZoom } from './panzoom.js?v=280';
import { openIframeModal, closeModal, isArticleOpen, isDockedWith, escapeHtml } from './modal.js?v=280';
import { renderNodeLinks } from './node-window.js?v=280';
import { fetchT } from './net.js?v=280';

const SYS3D_VERSION = 25;
const SYSTEM_MODE_KEY = 'galaxySystemViewMode';

const systemOverlay = document.getElementById('systemOverlay');
const systemContainer = document.getElementById('systemContainer');
const system3dContainer = document.getElementById('system3dContainer');
const systemStripDock = document.getElementById('systemStripDock');
const systemToast = document.getElementById('systemToast');
const systemMapTab = document.getElementById('systemMapTab');
const systemLoreBtn = document.getElementById('systemLore');
const systemLoreLabel = systemLoreBtn.querySelector('.tabbar-btn-label');
const systemToolbarEl = document.querySelector('.system-toolbar');
const systemLinks = document.getElementById('systemLinks');

let systemViewMode = 'graphics';
try {
  const saved = localStorage.getItem(SYSTEM_MODE_KEY);
  if (saved === 'scheme' || saved === 'graphics') systemViewMode = saved;
} catch (e) {}

let systemNodesOpen = false;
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
      .then(d => (Array.isArray(d?.ships) ? d.ships : []))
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

function notifySystemChange() {
  document.dispatchEvent(new CustomEvent('system-change'));
}

function hasBlockingOverlay() {
  return !!document.querySelector(
    '#planshet.searching, #planshet .p-menu:not([hidden]), .phenom-overlay.open, .story-overlay.open, .char-overlay.open, .modal-backdrop.open, #tourOverlay.open, #flappyOverlay.open'
  );
}

export function sync3DPause() {
  if (!view3d) return;
  const shouldPause = document.hidden
    || !isSystemOpen()
    || systemViewMode !== 'graphics'
    || systemNodesOpen
    || hasBlockingOverlay();
  view3d.setPaused(shouldPause);
}

document.addEventListener('visibilitychange', sync3DPause);
document.addEventListener('planshet-change', sync3DPause);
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

document.getElementById('systemBack').addEventListener('click', () => {
  if (isArticleOpen()) showSystemMap();
  else closeSystem();
});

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

export function setSystemNodesOpen(on) {
  const next = !!on && isSystemOpen();
  if (systemNodesOpen === next) return;
  systemNodesOpen = next;
  document.body.classList.toggle('system-nodes', systemNodesOpen);
  notifySystemChange();
}

export function getSystemViewMode() {
  return current?.has3d && systemViewMode === 'graphics' ? 'graphics' : 'scheme';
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
  closeModal();
  dispose3D();
  systemOverlay.classList.remove('open');
  document.body.classList.remove('system-open', 'system-nodes');
  document.documentElement.style.setProperty('--sys-menu-y', '0px');
  if (systemStripDock) systemStripDock.hidden = true;
  if (systemToast) systemToast.hidden = true;
  clearTimeout(toastTimer);
  systemNodesOpen = false;
  systemContainer.innerHTML = '';
  systemContainer.hidden = false;
  document.dispatchEvent(new CustomEvent('layer-closed', { detail: 'system' }));
  systemLoreBtn.classList.remove('visible');
  systemLoreBtn.onclick = null;
  current = null;
  setSystemTabs([]);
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
  const title = current?.name || 'Система';
  renderNodeLinks(systemLinks, {
    parentMeta: current ? { id: '__galaxy__', label: 'Галактика', kind: 'galaxy', noMarker: true } : null,
    children: items || [],
    stripTitle: title,
  }, {
    onParent: () => closeSystem(),
    onChild: (id) => {
      showSystemMap();
      if (onSelect) onSelect(id);
    },
  }, { fold: 'system', foldedByDefault: true });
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

async function mount3DView(opened, focusId) {
  if (!current || current !== opened) return false;
  if (view3d && view3dSlug === opened.slug) {
    system3dContainer.hidden = false;
    systemContainer.hidden = true;
    view3d.setLabelsVisible(!systemLabelsHidden);
    sync3DPause();
    if (focusId) view3d.focusById(focusId);
    return true;
  }
  const sysData = await load3dSystemData(opened.slug);
  if (!current || current !== opened || !sysData) return false;
  const [{ createSystem3DView }, ships] = await Promise.all([
    load3dModule(),
    opened.slug === 'солнце' ? load3dShips() : Promise.resolve([]),
  ]);
  if (!current || current !== opened) return false;

  dispose3D();
  system3dContainer.hidden = false;
  systemContainer.hidden = true;
  const provided = markers3dProvider ? markers3dProvider(opened.slug) : { markers: [] };
  view3d = createSystem3DView(system3dContainer, sysData, {
    assetBase: 'sys3d/',
    dprCap: 1.5,
    ships,
    showDemoPhenom: false,
    worldMarkers: provided.markers || [],
    labelsVisible: !systemLabelsHidden,
    isPicking: isSystemPicking,
    onPickPlane: p => trySystemPick(p),
    onSelectMarker: id => provided.onSelectMarker?.(id),
    onSelect: () => {},
    onContextLost: () => {
      showSystemToast('3D-контекст потерян, переключено на схему');
      void setSystemViewMode('scheme');
    },
  });
  view3dSlug = opened.slug;
  sync3DPause();
  if (focusId) view3d.focusById(focusId);
  return true;
}

export async function setSystemViewMode(mode, opts = {}) {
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
    if (current !== opened) return false;
    if (!manifest[opened.slug]) {
      if (!opts.silent) showSystemToast(`3D-режим для «${opened.name}» ещё собирается`);
      return false;
    }
    systemViewMode = 'graphics';
    try { localStorage.setItem(SYSTEM_MODE_KEY, 'graphics'); } catch (e) {}
    const ok = await mount3DView(opened, opts.focusId);
    if (!ok && current === opened) {
      systemViewMode = 'scheme';
      system3dContainer.hidden = true;
      systemContainer.hidden = false;
      notifySystemChange();
      return false;
    }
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
  const slug = slugify(name);
  if (isSystemOpen() && current && current.slug === slug) {
    if (systemNodesOpen) setSystemNodesOpen(false);
    if (systemDecorator) systemDecorator({ slug, svg: current.svg, pz: current.pz, focusId: opts.focusId });
    if (systemViewMode === 'graphics' && view3d && opts.focusId) view3d.focusById(opts.focusId);
    return;
  }
  dispose3D();
  systemOverlay.classList.add('open');
  document.body.classList.add('system-open');
  document.body.classList.remove('system-nodes');
  systemNodesOpen = false;
  if (systemStripDock) systemStripDock.hidden = false;
  if (systemToast) systemToast.hidden = true;
  systemContainer.innerHTML = '';
  systemContainer.hidden = false;
  current = { slug, name, svg: null, pz: null, has3d: false };
  const opened = current;
  systemMapTab.classList.add('active');
  systemLoreBtn.classList.remove('active');
  notifySystemChange();

  const loreData = await loreDataPromise;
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

  const manifestPromise = load3dManifest();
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
      boundsPad: 0,
      tapAssist: () => !systemPickHandler,
      onClick: (p) => { trySystemPick(p); },
    });
    current.svg = innerSvg;
    current.pz = pz;
  }
  if (systemDecorator) systemDecorator({ slug, svg: current.svg, pz: current.pz, focusId: opts.focusId });

  const manifest = await manifestPromise;
  if (current !== opened) return;
  opened.has3d = !!manifest[slug];
  if (systemViewMode === 'graphics' && opened.has3d) {
    await mount3DView(opened, opts.focusId);
  } else if (system3dContainer) {
    system3dContainer.hidden = true;
    systemContainer.hidden = false;
  }
  notifySystemChange();
}

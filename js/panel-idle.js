// Общий отсчёт для плавающих панелей. Обработчики жестов и кликов остаются у их кнопок.
const MAP_CONTROLS = '.map-dock, #planshet .p-menu, #planshet .p-search, .pv-sheet, .pv-flat .pv-orbit';
const PANELS = `${MAP_CONTROLS}, .node-dock, .lore-toolbar.compact, .find-bar, .modal-card--iframe > #modalClose, .reader-header`;
const pointers = new Map();
const hovered = new Set();
const timers = new WeakMap();

function panelOf(target) {
  const panel = target instanceof Element ? target.closest(PANELS) : null;
  return panel?.matches(MAP_CONTROLS) ? document.getElementById('svgWidget') : panel;
}

function isPinned(panel) {
  if (!panel) return false;
  if (panel.id === 'svgWidget') {
    return !!document.querySelector(
      '.map-dock.menu-open, #planshet:not([hidden]) .p-menu:not([hidden]), #planshet:not([hidden]) .p-search:not([hidden]), .planet-view:not([hidden]).pv-open'
    );
  }
  if (panel.matches('.node-dock')) {
    return !!panel.querySelector(':scope > .node-links.is-open, :scope > .node-links.is-expanding');
  }
  return false;
}

function canIdle(panel) {
  return ![...pointers.values()].includes(panel) && !hovered.has(panel) && !isPinned(panel);
}

function wake(panel) {
  if (!panel) return;
  panel.classList.remove('panel-idle');
  clearTimeout(timers.get(panel));
  if (canIdle(panel)) {
    timers.set(panel, setTimeout(() => {
      if (canIdle(panel)) panel.classList.add('panel-idle');
    }, 3000));
  }
}

export function wakePanel(target) {
  wake(target?.id === 'svgWidget' ? target : panelOf(target));
}

document.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const panel = panelOf(event.target);
  if (!panel) return;
  pointers.set(event.pointerId, panel);
  wake(panel);
}, {capture: true, passive: true});

document.addEventListener('pointerover', event => {
  if (event.pointerType !== 'mouse') return;
  const panel = panelOf(event.target);
  if (!panel) return;
  hovered.add(panel);
  wake(panel);
}, {capture: true, passive: true});

document.addEventListener('pointerout', event => {
  if (event.pointerType !== 'mouse') return;
  const from = panelOf(event.target);
  const to = panelOf(event.relatedTarget);
  if (from && from !== to) {
    hovered.delete(from);
    wake(from);
  }
}, {capture: true, passive: true});

document.addEventListener('mouseleave', () => {
  const prev = [...hovered];
  hovered.clear();
  prev.forEach(wake);
});

function release(event) {
  const panel = pointers.get(event.pointerId);
  pointers.delete(event.pointerId);
  wake(panel);
}

window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);
window.addEventListener('blur', () => {
  const held = new Set([...pointers.values(), ...hovered]);
  pointers.clear();
  hovered.clear();
  held.forEach(wake);
});

for (const type of ['focusin', 'focusout', 'wheel']) {
  document.addEventListener(type, event => wakePanel(event.target), {capture: true, passive: true});
}
document.addEventListener('click', event => {
  if (event.detail === 0) wakePanel(event.target);
}, {capture: true, passive: true});
for (const type of ['planshet-change', 'system-change']) {
  document.addEventListener(type, () => wake(document.getElementById('svgWidget')));
}

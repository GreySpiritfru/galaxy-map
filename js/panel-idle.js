// Общий отсчёт для плавающих панелей. Обработчики жестов и кликов остаются у их кнопок.
const MAP_CONTROLS = '.map-dock, .system-strip-dock, #planshet .p-menu, #planshet .p-search';
const PANELS = `${MAP_CONTROLS}, .node-dock, .lore-toolbar.compact, .find-bar, .modal-card--iframe > #modalClose, .reader-header`;
const pointers = new Map();
const timers = new WeakMap();

function panelOf(target) {
  const panel = target instanceof Element ? target.closest(PANELS) : null;
  return panel?.matches(MAP_CONTROLS) ? document.getElementById('svgWidget') : panel;
}

function wake(panel) {
  if (!panel) return;
  panel.classList.remove('panel-idle');
  clearTimeout(timers.get(panel));
  if (![...pointers.values()].includes(panel)) {
    timers.set(panel, setTimeout(() => panel.classList.add('panel-idle'), 3000));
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

function release(event) {
  const panel = pointers.get(event.pointerId);
  pointers.delete(event.pointerId);
  wake(panel);
}

window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);
window.addEventListener('blur', () => {
  const held = new Set(pointers.values());
  pointers.clear();
  held.forEach(wake);
});

for (const type of ['focusin', 'focusout', 'wheel']) {
  document.addEventListener(type, event => wakePanel(event.target), {capture: true, passive: true});
}
document.addEventListener('click', event => {
  if (event.detail === 0) wakePanel(event.target);
}, {capture: true, passive: true});

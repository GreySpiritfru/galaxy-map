import { SYS3D_VERSION, resetSystemSelection, getOpenSystem, isSystemNodesOpen, systemBodies, systemShips, systemMarkers, selectSystemBody } from './system-view.js?v=329';

function button(label, action, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('click', action);
  return b;
}

export function systemMenu(close, settings) {
  const sys = getOpenSystem();
  if (!sys || isSystemNodesOpen()) return null;
  const panel = document.createElement('div');
  panel.className = 'sys-browser';
  const head = document.createElement('div');
  head.className = 'sys-head';
  const gear = button('', settings, 'sys-gear');
  gear.setAttribute('aria-label', 'Настройки системы');
  gear.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M10 2h4l.6 2.5 2 .9 2.3-1.2 2.8 3-1.3 2.1.8 2 2 .6v3.2l-2.5.6-.9 1.8.8 2-2.8 2.2-2.1-1.3-2 .5-.6 2h-3.5l-.6-2.5-2-.9-2 1-2.4-2.9 1.3-2.1-.7-2-2-.6V10l2.5-.7.9-2-.9-2L7 3.5l1.9 1Z" transform="translate(1 0) scale(.92)"/><circle cx="12" cy="12" r="3.6"/></svg>';
  head.append('Объекты системы', gear);
  const list = document.createElement('div');
  list.className = 'sys-list';
  list.textContent = 'Загрузка…';
  panel.append(head, list);
  Promise.all([
    systemBodies(sys).catch(() => []),
    systemShips(sys).catch(() => []),
  ]).then(([bodies, ships]) => {
    if (!panel.isConnected || sys !== getOpenSystem()) return;
    list.replaceChildren();
    const markers = systemMarkers(sys);
    const points = sys.points?.items || [];
    const markerById = new Map(markers.map(m => [m.id, m]));
    const children = new Map(bodies.map(b => [b.id, []]));
    const roots = [], loose = [];
    for (const b of bodies) {
      const parent = b.moonOf == null ? null : children.get(b.moonOf);
      (parent || roots).push({body: b});
    }
    for (const ship of ships) {
      loose.push({body: ship});
    }
    for (const point of points) {
      const marker = markerById.get(point.id) || null;
      // Only an exact saved anchor implies a relationship. Free markers stay independent.
      const host = bodies.find(b => b.x === point.x && b.y === point.y);
      (host ? children.get(host.id) : loose).push({point, marker});
    }
    function appendRow(parent, {body, point, marker}) {
      const name = body?.name || point?.label || point?.name || marker?.name || 'Маркер';
      const row = document.createElement('div');
      row.className = 'sys-row';
      const pick = button(name, () => {
        if (sys !== getOpenSystem()) return;
        close();
        if (body) selectSystemBody(body);
        else if (marker) selectSystemBody(marker);
        else {
          resetSystemSelection();
          sys.points.onSelect(point.id);
        }
      }, 'sys-pick');
      const currentId = sys.selectedBody?.id;
      if (currentId != null && (body?.id === currentId || marker?.id === currentId || point?.id === currentId)) {
        pick.setAttribute('aria-current', 'true');
      }
      const pic = document.createElement('span');
      pic.className = 'sys-thumb';
      if (body?.texture) pic.style.backgroundImage = 'url("sys3d/preview/' + body.texture + '?v=' + SYS3D_VERSION + '")';
      else if (body?.isStar) pic.classList.add('sys-star');
      else pic.textContent = point?.letter || (body?.isShip ? '▲' : '•');
      pic.setAttribute('aria-hidden', 'true');
      pick.prepend(pic);
      row.append(pick);
      parent.append(row);
      const kids = body && children.get(body.id);
      if (!kids?.length) return;
      const branch = document.createElement('div');
      branch.className = 'sys-branch';
      branch.hidden = !sys.expanded.has(body.id);
      const toggle = button('⌄', () => {
        branch.hidden = !branch.hidden;
        if (branch.hidden) sys.expanded.delete(body.id);
        else sys.expanded.add(body.id);
        toggle.setAttribute('aria-expanded', String(!branch.hidden));
      }, 'sys-expand');
      toggle.setAttribute('aria-label', 'Вложенные объекты · ' + name);
      toggle.setAttribute('aria-expanded', String(!branch.hidden));
      row.append(toggle);
      parent.append(branch);
      for (const child of kids) appendRow(branch, child);
    }
    sys.expanded ??= new Set();
    if (sys.selectedBody?.moonOf != null) sys.expanded.add(sys.selectedBody.moonOf);
    if (loose.length) {
      const group = document.createElement('details');
      group.open = true;
      const title = document.createElement('summary');
      title.textContent = (ships.length ? 'Корабли и маркеры · ' : 'Маркеры · ') + loose.length;
      group.append(title);
      for (const item of loose) appendRow(group, item);
      list.append(group);
    }
    if (!bodies.length) list.append('Не удалось загрузить список небесных тел');
    for (const item of roots) appendRow(list, item);
    const active = list.querySelector('[aria-current]');
    if (active?.offsetHeight) list.scrollTop = active.getBoundingClientRect().top - list.getBoundingClientRect().top - 48;
  });
  return panel;
}

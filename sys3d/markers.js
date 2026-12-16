import * as THREE from '../js/vendor/three/three.module.min.js?v=1';

// Локальные примеры для сравнения в одной и той же точке системы.
const samples = [
  ['Бездна', '#c398ff', 'Аномалия'],
  ['Маяк', '#65d9ff', 'Локация'],
  ['Место встречи', '#ffc069', 'Метка игрока'],
];

function emblem(i, mode) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  g.lineJoin = g.lineCap = 'round';
  const color = samples[i][1];
  const path = (d, ink, width = 8, fill = null) => {
    const p = new Path2D(d);
    if (fill) { g.fillStyle = fill; g.fill(p); }
    g.strokeStyle = ink;
    g.lineWidth = width;
    g.stroke(p);
  };
  const dark = '#091224';
  if (mode === 'flag') {
    const banner = 'M-80 46 V-94 H46 L87 -53 V46 H24 L0 68 L-24 46 Z';
    path(banner, dark, 18, dark);
    path(banner, color, 8);
    path('M49 -90 V-56 H83', color, 5, color);
    g.translate(-2, -22);
    g.scale(.89,.89);
  } else if (mode === 'stand') {
    const hex = 'M0 -108 L92 -54 V48 L0 105 L-92 48 V-54 Z';
    path(hex, dark, 20, dark);
    path(hex, color, 7);
    path('M-35 67 L0 88 L35 67', color, 5);
  } else {
    g.beginPath();
    g.arc(0,0,66,0,Math.PI*2);
    g.fillStyle = '#061125db';
    g.fill();
    const corners = 'M-42 -81 H-81 V-42 M42 -81 H81 V-42 M-81 42 V81 H-42 M81 42 V81 H42';
    path(corners, dark, 16);
    path(corners, color, 8);
  }
  const white = '#f2fbff';
  if (i === 0) {
    path('M-53 16 C-52 -42 3 -70 43 -32 C3 -47 -20 -21 -16 8 M53 -14 C52 42 -3 70 -43 32 C-3 47 20 21 16 -8', color, 5, color);
    path('M-7 0 H7', white, 13);
  } else if (i === 1) {
    path('M-49 -7 L0 -43 L49 -7 M-37 -11 V36 H37 V-11', white, 10);
    path('M-10 33 V6 H10 V33', color, 8, color);
  } else {
    path('M-33 42 V-44 L38 -25 L-32 1', white, 9, color);
    path('M-48 43 H-14', white, 8);
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

export function createMarkers(scene, textures, pickables) {
  const plane = new THREE.PlaneGeometry();
  const ring = new THREE.RingGeometry(.39,.48,48);
  const stem = new THREE.CylinderGeometry(.025,.045,1,8);
  const items = samples.map(([name,color,note], i) => {
    const x = 26 + (i-1)*4, y = 44;
    const body = { name, note, x, y, marker: true };
    const group = new THREE.Group();
    group.position.set(x,0,y);
    scene.add(group);
    const maps = new Map();
    const face = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({transparent:true, depthWrite:false}));
    const mat = new THREE.MeshBasicMaterial({color, side: THREE.DoubleSide, transparent:true, depthWrite:false});
    const foot = new THREE.Mesh(ring,mat);
    foot.rotation.x = -Math.PI/2;
    const pole = new THREE.Mesh(stem,mat);
    face.userData.body = body;
    face.renderOrder = 5;
    group.add(foot,pole,face);
    pickables.push(face);
    return {group,face,foot,pole,maps};
  });
  let style;
  function setStyle(mode) {
    style = mode;
    items.forEach(({face,maps},i) => {
      if (!maps.has(mode)) {
        const map = emblem(i,mode);
        maps.set(mode,map);
        textures.add(map);
      }
      face.material.map = maps.get(mode);
      face.material.needsUpdate = true;
    });
  }
  setStyle('stand');
  const offset = new THREE.Vector3();
  const upright = new THREE.Quaternion();
  const axis = new THREE.Vector3(0,1,0);
  function update(camera,height) {
    const focal = height * camera.projectionMatrix.elements[5] / 2;
    for (const {group,face,foot,pole} of items) {
      offset.subVectors(camera.position,group.position);
      const d = Math.max(.01,offset.length());
      const elevation = Math.abs(offset.y)/d;
      const size = THREE.MathUtils.clamp(2.35*focal/d,48,136)*d/focal;
      const near = THREE.MathUtils.smoothstep(2.35*focal/d,44,74);
      const side = 1-THREE.MathUtils.smoothstep(elevation,.38,.94);
      const stand = style === 'stand' ? near*side : 0;
      upright.setFromAxisAngle(axis,Math.atan2(offset.x,offset.z));
      face.quaternion.copy(camera.quaternion).slerp(upright,stand);
      face.scale.setScalar(size);
      const lift = style === 'flag' ? .74*side : .75*stand;
      face.position.y = size*lift;
      foot.visible = pole.visible = lift > .005;
      foot.material.opacity = Math.min(.9,lift*2);
      foot.scale.setScalar(size*.49);
      pole.scale.set(size*.63,size*lift,size*.63);
      pole.position.y = size*lift/2;
    }
  }
  return {setStyle,update};
}

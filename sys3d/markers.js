import * as THREE from '../js/vendor/three/three.module.min.js?v=3';

const samples = [
  ['Бездна', '#c398ff', '../images/markers/bezdna.webp'],
  ['Корпорация Картограф', '#7fe0ff', '../images/nodes/korporatsiya-kartograf-marker.jpg?v=1790454931'],
  ['Переворот на Феноме', '#ffc069', '../images/markers/from-ashes.webp'],
];

export const phenomMarker = {
  id: 'marker_phenom', name: 'Феном', note: 'Двумерный арт',
  x: -1.85, y: 64.9, marker: true, art: true,
};

export function createMarkers(scene, textures, pickables, { lab, loadArt, loadUrl, points = [], links = [], geometries, materials, showDemoPhenom = true }) {
  const plane = new THREE.PlaneGeometry();
  const dot = new THREE.CircleGeometry(1,24);
  const leader = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(), new THREE.Vector3(0,1,0),
  ]);
  leader.setAttribute('lineDistance',new THREE.Float32BufferAttribute([0,1],1));
  if (geometries) { geometries.add(plane); geometries.add(dot); geometries.add(leader); }
  const offset = new THREE.Vector3();
  const upright = new THREE.Quaternion();
  const axis = new THREE.Vector3(0,1,0);
  const smooth = THREE.MathUtils.smoothstep;
  const items = [];
  const worldItems = [];
  const frameCache = new Map();


  function canvasMap(w,h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    textures.add(map);
    return map;
  }

  function sheet(group,map,order,color = 0xffffff) {
    const mesh = new THREE.Mesh(plane,new THREE.MeshBasicMaterial({
      map, color, transparent:true, depthWrite:false,
    }));
    mesh.renderOrder = order;
    group.add(mesh);
    return mesh;
  }

  function makeItem(key,name,note,x,color, object = null) {
    const group = new THREE.Group();
    group.position.set(x,0,object?.y ?? 44);
    scene.add(group);
    const foot = new THREE.Mesh(dot,new THREE.MeshBasicMaterial({
      color,transparent:true,depthWrite:false,
    }));
    foot.material.color.multiplyScalar(2.2);
    const pole = new THREE.Line(leader,new THREE.LineDashedMaterial({
      color,transparent:true,depthWrite:false,dashSize:4,gapSize:3,
    }));
    foot.renderOrder = 2;
    const pivot = new THREE.Group();
    group.add(foot,pole,pivot);
    const body = object ?? { name, note, x, y:44, marker:true, art:key !== 'points' };
    const item = {key,group,foot,pole,pivot,body};
    items.push(item);
    return item;
  }

  function addPointItem(pt, index, useLabImage) {
    const color = pt.color || '#7fe0ff';
    const body = pt.id
      ? { ...pt, id: pt.id, name: pt.name || 'Точка', x: pt.x, y: pt.y, marker: true, worldMarker: true, color, minor: !!pt.minor }
      : null;
    const item = makeItem('points', pt.name || 'Точка', pt.note || 'Метка карты', pt.x, color, body);
    item.baseScale = pt.scale ?? 1;
    item.scale = item.baseScale;
    item.lazyImage = !!pt.lazyImage;
    item._imgStarted = false;
    const { pivot } = item;
    const photo = canvasMap(256, 256);
    const g = photo.image.getContext('2d');
    const drawFallback = () => {
      g.clearRect(0, 0, 256, 256);
      g.save();
      g.beginPath();
      g.roundRect(34, 34, 188, 188, 28);
      g.clip();
      g.fillStyle = '#141a28';
      g.fillRect(34, 34, 188, 188);
      g.fillStyle = color;
      g.font = '700 84px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const ch = (pt.name || '?').replace(/^[^\p{L}\p{N}]+/u, '').charAt(0).toUpperCase() || '?';
      g.fillText(ch, 128, 132);
      g.restore();
      photo.needsUpdate = true;
    };
    drawFallback();
    item.loadImage = () => {
      if (item._imgStarted || !pt.image) return;
      item._imgStarted = true;
      loadUrl(new URL(pt.image, document.baseURI), image => {
        const n = Math.min(image.width, image.height);
        if (!n) return;
        g.clearRect(0, 0, 256, 256);
        g.save();
        g.beginPath();
        g.roundRect(34, 34, 188, 188, 28);
        g.clip();
        g.filter = useLabImage && index === 0 ? 'brightness(175%)' : 'none';
        g.drawImage(image, (image.width - n) / 2, (image.height - n) / 2, n, n, 34, 34, 188, 188);
        g.restore();
        photo.needsUpdate = true;
      });
    };
    if (pt.image && !pt.lazyImage) item.loadImage();
    item.face = sheet(pivot, photo, 5);
    item.face.userData.body = item.body;
    pickables.push(item.face);
    function frame(kind, path) {
      const cacheKey = `${kind}:${color}`;
      let map = frameCache.get(cacheKey);
      if (!map) {
        map = canvasMap(256, 256);
        const ctx = map.image.getContext('2d');
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        for (const [ink, width] of [['#091224', 17], [color, 8]]) {
          ctx.strokeStyle = ink;
          ctx.lineWidth = width;
          ctx.stroke(new Path2D(path));
        }
        frameCache.set(cacheKey, map);
      }
      return sheet(pivot, map, 6);
    }
    item.target = frame('target', 'M68 22H22V68 M188 22H234V68 M22 188V234H68 M234 188V234H188');
    item.border = frame('border', 'M128 8L234 54V200L128 248L22 200V54Z');
    return item;
  }

  for (const [i, [name, color, url]] of (lab ? samples : []).entries()) {
    addPointItem({ name, color, image: url, x: 22 + 4 * i, y: 44 }, i, true);
  }
  for (const [i, pt] of points.entries()) {
    worldItems.push(addPointItem(pt, i, false));
  }

  if (links.length > 0) {
    const parentPos = [];
    const allyPos = [];
    for (const l of links) {
      const bucket = l.kind === 'link' ? allyPos : parentPos;
      bucket.push(l.ax, 0.05, l.ay, l.bx, 0.05, l.by);
    }
    if (parentPos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(parentPos, 3));
      const mat = new THREE.LineBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.42, depthWrite: false });
      const segs = new THREE.LineSegments(geo, mat);
      segs.renderOrder = 1;
      scene.add(segs);
      if (geometries) geometries.add(geo);
      if (materials) materials.add(mat);
    }
    if (allyPos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(allyPos, 3));
      const mat = new THREE.LineDashedMaterial({ color: 0xffd27d, transparent: true, opacity: 0.5, dashSize: 2.2, gapSize: 1.8, depthWrite: false });
      const segs = new THREE.LineSegments(geo, mat);
      segs.computeLineDistances();
      segs.renderOrder = 1;
      scene.add(segs);
      if (geometries) geometries.add(geo);
      if (materials) materials.add(mat);
    }
  }

  // Две прозрачные плоскости позади рисунка образуют кромку и глубину.
  function addArt(key,name,url,width,height,object) {
    const item = makeItem(key,name,'Двумерный арт',object?.x ?? 26,0xaadfff,object);
    const {pivot,body} = item;
    const map = canvasMap(width,height);
    const silhouette = canvasMap(width,height);
    const g = map.image.getContext('2d');
    loadArt(url, image => {
      if (key === 'station') {
        // Контур самой G-UX71 на исходном листе 1280×853.
        g.translate(-254,-24);
        g.clip(new Path2D('M590 32H616L943 395V427L617 754H588L263 427V395Z'));
        g.filter = 'brightness(175%)';
      }
      g.drawImage(image,0,0);
      const ink = silhouette.image.getContext('2d');
      ink.drawImage(map.image,0,0);
      ink.globalCompositeOperation = 'source-in';
      ink.fillStyle = '#fff';
      ink.fillRect(0,0,width,height);
      silhouette.needsUpdate = true;
      map.needsUpdate = true;
    });
    item.ratio = height/width;
    item.face = sheet(pivot,map,5);
    item.face.userData.body = body;
    item.face.userData.hitArt = uv => {
      if (!uv) return false;
      const x = Math.min(width-1,Math.floor(uv.x*width));
      const y = Math.min(height-1,Math.floor((1-uv.y)*height));
      return g.getImageData(x,y,1,1).data[3] > 32;
    };
    pickables.push(item.face);
    item.shadow = sheet(pivot,silhouette,3,0x152941);
    item.edge = sheet(pivot,silhouette,4,0xa0e0ff);
    return item;
  }
  const phenom = showDemoPhenom
    ? addArt('ship','Феном','assets/ships/phenom_2d_hd.webp',1024,309, lab ? null : phenomMarker)
    : null;
  if (lab) addArt('station','Гигаструктура G-UX71','../images/gxexp.jpg',700,740);

  function setStyle(subject) {
    for (const item of items) {
      item.group.visible = item.key === subject;
      // Raycaster обходит и невидимые родительские группы.
      item.face.layers.set(item.group.visible ? 0 : 1);
    }
  }
  if (lab) setStyle('points');

  function update(camera,height) {
    const focal = height * camera.projectionMatrix.elements[5] / 2;
    for (const item of items) {
      const {group,pivot,foot,pole,key} = item;
      if (!group.visible) continue;
      offset.subVectors(camera.position,group.position);
      const d = Math.max(.01,offset.length());
      const dir = THREE.MathUtils.clamp(offset.y/(d*.08),-1,1);
      const sign = dir < 0 ? -1 : 1;
      const elevation = Math.abs(offset.y)/d;
      const side = 1-smooth(elevation,.38,.94);
      const near = smooth(2.35*focal/d,44,74);
      const stand = near*side;
      const baseSize = 2.35*(item.scale ?? 1);
      const size = Math.min(baseSize*1.1, THREE.MathUtils.clamp(baseSize*focal/d,48,136)*d/focal);
      upright.setFromAxisAngle(axis,Math.atan2(offset.x,offset.z));
      pivot.quaternion.copy(camera.quaternion);
      let lift, lineHeight;
      if (key === 'points') {
        pivot.quaternion.slerp(upright,stand);
        pivot.scale.setScalar(size);
        item.target.material.opacity = 1-stand;
        item.border.material.opacity = stand;
        lift = size*.78*stand;
        lineHeight = lift - size*.46;
      } else {
        const baseW = (key === 'ship' ? 8.6 : 5.7)*(item.scale ?? 1);
        const w = THREE.MathUtils.clamp(62*d/focal,baseW,baseW*1.1);
        const h = w*item.ratio;
        pivot.scale.set(w,h,1);
        // 02 → 03. Вблизи рисунок параллелен экрану, глубину даёт только кант.
        const flat = (1-near)*side;
        pivot.rotateX(-.36*flat*sign);
        item.shadow.position.set(0,-.012*side*sign,-.04*side);
        item.edge.position.set(0,0,-.015*side);
        item.edge.scale.set(1+.008*side,1+.015*side,1);
        item.shadow.material.opacity = side*.65;
        item.edge.material.opacity = side*.8;
        lift = (h*.5 + 1.15)*stand;
        // В центре силуэта Фенома корпус уже колец, тянем линию от его края к точке.
        lineHeight = lift - h*(key === 'ship' ? .16 : .47);
      }
      pivot.position.y = dir*lift;
      // Точка на плоскости орбит. Пунктир идёт от края арта к точке (сверху вниз или снизу вверх).
      const pixels = focal/d;
      if (item.lazyImage && !item._imgStarted && pixels * baseSize >= 18) {
        item.loadImage();
      }
      const opacity = smooth(lineHeight*Math.abs(dir)*pixels,0,9);
      foot.visible = pole.visible = opacity > 0;
      foot.material.opacity = opacity;
      pole.material.opacity = opacity*.94;
      foot.quaternion.copy(camera.quaternion);
      foot.scale.setScalar(3.4/pixels);
      pole.scale.y = dir*Math.max(0,lineHeight);
      pole.material.scale = Math.abs(pole.scale.y)*pixels;
    }
  }
  return {setStyle,update,phenom,worldItems};
}

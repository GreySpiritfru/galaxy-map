import * as THREE from '../js/vendor/three/three.module.min.js?v=1';

const samples = [
  ['Бездна', '#c398ff', '../images/markers/bezdna.webp'],
  ['Корпорация Картограф', '#7fe0ff', '../images/nodes/korporatsiya-kartograf-marker.jpg?v=1790454931'],
  ['Переворот на Феноме', '#ffc069', '../images/markers/from-ashes.webp'],
];

export function createMarkers(scene, textures, pickables) {
  const plane = new THREE.PlaneGeometry();
  const ring = new THREE.RingGeometry(.39,.48,48);
  const stem = new THREE.CylinderGeometry(.025,.045,1,8);
  const offset = new THREE.Vector3();
  const upright = new THREE.Quaternion();
  const axis = new THREE.Vector3(0,1,0);
  const smooth = THREE.MathUtils.smoothstep;
  const items = [];
  let subject = 'points', style = 'projection';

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

  function makeItem(key,name,note,x,color) {
    const group = new THREE.Group();
    group.position.set(x,0,44);
    scene.add(group);
    const mat = new THREE.MeshBasicMaterial({color, side:THREE.DoubleSide, transparent:true, depthWrite:false});
    const foot = new THREE.Mesh(ring,mat);
    foot.rotation.x = -Math.PI/2;
    const pole = new THREE.Mesh(stem,mat);
    const pivot = new THREE.Group();
    group.add(foot,pole,pivot);
    const body = { name, note, x, y:44, marker:true, art:key !== 'points' };
    const item = {key,group,foot,pole,pivot,body};
    items.push(item);
    return item;
  }

  for (const [i,[name,color,url]] of samples.entries()) {
    const item = makeItem('points',name,'Метка карты',22 + 4*i,color);
    const {pivot,body} = item;
    const photo = canvasMap(256,256);
    const g = photo.image.getContext('2d');
    const image = new Image();
    image.onload = () => {
      const n = Math.min(image.width,image.height);
      g.beginPath();
      g.roundRect(34,34,188,188,28);
      g.clip();
      g.filter = i === 0 ? 'brightness(175%)' : 'none';
      g.drawImage(image,(image.width-n)/2,(image.height-n)/2,n,n,34,34,188,188);
      photo.needsUpdate = true;
    };
    image.src = url;
    item.face = sheet(pivot,photo,5);
    item.face.userData.body = body;
    pickables.push(item.face);
    function frame(path) {
      const map = canvasMap(256,256);
      const ctx = map.image.getContext('2d');
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const [ink,width] of [['#091224',17],[color,8]]) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = width;
        ctx.stroke(new Path2D(path));
      }
      return sheet(pivot,map,6);
    }
    item.target = frame('M68 22H22V68 M188 22H234V68 M22 188V234H68 M234 188V234H188');
    item.border = frame('M128 8L234 54V200L128 248L22 200V54Z');
  }

  // Две прозрачные плоскости позади рисунка образуют кромку и глубину.
  function addArt(key,name,url,width,height) {
    const item = makeItem(key,name,'Двумерный арт',26,0xaadfff);
    const {pivot,body} = item;
    const map = canvasMap(width,height);
    const silhouette = canvasMap(width,height);
    const g = map.image.getContext('2d');
    const image = new Image();
    image.onload = () => {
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
    };
    image.src = url;
    item.ratio = height/width;
    item.face = sheet(pivot,map,5);
    item.face.userData.body = body;
    item.face.userData.hitArt = uv => {
      const x = Math.min(width-1,Math.floor(uv.x*width));
      const y = Math.min(height-1,Math.floor((1-uv.y)*height));
      return g.getImageData(x,y,1,1).data[3] > 32;
    };
    pickables.push(item.face);
    item.shadow = sheet(pivot,silhouette,3,0x152941);
    item.edge = sheet(pivot,silhouette,4,0xa0e0ff);
  }
  addArt('ship','Феном','./assets/ships/phenom_2d_hd.webp',1024,309);
  addArt('station','Гигаструктура G-UX71','../images/gxexp.jpg',700,740);

  function setStyle(mode) {
    if (mode === 'layers' || mode === 'projection') style = mode;
    else subject = mode;
    for (const item of items) {
      item.group.visible = item.key === subject;
      // Raycaster обходит и невидимые родительские группы.
      item.face.layers.set(item.group.visible ? 0 : 1);
    }
  }
  setStyle(subject);

  function update(camera,height) {
    const focal = height * camera.projectionMatrix.elements[5] / 2;
    for (const item of items) {
      const {group,pivot,foot,pole,key} = item;
      if (!group.visible) continue;
      offset.subVectors(camera.position,group.position);
      const d = Math.max(.01,offset.length());
      const elevation = Math.abs(offset.y)/d;
      const side = 1-smooth(elevation,.38,.94);
      const near = smooth(2.35*focal/d,44,74);
      const stand = near*side;
      const size = THREE.MathUtils.clamp(2.35*focal/d,48,136)*d/focal;
      upright.setFromAxisAngle(axis,Math.atan2(offset.x,offset.z));
      pivot.quaternion.copy(camera.quaternion);
      let lift, base;
      if (key === 'points') {
        pivot.quaternion.slerp(upright,stand);
        pivot.scale.setScalar(size);
        item.target.material.opacity = 1-stand;
        item.border.material.opacity = stand;
        lift = size*.78*stand;
        base = size*.48;
      } else {
        const layers = style === 'layers';
        const w = Math.max(key === 'ship' ? 8.6 : 5.7,62*d/focal);
        const h = w*item.ratio;
        pivot.scale.set(w,h,1);
        if (layers) pivot.quaternion.slerp(upright,.88*stand);
        else pivot.rotateX(-.76*side*(.6+.4*near));
        const depth = layers ? .55*stand : .12*side;
        item.shadow.position.set(0,layers ? .025*stand : -.08*side,-depth);
        item.edge.position.set(0,layers ? .012*stand : 0,-depth*.45);
        item.edge.scale.set(1+.023*side,1+.04*side,1);
        item.shadow.material.opacity = side*.92;
        item.edge.material.opacity = (layers ? stand : side)*.9;
        lift = layers ? (h*.5+.62)*stand : h*.17*side;
        base = 1.65;
      }
      pivot.position.y = lift;
      const support = key === 'points' || style === 'layers' ? stand : 0;
      foot.visible = pole.visible = support > .005;
      foot.material.opacity = Math.min(.9,support*2);
      foot.scale.setScalar(base);
      pole.scale.set(base,lift,base);
      pole.position.y = lift/2;
    }
  }
  return {setStyle,update};
}

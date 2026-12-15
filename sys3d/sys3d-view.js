import * as THREE from '../js/vendor/three/three.module.min.js?v=1';
import { OrbitControls } from '../js/vendor/three/OrbitControls.js?v=1';

const DEFAULT_CAM_POS = [0, 310, 410];
const ORBIT_SEGMENTS = 128;

function bodyRadius(body) {
  const base = Math.sqrt(Math.max(1, body.size || 10));
  if (body.isStar) return base * 1.45;
  if (body.isMoon) return Math.max(1.1, base * 0.72);
  if (body.planetClass && body.planetClass.includes('asteroid')) return Math.max(1.2, base * 0.68);
  return base * 0.98;
}

function makeDustTexture() {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.45, 'rgba(220, 230, 245, 0.75)');
  g.addColorStop(1.0, 'rgba(200, 220, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createStarMaterial(colors) {
  const [hot, mid, cool] = colors || ['#fff8dc', '#ffc145', '#d95b16'];
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColorHot: { value: new THREE.Color(hot) },
      uColorMid: { value: new THREE.Color(mid) },
      uColorCool: { value: new THREE.Color(cool) },
    },
    vertexShader: `
      varying vec3 vPos;
      varying vec3 vViewN;
      varying vec3 vViewDir;
      void main() {
        vPos = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewN = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      uniform vec3 uColorHot;
      uniform vec3 uColorMid;
      uniform vec3 uColorCool;
      varying vec3 vPos;
      varying vec3 vViewN;
      varying vec3 vViewDir;

      // Гладкий бесшовный 3D gyroid-шум без кубической решётки (не даёт полос на mediump GPU)
      float gyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      float plasmaField(vec3 p, float t) {
        vec3 q = p * 5.4 + vec3(0.0, t * 0.14, 0.0);
        q += 0.42 * vec3(
          gyroid(q * 0.9 + vec3(t * 0.11, -t * 0.08, 0.0)),
          gyroid(q * 0.9 + vec3(0.0, t * 0.10, -t * 0.12)),
          gyroid(q * 0.9 + vec3(-t * 0.09, 0.0, t * 0.13))
        );
        float a = gyroid(q);
        float b = gyroid(q * 2.15 - vec3(t * 0.18, -t * 0.12, t * 0.10)) * 0.5;
        float c = gyroid(q * 4.30 + vec3(t * 0.22, t * 0.15, -t * 0.16)) * 0.25;
        return clamp((a + b + c) * 0.22 + 0.5, 0.0, 1.0);
      }

      void main() {
        float plasma = plasmaField(vPos, uTime);
        vec3 col = mix(uColorCool, uColorMid, smoothstep(0.24, 0.60, plasma));
        col = mix(col, uColorHot, smoothstep(0.58, 0.90, plasma));

        float ndotv = clamp(dot(normalize(vViewN), normalize(vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - ndotv, 2.4);
        col = mix(col, uColorHot * 1.22, rim * 0.62);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createAtmosphereMaterial(colorHex, intensity = 0.65) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uIntensity: { value: intensity },
    },
    vertexShader: `
      varying vec3 vViewN;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewN = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vViewN;
      varying vec3 vViewDir;
      void main() {
        float ndotv = clamp(dot(normalize(vViewN), normalize(vViewDir)), 0.0, 1.0);
        float edgeFade = smoothstep(0.0, 0.42, ndotv);
        float rim = pow(1.0 - ndotv, 2.2) * edgeFade;
        float alpha = clamp(rim * uIntensity * 1.45, 0.0, 0.85);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function makeStarfield(dustTex, count = 1200) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const palette = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#cfe4ff'),
    new THREE.Color('#ffe8be'),
    new THREE.Color('#ffd3a8'),
  ];
  let seed = 424242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const r = 1750 + rand() * 350;
    pos[i * 3] = s * Math.cos(phi) * r;
    pos[i * 3 + 1] = u * r;
    pos[i * 3 + 2] = s * Math.sin(phi) * r;
    const c = palette[Math.floor(rand() * palette.length)];
    const br = 0.55 + rand() * 0.45;
    col[i * 3] = c.r * br;
    col[i * 3 + 1] = c.g * br;
    col[i * 3 + 2] = c.b * br;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size: 7.5,
    map: dustTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    alphaTest: 0.04,
    depthWrite: false,
    sizeAttenuation: true,
  });
  return { geo, mat };
}

function makeCoronaTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 6, 128, 128, 128);
  g.addColorStop(0.0, 'rgba(255, 250, 210, 1.0)');
  g.addColorStop(0.18, 'rgba(255, 215, 100, 0.85)');
  g.addColorStop(0.45, 'rgba(255, 155, 40, 0.30)');
  g.addColorStop(1.0, 'rgba(255, 120, 10, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeOrbitGeometry(radius, segments = ORBIT_SEGMENTS) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

function makeRadialRingGeometry(innerR, outerR, thetaSegs = 64) {
  const geo = new THREE.RingGeometry(innerR, outerR, thetaSegs, 1);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const v3 = new THREE.Vector3();
  const span = Math.max(0.001, outerR - innerR);
  for (let i = 0; i < pos.count; i++) {
    v3.fromBufferAttribute(pos, i);
    const r = Math.hypot(v3.x, v3.y);
    const t = Math.max(0, Math.min(1, (r - innerR) / span));
    uv.setXY(i, 0.5, t);
  }
  return geo;
}

function makeBeltPoints(radius, width, count = 420) {
  const pos = new Float32Array(count * 3);
  let seed = Math.round(radius * 137) + 17;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const r = radius + (rand() - 0.5) * width;
    const y = (rand() - 0.5) * 3.5;
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = Math.sin(a) * r;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return geo;
}

/**
 * Создаёт 3D-сцену звёздной системы в контейнере и возвращает контроллер управления.
 */
export function createSystem3DView(container, systemData, options = {}) {
  const assetBase = options.assetBase || './';
  let dprCap = options.dprCap || 1.5;
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : () => {};
  const onContextLost = typeof options.onContextLost === 'function' ? options.onContextLost : () => {};

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));

  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';
  canvas.style.userSelect = 'none';
  canvas.style.webkitUserSelect = 'none';
  container.appendChild(canvas);

  // HTML-слой подписей
  const labelsLayer = document.createElement('div');
  labelsLayer.className = 'sys3d-labels';
  container.appendChild(labelsLayer);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
  camera.position.set(...DEFAULT_CAM_POS);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 12;
  controls.maxDistance = 1400;
  controls.minPolarAngle = 0.03;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.screenSpacePanning = false;

  // Освещение: звезда в центре (decay=0 — без физического затухания до дальних планет) + мягкая подсветка тёмных сторон
  scene.add(new THREE.AmbientLight(0x9fb5d6, 1.15));
  scene.add(new THREE.HemisphereLight(0xc2d8ff, 0x2c344d, 0.55));
  const starLight = new THREE.PointLight(0xfff1cf, 4.2, 0, 0);
  starLight.position.set(0, 0, 0);
  scene.add(starLight);

  // Ресурсы для последующего dispose()
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const textureCache = new Map();
  let pendingLoads = 0;

  const texLoader = new THREE.TextureLoader();
  function loadCachedTexture(relUrl, srgb = true) {
    const fullUrl = assetBase + relUrl;
    if (textureCache.has(fullUrl)) return textureCache.get(fullUrl);
    pendingLoads++;
    const tex = texLoader.load(
      fullUrl,
      () => {
        pendingLoads = Math.max(0, pendingLoads - 1);
      },
      undefined,
      () => {
        pendingLoads = Math.max(0, pendingLoads - 1);
      }
    );
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    textureCache.set(fullUrl, tex);
    textures.add(tex);
    return tex;
  }

  // Скайбокс (порядок Three.js CubeTextureLoader: px, nx, py, ny, pz, nz)
  if (systemData.skybox) {
    const sb = systemData.skybox;
    const cubeLoader = new THREE.CubeTextureLoader();
    const cubeTex = cubeLoader.load([
      assetBase + sb.px,
      assetBase + sb.nx,
      assetBase + sb.py,
      assetBase + sb.ny,
      assetBase + sb.pz,
      assetBase + sb.nz,
    ]);
    cubeTex.colorSpace = THREE.SRGBColorSpace;
    scene.background = cubeTex;
    textures.add(cubeTex);
  } else {
    scene.background = new THREE.Color(0x05070e);
  }

  const sharedSphere = new THREE.SphereGeometry(1, 32, 24);
  geometries.add(sharedSphere);

  const bodyById = new Map();
  for (const b of systemData.bodies || []) bodyById.set(b.id, b);

  // Единая круглая пылинка для поясов астероидов и дальнего звёздного поля
  const dustTex = makeDustTexture();
  textures.add(dustTex);
  const starfield = makeStarfield(dustTex, 1200);
  geometries.add(starfield.geo);
  materials.add(starfield.mat);
  scene.add(new THREE.Points(starfield.geo, starfield.mat));

  // Пояса астероидов (мягкие круглые пылинки без квадратных спрайтов)
  const belts = systemData.belts || [];
  if (belts.length) {
    for (const belt of belts) {
      const bGeo = makeBeltPoints(belt.radius, belt.width || 16, 420);
      const bMat = new THREE.PointsMaterial({
        color: 0xb0c4de,
        map: dustTex,
        size: 2.3,
        sizeAttenuation: true,
        transparent: true,
        alphaTest: 0.04,
        opacity: 0.72,
        depthWrite: false,
      });
      geometries.add(bGeo);
      materials.add(bMat);
      scene.add(new THREE.Points(bGeo, bMat));
    }
  }

  const pickables = [];
  const animated = [];
  const starShaders = [];
  const starFlares = [];
  const labelItems = [];
  const orbitCache = new Set();

  for (const b of systemData.bodies || []) {
    const r = bodyRadius(b);
    const px = b.x;
    const pz = b.y;

    // Орбита вокруг звезды или родителя
    if (b.orbit > 0 && !b.isStar) {
      let cx = 0;
      let cz = 0;
      if (b.isMoon && b.moonOf != null && bodyById.has(b.moonOf)) {
        const parent = bodyById.get(b.moonOf);
        cx = parent.x;
        cz = parent.y;
      }
      const key = `${cx.toFixed(2)}:${cz.toFixed(2)}:${b.orbit.toFixed(2)}`;
      if (!orbitCache.has(key)) {
        orbitCache.add(key);
        const oGeo = makeOrbitGeometry(b.orbit);
        const oMat = new THREE.LineBasicMaterial({
          color: b.isMoon ? 0x6f87a6 : 0x7b96b8,
          transparent: true,
          opacity: b.isMoon ? 0.22 : 0.34,
          depthWrite: false,
        });
        geometries.add(oGeo);
        materials.add(oMat);
        const loop = new THREE.LineLoop(oGeo, oMat);
        loop.position.set(cx, 0, cz);
        scene.add(loop);
      }
    }

    const group = new THREE.Group();
    group.position.set(px, 0, pz);
    scene.add(group);

    const tex = b.texture ? loadCachedTexture(b.texture, true) : null;
    const normTex = b.normalMap ? loadCachedTexture(b.normalMap, false) : null;
    let mat;
    if (b.isStar) {
      mat = createStarMaterial(b.starColors);
      starShaders.push(mat);
    } else {
      const stdOpts = {
        map: tex,
        roughness: 0.86,
        metalness: 0.04,
      };
      if (normTex) {
        stdOpts.normalMap = normTex;
        stdOpts.normalScale = new THREE.Vector2(0.55, 0.55);
      }
      mat = new THREE.MeshStandardMaterial(stdOpts);
    }
    materials.add(mat);

    const mesh = new THREE.Mesh(sharedSphere, mat);
    mesh.scale.setScalar(r);
    mesh.userData.body = b;
    group.add(mesh);
    pickables.push(mesh);
    animated.push({ mesh, speed: b.isStar ? 0.015 : 0.04 });

    if (b.isStar) {
      const coronaTex = makeCoronaTexture();
      textures.add(coronaTex);
      const spMat = new THREE.SpriteMaterial({
        map: coronaTex,
        color: 0xffd27a,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      materials.add(spMat);
      const sprite = new THREE.Sprite(spMat);
      sprite.scale.setScalar(r * 5.2);
      group.add(sprite);

      if (systemData.starFlare) {
        const flareTex = loadCachedTexture(systemData.starFlare, true);
        const flareConfigs = [
          { scale: 3.1, speed: 0.09, phase: 0.0, op: 0.42 },
          { scale: 3.5, speed: -0.07, phase: 2.1, op: 0.34 },
          { scale: 2.8, speed: 0.05, phase: 4.2, op: 0.30 },
        ];
        for (const fc of flareConfigs) {
          const flMat = new THREE.SpriteMaterial({
            map: flareTex,
            color: 0xffc866,
            transparent: true,
            opacity: fc.op,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            rotation: fc.phase,
          });
          materials.add(flMat);
          const flSprite = new THREE.Sprite(flMat);
          flSprite.scale.setScalar(r * fc.scale);
          group.add(flSprite);
          starFlares.push({ sprite: flSprite, mat: flMat, baseScale: r * fc.scale, baseOp: fc.op, speed: fc.speed, phase: fc.phase });
        }
      }
    }

    if (b.atmosphere && b.atmosphere.color) {
      const atmMat = createAtmosphereMaterial(b.atmosphere.color, b.atmosphere.intensity ?? 0.65);
      materials.add(atmMat);
      const atmMesh = new THREE.Mesh(sharedSphere, atmMat);
      atmMesh.scale.setScalar(r * 1.065);
      group.add(atmMesh);
    }

    if (b.clouds && b.clouds.map) {
      const cTex = loadCachedTexture(b.clouds.map, true);
      const cMat = new THREE.MeshStandardMaterial({
        map: cTex,
        transparent: true,
        opacity: b.clouds.opacity ?? 0.65,
        roughness: 0.9,
        depthWrite: false,
      });
      materials.add(cMat);
      const cMesh = new THREE.Mesh(sharedSphere, cMat);
      cMesh.scale.setScalar(r * 1.028);
      group.add(cMesh);
      animated.push({ mesh: cMesh, speed: 0.04 + (b.clouds.speed || 0.04) });
    }

    if (b.hasRing && b.ringTexture) {
      const rTex = loadCachedTexture(b.ringTexture, true);
      const rGeo = makeRadialRingGeometry(r * 1.35, r * 2.45, 72);
      const rMat = new THREE.MeshStandardMaterial({
        map: rTex,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        roughness: 0.85,
        depthWrite: false,
      });
      geometries.add(rGeo);
      materials.add(rMat);
      const ringMesh = new THREE.Mesh(rGeo, rMat);
      ringMesh.rotation.x = -Math.PI / 2 + 0.34;
      ringMesh.rotation.y = 0.25;
      group.add(ringMesh);
    }

    // HTML-подпись
    const el = document.createElement('div');
    el.className = 'sys3d-label' + (b.isMoon ? ' is-moon' : '') + (b.isStar ? ' is-star' : '');
    el.textContent = b.name;
    labelsLayer.appendChild(el);
    labelItems.push({ body: b, group, radius: r, el });
  }

  // Плавный перелёт камеры
  let tween = null;
  function flyTo(camPos, targetPos, durationMs = 520) {
    tween = {
      startTime: performance.now(),
      duration: durationMs,
      fromCam: camera.position.clone(),
      toCam: new THREE.Vector3(...camPos),
      fromTarget: controls.target.clone(),
      toTarget: new THREE.Vector3(...targetPos),
    };
  }

  function defaultCamPos() {
    const aspect = viewW > 0 && viewH > 0 ? viewW / viewH : 1.6;
    const k = aspect < 1 ? Math.min(1.85, 1.08 / Math.max(0.45, aspect)) : 1;
    return [DEFAULT_CAM_POS[0], DEFAULT_CAM_POS[1] * k, DEFAULT_CAM_POS[2] * k];
  }

  function resetView() {
    flyTo(defaultCamPos(), [0, 0, 0], 520);
  }

  function focusBody(idOrBody) {
    const b = typeof idOrBody === 'object' ? idOrBody : bodyById.get(idOrBody);
    if (!b) return;
    const r = bodyRadius(b);
    const dist = Math.max(22, r * 5.2);
    flyTo([b.x, dist * 0.58, b.y + dist * 0.82], [b.x, 0, b.y], 520);
  }

  // Отменяем перелёт при ручном вводе
  const onControlStart = () => {
    tween = null;
  };
  controls.addEventListener('start', onControlStart);

  // Обработка тапа / двойного тапа (с порогом TAP_SLOP и защитой от ghost-click)
  const raycaster = new THREE.Raycaster();
  const pointerDownPos = new Map();
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let suppressClickUntil = 0;

  function pickBodyAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const hits = raycaster.intersectObjects(pickables, false);
    if (hits.length > 0) return hits[0].object.userData.body;

    // Помощь пальцу на мелких планетах и лунах: ближайший центр в радиусе 24 px
    let best = null;
    let bestDist = 24;
    const proj = new THREE.Vector3();
    for (const item of labelItems) {
      proj.copy(item.group.position).project(camera);
      if (proj.z > 1) continue;
      const sx = rect.left + (proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-proj.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d < bestDist) {
        bestDist = d;
        best = item.body;
      }
    }
    return best;
  }

  const onPointerDown = (e) => {
    if (e.isPrimary) {
      pointerDownPos.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    }
  };

  const onPointerUp = (e) => {
    const start = pointerDownPos.get(e.pointerId);
    pointerDownPos.delete(e.pointerId);
    if (!start || !e.isPrimary) return;
    const slop = start.type === 'mouse' ? 4 : 10;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > slop) return;

    suppressClickUntil = performance.now() + 450;
    const hit = pickBodyAt(e.clientX, e.clientY);
    if (hit) {
      focusBody(hit);
      onSelect(hit);
      lastTapTime = 0;
      return;
    }

    const now = performance.now();
    if (now - lastTapTime < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
      lastTapTime = 0;
      resetView();
    } else {
      lastTapTime = now;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
    }
  };

  const onClickCapture = (e) => {
    if (performance.now() < suppressClickUntil) {
      e.stopPropagation();
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  container.addEventListener('click', onClickCapture, true);

  // Ресайз через ResizeObserver с проверкой > 0
  let viewW = 0;
  let viewH = 0;
  let hasInitialFrame = false;
  function updateSize(w, h) {
    if (w <= 0 || h <= 0) return;
    viewW = w;
    viewH = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setSize(w, h, false);
    if (!hasInitialFrame) {
      hasInitialFrame = true;
      camera.position.set(...defaultCamPos());
      controls.update();
    }
  }
  const ro = new ResizeObserver((entries) => {
    for (const ent of entries) {
      updateSize(Math.round(ent.contentRect.width), Math.round(ent.contentRect.height));
    }
  });
  ro.observe(container);
  updateSize(container.clientWidth, container.clientHeight);

  // Телеметрия FPS и lifecycle
  let disposed = false;
  let paused = false;
  let rafId = 0;
  const bootTime = performance.now();
  let lastFrameTs = bootTime;
  const frameDurations = [];

  function syncLabels() {
    if (!viewW || !viewH) return;
    const camDist = camera.position.distanceTo(controls.target);
    const v = new THREE.Vector3();
    for (const item of labelItems) {
      if (item.body.isMoon && camDist > 165) {
        item.el.style.display = 'none';
        continue;
      }
      v.copy(item.group.position);
      v.y += item.radius * 1.18 + 1.5;
      v.project(camera);
      if (v.z > 1 || v.z < -1) {
        item.el.style.display = 'none';
        continue;
      }
      const x = (v.x * 0.5 + 0.5) * viewW;
      const y = (-v.y * 0.5 + 0.5) * viewH;
      item.el.style.display = 'block';
      item.el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  }

  function tick(now) {
    if (disposed) return;
    if (paused || document.hidden) {
      rafId = 0;
      return;
    }
    const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
    const dtMs = now - lastFrameTs;
    lastFrameTs = now;
    if (dtMs > 0 && dtMs < 250) {
      frameDurations.push(dtMs);
      if (frameDurations.length > 90) frameDurations.shift();
    }

    if (tween) {
      const p = Math.min(1, (now - tween.startTime) / tween.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      camera.position.lerpVectors(tween.fromCam, tween.toCam, ease);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, ease);
      if (p >= 1) tween = null;
    }

    const tSec = ((now - bootTime) * 0.001) % 628.3185;
    for (const sm of starShaders) {
      sm.uniforms.uTime.value = tSec;
    }
    for (const fl of starFlares) {
      fl.mat.rotation += fl.speed * dt;
      const pulse = 1.0 + 0.06 * Math.sin(tSec * 1.1 + fl.phase);
      fl.sprite.scale.setScalar(fl.baseScale * pulse);
      fl.mat.opacity = fl.baseOp * (0.84 + 0.16 * Math.sin(tSec * 1.4 + fl.phase));
    }
    for (const a of animated) {
      a.mesh.rotation.y += a.speed * dt;
    }

    controls.update();
    renderer.render(scene, camera);
    syncLabels();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (!disposed && !paused && !document.hidden && !rafId) {
      lastFrameTs = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  const onVisibility = () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      startLoop();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  const onCtxLost = (e) => {
    e.preventDefault();
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    onContextLost();
  };
  const onCtxRestored = () => {
    startLoop();
  };
  canvas.addEventListener('webglcontextlost', onCtxLost);
  canvas.addEventListener('webglcontextrestored', onCtxRestored);

  startLoop();

  function getStats() {
    const sorted = [...frameDurations].sort((a, b) => a - b);
    const n = sorted.length;
    const medMs = n ? sorted[Math.floor(n * 0.5)] : 16.7;
    const p90Ms = n ? sorted[Math.floor(n * 0.9)] : 16.7;
    return {
      fpsMed: Math.round(1000 / Math.max(1, medMs)),
      fpsP90: Math.round(1000 / Math.max(1, p90Ms)),
      medMs: Number(medMs.toFixed(1)),
      p90Ms: Number(p90Ms.toFixed(1)),
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      pendingLoads,
      dpr: renderer.getPixelRatio(),
    };
  }

  function setDprCap(nextCap) {
    dprCap = nextCap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    if (viewW > 0 && viewH > 0) renderer.setSize(viewW, viewH, false);
  }

  function setTopDownView() {
    flyTo([0, 950, 0.1], [0, 0, 0], 350);
  }

  function dispose() {
    if (disposed) return null;
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;

    ro.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    controls.removeEventListener('start', onControlStart);
    controls.dispose();

    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('webglcontextlost', onCtxLost);
    canvas.removeEventListener('webglcontextrestored', onCtxRestored);
    container.removeEventListener('click', onClickCapture, true);

    scene.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    scene.background = null;
    scene.clear();

    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    geometries.clear();
    materials.clear();
    textures.clear();
    textureCache.clear();

    const memAfter = {
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    };

    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    labelsLayer.remove();
    return memAfter;
  }

  return {
    dispose,
    resetView,
    focusBody,
    setTopDownView,
    setDprCap,
    setPaused(v) {
      paused = !!v;
      if (paused && rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!paused) {
        startLoop();
      }
    },
    getStats,
  };
}

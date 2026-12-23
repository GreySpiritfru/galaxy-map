import * as THREE from '../js/vendor/three/three.module.min.js?v=1';

const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
const SKY_FOV = 60;
const skyHalfHeight = Math.tan(THREE.MathUtils.degToRad(SKY_FOV / 2));
const vertexShader = `
  varying vec3 ray;
  uniform float skyScale;
  void main() {
    gl_Position = vec4(position.xy, 1., 1.);
    ray = vec3(skyScale*position.x/projectionMatrix[0][0], skyScale*position.y/projectionMatrix[1][1], -1.) * mat3(viewMatrix);
    ray.x = -ray.x;
  }
`;
const fragmentShader = `
  varying vec3 ray;
  uniform samplerCube preview;
  uniform sampler2D maps[6];
  uniform float weights[6];
  uniform float intensity;
  vec4 kernel(float t) {
    float u=t*t, v=u*t;
    return vec4(-.5*t+u-.5*v,1.-2.5*u+1.5*v,.5*t+2.*u-1.5*v,-.5*u+.5*v);
  }
  vec3 filtered(sampler2D tex,vec2 uv) {
    vec2 p=uv*2048.-.5,t=fract(p);
    vec4 wx=kernel(t.x),wy=kernel(t.y);
    vec3 c=vec3(0);
    for(int j=0;j<4;j++)for(int i=0;i<4;i++)
      c+=textureLod(tex,(floor(p)+vec2(i,j)-.5)/2048.,0.).rgb*wx[i]*wy[j];
    return max(c,vec3(0));
  }
  vec3 detail(vec3 d) {
    vec3 a=abs(d),n=d/max(max(a.x,a.y),a.z),lo=textureCube(preview,d).rgb;
    if(a.x>=max(a.y,a.z)){
      if(d.x>0.)return mix(lo,filtered(maps[0],.5+.5*vec2(-n.z,-n.y)),weights[0]);
      return mix(lo,filtered(maps[1],.5+.5*vec2(n.z,-n.y)),weights[1]);
    }
    if(a.y>=a.z){
      if(d.y>0.)return mix(lo,filtered(maps[2],.5+.5*vec2(n.x,n.z)),weights[2]);
      return mix(lo,filtered(maps[3],.5+.5*vec2(n.x,-n.z)),weights[3]);
    }
    if(d.z>0.)return mix(lo,filtered(maps[4],.5+.5*vec2(n.x,-n.y)),weights[4]);
    return mix(lo,filtered(maps[5],.5+.5*vec2(-n.x,-n.y)),weights[5]);
  }
  void main(){
    gl_FragColor=vec4(detail(ray)*intensity,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createSky(scene, preview, intensity) {
  const maps = Array(6).fill(null), weights = new Float32Array(6);
  const material = new THREE.ShaderMaterial({
    uniforms: { skyScale: { value: 1 }, preview: { value: preview }, maps: { value: maps },
      weights: { value: weights }, intensity: { value: intensity } },
    vertexShader, fragmentShader, depthWrite: false, depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10000;
  scene.add(mesh);
  const last = new THREE.Quaternion(), delta = new THREE.Quaternion(), future = new THREE.Quaternion();
  const ray = new THREE.Vector3(), velocity = new THREE.Vector3(), axis = new THREE.Vector3();
  let time = -Infinity;
  const wanted = new Set();
  const grid = [0, -1, 1, -.5, .5];
  function directions(camera, rotation, margin, limit) {
    const p = camera.projectionMatrix.elements;
    margin *= material.uniforms.skyScale.value;
    for (const x of grid) for (const y of grid) {
      if (wanted.size >= limit) return;
      ray.set(x * margin / p[0], y * margin / p[5], -1).applyQuaternion(rotation);
      const ax = Math.abs(ray.x), ay = Math.abs(ray.y), az = Math.abs(ray.z);
      wanted.add(ax >= Math.max(ay, az) ? (ray.x < 0 ? 0 : 1)
        : ay >= az ? (ray.y > 0 ? 2 : 3) : (ray.z > 0 ? 4 : 5));
    }
  }
  function predict(camera, now) {
    const dt = now - time, rot = camera.quaternion;
    // Keep the sky and its predictive face selection on the same vertical FOV.
    material.uniforms.skyScale.value = skyHalfHeight * camera.projectionMatrix.elements[5];
    wanted.clear();
    directions(camera, rot, 1, 6);
    directions(camera, rot, 1.32, 3);
    if (dt > 0 && dt < 100 && last.angleTo(rot) < .25) {
      delta.copy(last).invert().premultiply(rot);
      axis.set(delta.x, delta.y, delta.z).multiplyScalar((delta.w < 0 ? -2 : 2) / dt);
      velocity.lerp(axis, 1 - Math.exp(-dt / 50));
      const speed = velocity.length();
      if (speed > .00008) {
        future.setFromAxisAngle(axis.copy(velocity).normalize(), Math.min(.65, speed * 255)).multiply(rot);
        directions(camera, future, 1.1, 3);
      }
    } else velocity.setScalar(0);
    time = now;
    last.copy(rot);
    return wanted;
  }
  return { maps, weights, predict };
}

// A separate cache owns high-resolution layers. Shared maps stay alive until the
// last nearby body releases them. No existing WebGL texture changes dimensions.
export function createProgressive(renderer, scene, camera, skybox, preview, assetBase, version) {
  const sky = skybox && createSky(scene, preview, scene.backgroundIntensity);
  const bodies = [], cache = new Map(), wanted = new Map(), failed = new Set();
  const retryAfter = new Map();
  const point = new THREE.Vector3();
  const inverse = new THREE.Quaternion();
  const running = new Set();
  let closed = false;
  function register(state, uniforms) {
    const slots = uniforms.filter(u => u?.value?.userData?.detailPath).map(u => ({
      uniform: u, low: u.value, path: u.value.userData.detailPath,
    }));
    if (slots.length) bodies.push({ state, slots, near: false, seen: -Infinity });
  }
  function release(path, entry) {
    running.delete(entry);
    clearTimeout(entry.timer);
    entry.abort.abort();
    entry.tex?.dispose();
    entry.image?.close?.();
    cache.delete(path);
  }
  async function decode(path, low) {
    const abort = new AbortController();
    const entry = { path, abort, low, seen: performance.now() };
    cache.set(path, entry);
    running.add(entry);
    const retry = retryAfter.has(path);
    function fail() {
      if (cache.get(path) !== entry) return;
      release(path, entry);
      if (retry) failed.add(path);
      else retryAfter.set(path, performance.now() + 700);
    }
    // Bitmap decoding itself cannot be aborted. Free the slot even if it stalls.
    entry.timer = setTimeout(fail, 15000);
    try {
      const url = new URL(assetBase + path, document.baseURI);
      if (version) url.searchParams.set('v', version);
      const response = await fetch(url, { signal: abort.signal, cache: retry ? 'reload' : 'default' });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const blob = await response.blob();
      let image;
      try {
        image = await createImageBitmap(blob, { imageOrientation: low ? 'flipY' : 'none',
          colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      } catch {
        if (abort.signal.aborted) return;
        const src = URL.createObjectURL(blob);
        image = new Image();
        const cancel = () => {
          image.removeAttribute('src');
          URL.revokeObjectURL(src);
        };
        abort.signal.addEventListener('abort', cancel, { once: true });
        try {
          image.src = src;
          await image.decode();
        } finally {
          abort.signal.removeEventListener('abort', cancel);
          if (!abort.signal.aborted) URL.revokeObjectURL(src);
        }
      }
      if (closed || cache.get(path) !== entry || abort.signal.aborted) {
        image.close?.();
        throw Error('Cancelled');
      }
      entry.image = image;
      retryAfter.delete(path);
    } catch {
      fail();
    } finally { clearTimeout(entry.timer); running.delete(entry); }
  }
  function upload(entry, now) {
    const { image, low } = entry;
    const tex = new THREE.Texture(image);
    tex.flipY = !!low;
    tex.colorSpace = low ? low.colorSpace : THREE.SRGBColorSpace;
    if (low) {
      tex.wrapS = low.wrapS;
      tex.wrapT = low.wrapT;
      tex.anisotropy = low.anisotropy;
    } else {
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
    }
    tex.needsUpdate = true;
    renderer.initTexture(tex);
    entry.tex = tex;
    entry.start = now;
    image.close?.();
    entry.image = null;
  }
  function update(now, height, focus, ready, flying) {
    wanted.clear();
    const visible = sky?.predict(camera, now);
    const focal = height * camera.projectionMatrix.elements[5];
    inverse.copy(camera.quaternion).invert();
    const request = item => {
      for (const slot of item.slots) {
        if (slot.low.userData.loaded && !failed.has(slot.path)) wanted.set(slot.path, slot.low);
      }
    };
    for (const item of bodies) {
      const { state } = item;
      if (!state.body) {
        // A belt is an annulus. Use distance from its nearest edge, not its centre.
        const { x, y, z } = point.copy(camera.position).sub(state.group.position);
        const edge = Math.abs(Math.hypot(x, z) - state.orbit) - state.width * state.orbit / (2 * state.baseOrbit);
        if (Math.hypot(Math.max(0, edge), y) < 12) item.seen = now;
        item.near = now - item.seen < 500;
        continue;
      }
      point.copy(state.group.position).sub(camera.position).applyQuaternion(inverse);
      const radius = state.radius;
      const size = focal * radius / Math.max(.001, -point.z);
      const inFrame = point.z < 0 && Math.abs(point.x) <= -point.z / camera.projectionMatrix.elements[0] + radius &&
        Math.abs(point.y) <= -point.z / camera.projectionMatrix.elements[5] + radius;
      const threshold = state.body.planetClass === 'pc_city' ? 70 : 86;
      if ((flying && state === focus) || (inFrame && size >= (item.near ? threshold * .7 : threshold))) item.seen = now;
      item.near = now - item.seen < 500;
    }
    // Keep focus first after the flight, but respect zooming back out.
    if (focus) for (const item of bodies) if (item.near && item.state === focus) {
      request(item);
      // Free one slot for the selected body if both downloads are unrelated.
      if (running.size >= 2 && item.slots.some(s => wanted.has(s.path) &&
          !cache.has(s.path) && now >= (retryAfter.get(s.path) || 0)) &&
          ![...running].some(e => wanted.has(e.path))) {
        const other = running.values().next().value;
        release(other.path, other);
      }
    }
    if (sky) for (const i of visible) wanted.set(skybox[faces[i]], null);
    for (const item of bodies) if (item.near && item.state !== focus) request(item);
    let uploaded = false;
    for (const [path, low] of wanted) {
      const entry = cache.get(path);
      if (entry) {
        entry.seen = now;
        if (!uploaded && entry.image) { upload(entry, now); uploaded = true; }
      } else if ((ready || low) && running.size < 2 && !failed.has(path) && now >= (retryAfter.get(path) || 0)) {
        decode(path, low);
      }
    }
    for (const item of bodies) {
      for (const s of item.slots) {
        s.uniform.value = item.near ? (cache.get(s.path)?.tex ?? s.low) : s.low;
      }
    }
    for (const [path, entry] of cache) {
      if (wanted.has(path)) continue;
      if (!entry.low && now - entry.seen < 400 && visible.size < 3) continue;
      release(path, entry);
    }
    if (sky) for (let i = 0; i < 6; i++) {
      const e = cache.get(skybox[faces[i]]);
      sky.maps[i] = e?.tex || null;
      sky.weights[i] = e?.tex ? Math.min(1, (now - e.start) / 140) : 0;
    }
  }
  function reset() {
    for (const [path, entry] of cache) release(path, entry);
    failed.clear();
    retryAfter.clear();
    for (const item of bodies) for (const s of item.slots) s.uniform.value = s.low;
    if (sky) { sky.maps.fill(null); sky.weights.fill(0); }
  }
  function stats() {
    let pending = 0, skyFaces = 0, layers = 0;
    for (const path of wanted.keys()) if (!cache.get(path)?.tex && !failed.has(path)) pending++;
    for (const entry of cache.values()) if (entry.tex) entry.low ? layers++ : skyFaces++;
    return { pending, skyFaces, layers, failed: [...failed] };
  }
  function retry() { failed.clear(); retryAfter.clear(); }
  return { register, update, stats, reset, retry, dispose() { closed = true; reset(); } };
}

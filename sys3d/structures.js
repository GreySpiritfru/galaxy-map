import * as THREE from '../js/vendor/three/three.module.min.js?v=1';

const TAU = Math.PI * 2;

// Low-poly silhouettes based on the system references. One static batch per
// structure. Coordinates are relative to the radius of the host body.
export function makeStructure(kind, starPosition) {
  const pos = [], colors = [], lights = [];
  const point = new THREE.Vector3();
  const color = new THREE.Color();
  const box = new THREE.BoxGeometry();
  const rock = new THREE.IcosahedronGeometry(1, 0);
  const metal = 0x455564, dark = 0x202c38, silver = 0x8c999d, cyan = 0x68eaff;
  function part(geo, xyz, scale, rgb, glow = 0, rot = [0,0,0]) {
    const rotation = new THREE.Euler(...rot);
    const vertices = geo.attributes.position;
    color.setHex(rgb);
    for (let i = 0; i < (geo.index?.count ?? vertices.count); i++) {
      point.fromBufferAttribute(vertices, geo.index ? geo.index.getX(i) : i);
      point.set(point.x * scale[0], point.y * scale[1], point.z * scale[2]).applyEuler(rotation);
      pos.push(point.x + xyz[0], point.y + xyz[1], point.z + xyz[2]);
      colors.push(color.r, color.g, color.b);
      lights.push(glow);
    }
  }
  function tier(y, r1, r2, height, rgb, glow = 0, sides = 8) {
    const geo = new THREE.CylinderGeometry(r1, r2, height, sides);
    part(geo, [0,y,0], [1,1,1], rgb, glow);
    geo.dispose();
  }
  if (kind === 'pc_habitat') {
    tier(0.06, .46, .32, 1.14, dark);
    for (const [y,r,h] of [[-.62,.39,.17],[-.44,.36,.065],[.55,.50,.11],[.70,.57,.17],[.82,.42,.09]]) {
      tier(y, r, r*.98, h, metal);
      tier(y - h/2, r*.96, r*.96, .014, cyan, .6);
    }
    for (let i = 0; i < 8; ++i) {
      const a = i * TAU / 8;
      const at = (r,y) => [r*Math.sin(a), y, r*Math.cos(a)];
      part(box, at(.393,.07), [.086,1.08,.105], metal, 0, [.12,a,0,'YXZ']);
      part(box, at(.46,-.71), [.15,.1,.61], dark, 0, [0,a,0]);
      part(box, at(.68,-.72), [.2,.18,.23], metal, 0, [0,a,0]);
    }
    // Inset window strips and service panels sit between the eight ribs.
    for (let i=0; i<8; ++i) {
      const a = (i+.5) * TAU / 8;
      const at = (r,y) => [r*Math.sin(a),y,r*Math.cos(a)];
      const rot = [.12,a,0,'YXZ'];
      for (let j=0; j<4; ++j) {
        const y = -.29 + j*.216;
        part(box, at(.37+.12*y,y), [.20,.19,.04], j%2 ? 0x243241 : 0x293848, 0, rot);
        for (let w=-2; w<=2; ++w) {
          const [x,h,z] = at(.394+.12*y,y+.05);
          part(box,[x+.032*w*Math.cos(a),h,z-.032*w*Math.sin(a)], [.016,.013,.012],
            (i+j+w)%3 ? 0x91cfed : dark, (i+j+w)%3 ? .55 : 0, rot);
        }
      }
      part(box, at(.45,.745), [.18,.04,.16], dark, 0, [0,a,0]);
    }
    tier(.94,.12,.23,.17,metal);
    tier(1.13,.018,.024,.25,silver);
  } else if (kind === 'yggdrasil_orchid_3') {
    // Two staggered rows of hexagonal solar panels around the equator.
    const panel = new THREE.CylinderGeometry(1,1,1,6);
    for (let i = 0; i < 20; ++i) {
      for (let row = 0; row < 2; ++row) {
        const a = TAU * (i + row*.5) / 20;
        const radius = 1.33 + .44 * row;
        const at = z => [Math.cos(a)*radius, Math.sin(a)*radius, z];
        const rot = [Math.PI/2, 0, a, 'ZXY'];
        const r = radius * .158;
        part(panel, at(0), [r,.11,r], metal, 0, rot);
        part(panel, at(0), [r*.86,.13,r*.86], 0x7286bd, .24, rot);
        part(panel, at(0), [r*.74,.14,r*.74], i%3 ? 0x253358 : 0x354476, .21, rot);
      }
      const a = i * TAU / 20;
      part(box, [1.18*Math.cos(a),1.18*Math.sin(a),0], [.48,.07,.14], metal, 0, [0,0,a]);
    }
    panel.dispose();
    for (const r of [1.08,1.51]) {
      const torus = new THREE.TorusGeometry(r,.062,6,64);
      part(torus,[0,0,0],[1,1,1],metal);
      torus.dispose();
    }
  } else if (kind === 'macro_test_site_ruined') {
    tier(0,.026,.026,1.65,cyan,1.8);
    for (const sign of [-1,1]) {
      tier(.72*sign,.38,.38,.066,cyan,1.5,16);
      tier(.82*sign,.30-.11*sign,.30+.11*sign,.13,metal);
      tier(.65*sign,.22+.10*sign,.22-.10*sign,.10,dark);
    }
    for (let i=0; i<28; ++i) {
      const a = TAU*i/28;
      if (i%9 === 0) continue;
      part(box,[.81*Math.cos(a),0,.81*Math.sin(a)],[.18,.034,.05],i%4 ? silver : cyan,.33,[0,-a-Math.PI/2,0]);
    }
    for (let j=0; j<4; ++j) {
      const a = j*Math.PI/2;
      for (let i=-7; i<=7; ++i) {
        if (j === 1 && i > 0 && i < 6) continue;
        const t = i*.15, r = .82*Math.cos(t);
        part(box,[r*Math.cos(a),.8*Math.sin(t),r*Math.sin(a)],[.04,.13,.04],metal,0,[0,-a,t,'YXZ']);
      }
    }
  } else if (kind === 'pc_broken') {
    for (let i=0; i<48; ++i) {
      const a = i*2.39996, r = .28 + (i%13)*.045, t = .022 + (i%7)**2*.0025;
      part(rock,[.86+.44*Math.sin(i*17)**2,r*Math.cos(a),r*Math.sin(a)], [t,t*.76,t*1.6],
        i%6 ? 0x745741 : 0xab451a, i%6 ? 0 : .25, [i,a,i*.4]);
    }
  }
  box.dispose();
  rock.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('tint', new THREE.Float32BufferAttribute(colors,3));
  geo.setAttribute('glow', new THREE.Float32BufferAttribute(lights,1));
  geo.computeVertexNormals();
  const mat = new THREE.ShaderMaterial({
    uniforms: { uLight: { value: starPosition } },
    vertexShader: `
      attribute vec3 tint;
      attribute float glow;
      uniform vec3 uLight;
      varying vec4 vColor;
      void main() {
        vec4 p = modelMatrix * vec4(position,1.0);
        vec3 n = normalize(mat3(modelMatrix) * normal);
        float sun = max(0.0, dot(n, normalize(uLight - p.xyz)));
        float fill = 0.18 + 0.22 * max(0.0, n.y);
        vColor = vec4(tint * (fill + 1.25 * sun + glow), 1.0 - min(1.0, glow));
        gl_Position = projectionMatrix * viewMatrix * p;
      }
    `,
    fragmentShader: `
      varying vec4 vColor;
      void main() { gl_FragColor = vColor; }
    `,
  });
  return new THREE.Mesh(geo,mat);
}

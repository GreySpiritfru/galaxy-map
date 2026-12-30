import * as THREE from '../js/vendor/three/three.module.min.js?v=3';
import { OrbitControls } from '../js/vendor/three/OrbitControls.js?v=3';
import { createMarkers, phenomMarker } from './markers.js?v=70';
import { makeStructureFallback } from './structures.js?v=70';
import { createProgressive } from './progressive.js?v=70';

const SYSTEM_FOV = 30;
// В WebView удаление src при отмене удерживало Image и его служебные узлы.
// Локальный GIF 1×1 прерывает незавершённый запрос без ошибки и новой загрузки по сети.
const CANCEL_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
const ORBIT_SEGMENTS = 128;
const TAU = 2 * Math.PI;
const ORBIT_SPEED_SCALE = 0.6;
// Transparent overlays change scene colour without writing the inverse emission mask.
const preserveSceneAlpha = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
};
const addRGB = { ...preserveSceneAlpha, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
const addByOpacity = { ...addRGB, blendSrc: THREE.SrcAlphaFactor };
const blendByOpacity = { ...addByOpacity, blendDst: THREE.OneMinusSrcAlphaFactor };
const SOL_ORBITS = new Map([
  [25, [75, 64]], [40, [145, 82]], [60, [210, 102]], [85, [320, 126]],
  [115, [470, 168]], [160, [760, 235]], [215, [1150, 325]],
  [285, [1700, 430]], [370, [2350, 535]], [460, [2900, 630]],
]);
// Radius, axial tilt, and (for moons) orbital period and distance.
const SOL_BODIES = {
  NAME_Mercury: [0.90, 0.03], NAME_Venus: [1.92, 2.6], NAME_Earth: [2.0, 23.4],
  NAME_Mars: [1.22, 25.2], NAME_Jupiter: [12.5, 3.1], NAME_Saturn: [10.8, 26.7],
  NAME_Uranus: [5.4, 97.8], NAME_Neptune: [5.2, 28.3],
  NAME_134340_Pluto: [0.52, 57.5], NAME_1_Ceres: [0.36, 4.0],
  NAME_Io: [0.72, null, 24, 21.5], NAME_Europa: [0.64, null, 34, 26],
  NAME_Triton: [0.58, null, -42, 13.5], NAME_Ganymede: [0.98, null, 46, 31],
  NAME_Luna: [0.70, 6.7, 48, 11.5], NAME_Titan: [0.95, null, 52, 30.5],
  NAME_Callisto: [0.88, null, 62, 36.5],
};
// Uranus already spins retrograde relative to the orbital plane at 97.8°.
const NEGATIVE_LOCAL_SPIN = new Set(['NAME_Venus', 'NAME_134340_Pluto']);
const SOL_MOON_INCLINATIONS = {
  NAME_Luna: 5.14,
  NAME_Io: 0.04,
  NAME_Europa: 0.47,
  NAME_Ganymede: 0.20,
  NAME_Callisto: 0.19,
  NAME_Titan: 0.35,
  NAME_Triton: 23.1,
};

function isAsteroid(body) {
  return body.planetClass?.includes('asteroid') && !body.spherical;
}

function bodySeed(id) {
  let seed = 0;
  for (const char of String(id)) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  return ((Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function orbitOmega(orbit, isMoon) {
  if (orbit <= 0) return 0;
  return (TAU / (isMoon ? 48 * (orbit / 8) ** 1.2 : 210 * (orbit / 60) ** 1.5)) * ORBIT_SPEED_SCALE;
}

function planeTiltQuat(node, angleRad) {
  return new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(Math.sin(node), 0, Math.cos(node)),
    angleRad,
  );
}

function planetAxialTiltDeg(body, baseOrbit) {
  const u = bodySeed(`${body.id}:tilt`);
  if (body.planetClass === 'pc_molten' && baseOrbit < 55 && bodySeed(`${body.id}:tidal`) < 0.6) {
    return 0.8 + 6.2 * u;
  }
  if (u < 0.20) return 0.5 + (u / 0.20) * 5.5;
  if (u < 0.70) return 8.0 + ((u - 0.20) / 0.50) * 25.0;
  if (u < 0.90) return 35.0 + ((u - 0.70) / 0.20) * 29.0;
  return 78.0 + ((u - 0.90) / 0.10) * 50.0;
}

function rotateXZ(x, z, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: x * c + z * s, z: z * c - x * s };
}

/**
 * Пропорции Real Space: газовые гиганты заметно крупнее планет и лун (Сатурн ~6.9 > Титана),
 * чтобы кольца Сатурна заканчивались до орбиты Титана, а каменистые миры не перерастали гигантов.
 */
function bodyRadius(body) {
  const size = Math.max(1, body.size || 10);
  const es = body.entityScale || (body.isStar ? 20 : body.planetClass === 'pc_gas_giant' ? 14 : 11);
  if (body.isStar) {
    if (body.renderRadius > 0) return body.renderRadius;
    return (es / 20) * (7.5 + size * 0.14);
  }
  if (body.isMoon) {
    return Math.max(0.75, 0.34 + size * 0.108 + Math.max(0, size - 9) * 0.055);
  }
  if (isAsteroid(body)) {
    return Math.max(0.65, 0.35 + size * 0.08);
  }
  if (body.planetClass === 'pc_gas_giant') {
    return (es / 14) * (4.45 + Math.max(0, size - 18) * 0.144);
  }
  return (es / 11) * (0.55 + 0.25 * (size ** 0.80));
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

function fallbackBodyColor(body) {
  const rn = body.rawName || '';
  const pc = body.planetClass || '';
  if (rn === 'NAME_Uranus') return '#77bfc9';
  if (rn === 'NAME_Neptune') return '#3b66c4';
  if (rn === 'NAME_Earth' || pc === 'pc_continental' || pc === 'pc_ocean') return '#3b6ea5';
  if (rn === 'NAME_Saturn' || rn === 'NAME_Jupiter' || pc === 'pc_gas_giant') return '#c8b08a';
  if (rn === 'NAME_Mars' || pc === 'pc_arid') return '#b36846';
  if (rn === 'NAME_Venus' || rn === 'NAME_Titan' || pc === 'pc_toxic') return '#c4a668';
  if (pc === 'pc_frozen') return '#9fb4c8';
  return '#8c8a86';
}

function eclipseSetup(state, bodies) {
  const family = state.body.moonOf ?? state.body.id;
  const casters = bodies.filter(other => other !== state && !other.body.isStar &&
    (other.body.moonOf ?? other.body.id) === family);
  const uniforms = {
    uCasters: { value: casters.map(() => new THREE.Vector4()) },
    uSunRadius: { value: 0 },
    uStarPos: { value: new THREE.Vector3() },
  };
  return { casters, defines: { CASTER_COUNT: casters.length }, uniforms };
}

const eclipseGLSL = `
  uniform float uSunRadius;
  uniform vec3 uStarPos;
  #if CASTER_COUNT > 0
    uniform vec4 uCasters[CASTER_COUNT];
  #endif
  float sunlightAt(vec3 p) {
    float transmission = 1.0;
    #if CASTER_COUNT > 0
      vec3 toSun = uStarPos - p;
      float distanceToSun = max(length(toSun), 0.001);
      vec3 ray = toSun / distanceToSun;
      for (int i = 0; i < CASTER_COUNT; ++i) {
        vec3 delta = uCasters[i].xyz - p;
        float t = dot(delta, ray);
        if (t <= 0.0 || t >= distanceToSun) continue;
        float separation = length(delta - t * ray);
        float radius = uCasters[i].w;
        float disc = max(0.001, uSunRadius * t / distanceToSun);
        float coverage = min(1.0, radius * radius / (disc * disc));
        transmission *= 1.0 - coverage * (1.0 - smoothstep(abs(radius-disc), radius+disc, separation));
      }
    #endif
    return transmission;
  }
`;

// PixelPdxMeshStandard with IS_PLANET + standardfuncsgfx.fxh.
function createPlanetMaterial(opts) {
  const lighting = opts.lighting || {};
  const atm = opts.atmosphere || null;
  const fallbackTex = opts.fallbackTex;
  const isWaterClass = ['pc_ocean', 'pc_continental', 'pc_gaia'].includes(opts.planetClass);
  return new THREE.ShaderMaterial({
    defines: {
      ...opts.eclipse.defines,
      ...(opts.noSpecular ? { NO_SPECULAR: 1 } : {}),
      ...(opts.preserveAbyss ? { LEGACY_REFLECTION: 1 } : {}),
      ...(opts.emissiveFlow ? { EMISSIVE_FLOW: 1 } : {}),
      ...(opts.spherical ? { SPHERICAL_SURFACE: 1 } : {}),
      ...(opts.clouds ? { CLOUD_SHADOW: 1 } : {}),
      ...(opts.planetClass === 'pc_city' ? { CITY_SURFACE: 1 } : {}),
      ...(!opts.preserveAbyss && opts.planetClass === 'pc_gas_giant' ? { GAS_GIANT: 1 } : {}),
      ...(['pc_barren', 'pc_barren_cold', 'pc_frozen'].includes(opts.planetClass) ? { ROCK_SURFACE: 1 } : {}),
      ...(!opts.preserveAbyss && (opts.hasWaterMask || isWaterClass) ? { WATER_SURFACE: 1 } : {}),
      ...(opts.preserveAbyss && isWaterClass ? { LEGACY_WATER_SHORE: 1 } : {}),
      ...(opts.planetClass === 'pc_molten' ? { MOLTEN_SURFACE: 1 } : {}),
      ...(opts.lightsAlways ? { PLANET_LIGHTS_EMISSIVE: 1 } : {}),
      ...(opts.nightEmission ? { NIGHT_EMISSION: 1 } : {}),
    },
    uniforms: {
      ...opts.eclipse.uniforms,
      uTime: { value: 0 },
      uDiffuse: { value: opts.diffuse || fallbackTex },
      uNormal: { value: opts.normal || fallbackTex },
      uSpec: { value: opts.specular || fallbackTex },
      uNightLights: { value: opts.nightLights || fallbackTex },
      ...(opts.clouds ? {
        uCloudMap: { value: fallbackTex },
        uCloudLoaded: { value: 0 },
        uCloudInverse: { value: new THREE.Matrix4() },
        uShadowStrength: { value: 0.52 * 1.6 * (opts.clouds.opacity ?? 0.72) },
      } : {}),
      uNightLevel: { value: opts.nightLevel ?? -1 },
      uNightOceanGlint: { value: opts.solarEarth ? 1 : 0 },
      uSelfGlow: { value: opts.selfGlow ?? 0 },
      uEnvMap: { value: opts.envMap || null },
      uFallbackColor: { value: new THREE.Color(opts.fallbackColor || '#8c8a86') },
      uDiffuseLoaded: { value: opts.diffuse ? 0.0 : 1.0 },
      uNormalLoaded: { value: 0.0 },
      uSpecLoaded: { value: 0.0 },
      uNightLoaded: { value: 0.0 },
      uHasNormal: { value: opts.normal ? 1.0 : 0.0 },
      uBandRelief: { value: opts.bandRelief ?? 0 },
      uIsFlowmap: { value: opts.useFlow && opts.normal ? 1.0 : 0.0 },
      uHasEmissive: { value: opts.normalHasEmissive ? 1.0 : 0.0 },
      uPackedEmission: { value: opts.emissiveChannel === 'b' ? 1.0 : 0.0 },
      uHasSpec: { value: opts.specular ? 1.0 : 0.0 },
      uHasNightLights: { value: opts.nightLights ? 1.0 : 0.0 },
      uHasEnv: { value: opts.envMap ? 1.0 : 0.0 },
      uNormalScale: { value: opts.normalScale ?? 1.25 },
      uAlbedoGain: { value: new THREE.Vector3(...(opts.albedoGain ?? [1, 1, 1])) },
      uHazeReflection: { value: opts.hazeReflection ?? 0 },
      uStarColor: { value: new THREE.Color(lighting.starColor || '#f0e8cc') },
      uStarIntensity: { value: lighting.starIntensity ?? 2.5 },
      uBackLightColor: { value: new THREE.Color(lighting.backLightColor || '#807e73') },
      uAmbientColor: { value: new THREE.Color(lighting.ambientColor || '#7a9099') },
      uCubemapIntensity: { value: lighting.cubemapIntensity ?? 0.4 },
      uAtmColor: { value: new THREE.Color(atm ? atm.color : '#000000') },
      uAtmIntensity: { value: atm ? (atm.intensity ?? 0.8) : 0.0 },
      uAtmWidth: { value: atm ? (atm.width ?? 0.45) : 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vWorldT;
      varying vec3 vWorldB;
      #ifdef SPHERICAL_SURFACE
        varying vec3 vLocalPos, vAxisX, vAxisY;
      #endif
      void main() {
        vUv = uv;
        vec3 localN = normalize(normal);
        vec3 upRef = abs(localN.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vec3 localT = normalize(cross(upRef, localN));
        mat3 m3 = mat3(modelMatrix);
        #ifdef SPHERICAL_SURFACE
          vLocalPos = position;
          vAxisX = normalize(m3[0]);
          vAxisY = normalize(m3[1]);
        #endif
        vWorldN = normalize(m3 * localN);
        vWorldT = normalize(m3 * localT);
        vWorldB = normalize(cross(vWorldN, vWorldT));
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      ${eclipseGLSL}
      #ifdef RING_SHADOW
        uniform sampler2D uRingMap;
        uniform vec3 uRingNormal;
        uniform vec4 uRingBody;
        uniform vec2 uRingBounds;
        uniform float uRingFlipV;
      #endif
      uniform sampler2D uDiffuse;
      uniform sampler2D uNormal;
      uniform sampler2D uSpec;
      uniform sampler2D uNightLights;
      uniform float uNightLevel;
      uniform float uNightOceanGlint;
      uniform float uSelfGlow;
      uniform samplerCube uEnvMap;
      uniform vec3 uFallbackColor;
      uniform float uDiffuseLoaded;
      uniform float uNormalLoaded;
      uniform float uSpecLoaded;
      uniform float uNightLoaded;
      uniform float uHasNormal;
      uniform float uIsFlowmap, uBandRelief;
      uniform float uHasEmissive;
      uniform float uPackedEmission;
      uniform float uHasSpec;
      uniform float uHasNightLights;
      uniform float uHasEnv;
      uniform float uNormalScale;
      uniform vec3 uAlbedoGain;
      uniform float uHazeReflection;
      uniform vec3 uStarColor;
      uniform float uStarIntensity;
      uniform vec3 uBackLightColor;
      uniform vec3 uAmbientColor;
      uniform float uCubemapIntensity;
      uniform vec3 uAtmColor;
      uniform float uAtmIntensity;
      uniform float uAtmWidth;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vWorldT;
      varying vec3 vWorldB;
      #ifdef SPHERICAL_SURFACE
        varying vec3 vLocalPos, vAxisX, vAxisY;
      #endif
      #ifdef CLOUD_SHADOW
        uniform sampler2D uCloudMap;
        uniform mat4 uCloudInverse;
        uniform float uCloudLoaded, uShadowStrength;
      #endif

      vec2 sphereUV(vec3 p) {
        return vec2(atan(p.z, -p.x) / 6.28318530718, 0.5 + asin(clamp(p.y, -1.0, 1.0)) / 3.14159265359);
      }

      vec2 wrapGradient(vec2 d) {
        return vec2(d.x - floor(d.x + 0.5), d.y);
      }

      vec3 fresnelSchlick(vec3 f0, float cosTheta) {
        return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
      }

      void main() {
        vec3 geomN = normalize(vWorldN);
        vec2 uvSurface = vUv;
        vec2 uvDx = dFdx(vUv), uvDy = dFdy(vUv);
        vec3 surfT = normalize(vWorldT), surfB = normalize(vWorldB);
        bool polar = false;
        #ifdef SPHERICAL_SURFACE
          // Take derivatives before branching. The longitude wraps once per revolution.
          vec3 lp = normalize(vLocalPos);
          vec2 analytic = sphereUV(lp);
          vec2 ax = wrapGradient(dFdx(analytic)), ay = wrapGradient(dFdy(analytic));
          polar = abs(lp.y) > 0.80;
          if (polar) {
            uvSurface = analytic;
            uvDx = ax;
            uvDy = ay;
            vec3 tangent = cross(vAxisY, geomN);
            surfT = length(tangent) > 0.0005 ? normalize(tangent) : vAxisX;
            surfB = normalize(cross(geomN, surfT));
          }
        #endif
        vec3 L = normalize(uStarPos - vWorldPos);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float specR = 1.0;
        float specRemap = 0.035;
        float metal = 0.0;
        float gloss = 0.25;
        if (uHasSpec > 0.5 && uSpecLoaded > 0.5) {
          vec4 s = textureGrad(uSpec, uvSurface, uvDx, uvDy);
          specR = s.r;
          specRemap = s.g * s.g * 0.4;
          metal = (1.0 - (1.0 - s.b) * (1.0 - s.b)) * 0.30;
          gloss = s.a;
        }
        #ifdef WATER_SURFACE
          float waterMask = 1.0 - smoothstep(0.02, 0.35, specR);
          float landMask = 1.0 - waterMask;
          // Small gloss spikes become holes in the highlight after exp2(11 * gloss).
          // Keep the sea nearly smooth without filtering the shoreline or land.
          float waterGloss = 0.62 + (gloss - 0.55) * 0.018;
          float landGloss = min(gloss, 0.14);
        #endif

        vec3 texCol = uFallbackColor;
        vec3 N = geomN;
        float emissiveMask = 0.0;
        if (uIsFlowmap > 0.5) {
          // PdxMeshGasGiant (pdxmesh.shader:591-602): NormalMap задаёт поток облаков, а нормаль сферы гладкая
          if (uDiffuseLoaded > 0.001) {
            if (uNormalLoaded > 0.5) {
              vec2 flow = (textureGrad(uNormal, uvSurface, uvDx, uvDy).rg - 0.5) * 2.0 * 0.05;
              float phase = uTime * (38.0 / 628.3185);
              float f0 = fract(phase);
              float f1 = fract(phase + 0.5);
              float blend = abs(f0 * 2.0 - 1.0);
              vec2 flowDx = dFdx(flow), flowDy = dFdy(flow);
              if (polar) { flowDx = vec2(0.0); flowDy = vec2(0.0); }
              vec2 uv0 = uvSurface + flow * f0, uv1 = uvSurface + flow * f1;
              vec2 dx0 = uvDx + flowDx * f0, dy0 = uvDy + flowDy * f0;
              vec2 dx1 = uvDx + flowDx * f1, dy1 = uvDy + flowDy * f1;
              vec3 d0 = textureGrad(uDiffuse, uv0, dx0, dy0).rgb;
              vec3 d1 = textureGrad(uDiffuse, uv1, dx1, dy1).rgb;
              texCol = mix(d0, d1, blend);
              #ifdef EMISSIVE_FLOW
                // PdxMeshMoltenPlanet stores flow in RG and emissive strength in B.
                emissiveMask = mix(textureGrad(uNormal, uv0, dx0, dy0).b,
                                   textureGrad(uNormal, uv1, dx1, dy1).b, blend);
              #endif
            } else {
              texCol = textureGrad(uDiffuse, uvSurface, uvDx, uvDy).rgb;
            }
          }
        } else {
          if (uDiffuseLoaded > 0.001) {
            texCol = textureGrad(uDiffuse, uvSurface, uvDx, uvDy).rgb;
          }
          // Gas bands have no terrain normal in the source material.
          // Shade their edges gently from the diffuse texture at its own LOD.
          if (uBandRelief > 0.0 && uDiffuseLoaded > 0.001) {
            vec2 dy = vec2(0.0, 1.5 / float(textureSize(uDiffuse, 0).y));
            vec3 delta = textureGrad(uDiffuse, uvSurface - dy, uvDx, uvDy).rgb
                       - textureGrad(uDiffuse, uvSurface + dy, uvDx, uvDy).rgb;
            float slope = clamp(dot(delta, vec3(0.30, 0.59, 0.11)) * uBandRelief, -0.22, 0.22);
            N = normalize(geomN + slope * surfB);
          }
          if (uHasNormal > 0.5 && uNormalLoaded > 0.5) {
            vec4 nTex = textureGrad(uNormal, uvSurface, uvDx, uvDy);
            #ifdef CITY_SURFACE
              // Filter the steepest city normals without blurring the light mask in B.
              vec2 footprint = (abs(uvDx) + abs(uvDy)) * vec2(textureSize(uNormal, 0));
              float closeUp = 1.0 - smoothstep(0.55, 2.6, max(footprint.x, footprint.y));
              nTex.rg = mix(nTex.rg, textureLod(uNormal, uvSurface, 1.0).rg, 0.38 * closeUp);
            #endif
            vec2 xy = nTex.rg * 2.0 - 1.0;
            float z = uPackedEmission > 0.5 ? sqrt(max(0.0, 1.0 - dot(xy, xy))) : nTex.b * 2.0 - 1.0;
            float normalScale = uNormalScale;
            #ifdef SPHERICAL_SURFACE
              normalScale *= smoothstep(0.0, 0.055, min(uvSurface.y, 1.0 - uvSurface.y));
            #endif
            #ifdef CITY_SURFACE
              normalScale *= 0.62 * 0.85;
            #endif
            vec3 nLocal = vec3(xy * normalScale, max(0.05, z));
            nLocal = normalize(nLocal);
            N = normalize(surfT * nLocal.x + surfB * nLocal.y + geomN * nLocal.z);
            if (uHasEmissive > 0.5) {
              emissiveMask = uPackedEmission > 0.5 ? nTex.b : nTex.a;
            }
          }
        }
        #ifdef WATER_SURFACE
          N = normalize(mix(N, geomN, waterMask * 0.92));
        #endif
        vec3 albedo = mix(uFallbackColor, texCol * uAlbedoGain, clamp(uDiffuseLoaded, 0.0, 1.0));

        #ifdef LEGACY_WATER_SHORE
          // R is near zero over water, one over land. Interpolating gloss
          // before exp2 widens the water highlight on mixed shoreline texels.
          float mixedShore = smoothstep(0.035, 0.32, specR) * (1.0 - smoothstep(0.74, 0.99, specR));
          float shoreGradient = smoothstep(0.012, 0.09, fwidth(specR));
          float shoreRange = smoothstep(0.035, 0.16, specR) * (1.0 - smoothstep(0.96, 0.995, specR));
          mixedShore *= 1.0 - smoothstep(0.35, 0.55, gloss);
          float shoreResponse = 1.0 - 0.9 * max(mixedShore, shoreGradient * shoreRange);
        #endif
        // standardfuncsgfx.fxh:249,384–410 (ImprovedBlinnPhong).
        float nonLinGloss = exp2(11.0 * gloss);

        // Прямой свет звезды (ImprovedBlinnPhong)
        float NdotL = max(dot(N, L), 0.0);
        vec3 hRaw = L + V;
        float hLen = length(hRaw);
        #ifdef LEGACY_REFLECTION
          vec3 H = hRaw / (hLen > 0.0 ? hLen : 1.0);
        #else
          vec3 H = hRaw / max(hLen, 0.0001);
          float hValid = smoothstep(0.001, 0.02, hLen);
        #endif
        float NdotH = max(dot(N, H), 0.0);
        float VdotH = max(dot(V, H), 0.0);
        vec3 f0 = mix(vec3(specRemap), albedo, metal);
        vec3 F = fresnelSchlick(f0, VdotH);
        float normFactor = min((nonLinGloss + 2.0) / 8.0, 5.0);

        float transmission = sunlightAt(vWorldPos);
        #ifdef CLOUD_SHADOW
          if (uCloudLoaded > 0.5) {
            // Intersect the ray to the star with the rotating unit cloud shell.
            vec3 p = (uCloudInverse * vec4(vWorldPos, 1.0)).xyz;
            vec3 ray = normalize(mat3(uCloudInverse) * L);
            float h = dot(p, ray);
            vec3 q = normalize(p + ray * (sqrt(max(0.0, h*h + 1.0 - dot(p,p))) - h));
            vec2 tc = sphereUV(q);
            vec2 dx = wrapGradient(dFdx(tc)), dy = wrapGradient(dFdy(tc));
            float a = textureGrad(uCloudMap, tc, dx * 1.5, dy * 1.5).a;
            transmission *= 1.0 - clamp(a * uShadowStrength * smoothstep(0.0, 0.35, dot(geomN, L)), 0.0, 1.0);
          }
        #endif
        #ifdef RING_SHADOW
          vec3 rel = vWorldPos - uRingBody.xyz;
          float incidence = dot(uRingNormal, L);
          if (abs(incidence) > 0.001) {
            float t = -dot(uRingNormal, rel) / incidence;
            float radius = length(rel + t * L) / uRingBody.w;
            if (t > 0.0 && radius > uRingBounds.x && radius < uRingBounds.y) {
              float span = max(0.001, uRingBounds.y - uRingBounds.x);
              float v = uRingFlipV > 0.5 ? (radius - uRingBounds.x) / span : (uRingBounds.y - radius) / span;
              float opacity = texture2D(uRingMap, vec2(0.5, v), 2.0).a;
              transmission *= 1.0 - 0.84 * opacity;
            }
          }
        #endif
        // A perturbed normal cannot see the star through the planet.
        transmission *= smoothstep(-0.09, 0.08, dot(geomN, L));
        vec3 sunLight = uStarColor * uStarIntensity * 0.72 * transmission;
        float luminance = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
        albedo = max(mix(vec3(luminance), albedo, 1.14), vec3(0.0));
        // Approximate a finite solar disc near the terminator. Keep specular
        // and night lights tied to the original surface normal.
        float mu = dot(N, L);
        float diffuseCos = mu > 0.16 ? mu : pow(max(mu + 0.16, 0.0), 2.0) / 0.64;
        vec3 directDiff = (1.0 - metal) * diffuseCos * sunLight;
        #ifdef WATER_SURFACE
          float waterPower = exp2(11.0 * waterGloss);
          float landPower = exp2(11.0 * landGloss);
          vec3 waterSpec = F * pow(NdotH, waterPower) * min((waterPower + 2.0) / 8.0, 3.2) * NdotL * sunLight;
          waterSpec = waterSpec / (1.0 + waterSpec * 1.35);
          vec3 landSpec = F * pow(NdotH, landPower) * min((landPower + 2.0) / 8.0, 5.0) * NdotL * sunLight;
          landSpec *= 1.0 - smoothstep(0.0, max(landGloss, 0.00001), 0.05);
          vec3 directSpec = waterSpec * waterMask + landSpec * landMask;
        #else
          vec3 directSpec = F * pow(NdotH, nonLinGloss) * normFactor * NdotL * sunLight;
          #ifndef LEGACY_REFLECTION
            directSpec *= 1.0 - smoothstep(0.0, max(gloss, 0.00001), 0.05);
          #endif
        #endif
        // Broader reflection through haze, restricted to reflective terrain.
        if (uHazeReflection > 0.0 && uSpecLoaded > 0.5) {
          float mask = smoothstep(0.055, 0.18, specRemap);
          #ifdef WATER_SURFACE
            mask *= waterMask * 0.55;
          #endif
          directSpec += sunLight * NdotL * mask * pow(NdotH, 5.0) * uHazeReflection;
        }

        // Контровой свет звезды на ночной стороне (SystemBackLightDiffuse) + глобальный Ambient
        float backLit = max(dot(geomN, -L), 0.0);
        #ifndef LEGACY_REFLECTION
          // The back light also sees the terrain. Fade perturbations at the limb.
          float relief = 0.8 * smoothstep(0.0, 0.28, dot(geomN, V));
          backLit = max(dot(normalize(mix(geomN, N, relief)), -L), 0.0);
        #endif
        #ifndef WATER_SURFACE
          if (uNightOceanGlint > 0.5 && uSpecLoaded > 0.5) {
            directSpec += sunLight * pow(NdotH, 95.0) * smoothstep(0.35, 0.85, gloss) * NdotL * 2.4;
          }
        #endif
        #ifdef LEGACY_WATER_SHORE
          directSpec *= shoreResponse;
        #endif
        #ifndef LEGACY_REFLECTION
          directSpec *= hValid;
        #endif
        #ifdef NO_SPECULAR
          directSpec = vec3(0.0);
        #endif
        #ifdef LEGACY_REFLECTION
          vec3 backDiff = uBackLightColor * backLit * 0.115;
          #ifdef CITY_SURFACE
            backDiff *= 1.65;
          #endif
          vec3 ambDiff = uAmbientColor * 0.095;
        #else
          vec3 backDiff = uBackLightColor * backLit * 0.24;
          #ifdef CITY_SURFACE
            backDiff *= 1.35;
          #endif
          vec3 ambBase = max(uAmbientColor, vec3(0.055, 0.070, 0.095));
          vec3 ambDiff = ambBase * 0.16;
        #endif

        float darkness = 1.0 - min(1.0, length(directDiff + directSpec));
        vec3 color = (directDiff + backDiff + ambDiff) * albedo;
        #if defined(ROCK_SURFACE) && !defined(LEGACY_REFLECTION)
          // Compress only the brightest diffuse terrain before the scene LUT.
          // White ice and chalk can otherwise clip to a flat patch even at noon.
          float peak = max(color.r, max(color.g, color.b));
          float excess = max(peak - 0.42, 0.0);
          color *= 1.0 - (excess * excess) / ((0.52 + excess) * max(peak, 0.001));
        #endif
        color += directSpec;
        #ifdef GAS_GIANT
          // Roll off sunlit bands before bloom, preserving their hue and the night side.
          float bandPeak = max(color.r, max(color.g, color.b));
          float hot = max(bandPeak - 0.52, 0.0);
          color *= 1.0 - hot * hot / ((0.52 + hot) * max(bandPeak, 0.001));
        #endif

        // IBL Cubemap (cubemap_filtered_ldr) с ослаблением на тёмной стороне
        if (uHasEnv > 0.5) {
          vec3 R = reflect(-V, N);
          #ifdef LEGACY_REFLECTION
          vec3 envCol = textureCube(uEnvMap, R).rgb;
          vec3 fresEnv = fresnelSchlick(f0, max(dot(N, V), 0.0)) * (0.25 + 0.75 * gloss);
          float reflection = uCubemapIntensity * (0.16 + 0.84 * smoothstep(0.0, 0.35, NdotL) * transmission);
          #else
          // GetEnvmapMipLevel and FresnelGlossy from standardfuncsgfx.fxh.
          float NdotV = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = pow(max(1.0 - NdotV, 0.0), 5.0);
          #ifdef WATER_SURFACE
            vec3 envWater = textureLod(uEnvMap, R, (1.0 - waterGloss) * 8.0).rgb
                          * mix(f0, max(vec3(waterGloss), f0), fresnel);
            vec3 envLand = textureLod(uEnvMap, R, (1.0 - landGloss) * 8.0).rgb
                         * mix(f0, max(vec3(landGloss), f0), fresnel);
            vec3 envSpec = envWater * waterMask + envLand * landMask;
          #else
            float envLod = (1.0 - gloss) * 8.0;
            #ifdef CITY_SURFACE
              envLod = max(envLod, 1.5 + min(2.0, length(fwidth(N))));
            #endif
            vec3 envCol = textureLod(uEnvMap, R, envLod).rgb;
            vec3 fresEnv = mix(f0, max(vec3(gloss), f0), fresnel);
          #endif
          float reflection = uCubemapIntensity;
          #ifdef NIGHT_EMISSION
            reflection *= mix(0.18, 0.52, 1.0 - darkness);
          #endif
          #endif
          #ifdef LEGACY_WATER_SHORE
            reflection *= shoreResponse;
          #endif
          #ifdef WATER_SURFACE
            color += envSpec * reflection;
          #else
            color += envCol * fresEnv * reflection;
          #endif
        }

        // pdxmesh.shader: EMISSIVE, NO_PLANET_EMISSIVE and PLANET_LIGHTS_EMISSIVE.
        #ifdef PLANET_LIGHTS_EMISSIVE
          darkness = 1.0;
        #endif
        float night = clamp((-dot(geomN, L) - 0.05) * 5.0, 0.0, 1.0);
        #ifdef NIGHT_EMISSION
          emissiveMask *= specR * night * darkness;
        #endif
        // Emissive texels feed the HDR pass before the disc is downsampled.
        // Keep the original colour of lit windows and fissures on both hemispheres.
        #ifdef MOLTEN_SURFACE
          // Keep the original fissure colour before bloom. In particular the
          // saturation boost used for reflected light must not double hot texels.
          color = mix(color, texCol, emissiveMask);
        #elif defined(CITY_SURFACE) && !defined(LEGACY_REFLECTION)
          // Keep the window mask for bloom while easing the bright cores of the city grid.
          color = mix(color, albedo * 1.32, emissiveMask);
        #else
          color = mix(color, albedo * 2.0, emissiveMask);
        #endif
        if (uHasNightLights > 0.5 && uNightLoaded > 0.5) {
          vec4 city = textureGrad(uNightLights, uvSurface, uvDx, uvDy);
          float coverage = uNightLevel < 0.0 ? 1.0 : clamp((uNightLevel - (1.0 - city.a)) * 4.0, 0.0, 1.0);
          float brightness = darkness * night * specR * dot(city.rgb, vec3(0.5)) * coverage;
          color += city.rgb * brightness;
          emissiveMask = max(emissiveMask, brightness);
        }
        color += albedo * uSelfGlow;

        // Поверхностная атмосферная дымка прямо на сфере (pdxmesh.shader:746-750)
        if (uAtmIntensity > 0.001) {
          float vToCamera = clamp(dot(geomN, -V) + uAtmWidth, 0.0, 1.0);
          float vToSun = dot(geomN, L) * 0.5 + 0.5;
          float vAtm = mix(vToCamera, vToCamera * vToSun * transmission, 0.5);
          color = mix(color, uAtmColor, clamp(vAtm * vAtm * uAtmIntensity * 0.45, 0.0, 0.75));
        }

        // Store inverse emission so ordinary opaque geometry (alpha 1) adds no glow.
        gl_FragColor = vec4(max(color, vec3(0.0)), 1.0 - min(1.0, emissiveMask));
      }
    `,
  });
}

/**
 * Шейдер кораблей Stellaris (PdxMeshShip): TBN из нормалей и тангентов,
 * свет звезды, металлические блики, IBL-отражения, маска цвета империи,
 * B нормали хранит маску подсветки. uSprite выбирает пиксельное освещение.
 */
function createShipMaterial(opts) {
  const lighting = opts.lighting || {};
  const fallbackTex = opts.fallbackTex;
  return new THREE.ShaderMaterial({
    ...(opts.alphaBlend ? {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    } : {}),
    side: opts.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    uniforms: {
      uDiffuse: { value: opts.diffuse || fallbackTex },
      uNormal: { value: opts.normal || fallbackTex },
      uSpec: { value: opts.specular || fallbackTex },
      uEnvMap: { value: opts.envMap || null },
      uFallbackColor: { value: new THREE.Color(opts.fallbackColor || '#78889a') },
      uEmpireColor: { value: new THREE.Color(opts.empireColor || '#4da8ff') },
      uEmissiveColor: { value: new THREE.Color(opts.emissiveColor || '#78d4ff') },
      uEmissiveBoost: { value: opts.emissiveBoost ?? 2.2 },
      uEmissiveFloor: { value: opts.emissiveFloor ?? 0.08 },
      uNormalHasEmissive: { value: opts.normalHasEmissive ?? true },
      uEmissiveOnly: { value: opts.emissiveOnly === true },
      uAlphaBlend: { value: opts.alphaBlend === true },
      uOpacityScale: { value: opts.opacityScale ?? 1 },
      uStructure: { value: opts.structure === true },
      uMatteRock: { value: opts.matteRock === true },
      uDiffuseLoaded: { value: opts.diffuse ? 0.0 : 1.0 },
      uNormalLoaded: { value: 0.0 },
      uSpecLoaded: { value: 0.0 },
      uHasNormal: { value: opts.normal ? 1.0 : 0.0 },
      uHasSpec: { value: opts.specular ? 1.0 : 0.0 },
      uHasEnv: { value: opts.envMap ? 1.0 : 0.0 },
      uSprite: { value: false },
      uSpore: { value: opts.spore },
      uStarPos: { value: opts.lightPosition ?? new THREE.Vector3() },
      uStarColor: { value: new THREE.Color(lighting.starColor || '#fff0da') },
      uStarIntensity: { value: lighting.starIntensity ?? 2.5 },
      uBackLightColor: { value: new THREE.Color(lighting.backLightColor || '#807e73') },
      uAmbientColor: { value: new THREE.Color(lighting.ambientColor || '#576272') },
      uCubemapIntensity: { value: lighting.cubemapIntensity ?? 0.45 },
    },
    vertexShader: `
      attribute vec4 tangent;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vWorldT;
      varying vec3 vWorldB;
      void main() {
        vUv = uv;
        mat3 m3 = mat3(modelMatrix);
        vec4 localPos = vec4(position, 1.0);
        vec3 localN = normal;
        vec3 localT = tangent.xyz;
        #ifdef USE_INSTANCING
          mat3 instanceBasis = mat3(instanceMatrix);
          // Instance scales are uniform, so normalization handles both directions.
          localN = instanceBasis * localN;
          localT = instanceBasis * localT;
          localPos = instanceMatrix * localPos;
        #endif
        vWorldN = normalize(m3 * normalize(localN));
        vWorldT = normalize(m3 * normalize(localT));
        vWorldB = normalize(cross(vWorldN, vWorldT)) * (tangent.w < 0.0 ? -1.0 : 1.0);
        vec4 wPos = modelMatrix * localPos;
        vWorldPos = wPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform sampler2D uDiffuse;
      uniform sampler2D uNormal;
      uniform sampler2D uSpec;
      uniform samplerCube uEnvMap;
      uniform vec3 uFallbackColor;
      uniform vec3 uEmpireColor;
      uniform vec3 uEmissiveColor;
      uniform float uEmissiveBoost;
      uniform float uEmissiveFloor;
      uniform bool uNormalHasEmissive;
      uniform bool uEmissiveOnly;
      uniform bool uAlphaBlend;
      uniform float uOpacityScale;
      uniform bool uStructure;
      uniform bool uMatteRock;
      uniform float uDiffuseLoaded;
      uniform float uNormalLoaded;
      uniform float uSpecLoaded;
      uniform float uHasNormal;
      uniform float uHasSpec;
      uniform float uHasEnv;
      uniform bool uSprite;
      uniform bool uSpore;
      uniform vec3 uStarPos;
      uniform vec3 uStarColor;
      uniform float uStarIntensity;
      uniform vec3 uBackLightColor;
      uniform vec3 uAmbientColor;
      uniform float uCubemapIntensity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vWorldT;
      varying vec3 vWorldB;

      vec3 fresnelSchlick(vec3 f0, float cosTheta) {
        return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
      }

      void main() {
        vec3 geomN = normalize(vWorldN);
        #ifdef DOUBLE_SIDED
          if (!gl_FrontFacing) geomN = -geomN;
        #endif
        vec3 L = normalize(uStarPos - vWorldPos);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 texCol = uFallbackColor;
        float empireMask = 0.0;
        float opacity = uAlphaBlend ? 0.0 : 1.0;
        if (uDiffuseLoaded > 0.001) {
          vec4 d = texture2D(uDiffuse, vUv, uSprite ? 0.75 : 0.0);
          texCol = d.rgb;
          if (!uStructure) empireMask = clamp(1.0 - d.a, 0.0, 1.0);
          if (uAlphaBlend) opacity = d.a * uOpacityScale;
        }
        if (uEmissiveOnly) {
          if (uDiffuseLoaded < 0.5) discard;
          vec3 emission = texCol * uEmissiveBoost;
          float glow = max(emission.r, max(emission.g, emission.b));
          gl_FragColor = vec4(emission, 1.0 - min(1.0, glow));
          return;
        }
        vec3 albedo = mix(uFallbackColor, texCol, clamp(uDiffuseLoaded, 0.0, 1.0));
        albedo = mix(albedo, albedo * uEmpireColor * 1.4, empireMask * 0.75);
        if (uSpore && !uSprite) {
          // Подчеркнуть окраску на запечённых картах, не осветляя чёрную броню.
          float luma = dot(albedo,vec3(.2126,.7152,.0722));
          albedo = pow(max(mix(vec3(luma),albedo,1.14),vec3(0.)),vec3(1.09))*1.12;
        }

        vec3 N = geomN;
        float emissiveMask = 0.0;
        if (uHasNormal > 0.5 && uNormalLoaded > 0.5) {
          vec3 nTex = texture2D(uNormal, vUv).rgb;
          vec2 xy = nTex.rg * 2.0 - 1.0;
          float z = sqrt(max(0.0, 1.0 - dot(xy, xy)));
          float nScale = uSprite ? 0.42 : 1.15;
          vec3 nLocal = normalize(vec3(xy * nScale, max(0.08, z)));
          N = normalize(normalize(vWorldT) * nLocal.x + normalize(vWorldB) * nLocal.y + geomN * nLocal.z);
          if (uNormalHasEmissive) emissiveMask = smoothstep(uEmissiveFloor, 0.85, nTex.b);
        }

        if (uSprite) {
          // Свет неба отделяет плоскости корпуса даже за терминатором.
          float sun = dot(N,L);
          float sky = clamp(N.y * .5 + .5, 0., 1.);
          float facing = clamp(dot(geomN,V), 0., 1.);
          float key = smoothstep(-.16,.06,sun)*.48 + smoothstep(.44,.62,sun)*.52;
          float fill = floor(sky*3.99)/3.;
          vec3 shade = mix(vec3(.095,.12,.17), vec3(.36,.44,.55), fill);
          vec3 light = mix(shade, vec3(.94,.89,.81), key);
          vec3 paint = pow(max(albedo, vec3(.001)), vec3(.89));
          float lum = dot(paint,vec3(.2126,.7152,.0722));
          paint = max(vec3(0.), mix(vec3(lum),paint,1.18));
          vec3 color = (paint + vec3(.012,.017,.024))*light;
          float rim = pow(max(1.0 - facing, 0.0), 3.0);
          color += vec3(.08,.14,.21)*rim*(.38+.62*sky);
          vec3 hRaw = L + V;
          float hLen = length(hRaw);
          vec3 H = hRaw / max(hLen, 0.0001);
          float hValid = smoothstep(0.001, 0.02, hLen);
          float glint = smoothstep(.93,.975,max(dot(N,H),0.)) * hValid;
          color += vec3(.22,.21,.18)*glint*max(sun,0.);
          vec3 accent = uSpore ? texCol*.58 : mix(uEmissiveColor,texCol,.32)*uEmissiveBoost*.84;
          color += accent*emissiveMask;
          gl_FragColor = vec4(color,1.);
          return;
        }

        float specRemap = 0.06;
        float metal = uMatteRock ? 0.0 : 0.35;
        float gloss = uMatteRock ? 0.16 : 0.42;
        if (uHasSpec > 0.5 && uSpecLoaded > 0.5) {
          vec4 s = texture2D(uSpec, vUv);
          specRemap = max(0.03, s.g * s.g * 0.48);
          float texMetal = 1.0 - (1.0 - s.b) * (1.0 - s.b);
          metal = uMatteRock ? texMetal * 0.30 : clamp(texMetal, 0.1, 0.88);
          gloss = uMatteRock ? s.a : clamp(s.a, 0.12, 0.94);
        }
        float nonLinGloss = exp2((uMatteRock ? 11.0 : 8.5) * gloss);

        float NdotL = max(dot(N, L), 0.0);
        if (uMatteRock && dot(geomN, L) <= 0.0) NdotL = 0.0;
        float wrapL = clamp((dot(N, L) + 0.18) / 1.18, 0.0, 1.0);

        vec3 hRaw = L + V;
        float hLen = length(hRaw);
        vec3 H = hRaw / max(hLen, 0.0001);
        float hValid = smoothstep(0.001, 0.02, hLen);
        float NdotH = max(dot(N, H), 0.0);
        float VdotH = max(dot(V, H), 0.0);
        vec3 f0 = mix(vec3(specRemap), albedo, metal);
        vec3 F = fresnelSchlick(f0, VdotH);
        float normFactor = min((nonLinGloss + 2.0) / 8.0, 5.0);

        vec3 sunLight = uStarColor * uStarIntensity * 0.86;
        vec3 directDiff = (1.0 - metal * 0.72) * (uMatteRock ? NdotL : wrapL) * sunLight;
        float specPow = pow(NdotH, nonLinGloss);
        vec3 directSpec = F * specPow * normFactor * (uMatteRock ? NdotL : max(NdotL, 0.12)) * sunLight * hValid;
        if (uMatteRock) {
          directSpec *= 1.0 - smoothstep(0.0, max(gloss, 0.00001), 0.05);
        }
        // Мягко ограничиваем солнечный отблеск с сохранением его оттенка.
        float peak = max(directSpec.r,max(directSpec.g,directSpec.b));
        directSpec /= 1. + peak * (uSpore ? 4.5 : 2.);

        float backLit = max(dot(N, -L), 0.0);
        vec3 backDiff = uBackLightColor * backLit * 0.18;
        vec3 ambDiff = uAmbientColor * 0.22;

        vec3 color = (directDiff + backDiff + ambDiff) * albedo + directSpec;

        if (uHasEnv > 0.5) {
          vec3 R = reflect(-V, N);
          vec3 envCol = textureLod(uEnvMap, R, (1.0 - gloss) * 8.0).rgb;
          float NdotV = max(dot(N, V), 0.0);
          vec3 fresEnv = fresnelSchlick(f0, NdotV) * (0.28 + 0.72 * gloss);
          float envLight = uMatteRock ? smoothstep(-0.08, 0.35, NdotL) : 0.45 + 0.55 * wrapL;
          color += envCol * fresEnv * uCubemapIntensity * envLight;
        }

        if (!uMatteRock) {
          float rim = pow(max(1.0 - dot(geomN, V), 0.0), 2.8);
          vec3 rimTint = mix(vec3(0.28, 0.38, 0.52), uStarColor, smoothstep(0.0, 0.5, NdotL));
          color += rimTint * rim * (uSpore ? .12 : .20);
        }

        float glow = 0.0;
        if (emissiveMask > 0.01) {
          vec3 emBase = mix(uEmissiveColor, texCol * 1.4 + uEmissiveColor * 0.5, 0.45);
          color += (uSpore ? texCol*.48 : emBase*uEmissiveBoost) * emissiveMask;
          if (uStructure) glow = min(1.0, emissiveMask * uEmissiveBoost);
        }

        gl_FragColor = vec4(max(color, vec3(0.0)), uAlphaBlend ? opacity : 1.0 - glow);
      }
    `,
  });
}

function createModelGeometry(buf, sub) {
  const pos = new Float32Array(buf, sub.posOffset, sub.vertexCount * 3);
  const norm = new Float32Array(buf, sub.normOffset, sub.vertexCount * 3);
  const tang = new Float32Array(buf, sub.tangOffset, sub.vertexCount * 4);
  const uv = new Float32Array(buf, sub.uvOffset, sub.vertexCount * 2);
  const indices = sub.indexType === 'u16'
    ? new Uint16Array(buf, sub.idxOffset, sub.indexCount)
    : new Uint32Array(buf, sub.idxOffset, sub.indexCount);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('tangent', new THREE.BufferAttribute(tang, 4));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function createCloudMaterial(cloudTex, clouds, lighting, eclipse, citySmog) {
  const lt = lighting || {};
  return new THREE.ShaderMaterial({
    ...blendByOpacity,
    defines: { ...eclipse.defines, ...(citySmog ? { CITY_SMOG: 1 } : {}) },
    uniforms: {
      ...eclipse.uniforms,
      uMap: { value: cloudTex },
      uMapLoaded: { value: 0.0 },
      uOpacity: { value: clouds.opacity ?? 0.75 },
      uTint: { value: new THREE.Color(clouds.tint ?? '#ffffff')
        .multiply(new THREE.Color(...(clouds.albedoGain ?? [1, 1, 1]))) },
      uWhiteMix: { value: clouds.whiteMix ?? 0.36 },
      uStarColor: { value: new THREE.Color(lt.starColor || '#f0e8cc') },
      uStarIntensity: { value: lt.starIntensity ?? 2.5 },
      uBackLightColor: { value: new THREE.Color(lt.backLightColor || '#807e73') },
      uAmbientColor: { value: new THREE.Color(lt.ambientColor || '#7a9099') },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        vUv = uv;
        vec3 localN = normalize(normal);
        mat3 m3 = mat3(modelMatrix);
        vWorldN = normalize(m3 * localN);
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      ${eclipseGLSL}
      uniform sampler2D uMap;
      uniform float uMapLoaded;
      uniform float uOpacity;
      uniform vec3 uTint;
      uniform float uWhiteMix;
      uniform vec3 uStarColor;
      uniform float uStarIntensity;
      uniform vec3 uBackLightColor;
      uniform vec3 uAmbientColor;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        if (uMapLoaded < 0.5) discard;
        vec3 geomN = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec4 tex = texture2D(uMap, vUv);
        float alpha = tex.a * uOpacity * smoothstep(0.0, 0.27, dot(geomN, V));
        if (alpha < 0.01) discard;

        vec3 L = normalize(uStarPos - vWorldPos);
        vec3 N = normalize(mix(geomN, L, 0.01 + 0.10 * tex.a));
        float mu = dot(geomN, L);
        float day = smoothstep(-0.09, 0.12, mu) * sunlightAt(vWorldPos);
        float diffuse = max(dot(N, L), 0.0);
        vec3 sun = uStarColor * uStarIntensity * 0.72 * day;
        // Keep the original night scattering after removing the cloud normal map.
        // Leave the night surface and lights visible through the cloud layer.
        float back = max(-dot(N, L), 0.0);
        vec3 ambient = max(uAmbientColor, vec3(0.055, 0.070, 0.095));
        vec3 base = mix(tex.rgb, vec3(1.0), uWhiteMix) * uTint;
        // A little scattered light keeps dark, tinted clouds distinct from the ground.
        float night = 1.0 - day;
        vec3 scatter = mix(base, sqrt(max(base, vec3(0.0))), 0.5 * night);
        vec3 fill = uBackLightColor * back * (0.22 + 0.16 * night) + ambient * 0.14;
        #ifdef CITY_SMOG
          // The city smog has no normal map. Let dense patches catch a little
          // diffuse light from below, fading to the ordinary day shader at dawn.
          fill += vec3(0.090, 0.086, 0.082) * (1.0 - day) * (0.5 + 0.5 * tex.a);
          float nightOpacity = 0.56;
        #else
          float nightOpacity = 0.32;
        #endif
        gl_FragColor = vec4(base * sun * diffuse + scatter * fill,
                            alpha * mix(nightOpacity, 1.0, day));
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

function createAtmosphereMaterial(atm, lighting, eclipse, molten, preserveAbyss) {
  const lt = lighting || {};
  return new THREE.ShaderMaterial({
    defines: { ...eclipse.defines, ...(preserveAbyss ? { LEGACY_REFLECTION: 1 } : {}) },
    uniforms: {
      ...eclipse.uniforms,
      uColor: { value: new THREE.Color(atm.color || '#f2ddb2') },
      uIntensity: { value: atm.intensity ?? 0.75 },
      uThermal: { value: molten ? new THREE.Color('#ff701e') : new THREE.Color(0) },
      uStarColor: { value: new THREE.Color(lt.starColor || '#f0e8cc') },
      uBackLightColor: { value: new THREE.Color(lt.backLightColor || '#807e73') },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      ${eclipseGLSL}
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform vec3 uThermal;
      uniform vec3 uStarColor;
      uniform vec3 uBackLightColor;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;
      void main() {
        // Reject MSAA-extrapolated pixel centers outside the unit sphere silhouette.
        if (dot(vLocalPos, vLocalPos) > 1.001) discard;
        // Порт PixelPdxMeshAtmosphere (pdxmesh.shader:941-967) на BackSide сфере (r * 1.167)
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uStarPos - vWorldPos);
        float ndotv = clamp(dot(N, -V), 0.0, 1.0);
        float NdotL = max(dot(N, L), 0.0);
        vec3 hRaw = L + V;
        float hLen = length(hRaw);
        #ifdef LEGACY_REFLECTION
          vec3 H = hRaw / (hLen > 0.0 ? hLen : 1.0);
        #else
          vec3 H = hRaw / max(hLen, 0.0001);
          float hValid = smoothstep(0.001, 0.02, hLen);
        #endif
        float ndoth = max(dot(N, H), 0.0);
        float spec = (ndoth > 0.001 ? pow(ndoth, 256.0) : 0.0) * 0.5 * NdotL;
        #ifndef LEGACY_REFLECTION
          spec *= hValid;
        #endif
        float backLit = max(dot(N, -L), 0.0);

        vec3 light = vec3(0.18) + (uStarColor * (NdotL * 1.65 + spec) * sunlightAt(vWorldPos) + uBackLightColor * backLit * 0.30) * 1.45;
        float hBase = ndotv * 1.2;
        float hSq = hBase * hBase;
        float halo = hSq * hSq;
        float srcAlpha = 1.0 + ndotv * 2.9;
        vec3 rgb = (uColor * light * uIntensity * 0.68 + uThermal * 0.22) * halo * srcAlpha;
        gl_FragColor = vec4(rgb, 0.0);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    ...addRGB,
    depthWrite: false,
  });
}

function createRingMaterial(ringTex, brightness, planetCenter, radius, eclipse, tintColor = null, alphaPow = 1.0) {
  const tintVec = tintColor
    ? (() => {
        const c = new THREE.Color(tintColor);
        return new THREE.Vector3(c.r * 1.15, c.g * 1.18, c.b * 1.25);
      })()
    : new THREE.Vector3(1.06, 0.99, 0.88);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: ringTex },
      uBrightness: { value: brightness },
      uPlanetCenter: { value: planetCenter.clone() },
      uRadius: { value: radius },
      uStarPos: eclipse.uStarPos,
      uSunRadius: eclipse.uSunRadius,
      uTint: { value: tintVec },
      uAlphaPow: { value: alphaPow },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        vUv = uv;
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform sampler2D uMap;
      uniform float uBrightness;
      uniform vec3 uPlanetCenter, uStarPos;
      uniform float uRadius, uSunRadius, uAlphaPow;
      uniform vec3 uTint;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        // Real Space PdxMeshPlanetRingsRS + тень планеты
        vec4 c = texture2D(uMap, vUv);
        float a = c.a;
        if (a < 0.004) discard;
        vec3 toStar = uStarPos - vWorldPos;
        vec3 L = normalize(toStar);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 Rdir = normalize(vWorldPos - uPlanetCenter);
        float phase = 0.80 + 0.34 * smoothstep(-0.4, 0.85, dot(Rdir, L));
        float edgeGlow = 1.0 + 0.22 * (1.0 - abs(dot(normalize(vWorldN), V)));
        vec3 toPlanet = uPlanetCenter - vWorldPos;
        float t = dot(toPlanet, L);
        float d = length(toPlanet - L * t);
        float penumbra = max(0.01, uSunRadius * t / max(length(toStar), 0.001));
        float light = t > 0.0 ? mix(0.13, 1.0, smoothstep(uRadius - penumbra, uRadius + penumbra, d)) : 1.0;
        float visA = pow(a, uAlphaPow);
        gl_FragColor = vec4(c.rgb * uTint * visA * uBrightness * phase * edgeGlow * light, visA);
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    ...addByOpacity,
    depthWrite: false,
  });
}

function createStarMaterial(sm, palette, isBStar) {
  return new THREE.ShaderMaterial({
    defines: isBStar ? { BLUE_PHOTOSPHERE: 1 } : {},
    uniforms: {
      uTime: { value: 0 },
      uLavaNoise: { value: sm.lavaNoiseTex || null },
      uLavaDiffuse: { value: sm.lavaDiffTex || null },
      uStoneDiffuse: { value: sm.stoneDiffTex || null },
      uBright: { value: palette.layers[0] },
      uHot: { value: palette.layers[1] },
      uCold: { value: palette.layers[2] },
      uAtmosphere: { value: palette.atmosphere },
      uWidth: { value: palette.width },
      uIntensity: { value: palette.intensity },
    },
    vertexShader: `
      varying vec3 vPos;
      varying vec2 vStarUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        vStarUv = uv;
        vPos = normalize(position);
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      uniform samplerCube uLavaNoise;
      uniform sampler2D uLavaDiffuse;
      uniform sampler2D uStoneDiffuse;
      uniform vec3 uBright, uHot, uCold, uAtmosphere;
      uniform float uWidth, uIntensity;
      varying vec3 vPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;

      varying vec2 vStarUv;
      void main() {
        vec3 n = normalize(vPos);
        // PixelPdxMeshStar. All three scaled cube directions sample the same ray.
        float noise = 3.0 * (textureCube(uLavaNoise, n).r - 0.5);
        float wave = sin((noise + uTime * 0.08) * 10.0);
        float inv = 0.5 * (1.0 - wave);
        vec3 toCam = normalize(cameraPosition - vWorldPos);
        vec2 shift = inv * toCam.xz;
        vec3 lava = texture2D(uLavaDiffuse, vStarUv * 10.0 - shift * 0.10).rgb;
        vec3 stone = texture2D(uStoneDiffuse, vStarUv * 25.0 - shift * 0.15).rgb;
        // A zero hot layer leaves a black contour wherever the wave crosses zero.
        // Blend the neighbouring phases over the footprint of a surface pixel.
        float spread = min(0.45, 0.5 * fwidth(wave));
        float resolved = sqrt(wave * wave + spread * spread);
        float cold = 0.5 * (resolved + wave);
        float bright = 0.5 * (resolved - wave);
        // The warm lava map otherwise turns blue photospheres pink.
        if (uBright.b > max(uBright.r, uBright.g)) lava = vec3(dot(lava, vec3(0.299, 0.587, 0.114)));
        float facing = max(dot(normalize(vWorldN), toCam), 0.0);
        #ifdef BLUE_PHOTOSPHERE
          // Keep the cold texture blue and shift the bright knots towards blue-white.
          float grain = dot(stone, vec3(0.299, 0.587, 0.114));
          vec3 brightTint = mix(uBright, uBright.b * vec3(0.54, 0.72, 1.0), 0.84);
          vec3 color = uCold * grain * (0.13 + 0.87 * cold) + lava * brightTint * pow(max(bright, 0.0), 1.4);
          float limb = 1.0 - smoothstep(0.0, 0.68, facing);
          color = mix(color, uAtmosphere, 0.21 * uIntensity * limb * limb);
          color *= 1.0 + 1.5 * limb * limb;
          color = max(color, vec3(0.0));
          float peak = max(color.r, max(color.g, color.b));
          gl_FragColor = vec4(1.62 * color / (1.0 + 0.55 * peak), 1.0);
        #else
          vec3 heat = stone * (uHot * (inv + 0.1) + uCold * cold);
          vec3 color = heat + lava * uBright * pow(max(bright, 0.0), 1.4);
          if (dot(uHot, uHot) == 0.0) {
            // Scatter a fraction of each layer into the adjacent troughs.
            float grain = dot(stone, vec3(0.299, 0.587, 0.114));
            vec3 diffuse = mix(uBright, uCold, 0.5) * grain;
            vec3 peak = max(uBright, uCold);
            float gain = max(1.0, max(peak.r, max(peak.g, peak.b)));
            color = mix(color, diffuse, 0.36) / sqrt(gain);
          }
          color = clamp(color, 0.0, 1.0);
          float atm = clamp(uWidth - facing, 0.0, 1.0);
          color = mix(color, uAtmosphere, atm * atm * uIntensity);
          float rim = smoothstep(0.5, 1.0, 1.0 - facing);
          gl_FragColor = vec4(2.0 * clamp(color * (1.0 + 3.5 * rim), 0.0, 1.0), 1.0);
        #endif
      }
    `,
  });
}

function starPalette(body, solar) {
  const material = body.starMaterial ?? {};
  const atm = body.atmosphere;
  const colors = body.starColors ?? [];
  // Decode the exported hex palette before applying each layer's HDR gain.
  const linear = hex => new THREE.Color(hex);
  const layers = [0, 1, 2].map(i => linear(colors[i] ?? '#ffffff')
    .multiplyScalar(material.lavaIntensity?.[i] ?? 1));
  const glow = material.emissionTint;
  // Preserve the authored companion tint, with its original layer intensities.
  const atmosphere = linear(atm?.color ?? material.atmosphereColor ?? '#ffffff');
  if (glow) {
    const tint = linear(glow);
    for (const layer of [...layers, atmosphere]) {
      const peak = Math.max(layer.r, layer.g, layer.b);
      layer.copy(tint).multiplyScalar(peak / Math.max(tint.r, tint.g, tint.b, 0.001));
    }
  }
  const corona = glow ?? material.coronaColor ?? colors[1] ?? '#ffffff';
  const flare = glow ?? material.flareColor ?? corona;
  return {
    layers, corona, flare,
    atmosphere,
    width: atm?.width ?? 0.5, intensity: atm?.intensity ?? 0,
    fire: solar ? new THREE.Color().setRGB(1, 0.78, 0) : new THREE.Color(glow ?? material.fireColor ?? flare),
  };
}

function createBlackHoleMaterial(skybox, atmosphere, cleanRim = false) {
  if (cleanRim) {
    // Абсолютно чёрный непрозрачный центр с тонким белым ободком и нулевым Bloom (a = 1.0)
    return new THREE.ShaderMaterial({
      uniforms: {
        uRim: { value: atmosphere },
      },
      vertexShader: `
        varying vec3 vWorldPos, vWorldN;
        void main() {
          vec4 p = modelMatrix * vec4(position, 1.0);
          vWorldPos = p.xyz;
          vWorldN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * p;
        }
      `,
      fragmentShader: `
        uniform vec3 uRim;
        varying vec3 vWorldPos, vWorldN;
        void main() {
          vec3 N = normalize(vWorldN);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float facing = clamp(dot(N, V), 0.0, 1.0);
          float rim = pow(1.0 - smoothstep(0.0, 0.24, facing), 2.2);
          // Непрозрачный глухой чёрный центр с тонким ободком (сохраняем rtScene.a = 1.0 без Bloom)
          gl_FragColor = vec4(uRim * rim * 0.90, 1.0);
        }
      `,
      ...blendByOpacity,
      transparent: true,
      depthWrite: true,
    });
  }
  return new THREE.ShaderMaterial({
    ...addRGB,
    blendDst: THREE.ZeroFactor,
    uniforms: {
      uSkybox: { value: skybox },
      uFlipCube: { value: skybox?.isRenderTargetTexture ? 1 : -1 },
      uRim: { value: atmosphere },
    },
    vertexShader: `
      varying vec3 vWorldPos, vWorldN;
      void main() {
        vec4 p = modelMatrix * vec4(position, 1.0);
        vWorldPos = p.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * p;
      }
    `,
    fragmentShader: `
      uniform samplerCube uSkybox;
      uniform float uFlipCube;
      uniform vec3 uRim;
      varying vec3 vWorldPos, vWorldN;
      void main() {
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 right = vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x);
        // Reflect around the camera's right axis, as in PixelPdxMeshBlackHole.
        vec3 invertedNormal = 2.0 * right * dot(N, right) - N;
        vec3 ray = reflect(-V, invertedNormal);
        vec3 sky = textureCube(uSkybox, vec3(uFlipCube * ray.x, ray.yz)).rgb;
        float facing = clamp(dot(N, V), 0.0, 1.0);
        float reflection = pow(abs(1.05 - facing), 7.0);
        float rim = 1.0 - smoothstep(0.01, 0.20, facing);
        gl_FragColor = vec4(sky * reflection * 0.25 + uRim * rim * 0.08, 0.0);
      }
    `,
  });
}

// The annulus owns the orbital plane and gets normal depth testing. The
// second pass integrates the near-side haze and the bent image of the far rim.
function createLensedDisk(radius, color, texture) {
  const inclination = 0.045;
  const uniforms = {
    uMap: { value: texture },
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color) },
    uAxis: { value: new THREE.Vector3(0, Math.cos(inclination), Math.sin(inclination)) },
  };
  const flow = `
    uniform sampler2D uMap;
    uniform float uTime;
    uniform vec3 uColor, uAxis;
    // Whole turns and whole texture tiles over the renderer's time cycle.
    const float cycle = 628.3185;
    // Rotate Cartesian coordinates by a radius-dependent phase. Both
    // coordinates and their derivatives stay continuous on the negative X axis.
    float gas(vec2 q, float r) {
      float a = 0.09 * uTime + 1.05 * r;
      vec2 uv = mat2(cos(a), sin(a), -sin(a), cos(a)) * q;
      float cloud = texture2D(uMap, uv * 0.29, 1.25).r;
      float wisps = texture2D(uMap, uv.yx * 0.58 + vec2(7.0, -3.0) * uTime / cycle, 0.8).r;
      return 0.19 + cloud * 0.54 + wisps * (0.18 + 0.24 * cloud);
    }
    float falloff(float r) {
      return smoothstep(1.02, 1.26, r) * (1.0 - smoothstep(1.22, 3.95, r));
    }
  `;
  const blend = { ...addRGB, transparent: true, depthWrite: false };
  const plane = new THREE.ShaderMaterial({
    ...blend, uniforms, side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vPlane;
      void main() {
        vPlane = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      ${flow}
      varying vec2 vPlane;
      void main() {
        float r = length(vPlane);
        float density = gas(vPlane, r) * falloff(r);
        gl_FragColor = vec4(uColor * density * 0.64, 0.0);
      }
    `,
  });
  plane.forceSinglePass = true;
  const material = new THREE.ShaderMaterial({
    ...blend, uniforms,
    vertexShader: `
      varying vec3 vRay, vEye;
      varying vec2 vQuad;
      void main() {
        vQuad = position.xy;
        vec3 center = modelMatrix[3].xyz;
        float r = length(modelMatrix[0].xyz);
        vEye = (cameraPosition - center) / r;
        vec3 forward = -vEye / max(length(vEye), 0.0001);
        vec3 right = normalize(cross(forward, abs(forward.y) < 0.999 ? vec3(0,1,0) : vec3(0,0,1)));
        vec3 up = cross(right, forward);
        vRay = (right * position.x + up * position.y) * 4.2 - vEye;
        vec3 pos = cameraPosition + r * vRay * max(0.1, 1.0 - 1.05 / max(length(vEye), 0.0001));
        gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: `
      ${flow}
      varying vec3 vRay, vEye;
      varying vec2 vQuad;
      void main() {
        vec3 ray = normalize(vRay);
        vec3 p = vEye - ray * dot(ray, vEye);
        float b = length(p);
        float width = max(0.017, fwidth(b) * 0.88);
        float fade = 1.0 - smoothstep(0.80, 1.0, length(vQuad));
        float view = dot(normalize(vEye), uAxis);
        float edgeOn = 1.0 - smoothstep(0.06, 0.50, abs(view));
        // Integrate in front of the horizon. In particular there is no
        // division by the eye height when crossing the orbital plane.
        float dust = 0.0;
        for (int i = 0; i < 6; i++) {
          float t = 0.23 + float(i) * 0.48;
          vec3 q = p - ray * t;
          float h = dot(q, uAxis);
          float r = length(q - h * uAxis);
          float z = h / (0.092 + 0.024 * r);
          float column = exp(-z * z) * falloff(r);
          // Sample the height too, so the haze stays continuous edge-on.
          float mist = texture2D(uMap, vec2(q.x - q.z, h * 2.8 + q.z * 0.3) * 0.55
                                + vec2(7.0, -3.0) * uTime / cycle, 1.2).r;
          dust += column * (0.14 + 0.44 * mist);
        }
        float radial = b - 1.0;
        float height = dot(p, uAxis);
        float asymmetry = smoothstep(-0.30, 0.30, height * view);
        float bend = exp(-max(0.0, radial) * 5.6) * smoothstep(-0.075, 0.055, radial);
        float arc = bend * (0.53 + 0.34 * asymmetry) * (0.53 + gas(vec2(p.x, p.z + height), b));
        float ringDistance = radial / width;
        float core = exp(-0.75 * ringDistance * ringDistance);
        float aureole = exp(-abs(radial) * 11.0);
        vec3 light = uColor * (dust * (0.10 + 0.37 * edgeOn) + arc * 0.60 + aureole * 0.19);
        light += vec3(0.96, 0.94, 0.92) * core * 0.82;
        gl_FragColor = vec4(light * fade, 0.0);
      }
    `,
  });
  const disk = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  disk.scale.setScalar(radius);
  disk.frustumCulled = false;
  const annulus = new THREE.Mesh(new THREE.RingGeometry(1.02, 4, 160), plane);
  annulus.rotation.x = inclination - Math.PI / 2;
  disk.add(annulus);
  return disk;
}

function createAccretionDisk(radius, color, texture) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uMap: { value: texture },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vDisk;
      void main() {
        vDisk = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform sampler2D uMap;
      uniform float uTime;
      varying vec2 vDisk;
      void main() {
        float radius = length(vDisk);
        float angle = atan(vDisk.y, vDisk.x);
        float band = smoothstep(1.02, 1.32, radius) * (1.0 - smoothstep(1.40, 3.9, radius));
        float streak = texture2D(uMap, vec2(angle / 6.283 + uTime * 0.016, radius / 4.0)).r;
        float striation = 0.63 + 0.37 * sin(27.0 * radius - angle * 3.0 - uTime * 0.20);
        float glow = band * striation * (0.32 + 0.95 * streak);
        gl_FragColor = vec4(uColor * glow * 2.3, min(1.0, glow));
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const disk = new THREE.Mesh(new THREE.RingGeometry(1.02, 4, 96), material);
  disk.rotation.x = -Math.PI / 2.35;
  disk.scale.setScalar(radius);
  return disk;
}

// Fixed world-space wisps. Sample each DDS mask in its own UVs so the
// pattern stays attached to the dust when the camera orbits or passes through.
function createGlobules(dust, loadTexture) {
  let state = 790;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  // Combine each layer into one draw. Broad haze first, dark knots last.
  const passes = [
    { layerIndex: 1, count: 1, scale: 0.61, color: 0x1b2b51, opacity: 1.90 },
    { layerIndex: 0, count: 4, scale: 0.42, color: 0x201b3b, opacity: 0.65 },
    { layerIndex: 2, count: 3, scale: 0.39, color: 0x08071b, opacity: 1.36 },
    { layerIndex: 3, count: 4, scale: 0.59, color: 0x030311, opacity: 0.92 },
  ];
  const meshes = [];
  for (let pass = 0; pass < passes.length; ++pass) {
    const { layerIndex, count, scale, color, opacity } = passes[pass];
    const groups = new Map();
    const vertex = new THREE.Vector3();
    const rotation = new THREE.Euler(0, 0, 0, 'YXZ');
    for (const { x, y, layers } of dust) {
      if (!layers || layerIndex >= layers.length) continue;
      const { size, height = 0, density, texture } = layers[layerIndex];
      const spread = (layers[0] || layers[layerIndex]).size;
      if (!groups.has(texture)) groups.set(texture, { positions: [], uvs: [], colors: [], indices: [] });
      const batch = groups.get(texture);
      for (let i = 0; i < count; ++i) {
        const az = TAU * random();
        const r = spread * 0.35 * Math.sqrt(random());
        const cx = x + r * Math.cos(az), cz = y + r * Math.sin(az);
        const cy = height + (random() + random() - 1) * spread * 0.145;
        const width = size * scale * (0.7 + random() * 0.6);
        rotation.set(-Math.PI / 2 + (random() - 0.5) * 2.8, TAU * random(), TAU * random());
        const tint = new THREE.Color(color);
        tint.multiplyScalar(0.55 + random() * 0.65);
        const alpha = density * opacity;
        const start = batch.positions.length / 3;
        for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          vertex.set(u - 0.5, v - 0.5, 0).multiplyScalar(width).applyEuler(rotation);
          batch.positions.push(cx + vertex.x, cy + vertex.y, cz + vertex.z);
          batch.uvs.push(u, v);
          batch.colors.push(tint.r, tint.g, tint.b, alpha);
        }
        batch.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
      }
    }
    for (const [texture, batch] of groups.entries()) {
      const geo = new THREE.BufferGeometry();
      geo.setIndex(batch.indices);
      geo.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(batch.uvs, 2));
      geo.setAttribute('tint', new THREE.Float32BufferAttribute(batch.colors, 4));
      const map = loadTexture(texture, false, false, null, 1);
      map.anisotropy = 1;
      const mat = new THREE.ShaderMaterial({
        uniforms: { uMap: { value: map } },
        vertexShader: `
          attribute vec4 tint;
          varying vec4 vTint;
          varying vec2 vUv;
          varying vec3 vPos;
          void main() {
            vTint = tint;
            vUv = uv;
            vPos = (modelViewMatrix * vec4(position, 1.0)).xyz;
            gl_Position = projectionMatrix * vec4(vPos, 1.0);
            // Keep perspective and parallax, but never paint dust on opaque discs.
            gl_Position.z = gl_Position.w * 0.999999;
          }
        `,
        fragmentShader: `
          varying vec4 vTint;
          varying vec2 vUv;
          varying vec3 vPos;
          uniform sampler2D uMap;
          void main() {
            vec2 du = dFdx(vUv), dv = dFdy(vUv);
            vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
            float facing = abs(dot(n, normalize(vPos)));
            float fade = smoothstep(0.08, 0.48, facing) * smoothstep(2.0, 16.0, -vPos.z);
            float rim = 1.0 - smoothstep(0.35, 0.5, length(vUv - 0.5));
            if (fade * rim < 0.001) discard;
            float mask = textureGrad(uMap, vUv, du, dv).a;
            gl_FragColor = vec4(vTint.rgb, mask * vTint.a * fade * rim);
          }
        `,
        ...blendByOpacity,
        side: THREE.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = -2 + pass * 0.1;
      meshes.push(mesh);
    }
  }
  return meshes;
}

// Debris emitters contain solid fragments in addition to the smoke sprite.
// Batch the static shards of all fields into one mesh.
function createDebris(fields, exclusions) {
  const positions = [], colors = [];
  let seed = 8093;
  const rand = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  const axis = new THREE.Vector3(), edge = new THREE.Vector3(), center = new THREE.Vector3();
  for (const field of fields) {
    const size = field.layers[0].size;
    const count = Math.round(size * 5);
    for (let i = 0; i < count; i++) {
      const a = TAU * rand(), r = size * Math.sqrt(rand()) * 0.47;
      center.set(field.x + Math.cos(a) * r, (rand() - rand()) * size * 0.16, field.y + Math.sin(a) * r);
      const length = size * (0.0009 + 0.0035 * rand() ** 3);
      axis.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(length);
      edge.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(length * (0.08 + rand() * 0.22));
      const v = 0.01 + 0.27 * rand() ** 5;
      const margin = length + edge.length();
      if (exclusions.some(({ x, z, radius }) =>
        (center.x - x) ** 2 + (center.z - z) ** 2 <= (radius + margin) ** 2)) continue;
      for (const [s, t] of [[-1, -0.5], [1, 0], [-0.38, 1]]) {
        positions.push(center.x + axis.x * s + edge.x * t, center.y + axis.y * s + edge.y * t,
          center.z + axis.z * s + edge.z * t);
        const shade = Math.max(0.01, v * (t > 0 ? 1 : 0.38));
        colors.push(shade, shade * 0.91, shade * 0.78);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

function createSystemDust(dust, loadTexture, exclusions) {
  if (!dust.length) return [];
  const isGlobule = d => d.style === 'globule' || (!d.style && d.kind?.startsWith('dark_blue_globule_'));
  const globules = dust.filter(isGlobule);
  const others = dust.filter(d => !isGlobule(d));
  const out = globules.length ? createGlobules(globules, loadTexture) : [];
  if (!others.length) return out;
  const debris = others.filter(d => d.kind?.includes('_debris_') && d.layers?.[0]?.size > 0);
  if (debris.length) out.push(createDebris(debris, exclusions));
  const plane = new THREE.PlaneGeometry(1, 1);
  const materials = new Map();
  const otherMeshes = others.flatMap(({ x, y: z, layers }, index) => layers.map((layer, layerIndex) => {
    const { texture, size, density, height = 0, billboard = true } = layer;
    const key = JSON.stringify([texture, size, density, layer.color]);
    if (!materials.has(key)) {
      materials.set(key, new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: loadTexture(texture, true, false, null, 1) },
          uColor: { value: new THREE.Color(layer.color) },
          uOpacity: { value: density * 0.12 },
          uSize: { value: size },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vWorld;
          varying vec3 vNormal;
          void main() {
            vUv = uv;
            vec4 world = modelMatrix * vec4(position, 1.0);
            vWorld = world.xyz;
            vNormal = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * viewMatrix * world;
          }
        `,
        fragmentShader: `
          uniform sampler2D uMap;
          uniform vec3 uColor;
          uniform float uOpacity, uSize;
          varying vec2 vUv;
          varying vec3 vWorld;
          varying vec3 vNormal;
          void main() {
            vec4 dust = texture2D(uMap, vUv);
            float edge = 1.0 - smoothstep(0.32, 0.50, length(vUv - 0.5));
            vec3 ray = cameraPosition - vWorld;
            float nearFade = smoothstep(0.08, 0.30, length(ray) / uSize);
            float grazingFade = smoothstep(0.01, 0.24, abs(dot(normalize(ray), vNormal)));
            float alpha = dust.a * edge * nearFade * grazingFade * uOpacity;
            gl_FragColor = vec4(uColor * (0.32 + 0.45 * sqrt(dust.r)), alpha);
          }
        `,
      ...blendByOpacity,
        side: THREE.DoubleSide,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        forceSinglePass: true,
      }));
    }

    // Fixed world layers. Most follow the ecliptic; modest tilt and height
    // keep the globules visible from the side. Three sorts individual layers.
    const seed = index * 433 + layerIndex * 947;
    const yaw = TAU * bodySeed(seed + 8049);
    const tilt = (bodySeed(seed + 16022) - 0.5) * (billboard ? 1.28 : 0.28);
    const offset = (bodySeed(seed + 32417) - 0.5) * (billboard ? 0.32 : 0.10);
    const mesh = new THREE.Mesh(plane, materials.get(key));
    mesh.position.set(x, height + offset * size, z);
    mesh.rotation.set(-Math.PI / 2 + tilt, 0, yaw, 'YXZ');
    mesh.scale.setScalar(size);
    // Opaque discs test depth first. Planet clouds and rims blend after dust.
    mesh.renderOrder = -2;
    return mesh;
  }));
  return out.concat(otherMeshes);
}

// Объёмная структура Бездны в палитре скриншота карты:
// - в центре: тёмная магия закрученными нитями (пепельно-белые, чёрные и дымно-лиловые);
// - по краям: острый выплеск вихря в стороны, который плавно-резкой колоколообразной дугой
//   (без ромбовидного излома) собирается внутрь вверх и вниз, образуя рваные тёмно-бирюзовые
//   и дымно-пепельные облака со стороны космоса.
function createAbyssBoundary(cfg, cloudTex) {
  const radius = cfg.radius ?? 158.0;
  const innerRadius = cfg.innerRadius ?? 20.0;
  const height = cfg.height ?? 98.0;
  const smokeColor = new THREE.Color(cfg.smokeColor ?? '#080b0f');
  const midColor = new THREE.Color(cfg.midColor ?? '#3b2d36'); // дымно-пепельный / тёмно-лиловый средний слой
  const manaColor = new THREE.Color(cfg.manaColor ?? '#1c3b4a'); // холодный тёмно-бирюзовый внешний край
  const rimColor = new THREE.Color(cfg.rimColor ?? '#5f8a99'); // светло-бирюзовый / пепельный отблеск облаков
  const threadColor = new THREE.Color(cfg.threadColor ?? '#b8b2a8'); // пепельно-белые нити в центре
  const opacity = cfg.opacity ?? 0.94;

  function makeBandGeo(bandRadius, bandHeight, phaseOffset) {
    const segU = 144;
    const segV = 36;
    const pos = [];
    const norm = [];
    const uvs = [];
    const indices = [];
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      const s = (v - 0.5) * 2.0; // -1 .. +1
      // Плавная, но резкая колоколообразная дуга (Лоренц/Гаусс):
      // выплеск наружу на экваторе (s=0) без ромбовидного угла,
      // затем стремительный плавный изгиб внутрь вверх и вниз, обволакивающий центр.
      const flare = 1.0 / (1.0 + Math.pow(s * 2.45, 2.0));
      const profileR = 0.42 + 0.72 * flare;
      // Дуга плавно поднимается и закругляется кверху/книзу
      const profileY = Math.sign(s) * Math.pow(Math.abs(s), 0.78) * bandHeight;
      for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU;
        const phi = u * TAU;
        const wave = 1.0
          + 0.055 * Math.sin(phi * 4.0 + phaseOffset + s * 2.4)
          + 0.038 * Math.cos(phi * 9.0 - phaseOffset * 1.3 - s * 3.8)
          + 0.022 * Math.sin(phi * 16.0 + s * 5.2);
        const rr = bandRadius * profileR * wave;
        const yy = profileY * (1.0 + 0.10 * Math.sin(phi * 6.0 + phaseOffset));
        const cx = Math.cos(phi);
        const sz = Math.sin(phi);
        pos.push(rr * cx, yy, rr * sz);
        const ny = s * 0.78;
        const nr = Math.sqrt(Math.max(0.05, 1.0 - ny * ny));
        norm.push(nr * cx, ny, nr * sz);
        uvs.push(u, v);
      }
    }
    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    return g;
  }

  const wallGeo1 = makeBandGeo(radius * 0.96, height, 0.0);
  const wallGeo2 = makeBandGeo(radius * 1.12, height * 0.90, 2.25);

  const sharedUniforms = {
    uMap: { value: cloudTex },
    uTime: { value: 0 },
    uSmoke: { value: smokeColor },
    uMid: { value: midColor },
    uMana: { value: manaColor },
    uRim: { value: rimColor },
    uThread: { value: threadColor },
    uOpacity: { value: opacity },
    uRadius: { value: radius },
    uInner: { value: innerRadius },
  };

  // Периодический 5-октавный 2D-шум по углу (целое число тайлов P по X, без шва на u=0/1)
  const noiseChunk = `
    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float vnoise(vec2 p, float periodX) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float x0 = mod(i.x, periodX);
      float x1 = mod(i.x + 1.0, periodX);
      float a = hash21(vec2(x0, i.y));
      float b = hash21(vec2(x1, i.y));
      float c = hash21(vec2(x0, i.y + 1.0));
      float d = hash21(vec2(x1, i.y + 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }
    float fbmWrap(vec2 p, float periodX) {
      float v = 0.0, amp = 0.50;
      for (int i = 0; i < 5; i++) {
        v += amp * vnoise(p, periodX);
        p *= 2.0;
        periodX *= 2.0;
        amp *= 0.5;
      }
      return v;
    }
  `;

  function makeWallMat(dir, phase, opacityScale, outerMix) {
    return new THREE.ShaderMaterial({
      uniforms: {
        ...sharedUniforms,
        uDir: { value: dir },
        uPhase: { value: phase },
        uLayerAlpha: { value: opacityScale },
        uOuterMix: { value: outerMix },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uTime, uOpacity, uDir, uPhase, uLayerAlpha, uOuterMix;
        uniform vec3 uSmoke, uMid, uMana, uRim, uThread;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        ${noiseChunk}
        void main() {
          float t = uTime * 0.016 * uDir;
          float s = (vUv.y - 0.5) * 2.0; // -1..+1
          float absS = abs(s);

          // Многослойные рваные космические облака и вытянутые дуговые потоки вверх/вниз
          float twist = s * absS * 2.2;
          float w0 = fbmWrap(vec2(vUv.x * 10.0 + t * 1.2 + uPhase + twist * 0.4, vUv.y * 3.4), 10.0);
          float w1 = fbmWrap(vec2(vUv.x * 18.0 - t * 1.9 + twist * 0.9 + w0 * 1.9, vUv.y * 5.6 + w0 * 1.2), 18.0);
          float fine = fbmWrap(vec2(vUv.x * 36.0 + t * 2.6 - twist * 1.1 + w1 * 1.4, vUv.y * 8.0), 36.0);
          float cloud = texture2D(uMap, vec2(vUv.x * 8.0 + t + twist * 0.3, vUv.y * 2.2 + w0 * 0.35)).r;

          // Острые рваные кончики облаков, уходящих вверх и вниз в полусферы
          float sharpSpikes = pow(clamp(fine * 1.12, 0.0, 1.0), 1.85);
          float tipReach = 0.40 + 0.58 * sharpSpikes + 0.24 * (w0 - 0.5);
          float tipMask = 1.0 - smoothstep(tipReach - 0.16, tipReach + 0.03, absS);

          // Выплеск на экваторе с более острой кромкой
          float eqFlare = exp(-pow(absS * 3.6, 1.85));
          float wisps = clamp(w1 * 0.42 + fine * 0.46 + cloud * 0.22, 0.0, 1.0);

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float ndv = abs(dot(normalize(vWorldNormal), viewDir));
          float silhouetteSoft = smoothstep(0.015, 0.26, ndv);

          // Внутренний слой — дымно-пепельный/тёмно-лиловый; внешний — тёмно-бирюзовые острые облака
          float billow = smoothstep(0.30, 0.86, wisps);
          float ridge = pow(clamp(1.0 - abs(fine * 2.0 - 1.0), 0.0, 1.0), 3.6);
          vec3 baseCloud = mix(uMid, uMana, clamp(uOuterMix + (1.0 - eqFlare) * 0.45, 0.0, 1.0));
          vec3 col = mix(uSmoke, baseCloud * (0.52 + 0.88 * billow), smoothstep(0.22, 0.82, wisps));
          // Острые холодно-бирюзовые и тёмно-лиловые кромки на самых хаотичных гребнях
          col += mix(uThread * 0.55, uRim * 0.82, uOuterMix) * ridge * smoothstep(0.32, 0.82, w1) * (0.50 + 0.50 * eqFlare);

          float alpha = tipMask * silhouetteSoft * (0.30 + 0.70 * eqFlare) * smoothstep(0.20, 0.84, wisps) * uOpacity * uLayerAlpha;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
        }
      `,
      ...blendByOpacity,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      forceSinglePass: true,
    });
  }

  // Внутренняя дуга — дымно-пепельная с переходом в бирюзу; внешняя — холодные тёмно-бирюзовые облака
  const wallMat1 = makeWallMat(1.0, 0.0, 0.86, 0.30);
  const wallMat2 = makeWallMat(-0.75, 3.7, 0.72, 0.88);

  // 2. Плоский хаотичный вихрь от самого центра до острых краёв:
  //    в центре — концентрация тёмных облаков и острых тёмно-фиолетовых/чёрных нитей магии;
  //    средний пояс — дымно-пепельные облака;
  //    внешний край — острые рваные тёмно-бирюзовые выплески.
  const ringGeo = new THREE.RingGeometry(innerRadius, radius * 1.36, 160, 1);
  const ringMat = new THREE.ShaderMaterial({
    uniforms: sharedUniforms,
    vertexShader: `
      varying vec2 vPlane;
      void main() {
        vPlane = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uTime, uOpacity, uRadius, uInner;
      uniform vec3 uSmoke, uMid, uMana, uRim, uThread;
      varying vec2 vPlane;
      ${noiseChunk}
      void main() {
        float r = length(vPlane);
        float rn = clamp((r - uInner) / max(1.0, uRadius - uInner), 0.0, 1.42);
        float ang = atan(vPlane.y, vPlane.x) / 6.2831853 + 0.5;
        float t = uTime * 0.016;

        // Сильный вихрь-нити в центре + острые рваные облака к краям
        float swirl = 2.65 / (rn + 0.22);
        float w0 = fbmWrap(vec2(ang * 10.0 + t * 1.2 + swirl * 0.48, rn * 3.6 - t * 0.4), 10.0);
        float w1 = fbmWrap(vec2(ang * 20.0 - t * 1.9 - swirl * 0.78 + w0 * 1.9, rn * 6.2 + w0 * 1.2), 20.0);
        float fine = fbmWrap(vec2(ang * 38.0 + t * 2.6 + swirl * 1.15 + w1 * 1.4, rn * 9.5), 38.0);
        float cloud = texture2D(uMap, vec2(ang * 7.0 + t + swirl * 0.28, rn * 2.6 + w0 * 0.35)).r;
        float wisps = clamp(w1 * 0.42 + fine * 0.44 + cloud * 0.24, 0.0, 1.0);

        float innerFade = smoothstep(0.0, 0.08, rn + (w0 - 0.5) * 0.05);
        // Более острые, рваные языки-выплески по внешнему краю
        float outerSpikes = pow(clamp(fine * 1.15, 0.0, 1.0), 1.85);
        float outerReach = 0.88 + 0.48 * outerSpikes + 0.22 * (w0 - 0.5);
        float outerFade = 1.0 - smoothstep(outerReach - 0.20, outerReach + 0.04, rn);

        float innerZone = 1.0 - smoothstep(0.14, 0.60, rn);
        float midZone = smoothstep(0.24, 0.58, rn) * (1.0 - smoothstep(0.75, 1.02, rn));
        float outerZone = smoothstep(0.64, 1.02, rn);

        // Тонкие острые нити тёмной магии, сходящиеся к чёрной дыре в центре
        float threadSharp = pow(clamp(1.0 - abs(fine * 2.0 - 1.0), 0.0, 1.0), 4.0);
        float threadWide = pow(clamp(1.0 - abs(w1 * 2.0 - 1.0), 0.0, 1.0), 3.0);
        float darkThreads = clamp(threadSharp * 0.85 + threadWide * 0.55, 0.0, 1.0) * smoothstep(0.24, 0.78, w1);

        // В центре в плоскости орбит — белые/пепельные исходящие потоки (в тон чёрной дыре)
        vec3 col = uSmoke * (0.18 + 0.48 * wisps);
        col = mix(col, uMid * (0.55 + 0.78 * wisps), midZone * smoothstep(0.24, 0.84, wisps) * 0.78);
        // Белые/пепельные закрученные потоки, исходящие из чёрной дыры
        col = mix(col, vec3(0.76, 0.74, 0.70), innerZone * darkThreads * 0.72);
        col += vec3(0.90, 0.89, 0.86) * innerZone * threadSharp * smoothstep(0.42, 0.84, w1) * 0.55;
        // Внешний край: холодные тёмно-бирюзовые облака и острая кромка
        col = mix(col, uMana * (0.58 + 0.96 * wisps), outerZone * smoothstep(0.20, 0.84, wisps) * 0.92);
        col += uRim * outerZone * threadSharp * 0.52;

        float weight = 0.34 + 0.88 * innerZone + 0.52 * midZone + 0.78 * outerZone;
        float density = smoothstep(0.16, 0.84, wisps);
        float alpha = innerFade * outerFade * weight * density * uOpacity * 0.80;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
      }
    `,
    ...blendByOpacity,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    forceSinglePass: true,
  });

  // 2b. Острый объёмный 3D-сгусток тёмно-фиолетовой дымки и нитей магии вокруг чёрной дыры
  // (повторяет острую колоколообразную форму внешнего слоя, уходя рваными языками вверх/вниз)
  const coreCloudGeo = makeBandGeo(radius * 0.56, height * 0.64, 1.15);
  const coreCloudMat = new THREE.ShaderMaterial({
    uniforms: sharedUniforms,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uTime, uOpacity;
      uniform vec3 uSmoke, uThread;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      ${noiseChunk}
      void main() {
        float t = uTime * 0.018;
        float s = (vUv.y - 0.5) * 2.0; // -1..+1
        float absS = abs(s);
        float twist = s * absS * 2.6;

        float w0 = fbmWrap(vec2(vUv.x * 10.0 - t * 1.3 + twist * 0.5, vUv.y * 3.2), 10.0);
        float w1 = fbmWrap(vec2(vUv.x * 18.0 + t * 2.0 - twist * 0.9 + w0 * 1.9, vUv.y * 5.2 + w0 * 1.1), 18.0);
        float fine = fbmWrap(vec2(vUv.x * 36.0 - t * 2.8 + twist * 1.2 + w1 * 1.4, vUv.y * 7.6), 36.0);
        float cloud = texture2D(uMap, vec2(vUv.x * 8.0 - t + twist * 0.3, vUv.y * 2.0 + w0 * 0.35)).r;
        float wisps = clamp(w1 * 0.42 + fine * 0.46 + cloud * 0.22, 0.0, 1.0);

        // Острые рваные языки вверх и вниз, как у внешнего слоя
        float sharpSpikes = pow(clamp(fine * 1.15, 0.0, 1.0), 1.9);
        float tipReach = 0.36 + 0.60 * sharpSpikes + 0.24 * (w0 - 0.5);
        float tipMask = 1.0 - smoothstep(tipReach - 0.15, tipReach + 0.03, absS);
        float eqFlare = exp(-pow(absS * 3.5, 1.8));

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = abs(dot(normalize(vWorldNormal), viewDir));
        float silhouetteSoft = smoothstep(0.015, 0.28, ndv);

        float ridge = pow(clamp(1.0 - abs(fine * 2.0 - 1.0), 0.0, 1.0), 3.6);
        float veins = ridge * smoothstep(0.30, 0.80, w1);

        vec3 darkVoid = vec3(0.035, 0.018, 0.07);
        vec3 deepViolet = vec3(0.28, 0.10, 0.48);
        vec3 col = mix(darkVoid, deepViolet, smoothstep(0.24, 0.84, wisps) * 0.82);
        col += uThread * veins * (0.55 + 0.45 * eqFlare) * 0.72;

        float density = smoothstep(0.22, 0.84, wisps);
        float alpha = tipMask * silhouetteSoft * (0.28 + 0.72 * eqFlare) * density * uOpacity * 0.62;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
      }
    `,
    ...blendByOpacity,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    forceSinglePass: true,
  });
  const coreCloudMesh = new THREE.Mesh(coreCloudGeo, coreCloudMat);
  coreCloudMesh.renderOrder = -1;

  // 3. Частицы магии (1 draw call):
  //    - плотный рой тёмно-фиолетовых/серебристых искр вокруг чёрной дыры и в центре;
  //    - острые исходящие частицы-искры, срывающиеся с краёв Бездны в стороны и по дугам вверх/вниз.
  const pCount = 680;
  const pPos = new Float32Array(pCount * 3);
  const pCol = new Float32Array(pCount * 3);
  const pMeta = new Float32Array(pCount * 3); // x: size, y: phase, z: speed
  let seed = 42197;
  const rand = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  const cMagic = new THREE.Color('#8e56e0');
  const cDeep = new THREE.Color('#4a2085');
  const cTeal = new THREE.Color('#5fb8cc');
  const cAsh = new THREE.Color('#d4cee0');
  const tmpC = new THREE.Color();
  for (let i = 0; i < pCount; i++) {
    const isCenter = i < pCount * 0.52;
    const ang = rand() * TAU;
    let rr, yy;
    if (isCenter) {
      // Концентрация магических частиц вокруг центра (за пределами горизонта дыры)
      rr = 22.0 + Math.pow(rand(), 1.55) * (radius * 0.74);
      yy = (rand() - rand()) * (14.0 + rr * 0.14);
      const pick = rand();
      tmpC.copy(pick < 0.55 ? cMagic : pick < 0.82 ? cDeep : cAsh);
    } else {
      // Исходящие острые частицы по краям Бездны и вдоль верхних/нижних дуг
      const s = (rand() - 0.5) * 2.0;
      const flare = 1.0 / (1.0 + Math.pow(s * 2.45, 2.0));
      const spread = 0.90 + rand() * 0.42;
      rr = radius * (0.42 + 0.72 * flare) * spread;
      yy = Math.sign(s) * Math.pow(Math.abs(s), 0.78) * height * (0.85 + rand() * 0.35);
      const pick = rand();
      tmpC.copy(pick < 0.62 ? cTeal : pick < 0.88 ? cMagic : cAsh);
    }
    pPos[i * 3] = Math.cos(ang) * rr;
    pPos[i * 3 + 1] = yy;
    pPos[i * 3 + 2] = Math.sin(ang) * rr;
    pCol[i * 3] = tmpC.r;
    pCol[i * 3 + 1] = tmpC.g;
    pCol[i * 3 + 2] = tmpC.b;
    pMeta[i * 3] = (isCenter ? 2.6 : 2.2) + rand() * 3.8;
    pMeta[i * 3 + 1] = rand() * TAU;
    pMeta[i * 3 + 2] = (isCenter ? 0.045 : 0.018) * (0.6 + rand() * 0.9);
  }
  const partGeo = new THREE.BufferGeometry();
  partGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  partGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  partGeo.setAttribute('aMeta', new THREE.BufferAttribute(pMeta, 3));
  const partMat = new THREE.ShaderMaterial({
    uniforms: { uTime: sharedUniforms.uTime },
    vertexShader: `
      attribute vec3 aMeta;
      uniform float uTime;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        float ang = uTime * aMeta.z;
        float ca = cos(ang), sa = sin(ang);
        vec3 p = position;
        p.xz = mat2(ca, -sa, sa, ca) * p.xz;
        // Лёгкий хаотичный дрейф вверх-вниз
        p.y += sin(uTime * 0.45 + aMeta.y) * 2.4;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(12.0, -mv.z);
        gl_PointSize = clamp(aMeta.x * (240.0 / dist), 1.4, 8.5);
        vColor = color;
        vTwinkle = 0.45 + 0.55 * sin(uTime * 1.4 + aMeta.y * 2.0);
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float d = length(q);
        if (d > 0.5) discard;
        float core = exp(-d * d * 18.0);
        float halo = smoothstep(0.5, 0.0, d) * 0.35;
        vec3 col = vColor * (core + halo) * vTwinkle * 0.95;
        gl_FragColor = vec4(col, 0.0);
      }
    `,
    ...addRGB,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  const partMesh = new THREE.Points(partGeo, partMat);
  partMesh.renderOrder = 0;

  const group = new THREE.Group();
  const wallMesh1 = new THREE.Mesh(wallGeo1, wallMat1);
  wallMesh1.renderOrder = -1;
  const wallMesh2 = new THREE.Mesh(wallGeo2, wallMat2);
  wallMesh2.renderOrder = -1;
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.renderOrder = -2;
  group.add(wallMesh1, wallMesh2, ringMesh, coreCloudMesh, partMesh);
  return {
    group,
    geometries: [wallGeo1, wallGeo2, ringGeo, coreCloudGeo, partGeo],
    materials: [wallMat1, wallMat2, ringMat, coreCloudMat, partMat],
  };
}

// g_class_star.asset / Surface_fire. One instanced quad per billboard.
function createSurfaceFire(tex, radius, color, count) {
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('uv', quad.attributes.uv);
  const centers = new Float32Array(count * 3);
  const params = new Float32Array(count * 4);
  let seed = 127;
  const rand = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < count; i++) {
    const y = rand() * 2 - 1;
    const a = rand() * Math.PI * 2;
    const h = Math.sqrt(1 - y * y);
    centers.set([h * Math.cos(a), y, h * Math.sin(a)], i * 3);
    params.set([rand(), 2 + rand() * 4, 0.08 + rand() * 0.32, rand() * Math.PI * 2], i * 4);
  }
  geo.setAttribute('centerDir', new THREE.InstancedBufferAttribute(centers, 3));
  geo.setAttribute('life', new THREE.InstancedBufferAttribute(params, 4));
  geo.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uFire: { value: tex }, uTime: { value: 0 }, uColor: { value: color } },
    vertexShader: `
      attribute vec3 centerDir;
      attribute vec4 life;
      uniform float uTime;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        float age = fract(life.x + uTime / life.y);
        vFade = min(age / 0.4, (1.0 - age) / 0.6);
        float angle = life.w + floor(life.x + uTime / life.y) * 2.4;
        float c = cos(angle), s = sin(angle);
        vUv = uv;
        vec4 p = modelViewMatrix * vec4(centerDir * 1.007, 1.0);
        // Adapt billboard size to the projected diameter of the Three.js sphere.
        float radius = length(modelMatrix[0].xyz) * 0.72;
        p.xy += mat2(c, s, -s, c) * position.xy * life.z * (1.0 + 2.0 * age) * radius / 4.51;
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      uniform sampler2D uFire;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        vec4 flame = texture2D(uFire, vUv);
        gl_FragColor = vec4(flame.rgb * uColor * 2.2, flame.a * vFade);
      }
    `,
    ...addByOpacity, transparent: true, depthWrite: false,
  });
  const fire = new THREE.Mesh(geo, mat);
  fire.scale.setScalar(radius);
  // Emitter radius plus the half-diagonal of the largest billboard.
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.16);
  return fire;
}

const STAR_CORONA_SCALE = 2.8;

function createStarAtmosphereMaterial(colorHex) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex).multiplyScalar(2.0) },
      uShellScale: { value: STAR_CORONA_SCALE },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uColor;
      uniform float uShellScale;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;
      void main() {
        if (dot(vLocalPos, vLocalPos) > 1.001) discard;
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float facing = clamp(dot(N, -V), 0.0, 1.0);
        // Distance of the view ray from the star centre, in photosphere radii.
        float radius = uShellScale * sqrt(max(0.0, 1.0 - facing * facing));
        float height = max(0.0, radius - 1.0);
        float fade = 1.0 - smoothstep(1.38, uShellScale, radius);
        float light = (0.62 * exp(-height * 8.0) + 0.13 * exp(-height * 2.6)) * fade;
        gl_FragColor = vec4(uColor * light, 0.0);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    ...addRGB,
    depthWrite: false,
  });
}

function createStarFlaresMaterial(lavaNoiseTex, colorHex = '#ffaa38') {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uLavaNoise: { value: lavaNoiseTex },
      uColor: { value: new THREE.Color(colorHex) },
    },
    vertexShader: `
      varying vec3 vObjPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vObjPos = normalize(position);
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      uniform samplerCube uLavaNoise;
      uniform vec3 uColor;
      varying vec3 vObjPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec3 vLocalPos;

      vec3 rotY(vec3 v, float a) {
        float c = cos(a);
        float s = sin(a);
        return vec3(v.x * c - v.z * s, v.y, v.x * s + v.z * c);
      }

      void main() {
        if (dot(vLocalPos, vLocalPos) > 1.001) discard;
        vec3 n = normalize(vObjPos);
        float s1 = textureCube(uLavaNoise, rotY(n, uTime * 0.14)).r;
        float s2 = textureCube(uLavaNoise, rotY(n.yzx, -uTime * 0.10)).r;
        float flare = pow(clamp((s1 + s2) * 0.5, 0.0, 1.0), 2.0);
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = clamp(dot(N, -V), 0.0, 1.0);
        float edge = pow(ndotv, 2.2) * smoothstep(0.05, 0.55, ndotv);
        gl_FragColor = vec4(uColor * (0.12 + flare * 1.2) * edge, edge);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    ...addByOpacity,
    depthWrite: false,
  });
}

function createCityTraffic(r, trafficTex, lightPosition) {
  const count = 12;
  const starts = new Float32Array(count * 3);
  const tangents = new Float32Array(count * 3);
  const flightData = new Float32Array(count * 3);
  let seed = 127;
  const rand = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  const axis = new THREE.Vector3();
  const start = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const acrossPole = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < count; i++) {
    axis.setFromSphericalCoords(1, Math.acos(2 * rand() - 1), TAU * rand());
    const altitude = 1.032 + 0.008 * rand();
    const reference = Math.abs(axis.y) > 0.99 ? acrossPole : up;
    start.crossVectors(reference, axis).normalize().applyAxisAngle(axis, TAU * rand()).multiplyScalar(altitude);
    tangent.crossVectors(axis, start);
    start.toArray(starts, i * 3);
    tangent.toArray(tangents, i * 3);
    const revolutions = 1.0 + Math.floor(2.0 * rand());
    flightData.set([revolutions, rand(), i % 4], i * 3);
  }
  const quad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(quad.index);
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('uv', quad.attributes.uv);
  geo.setAttribute('aStart', new THREE.InstancedBufferAttribute(starts, 3));
  geo.setAttribute('aTangent', new THREE.InstancedBufferAttribute(tangents, 3));
  geo.setAttribute('aFlight', new THREE.InstancedBufferAttribute(flightData, 3));
  geo.instanceCount = count;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.12);
  const mat = new THREE.ShaderMaterial({
    ...blendByOpacity,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    uniforms: {
      uTime: { value: 0 },
      uTraffic: { value: trafficTex },
      uTrafficLoaded: { value: !!trafficTex.userData.loaded },
      uStarPos: { value: lightPosition },
      uWakeColor: { value: new THREE.Color(0x64b4ff) },
      uLightColor: { value: new THREE.Color(0xffdf9d) },
    },
    vertexShader: `
      attribute vec3 aStart, aTangent, aFlight;
      uniform float uTime;
      uniform vec3 uStarPos;
      varying vec2 vUv, vTile;
      varying float vFade, vSun;
      void main() {
        float cycle = uTime / 333.0;
        float angle = 6.2831853 * cycle * aFlight.x;
        float s = sin(angle), c = cos(angle);
        vec3 center = aStart * c + aTangent * s;
        vec3 forward = normalize(aTangent * c - aStart * s);
        vec3 right = normalize(cross(forward, center));
        float size = mix(0.095, 0.125, aFlight.y);
        vec3 local = center + (right * position.x + forward * position.y) * size;
        vec4 p = modelViewMatrix * vec4(local, 1.0);
        vec3 worldCenter = (modelMatrix * vec4(center, 1.0)).xyz;
        vec3 worldNormal = normalize(mat3(modelMatrix) * center);
        vSun = max(dot(worldNormal, normalize(uStarPos - worldCenter)), 0.0);
        float depth = max(0.001, -(modelViewMatrix * vec4(center, 1.0)).z);
        float projectedRadius = projectionMatrix[1][1] * length(modelMatrix[0].xyz) / depth;
        vFade = smoothstep(0.05, 0.20, projectedRadius);
        vUv = uv;
        vTile = vec2(mod(aFlight.z, 2.0), floor(aFlight.z * 0.5));
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      uniform sampler2D uTraffic;
      uniform bool uTrafficLoaded;
      uniform vec3 uWakeColor, uLightColor;
      varying vec2 vUv, vTile;
      varying float vFade, vSun;
      void main() {
        if (!uTrafficLoaded) discard;
        vec2 shipUv = vUv;
        vec2 inset = 1.0 / vec2(textureSize(uTraffic, 0));
        vec2 atlasUv = 0.5 * vTile + mix(inset, vec2(0.5) - inset, shipUv);
        vec4 ships = texture2D(uTraffic, atlasUv);
        float hull = ships.a;
        vec3 shipTex = pow(max(ships.rgb, vec3(0.001)), vec3(0.55));
        float metal = dot(shipTex, vec3(0.2126, 0.7152, 0.0722));
        vec3 hullColor = vec3(0.06, 0.068, 0.08) + shipTex * (0.48 + 0.72 * vSun);
        hullColor += uLightColor * (0.04 + 0.14 * metal) * (0.55 + 0.45 * vSun);
        vec2 p = vec2((vUv.x - 0.5) * 2.4, (vUv.y - 0.42) * 2.0);
        float glowMask = 1.0 - smoothstep(0.15, 1.0, length(p));
        float wake = glowMask * glowMask * 0.045 * (1.0 - hull);
        float opacity = hull + wake;
        vec3 color = (hullColor * hull + uWakeColor * wake) / max(opacity, 0.0001);
        gl_FragColor = vec4(color, opacity * vFade);
      }
    `,
  });
  if (!trafficTex.userData.loaded) {
    trafficTex.userData.listeners.push(() => { mat.uniforms.uTrafficLoaded.value = true; });
  }
  const traffic = new THREE.Mesh(geo, mat);
  traffic.scale.setScalar(r);
  return traffic;
}

function makeStarfield(dustTex, count = 600) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const palette = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#cfe4ff'),
    new THREE.Color('#ffe8be'),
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
    const r = 1850 + rand() * 350;
    pos[i * 3] = s * Math.cos(phi) * r;
    pos[i * 3 + 1] = u * r;
    pos[i * 3 + 2] = s * Math.sin(phi) * r;
    const c = palette[Math.floor(rand() * palette.length)];
    const br = 0.25 + rand() * 0.35;
    col[i * 3] = c.r * br;
    col[i * 3 + 1] = c.g * br;
    col[i * 3 + 2] = c.b * br;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    ...blendByOpacity,
    size: 5.0,
    map: dustTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.65,
    alphaTest: 0.04,
    depthWrite: false,
    sizeAttenuation: true,
  });
  return { geo, mat };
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

/**
 * Кольцо без шва: U тайлится по окружности (×18), V идёт от 1.0 (внутри) к 0.0 (снаружи) как в Stellaris.
 */
function makeRadialRingGeometry(innerR, outerR, thetaSegs = 128, flipV = false) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const vInner = flipV ? 0.0 : 1.0;
  const vOuter = flipV ? 1.0 : 0.0;
  for (let j = 0; j <= thetaSegs; j++) {
    const a = (j / thetaSegs) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const u = (j / thetaSegs) * 18.0;
    positions.push(ca * innerR, sa * innerR, 0);
    uvs.push(u, vInner);
    positions.push(ca * outerR, sa * outerR, 0);
    uvs.push(u, vOuter);
  }
  for (let j = 0; j < thetaSegs; j++) {
    const a = j * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Uneven silhouettes with ridges shared across triangle boundaries.
// Sample only the continuous rock strip of the stone atlas (bottom third).
function asteroidGeometry(seed, ice, detail) {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; ++i) {
    p.fromBufferAttribute(pos, i);
    const { x, y, z } = p;
    const lobes = Math.sin(3*x + seed) * Math.cos(4*y - z) + 0.6 * Math.sin(4*z + 2*y + seed);
    const ridge = Math.abs(Math.sin(8*x - 4*z + seed) * Math.cos(7*y + 2*x));
    const r = 0.89 + 0.135 * lobes + 0.115 * ridge;
    pos.setXYZ(i, r * x, r * y * 0.84, r * z * 0.94);
    if (!ice) uv.setXY(i, uv.getX(i) * 1.65, 0.02 + uv.getY(i) * 0.29);
  }
  geo.computeVertexNormals();
  const normals = geo.attributes.normal;
  const radial = new THREE.Vector3();
  for (let i = 0; i < pos.count; ++i) {
    p.fromBufferAttribute(normals, i);
    radial.fromBufferAttribute(pos, i).normalize();
    p.lerp(radial, 0.38).normalize();
    normals.setXYZ(i, p.x, p.y, p.z);
  }
  return geo;
}

function createAsteroidBeltMesh(radius, width, count, isOuterIce, rockTex, dustTex, lighting, lightPosition) {
  const geo = asteroidGeometry(radius, isOuterIce, 2);
  const defines = isOuterIce ? { ICE_BELT: 1 } : {};
  const mat = new THREE.ShaderMaterial({
    defines,
    uniforms: {
      uRock: { value: rockTex },
      uBaseColor: { value: new THREE.Color(isOuterIce ? '#c6daef' : '#f1dab0') },
      uStarPos: { value: lightPosition },
      uStarColor: { value: new THREE.Color(lighting.starColor ?? '#f0e8cc').multiplyScalar(lighting.starIntensity ?? 2.5) },
      uBackLightColor: { value: new THREE.Color(lighting.backLightColor ?? '#807e73') },
      uAmbientColor: { value: new THREE.Color(lighting.ambientColor ?? '#7a9099') },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec2 vRockUv;
      void main() {
        vRockUv = uv;
        vec4 localPos = vec4(position, 1.0);
        vec3 localN = normal;
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
          mat3 basis = mat3(instanceMatrix);
          localN = basis * (normal / vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2])));
        #endif
        vec4 wPos = modelMatrix * localPos;
        vWorldPos = wPos.xyz;
        vWorldN = normalize(mat3(modelMatrix) * localN);
        gl_Position = projectionMatrix * viewMatrix * wPos;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uBaseColor;
      uniform sampler2D uRock;
      uniform vec3 uStarPos;
      varying vec2 vRockUv;
      uniform vec3 uStarColor;
      uniform vec3 uBackLightColor;
      uniform vec3 uAmbientColor;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      void main() {
        vec3 N = normalize(vWorldN);
        vec3 L = normalize(uStarPos - vWorldPos);
        float incidence = dot(N, L);
        float ndotl = max(incidence, 0.0);
        #ifdef ICE_BELT
          float diffuse = clamp((incidence + 0.10) / 1.10, 0.0, 1.0);
        #else
          float diffuse = ndotl;
        #endif
        float backLit = max(dot(N, -L), 0.0);
        vec3 ambBase = max(uAmbientColor, vec3(0.08, 0.09, 0.11));
        #ifdef ICE_BELT
          vec3 backFill = uBackLightColor * backLit * 0.42;
        #else
          vec3 backFill = uBackLightColor * backLit * 0.34;
        #endif
        vec3 light = uStarColor * (0.72 * diffuse) + backFill + ambBase * 0.36 + vec3(0.045);
        vec3 rock = texture2D(uRock, vRockUv).rgb;
        vec3 color = uBaseColor * light * rock;
        #ifdef ICE_BELT
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 hRaw = L + V;
          float hLen = length(hRaw);
          vec3 H = hRaw / max(hLen, 0.0001);
          float hValid = smoothstep(0.001, 0.02, hLen);
          float NdotV = clamp(dot(N, V), 0.0, 1.0);
          float iceRim = pow(max(1.0 - NdotV, 0.0), 2.5);
          vec3 scatter = pow(clamp(dot(-L, V), 0.0, 1.0), 3.0) * iceRim * 0.26 * (0.3 + 0.7 * rock);
          float rim = pow(max(1.0 - NdotV, 0.0), 3.5) * 0.16 * (0.35 + 0.65 * ndotl);
          float spec = pow(max(dot(N, H), 0.0), 32.0) * 0.30 * ndotl * hValid;
          color += uBaseColor * (scatter + rim) + uStarColor * spec;
        #endif
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;

  const positions = new Float32Array(count * 3 * 3);
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  // Limit particle size in screen pixels when flying through the belt.
  const dust = new THREE.Points(dustGeo, new THREE.ShaderMaterial({
    defines,
    uniforms: {
      uDust: { value: dustTex },
      uTint: { value: new THREE.Color(isOuterIce ? 0x7dc7ff : 0xffdb94) },
    },
    vertexShader: `
      varying float vLight;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        float seed = fract(position.x * 17.19 + position.z * 41.53);
        float size = (90.0 + 480.0 * seed * seed) / max(1.0, -p.z);
        #ifdef ICE_BELT
          size *= 1.16;
        #endif
        gl_PointSize = clamp(size, 1.0, 4.5);
        vLight = (0.25 + 0.75 * seed) * smoothstep(0.0, 6.0, -p.z);
        #ifdef ICE_BELT
          vLight *= 1.45 * mix(0.72, 1.0, smoothstep(0.0, 2.2, size));
        #endif
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      uniform sampler2D uDust;
      uniform vec3 uTint;
      varying float vLight;
      void main() {
        gl_FragColor = vec4(uTint, texture2D(uDust, gl_PointCoord).a * vLight * 0.24);
      }
    `,
    ...addByOpacity, transparent: true, depthWrite: false,
  }));
  const group = new THREE.Group();
  group.add(mesh, dust);
  dust.frustumCulled = false;

  function reshape(nextRadius, gaps) {
    let seed = Math.round(radius * 137) + 17;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nextWidth = width * nextRadius / radius;
    const clear = (x, z, margin = 0) => gaps.every(gap =>
      Math.hypot(x - gap.x, z - gap.z) >= gap.radius + margin);
    const dummy = new THREE.Object3D();
    let rocks = 0;
    for (let i = 0; i < count; i++) {
      const a = rand() * TAU;
      const r = nextRadius + (rand() - 0.5) * nextWidth;
      dummy.position.set(Math.cos(a) * r, (rand() - 0.5) * 3.2, Math.sin(a) * r);
      dummy.rotation.set(rand() * TAU, rand() * TAU, rand() * TAU);
      const s = 0.14 + rand() ** 2.4 * 1.06;
      dummy.scale.set(s * (0.7 + rand() * 0.6), s * (0.55 + rand() * 0.5), s * (0.7 + rand() * 0.6));
      if (!clear(dummy.position.x, dummy.position.z, 1.5 * s)) continue;
      dummy.updateMatrix();
      mesh.setMatrixAt(rocks++, dummy.matrix);
    }
    mesh.count = rocks;
    mesh.instanceMatrix.needsUpdate = true;

    let particles = 0;
    for (let i = 0; i < positions.length; i += 3) {
      const a = rand() * TAU;
      const r = nextRadius + (rand() + rand() + rand() - 1.5) * nextWidth * 0.62;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = (rand() + rand() - 1) * 3.6;
      if (!clear(x, z)) continue;
      const offset = particles++ * 3;
      positions[offset] = x;
      positions[offset + 1] = y;
      positions[offset + 2] = z;
    }
    dustGeo.setDrawRange(0, particles);
    dustGeo.attributes.position.needsUpdate = true;
  }
  return { mesh, geo, mat, dust, group, reshape };
}

/**
 * Создаёт HDR-пайплайн Bloom + Uncharted 2 Filmic Tone Mapping.
 */
function createBloomPipeline(renderer, opts = {}) {
  const rtOpts = {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    stencilBuffer: false,
  };
  const isWebGL2 = renderer.capabilities.isWebGL2;
  const rtScene = new THREE.WebGLRenderTarget(1, 1, {
    ...rtOpts,
    depthBuffer: true,
    samples: (!opts.isMobile && isWebGL2) ? 4 : 0,
  });
  const rtHalfA = new THREE.WebGLRenderTarget(1, 1, rtOpts);
  const rtHalfB = new THREE.WebGLRenderTarget(1, 1, rtOpts);
  const rtQuarterA = new THREE.WebGLRenderTarget(1, 1, rtOpts);
  const rtQuarterB = new THREE.WebGLRenderTarget(1, 1, rtOpts);
  const pixelScale = opts.isMobile ? 2.5 : 3.0;
  const rtShips = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
  });
  const depthOnlyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });

  const fsScene = new THREE.Scene();
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const fsGeo = new THREE.PlaneGeometry(2, 2);

  const quadVert = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  const sanitizeGLSL = `
    vec3 sanitize(vec3 c) {
      return vec3((c.r >= 0.0 && c.r < 65000.0) ? c.r : 0.0,
                  (c.g >= 0.0 && c.g < 65000.0) ? c.g : 0.0,
                  (c.b >= 0.0 && c.b < 65000.0) ? c.b : 0.0);
    }
  `;
  const brightMat = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uThreshold: { value: 0.95 },
    },
    vertexShader: quadVert,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uTexel;
      uniform float uThreshold;
      varying vec2 vUv;
      ${sanitizeGLSL}
      vec3 pickBright(vec2 uv) {
        vec4 scene = texture2D(tDiffuse, uv);
        vec3 c = sanitize(scene.rgb);
        float mx = max(c.r, max(c.g, c.b));
        float br = max(0.0, mx - uThreshold);
        br /= (0.5 + br);
        float emission = (scene.a >= 0.0 && scene.a <= 1.0) ? 1.0 - scene.a : 0.0;
        // Keep the extraction within the finite range of the half-float targets.
        return min(c * (br + emission * 0.6), vec3(64960.0));
      }
      void main() {
        vec2 o = uTexel * 0.5;
        vec3 sum = pickBright(vUv + vec2(-o.x, -o.y))
                 + pickBright(vUv + vec2( o.x, -o.y))
                 + pickBright(vUv + vec2(-o.x,  o.y))
                 + pickBright(vUv + vec2( o.x,  o.y));
        gl_FragColor = vec4(sum * 0.25, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  const blurMat = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uDir: { value: new THREE.Vector2(1, 0) },
    },
    vertexShader: quadVert,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uDir;
      varying vec2 vUv;
      void main() {
        // 9-tap сепарабельный Гаусс (по bloom.shader)
        vec3 col = texture2D(tDiffuse, vUv).rgb * 0.227027
                 + (texture2D(tDiffuse, vUv + uDir * 1.384615).rgb + texture2D(tDiffuse, vUv - uDir * 1.384615).rgb) * 0.316216
                 + (texture2D(tDiffuse, vUv + uDir * 3.230769).rgb + texture2D(tDiffuse, vUv - uDir * 3.230769).rgb) * 0.070270;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  // downsample.shader: mirrored bloom samples, dispersion and radial halo.
  // Reuse the horizontal blur target once the vertical pass is finished.
  const lensMat = new THREE.ShaderMaterial({
    uniforms: {
      tBright: { value: rtQuarterA.texture },
      tLensColor: { value: null },
      tLensDirt: { value: null },
      uShift: { value: 0 },
      uSunScreen: { value: new THREE.Vector3() },
      uAspect: { value: 1 },
      uTint: { value: new THREE.Color() },
      uSolar: { value: 0 },
    },
    vertexShader: quadVert,
    fragmentShader: `
      uniform sampler2D tBright, tLensColor, tLensDirt;
      uniform float uShift;
      uniform vec3 uSunScreen;
      uniform float uAspect;
      uniform float uSolar;
      uniform vec3 uTint;
      varying vec2 vUv;
      // Measure reflections against the short side in portrait orientation.
      vec3 reflection(vec2 axis, float pos, float radius, vec3 tint) {
        vec2 d = vUv - 0.5 - axis * pos;
        d.x *= uAspect;
        float r = length(d) / (radius * min(1.0, uAspect));
        return tint * (1.0 - smoothstep(0.0, 1.0, r));
      }
      vec3 ghost(vec2 uv, vec2 shift) {
        vec3 c = vec3(texture2D(tBright, uv - shift).r,
                      texture2D(tBright, uv).g, texture2D(tBright, uv + shift).b);
        return max(c - 0.1, vec3(0.0)) * 0.2;
      }
      void main() {
        vec2 uv = 1.0 - vUv;
        vec2 offset = (0.5 - uv) * 0.3;
        vec2 dir = offset / max(length(offset), 0.00001);
        vec2 shift = dir * uShift;
        vec3 flare = vec3(0.0);
        for (int i = 0; i < 8; ++i) {
          flare += ghost(fract(uv + float(i) * offset), shift);
        }
        float radial = length(uv - 0.5) * 1.414214;
        flare *= texture2D(tLensColor, vec2(radial, 0.5)).rgb;
        vec2 halo = uv + dir * 0.6;
        float weight = max(0.0, 1.0 - length(fract(halo) - 0.5) * 1.414214);
        flare += ghost(halo, shift) * pow(weight, 15.0);
        vec3 dirt = texture2D(tLensDirt, vUv).rgb;
        vec2 axis = uSunScreen.xy - 0.5;
        float separation = smoothstep(0.015, 0.24, length(axis));
        vec3 glints = reflection(axis, -0.78, 0.105, vec3(0.13, 0.065, 0.018))
                    + reflection(axis, -1.32, 0.048, vec3(0.038, 0.084, 0.095))
                    + reflection(axis, -0.32, 0.027, vec3(0.17, 0.095, 0.045))
                    + reflection(axis, 0.43, 0.036, vec3(0.065, 0.039, 0.012));
        vec3 result = flare * dirt * 2.1 + glints * separation;
        result = mix(vec3(max(result.r, max(result.g, result.b))) * uTint, result, uSolar);
        gl_FragColor = vec4(result * uSunScreen.z, 1.0);
      }
    `,
    depthTest: false, depthWrite: false,
  });
  const compositeMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null },
      tBloomHalf: { value: null },
      tBloomQuarter: { value: null },
      tLens: { value: null },
      tColorLut: { value: null },
      uUseLut: { value: false },
      uExposure: { value: 1.95 },
    },
    vertexShader: quadVert,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tScene;
      uniform sampler2D tBloomHalf;
      uniform sampler2D tBloomQuarter;
      uniform sampler2D tLens;
      uniform sampler2D tColorLut;
      uniform bool uUseLut;
      ${sanitizeGLSL}

      // RestoreScene: two adjacent blue slices, bilinear filtering in red and green.
      vec3 gradeScene(vec3 rgb) {
        vec3 cell = clamp(rgb, 0.0, 1.0) * 31.0;
        float slice = floor(cell.b);
        vec2 uv = (cell.rg + 0.5 + vec2(32.0 * slice, 0.0)) / vec2(1024.0, 32.0);
        vec2 nextUV = uv + vec2(min(1.0, 31.0 - slice) / 32.0, 0.0);
        return mix(texture2D(tColorLut, uv).rgb, texture2D(tColorLut, nextUV).rgb, fract(cell.b));
      }
      uniform float uExposure;
      varying vec2 vUv;

      // Uncharted 2 Filmic (restorescene.shader:175-224)
      vec3 uncharted2(vec3 x) {
        const float A = 0.22;
        const float B = 0.30;
        const float C = 0.10;
        const float D = 0.20;
        const float E = 0.01;
        const float F = 0.30;
        return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
      }

      void main() {
        vec3 col = sanitize(texture2D(tScene, vUv).rgb);
        vec3 bHalf = sanitize(texture2D(tBloomHalf, vUv).rgb);
        vec3 bQuarter = sanitize(texture2D(tBloomQuarter, vUv).rgb);
        vec3 hdr = col + bHalf * 0.39 + bQuarter * 0.56;
        hdr += sanitize(texture2D(tLens, vUv).rgb);

        hdr *= uExposure;
        vec3 mapped = uncharted2(hdr) / uncharted2(vec3(11.2));
        mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));
        if (uUseLut) {
          mapped = clamp((gradeScene(mapped) - 0.04) / (0.8 - 0.04), 0.0, 1.0);
        } else {
          mapped = clamp((mapped - 0.015) / (0.90 - 0.015), 0.0, 1.0);
          vec3 midW = mapped * (1.0 - mapped) * 4.0;
          mapped = clamp(mapped + vec3(0.026, 0.006, -0.016) * midW, 0.0, 1.0);
        }
        gl_FragColor = vec4(mapped, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  const shipPixelCompMat = new THREE.ShaderMaterial({
    uniforms: {
      tShips: { value: rtShips.texture },
      uTexel: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: quadVert,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tShips;
      uniform vec2 uTexel;
      varying vec2 vUv;

      void main() {
        vec4 s = texture2D(tShips, vUv);
        // Наш стиль (GAME_SPRITE): чистые кластеры без дизеринга (sprite_cleanup) и селективный контур
        vec4 sR = texture2D(tShips, vUv + vec2(uTexel.x, 0.0));
        vec4 sL = texture2D(tShips, vUv - vec2(uTexel.x, 0.0));
        vec4 sU = texture2D(tShips, vUv + vec2(0.0, uTexel.y));
        vec4 sD = texture2D(tShips, vUv - vec2(0.0, uTexel.y));

        vec3 nbrSum = vec3(0.0);
        float nbrCnt = 0.0;
        if (sR.a > 0.5) { nbrSum += min(sR.rgb, vec3(1.0)); nbrCnt += 1.0; }
        if (sL.a > 0.5) { nbrSum += min(sL.rgb, vec3(1.0)); nbrCnt += 1.0; }
        if (sU.a > 0.5) { nbrSum += min(sU.rgb, vec3(1.0)); nbrCnt += 1.0; }
        if (sD.a > 0.5) { nbrSum += min(sD.rgb, vec3(1.0)); nbrCnt += 1.0; }

        if (s.a > 0.01) {
          vec3 avg = s.rgb;
          float maxCh = max(avg.r, max(avg.g, avg.b));
          float em = max(0.0, maxCh - 1.0);
          vec3 base = min(avg, vec3(1.0));
          if (em < 0.05 && nbrCnt >= 3.0) {
            vec3 nbrAvg = nbrSum / nbrCnt;
            if (length(base - nbrAvg) > 0.24) {
              base = mix(base,nbrAvg,.62);
            }
          }
          // Квантуем яркость целиком, иначе серая броня покрывается цветными пятнами.
          float lum = max(dot(base,vec3(.2126,.7152,.0722)),.0001);
          float level = floor(sqrt(lum)*16. + .5)/16.;
          vec3 q = base * (level*level/lum);
          gl_FragColor = vec4(q + avg * (em / max(maxCh, 0.001)), 1.0);
          return;
        }
        if (nbrCnt > 0.5) {
          vec3 nbrCol = nbrSum / nbrCnt;
          gl_FragColor = vec4(nbrCol * 0.32, 0.96);
          return;
        }
        discard;
      }
    `,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
  });

  const fsMesh = new THREE.Mesh(fsGeo, brightMat);
  fsScene.add(fsMesh);

  let halfW = 1;
  let halfH = 1;
  let quarterW = 1;
  let quarterH = 1;
  let shipW = 1;
  let shipH = 1;

  function resize(rw, rh) {
    const w = Math.max(2, Math.floor(rw));
    const h = Math.max(2, Math.floor(rh));
    halfW = Math.max(1, Math.floor(w / 2));
    halfH = Math.max(1, Math.floor(h / 2));
    quarterW = Math.max(1, Math.floor(w / 4));
    quarterH = Math.max(1, Math.floor(h / 4));
    shipW = Math.max(2, Math.floor(w / pixelScale));
    shipH = Math.max(2, Math.floor(h / pixelScale));
    rtScene.setSize(w, h);
    rtHalfA.setSize(halfW, halfH);
    rtHalfB.setSize(halfW, halfH);
    rtQuarterA.setSize(quarterW, quarterH);
    rtQuarterB.setSize(quarterW, quarterH);
    rtShips.setSize(shipW, shipH);
    shipPixelCompMat.uniforms.uTexel.value.set(1 / shipW, 1 / shipH);
  }

  const sunView = new THREE.Vector3();
  const sunRay = new THREE.Vector3();
  const blocker = new THREE.Vector3();
  function render(scene, camera, star, sunState, bodies, shipPass = null) {
    const usePixelShips = !!(shipPass && shipPass.pixelMode && shipPass.roots.length);
    if (usePixelShips) {
      for (const sr of shipPass.roots) sr.visible = false;
    }

    renderer.setRenderTarget(rtScene);
    renderer.clear();
    renderer.render(scene, camera);

    if (usePixelShips) {
      // 1. Записываем глубину планет и звезды в rtShips, скрыв прозрачные слои и фон
      const hiddenOpaque = [];
      scene.traverse((obj) => {
        if ((obj.isMesh || obj.isSprite || obj.isPoints) && obj.visible) {
          const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          if (mat && (mat.transparent || mat.depthWrite === false)) {
            obj.visible = false;
            hiddenOpaque.push(obj);
          }
        }
      });
      const prevBg = scene.background;
      const prevClearCol = renderer.getClearColor(new THREE.Color());
      const prevClearAlpha = renderer.getClearAlpha();
      scene.background = null;
      scene.overrideMaterial = depthOnlyMat;
      renderer.setRenderTarget(rtShips);
      renderer.setClearColor(0x000000, 0.0);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      for (const obj of hiddenOpaque) obj.visible = true;

      // 2. Рендерим корабли поверх depth-буфера планет в низком разрешении (без фона!)
      const hiddenWorld = [];
      scene.traverse((obj) => {
        if ((obj.isMesh || obj.isSprite || obj.isPoints || obj.isLine) && obj.visible) {
          obj.visible = false;
          hiddenWorld.push(obj);
        }
      });
      for (const sr of shipPass.roots) {
        sr.visible = true;
        sr.traverse((ch) => { ch.visible = true; });
      }
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(scene, camera);
      renderer.autoClear = prevAutoClear;
      scene.background = prevBg;
      renderer.setClearColor(prevClearCol, prevClearAlpha);
      for (const obj of hiddenWorld) obj.visible = true;

      // 3. Композитим пиксельные корабли с контуром обратно в rtScene (до HDR Bloom)
      fsMesh.material = shipPixelCompMat;
      renderer.setRenderTarget(rtScene);
      const ac2 = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(fsScene, fsCam);
      renderer.autoClear = ac2;
    }

    // 1. Bright-pass -> HalfA
    fsMesh.material = brightMat;
    brightMat.uniforms.tDiffuse.value = rtScene.texture;
    brightMat.uniforms.uTexel.value.set(1 / rtScene.width, 1 / rtScene.height);
    renderer.setRenderTarget(rtHalfA);
    renderer.render(fsScene, fsCam);

    // 2. Blur Half H -> HalfB, V -> HalfA
    fsMesh.material = blurMat;
    blurMat.uniforms.tDiffuse.value = rtHalfA.texture;
    blurMat.uniforms.uDir.value.set(1.6 / halfW, 0);
    renderer.setRenderTarget(rtHalfB);
    renderer.render(fsScene, fsCam);

    blurMat.uniforms.tDiffuse.value = rtHalfB.texture;
    blurMat.uniforms.uDir.value.set(0, 1.6 / halfH);
    renderer.setRenderTarget(rtHalfA);
    renderer.render(fsScene, fsCam);

    // 3. Downscale + Blur Quarter H -> QuarterB, V -> QuarterA
    blurMat.uniforms.tDiffuse.value = rtHalfA.texture;
    blurMat.uniforms.uDir.value.set(2.2 / quarterW, 0);
    renderer.setRenderTarget(rtQuarterB);
    renderer.render(fsScene, fsCam);

    blurMat.uniforms.tDiffuse.value = rtQuarterB.texture;
    blurMat.uniforms.uDir.value.set(0, 2.2 / quarterH);
    renderer.setRenderTarget(rtQuarterA);
    renderer.render(fsScene, fsCam);

    // Test the chosen star's apparent disc against
    // foreground bodies, so a hidden star cannot illuminate the lens.
    const screen = lensMat.uniforms.uSunScreen.value;
    const sunRadius = sunState?.radius ?? 0;
    const sunPosition = sunState?.group.position;
    sunView.copy(sunPosition ?? blocker.set(0, 0, 0)).applyMatrix4(camera.matrixWorldInverse);
    const depth = -sunView.z;
    let visible = 0;
    if (depth > 0 && sunRadius > 0) {
      sunView.applyMatrix4(camera.projectionMatrix);
      const edge = Math.max(Math.abs(sunView.x), Math.abs(sunView.y));
      visible = (1 - THREE.MathUtils.smoothstep(edge, 0.88, 1.08)) *
        THREE.MathUtils.smoothstep(sunRadius / depth, 0.006, 0.085);
      const line = sunRay.subVectors(camera.position, sunPosition);
      for (const state of bodies) {
        if (!visible) break;
        if (state === sunState) continue;
        blocker.subVectors(state.group.position, sunPosition);
        const t = 1 - blocker.dot(line) / line.lengthSq();
        if (t <= 0 || t >= 1) continue;
        const miss = blocker.addScaledVector(line, t - 1).length();
        const disc = t * sunRadius;
        const r = state.radius;
        const overlap = 1 - THREE.MathUtils.smoothstep(miss, Math.abs(r - disc), r + disc);
        visible *= 1 - overlap * Math.min(1, (r / disc) ** 2);
      }
    }
    compositeMat.uniforms.tLens.value = null;
    if (visible > 0 && star?.lensColor?.userData.loaded && star.lensDirt?.userData.loaded) {
      screen.set(0.5 + sunView.x * 0.5, 0.5 + sunView.y * 0.5, visible);
      lensMat.uniforms.uAspect.value = rtScene.width / rtScene.height;
      fsMesh.material = lensMat;
      lensMat.uniforms.tLensColor.value = star.lensColor;
      lensMat.uniforms.tLensDirt.value = star.lensDirt;
      lensMat.uniforms.uSolar.value = star.solar ? 1 : 0;
      const material = sunState.body.starMaterial;
      lensMat.uniforms.uTint.value.set(material?.emissionTint ?? material?.coronaColor ?? '#ffffff');
      lensMat.uniforms.uShift.value = 1.5 / quarterW;
      renderer.setRenderTarget(rtQuarterB);
      renderer.render(fsScene, fsCam);
      compositeMat.uniforms.tLens.value = rtQuarterB.texture;
    }

    // Composite + Uncharted 2 ToneMap -> Screen
    fsMesh.material = compositeMat;
    compositeMat.uniforms.tScene.value = rtScene.texture;
    compositeMat.uniforms.tBloomHalf.value = rtHalfA.texture;
    compositeMat.uniforms.tBloomQuarter.value = rtQuarterA.texture;
    renderer.setRenderTarget(null);
    renderer.render(fsScene, fsCam);
  }

  function dispose() {
    rtScene.dispose();
    rtHalfA.dispose();
    rtHalfB.dispose();
    rtQuarterA.dispose();
    rtQuarterB.dispose();
    rtShips.dispose();
    fsGeo.dispose();
    brightMat.dispose();
    blurMat.dispose();
    lensMat.dispose();
    compositeMat.dispose();
    shipPixelCompMat.dispose();
    depthOnlyMat.dispose();
  }

  function setColorLut(texture) {
    compositeMat.uniforms.tColorLut.value = texture;
    compositeMat.uniforms.uUseLut.value = true;
    compositeMat.uniforms.uExposure.value = 1.55;
  }
  return { resize, render, dispose, setColorLut };
}

/**
 * Создаёт 3D-сцену звёздной системы в контейнере и возвращает контроллер управления.
 */
export function createSystem3DView(container, systemData, options = {}) {
  const assetBase = options.assetBase || './';
  const isSol = systemData.slug === 'sol';
  const preserveAbyss = false;
  let dprCap = options.dprCap || 1.5;
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : () => {};
  const onContextLost = typeof options.onContextLost === 'function' ? options.onContextLost : () => {};

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  // On Android each info log can force a synchronous round trip to the GPU.
  // The local Three.js hook only queues programs that passed LINK_STATUS.
  const programLogs = [];
  let logTask = null;
  const idleLogs = typeof window.requestIdleCallback === 'function';
  function scheduleLog() {
    if (logTask !== null || !programLogs.length) return;
    logTask = idleLogs
      ? window.requestIdleCallback(readLog, { timeout: 500 })
      : setTimeout(readLog, 50);
  }
  function readLog() {
    logTask = null;
    programLogs.shift()?.();
    scheduleLog();
  }
  function clearLogs() {
    if (logTask !== null) {
      if (idleLogs) window.cancelIdleCallback(logTask);
      else clearTimeout(logTask);
    }
    logTask = null;
    programLogs.length = 0;
  }
  renderer.debug.deferProgramLogs = read => {
    programLogs.push(read);
    scheduleLog();
  };
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));

  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy() || 1);
  const gl = renderer.getContext();
  const hasFloatRT = renderer.capabilities.isWebGL2
    ? !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
    : !!gl.getExtension('EXT_color_buffer_half_float');
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && window.innerWidth < 1024);

  let useBloom = hasFloatRT;
  let bloom = null;
  if (useBloom) {
    try {
      bloom = createBloomPipeline(renderer, { isMobile });
    } catch (e) {
      useBloom = false;
    }
  }
  if (!useBloom) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.35;
  }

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
  labelsLayer.className = 'sys3d-labels' + (options.labelsVisible === false ? ' labels-hidden' : '');
  container.appendChild(labelsLayer);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(SYSTEM_FOV, 1, 0.5, 5000);
  camera.position.set(0, 310, 410);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.18;
  controls.minDistance = 4;
  controls.maxDistance = 1400;
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI * 0.82;
  controls.screenSpacePanning = false;

  // Ресурсы для последующего dispose()
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const textureCache = new Map();
  let pendingLoads = 0;

  // 1×1 белая fallback-текстура для необязательных семплеров
  const fallbackTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  fallbackTex.needsUpdate = true;
  textures.add(fallbackTex);

  // One queue for all images, including the six independent faces of each cube.
  const version = new URL(import.meta.url).searchParams.get('v');
  const queue = [];
  const readyImages = [];
  const sourceBitmaps = []; // Keep texture sources available for WebGL context restoration.
  let focusPaths = null;
  const active = new Set();
  const failed = new Map();
  const failedShips = new Set();
  let disposed = false;
  let retries = 0;
  function pump() {
    while (!disposed && active.size < 6 && queue.length) {
      const job = queue.shift();
      const img = new Image();
      // Маркеры приходят с готовым URL и могут иметь свою версию изображения.
      const isAsset = !(job.path instanceof URL);
      const url = isAsset ? new URL(assetBase + job.path, document.baseURI) : new URL(job.path);
      if (isAsset && version) url.searchParams.set('v', version);
      if (job.attempt) url.searchParams.set('retry', job.attempt);
      const timer = setTimeout(() => finish(false), 15000);
      let request;
      function cancel() {
        clearTimeout(timer);
        request?.abort();
        img.onload = img.onerror = null;
        active.delete(cancel);
        if (img.hasAttribute('src') && !img.complete) img.src = CANCEL_IMAGE;
      }
      function finish(ok, source = img) {
        clearTimeout(timer);
        img.onload = img.onerror = null;
        active.delete(cancel);
        if (ok && isMobile) {
          // A warm cache can deliver dozens of images before the next draw.
          // Focus may have changed while decode() was still pending.
          if (source !== img) sourceBitmaps.push(source);
          const item = { job, img: source };
          if (followTarget && focusPaths?.has(job.path)) readyImages.unshift(item);
          else readyImages.push(item);
        } else if (ok) {
          pendingLoads--;
          job.ready(img);
        } else {
          cancel();
          if (job.attempt < 2) {
            retries++;
            job.attempt++;
            queue.push(job);
          } else {
            pendingLoads--;
            failed.set(job.path, job);
          }
        }
        pump();
      }
      active.add(cancel);
      img.onload = async () => {
        if (!isMobile) return finish(true);
        // Decode before creating a bitmap. This keeps work on the six
        // incoming sky faces from delaying the first camera gesture.
        if (img.decode) {
          try { await img.decode(); } catch { /* onload already succeeded */ }
          if (!active.has(cancel)) return;
        }
        // Three uploads the complete preview cube at once. Prepare its faces
        // before that draw, with the same orientation as CubeTexture.
        if (job.cube?.sky && typeof createImageBitmap === 'function') {
          let bitmap;
          try {
            bitmap = await createImageBitmap(img, {
              imageOrientation: 'none', colorSpaceConversion: 'none', premultiplyAlpha: 'none',
            });
          } catch { /* Older WebViews can still use the loaded Image. */ }
          if (!active.has(cancel)) return bitmap?.close();
          if (bitmap) return finish(true, bitmap);
        }
        finish(true);
      };
      img.onerror = () => finish(false);
      if (isAsset) img.crossOrigin = 'anonymous';
      // A large structure atlas can spend a whole frame in texSubImage2D.
      // Decode the original bytes with the orientation of a regular Texture.
      async function loadAtlas() {
        let bitmap;
        try {
          const response = await fetch(url, { signal: request.signal });
          if (!active.has(cancel)) return;
          if (!response.ok) return finish(false);
          const blob = await response.blob();
          if (!active.has(cancel)) return;
          bitmap = await createImageBitmap(blob, {
            imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none',
          });
        } catch {
          if (active.has(cancel)) img.src = url.href;
          return;
        }
        if (!active.has(cancel)) return bitmap.close();
        finish(true, bitmap);
      }
      if (isMobile && isAsset && job.path.startsWith('assets/structures/tex/') &&
          typeof createImageBitmap === 'function') {
        request = new AbortController();
        loadAtlas();
      } else {
        img.src = url.href;
      }
    }
  }

  function enqueue(path, ready, priority, cube = null) {
    pendingLoads++;
    queue.push({ path, ready, priority, cube, attempt: 0 });
  }

  function prioritize(paths) {
    for (const [path, job] of failed) {
      if (!paths || paths.has(path)) {
        failed.delete(path);
        enqueue(path, job.ready, job.priority, job.cube);
      }
    }
    const rank = job => paths?.has(job.path) ? -1 : job.priority;
    queue.sort((a, b) => rank(a) - rank(b));
    if (paths) {
      focusPaths = paths;
      readyImages.sort((a, b) => rank(a.job) - rank(b.job));
    }
    pump();
  }
  const onOnline = () => { progressive.retry(); prioritize(); };
  window.addEventListener('online', onOnline);

  function bodyMap(path, ...args) {
    const tex = loadCachedTexture('preview/' + path, ...args);
    tex.userData.detailPath = path;
    return tex;
  }

  function loadCachedTexture(relUrl, srgb = true, repeatY = false, onLoad = null, priority = 2) {
    const key = `${relUrl}|${srgb}|${repeatY}`;
    let tex = textureCache.get(key);
    if (!tex) {
      tex = new THREE.Texture();
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = repeatY ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = maxAniso;
      tex.userData.listeners = [];
      textureCache.set(key, tex);
      textures.add(tex);
      enqueue(relUrl, img => {
        tex.image = img;
        tex.needsUpdate = true;
        tex.userData.loaded = true;
        for (const cb of tex.userData.listeners.splice(0)) cb(tex);
      }, priority);
    }
    if (onLoad) tex.userData.listeners.push(onLoad);
    return tex;
  }

  function loadCubemap(faces, srgb = true, priority = 0, sky = false) {
    const cubeTex = new THREE.CubeTexture();
    const cube = { remaining: 6, sky };
    ['px', 'nx', 'py', 'ny', 'pz', 'nz'].forEach((face, i) => {
      enqueue(faces[face], img => {
        cubeTex.images[i] = img;
        if (--cube.remaining === 0) cubeTex.needsUpdate = true;
      }, priority, cube);
    });
    cubeTex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    textures.add(cubeTex);
    return cubeTex;
  }

  // Скайбокс (порядок Three.js CubeTextureLoader: px, nx, py, ny, pz, nz)
  if (systemData.skybox) {
    const small = Object.fromEntries(Object.entries(systemData.skybox).map(([k, v]) => [k, 'preview/' + v]));
    scene.background = loadCubemap(small, true, 0, true);
    const warmNebula = systemData.slug === 'компас_хора' || systemData.slug === 'кхар-ра';
    const defaultIntensity = isSol ? 0.34 : 0.78;
    scene.backgroundIntensity = systemData.backgroundIntensity ?? defaultIntensity * (warmNebula ? 1.12 : 1);
  } else {
    scene.background = new THREE.Color(0x05070e);
  }

  const progressive = createProgressive(renderer, scene, camera, systemData.skybox, scene.background, assetBase, version, isMobile);
  const envMapTex = systemData.envMap ? loadCubemap(systemData.envMap, true, 2) : null;
  const lightingCfg = { ...systemData.lighting };
  if (useBloom && lightingCfg.colorLut) {
    const lut = loadCachedTexture(lightingCfg.colorLut, false, false, tex => bloom.setColorLut(tex), 0);
    lut.flipY = false;
    lut.generateMipmaps = false;
    lut.minFilter = THREE.LinearFilter;
    lut.wrapS = THREE.ClampToEdgeWrapping;
    lut.anisotropy = 1;
  }
  if (isSol) {
    // Уже откалиброванные цвета стенда Солнца в его рендерере иные, чем в игре.
    lightingCfg.starColor = '#fff0da';
    lightingCfg.ambientColor = '#576272';
  } else if (!(useBloom && lightingCfg.colorLut) && lightingCfg.starColor && lightingCfg.colorGrade) {
    lightingCfg.starColor = new THREE.Color(lightingCfg.starColor)
      .multiply(new THREE.Color(lightingCfg.colorGrade));
  }
  const lightOffset = new THREE.Vector3(...(lightingCfg.sourceOffset ?? [0, 0, 0]));
  const lightPosition = new THREE.Vector3();
  const debrisExclusions = systemData.bodies.filter(b => b.starKind === 'blackHole')
    .map(b => ({ x: b.x, z: b.y, radius: bodyRadius(b) * 4.5 }));
  for (const mesh of createSystemDust(systemData.dust ?? [], loadCachedTexture, debrisExclusions)) scene.add(mesh);

  // Загружаем текстуры звезды из Stellaris
  let starMatBundle = null;
  // A black hole with a disk uses its own material instead of stellar flares.
  const needsStarTextures = systemData.bodies.some(b =>
    b.isStar && (b.starKind !== 'blackHole' || b.starMaterial?.noDisk));
  if (systemData.starMaterial && needsStarTextures) {
    const sm = systemData.starMaterial;
    starMatBundle = {
      solar: isSol,
      lavaNoiseTex: sm.lavaNoise ? loadCubemap(sm.lavaNoise, false) : null,
      lavaDiffTex: sm.lavaDiffuse ? loadCachedTexture(sm.lavaDiffuse, false, true) : null,
      stoneDiffTex: sm.stoneDiffuse ? loadCachedTexture(sm.stoneDiffuse, false, true) : null,
      fireTex: sm.surfaceFire ? loadCachedTexture(sm.surfaceFire, false, false, null, 0) : null,
      lensColor: useBloom && sm.lensColor ? loadCachedTexture(sm.lensColor, false) : null,
      lensDirt: useBloom && sm.lensDirt ? loadCachedTexture(sm.lensDirt, false) : null,
      flaresTex: sm.flares ? loadCachedTexture(sm.flares, true, false) : null,
      flareWideTex: sm.flareWide ? loadCachedTexture(sm.flareWide, true, false) : null,
    };
  }

  const closeSphere = new THREE.SphereGeometry(1, 96, 64);
  const highSphere = new THREE.SphereGeometry(1, 56, 40);
  const medSphere = new THREE.SphereGeometry(1, 32, 24);
  geometries.add(closeSphere);
  geometries.add(highSphere);
  geometries.add(medSphere);


  const states = new Map();
  const bodies = systemData.bodies.map(body => {
    const baseRadius = bodyRadius(body);
    const sol = isSol ? SOL_BODIES[body.rawName] : null;
    const period = body.isMoon ? sol?.[2] : isSol ? SOL_ORBITS.get(body.orbit)?.[0] : null;
    const state = {
      body, sol, baseRadius, radius: baseRadius, orbit: body.orbit,
      omega: period ? (TAU / period) * ORBIT_SPEED_SCALE : orbitOmega(body.orbit, body.isMoon),
      group: new THREE.Group(), moons: [],
      orbitQuat: new THREE.Quaternion(),
      equatorQuat: new THREE.Quaternion(),
      tiltQuat: new THREE.Quaternion(),
      spinSign: 1,
      isSatellite: false,
      hasOrbitLine: false,
    };
    states.set(body.id, state);
    return state;
  });
  const stars = bodies.filter(state => state.body.isStar);
  const primary = stars.find(state => state.body.id === lightingCfg.sourceId) ?? stars[0];
  const lensStar = primary?.body.starKind === 'blackHole' ? null : primary;
  const centralStarState = stars.length === 1
    ? stars[0]
    : (stars.find(s => Math.hypot(s.body.x, s.body.y) < 1.0) ?? null);
  const orbitCenter = { x: centralStarState?.body.x ?? 0, z: centralStarState?.body.y ?? 0 };
  for (const state of bodies) {
    const { body } = state;
    state.parent = states.get(body.moonOf);
    state.parent?.moons.push(state);
    state.isSatellite = Boolean(state.parent && !state.parent.body.isStar);
    if (body.isMoon && state.parent && state.baseRadius > state.parent.baseRadius * 0.72) {
      state.baseRadius = state.parent.baseRadius * 0.72;
      state.radius = state.baseRadius;
    }
    state.dx = body.x - (state.parent?.body.x ?? orbitCenter.x);
    state.dz = body.y - (state.parent?.body.y ?? orbitCenter.z);
    state.savedRadius = Math.hypot(state.dx, state.dz);
    // The save's orbit can be local to a distant companion or station. Preserve
    // the saved position and measure the circle from the center used by this view.
    state.baseOrbit = Math.abs(body.orbit - state.savedRadius) <= Math.max(0.1, state.savedRadius * 0.02)
      ? body.orbit : state.savedRadius;
    if (!isSol && !body.isStar) state.omega = orbitOmega(state.baseOrbit, state.isSatellite);
    if (!body.isStar) state.hasOrbitLine = state.savedRadius > 0;
  }
  if (stars.length === 1) {
    stars[0].omega = 0;
    stars[0].hasOrbitLine = false;
  } else if (centralStarState) {
    for (const s of stars) {
      if (s === centralStarState) {
        s.omega = 0;
        s.hasOrbitLine = false;
      } else {
        s.omega = orbitOmega(s.baseOrbit, false);
        s.hasOrbitLine = s.savedRadius > 0;
      }
    }
  } else {
    const clusterStars = stars.filter(s => s.savedRadius <= 80);
    const avgClusterOrbit = clusterStars.length
      ? clusterStars.reduce((sum, s) => sum + s.baseOrbit, 0) / clusterStars.length
      : 0;
    const clusterOmega = orbitOmega(avgClusterOrbit, false);
    for (const s of stars) {
      if (s.savedRadius <= 80) {
        s.omega = clusterOmega;
        s.hasOrbitLine = false;
      } else {
        s.omega = orbitOmega(s.baseOrbit, false);
        s.hasOrbitLine = true;
      }
    }
  }

  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  for (const state of bodies) {
    if (state.isSatellite) continue;
    const b = state.body;
    state.spinSign = NEGATIVE_LOCAL_SPIN.has(b.rawName) ? -1 : 1;
    if ((b.isStar && b.starKind !== 'brownDwarf') || b.structure || b.planetClass === 'pc_habitat') {
      state.tiltQuat.identity();
      state.equatorQuat.identity();
      continue;
    }
    if (isSol) {
      const seed = bodySeed(b.id);
      const az = TAU * seed;
      const tiltRad = THREE.MathUtils.degToRad(state.sol?.[1] ?? (3 + 19 * seed));
      tmpEuler.set(0, az, tiltRad, 'YXZ');
      state.tiltQuat.setFromEuler(tmpEuler);
      state.equatorQuat.copy(planeTiltQuat(az, tiltRad));
    } else {
      const az = TAU * bodySeed(`${b.id}:az`);
      const tiltDeg = b.starKind === 'brownDwarf'
        ? 3 + 19 * bodySeed(`${b.id}:tilt`)
        : planetAxialTiltDeg(b, state.baseOrbit);
      const tiltRad = THREE.MathUtils.degToRad(tiltDeg);
      tmpEuler.set(0, az, tiltRad, 'YXZ');
      state.tiltQuat.setFromEuler(tmpEuler);
      state.equatorQuat.copy(planeTiltQuat(az, tiltRad));
      if (!b.isStar && tiltDeg < 80 && bodySeed(`${b.id}:spin`) < 0.12) {
        state.spinSign = -1;
      }
    }
  }
  for (const state of bodies) {
    if (!state.isSatellite) continue;
    const b = state.body;
    state.spinSign = NEGATIVE_LOCAL_SPIN.has(b.rawName) ? -1 : 1;
    if (isSol) {
      const incDeg = SOL_MOON_INCLINATIONS[b.rawName] ?? 1.0;
      const node = TAU * bodySeed(`${b.rawName || b.id}:node`);
      const localTilt = planeTiltQuat(node, THREE.MathUtils.degToRad(incDeg));
      if (b.rawName === 'NAME_Luna') {
        state.orbitQuat.copy(localTilt);
      } else {
        state.orbitQuat.copy(state.parent.equatorQuat).multiply(localTilt);
      }
      if (state.sol?.[1] != null) {
        const seed = bodySeed(b.id);
        const az = TAU * seed;
        const tiltRad = THREE.MathUtils.degToRad(state.sol[1]);
        tmpEuler.set(0, az, tiltRad, 'YXZ');
        state.tiltQuat.setFromEuler(tmpEuler);
      } else {
        state.tiltQuat.copy(state.orbitQuat);
      }
    } else {
      const node = TAU * bodySeed(`${b.id}:orbNode`);
      const incSeed = bodySeed(`${b.id}:orbInc`);
      const sMode = bodySeed(`${b.id}:orbMode`);
      const nearParentRing = state.parent.body.hasRing &&
        state.savedRadius <= state.parent.baseRadius * (state.parent.body.ringOuter || 2.68) * 1.18;
      if (nearParentRing) {
        const incRad = THREE.MathUtils.degToRad(0.6 + 1.6 * incSeed);
        state.orbitQuat.copy(state.parent.equatorQuat).multiply(planeTiltQuat(node, incRad));
      } else if (sMode >= 0.72 && !b.planetClass?.includes('habitat')) {
        const incRad = THREE.MathUtils.degToRad(18 + 27 * incSeed);
        state.orbitQuat.copy(planeTiltQuat(node, incRad));
        if (sMode >= 0.86) state.omega = -Math.abs(state.omega);
      } else {
        const incRad = THREE.MathUtils.degToRad(6 + 12 * incSeed);
        state.orbitQuat.copy(state.parent.equatorQuat).multiply(planeTiltQuat(node, incRad));
      }
      if (b.structure || b.planetClass === 'pc_habitat') {
        state.tiltQuat.identity();
      } else {
        const devAz = TAU * bodySeed(`${b.id}:az`);
        const devRad = THREE.MathUtils.degToRad(1 + 9 * bodySeed(`${b.id}:tilt`));
        state.tiltQuat.copy(state.orbitQuat).multiply(planeTiltQuat(devAz, devRad));
      }
    }
    state.equatorQuat.copy(state.tiltQuat);
  }

  const planets = bodies.filter(state => !state.body.isStar && !state.parent);
  const beltStates = [];
  const orbitLines = [];
  const orbitByRadius = new Map();
  const followers = [];
  let corridors = [];
  let systemEdge = 0;
  let scaleMode = 'realspace';
  let orbitTime = 0;
  let orbitsPaused = !!options.markers;

  const orbitVec = new THREE.Vector3();
  function bodyPosition(state, time) {
    const { body } = state;
    if (body.isStar && state.omega === 0) return { x: body.x, y: 0, z: body.y };
    const center = state.parent ? bodyPosition(state.parent, time) : { x: orbitCenter.x, y: 0, z: orbitCenter.z };
    const ratio = state.savedRadius ? state.orbit / state.savedRadius : 1;
    const flat = rotateXZ(state.dx * ratio, state.dz * ratio, state.omega * time);
    if (state.isSatellite) {
      orbitVec.set(flat.x, 0, flat.z).applyQuaternion(state.orbitQuat);
      return { x: center.x + orbitVec.x, y: center.y + orbitVec.y, z: center.z + orbitVec.z };
    }
    return { x: center.x + flat.x, y: center.y, z: center.z + flat.z };
  }

  function outerRadius(state) {
    const ringOuter = state.body.hasRing ? (state.body.ringOuter || 2.68) : 1;
    return Math.max(state.radius * ringOuter, ...state.moons.map(m => m.orbit + outerRadius(m)));
  }

  function layoutOrbits(items, innerEdge, moons) {
    const byOrbit = new Map();
    for (const state of items) {
      const base = isSol ? state.body.orbit : state.baseOrbit;
      if (!byOrbit.has(base)) byOrbit.set(base, []);
      byOrbit.get(base).push(state);
    }
    let edge = innerEdge;
    for (const [base, group] of [...byOrbit].sort((a, b) => a[0] - b[0])) {
      const extent = Math.max(...group.map(outerRadius));
      const known = moons ? group[0].sol?.[3] : isSol ? SOL_ORBITS.get(base)?.[1] : null;
      let next = base;
      if (scaleMode === 'realistic') {
        next = known ?? Math.max(base * (moons ? 1.15 : 1.3), edge + extent + (moons ? 0.8 : 3));
        if (known == null) {
          // Co-orbital bodies keep their angles. Widen the ring to give each pair room.
          for (const [i, a] of group.entries()) {
            const aAngle = Math.atan2(a.dz, a.dx);
            for (const b of group.slice(i + 1)) {
              const chord = 2 * Math.abs(Math.sin((aAngle - Math.atan2(b.dz, b.dx)) / 2));
              if (chord > 0) next = Math.max(next, (outerRadius(a) + outerRadius(b) + 1) / chord);
            }
          }
        }
      }
      edge = Math.max(edge, next + extent);
      for (const state of group) state.orbit = scaleMode === 'realspace' ? state.savedRadius : next;
      if (!moons) orbitByRadius.set(base, next);
      if (scaleMode === 'realspace') edge = Math.max(edge, ...group.map(state => state.orbit + outerRadius(state)));
    }
    return edge;
  }

  function mapOrbit(radius, inverse = false) {
    if (scaleMode === 'realspace') return radius;
    const from = inverse ? 'orbit' : 'baseOrbit';
    const to = inverse ? 'baseOrbit' : 'orbit';
    let low = { orbit: 0, baseOrbit: 0 };
    for (const high of corridors) {
      if (radius <= high[from]) {
        return THREE.MathUtils.lerp(low[to], high[to], (radius - low[from]) / (high[from] - low[from]));
      }
      low = high;
    }
    return low[from] ? radius * low[to] / low[from] : radius;
  }

  function maxMoonOrbit(state) {
    return Math.max(0, ...state.moons.map(m => m.savedRadius));
  }

  function orbitalZone(radius) {
    let selected = null;
    let nearest = Infinity;
    for (const corridor of corridors) {
      const d = Math.abs(radius - corridor.baseOrbit);
      if (d <= corridor.width && d < nearest) {
        selected = corridor;
        nearest = d;
      }
    }
    if (selected) return selected.omega;
    const next = corridors.findIndex(c => c.baseOrbit > radius);
    if (next === 0) return corridors[0].omega;
    if (next < 0) return corridors.at(-1)?.omega ?? orbitOmega(radius, false);
    const lo = corridors[next - 1];
    const hi = corridors[next];
    return THREE.MathUtils.lerp(lo.omega, hi.omega,
      (radius - lo.baseOrbit) / (hi.baseOrbit - lo.baseOrbit));
  }

  function capturePlanet(x, z) {
    let captured = null;
    let nearest = Infinity;
    for (const state of planets) {
      const distance = Math.hypot(x - state.body.x, z - state.body.y);
      if (distance < nearest && distance <= Math.max(state.baseRadius * 4.5, maxMoonOrbit(state) + 6)) {
        captured = state;
        nearest = distance;
      }
    }
    return captured;
  }

  function fromBaseCoords(x, z, time) {
    const planet = capturePlanet(x, z);
    if (planet) {
      const center = bodyPosition(planet, time);
      const dx = x - planet.body.x;
      const dz = z - planet.body.y;
      const distance = Math.hypot(dx, dz);
      const ratio = planet.radius / planet.baseRadius;
      const anchored = followers.some(({ body }) => body.x === x && body.y === z);
      if (anchored && !distance) return { x: center.x + planet.radius + 1.5, z: center.z };
      const factor = anchored ? Math.max(ratio, (planet.radius + 1.5) / distance) : ratio;
      return { x: center.x + dx * factor, z: center.z + dz * factor };
    }
    const { x: cx, z: cz } = orbitCenter;
    const radius = Math.hypot(x - cx, z - cz);
    const ratio = radius ? mapOrbit(radius) / radius : 1;
    const offset = rotateXZ((x - cx) * ratio, (z - cz) * ratio, orbitalZone(radius) * time);
    return { x: cx + offset.x, z: cz + offset.z };
  }

  function toBaseCoords(x, z, time) {
    // Zones can overlap as they move. Prefer a registered anchor at its live
    // position, then a planet zone whose inverse lands in that same zone.
    for (const { body } of followers) {
      const p = fromBaseCoords(body.x, body.y, time);
      if (Math.hypot(p.x - x, p.z - z) < 1e-6) return { x: body.x, z: body.y };
    }
    for (const state of planets) {
      const center = bodyPosition(state, time);
      const dx = x - center.x;
      const dz = z - center.z;
      const ratio = state.baseRadius / state.radius;
      const base = { x: state.body.x + dx * ratio, z: state.body.y + dz * ratio };
      if (capturePlanet(base.x, base.z) === state) return base;
    }
    const { x: cx, z: cz } = orbitCenter;
    const radius = Math.hypot(x - cx, z - cz);
    const baseRadius = mapOrbit(radius, true);
    const ratio = radius ? baseRadius / radius : 1;
    const offset = rotateXZ((x - cx) * ratio, (z - cz) * ratio, -orbitalZone(baseRadius) * time);
    return { x: cx + offset.x, z: cz + offset.z };
  }

  // Единая круглая пылинка для поясов астероидов и приглушённого дальнего звёздного поля
  const dustTex = makeDustTexture();
  textures.add(dustTex);
  const starfield = makeStarfield(dustTex, 600);
  geometries.add(starfield.geo);
  materials.add(starfield.mat);
  scene.add(new THREE.Points(starfield.geo, starfield.mat));

  const pickables = [];
  const structureJobs = [];
  const structureRoots = [];
  const structureInstances = [];
  const structureAbort = new AbortController();
  const failedStructures = new Set();
  let pendingStructures = 0;
  const markerLab = !!options.markers;
  const worldMarkers = Array.isArray(options.worldMarkers) ? options.worldMarkers : [];
  const showDemoPhenom = options.showDemoPhenom !== false && isSol;
  const needMarkers = markerLab || showDemoPhenom || worldMarkers.length > 0;
  const markers = needMarkers
    ? createMarkers(scene, textures, pickables, {
      lab: markerLab,
      points: worldMarkers,
      geometries,
      showDemoPhenom,
      loadArt: (path, ready) => enqueue(path, ready, 1),
      loadUrl: (url, ready) => enqueue(url, ready, 1),
    }) : null;
  if (markers?.phenom && !markerLab) {
    const state = { body: phenomMarker, group: markers.phenom.group, baseRadius: 4.3, baseY: 0 };
    states.set(phenomMarker.id, state);
    followers.push(state);
  }
  const animated = [];
  const starShaders = [];
  const trafficShaders = [];
  const flareSprites = [];
  const fadeItems = [];
  const instancedBelts = [];
  const labelItems = [];
  if (markers?.worldItems?.length) {
    for (const item of markers.worldItems) {
      const r = 1.25 * (item.baseScale ?? item.scale ?? 1);
      const state = { body: item.body, group: item.group, markerItem: item, baseRadius: r, radius: r, baseY: 0 };
      states.set(item.body.id, state);
      followers.push(state);
      if (!item.body.minor) {
        const el = document.createElement('div');
        el.className = 'sys3d-label is-marker';
        el.textContent = item.body.name;
        if (item.body.groupSize) {
          const count = document.createElement('span');
          count.className = 'group-total';
          count.textContent = item.body.groupSize;
          el.appendChild(count);
        }
        labelsLayer.appendChild(el);
        labelItems.push({ body: item.body, group: item.group, state, el, lastVis: null, lastX: -9999, lastY: -9999 });
      }
    }
  }
  const orbitCache = new Map();
  const orbitGeometry = makeOrbitGeometry(1, 256);
  geometries.add(orbitGeometry);
  const shipRoots = [];
  const shipMaterials = [];
  const shipAnimated = [];
  let shipStyle = options.shipStyle === 'mina' ? 'mina' : 'pbr';

  if (systemData.abyssBoundary) {
    const abTex = loadCachedTexture('assets/star/cloud.webp', true, true, null, 1);
    const boundary = createAbyssBoundary(systemData.abyssBoundary, abTex);
    for (const g of boundary.geometries) geometries.add(g);
    for (const m of boundary.materials) {
      materials.add(m);
      starShaders.push(m);
    }
    scene.add(boundary.group);
  }

  // Объёмные 3D-пояса астероидов (InstancedMesh, 1 draw call на пояс)
  const belts = systemData.belts || [];
  if (belts.length) {
    for (const belt of belts) {
      const isOuterIce = belt.type ? belt.type === 'icy_asteroid_belt' : belt.radius > 300;
      const type = isOuterIce ? 'pc_ice_asteroid' : 'pc_asteroid';
      const rock = systemData.bodies.find(b => b.planetClass === type && isAsteroid(b) && b.texture);
      // A belt can exist without any individually named asteroids of its type.
      const atlas = isOuterIce ? 'ice_asteroids' : 'asteroid';
      const rockTex = bodyMap(rock?.texture ?? `assets/planets/${atlas}_2048.webp`, true, false, null, 1);
      const ab = createAsteroidBeltMesh(belt.radius, belt.width || 18, belt.count || 420, isOuterIce, rockTex, dustTex, lightingCfg, lightPosition);
      geometries.add(ab.geo);
      materials.add(ab.mat);
      instancedBelts.push(ab.mesh);
      geometries.add(ab.dust.geometry);
      materials.add(ab.dust.material);
      scene.add(ab.group);
      const baseOrbit = belt.radius;
      const period = isSol ? SOL_ORBITS.get(baseOrbit)?.[0] : null;
      const state = { ...ab, baseOrbit, width: belt.width || 18, radius: 0, orbit: baseOrbit,
        omega: period ? (TAU / period) * ORBIT_SPEED_SCALE : orbitOmega(baseOrbit, false) };
      beltStates.push(state);
      progressive.register(state, [ab.mat.uniforms.uRock]);
      states.set(`belt_${baseOrbit}`, state);
    }
  }

  for (const state of bodies) {
    const b = state.body;
    const r = state.baseRadius;
    const px = b.x;
    const pz = b.y;

    // Радиус линии и радиус движения берутся из одного состояния.
    if (state.hasOrbitLine) {
      const parentKey = state.parent?.body.id ?? 'center';
      const key = state.isSatellite
        ? `${parentKey}:sat:${b.id}`
        : `${parentKey}:flat:${state.baseOrbit.toFixed(3)}`;
      let loop = orbitCache.get(key);
      if (!loop) {
        const oMat = new THREE.LineBasicMaterial({
          ...blendByOpacity,
          color: state.isSatellite ? 0x6f87a6 : 0x7b96b8,
          transparent: true,
          opacity: state.isSatellite ? 0.22 : isSol ? 0.34 : 0.48,
          depthWrite: false,
        });
        materials.add(oMat);
        loop = new THREE.LineLoop(orbitGeometry, oMat);
        if (state.isSatellite) loop.quaternion.copy(state.orbitQuat);
        orbitCache.set(key, loop);
        orbitLines.push({ state, loop });
        scene.add(loop);
      }
      state.orbitLine = loop;
    }

    const { group } = state;
    const tiltGroup = new THREE.Group();
    tiltGroup.rotation.order = 'YXZ';
    tiltGroup.quaternion.copy(state.tiltQuat);
    state.visual = tiltGroup;
    group.add(tiltGroup);
    scene.add(group);

    const eclipse = eclipseSetup(state, bodies);
    state.eclipse = eclipse;

    const el = document.createElement('div');
    el.className = 'sys3d-label' + (b.isMoon ? ' is-moon' : '') + (b.isStar ? ' is-star' : '');
    el.textContent = b.name;
    labelsLayer.appendChild(el);
    labelItems.push({ body: b, group, state, el, lastVis: null, lastX: -9999, lastY: -9999 });

    if (!preserveAbyss && (b.planetClass === 'pc_broken' || b.planetClass === 'pc_habitat' || b.structure)) {
      if (b.structure) structureJobs.push({ id: b.structure, state });
      if (b.planetClass === 'pc_broken' || b.planetClass === 'pc_habitat') {
        structureJobs.push({ id: b.planetClass, state });
      }
      if (b.structure || b.planetClass === 'pc_habitat') tiltGroup.rotation.set(0, 0, 0);
      if (b.planetClass === 'pc_broken') {
        if (b.atmosphere?.color) {
          const halo = { ...b.atmosphere, intensity: (b.atmosphere.intensity ?? 0.75) * 0.78 };
          const atmMat = createAtmosphereMaterial(halo, lightingCfg, eclipse, false, false);
          materials.add(atmMat);
          const atmMesh = new THREE.Mesh(medSphere, atmMat);
          atmMesh.scale.setScalar(r * 1.167);
          tiltGroup.add(atmMesh);
        }
        if (b.hasRing && b.ringTexture) {
          const ringInner = b.ringInner || 1.42;
          const ringOuter = b.ringOuter || 2.15;
          const flipV = !!b.ringFlipV;
          const rTex = loadCachedTexture(b.ringTexture, true);
          const rGeo = makeRadialRingGeometry(r * ringInner, r * ringOuter, 128, flipV);
          const rMat = createRingMaterial(
            rTex,
            b.ringBrightness ?? 1.75,
            group.position,
            r,
            eclipse.uniforms,
            b.ringTint || null,
            b.ringAlphaPow ?? 1.0,
          );
          geometries.add(rGeo);
          materials.add(rMat);
          const ringMesh = new THREE.Mesh(rGeo, rMat);
          ringMesh.rotation.x = -Math.PI / 2;
          tiltGroup.add(ringMesh);
          state.ring = { mesh: ringMesh, uniforms: rMat.uniforms };
        }
      }
      if (b.planetClass === 'pc_habitat' || b.planetClass === 'pc_broken') continue;
    }
    const palette = b.isStar ? starPalette(b, isSol) : null;
    const isBlackHole = b.starKind === 'blackHole';
    const isBrownDwarf = b.starKind === 'brownDwarf';
    const isAst = isAsteroid(b);
    const solarEarth = isSol && b.rawName === 'NAME_Earth';
    const nightLevel = solarEarth ? undefined : Math.floor(0.99 + (b.buildings ?? 0) * 4 / 14) / 3;
    let mat;
    if (isBlackHole && !preserveAbyss) {
      const reflectionMap = scene.background.isCubeTexture ? scene.background : envMapTex;
      mat = createBlackHoleMaterial(reflectionMap, palette.atmosphere, !!b.starMaterial?.noDisk);
    } else if (isBlackHole) {
      mat = new THREE.MeshBasicMaterial({ color: '#000000', toneMapped: false });
    } else if (b.isStar && !isBrownDwarf) {
      const sm = b.starMaterial ?? {};
      const surface = {
        ...starMatBundle,
        ...(sm.lavaNoise && { lavaNoiseTex: loadCubemap(sm.lavaNoise, false) }),
        ...(sm.lavaDiffuse && { lavaDiffTex: loadCachedTexture(sm.lavaDiffuse, false, true) }),
        ...(sm.stoneDiffuse && { stoneDiffTex: loadCachedTexture(sm.stoneDiffuse, false, true) }),
      };
      mat = createStarMaterial(surface, palette, b.planetClass === 'pc_b_star');
      starShaders.push(mat);
    } else {
      let pm = null;
      const diffTex = b.texture ? bodyMap(b.texture, true, false, () => {
        if (pm) fadeItems.push({ uniform: pm.uniforms.uDiffuseLoaded, start: performance.now() });
      }, 1) : null;
      const normTex = b.normalMap ? bodyMap(b.normalMap, false, false, () => {
        if (pm) pm.uniforms.uNormalLoaded.value = 1.0;
      }) : null;
      const specTex = b.specularMap ? bodyMap(b.specularMap, false, false, () => {
        if (pm) pm.uniforms.uSpecLoaded.value = 1.0;
      }) : null;
      const noPlanetEmission = b.surfaceShader === 'PdxMeshPlanetEmissive' ||
        b.surfaceShader === 'PdxMeshMoltenPlanet' || (!b.surfaceShader && b.planetClass === 'pc_molten');
      const nightTex = b.nightLights && !noPlanetEmission ? bodyMap(b.nightLights, true, false, () => {
        if (pm) pm.uniforms.uNightLoaded.value = 1.0;
      }) : null;
      // Some toxic worlds (Venus) also use the gas giant flow shader.
      const emissiveFlow = b.surfaceShader === 'PdxMeshMoltenPlanet';
      const lightsAlways = b.surfaceShader === 'PdxMeshPlanetEmissiveWithLights';
      const useFlow = emissiveFlow || (b.surfaceShader ? b.surfaceShader === 'PdxMeshGasGiant' : b.planetClass === 'pc_gas_giant');
      pm = createPlanetMaterial({
        eclipse,
        spherical: !isAst && !preserveAbyss,
        clouds: b.clouds?.map ? b.clouds : null,
        diffuse: diffTex,
        normal: normTex,
        useFlow, emissiveFlow, lightsAlways, planetClass: b.planetClass,
        hasWaterMask: !!b.hasWaterMask,
        bandRelief: b.bandRelief ?? 0,
        normalHasEmissive: !!b.normalHasEmissive,
        nightEmission: !noPlanetEmission && !lightsAlways,
        emissiveChannel: b.emissiveChannel,
        normalScale: b.normalScale,
        albedoGain: b.albedoGain,
        hazeReflection: b.hazeReflection,
        specular: specTex,
        nightLights: nightTex,
        nightLevel,
        solarEarth,
        selfGlow: isBrownDwarf ? 0.72 : 0,
        noSpecular: b.noSpecular,
        preserveAbyss,
        envMap: b.noSpecular ? null : envMapTex,
        atmosphere: b.atmosphere,
        lighting: lightingCfg,
        fallbackTex,
        fallbackColor: fallbackBodyColor(b),
      });
      if (diffTex && diffTex.userData.loaded) pm.uniforms.uDiffuseLoaded.value = 1.0;
      if (normTex && normTex.userData.loaded) pm.uniforms.uNormalLoaded.value = 1.0;
      if (specTex && specTex.userData.loaded) pm.uniforms.uSpecLoaded.value = 1.0;
      if (nightTex && nightTex.userData.loaded) pm.uniforms.uNightLoaded.value = 1.0;
      mat = pm;
      if (useFlow && normTex) {
        starShaders.push(mat);
      }
    }
    materials.add(mat);

    const bodyGeo = isAst ? asteroidGeometry(b.id, b.planetClass === 'pc_ice_asteroid', 4)
      : (b.isMoon ? medSphere : highSphere);
    if (isAst) geometries.add(bodyGeo);
    const mesh = new THREE.Mesh(bodyGeo, mat);
    if (!isAst && !preserveAbyss && (!b.isStar || isBrownDwarf)) state.surfaceMesh = mesh;
    // Write horizon depth before luminous surfaces can write alpha behind it.
    // For noDisk black holes (Abyss), draw on top of foreground mist so the void stays pitch-black.
    if (isBlackHole && !preserveAbyss) mesh.renderOrder = b.starMaterial?.noDisk ? 5 : -1;
    mesh.scale.setScalar(r);
    mesh.userData.body = b;
    tiltGroup.add(mesh);
    pickables.push(mesh);
    const spin = (b.isStar ? 0.012 : 0.032) * state.spinSign;
    animated.push({ mesh, speed: spin });

    if (isBlackHole && !b.starMaterial?.noDisk) {
      const makeDisk = preserveAbyss ? createAccretionDisk : createLensedDisk;
      const disk = makeDisk(r, palette.corona, b.starMaterial?.diskTexture
        ? loadCachedTexture(b.starMaterial.diskTexture, true, makeDisk === createLensedDisk) : fallbackTex);
      tiltGroup.add(disk);
      starShaders.push(disk.material);
      for (const ch of disk.children) {
        if (ch.geometry) geometries.add(ch.geometry);
        if (ch.material) materials.add(ch.material);
      }
      if (disk.geometry) geometries.add(disk.geometry);
      if (disk.material) materials.add(disk.material);
    } else if (b.isStar && !isBrownDwarf) {
      if (starMatBundle?.fireTex) {
        const fire = createSurfaceFire(starMatBundle.fireTex, r, palette.fire, isSol ? 2800 : 950);
        starShaders.push(fire.material);
        tiltGroup.add(fire);
      }
      // Corona falls off continuously outside the photosphere.
      const starAtmMat = createStarAtmosphereMaterial(palette.corona);
      materials.add(starAtmMat);
      const starAtmMesh = new THREE.Mesh(medSphere, starAtmMat);
      starAtmMesh.scale.setScalar(r * STAR_CORONA_SCALE);
      tiltGroup.add(starAtmMesh);

      // Анимированная оболочка солнечных всполохов (r * 1.46)
      if (starMatBundle && starMatBundle.lavaNoiseTex) {
        const starFlareMat = createStarFlaresMaterial(starMatBundle.lavaNoiseTex, palette.flare);
        materials.add(starFlareMat);
        starShaders.push(starFlareMat);
        const starFlareMesh = new THREE.Mesh(medSphere, starFlareMat);
        starFlareMesh.scale.setScalar(r * 1.46);
        tiltGroup.add(starFlareMesh);
      }

      // Протуберанцы по кромке (rs_sun_flairs)
      if (starMatBundle && starMatBundle.flaresTex) {
        for (let i = 0; i < 14; i++) {
          const ang = (i / 14) * Math.PI * 2;
          const dist = r * (1.08 + (i % 3) * 0.08);
          const baseOp = isSol ? 0.42 : 0.26;
          const baseRot = ang + Math.PI * 0.5;
          const fMat = new THREE.SpriteMaterial({
            map: starMatBundle.flaresTex,
            color: isSol ? (i % 2 === 0 ? 0xffd27a : 0xffae42) : palette.flare,
            transparent: true,
            opacity: baseOp,
            ...addByOpacity,
            depthWrite: false,
            rotation: baseRot,
          });
          materials.add(fMat);
          const sp = new THREE.Sprite(fMat);
          sp.position.set(Math.cos(ang) * dist, ((i % 5) - 2) * r * 0.14, Math.sin(ang) * dist);
          sp.scale.setScalar(r * (1.35 + (i % 3) * 0.25));
          tiltGroup.add(sp);
          flareSprites.push({ sprite: sp, mat: fMat, baseOp, baseRot, phase: i * 1.37 });
        }
      }

      // Горизонтальный солнечный блик (flare_wide из модпака)
      if (starMatBundle && starMatBundle.flareWideTex) {
        const fwMat = new THREE.SpriteMaterial({
          map: starMatBundle.flareWideTex,
          color: isSol ? 0xffe2a0 : palette.corona,
          transparent: true,
          opacity: isSol ? 0.24 : 0.14,
          ...addByOpacity,
          depthWrite: false,
        });
        materials.add(fwMat);
        const fwSprite = new THREE.Sprite(fwMat);
        fwSprite.scale.set(r * 9.0, r * 2.1, 1);
        tiltGroup.add(fwSprite);
      }
    }

    if (b.planetClass === 'pc_city') {
      const trafficTex = loadCachedTexture(b.cityTrafficTex || 'assets/planets/city_surface_ships.webp', true);
      trafficTex.wrapS = THREE.ClampToEdgeWrapping;
      trafficTex.anisotropy = 1;
      const traffic = createCityTraffic(r, trafficTex, lightPosition);
      tiltGroup.add(traffic);
      geometries.add(traffic.geometry);
      materials.add(traffic.material);
      trafficShaders.push(traffic.material);
    }

    // Облака на 1.022 R. Та же альфа задаёт тень в шейдере поверхности.
    let cloudSlot;
    if (b.clouds?.map) {
      let cMat = null;
      const cTex = bodyMap(b.clouds.map, true, false, () => {
        if (cMat) cMat.uniforms.uMapLoaded.value = 1.0;
      });
      const citySmog = !preserveAbyss && b.planetClass === 'pc_city';
      cMat = createCloudMaterial(cTex, b.clouds, lightingCfg, eclipse, citySmog);
      cloudSlot = cMat.uniforms.uMap;
      if (cTex.userData.loaded) cMat.uniforms.uMapLoaded.value = 1.0;
      materials.add(cMat);
      const cMesh = new THREE.Mesh(medSphere, cMat);
      cMesh.scale.setScalar(r * 1.022);
      tiltGroup.add(cMesh);
      animated.push({ mesh: cMesh, speed: spin + (b.clouds.speed || 0.04) });
      if (mat.uniforms?.uCloudInverse) {
        mat.uniforms.uCloudMap.value = cTex;
        mat.uniforms.uCloudLoaded = cMat.uniforms.uMapLoaded;
        // The scene matrices already include this frame's spin, tilt and orbital motion.
        mesh.onBeforeRender = () => {
          mat.uniforms.uCloudInverse.value.copy(cMesh.matrixWorld).invert();
        };
      }
    }

    // Внешняя атмосфера (BackSide r * 1.167, PixelPdxMeshAtmosphere)
    if ((!b.isStar || isBrownDwarf) && b.atmosphere?.color) {
      const halo = { ...b.atmosphere };
      if (b.entityName === 'sulfur_planet_01_entity') halo.intensity = Math.max(0.85, halo.intensity);
      const molten = b.planetClass === 'pc_molten' && (b.normalHasEmissive || b.surfaceShader === 'PdxMeshMoltenPlanet');
      // Only the outer shell needs softening. Preserve surface haze and volcanic glow.
      if (!preserveAbyss && !molten && !isBrownDwarf) {
        halo.intensity = (halo.intensity ?? 0.75) * (b.planetClass === 'pc_city' ? 0.48 : 0.80);
      }
      const atmMat = createAtmosphereMaterial(halo, lightingCfg, eclipse, molten, preserveAbyss);
      materials.add(atmMat);
      const atmMesh = new THREE.Mesh(medSphere, atmMat);
      atmMesh.scale.setScalar(r * 1.167);
      tiltGroup.add(atmMesh);
    }

    // Кольца (Real Space PdxMeshPlanetRingsRS, взаимные тени)
    if (b.hasRing && b.ringTexture) {
      const ringInner = b.ringInner || 1.42;
      const ringOuter = b.ringOuter || 2.68;
      const flipV = !!b.ringFlipV;
      const rTex = loadCachedTexture(b.ringTexture, true);
      const rGeo = makeRadialRingGeometry(r * ringInner, r * ringOuter, 128, flipV);
      const rMat = createRingMaterial(
        rTex,
        b.ringBrightness ?? (ringOuter < 2.3 ? 1.5 : 1.75),
        group.position,
        r,
        eclipse.uniforms,
        b.ringTint || null,
        b.ringAlphaPow ?? 1.0,
      );
      geometries.add(rGeo);
      materials.add(rMat);
      const ringMesh = new THREE.Mesh(rGeo, rMat);
      ringMesh.rotation.x = -Math.PI / 2;
      tiltGroup.add(ringMesh);
      state.ring = { mesh: ringMesh, uniforms: rMat.uniforms };
      if (!b.isStar) {
        mat.defines = { ...mat.defines, RING_SHADOW: 1 };
        mat.uniforms.uRingMap = { value: rTex };
        mat.uniforms.uRingNormal = { value: new THREE.Vector3() };
        mat.uniforms.uRingBody = { value: new THREE.Vector4(px, 0, pz, r) };
        mat.uniforms.uRingBounds = { value: new THREE.Vector2(ringInner, ringOuter) };
        mat.uniforms.uRingFlipV = { value: flipV ? 1.0 : 0.0 };
        state.ring.planetUniforms = mat.uniforms;
      }
    }

    const u = mat.uniforms;
    progressive.register(state, [u?.uDiffuse, u?.uSpec, u?.uNormal, u?.uCloudMap, cloudSlot, u?.uNightLights]);
  }
  // The lens material retains the preview cube. The sky mesh draws the visible background.
  if (systemData.skybox) scene.background = null;

  if (markers?.phenom && !markerLab) {
    const el = document.createElement('div');
    el.className = 'sys3d-label is-ship';
    el.textContent = phenomMarker.name;
    labelsLayer.appendChild(el);
    const state = states.get(phenomMarker.id);
    labelItems.push({ body: phenomMarker, group: state.group, state, el, lastX: -9999, lastY: -9999 });
  }

  async function fetchStructureAsset(path) {
    const url = new URL(assetBase + path, document.baseURI);
    if (version) url.searchParams.set('v', version);
    const resp = await fetch(url, { cache: 'no-cache', signal: structureAbort.signal });
    if (!resp.ok) throw new Error(`${path}: HTTP ${resp.status}`);
    return resp;
  }

  function createStructureMaterial(cfg, id, surface = null) {
    const maps = [
      ['diffuse', 'uDiffuseLoaded', true, 1],
      ['normal', 'uNormalLoaded', false, 2],
      ['specular', 'uSpecLoaded', false, 3],
    ].filter(([key]) => cfg[key]);
    const opts = { ...cfg, structure: true, normalHasEmissive: cfg.normalHasEmissive === true,
      matteRock: ['PdxMeshPlanet', 'PdxMeshTerra', 'PdxMeshClouds'].includes(cfg.shader),
      envMap: envMapTex, lighting: lightingCfg, fallbackTex, lightPosition };
    if (id === 'pc_broken') {
      opts.emissiveColor = '#ff6530';
      opts.emissiveBoost = 0.9;
    } else if (id === 'pc_habitat') {
      opts.emissiveBoost = 1.15;
    } else if (id === 'macro_test_site_ruined') {
      opts.emissiveColor = '#51dcea';
      opts.emissiveFloor = 0.41;
      opts.emissiveBoost = 1.6;
    } else if (cfg.shader === 'AlphaBlendNoDepth') {
      // The clear glass atlas is almost opaque by itself.
      opts.opacityScale = 0.32;
    }
    for (const [key, , srgb, priority] of maps) {
      // Only planet skins have preview copies. Keep structure atlases on the normal path.
      const load = surface && cfg[key].startsWith('assets/planets/') ? bodyMap : loadCachedTexture;
      opts[key] = load(cfg[key], srgb, false, null, priority);
    }
    const material = createShipMaterial(opts);
    if (surface) {
      const { uDiffuse, uNormal, uSpec } = material.uniforms;
      progressive.register(surface, [uDiffuse, uNormal, uSpec]);
    }
    for (const [key, uniform] of maps) {
      const tex = opts[key];
      const ready = () => { material.uniforms[uniform].value = 1; };
      if (tex.userData.loaded) ready();
      else tex.userData.listeners.push(ready);
    }
    materials.add(material);
    return material;
  }

  async function loadStructureParts(model) {
    const parts = model.parts ?? [model];
    const buffers = await Promise.all(parts.map(async part => (await fetchStructureAsset(part.bin)).arrayBuffer()));
    if (disposed) return [];
    return parts.flatMap((part, i) => part.submeshes.map(sub => {
      const geometry = createModelGeometry(buffers[i], sub);
      geometries.add(geometry);
      return { geometry, material: createStructureMaterial(sub.material, model.id), matCfg: sub.material, instances: part.instances };
    }));
  }

  function addStructure({ id, state }, parts) {
    const { body, baseRadius: r, visual } = state;
    const root = new THREE.Group();
    const model = new THREE.Group();
    root.add(model);
    const orbitYaw = Math.atan2(body.x - orbitCenter.x, body.y - orbitCenter.z);
    if (id === 'pc_broken') {
      // Recenter on the intact globe and use its diameter, not the debris bounds.
      root.scale.setScalar(2 * r / 0.849);
      model.position.set(-0.076, 0, -0.068);
      root.rotation.y = orbitYaw + 1.22 - visual.rotation.y;
      animated.push({ mesh: root, speed: 0.032 });
    } else if (id === 'pc_habitat') {
      root.scale.setScalar(3.35 * r);
    } else if (id === 'yggdrasil_orchid_3') {
      root.scale.setScalar(4.0 * r);
      root.rotation.set(-0.37, orbitYaw - 1.99, 0, 'YXZ');
    } else if (id === 'macro_test_site_ruined') {
      root.position.y = 2.15 * r;
      root.scale.setScalar(1.65 * r);
      root.rotation.y = -0.35;
    }
    const transform = new THREE.Object3D();
    for (const { geometry, material, matCfg, instances } of parts) {
      let useMat = material;
      if (id === 'pc_broken' && body.surfaceTexture && matCfg?.shader === 'PdxMeshPlanet') {
        useMat = createStructureMaterial({
          ...matCfg,
          diffuse: body.surfaceTexture,
          normal: body.surfaceNormal || matCfg.normal,
          specular: body.surfaceSpecular || matCfg.specular,
        }, id, state);
      }
      const mesh = instances
        ? new THREE.InstancedMesh(geometry, useMat, instances.length)
        : new THREE.Mesh(geometry, useMat);
      if (instances) {
        for (const [i, { pos, rotDeg, scale }] of instances.entries()) {
          transform.position.fromArray(pos);
          transform.rotation.set(...rotDeg.map(THREE.MathUtils.degToRad), 'XYZ');
          transform.scale.setScalar(scale);
          transform.updateMatrix();
          mesh.setMatrixAt(i, transform.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        structureInstances.push(mesh);
      }
      mesh.userData.body = body;
      model.add(mesh);
      pickables.push(mesh);
    }
    visual.add(root);
    structureRoots.push(root);
  }

  function addStructureFallback({ id, state }) {
    // Overlay structures still have a selectable host planet.
    if (id !== 'pc_broken' && id !== 'pc_habitat') return;
    const { body, baseRadius, visual } = state;
    const fallback = makeStructureFallback(medSphere, fallbackBodyColor(body));
    fallback.scale.setScalar(baseRadius);
    fallback.userData.body = body;
    materials.add(fallback.material);
    pickables.push(fallback);
    visual.add(fallback);
    structureRoots.push(fallback);
  }

  async function loadStructures() {
    const indexPath = 'data/structures.json';
    pendingStructures++;
    try {
      const { structures } = await (await fetchStructureAsset(indexPath)).json();
      if (disposed) return;
      const models = new Map();
      await Promise.all(structureJobs.map(async job => {
        const { id } = job;
        if (!models.has(id)) {
          models.set(id, structures[id] ? loadStructureParts(structures[id]) : Promise.reject(new Error(id)));
        }
        try {
          const parts = await models.get(id);
          if (!disposed) {
            addStructure(job, parts);
            prioritize();
          }
        } catch (error) {
          if (!disposed) {
            failedStructures.add(error.message);
            addStructureFallback(job);
          }
        }
      }));
    } catch {
      if (!disposed) {
        failedStructures.add(indexPath);
        for (const job of structureJobs) addStructureFallback(job);
      }
    } finally {
      pendingStructures--;
    }
  }

  if (structureJobs.length) loadStructures();

  // Модели кораблей и гигаструктур из sys3d/data/ships.json
  const shipsList = Array.isArray(options.ships) ? options.ships : [];

  function loadShipSpecular(sm) {
    const path = sm.userData.specularPath;
    if (!path || sm.uniforms.uHasSpec.value) return;
    const tex = loadCachedTexture(path, false, false, null, 3);
    sm.uniforms.uSpec.value = tex;
    sm.uniforms.uHasSpec.value = 1;
    const ready = () => { sm.uniforms.uSpecLoaded.value = 1; };
    if (tex.userData.loaded) ready();
    else tex.userData.listeners.push(ready);
  }

  const shipAbort = new AbortController();
  let pendingShips = 0;
  async function loadShipModel(state) {
    const { body: ship, group } = state;
    const binUrl = new URL(assetBase + ship.bin, document.baseURI);
    if (version) binUrl.searchParams.set('v', version);
    const resp = await fetch(binUrl.href, { cache: 'no-cache', signal: shipAbort.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    if (disposed) return;
    const buf = await resp.arrayBuffer();
    if (disposed) return;

    group.rotation.y = ship.rotY || 0;
    scene.add(group);
    shipRoots.push(group);

    for (const sub of ship.submeshes || []) {
      const geo = createModelGeometry(buf, sub);
      geometries.add(geo);

      let sm = null;
      const matCfg = sub.material || {};
      const diffTex = matCfg.diffuse ? loadCachedTexture(matCfg.diffuse, true, false, () => {
        if (sm) fadeItems.push({ uniform: sm.uniforms.uDiffuseLoaded, start: performance.now() });
      }, 2) : null;
      const normTex = matCfg.normal ? loadCachedTexture(matCfg.normal, false, false, () => {
        if (sm) sm.uniforms.uNormalLoaded.value = 1.0;
      }, 3) : null;
      sm = createShipMaterial({
        spore: ship.sourceMod?.startsWith('Spore') === true,
        diffuse: diffTex,
        normal: normTex,
        envMap: envMapTex,
        lighting: lightingCfg,
        fallbackTex,
        fallbackColor: ship.fallbackColor,
        empireColor: ship.empireColor,
        emissiveColor: ship.emissiveColor,
        emissiveBoost: ship.emissiveBoost,
      });
      if (diffTex && diffTex.userData.loaded) sm.uniforms.uDiffuseLoaded.value = 1.0;
      if (normTex && normTex.userData.loaded) sm.uniforms.uNormalLoaded.value = 1.0;
      sm.userData.specularPath = matCfg.specular;
      if (shipStyle === 'pbr') loadShipSpecular(sm);
      sm.uniforms.uSprite.value = shipStyle === 'mina';
      materials.add(sm);
      shipMaterials.push(sm);

      const mesh = new THREE.Mesh(geo, sm);
      mesh.userData.body = ship;
      group.add(mesh);
      pickables.push(mesh);
    }

    shipAnimated.push({
      group,
      spinY: ship.spinY || 0,
      bobAmp: ship.bobAmp || 0,
      phase: shipRoots.length * 1.4,
    });

    const el = document.createElement('div');
    el.className = 'sys3d-label is-ship';
    el.textContent = ship.name;
    labelsLayer.appendChild(el);
    labelItems.push({
      body: ship,
      group,
      state,
      el,
      lastVis: null,
      lastX: -9999,
      lastY: -9999,
    });
    prioritize();
  }

  const waitingShips = [];
  for (const ship of shipsList) {
    const [x, y, z] = ship.pos;
    const body = { ...ship, x, y: z };
    const state = { body, group: new THREE.Group(), baseY: y, baseRadius: (ship.length || 4) * 0.55 };
    states.set(ship.id, state);
    followers.push(state);
    pendingShips++;
    waitingShips.push(() => loadShipModel(state).catch(() => {
      if (!disposed) failedShips.add(ship.bin);
    }).finally(() => pendingShips--));
  }

  // Плавный перелёт камеры
  let tween = null;
  let requestedSite = null;
  let followTarget = null;
  let inspected = null;
  let focusDistance = 0;
  function stateCenter(state, out) {
    out.copy(state.group.position);
    if (state.markerItem?.pivot) out.y += state.markerItem.pivot.position.y;
    return out;
  }

  function nearbyOverview() {
    followTarget = null;
    inspected = null;
    requestedSite = null;
    const direction = camera.position.clone().sub(controls.target);
    const distance = Math.min(controls.maxDistance, Math.max(direction.length(), focusDistance * 2.4));
    flyTo(direction.setLength(distance).add(controls.target).toArray(), controls.target.toArray(), 420);
  }
  const cameraDelta = new THREE.Vector3();
  const ringOrientation = new THREE.Quaternion();

  function applyOrbitTime() {
    if (followTarget) cameraDelta.copy(followTarget.group.position);
    for (const state of bodies) {
      const { x, y, z } = bodyPosition(state, orbitTime);
      state.group.position.set(x, y, z);
    }
    for (const state of followers) {
      const { body, group } = state;
      const { x, z } = fromBaseCoords(body.x, body.y, orbitTime);
      group.position.x = x;
      group.position.z = z;
    }
    for (const state of beltStates) {
      state.group.rotation.y = state.omega * orbitTime;
      state.group.position.set(orbitCenter.x, 0, orbitCenter.z);
    }
    for (const { state, loop } of orbitLines) {
      if (state.parent) loop.position.copy(state.parent.group.position);
      else loop.position.set(orbitCenter.x, 0, orbitCenter.z);
    }

    const sunRadius = primary?.radius ?? 0;
    lightPosition.copy(primary?.group.position ?? lightOffset).addScaledVector(lightOffset, primary ? 1 : 0);
    for (const sm of shipMaterials) sm.uniforms.uStarPos.value.copy(lightPosition);
    for (const { eclipse, ring, group, radius } of bodies) {
      const { casters, uniforms } = eclipse;
      uniforms.uSunRadius.value = sunRadius;
      uniforms.uStarPos.value.copy(lightPosition);
      for (const [i, state] of casters.entries()) {
        const { x, y, z } = state.group.position;
        uniforms.uCasters.value[i].set(x, y, z, state.radius);
      }
      if (ring) {
        ring.uniforms.uPlanetCenter.value.copy(group.position);
        ring.uniforms.uRadius.value = radius;
        if (ring.planetUniforms) {
          const { x, y, z } = group.position;
          ring.planetUniforms.uRingBody.value.set(x, y, z, radius);
          ring.planetUniforms.uRingNormal.value.set(0, 0, 1)
            .applyQuaternion(ring.mesh.getWorldQuaternion(ringOrientation));
        }
      }
    }
    if (followTarget) {
      cameraDelta.negate().add(followTarget.group.position);
      camera.position.add(cameraDelta);
      controls.target.add(cameraDelta);
      if (tween) {
        tween.fromCam.add(cameraDelta);
        tween.toCam.add(cameraDelta);
        tween.fromTarget.add(cameraDelta);
        tween.toTarget.add(cameraDelta);
      }
    }
  }

  function applyScale() {
    const realistic = scaleMode === 'realistic';
    const keepOverview = hasInitialFrame && !followTarget && controls.target.lengthSq() < 1;
    for (const state of bodies) {
      if (state.body.isMoon) continue;
      const { body, baseRadius, sol } = state;
      let radius = baseRadius;
      if (realistic) {
        if (isSol) {
          radius = sol?.[0] ?? (body.isStar ? 26 :
            isAsteroid(body) ? 0.32 + 0.1 * bodySeed(body.id) :
            Math.max(0.35, 0.9 * baseRadius ** 0.88));
        } else if (body.isStar) {
          radius = Math.max(3.5, 0.9 * baseRadius ** 0.88);
        } else if (isAsteroid(body)) {
          radius = 0.32 + 0.1 * bodySeed(body.id);
        } else if (body.planetClass === 'pc_gas_giant') {
          radius = 4.8 + Math.max(0, (body.size || 18) - 18) * 0.34;
        } else {
          radius = Math.max(0.48, 0.45 + 0.135 * ((body.size || 10) ** 0.85));
        }
      }
      state.radius = radius;
      state.visual.scale.setScalar(radius / baseRadius);
    }
    for (const state of bodies) {
      if (!state.body.isMoon) continue;
      const { body, baseRadius, sol } = state;
      let radius = baseRadius;
      if (realistic) {
        if (isSol) {
          radius = sol?.[0] ?? Math.max(0.35, 0.9 * baseRadius ** 0.88);
        } else {
          radius = Math.max(0.38, 0.40 + (body.size || 5) * 0.068);
          if (state.parent) radius = Math.min(radius, state.parent.radius * 0.55);
        }
      }
      state.radius = radius;
      state.visual.scale.setScalar(radius / baseRadius);
    }
    for (const state of bodies) {
      if (state.body.isStar || !state.moons.length) continue;
      const ringOuter = state.body.hasRing ? (state.body.ringOuter || 2.68) : 1;
      layoutOrbits(state.moons, state.radius * ringOuter, true);
    }
    for (const starState of stars) {
      if (starState.moons.length) {
        layoutOrbits(starState.moons, starState.radius, false);
      }
    }
    orbitByRadius.clear();
    const innerStars = stars.filter(s => s.savedRadius <= 80);
    const outerStars = stars.filter(s => s.savedRadius > 80);
    let clusterScale = 1;
    if (realistic && innerStars.length > 1) {
      for (let i = 0; i < innerStars.length; i++) {
        const a = innerStars[i];
        for (let j = i + 1; j < innerStars.length; j++) {
          const b = innerStars[j];
          const baseDist = Math.hypot(a.dx - b.dx, a.dz - b.dz);
          if (baseDist > 0) {
            clusterScale = Math.max(clusterScale, (a.radius + b.radius + 4) / baseDist);
          }
        }
      }
    }
    for (const s of innerStars) {
      s.orbit = s.savedRadius < 1 ? s.savedRadius : (realistic ? s.savedRadius * clusterScale : s.savedRadius);
    }
    const innerEdge = stars.length === 1
      ? primary.radius
      : Math.max(0, ...innerStars.map(s => s.orbit + s.radius));
    const innerPlanetsEdge = layoutOrbits(planets, innerEdge, false);

    const outerStarsByOrbit = new Map();
    for (const s of outerStars) {
      if (!outerStarsByOrbit.has(s.baseOrbit)) outerStarsByOrbit.set(s.baseOrbit, []);
      outerStarsByOrbit.get(s.baseOrbit).push(s);
    }
    let companionEdge = innerPlanetsEdge;
    for (const [base, group] of [...outerStarsByOrbit].sort((a, b) => a[0] - b[0])) {
      const extent = Math.max(...group.map(outerRadius));
      let next = base;
      if (realistic) {
        next = Math.max(base * 1.3, companionEdge + extent + 12);
        for (const [i, a] of group.entries()) {
          const aAngle = Math.atan2(a.dz, a.dx);
          for (const b of group.slice(i + 1)) {
            const chord = 2 * Math.abs(Math.sin((aAngle - Math.atan2(b.dz, b.dx)) / 2));
            if (chord > 0) next = Math.max(next, (outerRadius(a) + outerRadius(b) + 12) / chord);
          }
        }
      }
      for (const s of group) s.orbit = realistic ? next : s.savedRadius;
      companionEdge = Math.max(companionEdge, ...group.map(s => s.orbit + outerRadius(s)));
    }
    const starExtent = Math.max(0, ...stars.map(state => state.orbit + outerRadius(state)));
    systemEdge = Math.max(starExtent, innerPlanetsEdge, companionEdge);
    const byOrbit = new Map();
    for (const state of planets) {
      const baseOrbit = isSol ? state.body.orbit : state.baseOrbit;
      if (baseOrbit <= 0) continue;
      const width = Math.max(state.baseRadius * 2.5, maxMoonOrbit(state) + 4);
      const old = byOrbit.get(baseOrbit);
      byOrbit.set(baseOrbit, { baseOrbit, orbit: state.orbit, omega: state.omega,
        width: Math.max(old?.width ?? 0, width) });
    }
    const sortOrbits = (a, b) => a.baseOrbit - b.baseOrbit;
    corridors = [...byOrbit.values()].sort(sortOrbits);
    for (const belt of beltStates) {
      const known = isSol ? SOL_ORBITS.get(belt.baseOrbit)?.[1] : null;
      belt.orbit = realistic
        ? orbitByRadius.get(belt.baseOrbit) ?? known ?? mapOrbit(belt.baseOrbit)
        : belt.baseOrbit;
      const old = byOrbit.get(belt.baseOrbit);
      byOrbit.set(belt.baseOrbit, { baseOrbit: belt.baseOrbit, orbit: belt.orbit,
        omega: belt.omega, width: Math.max(old?.width ?? 0, belt.width / 2) });
      systemEdge = Math.max(systemEdge, belt.orbit * (1 + belt.width / (2 * belt.baseOrbit)));
      const gaps = planets.filter(state => Math.abs(state.body.orbit - belt.baseOrbit) < 1)
        .map(state => {
          const { x, z } = bodyPosition(state, 0);
          return { x: x - orbitCenter.x, z: z - orbitCenter.z,
            radius: Math.max(state.radius * 3.8, 4.5) };
        });
      belt.reshape(belt.orbit, gaps);
    }
    corridors = [...byOrbit.values()].sort(sortOrbits);

    const visibleOrbits = new Set();
    for (const { state, loop } of orbitLines) {
      const parentKey = state.parent?.body.id ?? 'center';
      if (state.isSatellite) {
        loop.scale.setScalar(state.orbit);
        const key = `${parentKey}:sat:${state.body.id}`;
        loop.visible = !visibleOrbits.has(key);
        visibleOrbits.add(key);
      } else {
        const loopRadius = scaleMode === 'realspace' ? state.baseOrbit : state.orbit;
        loop.scale.setScalar(loopRadius);
        const key = `${parentKey}:flat:${loopRadius.toFixed(3)}`;
        loop.visible = !visibleOrbits.has(key);
        visibleOrbits.add(key);
      }
    }
    for (const state of followers) {
      const scale = realistic ? 0.75 : 1;
      state.radius = state.baseRadius * scale;
      state.orbit = Math.hypot(state.body.x, state.body.y);
      state.group.position.y = state.baseY * scale;
      if (state.body.isShip) state.group.scale.setScalar((state.body.length || 4) * scale);
      else if (state.markerItem) state.markerItem.scale = (state.markerItem.baseScale ?? 1) * scale;
      else if (markers?.phenom) markers.phenom.scale = scale;
    }
    applyOrbitTime();
    updateCameraLimits();
    if (followTarget) focusBody(followTarget.body, followBacklit);
    else if (keepOverview && !markerLab) resetView();
  }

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

  function halfFrameAngle() {
    return Math.atan(Math.min(1, camera.aspect) / camera.projectionMatrix.elements[5]);
  }

  function defaultCamPos() {
    const distance = Math.max(110, systemEdge * 1.13) / Math.sin(halfFrameAngle());
    const lift = isSol && scaleMode === 'realspace' ? 310 / Math.hypot(310, 410) : 0.74;
    return [0, distance * lift, distance * Math.sqrt(1 - lift ** 2)];
  }

  function updateCameraLimits() {
    controls.maxDistance = Math.max(1400, systemEdge * 2.8, Math.hypot(...defaultCamPos()) * 1.15,
      1200 * camera.projectionMatrix.elements[5] / (2 * Math.min(1, camera.aspect)));
    camera.far = Math.max(5000, controls.maxDistance + systemEdge * 2);
    camera.updateProjectionMatrix();
  }

  function markerView(angle = 'near') {
    const framing = camera.projectionMatrix.elements[5] / Math.min(1, camera.aspect);
    const dist = angle === 'far'
      ? Math.max(13.25 * framing, 2.35 * viewH * camera.projectionMatrix.elements[5] / (2 * 40))
      : 5.8 * framing;
    const pitch = angle === 'top' ? 1.565 : .38;
    setCameraView([26, .8 + dist*Math.sin(pitch), 44 + dist*Math.cos(pitch)], [26,.8,44]);
  }

  function resetView() {
    inspected = null;
    followTarget = null;
    if (markerLab) return markerView();
    flyTo(defaultCamPos(), [0, 0, 0], 520);
  }

  // Material callbacks are bound before starting even cached requests.
  prioritize();

  let followBacklit = false;
  function findState(id) {
    return states.get(id) ?? bodies.find(({ body }) => body.rawName === id || String(body.id) === id);
  }

  function focusBody(idOrBody, backlit = false) {
    const state = findState(typeof idOrBody === 'object' ? idOrBody.id : idOrBody);
    const b = state?.body ?? (typeof idOrBody === 'object' ? idOrBody : null);
    if (!b || disposed) return;
    if (!state && b.marker) {
      if (!b.art) {
        const distance = 3.15 / Math.tan(halfFrameAngle());
        flyTo([b.x, 1 + distance * 0.394, b.y + distance * 0.919], [b.x, 1, b.y], 420);
      }
      return;
    }
    controls._panOffset.set(0,0,0);
    inspected = followTarget = state;
    requestedSite = null;
    followBacklit = backlit;
    const { x, y, z } = state.group.position;
    const paths = new Set();
    if (b.isShip) {
      for (const sub of b.submeshes || []) {
        const m = sub.material || {};
        if (m.diffuse) paths.add(m.diffuse);
        if (m.normal) paths.add(m.normal);
        if (m.specular) paths.add(m.specular);
      }
    } else {
      for (const { body } of bodies) {
        if (body === b || body.moonOf === b.id || body.id === b.moonOf) {
          paths.add(body.texture);
          if (body === b) {
            for (const path of [b.normalMap, b.specularMap, b.nightLights, b.ringTexture,
              b.clouds?.map, b.surfaceTexture, b.surfaceNormal, b.surfaceSpecular]) paths.add(path);
          }
        }
      }
    }
    for (const path of [...paths]) if (path) paths.add('preview/' + path);
    prioritize(paths);
    const minHalf = halfFrameAngle();
    const r = state.radius;
    const extent = b.structure === 'macro_test_site_ruined' ? 2.85 : b.structure ? 2.05 : 1;
    const visualR = b.hasRing ? r * (b.ringOuter || 2.68) : r * extent;
    const fill = b.hasRing || b.structure ? 0.72 : (b.isStar ? 0.48 : 0.54);
    const dist = Math.max(4, visualR / (Math.sin(minHalf) * fill));
    focusDistance = dist;
    const lightX = b.isStar ? orbitCenter.x : primary?.group.position.x ?? orbitCenter.x;
    const lightZ = b.isStar ? orbitCenter.z : primary?.group.position.z ?? orbitCenter.z;
    const len = Math.hypot(x - lightX, z - lightZ);
    if (len > 0) {
      const ux = (x - lightX) / len;
      const uz = (z - lightZ) / len;
      const lift = b.marker ? (state.markerItem ? 2.35 * (state.markerItem.scale ?? 1) * 0.78 : 1.5) : 0;
      if (backlit) {
        flyTo([x + ux * dist, y + dist * 0.28, z + uz * dist], [x, y + lift, z], 560);
        return;
      }
      const px = -uz;
      const pz = ux;
      flyTo(
        [x + (-ux * 0.38 + px * 0.86) * dist, y + dist * 0.36, z + (-uz * 0.38 + pz * 0.86) * dist],
        [x, y + lift, z],
        560
      );
      return;
    }
    if (b.starKind === 'blackHole' && !preserveAbyss) {
      flyTo([x + dist, y + dist * 0.12, z], [x, y, z], 560);
      return;
    }
    flyTo([0, dist * 0.46, dist * 0.88], [0, 0, 0], 560);
  }

  let activeUntil = 0;
  const onControlStart = () => {
    activeUntil = performance.now() + 250;
    tween = null;
  };
  controls.addEventListener('start', onControlStart);
  const onControlChange = () => {
    if (controls._panOffset.lengthSq() > 1e-10) followTarget = null;
  };
  controls.addEventListener('change', onControlChange);

  // Обработка тапа / двойного тапа (с порогом TAP_SLOP и защитой от ghost-click)
  const raycaster = new THREE.Raycaster();
  const pointerDownPos = new Map();
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let suppressClickUntil = 0;
  let suppressFloatingClickUntil = 0;

  function pickBodyAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const hits = raycaster.intersectObjects(pickables, false);
    for (const hit of hits) {
      const {body,hitArt} = hit.object.userData;
      if (!hitArt || hitArt(hit.uv)) return body;
    }

    // Помощь пальцу на мелких планетах и лунах: ближайший центр в радиусе 24 px
    let best = null;
    let bestDist = 24;
    const proj = new THREE.Vector3();
    for (const item of labelItems) {
      stateCenter(item.state, proj).project(camera);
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

  // Classify a two-finger gesture once. A drifting pinch must not drag the orbit centre.
  const touches = new Map();
  let pair = null;
  function moveTouch(e) {
    const start = pointerDownPos.get(e.pointerId);
    if (start && Math.hypot(e.clientX-start.x,e.clientY-start.y) > start.slop) {
      // Crossing the threshold once is enough, even if the drag returns to its origin.
      pointerDownPos.delete(e.pointerId);
    }
    const point = touches.get(e.pointerId);
    if (!point) return;
    point.x = e.clientX;
    point.y = e.clientY;
    if (!pair || pair.locked || touches.size !== 2) return;
    const [a,b] = touches.values();
    const dx = a.x - a.startX, dy = a.y - a.startY;
    const ex = b.x - b.startX, ey = b.y - b.startY;
    const spread = Math.abs(Math.hypot(a.x-b.x,a.y-b.y) - pair.distance);
    const travel = Math.hypot(dx+ex,dy+ey)/2;
    if (Math.min(Math.hypot(dx,dy),Math.hypot(ex,ey)) < 3) return;
    if (spread > 9 && spread >= travel) pair.locked = true;
    else if (travel > 16 && travel > spread*1.6 && dx*ex+dy*ey > 0) {
      pair.locked = true;
      controls._panStart.set((a.x+b.x)/2,(a.y+b.y)/2);
      controls.enablePan = true;
    }
  }
  function finishTouch(e) {
    touches.delete(e.pointerId);
    if (touches.size < 2) {
      pair = null;
      controls.enablePan = true;
    }
    if (e.type === 'pointercancel') pointerDownPos.delete(e.pointerId);
  }
  const onPointerDown = (e) => {
    activeUntil = performance.now() + 250;
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, {x:e.clientX,y:e.clientY});
      if (touches.size > 1) {
        pointerDownPos.clear();
        lastTapTime = 0;
        if (followTarget && touches.size === 2) {
          const [a,b] = touches.values();
          for (const pt of touches.values()) { pt.startX = pt.x; pt.startY = pt.y; }
          pair = {distance: Math.hypot(a.x-b.x,a.y-b.y), locked:false};
          controls.enablePan = false;
        }
      }
    }
    if (e.isPrimary && e.button === 0) {
      pointerDownPos.set(e.pointerId, {
        x:e.clientX, y:e.clientY, slop:e.pointerType === 'mouse' ? 4 : 10,
      });
    }
  };

  const eclipticPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const planeHit = new THREE.Vector3();
  const onPointerUp = (e) => {
    const start = pointerDownPos.get(e.pointerId);
    pointerDownPos.delete(e.pointerId);
    if (!start || !e.isPrimary) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > start.slop) return;
    if (start.button) {
      // A rotating site can move away from a stationary finger before release.
      const button = start.button;
      if (button.isConnected && !button.closest('[hidden],[inert]') &&
          button.getAttribute('aria-label') === start.label) {
        suppressFloatingClickUntil = performance.now() + 450;
        button.click();
      }
      return;
    }

    suppressClickUntil = performance.now() + 450;
    if (typeof options.isPicking === 'function' && options.isPicking()) {
      const hit = pickBodyAt(e.clientX, e.clientY);
      if (hit?.worldMarker) {
        options.onPickPlane?.({ x: Math.round(hit.x * 10) / 10, y: Math.round(hit.y * 10) / 10 });
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width && rect.height) {
        const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
        if (raycaster.ray.intersectPlane(eclipticPlane, planeHit)) {
          const base = toBaseCoords(planeHit.x, planeHit.z, orbitTime);
          options.onPickPlane?.({ x: Math.round(base.x * 10) / 10, y: Math.round(base.z * 10) / 10 });
        }
      }
      return;
    }
    const now = performance.now();
    const hit = pickBodyAt(e.clientX, e.clientY);
    if (!hit && lastTapTime && now - lastTapTime < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
      lastTapTime = 0;
      resetView();
      options.onOverview?.();
      return;
    }
    lastTapTime = hit ? 0 : now;
    lastTapX = e.clientX;
    lastTapY = e.clientY;

    if (hit) {
      if (!hit.worldMarker || !hit.groupSize) focusBody(hit);
      onSelect(hit);
    }
  };

  const onClickCapture = (e) => {
    if (performance.now() < suppressClickUntil) {
      e.stopPropagation();
    }
  };

  // Same tap-vs-drag contract as the map dock. OrbitControls captures the real
  // pointer on the canvas, so moves, releases and multi-touch take the usual path.
  const gestureRoot = options.inspector?.gestureRoot;
  const floatingButton = e => e.target.closest('.pv-actions button, .pv-companion, .pv-pin');
  function buttonDown(e) {
    const button = floatingButton(e);
    if (!button || !options.inspector.active()) return;
    e.preventDefault();
    lastTapTime = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.dispatchEvent(new PointerEvent('pointerdown',e));
    const start = pointerDownPos.get(e.pointerId);
    if (start) {
      start.button = button;
      start.label = button.getAttribute('aria-label');
      start.slop = 8;
    }
  }
  function buttonWheel(e) {
    if (!floatingButton(e) || !options.inspector.active()) return;
    e.preventDefault();
    canvas.dispatchEvent(new WheelEvent('wheel',e));
  }
  function buttonContext(e) {
    if (floatingButton(e) && options.inspector.active()) e.preventDefault();
  }
  function suppressFloatingClick(e) {
    // Ignore the delayed browser click after onPointerUp already activated a floating button.
    if (e.isTrusted && e.detail !== 0 && performance.now() < suppressFloatingClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  gestureRoot?.addEventListener('pointerdown',buttonDown);
  gestureRoot?.addEventListener('wheel',buttonWheel,{passive:false});
  gestureRoot?.addEventListener('contextmenu',buttonContext);
  gestureRoot?.addEventListener('click',suppressFloatingClick,true);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointermove', moveTouch, true);
  canvas.addEventListener('pointerup', finishTouch);
  canvas.addEventListener('pointercancel', finishTouch);
  container.addEventListener('click', onClickCapture, true);

  // Ресайз через ResizeObserver с проверкой > 0
  let offsetX = 0, offsetY = 0;
  let viewW = 0;
  let viewH = 0;
  let hasInitialFrame = false;
  function updateSize(w, h) {
    if (w <= 0 || h <= 0) return;
    const oldHalf = halfFrameAngle();
    viewW = w;
    viewH = h;
    camera.aspect = w / h;
    if (offsetX || offsetY) camera.setViewOffset(w,h,offsetX,offsetY,w,h);
    camera.updateProjectionMatrix();
    updateCameraLimits();
    if (hasInitialFrame && oldHalf !== halfFrameAngle()) {
      const ratio = Math.sin(oldHalf) / Math.sin(halfFrameAngle());
      focusDistance *= ratio;
      const reframe = (pos, target) => pos.sub(target).multiplyScalar(ratio).add(target);
      reframe(camera.position, controls.target);
      if (tween) {
        reframe(tween.fromCam, tween.fromTarget);
        reframe(tween.toCam, tween.toTarget);
      }
      controls.update();
    }
    const pr = Math.min(window.devicePixelRatio || 1, dprCap);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    if (useBloom && bloom) {
      bloom.resize(w * pr, h * pr);
    }
    if (!hasInitialFrame) {
      hasInitialFrame = true;
      camera.position.set(...defaultCamPos());
      if (markerLab) markerView();
      controls.update();
    }
  }
  const ro = new ResizeObserver((entries) => {
    for (const ent of entries) {
      updateSize(Math.round(ent.contentRect.width), Math.round(ent.contentRect.height));
    }
  });
  ro.observe(container);
  applyScale();
  updateSize(container.clientWidth, container.clientHeight);

  // Телеметрия FPS и lifecycle
  let paused = false;
  let renderedFrame = false;
  let rafId = 0;
  const bootTime = performance.now();
  let lastFrameTs = bootTime;
  let nextIdleFrame = 0;
  const idleInterval = 1000 / 30;
  const frameSamples = [];

  // A save has no geographical coordinates. Place schematic pins once on the
  // facing hemisphere, then keep those directions in the rotating mesh's space.
  function frameSelection(dx,dy,drift) {
    // Project the sphere's silhouette at the optical centre (CSS pixels).
    const {body, radius, markerItem} = inspected;
    const center = stateCenter(inspected, siteView);
    const d = camera.position.distanceTo(center);
    const focal = .5 * viewH * camera.projectionMatrix.elements[5];
    const effR = markerItem ? Math.max(0.5, markerItem.pivot.scale.x * 0.55) : radius;
    const disk = focal * effR / Math.sqrt(Math.max(.001, d*d - effR*effR));
    const extent = body.hasRing ? 1.53 : body.structure ? 2.05 : body.isShip ? 1.18 : 1;
    // Keep tracking at every distance. Only the reticle folds with zoom.
    const zoom = Math.min(1, Math.max(0, (focusDistance/d - .29) / .56));
    const closeFade = (body.isShip || body.marker) ? 1 : Math.min(1, Math.max(0, (d / focusDistance - .40) / .22));
    options.inspector.frame(disk * extent, viewW, viewH, dx, dy, drift, zoom, closeFade);
    if (body.isStar || body.isShip || body.marker || options.inspector.depth() || zoom < .55 || closeFade < .55) return;
    const visible = [];
    for (const other of bodies) {
      if (other.body.moonOf !== body.id && other.body.id !== body.moonOf) continue;
      const pos = other.group.position;
      const p = sitePoint.copy(pos).project(camera);
      if (Math.abs(p.x)>1 || Math.abs(p.y)>1 || Math.abs(p.z)>1) continue;
      const distance = camera.position.distanceTo(pos);
      const size = focal * other.radius / distance;
      if (size < 5) continue;
      const ray = siteView.subVectors(pos,camera.position).normalize();
      const hidden = bodies.some(state => {
        if (state === other) return false;
        const delta = siteNormal.subVectors(state.group.position,camera.position);
        const along = delta.dot(ray);
        return along>0 && along<distance && delta.lengthSq()-along*along < state.radius**2;
      });
      if (!hidden) visible.push({body:other.body,x:(1+p.x)*viewW/2,y:(1-p.y)*viewH/2,size});
    }
    visible.sort((a,b)=>b.size-a.size);
    options.inspector.companion(visible,viewW/2+dx,viewH/2+dy,viewW);
  }

  function frameInspector(dt) {
    const inspector = options.inspector;
    if (!inspector) return;

    const x = inspector.shift(), y = inspector.lift();
    if (x === offsetX && y === offsetY) return;
    const ease = 1 - Math.exp(-dt * 19);
    offsetX = Math.abs(x-offsetX) < 1 ? x : offsetX + (x-offsetX) * ease;
    offsetY = Math.abs(y-offsetY) < 1 ? y : offsetY + (y-offsetY) * ease;
    if (offsetX || offsetY) camera.setViewOffset(viewW,viewH,offsetX,offsetY,viewW,viewH);
    else camera.clearViewOffset();
  }
  const siteNormal = new THREE.Vector3();
  const sitePoint = new THREE.Vector3();
  const siteView = new THREE.Vector3();
  const siteRotation = new THREE.Quaternion();
  function syncSites() {
    const count = options.inspector?.pinCount();
    if (!count) { requestedSite = null; return; }
    const mesh = inspected?.surfaceMesh;
    const hide = i => options.inspector.pin(i, 0, 0, false);
    if (!mesh || !viewW || !viewH) {
      for (let i = 0; i < count; i++) hide(i);
      return;
    }
    mesh.getWorldQuaternion(siteRotation);
    if (!inspected.sites) {
      if (tween) return;
      const inverse = siteRotation.clone().invert();
      const pattern = [[-.42,.28],[.28,.53],[.48,-.18],[-.18,-.44],[-.68,-.15],[.01,.04]];
      inspected.sites = pattern.map(([x,y]) =>
        new THREE.Vector3(x, y, Math.sqrt(1-x*x-y*y)).applyQuaternion(camera.quaternion).applyQuaternion(inverse));
    }
    if (requestedSite !== null) {
      const index = requestedSite;
      requestedSite = null;
      faceSite(index);
    }
    const center = inspected.group.position;
    siteView.subVectors(camera.position, center);
    const radius = inspected.radius;
    for (let i = 0; i < count; i++) {
      const local = inspected.sites[i];
      if (!local) { hide(i); continue; }
      siteNormal.copy(local).applyQuaternion(siteRotation);
      if (siteNormal.dot(siteView) <= radius) { hide(i); continue; }
      sitePoint.copy(center).addScaledVector(siteNormal,radius).project(camera);
      const x = (sitePoint.x + 1) * viewW / 2;
      const y = (1 - sitePoint.y) * viewH / 2;
      options.inspector.pin(i,x,y,sitePoint.z < 1 && x > 0 && x < viewW && y > 0 && y < viewH);
    }
  }

  function faceSite(index) {
    controls._panOffset.set(0,0,0);
    followTarget = inspected;
    const local = followTarget?.sites?.[index];
    if (!local || !followTarget.surfaceMesh) {
      if (followTarget?.surfaceMesh) requestedSite = index;
      return;
    }
    followTarget.surfaceMesh.getWorldQuaternion(siteRotation);
    const center = followTarget.group.position;
    const direction = local.clone().applyQuaternion(siteRotation);
    const from = camera.position.clone().sub(center).normalize();
    const distance = followTarget.radius / (Math.sin(halfFrameAngle()) * .62);
    flyTo(center.clone().addScaledVector(direction, distance).toArray(), center.toArray(), 460);
    tween.turn = new THREE.Quaternion().setFromUnitVectors(from, direction);
  }

  function syncLabels() {
    if (!viewW || !viewH || labelsLayer.classList.contains('labels-hidden')) return;
    const selection = options.inspector?.active() && inspected;
    const layout = selection && options.inspector.labelLayout();
    const halfHeight = camera.position.distanceTo(controls.target) / camera.projectionMatrix.elements[5];
    const v = new THREE.Vector3();
    const candidates = [];
    const placed = layout ? layout.blocked.slice() : [];
    const bottom = layout ? layout.bottom : viewH - (options.inspector ? 86 : 0);
    const hide = item => {
      if (item.lastVis !== false) item.el.style.display = 'none';
      item.lastVis = false;
    };
    for (const item of labelItems) {
      if ((selection && (!layout || layout.expanded || item.state === inspected)) ||
          (item.body.isMoon && halfHeight > 68)) {
        hide(item);
        continue;
      }
      v.copy(item.group.position).project(camera);
      if (Math.abs(v.z)>1 || Math.abs(v.x)>1 || Math.abs(v.y)>1) {
        hide(item);
        continue;
      }
      const x = (1+v.x)*viewW/2, y = (1-v.y)*viewH/2;
      const rad = item.state.radius || 0;
      const radius = rad*viewH*camera.projectionMatrix.elements[5] /
        (2*Math.sqrt(Math.max(.01, camera.position.distanceToSquared(item.group.position)-rad*rad)));
      const prio = item.body.isStar ? 0 : (item.body.isMoon || isAsteroid(item.body) ? 2 : 1);
      candidates.push({item,x,y,radius,prio});
      if (radius > 5) placed.push([x,y,.78*radius,.78*radius,item]);
    }
    candidates.sort((a,b) => a.prio-b.prio);
    for (const {item,x,y,radius} of candidates) {
      const el = item.el;
      if (!item.width) {
        el.style.display = 'block';
        item.lastVis = true;
        item.width = el.offsetWidth;
      }
      const width = item.width;
      const gap = Math.max(3,radius*.707);
      let found = false;
      // Pick a quadrant only on entry. Neighbours may overlap temporarily,
      // but must never flip or suppress a moving label on every frame.
      const pinned = item.lastVis && item.side;
      const oppositeRow = Math.sign(pinned)*(3-Math.abs(pinned));
      const sides = pinned ? [pinned,-pinned,oppositeRow,-oppositeRow] : [1,-1,2,-2];
      for (const side of sides) {
        const dir = Math.sign(side), above = Math.abs(side) === 1;
        const ax = x+dir*gap, ay = y+(above ? -gap : gap);
        const left = ax+(dir>0 ? 16 : -16-width);
        const top = ay+(above ? -36 : 16);
        // At the viewport edge only, switch to a side with room to spare.
        // The extra margin prevents bouncing back on the next few frames.
        const margin = !pinned ? 5 : side === pinned ? -3 : 12;
        if (left<margin || left+width>viewW-margin || top<margin || top+20>bottom-margin) continue;
        const cx = left+width/2-dir*7, cy = top+10;
        if (!pinned && placed.some(([px,py,hw,hh,owner]) => owner !== item &&
            Math.abs(cx-px)<hw+width/2+11 && Math.abs(cy-py)<hh+14)) continue;
        placed.push([cx,cy,width/2+7,11]);
        if (!item.lastVis) el.style.display = 'block';
        item.lastVis = found = true;
        if (item.side !== side) {
          el.dataset.side = side;
          item.side = side;
        }
        if (left !== item.lastX || top !== item.lastY) {
          el.style.transform = 'translate3d('+left.toFixed(2)+'px,'+top.toFixed(2)+'px,0)';
          item.lastX = left;
          item.lastY = top;
        }
        break;
      }
      if (!found) hide(item);
    }
  }

  function updateSurfaceDetail() {
    let near = 0.5;
    for (const { surfaceMesh, group, radius, body } of bodies) {
      if (!surfaceMesh) continue;
      const d2 = camera.position.distanceToSquared(group.position);
      // Use the finer sphere only at close range, including manual zoom and flybys.
      surfaceMesh.geometry = d2 < 64 * radius * radius ? closeSphere : (body.isMoon ? medSphere : highSphere);
      if (d2 < (radius + 1) ** 2) near = Math.min(near, Math.max(0.02, radius * 0.05));
    }
    if (camera.near !== near) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  }

  function tick(now) {
    if (disposed) return;
    if (paused || document.hidden) {
      rafId = 0;
      return;
    }
    if (isMobile) {
      // Following an orbit moves both camera and target. Only user inertia
      // should keep full rate after a gesture, not that shared translation.
      const delta = controls._sphericalDelta;
      if (tween || controls.state !== -1 || Math.abs(delta.theta) + Math.abs(delta.phi) > 1e-5
          || controls._panOffset.lengthSq() > 1e-10) {
        activeUntil = now + 250;
      }
      if (now < activeUntil || readyImages.length) {
        nextIdleFrame = 0;
      } else {
        if (now + 1 < nextIdleFrame) {
          rafId = requestAnimationFrame(tick);
          return;
        }
        // Snap near 30/60/90/120 Hz to avoid an extra refresh every few seconds.
        // Keep fractional time on other displays, never catch up after a stall.
        nextIdleFrame = (now - nextIdleFrame > 1 && now - nextIdleFrame < idleInterval
          ? nextIdleFrame : now) + idleInterval;
      }
    }
    const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
    const dtMs = now - lastFrameTs;
    lastFrameTs = now;
    // On mobile, budget one 512² image per frame. The first upload always
    // fits. A cube costs nothing until the last face submits all six.
    let uploadPixels = 0;
    for (let i = 0; i < 6 && readyImages.length; i++) {
      const { job, img } = readyImages[0];
      const faces = job.cube ? (job.cube.remaining === 1 ? 6 : 0) : 1;
      const pixels = faces * img.width * img.height;
      if (uploadPixels && uploadPixels + pixels > 512 * 512) break;
      uploadPixels += pixels;
      readyImages.shift();
      pendingLoads--;
      job.ready(img);
    }

    if (dtMs > 0 && dtMs < 250) {
      frameSamples.push({ ts: now, dt: dtMs });
    }
    while (frameSamples.length && now - frameSamples[0].ts > 500) {
      frameSamples.shift();
    }

    if (!orbitsPaused && renderedFrame) {
      orbitTime += dtMs / 1000;
      applyOrbitTime();
    }
    if (tween) {
      const p = Math.min(1, (now - tween.startTime) / tween.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      if (tween.turn) {
        const radius = THREE.MathUtils.lerp(tween.fromCam.distanceTo(tween.toTarget),
          tween.toCam.distanceTo(tween.toTarget), ease);
        camera.position.subVectors(tween.fromCam, tween.toTarget).setLength(radius)
          .applyQuaternion(siteRotation.identity().slerp(tween.turn, ease)).add(tween.toTarget);
      } else camera.position.lerpVectors(tween.fromCam, tween.toCam, ease);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, ease);
      if (p >= 1) tween = null;
    }

    const elapsed = (now - bootTime) * 0.001;
    const tSec = elapsed % 628.3185;
    for (const sm of starShaders) {
      sm.uniforms.uTime.value = sm.uniforms.uFire ? elapsed : tSec;
    }
    for (const mat of trafficShaders) {
      mat.uniforms.uTime.value = elapsed % 333;
    }
    for (const fs of flareSprites) {
      fs.mat.opacity = fs.baseOp * (0.72 + 0.28 * Math.sin(tSec * 1.7 + fs.phase));
      fs.mat.rotation = fs.baseRot + Math.sin(tSec * 0.6 + fs.phase) * 0.18;
    }
    for (let i = fadeItems.length - 1; i >= 0; i--) {
      const fi = fadeItems[i];
      const p = Math.min(1, (now - fi.start) / 300);
      fi.uniform.value = p;
      if (p >= 1) fadeItems.splice(i, 1);
    }
    for (const a of animated) {
      a.mesh.rotation.y += a.speed * dt;
    }
    for (const sa of shipAnimated) {
      if (sa.spinY) sa.group.rotation.y += sa.spinY * dt;
      // Bobbing is a mesh offset so following a ship tracks its orbit, not the idle animation.
      if (sa.bobAmp) {
        const offset = Math.sin(tSec * 0.9 + sa.phase) * sa.bobAmp / (sa.group.scale.y || 1);
        for (const mesh of sa.group.children) mesh.position.y = offset;
      }
    }
    frameInspector(dt);
    controls.update();
    if (markers && viewH) markers.update(camera, viewH);
    // Lazy marker images can arrive after the initial queue has drained.
    if (queue.length) pump();
    if (options.inspector?.active() && inspected) {
      camera.updateMatrixWorld();
      const p = stateCenter(inspected, sitePoint).project(camera);
      const dx = p.x * viewW/2 + offsetX, dy = -p.y * viewH/2 + offsetY;
      const drift = Math.hypot(dx,dy) / Math.min(viewW,viewH);
      if (p.z <= 1 && p.z >= -1 && drift <= .15) {
        frameSelection(dx,dy,drift);
      } else if (!tween) {
        inspected = followTarget = null;
        requestedSite = null;
        options.onOverview?.();
      }
    }
    updateSurfaceDetail();
    if (!pendingLoads && waitingShips.length) for (const start of waitingShips.splice(0)) start();
    progressive.update(now, viewH, followTarget, !pendingLoads, !!tween);

    if (useBloom && bloom) {
      bloom.render(scene, camera, starMatBundle, lensStar, bodies, {
        pixelMode: shipStyle === 'mina',
        roots: shipRoots,
      });
    } else {
      renderer.render(scene, camera);
    }
    syncLabels();
    syncSites();
    renderedFrame = true;
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (!disposed && !paused && !document.hidden && !rafId) {
      lastFrameTs = performance.now();
      activeUntil = lastFrameTs + 750;
      nextIdleFrame = 0;
      frameSamples.length = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  const onVisibility = () => {
    if (document.hidden) {
      progressive.trimSky();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      if (failed.size) prioritize();
      startLoop();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  const onCtxLost = (e) => {
    e.preventDefault();
    clearLogs();
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    onContextLost();
  };
  const onCtxRestored = () => {
    progressive.reset();
    startLoop();
  };
  canvas.addEventListener('webglcontextlost', onCtxLost);
  canvas.addEventListener('webglcontextrestored', onCtxRestored);

  startLoop();

  function getStats() {
    const detail = progressive.stats();
    const n = frameSamples.length;
    const span = n >= 2 ? Math.max(1, frameSamples[n - 1].ts - frameSamples[0].ts) : 500;
    const dts = frameSamples.map((s) => s.dt).sort((a, b) => a - b);
    const medMs = n ? dts[Math.floor(n * 0.5)] : 16.7;
    const p90Ms = n ? dts[Math.floor(n * 0.9)] : 16.7;
    const worstMs = n ? dts[n - 1] : 16.7;
    const liveFps = n >= 2 ? Math.round(((n - 1) * 1000) / span) : Math.round(1000 / Math.max(1, medMs));
    return {
      liveFps,
      fpsMed: Math.round(1000 / Math.max(1, medMs)),
      fpsP90: Math.round(1000 / Math.max(1, p90Ms)),
      medMs: Number(medMs.toFixed(1)),
      p90Ms: Number(p90Ms.toFixed(1)),
      worstMs: Number(worstMs.toFixed(1)),
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      pendingLoads: pendingLoads + pendingShips + pendingStructures + detail.pending,
      skyFaces: detail.skyFaces,
      detailLayers: detail.layers,
      activeLoads: active.size,
      failedLoads: [...failed.keys(), ...failedShips, ...failedStructures, ...detail.failed],
      retries,
      missingDiffuse: pickables.filter(m =>
        m.material?.uniforms?.uDiffuseLoaded &&
        m.material.uniforms.uDiffuseLoaded.value < 1).map(m => m.userData.body.id),
      shipsLoaded: shipRoots.length,
      shipStyle,
      dpr: renderer.getPixelRatio(),
      bloom: useBloom,
    };
  }

  function setDprCap(nextCap) {
    dprCap = nextCap;
    const pr = Math.min(window.devicePixelRatio || 1, dprCap);
    renderer.setPixelRatio(pr);
    if (viewW > 0 && viewH > 0) {
      renderer.setSize(viewW, viewH, false);
      if (useBloom && bloom) bloom.resize(viewW * pr, viewH * pr);
    }
  }

  function setTopDownView() {
    resetView();
    const diameter = isSol && scaleMode === 'realspace' ? 1200 : Math.max(220, systemEdge * 2.28);
    const height = diameter * viewH * camera.projectionMatrix.elements[5] / (2 * Math.min(viewW, viewH));
    flyTo([0, height, 0.001], [0, 0, 0], 350);
  }

  function setCameraView(camPos, targetPos) {
    tween = null;
    camera.position.set(camPos[0], camPos[1], camPos[2]);
    controls.target.set(targetPos[0], targetPos[1], targetPos[2]);
    controls.update();
  }

  function setShipStyle(mode) {
    shipStyle = mode === 'mina' ? 'mina' : 'pbr';
    for (const sm of shipMaterials) {
      if (shipStyle === 'pbr') loadShipSpecular(sm);
      sm.uniforms.uSprite.value = shipStyle === 'mina';
    }
    if (shipStyle === 'pbr') pump();
  }

  function getBodyState(id) {
    const state = findState(id);
    if (!state) return null;
    const { x, y, z } = state.group.position;
    const res = { x, y, z, radius: state.radius, orbit: state.orbit,
      beltRotY: state.body ? null : state.group.rotation.y };
    if (state.orbitLine) {
      res.orbitCenter = state.orbitLine.position.toArray();
      res.orbitLineRadius = state.orbitLine.scale.x;
    }
    if (state.body?.id === phenomMarker.id && markers?.phenom) {
      res.pivotY = markers.phenom.pivot.position.y;
      res.poleScaleY = markers.phenom.pole.scale.y;
      res.artWidth = markers.phenom.pivot.scale.x;
    }
    return res;
  }

  function dispose() {
    if (disposed) return null;
    disposed = true;
    clearLogs();
    progressive.dispose();
    waitingShips.length = 0;
    shipAbort.abort();
    structureAbort.abort();
    window.removeEventListener('online', onOnline);
    for (const cancel of active) cancel();
    queue.length = 0;
    readyImages.length = 0;
    for (const bitmap of sourceBitmaps) bitmap.close();
    sourceBitmaps.length = 0;
    failed.clear();
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;

    ro.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    controls.removeEventListener('start', onControlStart);
    controls.removeEventListener('change', onControlChange);
    controls.dispose();

    gestureRoot?.removeEventListener('pointerdown',buttonDown);
    gestureRoot?.removeEventListener('wheel',buttonWheel);
    gestureRoot?.removeEventListener('contextmenu',buttonContext);
    gestureRoot?.removeEventListener('click',suppressFloatingClick,true);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointermove', moveTouch, true);
    canvas.removeEventListener('pointerup', finishTouch);
    canvas.removeEventListener('pointercancel', finishTouch);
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

    if (bloom) bloom.dispose();
    for (const ib of instancedBelts) ib.dispose();
    for (const mesh of structureInstances) mesh.dispose();
    structureInstances.length = 0;
    for (const root of structureRoots) {
      root.removeFromParent();
      root.clear();
    }
    structureRoots.length = 0;
    pickables.length = 0;
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    geometries.clear();
    materials.clear();
    textures.clear();
    textureCache.clear();

    renderer.dispose();
    const memAfter = {
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    };

    if (!gl.isContextLost()) renderer.forceContextLoss();
    canvas.remove();
    labelsLayer.remove();
    return memAfter;
  }

  return {
    dispose,
    resetView,
    nearbyOverview,
    resumeFollow() {
      if (!inspected || followTarget) return;
      controls._panOffset.set(0,0,0);
      followTarget = inspected;
      const center = stateCenter(inspected, sitePoint);
      const dest = camera.position.clone().sub(controls.target).add(center);
      flyTo(dest.toArray(),center.toArray(),220);
    },
    faceSite,
    focusBody,
    focusById(id) {
      const state = findState(id);
      if (state) focusBody(state.body);
    },
    setLabelsVisible(flag) {
      labelsLayer.classList.toggle('labels-hidden', !flag);
    },
    setTopDownView,
    setCameraView,
    markerView,
    setMarkerStyle: mode => { if (markerLab) markers.setStyle(mode); },
    setDprCap,
    setShipStyle,
    getShipStyle: () => shipStyle,
    setScaleMode(mode) {
      if ((mode === 'realspace' || mode === 'realistic') && mode !== scaleMode) {
        scaleMode = mode;
        applyScale();
      }
    },
    getScaleMode: () => scaleMode,
    setOrbitsPaused(flag) { orbitsPaused = !!flag; },
    getOrbitsPaused: () => orbitsPaused,
    setOrbitTime(sec) {
      if (!Number.isFinite(sec)) return;
      orbitTime = Math.max(0, sec);
      applyOrbitTime();
      if (markers && viewH) markers.update(camera, viewH);
    },
    toBaseCoords,
    fromBaseCoords,
    getBodyState,
    getOrbitLines() {
      return orbitLines.map(({ state, loop }) => ({
        bodyId: state.body.id,
        parentId: state.parent?.body.id ?? null,
        isSatellite: state.isSatellite,
        baseOrbit: state.baseOrbit,
        radius: loop.scale.x,
        visible: loop.visible,
        center: loop.position.toArray(),
      }));
    },
    setPaused(v) {
      paused = !!v;
      if (paused) progressive.trimSky();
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

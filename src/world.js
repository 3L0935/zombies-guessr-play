// Shared 3D layer: renderer, map loading, spawn picking, top-down bakes.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export const EYE = 1.52;          // BO3 standing view height (60 in) in metres

export const paths = { base: '' };   // site root, relative to the page

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const cache = new Map();

export async function fetchJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

const q0 = new URLSearchParams(location.search);

export function makeRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, +(q0.get('dpr') || 1)));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  return renderer;
}

// ---------------------------------------------------------------------------------------------
// Atmosphere. The exports carry no baked lighting, so each map gets a mood preset (fog, sky and
// ground bounce, a moon/sun key with shadows) plus the map's own placed lights: only the few
// that reach the spawn are turned on, which keeps the shader cheap.
const q = new URLSearchParams(location.search);
const tune = { lk: +(q.get('lk') || 1), lg: +(q.get('lg') || 0.5), ao: q.get('ao') === '1', bake: q.get('bake') !== '0' };

// lights: base candela of a median map light; grade: CSS colour grade of the 3D canvas
// ([saturate, contrast, brightness]) and a tint laid over it ([colour, opacity, blend mode]).
export const DEFAULT_ATMO = {
  background: '#0b0e14', fog: ['#1a2230', 0.03],
  hemi: ['#5d7394', '#1b1612', 0.9],
  key: ['#9fb4d8', 1.1, [0.35, 1, 0.45]], useSun: false,
  exposure: 1.0, lights: 6,
  grade: [1, 1, 1], tint: ['#000000', 0, 'normal'],
  glow: 1.2, bloom: 0.45, halos: 0.5,
};

export function makeScene() {
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight();
  const key = new THREE.DirectionalLight();
  key.castShadow = true;
  key.shadow.autoUpdate = false;           // static scene: render the shadow map once per spawn
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  const c = key.shadow.camera;
  c.left = c.bottom = -28; c.right = c.top = 28; c.near = 1; c.far = 160;
  scene.add(hemi, key, key.target);
  const local = new THREE.Group();
  const sky = new THREE.Group();
  const halos = new THREE.Group();
  scene.add(local, sky, halos);
  scene.userData = { hemi, key, local, sky, halos, glowMats: [] };
  return scene;
}

// map atmosphere + the overrides of the zone the spawn is in ({match: regex, atmo: {...}})
export function atmoFor(info, zone) {
  let a = { ...(info?.atmo || {}) };
  for (const z of info?.zones || []) if (zone && new RegExp(z.match).test(zone)) a = { ...a, ...z.atmo };
  return a;
}

export function applyAtmo(scene, renderer, atmo = {}) {
  const a = { ...DEFAULT_ATMO, ...atmo };
  const { hemi, key } = scene.userData;
  scene.background = new THREE.Color(a.background);
  scene.fog = new THREE.FogExp2(a.fog[0], a.fog[1]);
  hemi.color.set(a.hemi[0]); hemi.groundColor.set(a.hemi[1]); hemi.intensity = a.hemi[2];
  key.color.set(a.key[0]); key.intensity = a.key[1];
  scene.userData.keyDir = new THREE.Vector3(...a.key[2]).normalize();
  renderer.toneMappingExposure = a.exposure;
  scene.userData.atmo = a;
  if (scene.userData.glowMats) for (const m of scene.userData.glowMats) m.emissiveIntensity = a.glow * m.userData.glow;
  if (scene.userData.bloom) scene.userData.bloom.strength = a.bloom;
  const [sat, con, bri] = a.grade;
  renderer.domElement.style.filter = `saturate(${sat}) contrast(${con}) brightness(${bri})`;
  const tint = document.querySelector('.tint');
  if (tint) { tint.style.background = a.tint[0]; tint.style.opacity = a.tint[1]; tint.style.mixBlendMode = a.tint[2] }
}

// Put the map's own lights that matter around `at` (metres, glTF frame) into the scene.
let haloTex = null;
function haloMaterial(c, opacity) {
  if (!haloTex) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,.55)');
    gr.addColorStop(0.5, 'rgba(255,255,255,.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    haloTex = new THREE.CanvasTexture(cv); haloTex.colorSpace = THREE.SRGBColorSpace;
  }
  return new THREE.SpriteMaterial({ map: haloTex, color: new THREE.Color(...c), transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
}

export function placeLights(scene, entry, at, max = 10) {
  const g = scene.userData.local;
  g.clear();
  const a = scene.userData.atmo || DEFAULT_ATMO;
  scene.userData.glowMats = entry.glowMats || [];
  for (const m of scene.userData.glowMats) m.emissiveIntensity = a.glow * m.userData.glow;
  const p = new THREE.Vector3(at.x, at.y, at.z);
  // the map's sun, when the preset asks for it, drives the key light
  if (a.useSun && entry.meta.sun) {
    scene.userData.keyDir = new THREE.Vector3(...entry.meta.sun.to).normalize();
    scene.userData.key.color.setRGB(...entry.meta.sun.c);
  }
  const baked = entry.meta.baked && tune.bake;
  scene.userData.hemi.visible = scene.userData.key.visible = !baked;
  const picked = baked ? [] : (entry.meta.lights || []).map(L => {
    // ev is relative to the map's median light; squash the range so hot lights stay pools,
    // not floodlights (the game fakes most of its bounce with baked light we do not have)
    const I = tune.lk * a.lights * Math.pow(2, Math.max(-3, Math.min(3, L.ev)) * tune.lg);
    const reach = Math.max(L.r * 1.25, 5);
    const d = p.distanceTo(new THREE.Vector3(...L.p));
    return { L, I, reach, score: d > reach + 10 ? 0 : I / Math.max(1, d * d) };
  }).filter(x => x.score > 0).sort((x, y) => y.score - x.score).slice(0, max);
  for (const { L, I, reach } of picked) {
    const col = new THREE.Color(...L.c);
    let light;
    if (L.t === 's') {
      light = new THREE.SpotLight(col, I, reach, Math.min(1.3, L.a * 1.2), 1, 2);
      light.target.position.set(L.p[0] + L.d[0], L.p[1] + L.d[1], L.p[2] + L.d[2]);
      g.add(light.target);
    } else {
      light = new THREE.PointLight(col, I, reach, 2);
    }
    light.position.set(...L.p);
    g.add(light);
  }
  // glow halos on every light of the map: one point cloud, one draw call, built once and faded by
  // distance in updateHalos (no popping)
  const halos = scene.userData.halos;
  if (halos.userData.entry !== entry || halos.userData.amount !== a.halos) {
    halos.clear();
    halos.userData.entry = entry; halos.userData.amount = a.halos;
    const Ls = a.halos > 0 ? entry.meta.lights || [] : [];
    if (Ls.length) {
      const pos = new Float32Array(Ls.length * 3), col = new Float32Array(Ls.length * 3), size = new Float32Array(Ls.length), base = new Float32Array(Ls.length);
      Ls.forEach((L, i) => {
        const strength = Math.pow(2, Math.max(-2, Math.min(3, L.ev)) * 0.5);
        pos.set(L.p, i * 3); col.set(L.c, i * 3);
        base[i] = a.halos * Math.min(1, strength * 0.4) * (entry.meta.baked ? 0.5 : 1);
        // a small glow on the bulb itself, not a ball of light in the room
        size[i] = Math.max(0.5, Math.min(2.2, L.r * 0.15)) * (0.8 + strength * 0.2);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('size', new THREE.BufferAttribute(size, 1));
      g.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(Ls.length), 1));
      g.userData.base = base;
      haloMaterial([1, 1, 1], 0);              // builds the shared glow texture
      const pts = new THREE.Points(g, new THREE.ShaderMaterial({
        uniforms: { map: { value: haloTex }, scale: { value: 1 } },
        vertexShader: `attribute float size, alpha; attribute vec3 color; varying vec3 vC; varying float vA; uniform float scale;
          void main() { vC = color; vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = min(512.0, size * scale / -mv.z); gl_Position = projectionMatrix * mv; if (alpha <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
        fragmentShader: `uniform sampler2D map; varying vec3 vC; varying float vA;
          void main() { gl_FragColor = vec4(vC * texture2D(map, gl_PointCoord).a * vA, 1.0); }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      pts.frustumCulled = false;
      pts.onBeforeRender = (r, sc, cam) => {
        // world size -> pixels: half the viewport height over tan(fov / 2)
        pts.material.uniforms.scale.value = r.getDrawingBufferSize(new THREE.Vector2()).y / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
      };
      halos.add(pts);
    }
  }
  updateHalos(scene, p);
  // the key light's shadow box follows the spawn
  const { key, keyDir } = scene.userData;
  key.target.position.copy(p);
  key.position.copy(p).addScaledVector(keyDir || new THREE.Vector3(0.35, 1, 0.45).normalize(), 70);
  key.shadow.needsUpdate = true;
  return picked.length;
}

export function updateHalos(scene, at) {
  const a = scene.userData.atmo || DEFAULT_ATMO;
  const dens = a.fog[1];
  const pts = scene.userData.halos.children[0];
  if (!pts) return;
  const g = pts.geometry, P = g.attributes.position.array, A = g.attributes.alpha, base = g.userData.base;
  for (let i = 0; i < base.length; i++) {
    const d = Math.hypot(P[i * 3] - at.x, P[i * 3 + 1] - at.y, P[i * 3 + 2] - at.z);
    const near = Math.min(1, Math.max(0, (d - 3) / 8));         // never a screen-filling glow up close
    const v = base[i] * near * Math.exp(-d * dens * 0.6);
    A.array[i] = v > 0.004 ? v : 0;
  }
  A.needsUpdate = true;
}

// The skybox comes out of the export at its authoring size (about 40 m wide): grow it and keep it
// centred on the camera so it reads as a distant sky.
export function attachSky(scene, entry, camera) {
  const sky = scene.userData.sky;
  sky.clear();
  const a = scene.userData.atmo || DEFAULT_ATMO;
  if (a.sky !== false && entry.skyMeshes?.length) for (const m of entry.skyMeshes) {
    const sk = entry.info?.sky || {};
    m.material.uniforms.yaw.value = (sk.yaw || 0) / 360;            // a fraction of the full turn
    m.material.uniforms.flip.value = sk.flip ? -1 : 1;
    m.material.uniforms.boost.value = sk.boost ?? entry.meta.skyBoost ?? 2.2;
    m.material.uniforms.haze.value = sk.haze ?? 0;
    m.material.uniforms.fogColor.value.set(a.fog[0]);
    sky.add(m);
  }
  sky.scale.setScalar(camera.far * 0.8);                         // unit sphere, just inside the far plane
  sky.position.copy(camera.position);
}

export function makeComposer(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  let ao = null;
  if (tune.ao) {
    ao = new GTAOPass(scene, camera, innerWidth, innerHeight);
    ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.4, thickness: 1.2, scale: 1.25, samples: 16 });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    ao.blendIntensity = 0.9;
    composer.addPass(ao);
  }
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.45, 0.5, 0.92);
  composer.addPass(bloom);
  scene.userData.bloom = bloom;
  composer.addPass(new OutputPass());
  return composer;
}

// lit surfaces: neon, bulbs, lit windows, backlit signs (names from the BO2/BO3 material libraries)
// (not "backlit": on BO3 that is light passing through cloth or glass, not a lamp)
const EMISSIVE = /neon_on|bulb|light_fluorescent|window_\w*lit|filament|lantern|light_recessed|lamp_on|desklamp_on|_emissive|_glow\b/;
// BO2 neons ship without a texture: their colour is in the name
const NEON = { red: '#ff2a1a', orange: '#ff7a14', yellow: '#ffd21e', green: '#2aff4a', cyan: '#22e6ff', blue: '#2a5cff', purple: '#b02aff', pink: '#ff3cc8', white: '#fff4e0' };

// What a lit surface glows with: its own glow image (BO3 emissive map) or its colour map, tinted by
// the material's glow colour (BO3 materials.json, BO2 neon name). The colour is normalised to its
// brightest channel so the hue survives; the brightness comes from the glow slider.
function litColour(m, n) {
  const lit = m.userData.lit || {};
  if (!lit.map || !m.emissiveMap) m.emissiveMap = m.map;
  const neon = /neon_on_([a-z]+)/.exec(n)?.[1];
  const c = lit.color ? new THREE.Color().setRGB(...lit.color, THREE.LinearSRGBColorSpace)
    : neon && NEON[neon] ? new THREE.Color(NEON[neon]) : new THREE.Color(1, 1, 1);
  const mx = Math.max(c.r, c.g, c.b);
  if (mx > 1e-4) c.multiplyScalar(1 / mx);
  m.emissive = c;
  // untextured neon: the tube itself takes the colour too
  if (!m.map && neon) m.color.copy(c).multiplyScalar(0.6);
  // a hue-preserving roll-off: past 1 the glow is compressed as a whole, never per channel (per
  // channel clipping is what turns every lamp white)
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { float mx = max(max(totalEmissiveRadiance.r, totalEmissiveRadiance.g), totalEmissiveRadiance.b);
        if (mx > 0.8) totalEmissiveRadiance *= (0.8 + 0.35 * log(1.0 + (mx - 0.8) / 0.35)) / mx; }`);
  };
  m.customProgramCacheKey = () => 'litRolloff';
}

export async function loadMap(id, onProgress) {
  if (cache.has(id)) return cache.get(id);
  const meta = await fetchJSON(`${paths.base}maps/${id}.json`);
  const gltf = await loader.loadAsync(`${paths.base}maps/${id}.glb`, e => onProgress?.(e.total ? e.loaded / e.total : 0));
  const root = gltf.scene;
  const skyMeshes = [], glowMats = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    const mats0 = Array.isArray(o.material) ? o.material : [o.material];
    if (mats0.some(m => /skybox/.test(m.name))) { skyMeshes.push(o); return }
    o.frustumCulled = true;
    o.castShadow = o.receiveShadow = true;
    for (const m of mats0) {
      const n = m.name || '';
      if (/atmos_glow|glow_fire/.test(n)) {              // fake light shafts / fire glow cards
        m.transparent = true; m.depthWrite = false; m.blending = THREE.AdditiveBlending;
        m.emissive = new THREE.Color(1, 1, 1); m.emissiveMap = m.map; m.userData.glow = 0.6; glowMats.push(m);
        o.castShadow = false;
      } else if (/lava_molten|lava_cooling/.test(n)) {
        // the colour map is the cooling rock (dark crust, orange cracks): the cracks glow
        const hot = /molten/.test(n);
        m.emissive = new THREE.Color(1, 1, 1); m.emissiveMap = m.map;
        m.userData.glow = hot ? 0.9 : 0.35; glowMats.push(m);
        o.castShadow = false;
      } else if (m.userData.multiply || (/(^|\/)decal_(grime|grunge|damage_wall)|com_stain/.test(n) && !n.startsWith('*'))) {
        // grime decals are dark-on-white multiply layers in the game: drawn opaque they read as white blobs
        m.transparent = true; m.depthWrite = false; m.premultipliedAlpha = true;
        m.blending = THREE.MultiplyBlending; m.polygonOffset = true; m.polygonOffsetFactor = -2;
        o.castShadow = false;
      } else if (m.userData.lit || (EMISSIVE.test(n) && !/_off\b|_off_|_dim/.test(n))) {
        litColour(m, n);
        m.userData.glow = 1; glowMats.push(m);
        o.castShadow = false;
      }
    }
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of ms) {
      if (m.alphaTest > 0) m.alphaToCoverage = true;
      m.envMapIntensity = 0;
    }
  });
  if (meta.baked) useBake(root, meta.baked, glowMats);
  // The game draws its sky from a lat-long image sampled by view direction (the dome's UVs are
  // not used): rebuild that as a sphere around the camera.
  const skyMap = skyMeshes.map(m => [m.material].flat()[0]?.map).find(Boolean);
  for (const m of skyMeshes) m.removeFromParent();
  skyMeshes.length = 0;
  if (meta.skyImage) {                                  // BO2: cube unwrapped by tools/bo2_sky.py
    const t = new THREE.TextureLoader().load(`${paths.base}${meta.skyImage}`);
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;                                    // same convention as the glTF sky textures
    skyMeshes.push(makeSky(t, meta.skyBoost ?? 1));
  } else if (skyMap) skyMeshes.push(makeSky(skyMap, meta.skyBoost ?? 2.2));
  // spawn triangles, area-weighted cumulative table
  let acc = 0;
  const cum = meta.spawns.map(s => (acc += s.a));
  const entry = { id, meta, root, cum, total: acc, skyMeshes, glowMats };
  cache.set(id, entry);
  return entry;
}

export function makeSky(map, boost) {
  map.generateMipmaps = true; map.minFilter = THREE.LinearMipmapLinearFilter; map.anisotropy = 4;
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, boost: { value: boost }, yaw: { value: 0 }, flip: { value: 1 },
      haze: { value: 0 }, fogColor: { value: new THREE.Color() } },
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    // haze > 0: the sky fades into the fog colour towards the horizon (sine of the elevation where
    // the fade ends) and is fog below it, so the far terrain meets the sky without a seam
    fragmentShader: `uniform sampler2D map; uniform float boost, yaw, flip, haze; uniform vec3 fogColor; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = vec3(d.x, -d.z, d.y);                       // three (Y up) -> game frame (Z up)
        float u = 0.5 + flip * atan(c.y, c.x) / 6.2831853 + yaw;
        float v = acos(clamp(c.z, -1.0, 1.0)) / 3.1415927;
        // explicit gradients: no mip seam where u wraps
        vec2 uv = vec2(fract(u), v), g = vec2(0.5 + flip * atan(c.y, abs(c.x) + 1e-4) / 6.2831853, v);
        vec3 col = textureGrad(map, uv, dFdx(g), dFdy(g)).rgb * boost;
        if (haze > 0.001) col = mix(fogColor, col, smoothstep(0.0, haze, c.z));
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
  m.renderOrder = -10; m.frustumCulled = false;
  return m;
}

// Baked maps: the light lives in the vertex / instance colours (stored / scale), so surfaces are
// drawn unlit: texture x colour x scale. Glowing materials keep their emissive path.
function useBake(root, baked, glowMats) {
  const glow = new Set(glowMats);
  const cache = new Map();
  root.traverse(o => {
    if (!o.isMesh) return;
    const lit = !!o.geometry.attributes.color || !!o.instanceColor;
    const conv = m => {
      if (!tune.bake) { m.vertexColors = false; if (o.instanceColor) o.instanceColor = null; return m }
      if (glow.has(m)) return m;
      const key = m.uuid + lit + !!o.geometry.attributes._BAKE_PX + !!o.geometry.attributes._layer_weights;
      if (!cache.has(key)) {
        const b = new THREE.MeshBasicMaterial({
          name: m.name, map: m.map, color: m.color.clone().multiplyScalar(lit ? baked.scale : 0.12),
          vertexColors: !!o.geometry.attributes.color, transparent: m.transparent, opacity: m.opacity,
          alphaTest: m.alphaTest, alphaToCoverage: m.alphaToCoverage, side: m.side, blending: m.blending,
          depthWrite: m.depthWrite, polygonOffset: m.polygonOffset, polygonOffsetFactor: m.polygonOffsetFactor,
          premultipliedAlpha: m.premultipliedAlpha,
        });
        // multiply decals darken what is under them: their own colour must stay unlit
        if (m.blending === THREE.MultiplyBlending) { b.color.copy(m.color); b.vertexColors = false }
        // self-lit cards (chalk wallbuys glow in game): unlit, a little hot for the bloom
        if (m.userData.emissive) { b.color.copy(m.color).multiplyScalar(0.9); b.vertexColors = false }
        // decals sit on the wall: pull them forward so they never fight with it
        if (m.userData.decal) { b.polygonOffset = true; b.polygonOffsetFactor = -2; b.polygonOffsetUnits = -2; b.depthWrite = false }
        // shader patches: instanced props read light from their ambient cube (picked by the
        // model-space normal); BO2 blended surfaces add their layers (own UVs, per-vertex weights)
        const cube = !!o.geometry.attributes._BAKE_PX && !m.userData.emissive;
        const layers = m.userData.layers && o.geometry.attributes._layer_weights ? m.userData.layers : null;
        const lmaps = layers ? [m.emissiveMap, m.aoMap, m.metalnessMap].slice(0, layers.length) : [];
        // BO3 reveal blends: the layer shows where its grey mask is above 1 - vertex alpha
        const reveal = m.userData.reveal && m.aoMap && b.vertexColors ? m.aoMap : null;
        for (const t of lmaps) if (t && t.colorSpace !== THREE.SRGBColorSpace) { t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true }
        if (cube || layers || reveal) {
          b.onBeforeCompile = sh => {
            let vd = '', vb = '', fd = '', fb = '', fc = '';
            if (reveal) {
              sh.uniforms.revealMap = { value: reveal };
              fd += 'uniform sampler2D revealMap;\n';
              fc += `{ float th = 1.0 - vColor.a; diffuseColor.a = smoothstep(th - 0.06, th + 0.06, texture2D(revealMap, vMapUv).r); }\n`;
            }
            if (cube) {
              vd += 'attribute vec3 _BAKE_PX, _BAKE_NX, _BAKE_PY, _BAKE_NY, _BAKE_PZ, _BAKE_NZ;\n';
              vb += `vec3 bn = normalize(normal), b2 = bn * bn;
                vColor.xyz = b2.x * (bn.x > 0.0 ? _BAKE_PX : _BAKE_NX) + b2.y * (bn.y > 0.0 ? _BAKE_PY : _BAKE_NY) + b2.z * (bn.z > 0.0 ? _BAKE_PZ : _BAKE_NZ);\n`;
            }
            if (layers) {
              vd += 'attribute vec4 _layer_weights; varying vec4 vLW;\n'; vb += 'vLW = _layer_weights;\n';
              fd += 'varying vec4 vLW;\n';
              layers.forEach((mode, i) => {
                const k = i + 1;
                sh.uniforms['layerMap' + k] = { value: lmaps[i] };
                vd += `attribute vec2 uv${k}; varying vec2 vL${k};\n`; vb += `vL${k} = uv${k};\n`;
                fd += `uniform sampler2D layerMap${k}; varying vec2 vL${k};\n`;
                const w = ['vLW.y', 'vLW.z', 'vLW.w'][i];
                fb += mode === 'mul'
                  ? `{ vec4 l = texture2D(layerMap${k}, vL${k}); diffuseColor.rgb *= mix(vec3(1.0), l.rgb, ${w}); }\n`
                  : `{ vec4 l = texture2D(layerMap${k}, vL${k}); diffuseColor.rgb = mix(diffuseColor.rgb, l.rgb, clamp(${w} * l.a, 0.0, 1.0)); }\n`;
              });
            }
            // three declares uv1..3 itself when a map uses them; ours are plain attributes
            vd = vd.replace(/attribute vec2 uv(\d);/g, '#ifndef USE_UV$1\nattribute vec2 uv$1;\n#endif\n');
            sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + vd)
              .replace('#include <color_vertex>', '#include <color_vertex>\n' + vb);
            if (fb || fc) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + fd)
              .replace('#include <map_fragment>', '#include <map_fragment>\n' + fb)
              .replace('#include <color_fragment>', '#include <color_fragment>\n' + fc);
          };
          b.customProgramCacheKey = () => `bake${cube ? 'C' : ''}${layers ? layers.join('') : ''}${reveal ? 'R' : ''}`;
        }
        cache.set(key, b);
      }
      return cache.get(key);
    };
    o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
    o.castShadow = o.receiveShadow = false;
  });
}

// Uniform random point on the player navmesh: triangle by area, then barycentric.
export function randomSpawn(entry, rnd = Math.random) {
  const r = rnd() * entry.total;
  let lo = 0, hi = entry.cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (entry.cum[mid] < r) lo = mid + 1; else hi = mid }
  const s = entry.meta.spawns[lo];
  const zone = s.z != null ? entry.meta.zones?.[s.z] : null;
  if (s.t.length === 3) return { x: s.t[0], y: s.t[1], z: s.t[2], floor: s.f, zone };   // path node
  let u = rnd(), v = rnd();
  if (u + v > 1) { u = 1 - u; v = 1 - v }
  const t = s.t;
  const p = [0, 1, 2].map(i => t[i] + u * (t[3 + i] - t[i]) + v * (t[6 + i] - t[i]));
  return { x: p[0], y: p[1], z: p[2], floor: s.f, zone };
}

// Top-down orthographic render of one floor: everything above the floor's ceiling is clipped.
export function bakeFloor(renderer, entry, floorIdx, px = 1024) {
  const { meta, root } = entry;
  const f = meta.floors[floorIdx];
  const b = meta.minimap.rect;                        // [x0, z0, x1, z1]
  const w = b[2] - b[0], h = b[3] - b[1];
  const W = w >= h ? px : Math.round(px * w / h);
  const H = w >= h ? Math.round(px * h / w) : px;
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 2000);
  cam.position.set((b[0] + b[2]) / 2, f.ceil + 50, (b[1] + b[3]) / 2);
  cam.up.set(0, 0, -1);                               // image top = -Z (game north)
  cam.lookAt(cam.position.x, 0, cam.position.z);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0c0e);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2.6));
  scene.add(root);
  const rt = new THREE.WebGLRenderTarget(W, H, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  const prevPlanes = renderer.clippingPlanes;
  renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), f.ceil)];
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  const buf = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf);
  renderer.setRenderTarget(null);
  renderer.clippingPlanes = prevPlanes;
  scene.remove(root);
  rt.dispose();
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) img.data.set(buf.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
  ctx.putImageData(img, 0, 0);
  return c;
}

export function scoreFor(meta, distM) {
  const r = meta.minimap.rect;
  const diag = Math.hypot(r[2] - r[0], r[3] - r[1]);
  if (distM <= 1.5) return 5000;
  return Math.round(5000 * Math.exp(-distM / (diag / 9)));
}
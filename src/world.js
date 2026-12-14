// Shared 3D layer: renderer, map loading, spawn picking, top-down bakes.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export const EYE = 1.52;          // BO3 standing view height (60 in) in metres

export const paths = { base: '' };   // site root, relative to the page

// Cache busting: the published site loads its modules as world.js?v=<commit> (tools/deploy.sh
// stamps them). Map data carries the same stamp, so after a publish a browser never mixes new
// code with stale cached files. Shared textures are named by content hash and need none.
export const VERSION = new URL(import.meta.url).searchParams.get('v') || '';
export const bust = url => VERSION && !/^(blob|data):/.test(url) ? url + (url.includes('?') ? '&' : '?') + 'v=' + VERSION : url;

const cache = new Map();

export async function fetchJSON(url) {
  const r = await fetch(bust(url), { cache: 'no-cache' });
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
const tune = { lk: +(q.get('lk') || 1), lg: +(q.get('lg') || 0.5), ao: q.get('ao') === '1', bake: q.get('bake') !== '0',
  cull: q.get('cull') === '0' ? 0 : +(q.get('cull') || 0.02) };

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
  // a fitted tone (atmo.tone) replaces the CSS grade; ?tone=0 shows the plain render (for fitting)
  const plain = new URLSearchParams(location.search).get('tone') === '0';
  const tone = plain ? null : a.tone;
  const g = scene.userData.grade?.uniforms;
  if (g) {
    const t = { exposure: 1, gamma: 1, sat: 1, warm: 0, green: 0, lift: 0, ...(tone || {}) };
    // exposure brightens the surfaces only (below): applied on the image, it multiplied the glow
    // cards, halos and bloom too (TranZit x5.5: flat cream cards, white blobs)
    g.exposure.value = 1; g.gamma.value = t.gamma; g.sat.value = t.sat; g.lift.value = t.lift;
    // white balance around unit luminance
    const b = [1 + t.warm - t.green / 2, 1 + t.green, 1 - t.warm - t.green / 2];
    const l = 0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2];
    g.bal.value.set(b[0] / l, b[1] / l, b[2] / l);
  }
  const gain = tone?.exposure ?? 1;
  scene.traverse(o => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material])
      if (m.userData.surface) m.color.copy(m.userData.base).multiplyScalar(gain);
  });
  const [sat, con, bri] = tone || plain || !a.grade ? [1, 1, 1] : a.grade;
  renderer.domElement.style.filter = `saturate(${sat}) contrast(${con}) brightness(${bri})`;
  const tint = document.querySelector('.tint');
  // the fitted tone already carries the map's colour: no tint overlay on top of it
  if (tint) { tint.style.background = a.tint[0]; tint.style.opacity = tone || plain ? 0 : a.tint[1]; tint.style.mixBlendMode = a.tint[2] }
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
  // threshold above the surfaces' roll-off (0.92): only emissive glow blooms
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.45, 0.5, 1.0);
  composer.addPass(bloom);
  scene.userData.bloom = bloom;
  composer.addPass(new OutputPass());
  // final grade, fitted per map on the game's own screenshots (tools/fit_tone.py, maps/index.json
  // atmo.tone). The same maths as fit_tone.py's apply(): keep both in step.
  const grade = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, exposure: { value: 1 }, gamma: { value: 1 }, sat: { value: 1 },
      bal: { value: new THREE.Vector3(1, 1, 1) }, lift: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float exposure, gamma, sat, lift; uniform vec3 bal; varying vec2 vUv;
      vec3 toLin(vec3 s) { return mix(s / 12.92, pow((s + 0.055) / 1.055, vec3(2.4)), step(0.04045, s)); }
      vec3 toSrgb(vec3 l) { return mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }
      void main() {
        vec4 t = texture2D(tDiffuse, vUv);
        vec3 c = toLin(clamp(t.rgb, 0.0, 1.0)) * exposure;
        const vec3 W = vec3(0.2126, 0.7152, 0.0722);
        float L = max(dot(c, W), 1e-5);
        c *= pow(L, gamma - 1.0);
        float L2 = dot(c, W);
        c = max(mix(vec3(L2), c, sat), 0.0) * bal;
        vec3 s = toSrgb(clamp(c, 0.0, 1.0));
        gl_FragColor = vec4(s * (1.0 - lift) + lift, t.a);
      }`,
  });
  composer.addPass(grade);
  scene.userData.grade = grade;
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
  // maps/<id>.gltf + .bin; textures shared between maps in maps/tex/<hash>.webp (the browser
  // caches them once). Kino has ~2000 of them: left to GLTFLoader they are all requested at once
  // and hundreds fail (white surfaces). Fetch them first, 12 at a time with retries, and hand the
  // loader blob URLs. Progress: textures (85 %), then the geometry.
  const base = `${paths.base}maps/`;
  const json = await (await fetch(bust(`${base}${id}.gltf`))).json();
  const uris = [...new Set((json.images || []).map(im => im.uri).filter(Boolean))];
  const blobs = new Map();
  let done = 0;
  const one = async uri => {
    for (let k = 0; k < 4; k++) {
      try {
        const r = await fetch(base + uri);
        if (r.ok) { blobs.set(uri, URL.createObjectURL(await r.blob())); break }
      } catch { /* retry */ }
      await new Promise(res => setTimeout(res, 300 * (k + 1)));
    }
    onProgress?.(0.85 * ++done / uris.length);
  };
  const queue = [...uris];
  await Promise.all([...Array(12)].map(async () => { while (queue.length) await one(queue.shift()) }));
  const mgr = new THREE.LoadingManager();
  mgr.setURLModifier(url => { const k = url.slice(url.indexOf('tex/')); return url.includes('tex/') && blobs.has(k) ? blobs.get(k) : bust(url) });
  const gltf = await new GLTFLoader(mgr).setMeshoptDecoder(MeshoptDecoder).parseAsync(JSON.stringify(json), base);
  for (const u of blobs.values()) URL.revokeObjectURL(u);
  onProgress?.(1);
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
        // the game multiplies them by their vertex colour (~0.2 on TranZit's): at full strength they
        // read as flat cream cards floating over the lava
        m.emissive = new THREE.Color(1, 1, 1); m.emissiveMap = m.map; m.userData.glow = 0.15; glowMats.push(m);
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
    const t = new THREE.TextureLoader().load(bust(`${paths.base}${meta.skyImage}`));
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;                                    // same convention as the glTF sky textures
    skyMeshes.push(makeSky(t, meta.skyBoost ?? 1));
  } else if (skyMap) skyMeshes.push(makeSky(skyMap, meta.skyBoost ?? 2.2));
  // spawn triangles, area-weighted cumulative table
  let acc = 0;
  const cum = meta.spawns.map(s => (acc += s.a));
  const cull = setupCulling(root);
  const entry = { id, meta, root, cum, total: acc, skyMeshes, glowMats, cull };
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

// Draw only what can be seen at a useful size: an object of radius r is drawn while
// r / distance > tune.cull (?cull=, 0 = off; 0.02: a 0.3 m cup vanishes past ~15 m, a wall never;
// Kino: draw calls -43 %, triangles -36 %, no visible difference).
// Instanced props keep ONE draw call per mesh: cull() packs the instances still worth drawing at
// the front of the instance buffers and sets the count (splitting them into cells cost more draw
// calls than it saved); a mesh left with none is not drawn at all.
function setupCulling(root) {
  const list = [];
  if (!tune.cull) return list;
  const v = new THREE.Vector3(), m4 = new THREE.Matrix4(), sc = new THREE.Vector3();
  root.updateWorldMatrix(true, true);
  root.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const r0 = g.boundingSphere.radius;
    if (!o.isInstancedMesh) {
      v.copy(g.boundingSphere.center).applyMatrix4(o.matrixWorld);
      const r = r0 * o.matrixWorld.getMaxScaleOnAxis();
      list.push({ o, x: v.x, y: v.y, z: v.z, ext: r, size: r });
      return;
    }
    const n = o.count, P = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      o.getMatrixAt(i, m4); m4.premultiply(o.matrixWorld);
      v.copy(g.boundingSphere.center).applyMatrix4(m4);
      const r = r0 * sc.setFromMatrixScale(m4).x;
      P.set([v.x, v.y, v.z, r], i * 4);
    }
    // the per-instance buffers and their full copies
    const bufs = [o.instanceMatrix, ...(o.instanceColor ? [o.instanceColor] : []),
      ...Object.values(g.attributes).filter(a => a.isInstancedBufferAttribute)];
    const src = bufs.map(a => a.array.slice());
    o.frustumCulled = true;                       // on the bounds of the instances shown (cull)
    o.boundingSphere = new THREE.Sphere();
    list.push({ o, inst: { n, P, bufs, src, shown: n } });
  });
  return list;
}

export function cull(entry, pos) {
  const k = tune.cull;
  for (const c of entry.cull) {
    if (!c.inst) {
      const d = Math.max(0.1, Math.hypot(c.x - pos.x, c.y - pos.y, c.z - pos.z) - c.ext);
      c.o.visible = c.size / d > k;
      continue;
    }
    const { n, P, bufs, src } = c.inst;
    let j = 0, x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = P[i * 4], y = P[i * 4 + 1], z = P[i * 4 + 2], r = P[i * 4 + 3];
      const d = Math.max(0.1, Math.hypot(x - pos.x, y - pos.y, z - pos.z) - r);
      if (r / d <= k) continue;
      x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); z0 = Math.min(z0, z - r);
      x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r); z1 = Math.max(z1, z + r);
      if (j !== i) bufs.forEach((a, b) => { const w = a.itemSize; a.array.set(src[b].subarray(i * w, i * w + w), j * w) });
      else if (c.inst.shown !== n) bufs.forEach((a, b) => { const w = a.itemSize; a.array.set(src[b].subarray(i * w, i * w + w), j * w) });
      j++;
    }
    c.o.count = j; c.o.visible = j > 0; c.inst.shown = j;
    // bounds of what is shown, in the mesh's space (instance positions are world: undo the root)
    if (j) {
      const s = c.o.boundingSphere, inv = c.inst.inv ||= c.o.matrixWorld.clone().invert();
      s.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).applyMatrix4(inv);
      s.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 / Math.max(1e-6, c.o.matrixWorld.getMaxScaleOnAxis());
    }
    if (j) for (const a of bufs) { a.clearUpdateRanges(); a.addUpdateRange(0, j * a.itemSize); a.needsUpdate = true }
  }
}

// Baked maps: the light lives in the vertex / instance colours (stored / scale), so surfaces are
// drawn unlit: texture x colour x scale. Glowing materials keep their emissive path.
function useBake(root, baked, glowMats) {
  const glow = new Set(glowMats);
  let decalN = 0;
  const cache = new Map();
  root.traverse(o => {
    if (!o.isMesh) return;
    const lit = !!o.geometry.attributes.color || !!o.instanceColor;
    const conv = m => {
      if (!tune.bake) { m.vertexColors = false; if (o.instanceColor) o.instanceColor = null; return m }
      // a lamp, neon or flame whose glow IS its colour map stays a glowing material. A surface with
      // its own glow mask (embers in burnt wood, a gauge on the power switch) is lit like the rest
      // and only its mask glows: kept as a standard material it had no light at all (black) apart
      // from the mask
      const maskGlow = glow.has(m) && m.map && m.emissiveMap && m.emissiveMap !== m.map && m.blending === THREE.NormalBlending;
      if (glow.has(m) && !maskGlow) return m;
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
        if (m.userData.emissive && !maskGlow) { b.color.copy(m.color).multiplyScalar(0.9); b.vertexColors = false }
        if (maskGlow) {
          b.userData.glow = m.userData.glow; b.emissiveIntensity = m.emissiveIntensity;
          const gi = glowMats.indexOf(m); if (gi >= 0) glowMats[gi] = b; else glowMats.push(b);   // the glow slider drives it
        }
        // decals sit on the wall: pull them forward so they never fight with it
        if (m.userData.decal) { b.polygonOffset = true; b.polygonOffsetFactor = -2; b.polygonOffsetUnits = -2; b.depthWrite = false }
        // shader patches: instanced props read light from their ambient cube (picked by the
        // model-space normal); BO2 blended surfaces add their layers (own UVs, per-vertex weights)
        const cube = !!o.geometry.attributes._BAKE_PX && (!m.userData.emissive || maskGlow);
        const layers = m.userData.layers && o.geometry.attributes._layer_weights ? m.userData.layers : null;
        const lmaps = layers ? [m.emissiveMap, m.aoMap, m.metalnessMap].slice(0, layers.length) : [];
        // BO3 reveal blends: the layer shows where its grey mask is above 1 - vertex alpha (the mask
        // is read with the colour map's UVs: a reveal material without a colour map is left as is,
        // or its shader fails to compile)
        const reveal = m.userData.reveal && m.aoMap && b.vertexColors && b.map ? m.aoMap : null;
        // reveal decals with no colour map (wet puddles: gloss/normal only, the export's albedo is
        // the identity normal map): nothing we can draw, and drawn as is they are black slabs
        if (m.userData.reveal && m.userData.decal && !b.map) b.visible = false;
        for (const t of lmaps) if (t && t.colorSpace !== THREE.SRGBColorSpace) { t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true }
        // lit surfaces: the map's exposure (atmo.tone) scales their colour, and a soft roll-off keeps
        // them under the bloom threshold: only real lights bloom, not white snow or a hot wall
        const surf = (!m.userData.emissive || maskGlow) && m.blending !== THREE.MultiplyBlending;
        if (surf) { b.userData.base = b.color.clone(); b.userData.surface = true }
        if (cube || layers || reveal || surf || maskGlow) {
          b.onBeforeCompile = sh => {
            let vd = '', vb = '', fd = '', fb = '', fc = '';
            if (reveal) {
              // coverage = the colour map's own alpha (peeled paint has holes) x the reveal
              // threshold (vColor.a is the threshold here, not an opacity)
              sh.uniforms.revealMap = { value: reveal };
              fd += 'uniform sampler2D revealMap;\n';
              fc += `{ float th = 1.0 - vColor.a; diffuseColor.a = texture2D(map, vMapUv).a * smoothstep(th - 0.06, th + 0.06, texture2D(revealMap, vMapUv).r); }\n`;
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
            if (surf) sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `{
                float mx = max(max(outgoingLight.r, outgoingLight.g), outgoingLight.b);
                if (mx > 0.7) outgoingLight *= (0.7 + 0.22 * (1.0 - exp(-(mx - 0.7) / 0.22))) / mx;
              }
              #include <opaque_fragment>`);
            if (maskGlow) {
              sh.uniforms.glowMap = { value: m.emissiveMap };
              sh.uniforms.glowCol = { value: m.emissive };
              sh.uniforms.glowI = { get value() { return b.emissiveIntensity ?? 1 } };
              sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D glowMap; uniform vec3 glowCol; uniform float glowI;\n')
                .replace('#include <opaque_fragment>', 'outgoingLight += texture2D(glowMap, vMapUv).rgb * glowCol * glowI;\n#include <opaque_fragment>');
            }
          };
          b.customProgramCacheKey = () => `bake${cube ? 'C' : ''}${layers ? layers.join('') : ''}${reveal ? 'R' : ''}${surf ? 'S' : ''}${maskGlow ? 'G' : ''}`;
        }
        cache.set(key, b);
      }
      return cache.get(key);
    };
    const mm = [].concat(o.material)[0];
    o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
    o.castShadow = o.receiveShadow = false;
    // blended wall layers (reveal blends, grime, decals) stack on the same surface: sorted by
    // distance like other transparent things, their order flipped with the camera position and
    // a whole layer popped in or out. Draw them in a fixed order instead: blend layers first,
    // then real decals, then chalk and glowing cards, each in file order.
    if (mm?.transparent && (mm.userData?.decal || mm.userData?.reveal || mm.userData?.multiply || /^world/.test(o.name))) {
      decalN++;
      const tier = /chalk/.test(mm.name) || mm.userData?.emissive ? 3 : /decal/.test(mm.name) ? 2 : 1;
      o.renderOrder = tier + decalN * 1e-5;
    }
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
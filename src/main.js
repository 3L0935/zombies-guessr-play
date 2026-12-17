// Zombies Guessr: solo, 5 rounds. Pop on a map, look around, pin where you are.
import * as THREE from 'three';
import * as W from './world.js?v=300e190-2612171044';
import { mountTuner } from './tune.js?v=300e190-2612171044';
import * as Walk from './walk.js?v=300e190-2612171044';

const $ = s => document.querySelector(s);
const ROUNDS = 5;

/* ---------------- i18n (auto FR/EN, manual choice wins) ---------------- */
const STR = {
  en: {
    lead: 'You come to somewhere on a Treyarch zombies map. Look around, then pin where you stand.',
    play: 'Play 5 rounds', round: 'Round', score: 'Score', quit: 'Quit',
    hint: 'Drag to look around, scroll to zoom', loading: 'Loading the map',
    hintTouch: 'Drag to look around, pinch to zoom', openMap: 'Map', pinOnMap: 'Your pin', closeMap: 'Fold the map',
    hintFree: 'Click to take the mouse, WASD to move, click to walk to the crosshair, Esc to let go',
    hintFreeTouch: 'Drag to look, tap the floor to walk there',
    modeStatic: 'Static', modeStaticSub: 'Look around from where you stand',
    modeFree: 'Move', modeFreeSub: 'Walk around, the start stays marked',
    modeLabel: 'Game mode', poolLabel: 'Maps', allMaps: 'All maps', only: g => `${g} only`, soon: 'Not in the pool yet',
    noMaps: 'Pick at least one map', fromStart: 'From start', back: 'Back to start', fwd: 'Forward', bwd: 'Back',
    placePin: 'Place your pin on the map', guess: 'Guess', next: 'Next round', results: 'See results',
    final: 'Final score', again: 'Play again', floor: 'Floor', ground: 'Ground',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomFit: 'Whole map',
    mapsLine: n => `${n} map${n > 1 ? 's' : ''} selected`,
    away: m => `${m} m away`, wrongMap: 'Wrong map', wrongFloor: 'wrong floor',
    youWere: (map, game) => `You were on ${map} (${game}).`, perfect: 'Right on it.',
    loadFail: 'The map failed to load. Check your connection and reload.',
  },
  fr: {
    lead: "Tu reprends conscience quelque part sur une map zombies de Treyarch. Regarde autour, puis place ton pin là où tu es.",
    play: 'Jouer 5 manches', round: 'Manche', score: 'Score', quit: 'Quitter',
    hint: 'Glisse pour regarder, molette pour zoomer', loading: 'Chargement de la map',
    hintTouch: 'Glisse pour regarder, pince pour zoomer', openMap: 'Carte', pinOnMap: 'Ton pin', closeMap: 'Replier la carte',
    hintFree: 'Clic pour prendre la souris, ZQSD pour bouger, clic pour marcher jusqu\'au viseur, Échap pour lâcher',
    hintFreeTouch: 'Glisse pour regarder, touche le sol pour y aller',
    modeStatic: 'Fixe', modeStaticSub: 'Tu regardes autour, sans bouger',
    modeFree: 'Libre', modeFreeSub: 'Tu te balades, le départ reste marqué',
    modeLabel: 'Mode de jeu', poolLabel: 'Maps', allMaps: 'Toutes les maps', only: g => `${g} seulement`, soon: 'Pas encore dans le pool',
    noMaps: 'Choisis au moins une map', fromStart: 'Du départ', back: 'Retour au départ', fwd: 'Avancer', bwd: 'Reculer',
    placePin: 'Place ton pin sur la carte', guess: 'Valider', next: 'Manche suivante', results: 'Voir le score',
    final: 'Score final', again: 'Rejouer', floor: 'Étage', ground: 'RDC',
    zoomIn: 'Zoomer', zoomOut: 'Dézoomer', zoomFit: 'Toute la carte',
    mapsLine: n => `${n} map${n > 1 ? 's' : ''} sélectionnée${n > 1 ? 's' : ''}`,
    away: m => `à ${m} m`, wrongMap: 'Mauvaise map', wrongFloor: 'mauvais étage',
    youWere: (map, game) => `Tu étais sur ${map} (${game}).`, perfect: 'Pile dessus.',
    loadFail: "La map n'a pas pu charger. Vérifie ta connexion et recharge.",
  },
};
const lang = (localStorage.getItem('zg-lang') || (navigator.languages?.[0] || navigator.language || 'en')).toLowerCase().startsWith('fr') ? 'fr' : 'en';
const t = (k, ...a) => { const v = STR[lang][k]; return typeof v === 'function' ? v(...a) : v };
document.documentElement.lang = lang;
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel));

/* ---------------- 3D view ---------------- */
const canvas = $('#view');
const renderer = W.makeRenderer(canvas);
const scene = W.makeScene();
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 1500);
const composer = W.makeComposer(renderer, scene, camera);
W.applyAtmo(scene, renderer);
camera.rotation.order = 'YXZ';
const look = { yaw: 0, pitch: 0, fov: 75 };
let dirty = true;
const mode = { v: localStorage.getItem('zg-mode') === 'free' ? 'free' : 'static' };
const held = new Set();                  // movement keys / touch buttons held down
const holo = Walk.makeHologram();
scene.add(holo);
if (new URLSearchParams(location.search).has('debug')) window.__zg = { THREE, scene, renderer, get walk() { return walk }, held, mode, camera, get game() { return game }, holo, look, setDirty: () => (dirty = true), walkTo: (x, y) => walkToScreen(x, y) };
const walk = { entry: null, nav: null, pos: new THREE.Vector3(), lit: new THREE.Vector3(), zone: null, info: null };

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  dirty = true;
}
addEventListener('resize', resize);
resize();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (mode.v === 'free' && walk.nav && (held.size || walk.target) && !$('#hud').hidden && $('#result').hidden) step(dt);
  if (holo.visible) {
    // the start marker vanishes while you stand in it
    const d = Math.hypot(camera.position.x - holo.position.x, camera.position.z - holo.position.z);
    const f = Math.min(1, Math.max(0, (d - 0.5) / 1.5));
    if (f !== holo.userData.f) { holo.userData.f = f; holo.traverse(o => o.material && (o.material.opacity = o.material.userData.base * f)); dirty = true }
  }
  if (dirty) {
    camera.rotation.set(look.pitch, look.yaw, 0);
    camera.fov = look.fov;
    camera.updateProjectionMatrix();
    scene.userData.sky.position.copy(camera.position);
    // the shown map: skip what is off screen or too small to see from here
    const shown = scene.children.find(c => c.userData.mapRoot);
    if (shown && shown.userData.entry && camera.position.distanceToSquared(shown.userData.culledAt ||= new THREE.Vector3(1e9, 0, 0)) > 0.25) {
      W.cull(shown.userData.entry, camera.position); shown.userData.culledAt.copy(camera.position);
    }
    composer.render();
    dirty = false;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function step(dt) {
  const f = (held.has('f') ? 1 : 0) - (held.has('b') ? 1 : 0);
  const r = (held.has('r') ? 1 : 0) - (held.has('l') ? 1 : 0);
  if (f || r) walk.target = null;                           // keys take over a click-walk
  if (walk.target) {
    const dx = walk.target.x - walk.pos.x, dz = walk.target.z - walk.pos.z, dist = Math.hypot(dx, dz);
    const sp = Math.min(dist, 4.5 * dt);
    const x0 = walk.pos.x, z0 = walk.pos.z;
    const k = Math.max(1, Math.ceil(sp / 0.25));
    for (let i = 0; i < k; i++) Walk.tryMove(walk.nav, walk.pos, dx / dist * sp / k, dz / dist * sp / k);
    if (dist < 0.15 || Math.hypot(walk.pos.x - x0, walk.pos.z - z0) < sp * 0.3) walk.target = null;   // arrived or blocked
    camera.position.set(walk.pos.x, walk.pos.y + W.EYE, walk.pos.z);
    afterMove(); dirty = true;
    return;
  }
  if (!f && !r) return;
  const speed = (held.has('run') ? 6.5 : 3.2) * dt;
  const n = Math.hypot(f, r);
  const sy = Math.sin(look.yaw), cy = Math.cos(look.yaw);
  // camera looks down -Z at yaw 0
  const dx = (-sy * f + cy * r) / n * speed, dz = (-cy * f - sy * r) / n * speed;
  // sub-steps so a fast frame cannot skip over a gap in the walkable area
  const k = Math.ceil(Math.hypot(dx, dz) / 0.25);
  for (let i = 0; i < k; i++) Walk.tryMove(walk.nav, walk.pos, dx / k, dz / k);
  camera.position.set(walk.pos.x, walk.pos.y + W.EYE, walk.pos.z);
  afterMove();
  dirty = true;
}

function afterMove() {
  const r = game.rounds[game.i];
  if (!r?.spot) return;
  $('#fromV').textContent = Math.round(Math.hypot(walk.pos.x - r.spot.x, walk.pos.z - r.spot.z)) + ' m';
  // zone mood follows the player (TranZit tunnel, Kino alley...)
  const zone = walk.nav.hit?.z != null ? walk.entry.meta.zones?.[walk.nav.hit.z] : walk.zone;
  if (zone !== walk.zone) {
    walk.zone = zone;
    const a = W.atmoFor(walk.info, zone);
    if (JSON.stringify(a) !== JSON.stringify(r.atmo)) { r.atmo = a; W.applyAtmo(scene, renderer, a); setFar(a) }
  }
  W.updateHalos(scene, camera.position);
  // nearby map lights and the shadow box follow every 12 m (dynamic-light maps only)
  if (!walk.entry.meta.baked && camera.position.distanceTo(walk.lit) > 12) {
    walk.lit.copy(camera.position);
    W.placeLights(scene, walk.entry, camera.position);
  }
}

function setFar(a) {
  // nothing beyond the fog is visible: clip there (big win on large maps)
  camera.far = Math.min(1500, Math.max(60, 4.5 / Math.max(1e-4, a.fog?.[1] ?? 0.03)));
  camera.updateProjectionMatrix();
}

function backToStart() {
  const r = game.rounds[game.i];
  if (!r?.spot) return;
  walk.pos.set(r.spot.x, r.spot.y, r.spot.z); walk.target = null;
  camera.position.set(r.spot.x, r.spot.y + W.EYE, r.spot.z);
  afterMove();
  dirty = true;
}

{ // movement keys (by physical position: WASD on QWERTY, ZQSD on AZERTY)
  const KEYS = { KeyW: 'f', KeyS: 'b', KeyA: 'l', KeyD: 'r', ShiftLeft: 'run', ShiftRight: 'run' };
  addEventListener('keydown', e => {
    if (mode.v !== 'free' || $('#hud').hidden || !$('#result').hidden || e.target.closest?.('input')) return;
    if (KEYS[e.code]) { held.add(KEYS[e.code]); $('#hint').classList.add('gone') }
    else if (e.code === 'KeyR') backToStart();
  });
  addEventListener('keyup', e => { if (KEYS[e.code]) held.delete(KEYS[e.code]) });
  addEventListener('blur', () => held.clear());
  for (const b of document.querySelectorAll('[data-hold]')) {
    b.addEventListener('pointerdown', e => { e.preventDefault(); held.add(b.dataset.hold); b.setPointerCapture(e.pointerId) });
    for (const ev of ['pointerup', 'pointercancel']) b.addEventListener(ev, () => held.delete(b.dataset.hold));
  }
  $('#backBtn').addEventListener('click', backToStart);
}

{ // look: drag (static, touch) or captured mouse FPS-style (free mode on desktop); click walks there
  let drag = null;
  const fine = matchMedia('(pointer:fine)').matches;
  const locked = () => document.pointerLockElement === canvas;
  const turn = (dx, dy, k) => {
    look.yaw += dx * k;
    look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch + dy * k));
    dirty = true;
    $('#hint').classList.add('gone');
  };
  // two fingers on the view: pinch to zoom (the wheel's job on touch screens)
  const fingers = new Map();
  let pinch = null;
  const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) };
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      if (fingers.size === 2) { pinch = { d: spread(), fov: look.fov }; drag = null; canvas.setPointerCapture(e.pointerId); return }
    }
    if (e.button !== 0) return;
    if (mode.v === 'free' && fine) {
      if (!locked()) { canvas.requestPointerLock?.(); return }
      walkToScreen(0, 0);                                  // walk to the crosshair
      return;
    }
    drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY };
    canvas.setPointerCapture(e.pointerId); canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', e => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && fingers.size === 2) {
      look.fov = Math.max(25, Math.min(95, pinch.fov * pinch.d / Math.max(1, spread())));
      dirty = true; $('#hint').classList.add('gone');
      return;
    }
    if (locked()) { turn(-e.movementX, -e.movementY, 0.0022 * (look.fov / 75)); return }
    if (!drag) return;
    // static: grab the panorama (GeoGuessr style); free: the view follows the finger like a camera
    const sgn = mode.v === 'free' ? -1 : 1;
    turn((e.clientX - drag.x) * sgn, (e.clientY - drag.y) * sgn, 0.0042 * (look.fov / 75));
    drag.x = e.clientX; drag.y = e.clientY;
  });
  const end = e => {
    fingers.delete(e.pointerId);
    if (pinch) { if (fingers.size < 2) pinch = null; drag = null; canvas.classList.remove('dragging'); return }
    // a tap without drag in free mode (touch): walk to that point
    if (drag && mode.v === 'free' && e.type === 'pointerup' && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) {
      const r = canvas.getBoundingClientRect();
      walkToScreen((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height * 2 - 1));
    }
    drag = null; canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  document.addEventListener('pointerlockchange', () => {
    document.body.classList.toggle('locked', locked());
    if (!locked()) held.clear();
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    look.fov = Math.max(25, Math.min(95, look.fov * Math.exp(e.deltaY * 0.001)));
    dirty = true;
  }, { passive: false });
  addEventListener('keydown', e => {
    if ($('#hud').hidden || e.target.closest?.('input,button,[role=listbox]')) return;
    const step = { ArrowLeft: [0.06, 0], ArrowRight: [-0.06, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
    if (!step) return;
    look.yaw += step[0]; look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch + step[1])); dirty = true;
  });
}

// Street View style: aim at the floor, walk there (ray against the floor plane at the player's feet)
const ray = new THREE.Raycaster();
function walkToScreen(nx, ny) {
  if (mode.v !== 'free' || !walk.nav) return;
  ray.setFromCamera(new THREE.Vector2(nx, ny), camera);
  const o = ray.ray.origin, d = ray.ray.direction;
  if (d.y > -0.03) return;                                  // aiming at the horizon or up
  const t = (walk.pos.y - o.y) / d.y;
  const k = Math.min(1, 40 / t);                           // at most 40 m per click
  walk.target = { x: o.x + d.x * t * k, z: o.z + d.z * t * k };
  $('#hint').classList.add('gone');
}

/* ---------------- minimap widget (zoom, pan, click) ---------------- */
const ZOOM_MAX = 10;
class MiniMap {
  constructor(box, { onPick } = {}) {
    this.box = box;
    this.inner = box.querySelector('.mm-inner');
    this.img = box.querySelector('img');
    this.svg = box.querySelector('svg');
    this.box.appendChild(this.svg);          // pins and labels live in container space: they never scale
    this.onPick = onPick;
    this.v = { s: 1, x: 0, y: 0 };
    this.pins = []; this.labels = [];
    this.img.addEventListener('load', () => (this.keep ? this.apply() : this.fit()));
    // refit on a real size change only: folding the map sheet away and back keeps the view
    new ResizeObserver(() => {
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || (w === this.fw && h === this.fh && !this.needFit)) return;
      this.fw = w; this.fh = h; this.fit();
    }).observe(box);
    this.controls();
    this.bindInput();
  }
  // same map, other floor: keep the view where the player left it
  show(src, aspect, labels = []) {
    this.keep = this.aspect === aspect && this.bw > 0;
    this.aspect = aspect; this.labels = labels;
    if (this.img.getAttribute('src') !== src) this.img.src = src; else this.keep ? this.apply() : this.fit();
  }
  fit() {
    const W0 = this.box.clientWidth, H0 = this.box.clientHeight;
    if (!W0 || !this.aspect) { this.needFit = !W0; return }      // folded away: fit when shown
    this.needFit = false;
    const a = this.aspect;
    this.bw = W0 / H0 > a ? H0 * a : W0;
    this.bh = this.bw / a;
    this.inner.style.width = this.bw + 'px';
    this.inner.style.height = this.bh + 'px';
    this.v = { s: 1, x: (W0 - this.bw) / 2, y: (H0 - this.bh) / 2 };
    this.apply();
  }
  // never lose the map: at least a third of it stays in the frame
  clamp() {
    const W0 = this.box.clientWidth, H0 = this.box.clientHeight;
    const w = this.bw * this.v.s, h = this.bh * this.v.s;
    const kx = Math.min(w, W0) / 3, ky = Math.min(h, H0) / 3;
    this.v.x = Math.min(W0 - kx, Math.max(kx - w, this.v.x));
    this.v.y = Math.min(H0 - ky, Math.max(ky - h, this.v.y));
  }
  zoomAt(mx, my, s) {
    s = Math.max(1, Math.min(ZOOM_MAX, s));
    const k = s / this.v.s;
    this.v.x = mx - (mx - this.v.x) * k; this.v.y = my - (my - this.v.y) * k; this.v.s = s;
    this.apply();
  }
  apply() {
    if (!this.box.clientWidth) { this.needFit = true; return }
    this.clamp();
    this.inner.style.transform = `translate(${this.v.x}px,${this.v.y}px) scale(${this.v.s})`;
    this.box.classList.toggle('zoomed', this.v.s > 1.01);
    this.draw();
  }
  toScreen(u, v) { return [this.v.x + u * this.bw * this.v.s, this.v.y + v * this.bh * this.v.s] }
  setPins(pins) { this.pins = pins; this.draw() }
  draw() {
    const ns = 'http://www.w3.org/2000/svg';
    this.svg.replaceChildren();
    // district names: the big ones always, the small ones once zoomed in; a name that would overlap
    // a bigger one (labels come sorted by size) waits for more zoom
    const placed = [];
    for (const l of this.labels) {
      if (l.w < 0.07 && this.v.s < 1.8) continue;
      const [x, y] = this.toScreen(l.u, l.v);
      const hw = l.t.length * 4.6 + 6, hh = 10;
      if (placed.some(p => Math.abs(p[0] - x) < hw + p[2] && Math.abs(p[1] - y) < hh * 2)) continue;
      placed.push([x, y, hw]);
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', x); t.setAttribute('y', y);
      t.setAttribute('class', 'mm-label');
      t.textContent = l.t;
      this.svg.appendChild(t);
    }
    const line = this.pins.find(p => p.line);
    if (line) {
      const a = this.toScreen(line.u, line.v), b = this.toScreen(line.line.u, line.line.v);
      const l = document.createElementNS(ns, 'line');
      Object.entries({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: '#e8decc', 'stroke-width': 2, 'stroke-dasharray': '6 5', opacity: .8 }).forEach(([k, v]) => l.setAttribute(k, v));
      this.svg.appendChild(l);
    }
    for (const p of this.pins) {
      const [x, y] = this.toScreen(p.u, p.v);
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('transform', `translate(${x},${y})`);
      g.setAttribute('opacity', p.faded ? .45 : 1);
      g.innerHTML = `<circle r="11" fill="rgba(0,0,0,.45)"/><circle r="7" fill="${p.color}" stroke="#0d0f12" stroke-width="2.5"/>`;
      this.svg.appendChild(g);
    }
  }
  controls() {
    const bar = document.createElement('div');
    bar.className = 'mm-zoom';
    const icon = d => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
    const mk = (label, d, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-label', label); b.innerHTML = icon(d);
      b.addEventListener('pointerdown', e => e.stopPropagation());
      b.addEventListener('click', e => { e.stopPropagation(); fn() });
      return b;
    };
    const mid = () => [this.box.clientWidth / 2, this.box.clientHeight / 2];
    bar.append(
      mk(t('zoomIn'), 'M8 3v10M3 8h10', () => this.zoomAt(...mid(), this.v.s * 1.6)),
      mk(t('zoomOut'), 'M3 8h10', () => this.zoomAt(...mid(), this.v.s / 1.6)),
      mk(t('zoomFit'), 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10', () => this.fit()),
    );
    this.box.appendChild(bar);
  }
  bindInput() {
    const box = this.box;
    const pts = new Map();
    let down = null, moved = false, pinch = null;
    const local = e => { const r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] };
    box.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      box.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e));
      if (pts.size === 2) {                                    // two fingers: pinch zoom
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: this.v.s }; down = null; moved = true;
      } else { down = { x: e.clientX, y: e.clientY, vx: this.v.x, vy: this.v.y }; moved = false }
    });
    box.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, local(e));
      if (pinch && pts.size === 2) {
        const [a, b] = [...pts.values()];
        this.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d);
        return;
      }
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true; box.classList.add('dragging');
      this.v.x = down.vx + dx; this.v.y = down.vy + dy; this.apply();
    });
    const up = e => {
      if (down && !moved && this.onPick) {
        const [mx, my] = local(e);
        const u = (mx - this.v.x) / (this.bw * this.v.s), v = (my - this.v.y) / (this.bh * this.v.s);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) this.onPick(u, v);
      }
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      down = null; box.classList.remove('dragging');
    };
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('dblclick', e => { const [mx, my] = local(e); this.zoomAt(mx, my, this.v.s * 2) });
    box.addEventListener('wheel', e => {
      e.preventDefault();
      const [mx, my] = local(e);
      this.zoomAt(mx, my, this.v.s * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
  }
}

/* ---------------- game state ---------------- */
const game = { maps: [], pool: [], rounds: [], i: 0, total: 0 };
const pick = { map: null, floor: 0, u: null, v: null };
const metaCache = new Map();
async function meta(id) {
  if (!metaCache.has(id)) metaCache.set(id, W.fetchJSON(`maps/${id}.json`));
  return metaCache.get(id);
}
const rectAspect = m => (m.minimap.rect[2] - m.minimap.rect[0]) / (m.minimap.rect[3] - m.minimap.rect[1]);
// floors are named after their main districts (tools/style_minimap.py), else numbered
const floorName = (m, i) => m.floors.length < 2 ? '' : m.minimap.floorNames?.[i] || (i === 0 ? t('ground') : `${t('floor')} ${i}`);
const floorLabels = (m, i) => m.minimap.labels?.[i] || [];
const worldToUV = (m, x, z) => { const r = m.minimap.rect; return [(x - r[0]) / (r[2] - r[0]), (z - r[1]) / (r[3] - r[1])] };
const uvToWorld = (m, u, v) => { const r = m.minimap.rect; return [r[0] + u * (r[2] - r[0]), r[1] + v * (r[3] - r[1])] };

const guessMap = new MiniMap($('#minimap'), { onPick: (u, v) => { pick.u = u; pick.v = v; paintGuess() } });
const resMap = new MiniMap($('#result .minimap'));

function show(id) {
  for (const s of ['#home', '#hud', '#result', '#end']) $(s).hidden = s !== id;
  if (id === '#hud' || id === '#result') $('#hud').hidden = false;
}

/* map picker (custom listbox) */
function fillPicker() {
  $('#pickerList').replaceChildren(...game.pool.map(m => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.dataset.id = m.id;
    li.innerHTML = `<span>${m.name}</span><small>${m.origin}</small>`;
    li.addEventListener('click', () => { selectMap(m.id); closePicker() });
    return li;
  }));
}
function buildPicker() {
  const list = $('#pickerList');
  const btn = $('#pickerBtn');
  btn.addEventListener('click', () => (list.hidden ? openPicker() : closePicker()));
  btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openPicker() } });
  list.addEventListener('keydown', e => {
    const items = [...list.children];
    let i = items.findIndex(li => li.classList.contains('hl'));
    if (e.key === 'ArrowDown') i = Math.min(items.length - 1, i + 1);
    else if (e.key === 'ArrowUp') i = Math.max(0, i - 1);
    else if (e.key === 'Enter' && i >= 0) { selectMap(items[i].dataset.id); closePicker(); btn.focus(); return }
    else if (e.key === 'Escape') { closePicker(); btn.focus(); return }
    else return;
    e.preventDefault();
    items.forEach((li, k) => li.classList.toggle('hl', k === i));
    items[i]?.scrollIntoView({ block: 'nearest' });
  });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#picker')) closePicker() });
}
function openPicker() {
  const list = $('#pickerList');
  list.hidden = false; list.tabIndex = -1; list.focus();
  $('#pickerBtn').setAttribute('aria-expanded', 'true');
  [...list.children].forEach(li => li.classList.toggle('hl', li.dataset.id === pick.map));
  $('#guess').classList.add('pinned');
}
function closePicker() { $('#pickerList').hidden = true; $('#pickerBtn').setAttribute('aria-expanded', 'false') }

async function selectMap(id) {
  pick.map = id; pick.floor = 0; pick.u = pick.v = null;
  const m = await meta(id);
  const info = game.maps.find(x => x.id === id);
  $('#pickerLabel').textContent = info.name;
  [...$('#pickerList').children].forEach(li => li.setAttribute('aria-selected', String(li.dataset.id === id)));
  renderFloorTabs($('#floors'), m, pick.floor, f => { pick.floor = f; paintGuess() });
  paintGuess();
}

function renderFloorTabs(el, m, active, onPick) {
  el.replaceChildren(...(m.floors.length < 2 ? [] : m.floors.map((f, i) => {
    const b = document.createElement('button');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(i === active));
    // short tab: level number + main district; the full name on hover
    const full = floorName(m, i), named = !!m.minimap.floorNames?.[i];
    if (named) { b.innerHTML = `<b>${i}</b>${full.split(' · ')[0]}`; b.title = full }
    else b.textContent = full;
    b.addEventListener('click', () => { [...el.children].forEach((c, k) => c.setAttribute('aria-selected', String(k === i))); onPick(i) });
    return b;
  })));
}

/* touch / small screens: the guess map is a full-screen sheet, folded behind a button. Android's
   back gesture folds it (history entry) instead of leaving the game. */
function openSheet() {
  if (document.body.classList.contains('map-open')) return;
  document.body.classList.add('map-open');
  $('#mapFab').setAttribute('aria-expanded', 'true');
  history.pushState({ zgMap: true }, '');
  $('#guessClose').focus({ preventScroll: true });
}
function closeSheet(fromHistory = false) {
  if (!document.body.classList.contains('map-open')) return;
  document.body.classList.remove('map-open');
  closePicker();
  $('#mapFab').setAttribute('aria-expanded', 'false');
  if (!fromHistory && history.state?.zgMap) history.back();
}
$('#mapFab').addEventListener('click', openSheet);
$('#guessClose').addEventListener('click', () => { closeSheet(); $('#mapFab').focus({ preventScroll: true }) });
addEventListener('popstate', () => closeSheet(true));
addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('map-open') && $('#pickerList').hidden) closeSheet() });

async function paintGuess() {
  const m = await meta(pick.map);
  guessMap.show(W.bust(m.minimap.images[pick.floor]), rectAspect(m), floorLabels(m, pick.floor));
  guessMap.setPins(pick.u == null ? [] : [{ u: pick.u, v: pick.v, color: '#f2e6cf' }]);
  const ok = pick.u != null;
  const btn = $('#guessBtn');
  btn.disabled = !ok;
  btn.textContent = ok ? t('guess') : t('placePin');
  if (ok) $('#guess').classList.add('pinned');
  $('#mapFab').classList.toggle('pinned', ok);
  $('#mapFabLabel').textContent = t(ok ? 'pinOnMap' : 'openMap');
}

/* ---------------- rounds ---------------- */
async function startGame() {
  game.rounds = [];
  game.i = 0; game.total = 0;
  const force = new URLSearchParams(location.search).get('map');   // dev: ?map=<id>
  game.pool = force ? game.maps.filter(m => m.id === force) : game.maps.filter(m => pool.has(m.id));
  if (!game.pool.length) return;
  fillPicker();
  // every map of the pool shows up before one repeats
  let bag = [];
  for (let i = 0; i < ROUNDS; i++) {
    if (!bag.length) bag = game.pool.map(m => m.id).sort(() => Math.random() - 0.5);
    game.rounds.push({ map: bag.pop() });
  }
  $('#scoreV').textContent = '0';
  show('#hud');
  await startRound();
}

async function startRound() {
  const r = game.rounds[game.i];
  $('#roundV').textContent = `${game.i + 1} / ${ROUNDS}`;
  $('#guess').classList.remove('pinned');
  closeSheet();
  $('#hint').classList.remove('gone');
  $('#loading').hidden = false;
  $('#loadBar').style.width = '0%';
  let entry;
  try {
    entry = await W.loadMap(r.map, p => ($('#loadBar').style.width = (p * 100).toFixed(0) + '%'));
  } catch (e) {
    console.error(e);
    $('.loading-t').textContent = t('loadFail');
    return;
  }
  for (const c of [...scene.children]) if (c.userData.mapRoot) scene.remove(c);
  entry.root.userData.mapRoot = true;
  entry.root.userData.entry = entry; entry.root.userData.culledAt = null;
  scene.add(entry.root);
  // a map can come back in the same game: pop far from (and if possible in another zone than) the
  // spots already played on it
  const before = game.rounds.slice(0, game.i).filter(o => o.map === r.map && o.spot).map(o => o.spot);
  let best = null, bestScore = -1;
  for (let k = 0; k < 80; k++) {
    const s = W.randomSpawn(entry);
    const d = before.length ? Math.min(...before.map(b => Math.hypot(b.x - s.x, b.y - s.y, b.z - s.z))) : 1e9;
    const score = Math.min(d, 60) + (before.some(b => b.zone && b.zone === s.zone) ? 0 : 40);
    if (score > bestScore) { best = s; bestScore = score }
    if (score >= 100) break;
  }
  r.spot = best;
  camera.position.set(r.spot.x, r.spot.y + W.EYE, r.spot.z);
  walk.info = game.maps.find(m => m.id === r.map);
  entry.info = walk.info;
  r.atmo = W.atmoFor(walk.info, r.spot.zone);
  W.applyAtmo(scene, renderer, r.atmo);
  W.placeLights(scene, entry, camera.position);
  setFar(r.atmo);
  W.attachSky(scene, entry, camera);
  // free mode: walkable ground + the start marker
  held.clear(); walk.target = null;
  walk.entry = entry; walk.nav = Walk.buildNav(entry); walk.zone = r.spot.zone;
  walk.pos.set(r.spot.x, r.spot.y, r.spot.z); walk.lit.copy(camera.position);
  holo.position.set(r.spot.x, r.spot.y, r.spot.z);
  holo.visible = mode.v === 'free';
  $('#fromV').textContent = '0 m';
  look.yaw = Math.random() * Math.PI * 2; look.pitch = 0; look.fov = 75;
  dirty = true;
  $('#loading').hidden = true;
  if (new URLSearchParams(location.search).has('tune')) {
    document.querySelector('.tuner')?.remove();
    mountTuner({ scene, renderer, camera, getEntry: () => entry, getAtmo: () => r.atmo, setDirty: () => (dirty = true), zone: r.spot.zone });
  }
  // the guess panel opens on the previous pick's map, or the first one
  await selectMap(pick.map && game.pool.some(m => m.id === pick.map) ? pick.map : game.pool[0].id);
}

async function submitGuess() {
  document.exitPointerLock?.();
  const r = game.rounds[game.i];
  const truth = await meta(r.map);
  let pts = 0, dist = null, wrongFloor = false;
  if (pick.map === r.map) {
    const [gx, gz] = uvToWorld(truth, pick.u, pick.v);
    const gy = truth.floors[pick.floor].y;
    wrongFloor = pick.floor !== r.spot.floor;
    dist = Math.hypot(gx - r.spot.x, gz - r.spot.z, wrongFloor ? gy - r.spot.y : 0);
    pts = W.scoreFor(truth, dist);
  }
  r.pts = pts; r.dist = dist; r.guess = { ...pick };
  closeSheet();
  game.total += pts;
  $('#scoreV').textContent = game.total.toLocaleString();
  showResult(r, truth, wrongFloor);
}

function showResult(r, truth, wrongFloor) {
  show('#result');
  const info = game.maps.find(m => m.id === r.map);
  $('#resPts').textContent = r.pts.toLocaleString();
  $('#resLine').textContent = r.dist == null ? t('wrongMap')
    : r.dist <= 1.5 ? t('perfect')
    : t('away', r.dist.toFixed(1)) + (wrongFloor ? ` · ${t('wrongFloor')}` : '');
  $('#resWhere').textContent = t('youWere', info.name, `${info.game}${info.origin !== info.game ? ', ' + info.origin : ''}`);
  $('#nextBtn').textContent = game.i + 1 < ROUNDS ? t('next') : t('results');
  const paint = floor => {
    resMap.show(W.bust(truth.minimap.images[floor]), rectAspect(truth), floorLabels(truth, floor));
    const [tu, tv] = worldToUV(truth, r.spot.x, r.spot.z);
    const pins = [{ u: tu, v: tv, color: '#a3e05a', faded: floor !== r.spot.floor }];
    if (r.guess.map === r.map) {
      pins.push({ u: r.guess.u, v: r.guess.v, color: '#f2e6cf', faded: floor !== r.guess.floor, line: { u: tu, v: tv } });
    }
    resMap.setPins(pins);
  };
  renderFloorTabs($('#resFloors'), truth, r.spot.floor, paint);
  paint(r.spot.floor);
  $('#nextBtn').focus();
}

function next() {
  game.i++;
  if (game.i < ROUNDS) { show('#hud'); startRound() }
  else showEnd();
}

function showEnd() {
  show('#end');
  $('#endPts').textContent = game.total.toLocaleString();
  $('#endList').replaceChildren(...game.rounds.map((r, i) => {
    const li = document.createElement('li');
    const name = game.maps.find(m => m.id === r.map).name;
    li.innerHTML = `<span>${i + 1}. ${name}</span><span>${r.pts.toLocaleString()}</span>`;
    return li;
  }));
}

/* ---------------- game mode ---------------- */
function setMode(v) {
  mode.v = v;
  localStorage.setItem('zg-mode', v);
  for (const b of document.querySelectorAll('#modes [role=radio]')) b.setAttribute('aria-checked', String(b.dataset.mode === v));
  document.body.classList.toggle('free', v === 'free');
  const fine = matchMedia('(pointer:fine)').matches;
  $('#hint').textContent = t(v === 'free' ? (fine ? 'hintFree' : 'hintFreeTouch') : (fine ? 'hint' : 'hintTouch'));
  if (v !== 'free') document.exitPointerLock?.();
}
for (const b of document.querySelectorAll('#modes [role=radio]')) {
  b.addEventListener('click', () => setMode(b.dataset.mode));
  b.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const other = document.querySelector(`#modes [data-mode="${b.dataset.mode === 'free' ? 'static' : 'free'}"]`);
    setMode(other.dataset.mode); other.focus();
  });
}
setMode(mode.v);

/* ---------------- map pool (home screen) ---------------- */
const GAMES = ['WaW', 'BO1', 'BO2', 'BO3', 'BO4'];
const pool = new Set();
function buildPool() {
  const saved = JSON.parse(localStorage.getItem('zg-pool') || 'null');
  for (const m of game.maps) if (!saved || saved.includes(m.id)) pool.add(m.id);
  if (!pool.size) game.maps.forEach(m => pool.add(m.id));
  const chip = (label, sub, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<span>${label}</span>${sub != null ? `<small>${sub}</small>` : ''}`;
    b.addEventListener('click', onClick);
    return b;
  };
  const setPool = ids => { pool.clear(); ids.forEach(id => pool.add(id)); paintPool() };
  const all = chip(t('allMaps'), game.maps.length, () => setPool(game.maps.map(m => m.id)));
  all.dataset.set = 'all';
  const games = GAMES.map(g => {
    const ids = game.maps.filter(m => m.game === g).map(m => m.id);
    const b = chip(t('only', g), ids.length, () => setPool(ids));
    b.dataset.set = g;
    b.disabled = !ids.length;
    if (!ids.length) b.title = t('soon');
    return b;
  });
  $('#poolSets').replaceChildren(all, ...games);
  $('#poolMaps').replaceChildren(...game.maps.map(m => {
    const b = chip(m.name, m.game, () => { pool.has(m.id) ? pool.delete(m.id) : pool.add(m.id); paintPool() });
    b.dataset.id = m.id;
    return b;
  }));
  paintPool();
}
function paintPool() {
  localStorage.setItem('zg-pool', JSON.stringify([...pool]));
  const same = ids => ids.length === pool.size && ids.every(id => pool.has(id));
  for (const b of $('#poolSets').children) {
    const ids = b.dataset.set === 'all' ? game.maps.map(m => m.id) : game.maps.filter(m => m.game === b.dataset.set).map(m => m.id);
    b.setAttribute('aria-pressed', String(!!ids.length && same(ids)));
  }
  for (const b of $('#poolMaps').children) b.setAttribute('aria-pressed', String(pool.has(b.dataset.id)));
  $('#play').disabled = !pool.size;
  $('#mapsLine').textContent = pool.size ? t('mapsLine', pool.size) : t('noMaps');
}

/* ---------------- boot ---------------- */
$('#play').addEventListener('click', startGame);
$('#guessBtn').addEventListener('click', submitGuess);
$('#nextBtn').addEventListener('click', next);
$('#againBtn').addEventListener('click', startGame);
$('#quit').addEventListener('click', () => { closeSheet(); show('#home') });
addEventListener('keydown', e => {
  if (e.key === ' ' && !$('#hud').hidden && $('#result').hidden && !$('#guessBtn').disabled && document.activeElement?.tagName !== 'BUTTON') { e.preventDefault(); submitGuess() }
});

// "wip": exported and kept in the index, but not offered until it plays right (?map=<id> still loads it)
const allMaps = await W.fetchJSON('maps/index.json');
game.maps = allMaps.filter(m => !m.wip || new URLSearchParams(location.search).get('map') === m.id);
buildPool();
buildPicker();
// a quiet backdrop for the home screen: the first map, slowly turning
W.loadMap(game.maps[0].id).then(entry => {
  if (!$('#home').hidden) {
    entry.root.userData.mapRoot = true;
    entry.root.userData.entry = entry; entry.root.userData.culledAt = null;
    scene.add(entry.root);
    const s = W.randomSpawn(entry);
    camera.position.set(s.x, s.y + W.EYE, s.z);
    W.applyAtmo(scene, renderer, game.maps[0].atmo);
    W.placeLights(scene, entry, camera.position);
    entry.info = game.maps[0];
    W.attachSky(scene, entry, camera);
    const spin = () => { if ($('#home').hidden) return; look.yaw += 0.0012; dirty = true; requestAnimationFrame(spin) };
    spin();
  }
}).catch(() => {});
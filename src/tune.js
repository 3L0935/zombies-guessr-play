// Dev panel (?tune=1): live settings for the current map's look, with a copy-to-JSON button.
// Only what changes the picture at runtime is here. Baked maps get their light from the bake
// (maps/index.json > "bake", then rebuild): the dynamic-light sliders only show on unbaked maps.
import * as W from './world.js?v=d426a23-2612141802';

export function mountTuner({ scene, renderer, getEntry, getAtmo, setDirty, camera, zone }) {
  const entry = getEntry();
  const a = structuredClone({ ...W.DEFAULT_ATMO, ...getAtmo() });
  const info = entry.info || {};
  const sky = (info.sky ||= {});
  const baked = !!entry.meta.baked;

  const groups = [
    ['Image', [
      ['exposition', 0.3, 3, 0.01, () => a.exposure, v => (a.exposure = v)],
      ['saturation', 0, 1.6, 0.01, () => a.grade[0], v => (a.grade[0] = v)],
      ['contraste', 0.6, 1.6, 0.01, () => a.grade[1], v => (a.grade[1] = v)],
      ['luminosité', 0.5, 2, 0.01, () => a.grade[2], v => (a.grade[2] = v)],
    ]],
    ['Brouillard', [
      ['densité', 0, 0.12, 0.001, () => a.fog[1], v => (a.fog[1] = v)],
      ['couleur', 'color', () => a.fog[0], v => (a.fog[0] = v)],
    ]],
    ['Teinte', [
      ['force', 0, 0.8, 0.01, () => a.tint[1], v => (a.tint[1] = v)],
      ['couleur', 'color', () => a.tint[0], v => (a.tint[0] = v)],
    ]],
    ['Lumières', [
      ['néons', 0, 6, 0.05, () => a.glow, v => (a.glow = v)],
      ['bloom', 0, 2, 0.01, () => a.bloom, v => (a.bloom = v)],
      ['halos', 0, 2, 0.01, () => a.halos, v => (a.halos = v)],
      ...(baked ? [] : [
        ['ambiance', 0, 4, 0.01, () => a.hemi[2], v => (a.hemi[2] = v)],
        ['lune/soleil', 0, 5, 0.01, () => a.key[1], v => (a.key[1] = v)],
        ['lampes', 0, 30, 0.1, () => a.lights, v => (a.lights = v)],
        ['ciel', 'color', () => a.hemi[0], v => (a.hemi[0] = v)],
        ['sol', 'color', () => a.hemi[1], v => (a.hemi[1] = v)],
        ['lune', 'color', () => a.key[0], v => (a.key[0] = v)],
      ]),
    ]],
    ...(entry.skyMeshes?.length ? [['Ciel', [
      ['luminosité', 0, 5, 0.05, () => sky.boost ?? entry.meta.skyBoost ?? 2.2, v => (sky.boost = v)],
      ['rotation', -180, 180, 1, () => sky.yaw || 0, v => (sky.yaw = v)],
      ['miroir', 'check', () => !!sky.flip, v => (sky.flip = v)],
      ['brume horizon', 0, 1, 0.01, () => sky.haze || 0, v => (sky.haze = v)],
    ]]] : []),
  ];

  const apply = () => {
    a.background = a.fog[0];
    W.applyAtmo(scene, renderer, a);
    W.placeLights(scene, entry, camera.position);
    W.attachSky(scene, entry, camera);
    setDirty();
  };

  const box = document.createElement('details');
  box.className = 'tuner';
  box.open = true;
  box.innerHTML = `<summary>Réglages · ${info.name || entry.id}${zone ? ` <small>zone ${zone}</small>` : ''}</summary>`
    + (baked ? '<p class="tuner-note">Éclairage précalculé : lumière, rebond et lune se règlent dans maps/index.json (bake), puis rebuild.</p>' : '');
  for (const [title, rows] of groups) {
    const fs = document.createElement('fieldset');
    fs.innerHTML = `<legend>${title}</legend>`;
    for (const [name, ...r] of rows) {
      const l = document.createElement('label');
      if (r[0] === 'color') {
        const [, get, set] = r;
        l.innerHTML = `<span>${name}</span><input type="color" value="${get()}">`;
        l.querySelector('input').addEventListener('input', e => { set(e.target.value); apply() });
      } else if (r[0] === 'check') {
        const [, get, set] = r;
        l.innerHTML = `<span>${name}</span><input type="checkbox" ${get() ? 'checked' : ''}>`;
        l.querySelector('input').addEventListener('change', e => { set(e.target.checked); apply() });
      } else {
        const [min, max, step, get, set] = r;
        const v = +(+get()).toFixed(3);
        l.innerHTML = `<span>${name}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${v}"><output>${v}</output>`;
        const [inp, out] = [l.querySelector('input'), l.querySelector('output')];
        inp.addEventListener('input', () => { set(+inp.value); out.textContent = inp.value; apply() });
      }
      fs.appendChild(l);
    }
    box.appendChild(fs);
  }
  const btn = document.createElement('button');
  btn.textContent = 'copier le JSON';
  btn.addEventListener('click', async () => {
    // paste into maps/index.json (the zone overrides, if any, are part of these values)
    const txt = JSON.stringify({ atmo: a, sky }, null, 1);
    try { await navigator.clipboard.writeText(txt); btn.textContent = 'copié' } catch { prompt('JSON', txt) }
    setTimeout(() => (btn.textContent = 'copier le JSON'), 1500);
  });
  box.appendChild(btn);
  document.body.appendChild(box);
}

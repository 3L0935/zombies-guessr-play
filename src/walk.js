// Walking on the map: ground lookup from the spawn data (navmesh triangles or AI path nodes),
// so the player stays where the game lets players stand, plus the "hologram" left at the start.
import * as THREE from 'three';

const CELL = 4;                         // grid cell (m)
const NODE_R = 5;                       // path-node mode: walkable within this radius of a node
const STEP = 0.9;                       // max height change accepted in one move (m)

export function buildNav(entry) {
  if (entry.nav) return entry.nav;
  const grid = new Map();
  const add = (i, j, v) => { const k = i + ',' + j; let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(v) };
  let tris = 0;
  for (const s of entry.meta.spawns) {
    const t = s.t;
    if (t.length === 9) {
      tris++;
      const xs = [t[0], t[3], t[6]], zs = [t[2], t[5], t[8]];
      for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++)
        for (let j = Math.floor(Math.min(...zs) / CELL); j <= Math.floor(Math.max(...zs) / CELL); j++) add(i, j, s);
    } else add(Math.floor(t[0] / CELL), Math.floor(t[2] / CELL), s);
  }
  entry.nav = { grid, tris: tris > 0 };
  return entry.nav;
}

// Ground height at (x, z) on the level closest to yRef, or null when not walkable.
// nav.hit is the spawn record under the player (carries the zone).
export function groundAt(nav, x, z, yRef) {
  const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
  let best = null, bestD = Infinity, hit = null;
  if (nav.tris) {
    for (const sp of nav.grid.get(ci + ',' + cj) || []) {
      const t = sp.t;
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = t;
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -0.02 || l2 < -0.02 || l3 < -0.02) continue;
      const y = l1 * ay + l2 * by + l3 * cy;
      const dy = Math.abs(y - yRef);
      if (dy < bestD) { bestD = dy; best = y; hit = sp }
    }
    if (bestD > STEP) return null;
    nav.hit = hit;
    return best;
  }
  // path nodes: inverse-distance height of the nodes around, on the same level
  let wsum = 0, ysum = 0, nd = Infinity;
  const r = Math.ceil(NODE_R / CELL);
  for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) {
    for (const sp of nav.grid.get(i + ',' + j) || []) {
      const p = sp.t;
      const dist = Math.hypot(p[0] - x, p[2] - z);
      if (dist > NODE_R || Math.abs(p[1] - yRef) > 2.5) continue;
      const w = 1 / (0.5 + dist * dist);
      wsum += w; ysum += w * p[1];
      if (dist < nd) { nd = dist; hit = sp }
    }
  }
  if (!wsum) return null;
  const y = ysum / wsum;
  if (Math.abs(y - yRef) > STEP * 2) return null;
  nav.hit = hit;
  return y;
}

// Try to move from pos by (dx, dz); slides along an axis when the straight move is blocked.
export function tryMove(nav, pos, dx, dz) {
  for (const [mx, mz] of [[dx, dz], [dx, 0], [0, dz]]) {
    if (!mx && !mz) continue;
    const y = groundAt(nav, pos.x + mx, pos.z + mz, pos.y);
    if (y != null) { pos.x += mx; pos.z += mz; pos.y = y; return true }
  }
  return false;
}

// Start marker: a light column, a ring on the floor and a faint silhouette, drawn through walls.
export function makeHologram() {
  const g = new THREE.Group();
  const col = new THREE.Color('#7fe3ff');
  const mat = o => new THREE.MeshBasicMaterial({ color: col, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, ...o });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 6, 32, 1, true), mat({ opacity: 0.16 }));
  beam.position.y = 3;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.72, 64), mat({ opacity: 0.7 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03;
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 1.05, 6, 16), mat({ opacity: 0.22, wireframe: true }));
  body.position.y = 0.85;
  g.add(beam, ring, body);
  g.renderOrder = 20;
  g.traverse(o => { o.renderOrder = 20; if (o.material) o.material.userData.base = o.material.opacity });
  g.visible = false;
  return g;
}

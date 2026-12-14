// Walking on the map: ground lookup from the spawn data (navmesh triangles or AI path nodes),
// so the player stays where the game lets players stand, plus the "hologram" left at the start.
import * as THREE from 'three';

const CELL = 4;                         // grid cell (m)
const NODE_R = 5;                       // path-node mode: walkable within this radius of a node
const STEP = 0.9;                       // max height change accepted in one move (m)
const SEAM = 0.25;                      // hairline gap between navmesh triangles, always crossed (m)
const GAP = 0.7;                        // door frame / zone edge gap, crossed between two floors (m)

function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}

export function buildNav(entry) {
  if (entry.nav) return entry.nav;
  const grid = new Map();
  const add = (i, j, v) => { const k = i + ',' + j; let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(v) };
  let tris = 0;
  // the walk floor (meta.walk: every navmesh triangle of the player space, wider than the spawns,
  // which stay well inside it) when the build wrote one; zones come from the nearest spawn
  const w = entry.meta.walk;
  const recs = w ? Array.from({ length: w.length / 9 }, (_, k) => ({ t: w.slice(k * 9, k * 9 + 9) })) : entry.meta.spawns;
  if (w) {
    // zone of a walk triangle = zone of the nearest spawn (same or neighbouring cell)
    const sp = new Map();
    for (const s of entry.meta.spawns) {
      if (s.z == null) continue;
      const t = s.t, c = t.length === 9 ? [(t[0] + t[3] + t[6]) / 3, (t[1] + t[4] + t[7]) / 3, (t[2] + t[5] + t[8]) / 3] : t;
      const k = Math.floor(c[0] / CELL) + ',' + Math.floor(c[2] / CELL);
      if (!sp.has(k)) sp.set(k, []);
      sp.get(k).push([c, s.z]);
    }
    for (const r of recs) {
      const t = r.t, c = [(t[0] + t[3] + t[6]) / 3, (t[1] + t[4] + t[7]) / 3, (t[2] + t[5] + t[8]) / 3];
      const ci = Math.floor(c[0] / CELL), cj = Math.floor(c[2] / CELL);
      let bd = Infinity;
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++)
        for (const [p, z] of sp.get(i + ',' + j) || []) { const d = Math.hypot(p[0] - c[0], 2 * (p[1] - c[1]), p[2] - c[2]); if (d < bd) { bd = d; r.z = z } }
    }
  }
  for (const s of recs) {
    const t = s.t;
    if (t.length === 9) {
      tris++;
      const xs = [t[0], t[3], t[6]], zs = [t[2], t[5], t[8]];
      for (let i = Math.floor((Math.min(...xs) - GAP) / CELL); i <= Math.floor((Math.max(...xs) + GAP) / CELL); i++)
        for (let j = Math.floor((Math.min(...zs) - GAP) / CELL); j <= Math.floor((Math.max(...zs) + GAP) / CELL); j++) add(i, j, s);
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
    // points just outside the triangles: [distance, y, record, closest point x, z]
    const near = [];
    for (const sp of nav.grid.get(ci + ',' + cj) || []) {
      const t = sp.t;
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = t;
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      let l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      let l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      let l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) {
        const e = Math.min(segDist(x, z, ax, az, bx, bz), segDist(x, z, bx, bz, cx, cz), segDist(x, z, cx, cz, ax, az));
        if (e > GAP) continue;
        l1 = Math.max(0, l1); l2 = Math.max(0, l2); l3 = Math.max(0, l3);
        const s = l1 + l2 + l3; l1 /= s; l2 /= s; l3 /= s;
        near.push([e, l1 * ay + l2 * by + l3 * cy, sp, l1 * ax + l2 * bx + l3 * cx, l1 * az + l2 * bz + l3 * cz]);
        continue;
      }
      const y = l1 * ay + l2 * by + l3 * cy;
      const dy = Math.abs(y - yRef);
      if (dy < bestD) { bestD = dy; best = y; hit = sp }
    }
    // in a gap: navmesh polygons leave hairline seams (SEAM, always crossed), and door frames,
    // thresholds and zone edges leave gaps up to GAP: crossed only when walkable floor lies on
    // both sides of the point (closest points in opposite directions), so it never lets the
    // player walk off a floor edge or into a wall
    if (best == null && near.length) {
      for (const [e, y, sp, px, pz] of near) {
        let ok = e <= SEAM;
        if (!ok) for (const [e2, y2, , qx, qz] of near) {
          if (e2 <= GAP && Math.abs(y2 - y) < 0.5 && (px - x) * (qx - x) + (pz - z) * (qz - z) < 0) { ok = true; break }
        }
        if (!ok) continue;
        const dy = Math.abs(y - yRef);
        if (dy < bestD) { bestD = dy; best = y; hit = sp }
      }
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

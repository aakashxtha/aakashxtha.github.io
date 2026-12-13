// Particle targets. Every generator takes a particle count and returns Float32Array(count * 4):
// x, y, z, kind — roughly within the unit sphere. kind: 0 bone, 1 slate, 2 amber accent.

const TAU = Math.PI * 2;
// data files, resolved against this module so it works from the page and from the shape worker
const asset = name => new URL(`../data/shapes/${name}`, import.meta.url).href;
// bake_shapes.py writes 1 = cofactor, 2 = other chain; map onto this file's kinds
const BAKED_KIND = [0, 2, 1];
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
const gauss = () => {
  const u = 1 - Math.random(), v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
};
const inBall = r => {
  let x, y, z;
  do { x = rand(-1, 1); y = rand(-1, 1); z = rand(-1, 1); } while (x * x + y * y + z * z > 1);
  return [x * r, y * r, z * r];
};

function fill(n, sample) {
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const [x, y, z, k = 0] = sample(i);
    out.set([x, y, z, k], i * 4);
  }
  return out;
}

// Small seeded PRNG, so two targets can put the same particle in the same place.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Catmull-Rom point on a CA polyline P (flat xyz) at u in [0, 1]; closed curves wrap around.
function spline(P, u, closed = false) {
  const m = P.length / 3, span = closed ? m : m - 1;
  const s = Math.min(u * span, span - 1e-6), i = Math.floor(s), f = s - i;
  const at = j => (closed ? ((j % m) + m) % m : Math.max(0, Math.min(m - 1, j))) * 3;
  const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
  const f2 = f * f, f3 = f2 * f;
  return [0, 1, 2].map(k => 0.5 * (2 * P[b + k] + (P[c + k] - P[a + k]) * f
    + (2 * P[a + k] - 5 * P[b + k] + 4 * P[c + k] - P[d + k]) * f2
    + (3 * P[b + k] - P[a + k] - 3 * P[c + k] + P[d + k]) * f3));
}

// Shapes are normalised to unit radius; consecutive CAs sit 3.8 Å apart, which recovers the scale.
function perAngstrom(P) {
  let sum = 0;
  for (let i = 3; i < P.length; i += 3) sum += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
  return sum / (P.length / 3 - 1) / 3.8;
}

// A protein as a cartoon made of particles (see bake_shapes.py --trace): each residue carries
// a path point, a ribbon width direction and its secondary structure. Helices become wide thin
// ribbons spiralling along the backbone, strands flat ribbons ending in arrowheads, loops thin
// tubes; ligands and metal centres stay as small amber clusters of atoms.
const HALF_WIDTH = [0, 1.2, 1.25], ARROW = 2.1;      // Å; index by secondary structure

function cartoon(f, at, m) {
  const P = new Float32Array(m * 3), W = new Float32Array(m * 3), SS = new Uint8Array(m);
  for (let i = 0; i < m; i++) {
    const o = at + i * 7;
    P.set(f.subarray(o, o + 3), i * 3); W.set(f.subarray(o + 3, o + 6), i * 3); SS[i] = f[o + 6];
  }
  return { P, W, SS, m };
}

const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const TUBE = 0.35;                                   // Å, loop tube radius

function segLength(c, j) {
  return Math.hypot(c.P[j * 3 + 3] - c.P[j * 3], c.P[j * 3 + 4] - c.P[j * 3 + 1], c.P[j * 3 + 5] - c.P[j * 3 + 2]);
}

// Path point, ribbon width direction and ribbon normal at fraction f of residue interval j.
function frameAt(c, j, f) {
  const u = (j + f) / (c.m - 1);
  const p = spline(c.P, u), ahead = spline(c.P, Math.min(u + 0.002, 1)), behind = spline(c.P, Math.max(u - 0.002, 0));
  const T = norm([0, 1, 2].map(k => ahead[k] - behind[k]));
  let w = [0, 1, 2].map(k => c.W[j * 3 + k] * (1 - f) + c.W[j * 3 + 3 + k] * f);
  const along = w[0] * T[0] + w[1] * T[1] + w[2] * T[2];
  w = norm(w.map((v, k) => v - T[k] * along));
  return { p, w, n: cross(T, w) };
}

function cartoonArea(c, A) {
  let area = 0;
  for (let j = 0; j < c.m - 1; j++) area += segLength(c, j) / A * (c.SS[j] ? 2 * HALF_WIDTH[c.SS[j]] : TAU * TUBE);
  return area;
}

// The cartoon as an even grid of particles with spacing h (Å): rows along the backbone, columns
// across each ribbon, rings around each loop tube. Even spacing gives crisp edges and a fine
// weave instead of grain. Appends positions and the surface normal at each point to `out`.
function cartoonGrid(c, A, h, out) {
  for (let j = 0; j < c.m - 1; j++) {
    const ss = c.SS[j], rows = Math.max(1, Math.round(segLength(c, j) / A / h));
    for (let r = 0; r < rows; r++) {
      const f = (r + 0.5) / rows, { p, w, n } = frameAt(c, j, f);
      if (ss === 0) {
        const ring = Math.max(3, Math.round(TAU * TUBE / h));
        for (let k = 0; k < ring; k++) {
          const a = TAU * k / ring + (j * rows + r) * 0.9;   // stagger rings so loops don't stripe
          const d = [0, 1, 2].map(i => w[i] * Math.cos(a) + n[i] * Math.sin(a));
          out.pos.push(p[0] + d[0] * TUBE * A, p[1] + d[1] * TUBE * A, p[2] + d[2] * TUBE * A);
          out.nrm.push(...d);
        }
        continue;
      }
      const half = ss === 2 && c.SS[j + 1] !== 2 ? ARROW * (1 - f) : HALF_WIDTH[ss];   // arrowhead
      const cols = Math.max(2, Math.round(2 * half / h) + 1);
      for (let k = 0; k < cols; k++) {
        const across = (k / (cols - 1) * 2 - 1) * half * A;
        out.pos.push(p[0] + w[0] * across, p[1] + w[1] * across, p[2] + w[2] * across);
        out.nrm.push(...n);
      }
    }
  }
}

// Spread G grid points over exactly `budget` slots (dropping or repeating a few, evenly) in a
// shuffled order, so morphs between shapes swirl rather than slide.
function slots(G, budget, rnd) {
  const idx = Array.from({ length: budget }, (_, i) => Math.floor(i * G / budget));
  for (let i = budget - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx;
}

// Lay a set of cartoon segments into `budget` particles. Returns { pos, nrm, kind, order }.
function layCartoon(segs, A, budget, rnd) {
  const h = Math.sqrt(segs.reduce((t, x) => t + cartoonArea(x.c, A), 0) / budget);
  const out = { pos: [], nrm: [], kind: [] };
  for (const x of segs) {
    const before = out.pos.length / 3;
    cartoonGrid(x.c, A, h, out);
    for (let i = before; i < out.pos.length / 3; i++) out.kind.push(x.kind);
  }
  return { ...out, order: slots(out.kind.length, budget, rnd) };
}

const traced = new Map();
function trace(url, n) {
  // shared, so a figure built on another (FDH in water) reuses exactly the same particles
  if (!traced.has(url + n)) traced.set(url + n, buildTrace(url, n));
  return traced.get(url + n);
}

async function buildTrace(url, n) {
  const f = new Float32Array(await (await fetch(url)).arrayBuffer());
  const S = f[0], H = f[1];
  let o = 2 + 2 * S;
  const segs = Array.from({ length: S }, (_, j) => {
    const len = f[2 + j], c = cartoon(f, o, len);
    o += len * 7;
    return { c, kind: BAKED_KIND[f[2 + S + j]] };
  });
  const het = f.subarray(o, o + H * 4);
  const A = perAngstrom(segs[0].c.P);
  const hetCount = H ? Math.min(Math.round(0.06 * n), H * 12) : 0, budget = n - hetCount;
  const { pos, nrm, kind, order } = layCartoon(segs, A, budget, Math.random);
  const data = new Float32Array(n * 4), normals = new Float32Array(n * 4);
  for (let i = 0; i < budget; i++) {
    const g = order[i];
    data.set([pos[g * 3], pos[g * 3 + 1], pos[g * 3 + 2], kind[g]], i * 4);
    normals.set([nrm[g * 3], nrm[g * 3 + 1], nrm[g * 3 + 2], 1], i * 4);
  }
  for (let i = budget; i < n; i++) {                   // ligands and metal centres: atom clusters
    const a = ((Math.random() * H) | 0) * 4, w = 0.45 * A;
    data.set([het[a] + gauss() * w, het[a + 1] + gauss() * w, het[a + 2] + gauss() * w, 2], i * 4);
  }
  return { data, normals };
}

// Binder designs that share one target (see bake_shapes.py --ensemble). The target is drawn
// as a cartoon with the same particle at the same place in every design (a seeded sampler);
// each macrocycle is a closed ring through its 18 CAs, and particle i sits at the same fraction
// around every ring, so switching designs flows one ring into the next.
let ensemble = null;
function loadEnsemble(url) {
  ensemble ??= fetch(url).then(r => r.arrayBuffer()).then(buf => {
    const f = new Float32Array(buf);
    const D = f[0], T = f[1];
    let o = 2 + D;
    const xyz = (from, count) => Float32Array.from({ length: count * 3 }, (_, j) => f[from + Math.floor(j / 3) * 4 + (j % 3)]);
    const target = cartoon(f, o, T);
    o += T * 7;
    const binders = Array.from(f.subarray(2, 2 + D), size => {
      const b = xyz(o, size);
      o += size * 4;
      return b;
    });
    return { target, binders };
  });
  return ensemble;
}

export const ENSEMBLE_SIZE = 10;

// A mixed SAM on Au(111) (see bake_shapes.py --sam; the file holds one built system), drawn as
// balls and sticks: gold as a slab of large spheres, thiols as small atoms joined by bonds.
// Kinds are stored already in this file's terms (2 gold, 1 spacer, 0 wire).
async function sam(n) {
  const f = await loadAtoms(asset('sam.bin'));
  const G = f[1], L = f[2], o = 1 + f[0] * 2;
  const at = f.slice(o, o + (G + L) * 4);
  const A = perAngstromFromBonds(at, k => k === 2);
  return ballsAndSticks(at, A, {
    kinds: [0, 1, 2], radius: k => (k === 2 ? 1.0 : 0.4), density: k => (k === 2 ? 0.45 : 1.3), bonded: k => k !== 2,
  }).build(n);
}

const targetLayouts = new Map();
async function design(n, k) {
  const { target, binders } = await loadEnsemble(asset('vp40-designs.bin'));
  const ring = binders[k % binders.length], A = perAngstrom(target.P);
  const every = 40, rings = Math.ceil(n / every);
  // the target's layout is built once, so every design puts each target particle in the same place
  if (!targetLayouts.has(n)) targetLayouts.set(n, layCartoon([{ c: target, kind: 0 }], A, n - rings, seeded(7)));
  const { pos, nrm, order } = targetLayouts.get(n);
  // the macrocycle is a tube along its closed backbone: slot t sits at a fixed fraction along the
  // ring and a fixed angle around the tube, so each design's ring flows into the next one's
  const around = 8, along = Math.floor(rings / around), R = 0.45 * A;
  const centre = [0, 1, 2].map(k => ring.reduce((t, v, j) => (j % 3 === k ? t + v : t), 0) / (ring.length / 3));
  const data = new Float32Array(n * 4), normals = new Float32Array(n * 4);
  for (let i = 0, t = 0; i < n; i++) {
    if (i % every === 0) {
      const slot = i / every, u = (Math.floor(slot / around) % along + 0.5) / along, a = TAU * (slot % around) / around;
      const p = spline(ring, u, true), q = spline(ring, (u + 0.002) % 1, true);
      const T = norm([0, 1, 2].map(k => q[k] - p[k]));
      let w = [0, 1, 2].map(k => centre[k] - p[k]);
      const dot = w[0] * T[0] + w[1] * T[1] + w[2] * T[2];
      w = norm(w.map((v, k) => v - T[k] * dot));
      const b = cross(T, w), d = [0, 1, 2].map(k => w[k] * Math.cos(a) + b[k] * Math.sin(a));
      data.set([p[0] + d[0] * R, p[1] + d[1] * R, p[2] + d[2] * R, 2], i * 4);
      normals.set([...d, 1], i * 4);
      continue;
    }
    const q = order[t++];
    data.set([pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2], 0], i * 4);
    normals.set([nrm[q * 3], nrm[q * 3 + 1], nrm[q * 3 + 2], 1], i * 4);
  }
  return { data, normals };
}

/* ---------------- solids from simple primitives ---------------- */

// Shapes built from balls, sticks, tubes along curves and flat plates. Particles are laid evenly
// over every surface at one spacing for the whole shape, each carrying its surface normal, so the
// field lights them as solid objects. `density` weights a primitive's share of particles; dots
// are loose particles with no surface (solvent, kind 3).
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const perpendicular = T => norm(cross(T, Math.abs(T[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));

class Solid {
  constructor() { this.prims = []; this.dots = []; }
  ball(c, r, kind, density = 1, cut = []) { this.prims.push({ t: 'ball', c, r, kind, density, cut, area: 4 * Math.PI * r * r }); }
  stick(a, b, r, kind, density = 1) { this.prims.push({ t: 'stick', a, b, r, kind, density, L: len3(sub3(b, a)), area: TAU * r * len3(sub3(b, a)) }); }
  curve(P, r, kind, closed = false, density = 1) {
    const m = P.length / 3;
    let L = 0;
    for (let i = 1; i < (closed ? m + 1 : m); i++) {
      const j = i % m;
      L += Math.hypot(P[j * 3] - P[i * 3 - 3], P[j * 3 + 1] - P[i * 3 - 2], P[j * 3 + 2] - P[i * 3 - 1]);
    }
    this.prims.push({ t: 'curve', P, r, kind, closed, density, L, area: TAU * r * L });
  }
  plate(a, b, up, half, kind, density = 1) { this.prims.push({ t: 'plate', a, b, up, half, kind, density, area: 2 * half * len3(sub3(b, a)) }); }
  dot(p, kind = 3) { this.dots.push([p[0], p[1], p[2], kind]); }

  build(n, rnd = Math.random) {
    const free = Math.min(this.dots.length, n >> 1), budget = n - free;
    const h = Math.sqrt(this.prims.reduce((t, p) => t + p.area * p.density, 0) / budget);
    const pos = [], nrm = [], kind = [];
    const put = (q, d, k) => { pos.push(q[0], q[1], q[2]); nrm.push(d[0], d[1], d[2]); kind.push(k); };
    for (const p of this.prims) {
      const s = h / Math.sqrt(p.density);
      if (p.t === 'ball') {
        const count = Math.max(6, Math.round(p.area / (s * s))), spin = rnd() * TAU;
        for (let i = 0; i < count; i++) {
          const y = 1 - (i + 0.5) / count * 2, r = Math.sqrt(1 - y * y), a = GOLDEN * i + spin;
          const d = [Math.cos(a) * r, y, Math.sin(a) * r];
          const q = [p.c[0] + d[0] * p.r, p.c[1] + d[1] * p.r, p.c[2] + d[2] * p.r];
          if (p.cut.some(o => len3(sub3(q, o.c)) < o.r)) continue;      // hidden inside a neighbour
          put(q, d, p.kind);
        }
      } else if (p.t === 'plate') {
        const T = norm(sub3(p.b, p.a)), L = len3(sub3(p.b, p.a));
        const along = p.up[0] * T[0] + p.up[1] * T[1] + p.up[2] * T[2];
        const u = norm(p.up.map((v, k) => v - T[k] * along)), face = cross(T, u);
        const rows = Math.max(1, Math.round(L / s)), cols = Math.max(2, Math.round(2 * p.half / s) + 1);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          const f = (r + 0.5) / rows, w = (c / (cols - 1) * 2 - 1) * p.half;
          put([0, 1, 2].map(k => p.a[k] + (p.b[k] - p.a[k]) * f + u[k] * w), face, p.kind);
        }
      } else {
        // sticks and curves: rings of particles around a tube, the ring frame carried along so
        // the tube doesn't twist
        const rows = Math.max(1, Math.round(p.L / s)), ring = Math.max(3, Math.round(TAU * p.r / s));
        let w = null;
        for (let r = 0; r < rows; r++) {
          const f = (r + 0.5) / rows;
          let c, T;
          if (p.t === 'stick') {
            T = norm(sub3(p.b, p.a)); c = p.a.map((v, k) => v + (p.b[k] - v) * f);
          } else {
            c = spline(p.P, f, p.closed);
            const fwd = spline(p.P, p.closed ? (f + 0.001) % 1 : Math.min(f + 0.001, 1), p.closed);
            const back = spline(p.P, p.closed ? (f + 0.999) % 1 : Math.max(f - 0.001, 0), p.closed);
            T = norm(sub3(fwd, back));
          }
          w = w ? norm(w.map((v, k) => v - T[k] * (w[0] * T[0] + w[1] * T[1] + w[2] * T[2]))) : perpendicular(T);
          const b = cross(T, w);
          for (let k = 0; k < ring; k++) {
            const a = TAU * k / ring + r * 0.7, d = [0, 1, 2].map(i => w[i] * Math.cos(a) + b[i] * Math.sin(a));
            put([c[0] + d[0] * p.r, c[1] + d[1] * p.r, c[2] + d[2] * p.r], d, p.kind);
          }
        }
      }
    }
    const order = slots(kind.length, budget, rnd);
    const data = new Float32Array(n * 4), normals = new Float32Array(n * 4);
    for (let i = 0; i < budget; i++) {
      const g = order[i];
      data.set([pos[g * 3], pos[g * 3 + 1], pos[g * 3 + 2], kind[g]], i * 4);
      normals.set([nrm[g * 3], nrm[g * 3 + 1], nrm[g * 3 + 2], 1], i * 4);
    }
    for (let i = 0; i < free; i++) data.set(this.dots[i], (budget + i) * 4);
    return { data, normals };
  }
}

const loadAtoms = async url => new Float32Array(await (await fetch(url)).arrayBuffer());

// Baked atom files are normalised to unit radius; bonds are ~1.5 Å, so the median distance to
// each atom's nearest neighbour recovers the scale (units per Å). `skip` leaves out some kinds.
function perAngstromFromBonds(at, skip = () => false) {
  const m = at.length / 4, step = Math.max(1, Math.floor(m / 300)), d = [];
  for (let i = 0; i < m; i += step) {
    if (skip(at[i * 4 + 3])) continue;
    let best = Infinity;
    for (let j = 0; j < m; j++) {
      if (j === i || skip(at[j * 4 + 3])) continue;
      best = Math.min(best, Math.hypot(at[i * 4] - at[j * 4], at[i * 4 + 1] - at[j * 4 + 1], at[i * 4 + 2] - at[j * 4 + 2]));
    }
    d.push(best);
  }
  d.sort((a, b) => a - b);
  return d[d.length >> 1] / 1.5;
}

// Atoms as balls and sticks: every pair closer than `bond` Å is joined by a stick, each half in
// its own atom's colour. `kinds` maps the file's kinds onto this file's colour kinds.
function ballsAndSticks(at, A, { kinds = BAKED_KIND, radius = () => 0.4, stick = 0.14, bond = 1.9, density = () => 1, bonded = () => true } = {}) {
  const s = new Solid(), m = at.length / 4, cell = bond * A, grid = new Map();
  const P = i => [at[i * 4], at[i * 4 + 1], at[i * 4 + 2]], K = i => kinds[at[i * 4 + 3]];
  const cellOf = p => p.map(v => Math.floor(v / cell));
  for (let i = 0; i < m; i++) {
    const k = cellOf(P(i)).join();
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  for (let i = 0; i < m; i++) {
    const p = P(i), ki = K(i);
    s.ball(p, radius(ki) * A, ki, density(ki));
    if (!bonded(ki)) continue;
    const [cx, cy, cz] = cellOf(p);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of grid.get([cx + dx, cy + dy, cz + dz].join()) || []) {
        const kj = K(j), q = P(j);
        if (j <= i || !bonded(kj) || len3(sub3(p, q)) > bond * A) continue;
        const mid = p.map((v, k) => (v + q[k]) / 2);
        s.stick(p, mid, stick * A, ki, density(ki));
        s.stick(mid, q, stick * A, kj, density(kj));
      }
    }
  }
  return s;
}

export const SHAPES = {
  // loose primordial cloud the page starts from
  cloud: n => fill(n, () => {
    const r = 1.2 + Math.pow(Math.random(), 0.5) * 1.6;
    const [x, y, z] = inBall(1);
    const l = Math.hypot(x, y, z) || 1;
    return [x / l * r, y / l * r * 0.7, z / l * r];
  }),

  fdh: n => trace(asset('fdh-trace.bin'), n),
  sbxat: n => trace(asset('sbxat-trace.bin'), n),
  tem1: n => trace(asset('tem1-trace.bin'), n),

  // FDH in a box of water, as in a simulation: the enzyme exactly as in fdh, with every third
  // particle lifted off into solvent (kind 3) that fills a cube around it and keeps moving inside
  // it (see field.js); the box is only the water's edge, with no outline drawn
  fdhwater: async n => {
    const base = await SHAPES.fdh(n);
    const out = Float32Array.from(base.data), normals = Float32Array.from(base.normals);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const cell = 0.06, filled = new Set();
    const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const free = [];
    for (let i = 0; i < n; i++) {
      if (i % 3 === 0) { free.push(i); continue; }
      filled.add(key(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]));
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], out[i * 4 + k]); hi[k] = Math.max(hi[k], out[i * 4 + k]); }
    }
    const mid = lo.map((v, k) => (v + hi[k]) / 2), half = Math.max(...hi.map((v, k) => v - lo[k])) / 2 + 0.03;
    // water fills the box, kept just inside its faces and out of the protein
    for (let f = 0; f < free.length; f++) {
      let p, tries = 0;
      do { p = mid.map(c => c + rand(-1, 1) * (half - 0.05)); } while (filled.has(key(...p)) && ++tries < 20);
      out.set([...p, 3], free[f] * 4);
      normals.set([0, 0, 0, 0], free[f] * 4);
    }
    return { data: out, normals };
  },

  // rock-salt NaCl: Na+ (amber, small) and Cl- (bone, large) as solid ions in a lattice whose top
  // layers are dissolving, with water (kind 3) flowing above the crystal face
  nacl: n => {
    const N = 7, a = 0.17, A = a / 2.82, s = new Solid();
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const na = (i + j + k) % 2 === 0;
      let p = [(i - 3) * a, (j - 3) * a - 0.2, (k - 3) * a];
      if (j >= N - 2 && Math.random() < (j === N - 1 ? 0.6 : 0.25)) p = [rand(-0.7, 0.7), rand(0.45, 0.95), rand(-0.7, 0.7)];
      s.ball(p, (na ? 0.8 : 1.25) * A, na ? 2 : 0);
    }
    for (let i = 0; i < n * 0.12; i++) s.dot([rand(-0.8, 0.8), rand(0.35, 1.0), rand(-0.8, 0.8)]);
    return s.build(n);
  },

  // my cellulose–graphene composite (models/cellulose-graphene.pdb) as balls and sticks: the baker
  // keeps the region just inside the graphene sheet, so both materials are in view; graphene in amber
  cellulose: async n => {
    const at = await loadAtoms(asset('cellulose.bin'));
    return ballsAndSticks(at, perAngstromFromBonds(at), { kinds: [0, 2, 2], radius: k => (k === 2 ? 0.3 : 0.38) }).build(n);
  },

  // the middle 60 Å of my nylon 6,6 crystal (models/nylon66.pdb) as balls and sticks: chains in
  // slate, the amide nitrogens that hydrogen-bond the chains together in amber
  nylon: async n => {
    const at = await loadAtoms(asset('nylon.bin'));
    return ballsAndSticks(at, perAngstromFromBonds(at), { kinds: [1, 2, 1] }).build(n);
  },

  // a coarse-grained simulation like the ones my sgsim engine runs: proteins as short chains of
  // beads, RNA as longer chains in amber, crowding together in the middle of a periodic box
  // (the box is implied by where the chains stop; no outline is drawn)
  sgsim: n => {
    const s = new Solid(), half = 0.62, bead = 0.03, step = 0.072;
    const chain = (beads, kind, start) => {
      let p = start, prev = null, dir = norm(inBall(1));
      for (let i = 0; i < beads; i++) {
        s.ball(p, kind === 2 ? bead * 0.8 : bead, kind);
        if (prev) s.stick(prev, p, bead * 0.3, kind);
        prev = p;
        dir = norm(dir.map((v, k) => v + inBall(0.9)[k]));
        let next = p.map((v, k) => v + dir[k] * step);
        for (let k = 0; k < 3; k++) if (Math.abs(next[k]) > half - bead * 2) { dir[k] = -dir[k]; next = p.map((v, j) => v + dir[j] * step); }
        p = next;
      }
    };
    for (let c = 0; c < 30; c++) chain(8, c % 2, inBall(0.3));                         // the dense phase
    for (let c = 0; c < 12; c++) chain(8, c % 2, [0, 1, 2].map(() => rand(-0.48, 0.48))); // the dilute phase
    for (let c = 0; c < 5; c++) chain(22, 2, inBall(0.28));                             // RNA
    return s.build(n);
  },

  // Ebola VP40 with my Latent-X macrocycle designs; vp40 is design 1, vp40-k the k-th
  vp40: n => design(n, 0),
  ...Object.fromEntries(Array.from({ length: ENSEMBLE_SIZE }, (_, k) => [`vp40-${k}`, n => design(n, k)])),

  // one of my Au(111) mixed-SAM builds
  sam,

  // B-DNA running top to bottom: two sugar-phosphate strands as tubes, offset by the minor
  // groove, joined by base-pair plates (G amber, C and T slate, A bone)
  dna: n => {
    const H = 2.4, R = 0.2, pairs = 46, turns = pairs / 10.5, groove = 2.4, A = R / 10;   // 10 Å helix radius
    const at = (t, phase) => [Math.cos(t * TAU * turns + phase) * R, (0.5 - t) * H, Math.sin(t * TAU * turns + phase) * R];
    const s = new Solid();
    for (const phase of [0, groove]) {
      const P = new Float32Array(240 * 3);
      for (let i = 0; i < 240; i++) P.set(at(i / 239, phase), i * 3);
      s.curve(P, 1.1 * A, 0);
    }
    const pairOf = { A: 'T', T: 'A', G: 'C', C: 'G' }, kindOf = { A: 0, T: 1, G: 2, C: 1 };
    for (let j = 0; j < pairs; j++) {
      const base = 'ATGC'[(Math.random() * 4) | 0], t = j / (pairs - 1);
      const a = at(t, 0), b = at(t, groove), mid = a.map((v, k) => (v + b[k]) / 2);
      s.plate(a, mid, [0, 1, 0], 0.9 * A, kindOf[base]);
      s.plate(mid, b, [0, 1, 0], 0.9 * A, kindOf[pairOf[base]]);
    }
    return s.build(n);
  },

  // the closing figure: a gyroid, the minimal surface sin x cos y + sin y cos z + sin z cos x = 0
  // that splits space into two interwoven labyrinths (it turns up in butterfly-wing scales and
  // lipid membranes), cut to a sphere. Random points are pulled onto the surface by Newton steps,
  // and each carries the surface normal so the field lights it as a solid
  gyroid: n => {
    const k = TAU * 1.45;                               // ~3 cells across the sphere
    const f = (x, y, z) => Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x);
    const grad = (x, y, z) => [
      Math.cos(x) * Math.cos(y) - Math.sin(z) * Math.sin(x),
      Math.cos(y) * Math.cos(z) - Math.sin(x) * Math.sin(y),
      Math.cos(z) * Math.cos(x) - Math.sin(y) * Math.sin(z),
    ];
    const data = new Float32Array(n * 4), normals = new Float32Array(n * 4);
    for (let i = 0; i < n;) {
      let p = inBall(1).map(v => v * k);
      for (let s = 0; s < 4; s++) {
        const g = grad(...p), v = f(...p), gg = g[0] * g[0] + g[1] * g[1] + g[2] * g[2] || 1;
        p = p.map((c, j) => c - v * g[j] / gg);
      }
      if (Math.abs(f(...p)) > 0.02) continue;
      const q = p.map(c => c / k);
      if (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] > 1) continue;
      data.set([q[0], q[1], q[2], 0], i * 4);
      normals.set([...norm(grad(...p)), 1], i * 4);
      i++;
    }
    return { data, normals };
  },
};

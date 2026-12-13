"""Bake molecular structures into particle targets for the site's GPU field.

Single structure -> .bin, little-endian Float32 with stride 4:
    x, y, z, kind
centered on the centroid and scaled so the farthest atom sits at radius 1.
kind: 0 = first protein chain, 2 = other chains, 1 = accent (cofactors / ligands, or whatever
--accent-res / --accent-el select). --flat puts every non-accent atom in kind 0;
--crop keeps only atoms within that many angstroms of the centre; --near-accent keeps the N atoms
nearest a point just inside the accent layer.
Waters and hydrogens are dropped.

Trace (--trace) -> a protein's CA backbone per chain segment plus its ligands; see bake_trace.

Ensemble -> .bin with a header, for designs that share one target frame (CA atoms only):
    D, T, n_1 .. n_D, then the target's T residues as a cartoon (stride 7, see bake_trace),
    then each design's binder CAs (stride 4)
All coordinates share one centroid and scale. The target comes from the first file.

Usage:
  python3 tools/bake_shapes.py <structure> <out.bin> [--accent-res A,B] [--accent-el N,O] [--flat] [--crop A] [--near-accent N]
  python3 tools/bake_shapes.py --trace <structure> <out.bin> [<structure> <out.bin> ...]
  python3 tools/bake_shapes.py --ensemble <out.bin> <binder_chain> <target_chain> <file> [<file> ...]
Structures may be .pdb or .cif (mmCIF).
"""
import re
import struct
import sys

TOKEN = re.compile(r"'[^']*'|\"[^\"]*\"|\S+")


def read_cif(path):
    cols, rows, in_loop = [], [], False
    for line in open(path):
        if line.startswith('_atom_site.'):
            cols.append(line.split('.', 1)[1].strip())
            in_loop = True
            continue
        if in_loop and cols:
            if line.startswith(('ATOM', 'HETATM')):
                rows.append([t.strip('\'"') for t in TOKEN.findall(line)])
            elif line.startswith(('#', 'loop_', '_')):
                if rows:
                    break
    ix = {c: i for i, c in enumerate(cols)}
    model = ix.get('pdbx_PDB_model_num')
    for r in rows:
        if model is not None and r[model] != '1':
            continue
        yield dict(
            het=r[ix['group_PDB']] == 'HETATM',
            el=r[ix['type_symbol']].upper(),
            name=r[ix['label_atom_id']],
            res=r[ix['label_comp_id']],
            chain=r[ix['auth_asym_id']],
            xyz=(float(r[ix['Cartn_x']]), float(r[ix['Cartn_y']]), float(r[ix['Cartn_z']])),
        )


def read_pdb(path):
    for l in open(path):
        if not l.startswith(('ATOM', 'HETATM')):
            continue
        yield dict(
            het=l.startswith('HETATM'),
            el=(l[76:78].strip() or l[12:16].strip()[0]).upper(),
            name=l[12:16].strip(),
            res=l[17:20].strip(),
            chain=l[21],
            xyz=(float(l[30:38]), float(l[38:46]), float(l[46:54])),
        )


def read(path):
    reader = read_cif if path.endswith('.cif') else read_pdb
    return [a for a in reader(path) if a['el'] != 'H' and a['res'] not in ('HOH', 'WAT', 'DOD')]


def frame(atoms):
    n = len(atoms)
    c = tuple(sum(a['xyz'][i] for a in atoms) / n for i in range(3))
    r = max(sum((a['xyz'][i] - c[i]) ** 2 for i in range(3)) ** 0.5 for a in atoms)
    return c, r


def pack(atoms, kind_of, c, r):
    buf = bytearray()
    for a in atoms:
        buf += struct.pack('<4f', *((a['xyz'][i] - c[i]) / r for i in range(3)), kind_of(a))
    return buf


def bake(src, out, accent_res=(), accent_el=(), flat=False, crop=None, near_accent=None):
    atoms = read(src)
    if crop:
        c0, _ = frame(atoms)
        atoms = [a for a in atoms if sum((a['xyz'][i] - c0[i]) ** 2 for i in range(3)) ** 0.5 <= crop]
    chains = []
    for a in atoms:
        if not a['het'] and a['chain'] not in chains:
            chains.append(a['chain'])

    def kind_of(a):
        if a['het'] or a['res'] in accent_res or a['el'] in accent_el:
            return 1
        return 0 if flat or a['chain'] == chains[0] else 2

    if near_accent:
        # keep the atoms nearest a point just inside the accent layer (e.g. a graphene sheet on one
        # face of a composite), so a close-up shows both materials
        sheet, _ = frame([a for a in atoms if kind_of(a) == 1])
        middle, rmax = frame(atoms)
        d = [middle[i] - sheet[i] for i in range(3)]
        dl = sum(x * x for x in d) ** 0.5
        centre = [sheet[i] + d[i] / dl * 0.16 * rmax for i in range(3)]
        atoms = sorted(atoms, key=lambda a: sum((a['xyz'][i] - centre[i]) ** 2 for i in range(3)))[:near_accent]
    c, r = frame(atoms)
    open(out, 'wb').write(pack(atoms, kind_of, c, r))
    kinds = [sum(1 for a in atoms if kind_of(a) == k) for k in range(3)]
    hets = sorted({a['res'] for a in atoms if a['het']})
    print(f'{src} -> {out}: {len(atoms)} atoms, chains {chains}, kinds {kinds}, hetero {hets}, radius {r:.1f} A')


def segments(cas, gap=4.3):
    """Split each chain's CA list wherever consecutive CAs are too far apart (missing residues)."""
    out = []
    for chain, pts in cas.items():
        seg = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            if sum((a[i] - b[i]) ** 2 for i in range(3)) ** 0.5 > gap:
                if len(seg) > 3:
                    out.append((chain, seg))
                seg = []
            seg.append(b)
        if len(seg) > 3:
            out.append((chain, seg))
    return out


def _sub(a, b): return [a[i] - b[i] for i in range(3)]
def _add(a, b): return [a[i] + b[i] for i in range(3)]
def _dot(a, b): return sum(a[i] * b[i] for i in range(3))
def _len(a): return _dot(a, a) ** 0.5
def _unit(a):
    l = _len(a) or 1.0
    return [x / l for x in a]
def _cross(a, b): return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def secondary(segs):
    """Helix / strand / coil per CA from CA geometry alone (no HELIX/SHEET records needed).

    Helix: CA(i)-CA(i+3) 4.5-5.8 A and CA(i)-CA(i+4) 5.5-6.9 A over a run of 4+ residues.
    Strand: extended (CA(i-1)-CA(i+1) 6.2-7.4 A), paired with a CA at least 4 residues away within
    5.4 A, in runs of 3+. Everything else is coil. Returns one list of 0/1/2 (coil/helix/strand)
    per segment.
    """
    allpts = [(s, i, p) for s, (_, pts) in enumerate(segs) for i, p in enumerate(pts)]
    out = []
    for s, (_, pts) in enumerate(segs):
        m = len(pts)
        d = lambda i, j: _len(_sub(pts[i], pts[j]))
        ss = [0] * m
        for i in range(m - 4):
            if 4.5 <= d(i, i + 3) <= 5.8 and 5.5 <= d(i, i + 4) <= 6.9:
                for k in range(i, i + 5):
                    ss[k] = 1
        for i in range(1, m - 1):
            if ss[i] or not 6.2 <= d(i - 1, i + 1) <= 7.4:
                continue
            for s2, j, q in allpts:
                if (s2 != s or abs(j - i) > 3) and _len(_sub(pts[i], q)) < 5.4:
                    ss[i] = 2
                    break
        for kind, shortest in ((1, 4), (2, 3)):          # drop runs too short to draw
            i = 0
            while i < m:
                if ss[i] == kind:
                    j = i
                    while j < m and ss[j] == kind:
                        j += 1
                    if j - i < shortest:
                        for k in range(i, j):
                            ss[k] = 0
                    i = j
                else:
                    i += 1
        out.append(ss)
    return out


def ribbon_frames(pts, ss):
    """Per-CA ribbon width direction and a smoothed path for strands (cartoon strands are flat).

    The width vector is tangent x guide, where the guide points away from the local curvature
    centre: for a helix it lies along the cylinder surface, for a strand in the sheet plane.
    Signs are made consistent along the chain, then averaged with neighbours.
    """
    m = len(pts)
    path = [list(p) for p in pts]
    for i in range(1, m - 1):
        if ss[i] == 2 and ss[i - 1] == 2 and ss[i + 1] == 2:
            path[i] = [(pts[i - 1][k] + 2 * pts[i][k] + pts[i + 1][k]) / 4 for k in range(3)]
    w = []
    for i in range(m):
        a, c = pts[max(i - 1, 0)], pts[min(i + 1, m - 1)]
        t = _unit(_sub(c, a))
        guide = _sub(_sub(_add(pts[i], pts[i]), a), c) if 0 < i < m - 1 else [0, 0, 0]
        if _len(guide) < 1e-3:
            guide = _cross(t, [0, 0, 1]) if abs(t[2]) < 0.9 else _cross(t, [1, 0, 0])
        w.append(_unit(_cross(t, guide)))
    for i in range(1, m):
        if _dot(w[i], w[i - 1]) < 0:
            w[i] = [-x for x in w[i]]
    smooth = [_unit(_add(_add(w[max(i - 1, 0)], w[i]), w[min(i + 1, m - 1)])) for i in range(m)]
    return path, smooth


def bake_trace(src, out):
    """Protein cartoon for the particle field: per chain segment, each residue's ribbon frame.

    Float32 layout: S, H, then len_1..len_S, kind_1..kind_S (0 first chain, 2 other chains),
    then every residue of every segment as x, y, z, wx, wy, wz, ss (stride 7: path point,
    ribbon width direction, 0 coil / 1 helix / 2 strand), then H hetero atoms (stride 4, kind 1).
    Uses the same centre and scale as bake() on the same file, so the two line up.
    """
    atoms = read(src)
    c, r = frame(atoms)
    cas, order = {}, []
    for a in atoms:
        if a['het']:
            continue
        if a.get('name') == 'CA' and a['el'] == 'C':
            if a['chain'] not in cas:
                order.append(a['chain'])
            cas.setdefault(a['chain'], []).append(a['xyz'])
    segs = segments(cas)
    het = [a for a in atoms if a['het']]
    buf = bytearray(struct.pack('<2f', len(segs), len(het)))
    buf += struct.pack(f'<{len(segs)}f', *(len(s) for _, s in segs))
    buf += struct.pack(f'<{len(segs)}f', *(0 if ch == order[0] else 2 for ch, _ in segs))
    counts = [0, 0, 0]
    for (_, pts), ss in zip(segs, secondary(segs)):
        buf += pack_cartoon(pts, ss, c, r)
        for x in ss:
            counts[x] += 1
    buf += pack(het, lambda a: 1, c, r)
    open(out, 'wb').write(buf)
    print(f'{src} -> {out}: {len(segs)} segments, {sum(counts)} residues '
          f'(helix {counts[1]}, strand {counts[2]}, coil {counts[0]}), {len(het)} hetero atoms')


def pack_cartoon(pts, ss, c, r):
    path, w = ribbon_frames(pts, ss)
    buf = bytearray()
    for p, d, k in zip(path, w, ss):
        buf += struct.pack('<7f', *((p[i] - c[i]) / r for i in range(3)), *d, k)
    return buf


def bake_ensemble(out, binder, target, files):
    designs = [read(f) for f in files]
    tgt = [a for a in designs[0] if a['chain'] == target and a['name'] == 'CA']
    binders = [[a for a in d if a['chain'] == binder and a['name'] == 'CA'] for d in designs]
    c, r = frame(tgt + [a for b in binders for a in b])
    buf = bytearray(struct.pack(f'<{2 + len(binders)}f', len(binders), len(tgt), *(len(b) for b in binders)))
    pts = [a['xyz'] for a in tgt]
    buf += pack_cartoon(pts, secondary([(target, pts)])[0], c, r)
    for b in binders:
        buf += pack(b, lambda a: 1, c, r)
    open(out, 'wb').write(buf)
    print(f'{len(files)} designs -> {out}: target {len(tgt)} atoms, binders {[len(b) for b in binders]}, radius {r:.1f} A')


def bake_sam(out, files, half=30.0):
    """Mixed SAMs on Au(111) from CHARMM-GUI Nanomaterial Modeler builds (step1_nanomaterial.pdb).

    Crops a (2*half) x (2*half) A patch from the middle of each slab and writes
        D, then per state (n_gold, n_ligand), then per state its gold atoms and ligand atoms,
    stride 4 (x, y, z, kind) with kinds already in shapes.js terms: 2 = gold, 1 = spacer (SLG1),
    0 = wire (SLG2). Gold is sorted by position and ligands by binding site, so particle i lands
    on the same gold atom in every state and near the same site on the ligand side.
    """
    states = []
    for f in files:
        gold, ligs = [], {}
        for l in open(f):
            if not l.startswith(('ATOM', 'HETATM')):
                continue
            name, seg = l[12:16].strip(), l[72:76].strip()
            if name.startswith('H'):
                continue
            x, y, z = float(l[30:38]), float(l[38:46]), float(l[46:54])
            if seg == 'CORE':
                gold.append((x, y, z))
            else:
                ligs.setdefault((seg, l[22:26]), []).append((name, x, y, z, 1 if seg == 'SLG1' else 0))
        states.append((gold, ligs))

    # crop around the shared slab centre; a ligand is kept when its gold-bound S1 is inside
    gx = [p[0] for p in states[0][0]]
    gy = [p[1] for p in states[0][0]]
    cx, cy = (min(gx) + max(gx)) / 2, (min(gy) + max(gy)) / 2
    inside = lambda x, y: abs(x - cx) < half and abs(y - cy) < half
    packed = []
    for gold, ligs in states:
        g = sorted((p for p in gold if inside(p[0], p[1])), key=lambda p: (round(p[2], 1), round(p[1], 1), p[0]))
        # patch-built ligands (hexanethiol = THDLK-ETHY-ETHY) span residues; only the first has S1,
        # so fold each S1-less residue into the ligand before it
        whole = []
        for atoms in ligs.values():
            if any(a[0] == 'S1' for a in atoms) or not whole:
                whole.append(list(atoms))
            else:
                whole[-1].extend(atoms)
        sites = []
        for atoms in whole:
            s1 = next(a for a in atoms if a[0] == 'S1')
            if inside(s1[1], s1[2]):
                sites.append((round((s1[2] - cy) / 4.3), s1[1], atoms))
        sites.sort(key=lambda s: (s[0], s[1]))
        packed.append((g, [a for s in sites for a in s[2]]))

    zs = [p[2] for g, _ in packed for p in g] + [a[3] for _, l in packed for a in l]
    cz = (min(zs) + max(zs)) / 2
    r = (2 * half * half + (max(zs) - cz) ** 2) ** 0.5
    buf = bytearray(struct.pack('<f', len(packed)))
    for g, l in packed:
        buf += struct.pack('<2f', len(g), len(l))
    for g, l in packed:
        for x, y, z in g:
            buf += struct.pack('<4f', (x - cx) / r, (z - cz) / r, (y - cy) / r, 2)
        for _, x, y, z, k in l:
            buf += struct.pack('<4f', (x - cx) / r, (z - cz) / r, (y - cy) / r, k)
    open(out, 'wb').write(buf)
    for f, (g, l) in zip(files, packed):
        wires = sum(1 for a in l if a[4] == 0 and a[0] == 'S1')
        print(f'{f}: {len(g)} gold, {len(l)} ligand heavy atoms, {wires} wires in patch')
    print(f'-> {out}: radius {r:.1f} A, z span {min(zs):.1f}..{max(zs):.1f} A')


if __name__ == '__main__':
    args = sys.argv[1:]
    if args and args[0] == '--ensemble':
        bake_ensemble(args[1], args[2], args[3], args[4:])
        sys.exit()
    if args and args[0] == '--trace':
        for j in range(1, len(args), 2):
            bake_trace(args[j], args[j + 1])
        sys.exit()
    if args and args[0] == '--sam':
        bake_sam(args[1], args[2:])
        sys.exit()
    opts = {'--accent-res': (), '--accent-el': (), '--crop': None, '--near-accent': None}
    flat = '--flat' in args
    args = [a for a in args if a != '--flat']
    pos = []
    i = 0
    while i < len(args):
        if args[i] in opts:
            opts[args[i]] = (float(args[i + 1]) if args[i] == '--crop' else int(args[i + 1]) if args[i] == '--near-accent'
                             else tuple(args[i + 1].upper().split(',')))
            i += 2
        else:
            pos.append(args[i])
            i += 1
    for j in range(0, len(pos), 2):
        bake(pos[j], pos[j + 1], opts['--accent-res'], opts['--accent-el'], flat, opts['--crop'], opts['--near-accent'])

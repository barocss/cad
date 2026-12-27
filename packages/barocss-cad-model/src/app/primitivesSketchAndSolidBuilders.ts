import { withNode } from '../doc/graph';
import type { CamLawName, LoopSegment, ModelNode, StudioDoc } from '../doc/types';
import type { Ctx, Field, HandleSpec, Values } from './commands';
import type { Vec3 as V3 } from '../doc/refTypes';

export const ok = { ok: true as const };
export const r1 = (v: number) => Math.round(v * 10) / 10;
/** Right of the part's bodies (or the origin), and where along Y. */
export const beside = (ctx: Ctx, gap: number) => { const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity); return { x: Number.isFinite(right) ? r1(right + gap) : 0, y: 16, z: 0 }; };
export const at: readonly Field[] = [{ key: 'x', label: 'Centre X', kind: 'mm' }, { key: 'y', label: 'Centre Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' }];
/** The XZ plane through (x, y, z): its X along world X, its Y up world Z, facing −Y. */
export const upright = (v: Values) => ({ origin: [Number(v.x), Number(v.y), Number(v.z)] as [number, number, number], normal: [0, -1, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] });
/** A sketch drawn on the upright plane, turned a full turn about its Y axis (world Z through x, y). */
export function turned(doc: StudioDoc, sketch: ModelNode): StudioDoc {
  const d = withNode(doc, sketch);
  return withNode(d, { kind: 'revolve', sketch: d.nodes.length - 1, axis: 'y', angle: 360 });
}
/** An open subdivided quad grid patch on Z = z, centred at (x, y), wound CCW (+Z normal). */
export function planeCage(w: number, d: number, nx: number, ny: number, [x, y, z]: [number, number, number]) {
  const positions: number[] = [], faces: number[][] = [], round = (t: number) => Math.round(t * 1e9) / 1e9;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    positions.push(round(x - w / 2 + (w * i) / nx), round(y - d / 2 + (d * j) / ny), round(z));
  }
  const idx = (i: number, j: number) => j * (nx + 1) + i;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    faces.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)]);
  }
  return { positions, faces };
}
/**
 * A regular torus cage (every vertex valence 4) of nu × nv quads standing on z, wound outward. Its radii are grown so
 * that the limit surface's points over the cage's vertices sit at the ring radius and, across the tube, the tube
 * radius (a vertex's limit is the (1, 4, 1)/6 average of its neighbours along each direction).
 */
export function torusCage(R: number, r: number, nu: number, nv: number, [x, y, z]: [number, number, number]) {
  const cu = (4 + 2 * Math.cos(2 * Math.PI / nu)) / 6, cv = (4 + 2 * Math.cos(2 * Math.PI / nv)) / 6, Rc = R / cu, rc = r / cv;
  const positions: number[] = [], faces: number[][] = [], round = (t: number) => Math.round(t * 1e9) / 1e9;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const u = 2 * Math.PI * i / nu, w = 2 * Math.PI * j / nv;
    positions.push(round(x + (Rc + rc * Math.cos(w)) * Math.cos(u)), round(y + (Rc + rc * Math.cos(w)) * Math.sin(u)), round(z + r + rc * Math.sin(w)));
  }
  const at = (i: number, j: number) => (i % nu) * nv + (j % nv);
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
  return { positions, faces };
}
/**
 * A thick-walled tube's cage (D84): open both ends, its axis along Z from z to z + h, every vertex valence 4 (a torus
 * by topology: regular, its limit exact). Round it `nu` columns (the first centred on +X, so a lug or tab extruded
 * from it is square to X), along it `nh` rows on each wall, one quad across each rim. The radii are grown so that
 * the walls' limit sits at them (as the torus'); the rims come out round, tightened by holding loops.
 */
export function tubeCage(ro: number, ri: number, h: number, nu: number, nh: number, [x, y, z]: [number, number, number]) {
  const cu = (4 + 2 * Math.cos(2 * Math.PI / nu)) / 6, round = (t: number) => Math.round(t * 1e9) / 1e9, section: [number, number][] = [];
  // The wall's section, outer wall up then inner wall down: faces wound outward.
  for (let k = 0; k <= nh; k++) section.push([ro / cu, h * k / nh]);
  for (let k = nh; k >= 0; k--) section.push([ri / cu, h * k / nh]);
  const m = section.length, positions: number[] = [], faces: number[][] = [];
  for (let i = 0; i < nu; i++) {
    const a = 2 * Math.PI * (i - 0.5) / nu;
    for (const [r, zz] of section) positions.push(round(x + r * Math.cos(a)), round(y + r * Math.sin(a)), round(z + zz));
  }
  const at = (i: number, j: number) => (i % nu) * m + (j % m);
  for (let i = 0; i < nu; i++) for (let j = 0; j < m; j++) faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
  return { positions, faces };
}
/**
 * A box's cage (SD2, D78): w × d × h on its surface lattice of `n` quads along each side, wound outward; its eight
 * corners valence 3 (extraordinary). More quads, a squarer limit (rounder edges with fewer).
 */
export function boxCage(w: number, d: number, h: number, n: number, [x, y, z]: [number, number, number]) {
  const at = new Map<string, number>(), positions: number[] = [], faces: number[][] = [];
  const vertex = (p: number[]) => { const key = p.join(','); let i = at.get(key); if (i === undefined) { i = positions.length / 3; at.set(key, i); positions.push(x - w / 2 + p[0] * w / n, y - d / 2 + p[1] * d / n, z + p[2] * h / n); } return i; };
  // Each side: its fixed axis a at 0 or n; (b, c) with e_b × e_c outward.
  for (const a of [0, 1, 2]) for (const s of [0, n]) {
    const [b, c] = s ? [(a + 1) % 3, (a + 2) % 3] : [(a + 2) % 3, (a + 1) % 3];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const p = (u: number, v: number) => { const q = [0, 0, 0]; q[a] = s; q[b] = u; q[c] = v; return vertex(q); };
      faces.push([p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)]);
    }
  }
  return { positions, faces };
}
/**
 * A pure-quad sphere (quadball) cage: subdivided cube radially projected onto radius `r` centred at `[x, y, z + r]`.
 * Zero polar pinching; exact Catmull-Clark B-spline limit surface with `6 * n^2` quads.
 */
export function quadballCage(r: number, n: number, [x, y, z]: [number, number, number]) {
  const base = boxCage(2, 2, 2, n, [0, 0, -1]);
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const positions: number[] = [];
  for (let i = 0; i < base.positions.length; i += 3) {
    const px = base.positions[i], py = base.positions[i + 1], pz = base.positions[i + 2];
    const l = Math.hypot(px, py, pz) || 1;
    positions.push(
      round(x + (px / l) * r),
      round(y + (py / l) * r),
      round(z + r + (pz / l) * r),
    );
  }
  return { positions, faces: base.faces };
}
/**
 * A pure-quad capped SubD cylinder cage: maps an `n × n` elliptical grid onto the unit disk (every perimeter
 * vertex lies exactly on radius `r`) and extrudes `nh` vertical rings along `+Z`, with optional creased top/bottom rims.
 */
export function cylinderCage(r: number, h: number, n: number, nh: number, [x, y, z]: [number, number, number], sharpEnds = false) {
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const at = new Map<string, number>();
  const positions: number[] = [];
  const faces: number[][] = [];
  const vertex = (i: number, j: number, k: number) => {
    const key = `${i},${j},${k}`;
    let idx = at.get(key);
    if (idx === undefined) {
      idx = positions.length / 3;
      at.set(key, idx);
      const u = -1 + (2 * i) / n;
      const v = -1 + (2 * j) / n;
      const dx = u * Math.sqrt(Math.max(0, 1 - (v * v) / 2));
      const dy = v * Math.sqrt(Math.max(0, 1 - (u * u) / 2));
      positions.push(round(x + dx * r), round(y + dy * r), round(z + (k / nh) * h));
    }
    return idx;
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      // Bottom cap (-Z outward)
      faces.push([vertex(i, j, 0), vertex(i, j + 1, 0), vertex(i + 1, j + 1, 0), vertex(i + 1, j, 0)]);
      // Top cap (+Z outward)
      faces.push([vertex(i, j, nh), vertex(i + 1, j, nh), vertex(i + 1, j + 1, nh), vertex(i, j + 1, nh)]);
    }
  }
  for (let k = 0; k < nh; k++) {
    for (let i = 0; i < n; i++) {
      // Front (-Y) and Back (+Y)
      faces.push([vertex(i, 0, k), vertex(i + 1, 0, k), vertex(i + 1, 0, k + 1), vertex(i, 0, k + 1)]);
      faces.push([vertex(i + 1, n, k), vertex(i, n, k), vertex(i, n, k + 1), vertex(i + 1, n, k + 1)]);
    }
    for (let j = 0; j < n; j++) {
      // Right (+X) and Left (-X)
      faces.push([vertex(n, j, k), vertex(n, j + 1, k), vertex(n, j + 1, k + 1), vertex(n, j, k + 1)]);
      faces.push([vertex(0, j + 1, k), vertex(0, j, k), vertex(0, j, k + 1), vertex(0, j + 1, k + 1)]);
    }
  }
  if (!sharpEnds) return { positions, faces };
  const creases: [number, number][] = [];
  const edge = (a: number, b: number) => creases.push(a < b ? [a, b] : [b, a]);
  for (const k of [0, nh]) {
    for (let i = 0; i < n; i++) {
      edge(vertex(i, 0, k), vertex(i + 1, 0, k));
      edge(vertex(i, n, k), vertex(i + 1, n, k));
    }
    for (let j = 0; j < n; j++) {
      edge(vertex(0, j, k), vertex(0, j + 1, k));
      edge(vertex(n, j, k), vertex(n, j + 1, k));
    }
  }
  return { positions, faces, creases };
}
/**
 * A capped SubD cone / frustum cage: maps an `n × n` elliptical quad grid onto the base disk (radius `r`),
 * interpolates `nh` rings along `+Z` to top radius `rt` (pure-quad top cap when `rt > 0`, or clean apex
 * triangle fan when `rt === 0`), with optional creased rims.
 */
export function coneCage(r: number, rt: number, h: number, n: number, nh: number, [x, y, z]: [number, number, number], sharpEnds = false) {
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const at = new Map<string, number>();
  const positions: number[] = [];
  const faces: number[][] = [];
  const vertex = (i: number, j: number, k: number) => {
    const key = `${i},${j},${k}`;
    let idx = at.get(key);
    if (idx === undefined) {
      idx = positions.length / 3;
      at.set(key, idx);
      const u = -1 + (2 * i) / n;
      const v = -1 + (2 * j) / n;
      const dx = u * Math.sqrt(Math.max(0, 1 - (v * v) / 2));
      const dy = v * Math.sqrt(Math.max(0, 1 - (u * u) / 2));
      const rk = r + (rt - r) * (k / nh);
      positions.push(round(x + dx * rk), round(y + dy * rk), round(z + (k / nh) * h));
    }
    return idx;
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      // Bottom cap (-Z outward)
      faces.push([vertex(i, j, 0), vertex(i, j + 1, 0), vertex(i + 1, j + 1, 0), vertex(i + 1, j, 0)]);
      if (rt > 0) {
        // Top cap (+Z outward)
        faces.push([vertex(i, j, nh), vertex(i + 1, j, nh), vertex(i + 1, j + 1, nh), vertex(i, j + 1, nh)]);
      }
    }
  }
  const quadTop = rt > 0 ? nh : nh - 1;
  for (let k = 0; k < quadTop; k++) {
    for (let i = 0; i < n; i++) {
      faces.push([vertex(i, 0, k), vertex(i + 1, 0, k), vertex(i + 1, 0, k + 1), vertex(i, 0, k + 1)]);
      faces.push([vertex(i + 1, n, k), vertex(i, n, k), vertex(i, n, k + 1), vertex(i + 1, n, k + 1)]);
    }
    for (let j = 0; j < n; j++) {
      faces.push([vertex(n, j, k), vertex(n, j + 1, k), vertex(n, j + 1, k + 1), vertex(n, j, k + 1)]);
      faces.push([vertex(0, j + 1, k), vertex(0, j, k), vertex(0, j, k + 1), vertex(0, j + 1, k + 1)]);
    }
  }
  if (rt === 0) {
    const apex = positions.length / 3;
    positions.push(round(x), round(y), round(z + h));
    const last = nh - 1;
    for (let i = 0; i < n; i++) {
      faces.push([vertex(i, 0, last), vertex(i + 1, 0, last), apex]);
      faces.push([vertex(i + 1, n, last), vertex(i, n, last), apex]);
    }
    for (let j = 0; j < n; j++) {
      faces.push([vertex(n, j, last), vertex(n, j + 1, last), apex]);
      faces.push([vertex(0, j + 1, last), vertex(0, j, last), apex]);
    }
  }
  if (!sharpEnds) return { positions, faces };
  const creases: [number, number][] = [];
  const edge = (a: number, b: number) => creases.push(a < b ? [a, b] : [b, a]);
  const rings = rt > 0 ? [0, nh] : [0];
  for (const k of rings) {
    for (let i = 0; i < n; i++) {
      edge(vertex(i, 0, k), vertex(i + 1, 0, k));
      edge(vertex(i, n, k), vertex(i + 1, n, k));
    }
    for (let j = 0; j < n; j++) {
      edge(vertex(0, j, k), vertex(0, j + 1, k));
      edge(vertex(n, j, k), vertex(n, j + 1, k));
    }
  }
  return { positions, faces, creases };
}
export const circleLoop = (cx: number, cy: number, r: number): LoopSegment[] => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];

export const n = (v: Values, ...keys: string[]) => keys.map(k => Number(v[k]));
/** A puck at (x, y, z) that slides the shape on its plane (its X and Y values). */
export const puck = (at: V3): HandleSpec => ({ key: 'x', at, dir: [1, 0, 0], pair: { key: 'y', dir: [0, 1, 0] } });
export const arrow = (key: string, at: V3, dir: V3, extra: Partial<HandleSpec> = {}): HandleSpec => ({ key, at, dir, min: 0.5, step: 0.5, ...extra });
export const X: V3 = [1, 0, 0], Y: V3 = [0, 1, 0], Z: V3 = [0, 0, 1];
/**
 * Spring steel's shear modulus G, MPa: an estimate (a commonly used round figure, no source read), prefilled by the
 * Spring command and flagged as such on the node (the owner, R12c: "스프링 G는 추정값으로 표시해").
 */
export const STEEL_G_ESTIMATE_MPA = 79300;
/** Spring steel's Young's modulus E, MPa, for a torsion spring's rate: an estimate likewise (no source read), flagged. */
export const STEEL_E_ESTIMATE_MPA = 206000;

/** The cam's laws in its form (R12c.6a, D160). */
export const LAW_OPTIONS: { value: CamLawName; label: string }[] = [{ value: 'cycloidal', label: 'Cycloidal' }, { value: 'polynomial-345', label: '3-4-5 polynomial' }, { value: 'modified-trapezoid', label: 'Modified trapezoid' }, { value: 'harmonic', label: 'Harmonic' }];
/** The one selected body when it is a spur gear as made (not built on further): its node and index. */
/** The Internal gear command's default x2 (D132): unshifted, a ring's tip corners cut a rack-cut pinion's fillet at no backlash. */
export const RING_SHIFT = 0.5;
export function gearPicked(ctx: Ctx): { node: Extract<ModelNode, { kind: 'gear' }>; index: number } | null {
  const p = pickedGearNode(ctx);
  return p && p.node.kind === 'gear' ? { node: p.node, index: p.index } : null;
}
/** The one gear, internal gear or bevel gear (as made) the selection picks (R12b.2a: a pinion meshes inside a ring; R12b.3: a bevel gear's mate). */
export function pickedGearNode(ctx: Ctx): { node: Extract<ModelNode, { kind: 'gear' | 'internal-gear' | 'bevel-gear' }>; index: number } | null {
  const picked = new Set<number>(ctx.selection.bodies); ctx.selection.faces.forEach(f => picked.add(f.body)); ctx.selection.edges.forEach(e => picked.add(e.body));
  if (picked.size !== 1) return null;
  const body = ctx.bodies[[...picked][0]], ref = body?.ref, node = ref ? ctx.doc.nodes[ref.node] : undefined;
  return (node?.kind === 'gear' || node?.kind === 'internal-gear' || node?.kind === 'bevel-gear') && ref!.side === 'solid' ? { node, index: ref!.node } : null;
}
export const bevelPicked = (ctx: Ctx) => { const p = pickedGearNode(ctx); return p && p.node.kind === 'bevel-gear' ? { node: p.node, index: p.index } : null; };

/** Placed with its centre (axis) at the pointer. */
export const centred = (v: Values, [x, y, z]: [number, number, number]): Values => ({ ...v, x, y, z });

const HAND_RL_OPTIONS = [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }] as const;
const HAND_LR_OPTIONS = [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] as const;
const SHARP_ENDS_OPTIONS = [{ value: 'no', label: 'Smooth' }, { value: 'yes', label: 'Creased rims' }] as const;
const PIPE_FLANGE_STYLE_OPTIONS = [
  { value: 'slip-on', label: 'Slip-on collar' },
  { value: 'weld-neck', label: 'Weld-neck tapered' },
  { value: 'blind', label: 'Blind cover' },
] as const;
export const PIPE_FLANGE_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: PIPE_FLANGE_STYLE_OPTIONS },
  { key: 'outerDiameter', label: 'Flange OD', kind: 'mm', min: 20 },
  { key: 'flangeThickness', label: 'Flange thickness', kind: 'mm', min: 2 },
  { key: 'boreDiameter', label: 'Bore Ø', kind: 'mm', min: 4, when: v => v.style !== 'blind' },
  { key: 'boltCircleDiameter', label: 'Bolt circle (PCD)', kind: 'mm', min: 10 },
  { key: 'boltCount', label: 'Bolt count', kind: 'count', min: 3, max: 16 },
  { key: 'boltHoleDiameter', label: 'Bolt hole Ø', kind: 'mm', min: 2 },
  { key: 'raisedFaceDiameter', label: 'Raised face Ø', kind: 'mm', min: 0 },
  { key: 'raisedFaceHeight', label: 'Raised face height', kind: 'mm', min: 0, step: 0.5 },
  { key: 'hubDiameter', label: 'Hub base Ø', kind: 'mm', min: 8, when: v => v.style !== 'blind' },
  { key: 'hubHeight', label: 'Hub height', kind: 'mm', min: 2, when: v => v.style !== 'blind' },
  { key: 'neckDiameter', label: 'Weld-neck top Ø', kind: 'mm', min: 8, when: v => v.style === 'weld-neck' },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
const LOBED_KNOB_POCKET_OPTIONS = [
  { value: 'top', label: 'Top hex-nut pocket' },
  { value: 'bottom', label: 'Bottom hex-nut pocket' },
  { value: 'none', label: 'None (plain bore)' },
] as const;
export const LOBED_KNOB_FIELDS: readonly Field[] = [
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 16 },
  { key: 'gripHeight', label: 'Grip height', kind: 'mm', min: 4 },
  { key: 'lobeCount', label: 'Lobes', kind: 'count', min: 3, max: 8 },
  { key: 'scallopRadius', label: 'Scallop radius', kind: 'mm', min: 2, step: 0.5 },
  { key: 'scallopDepth', label: 'Scallop depth', kind: 'mm', min: 0.5, step: 0.5 },
  { key: 'hubDiameter', label: 'Hub Ø', kind: 'mm', min: 6, when: v => Number(v.hubHeight ?? 0) > 0 },
  { key: 'hubHeight', label: 'Hub height (0 = flat)', kind: 'mm', min: 0 },
  { key: 'boreDiameter', label: 'Shaft bore Ø (0 = solid)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'boreDepth', label: 'Bore depth (0 = through)', kind: 'mm', min: 0, when: v => Number(v.boreDiameter ?? 0) > 0 },
  { key: 'pocketSide', label: 'Hex pocket', kind: 'choice', options: LOBED_KNOB_POCKET_OPTIONS },
  { key: 'hexAcrossFlats', label: 'Hex across flats', kind: 'mm', min: 3, step: 0.2, when: v => v.pocketSide !== 'none' },
  { key: 'hexDepth', label: 'Hex pocket depth', kind: 'mm', min: 1, step: 0.5, when: v => v.pocketSide !== 'none' },
  { key: 'topChamfer', label: 'Top chamfer', kind: 'mm', min: 0, step: 0.5 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
const RATCHET_HAND_OPTIONS = [
  { value: 'ccw', label: 'CCW (standard)' },
  { value: 'cw', label: 'CW (reversed)' },
] as const;
export const RATCHET_WHEEL_FIELDS: readonly Field[] = [
  { key: 'hand', label: 'Drive hand', kind: 'choice', options: RATCHET_HAND_OPTIONS },
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 16 },
  { key: 'toothCount', label: 'Teeth', kind: 'count', min: 6, max: 60 },
  { key: 'toothDepth', label: 'Tooth depth', kind: 'mm', min: 0.8, step: 0.5 },
  { key: 'thickness', label: 'Wheel thickness', kind: 'mm', min: 1.5 },
  { key: 'tipLand', label: 'Tip land', kind: 'mm', min: 0, step: 0.5 },
  { key: 'rakeAngle', label: 'Catch rake', kind: 'deg', min: -15, max: 35, step: 1 },
  { key: 'hubDiameter', label: 'Hub Ø', kind: 'mm', min: 6, when: v => Number(v.hubHeight) > 0 },
  { key: 'hubHeight', label: 'Hub height (0: flat)', kind: 'mm', min: 0 },
  { key: 'boreDiameter', label: 'Bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'keywayWidth', label: 'Keyway width', kind: 'mm', min: 0, step: 0.5, when: v => Number(v.boreDiameter) > 0 },
  { key: 'keywayDepth', label: 'Keyway depth', kind: 'mm', min: 0, step: 0.2, when: v => Number(v.boreDiameter) > 0 && Number(v.keywayWidth) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const GENEVA_WHEEL_FIELDS: readonly Field[] = [
  { key: 'slotCount', label: 'Slots (stations)', kind: 'count', min: 3, max: 12 },
  { key: 'centerDistance', label: 'Center distance', kind: 'mm', min: 24 },
  { key: 'pinDiameter', label: 'Drive pin Ø', kind: 'mm', min: 2, step: 0.5 },
  { key: 'slotClearance', label: 'Slot clearance', kind: 'mm', min: 0, step: 0.1 },
  { key: 'thickness', label: 'Wheel thickness', kind: 'mm', min: 1.5 },
  { key: 'lockingRadius', label: 'Locking R (0: auto)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'hubDiameter', label: 'Hub Ø', kind: 'mm', min: 6, when: v => Number(v.hubHeight) > 0 },
  { key: 'hubHeight', label: 'Hub height (0: flat)', kind: 'mm', min: 0 },
  { key: 'boreDiameter', label: 'Bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'keywayWidth', label: 'Keyway width', kind: 'mm', min: 0, step: 0.5, when: v => Number(v.boreDiameter) > 0 },
  { key: 'keywayDepth', label: 'Keyway depth', kind: 'mm', min: 0, step: 0.2, when: v => Number(v.boreDiameter) > 0 && Number(v.keywayWidth) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const HANDWHEEL_FIELDS: readonly Field[] = [
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 40 },
  { key: 'rimDiameter', label: 'Rim section Ø', kind: 'mm', min: 6 },
  { key: 'spokeCount', label: 'Spokes', kind: 'count', min: 2, max: 6 },
  { key: 'spokeWidth', label: 'Spoke width', kind: 'mm', min: 4 },
  { key: 'spokeThickness', label: 'Spoke thickness', kind: 'mm', min: 3 },
  { key: 'hubDiameter', label: 'Hub Ø', kind: 'mm', min: 12 },
  { key: 'hubHeight', label: 'Hub height', kind: 'mm', min: 8 },
  { key: 'boreDiameter', label: 'Bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'keywayWidth', label: 'Keyway width', kind: 'mm', min: 0, step: 0.5, when: v => Number(v.boreDiameter ?? 0) > 0 },
  { key: 'keywayDepth', label: 'Keyway depth', kind: 'mm', min: 0, step: 0.2, when: v => Number(v.boreDiameter ?? 0) > 0 && Number(v.keywayWidth ?? 0) > 0 },
  { key: 'handleHeight', label: 'Handle height (0: none)', kind: 'mm', min: 0 },
  { key: 'handleDiameter', label: 'Handle grip Ø', kind: 'mm', min: 6, when: v => Number(v.handleHeight ?? 0) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
const EYE_BOLT_STYLE_OPTIONS = [
  { value: 'bolt', label: 'DIN 580 Eye Bolt (stud)' },
  { value: 'nut', label: 'DIN 582 Eye Nut (bored)' },
] as const;
export const EYE_BOLT_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: EYE_BOLT_STYLE_OPTIONS },
  { key: 'eyeInnerDiameter', label: 'Eye inner Ø', kind: 'mm', min: 8 },
  { key: 'ringDiameter', label: 'Ring thickness', kind: 'mm', min: 4, step: 0.5 },
  { key: 'shoulderDiameter', label: 'Shoulder Ø', kind: 'mm', min: 10 },
  { key: 'shoulderHeight', label: 'Shoulder height', kind: 'mm', min: 4 },
  { key: 'shankDiameter', label: 'Shank Ø', kind: 'mm', min: 3, when: v => v.style !== 'nut' },
  { key: 'shankLength', label: 'Shank length', kind: 'mm', min: 4, when: v => v.style !== 'nut' },
  { key: 'boreDiameter', label: 'Base bore Ø', kind: 'mm', min: 3, when: v => v.style === 'nut' },
  { key: 'boreDepth', label: 'Bore depth', kind: 'mm', min: 3, when: v => v.style === 'nut' },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
const SHAFT_COLLAR_STYLE_OPTIONS = [
  { value: 'split-clamp', label: 'Split clamping collar' },
  { value: 'set-screw', label: 'DIN 705 set-screw collar' },
] as const;
export const SHAFT_COLLAR_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: SHAFT_COLLAR_STYLE_OPTIONS },
  { key: 'boreDiameter', label: 'Bore Ø', kind: 'mm', min: 3 },
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 8 },
  { key: 'width', label: 'Width', kind: 'mm', min: 4 },
  { key: 'chamfer', label: 'End chamfer', kind: 'mm', min: 0, step: 0.2 },
  { key: 'screwDiameter', label: 'Screw Ø', kind: 'mm', min: 2, step: 0.5 },
  { key: 'screwCount', label: 'Set screws (1–2)', kind: 'count', min: 1, max: 2, when: v => v.style === 'set-screw' },
  { key: 'slitWidth', label: 'Clamp slit width', kind: 'mm', min: 0.8, step: 0.2, when: v => v.style !== 'set-screw' },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const BELLCRANK_FIELDS: readonly Field[] = [
  { key: 'armAngle', label: 'Arm angle', kind: 'deg', min: 60, max: 180, step: 15 },
  { key: 'arm1Length', label: 'Arm 1 length', kind: 'mm', min: 16 },
  { key: 'arm2Length', label: 'Arm 2 length', kind: 'mm', min: 16 },
  { key: 'thickness', label: 'Plate thickness', kind: 'mm', min: 2 },
  { key: 'pivotOuterDiameter', label: 'Pivot outer Ø', kind: 'mm', min: 10 },
  { key: 'pivotBoreDiameter', label: 'Pivot bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'endOuterDiameter', label: 'End boss Ø', kind: 'mm', min: 6 },
  { key: 'endBoreDiameter', label: 'End pin Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'hubHeight', label: 'Pivot hub height (0: flat)', kind: 'mm', min: 0 },
  { key: 'slotLength', label: 'Adjust slot length (0: solid)', kind: 'mm', min: 0 },
  { key: 'slotWidth', label: 'Adjust slot width', kind: 'mm', min: 2, step: 0.5, when: v => Number(v.slotLength ?? 0) > 0 },
  { key: 'keywayWidth', label: 'Keyway width', kind: 'mm', min: 0, step: 0.5, when: v => Number(v.pivotBoreDiameter ?? 0) > 0 },
  { key: 'keywayDepth', label: 'Keyway depth', kind: 'mm', min: 0, step: 0.2, when: v => Number(v.pivotBoreDiameter ?? 0) > 0 && Number(v.keywayWidth ?? 0) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
const T_SLOT_NUT_STYLE_OPTIONS = [
  { value: 'din-508', label: 'DIN 508 (machined)' },
  { value: 'extrusion', label: 'Extrusion (2020/4040)' },
] as const;
export const T_SLOT_NUT_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: T_SLOT_NUT_STYLE_OPTIONS },
  { key: 'flangeWidth', label: 'Flange width', kind: 'mm', min: 8 },
  { key: 'flangeThickness', label: 'Flange thickness', kind: 'mm', min: 2 },
  { key: 'neckWidth', label: 'Neck width', kind: 'mm', min: 4 },
  { key: 'neckHeight', label: 'Neck height', kind: 'mm', min: 1.5 },
  { key: 'length', label: 'Length', kind: 'mm', min: 8 },
  { key: 'boreDiameter', label: 'Bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'boreDepth', label: 'Bore depth (0: thru)', kind: 'mm', min: 0, when: v => Number(v.boreDiameter ?? 0) > 0 },
  { key: 'neckBevel', label: 'Top neck bevel', kind: 'mm', min: 0, step: 0.2 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const T_SLOT_NUT_DEFAULTS_BASE = {
  style: 'din-508',
  flangeWidth: 28,
  flangeThickness: 8,
  neckWidth: 14,
  neckHeight: 6,
  length: 28,
  boreDiameter: 8.5,
  boreDepth: 0,
  neckBevel: 1.2,
  rotation: 0,
} as const;
export const CLEVIS_FORK_FIELDS: readonly Field[] = [
  { key: 'forkLength', label: 'Fork length', kind: 'mm', min: 16 },
  { key: 'forkWidth', label: 'Fork width', kind: 'mm', min: 8 },
  { key: 'forkHeight', label: 'Fork height', kind: 'mm', min: 8 },
  { key: 'slotWidth', label: 'Tang slot width', kind: 'mm', min: 3 },
  { key: 'slotDepth', label: 'Tang slot depth', kind: 'mm', min: 8 },
  { key: 'pinBoreDiameter', label: 'Pin bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'shankLength', label: 'Shank length (0: weld-on)', kind: 'mm', min: 0 },
  { key: 'shankDiameter', label: 'Shank Ø', kind: 'mm', min: 6, when: v => Number(v.shankLength ?? 16) > 0 },
  { key: 'rodBoreDiameter', label: 'Rod bore Ø (0: solid stud)', kind: 'mm', min: 0, when: v => Number(v.shankLength ?? 16) > 0 },
  { key: 'rodBoreDepth', label: 'Rod bore depth', kind: 'mm', min: 3, when: v => Number(v.shankLength ?? 16) > 0 && Number(v.rodBoreDiameter ?? 10) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const CLEVIS_FORK_DEFAULTS_BASE: Readonly<Record<string, number>> = {
  forkLength: 36,
  forkWidth: 20,
  forkHeight: 20,
  slotWidth: 10,
  slotDepth: 22,
  pinBoreDiameter: 10,
  shankDiameter: 18,
  shankLength: 16,
  rodBoreDiameter: 10,
  rodBoreDepth: 14,
  rotation: 0,
};
const TURNBUCKLE_STYLE_OPTIONS = [
  { value: 'open-body', label: 'Open-body frame' },
  { value: 'hex-body', label: 'Hex-body sleeve' },
] as const;
export const TURNBUCKLE_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: TURNBUCKLE_STYLE_OPTIONS },
  { key: 'bodyLength', label: 'Body length', kind: 'mm', min: 32 },
  { key: 'bodyWidth', label: 'Width / hex AF', kind: 'mm', min: 10 },
  { key: 'bodyHeight', label: 'Frame thickness', kind: 'mm', min: 6, when: v => v.style !== 'hex-body' },
  { key: 'windowLength', label: 'Window length', kind: 'mm', min: 10, when: v => v.style !== 'hex-body' },
  { key: 'windowWidth', label: 'Window / cross-hole Ø', kind: 'mm', min: 0 },
  { key: 'bossLength', label: 'End boss length (0: flat)', kind: 'mm', min: 0, when: v => v.style !== 'hex-body' },
  { key: 'bossDiameter', label: 'End boss Ø', kind: 'mm', min: 8, when: v => v.style !== 'hex-body' && Number(v.bossLength ?? 16) > 0 },
  { key: 'boreDiameter', label: 'Axial bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const TURNBUCKLE_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
  style: 'open-body',
  bodyLength: 84,
  bodyWidth: 26,
  bodyHeight: 14,
  windowLength: 44,
  windowWidth: 14,
  bossDiameter: 18,
  bossLength: 16,
  boreDiameter: 10,
  rotation: 0,
};
export const JAW_COUPLING_FIELDS: readonly Field[] = [
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 18 },
  { key: 'hubLength', label: 'Hub length', kind: 'mm', min: 6 },
  { key: 'jawHeight', label: 'Jaw height', kind: 'mm', min: 4 },
  { key: 'jawCount', label: 'Jaw count (2–6)', kind: 'count', min: 2, max: 6 },
  { key: 'jawInnerDiameter', label: 'Spider pocket Ø', kind: 'mm', min: 6 },
  { key: 'jawFillRatio', label: 'Jaw fill ratio', kind: 'number', min: 0.25, max: 0.65, step: 0.02 },
  { key: 'boreDiameter', label: 'Shaft bore Ø (0: solid)', kind: 'mm', min: 0 },
  { key: 'keywayWidth', label: 'Keyway width', kind: 'mm', min: 0, step: 0.5, when: v => Number(v.boreDiameter ?? 0) > 0 },
  { key: 'keywayDepth', label: 'Keyway depth', kind: 'mm', min: 0, step: 0.2, when: v => Number(v.boreDiameter ?? 0) > 0 && Number(v.keywayWidth ?? 0) > 0 },
  { key: 'setScrewDiameter', label: 'Set-screw Ø (0: none)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const JAW_COUPLING_DEFAULTS_BASE: Readonly<Record<string, number>> = {
  outerDiameter: 40,
  hubLength: 18,
  jawHeight: 14,
  jawCount: 3,
  jawInnerDiameter: 22,
  jawFillRatio: 0.44,
  boreDiameter: 12,
  keywayWidth: 4,
  keywayDepth: 1.8,
  setScrewDiameter: 5,
  rotation: 0,
};

export const PILLOW_BLOCK_FIELDS: readonly Field[] = [
  { key: 'boreDiameter', label: 'Bearing bore Ø', kind: 'mm', min: 6 },
  { key: 'housingOuterDiameter', label: 'Housing outer Ø', kind: 'mm', min: 14 },
  { key: 'centerHeight', label: 'Shaft center height', kind: 'mm', min: 12 },
  { key: 'housingWidth', label: 'Housing width', kind: 'mm', min: 8 },
  { key: 'baseLength', label: 'Base length', kind: 'mm', min: 30 },
  { key: 'baseWidth', label: 'Base width', kind: 'mm', min: 8 },
  { key: 'baseThickness', label: 'Base thickness', kind: 'mm', min: 4 },
  { key: 'boltHoleDiameter', label: 'Bolt hole Ø (0: none)', kind: 'mm', min: 0 },
  { key: 'boltSpacing', label: 'Bolt spacing', kind: 'mm', min: 20, when: v => Number(v.boltHoleDiameter ?? 10) > 0 },
  { key: 'boltSlotLength', label: 'Bolt slot travel (0: round)', kind: 'mm', min: 0, when: v => Number(v.boltHoleDiameter ?? 10) > 0 },
  { key: 'greaseBossHeight', label: 'Grease boss height (0: none)', kind: 'mm', min: 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const PILLOW_BLOCK_DEFAULTS_BASE: Readonly<Record<string, number>> = {
  boreDiameter: 20,
  housingOuterDiameter: 48,
  centerHeight: 33,
  housingWidth: 30,
  baseLength: 116,
  baseWidth: 38,
  baseThickness: 14,
  boltSpacing: 90,
  boltHoleDiameter: 10,
  boltSlotLength: 6,
  greaseBossHeight: 5,
  rotation: 0,
};

const CORNER_BRACKET_GUSSET_OPTIONS = [
  { value: 'twin-side', label: 'Twin side ribs' },
  { value: 'center', label: 'Center rib' },
  { value: 'none', label: 'No gusset (L-plate)' },
] as const;
const CORNER_BRACKET_HOLES_OPTIONS = [
  { value: '1', label: '1 per leg' },
  { value: '2', label: '2 per leg' },
] as const;
export const CORNER_BRACKET_FIELDS: readonly Field[] = [
  { key: 'gussetStyle', label: 'Gusset style', kind: 'choice', options: CORNER_BRACKET_GUSSET_OPTIONS },
  { key: 'legLength', label: 'Bottom leg length', kind: 'mm', min: 18 },
  { key: 'legHeight', label: 'Vertical leg height', kind: 'mm', min: 18 },
  { key: 'width', label: 'Bracket width', kind: 'mm', min: 12 },
  { key: 'wallThickness', label: 'Wall thickness', kind: 'mm', min: 2.5 },
  { key: 'gussetThickness', label: 'Gusset rib thickness', kind: 'mm', min: 2, when: v => v.gussetStyle !== 'none' },
  { key: 'boltDiameter', label: 'Bolt hole Ø (0: none)', kind: 'mm', min: 0 },
  { key: 'slotLength', label: 'Slot travel (0: round)', kind: 'mm', min: 0, when: v => Number(v.boltDiameter ?? 8.5) > 0 },
  { key: 'holesPerLeg', label: 'Holes per leg', kind: 'choice', options: CORNER_BRACKET_HOLES_OPTIONS, when: v => Number(v.boltDiameter ?? 8.5) > 0 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const CORNER_BRACKET_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
  gussetStyle: 'twin-side',
  legLength: 40,
  legHeight: 40,
  width: 36,
  wallThickness: 6,
  gussetThickness: 5,
  boltDiameter: 8.5,
  slotLength: 6,
  holesPerLeg: '1',
  rotation: 0,
};

export const WING_NUT_FIELDS: readonly Field[] = [
  { key: 'boreDiameter', label: 'Bore Ø (0: solid)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'boreDepth', label: 'Bore depth (0: thru)', kind: 'mm', min: 0, step: 1, when: v => Number(v.boreDiameter ?? 0) > 0 },
  { key: 'hubDiameter', label: 'Hub Ø', kind: 'mm', min: 6 },
  { key: 'hubHeight', label: 'Hub height', kind: 'mm', min: 4 },
  { key: 'flangeHeight', label: 'Washer flange height (0: none)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'flangeDiameter', label: 'Washer flange Ø', kind: 'mm', min: 8, when: v => Number(v.flangeHeight ?? 0) > 0 },
  { key: 'wingSpan', label: 'Wing span', kind: 'mm', min: 16 },
  { key: 'wingHeight', label: 'Wing height', kind: 'mm', min: 6 },
  { key: 'wingThickness', label: 'Wing thickness', kind: 'mm', min: 1.5, step: 0.5 },
  { key: 'wingTipRadius', label: 'Wing tip radius', kind: 'mm', min: 1.5, step: 0.5 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const WING_NUT_DEFAULTS_BASE: Readonly<Record<string, number>> = {
  boreDiameter: 8,
  boreDepth: 0,
  hubDiameter: 18,
  hubHeight: 14,
  flangeDiameter: 22,
  flangeHeight: 2.5,
  wingSpan: 42,
  wingHeight: 22,
  wingThickness: 5,
  wingTipRadius: 6.5,
  rotation: 0,
};
const ROD_END_STYLE_OPTIONS = [
  { value: 'male', label: 'Male threaded stud' },
  { value: 'female', label: 'Female tapped barrel' },
] as const;
export const ROD_END_FIELDS: readonly Field[] = [
  { key: 'shankStyle', label: 'Shank style', kind: 'choice', options: ROD_END_STYLE_OPTIONS },
  { key: 'boreDiameter', label: 'Eye bore Ø', kind: 'mm', min: 3, step: 0.5 },
  { key: 'ballWidth', label: 'Ball width', kind: 'mm', min: 4, step: 0.5 },
  { key: 'headDiameter', label: 'Eye outer Ø', kind: 'mm', min: 10 },
  { key: 'headThickness', label: 'Eye thickness', kind: 'mm', min: 4, step: 0.5 },
  { key: 'centerToEnd', label: 'Center to end', kind: 'mm', min: 18 },
  { key: 'shankDiameter', label: 'Shank Ø', kind: 'mm', min: 4, step: 0.5 },
  { key: 'shankBoreDiameter', label: 'Female bore Ø', kind: 'mm', min: 3, step: 0.5, when: v => v.shankStyle === 'female' },
  { key: 'shankBoreDepth', label: 'Female bore depth', kind: 'mm', min: 4, when: v => v.shankStyle === 'female' },
  { key: 'wrenchFlat', label: 'Hex wrench flat (0: none)', kind: 'mm', min: 0, step: 1 },
  { key: 'rotation', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  ...at,
];
export const ROD_END_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
  shankStyle: 'male',
  boreDiameter: 8,
  ballWidth: 12,
  headDiameter: 22,
  headThickness: 9,
  centerToEnd: 42,
  shankDiameter: 8,
  shankBoreDiameter: 8,
  shankBoreDepth: 16,
  wrenchFlat: 12,
  rotation: 0,
};

export const SPHERE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 0.5 }, ...at];
export const CONE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Base radius', kind: 'mm', min: 0.5 }, { key: 'rt', label: 'Top radius', kind: 'mm', min: 0 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, ...at];
export const TORUS_FIELDS: readonly Field[] = [{ key: 'R', label: 'Ring radius', kind: 'mm', min: 1 }, { key: 'r', label: 'Tube radius', kind: 'mm', min: 0.5 }, ...at];
export const GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 6, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'pa', label: 'Pressure angle α', kind: 'deg', min: 12, max: 35 }, { key: 'shift', label: 'Profile shift x', kind: 'number', min: -0.5, max: 1, step: 0.05 },
  { key: 'helix', label: 'Helix angle β', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS, when: v => Number(v.helix) > 0 },
  { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
export const INTERNAL_GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 8, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'rim', label: 'Rim Ø', kind: 'mm', min: 1 }, { key: 'pa', label: 'Pressure angle α', kind: 'deg', min: 12, max: 35 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, { key: 'shift', label: 'Profile shift x (default 0.5: clears rack-cut pinions, D132)', kind: 'number', min: -0.5, max: 0.75, step: 0.05 },
  { key: 'helix', label: 'Helix angle β', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS, when: v => Number(v.helix) > 0 },
  // (R12b.2b, D133: the cutter that cuts its root — the shop's; 24 teeth an estimate. 0: the schematic root. A helical ring's root is schematic.)
  { key: 'cutter', label: 'Cutter teeth (estimate: the shop\'s; 0 schematic)', kind: 'count', min: 0, max: 196, when: v => !(Number(v.helix) > 0) }, ...at,
];
export const BEVEL_GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module (heel)', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 5, max: 200 }, { key: 'mate', label: 'Mate\'s teeth', kind: 'count', min: 5, max: 200 }, { key: 'sigma', label: 'Shaft angle Σ', kind: 'deg', min: 1, max: 179 },
  { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'pa', label: 'Pressure angle α', kind: 'deg', min: 12, max: 35 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 },
  // (R12b.4, D135: a spiral one, the ideal conjugate; its cutter radius the shop's — 0 takes the mean cone distance, an estimate.)
  { key: 'spiral', label: 'Spiral angle β (0 straight; above 0: an ideal model)', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_LR_OPTIONS, when: v => Number(v.spiral) > 0 },
  { key: 'rc', label: 'Cutter radius (0: the mean cone distance, an estimate)', kind: 'mm', min: 0, when: v => Number(v.spiral) > 0 }, ...at,
];
export const WORM_PAIR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Axial module', kind: 'mm', min: 0.2 }, { key: 'starts', label: 'Starts', kind: 'count', min: 1, max: 4 }, { key: 'd1', label: 'Worm reference Ø', kind: 'mm', min: 1 },
  { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS },
  // (R12b.6, D137: the wheel cylindrical — a helical gear — or throated, enveloping its worm, which is then ZA.)
  { key: 'wheel', label: 'Wheel', kind: 'choice', options: [{ value: 'cylindrical', label: 'Cylindrical (helical gear)' }, { value: 'throated', label: 'Throated (enveloping; ZA worm)' }] },
  { key: 'form', label: 'Worm form', kind: 'choice', options: [{ value: 'ZI', label: 'ZI (involute helicoid)' }, { value: 'ZA', label: 'ZA (straight axial sides)' }], when: v => v.wheel !== 'throated' },
  { key: 'z2', label: 'Wheel teeth', kind: 'count', min: 10, max: 200 }, { key: 'b', label: 'Wheel face width', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Wheel bore', kind: 'mm', min: 0 }, { key: 'wbore', label: 'Worm bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
export const WORM_WHEEL_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Axial module', kind: 'mm', min: 0.2 }, { key: 'starts', label: 'Mating worm starts', kind: 'count', min: 1, max: 4 }, { key: 'd1', label: 'Mating worm Ø', kind: 'mm', min: 1 },
  { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS },
  { key: 'z2', label: 'Teeth', kind: 'count', min: 10, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
export const SPRING_FIELDS: readonly Field[] = [
  { key: 'type', label: 'Type', kind: 'choice', options: [{ value: 'compression', label: 'Compression' }, { value: 'extension', label: 'Extension' }, { value: 'torsion', label: 'Torsion' }] },
  { key: 'd', label: 'Wire Ø', kind: 'mm', min: 0.1 }, { key: 'D', label: 'Mean coil Ø', kind: 'mm', min: 0.5 }, { key: 'n', label: 'Active coils', kind: 'number', min: 0.5, step: 0.25 },
  { key: 'p', label: 'Pitch', kind: 'mm', min: 0.1, when: v => v.type === 'compression' }, { key: 'pw', label: 'Pitch (0: close-wound)', kind: 'mm', min: 0, when: v => v.type !== 'compression' },
  { key: 'ends', label: 'Ends', kind: 'choice', options: [{ value: 'closed-ground', label: 'Closed and ground' }, { value: 'closed', label: 'Closed' }, { value: 'open', label: 'Open' }], when: v => v.type === 'compression' },
  { key: 'hooks', label: 'Hooks', kind: 'choice', options: [{ value: 'machine-loop', label: 'Machine loops' }, { value: 'crossover', label: 'Crossover' }], when: v => v.type === 'extension' },
  { key: 'Fi', label: 'Initial tension (N, yours)', kind: 'number', min: 0, when: v => v.type === 'extension' },
  { key: 'L0', label: 'Start leg', kind: 'mm', min: 0.1, when: v => v.type === 'torsion' }, { key: 'L1', label: 'End leg', kind: 'mm', min: 0.1, when: v => v.type === 'torsion' },
  { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS },
  { key: 'G', label: 'Shear modulus G (MPa)', kind: 'number', min: 0, when: v => v.type !== 'torsion' }, { key: 'E', label: 'Young\'s modulus E (MPa)', kind: 'number', min: 0, when: v => v.type === 'torsion' },
  { key: 'F', label: 'Working load (N)', kind: 'number', min: 0, when: v => v.type !== 'torsion' }, { key: 'M', label: 'Working moment (N·mm)', kind: 'number', min: 0, when: v => v.type === 'torsion' }, ...at,
];
export const CAM_FIELDS: readonly Field[] = [
  { key: 'follower', label: 'Follower', kind: 'choice', options: [{ value: 'roller', label: 'Roller' }, { value: 'flat', label: 'Flat face' }] },
  { key: 'motion', label: 'Motion', kind: 'choice', options: [{ value: 'translating', label: 'Translating' }, { value: 'oscillating', label: 'Oscillating' }] },
  { key: 'rb', label: 'Base circle radius', kind: 'mm', min: 1 }, { key: 'rr', label: 'Roller radius', kind: 'mm', min: 0.5, when: v => v.follower !== 'flat' },
  { key: 'e', label: 'Offset', kind: 'mm', when: v => v.motion !== 'oscillating' }, { key: 'a', label: 'Pivot distance', kind: 'mm', min: 1, when: v => v.motion === 'oscillating' },
  { key: 'l', label: 'Arm length', kind: 'mm', min: 1, when: v => v.motion === 'oscillating' && v.follower !== 'flat' }, { key: 'c', label: 'Face offset from the pivot', kind: 'mm', when: v => v.motion === 'oscillating' && v.follower === 'flat' },
  { key: 'h', label: 'Lift (mm; swing ° when oscillating)', kind: 'number', min: 0.1 },
  { key: 'br', label: 'Rise angle', kind: 'deg', min: 1, max: 359 }, { key: 'lr', label: 'Rise law', kind: 'choice', options: LAW_OPTIONS },
  { key: 'd1', label: 'Dwell after the rise', kind: 'deg', min: 0, max: 358 },
  { key: 'bf', label: 'Return angle', kind: 'deg', min: 1, max: 359 }, { key: 'lf', label: 'Return law', kind: 'choice', options: LAW_OPTIONS },
  { key: 't', label: 'Thickness', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Bore Ø (0: none)', kind: 'mm', min: 0 }, ...at,
];
export const BEVEL_MESH_FIELDS: readonly Field[] = [{ key: 'dir', label: 'Direction', kind: 'deg' }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }];
export const SPUR_MESH_FIELDS: readonly Field[] = [{ key: 'teeth', label: 'Teeth', kind: 'count', min: 6, max: 200 }, { key: 'dir', label: 'Direction', kind: 'deg' }, { key: 'shift', label: 'Profile shift x', kind: 'number', min: -0.5, max: 1, step: 0.05 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }];
export const MESHED_RACK_FIELDS: readonly Field[] = [{ key: 'teeth', label: 'Teeth', kind: 'count', min: 1, max: 500 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, { key: 'dir', label: 'Direction', kind: 'deg' }];
export const FREE_RACK_FIELDS: readonly Field[] = [{ key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 1, max: 500 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, { key: 'pa', label: 'Pressure angle α', kind: 'deg', min: 12, max: 35 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at];
export const SUBD_TORUS_FIELDS: readonly Field[] = [{ key: 'R', label: 'Ring radius', kind: 'mm', min: 1 }, { key: 'r', label: 'Tube radius', kind: 'mm', min: 0.5 }, { key: 'nu', label: 'Quads round', kind: 'count', min: 4, max: 64 }, { key: 'nv', label: 'Quads across', kind: 'count', min: 4, max: 32 }, ...at];
export const SUBD_TUBE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Outer radius', kind: 'mm', min: 1 }, { key: 'ri', label: 'Inner radius', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Length', kind: 'mm', min: 1 }, { key: 'nu', label: 'Quads round', kind: 'count', min: 6, max: 64 }, { key: 'nh', label: 'Quads along', kind: 'count', min: 1, max: 24 }, ...at];
export const SUBD_BOX_FIELDS: readonly Field[] = [{ key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 }, { key: 'n', label: 'Quads along a side', kind: 'count', min: 1, max: 12 }, ...at];
export const SUBD_SPHERE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 1 }, { key: 'n', label: 'Quads per face', kind: 'count', min: 1, max: 8 }, ...at];
export const SUBD_CYLINDER_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 1 },
  { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'n', label: 'Cap grid (n × n)', kind: 'count', min: 2, max: 8 },
  { key: 'nh', label: 'Quads along height', kind: 'count', min: 1, max: 16 },
  { key: 'creased', label: 'Sharp ends', kind: 'choice', options: SHARP_ENDS_OPTIONS },
  ...at,
];
export const SUBD_CONE_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Base radius', kind: 'mm', min: 1 },
  { key: 'rt', label: 'Top radius (0: point)', kind: 'mm', min: 0 },
  { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'n', label: 'Cap grid (n × n)', kind: 'count', min: 2, max: 8 },
  { key: 'nh', label: 'Rings along height', kind: 'count', min: 1, max: 16 },
  { key: 'creased', label: 'Sharp ends', kind: 'choice', options: SHARP_ENDS_OPTIONS },
  ...at,
];
export const SUBD_PLANE_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 },
  { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 },
  { key: 'nx', label: 'Quads along X', kind: 'count', min: 1, max: 24 },
  { key: 'ny', label: 'Quads along Y', kind: 'count', min: 1, max: 24 },
  ...at,
];
export const TUBE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Outer radius', kind: 'mm', min: 1 }, { key: 'ri', label: 'Inner radius', kind: 'mm', min: 0.1 }, { key: 'h', label: 'Length', kind: 'mm', min: 0.5 }, ...at];
export const WEDGE_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 },
  { key: 'x', label: 'At X', kind: 'mm' }, { key: 'y', label: 'At Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
export const PRISM_FIELDS: readonly Field[] = [{ key: 'n', label: 'Sides', kind: 'count', min: 3, max: 64 }, { key: 's', label: 'Across flats', kind: 'mm', min: 1 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, ...at];
export const COIL_FIELDS: readonly Field[] = [
  { key: 'section', label: 'Section', kind: 'choice', options: [{ value: 'circular', label: 'Circular' }, { value: 'square', label: 'Square' }, { value: 'triangular', label: 'Triangular' }] },
  { key: 'd', label: 'Coil diameter', kind: 'mm', min: 4 },
  { key: 'revs', label: 'Revolutions', kind: 'number', min: 0.5, max: 10, step: 0.5 },
  { key: 'h', label: 'Height', kind: 'mm', min: 2 },
  { key: 's', label: 'Section size', kind: 'mm', min: 0.5 },
  { key: 'taper', label: 'Taper angle', kind: 'deg', min: -45, max: 45, step: 5 },
  { key: 'hand', label: 'Handedness', kind: 'choice', options: [{ value: 'right', label: 'Right-hand' }, { value: 'left', label: 'Left-hand' }] },
  ...at,
];
export const CAPSULE_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 0.5 },
  { key: 'h', label: 'Total length', kind: 'mm', min: 1 },
  { key: 'axis', label: 'Orientation', kind: 'choice', options: [{ value: 'z', label: 'Vertical (Z)' }, { value: 'x', label: 'Horizontal (X)' }, { value: 'y', label: 'Horizontal (Y)' }] },
  ...at,
];
export const ELLIPSOID_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: [{ value: 'full', label: 'Full ellipsoid' }, { value: 'dome', label: 'Dome (half)' }] },
  { key: 'rx', label: 'Radius X', kind: 'mm', min: 0.5 },
  { key: 'ry', label: 'Radius Y', kind: 'mm', min: 0.5 },
  { key: 'rz', label: 'Radius Z', kind: 'mm', min: 0.5 },
  ...at,
];

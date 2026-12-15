// Primitive solids beside Box and Cylinder, each a sketch and one extrude or revolve (so they edit like any
// feature): sphere, cone (or frustum), torus, tube, wedge and regular polygon prism. They stand on Z = At Z
// at the given X, Y, to the right of what is there by default.
import { evaluateCurveD1, interpolateCurvePlain } from '@barocss/cad';
import { bevelGearDimensions, wormDimensions, wormWheelSpec, checkWormPair } from '@barocss/cad-parts';
import { withNode } from '../doc/graph';
import type { CamLawName, LoopSegment, ModelNode, StudioDoc } from '../doc/types';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import { refusal } from '../engine/refusal';
import { subdPrimitiveValues } from './subdPrimitiveRecipe';
import type { Vec3 as V3 } from '../doc/refTypes';

const ok = { ok: true as const };
const r1 = (v: number) => Math.round(v * 10) / 10;
/** Right of the part's bodies (or the origin), and where along Y. */
const beside = (ctx: Ctx, gap: number) => { const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity); return { x: Number.isFinite(right) ? r1(right + gap) : 0, y: 16, z: 0 }; };
const at: readonly Field[] = [{ key: 'x', label: 'Centre X', kind: 'mm' }, { key: 'y', label: 'Centre Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' }];
/** The XZ plane through (x, y, z): its X along world X, its Y up world Z, facing −Y. */
const upright = (v: Values) => ({ origin: [Number(v.x), Number(v.y), Number(v.z)] as [number, number, number], normal: [0, -1, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] });
/** A sketch drawn on the upright plane, turned a full turn about its Y axis (world Z through x, y). */
function turned(doc: StudioDoc, sketch: ModelNode): StudioDoc {
  const d = withNode(doc, sketch);
  return withNode(d, { kind: 'revolve', sketch: d.nodes.length - 1, axis: 'y', angle: 360 });
}
/** An open subdivided quad grid patch on Z = z, centred at (x, y), wound CCW (+Z normal). */
function planeCage(w: number, d: number, nx: number, ny: number, [x, y, z]: [number, number, number]) {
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
function torusCage(R: number, r: number, nu: number, nv: number, [x, y, z]: [number, number, number]) {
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
const circleLoop = (cx: number, cy: number, r: number): LoopSegment[] => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];

const n = (v: Values, ...keys: string[]) => keys.map(k => Number(v[k]));
/** A puck at (x, y, z) that slides the shape on its plane (its X and Y values). */
export const puck = (at: V3): HandleSpec => ({ key: 'x', at, dir: [1, 0, 0], pair: { key: 'y', dir: [0, 1, 0] } });
const arrow = (key: string, at: V3, dir: V3, extra: Partial<HandleSpec> = {}): HandleSpec => ({ key, at, dir, min: 0.5, step: 0.5, ...extra });
const X: V3 = [1, 0, 0], Y: V3 = [0, 1, 0], Z: V3 = [0, 0, 1];
/**
 * Spring steel's shear modulus G, MPa: an estimate (a commonly used round figure, no source read), prefilled by the
 * Spring command and flagged as such on the node (the owner, R12c: "스프링 G는 추정값으로 표시해").
 */
export const STEEL_G_ESTIMATE_MPA = 79300;
/** Spring steel's Young's modulus E, MPa, for a torsion spring's rate: an estimate likewise (no source read), flagged. */
export const STEEL_E_ESTIMATE_MPA = 206000;

/** The cam's laws in its form (R12c.6a, D160). */
const LAW_OPTIONS: { value: CamLawName; label: string }[] = [{ value: 'cycloidal', label: 'Cycloidal' }, { value: 'polynomial-345', label: '3-4-5 polynomial' }, { value: 'modified-trapezoid', label: 'Modified trapezoid' }, { value: 'harmonic', label: 'Harmonic' }];
/** The one selected body when it is a spur gear as made (not built on further): its node and index. */
/** The Internal gear command's default x2 (D132): unshifted, a ring's tip corners cut a rack-cut pinion's fillet at no backlash. */
const RING_SHIFT = 0.5;
function gearPicked(ctx: Ctx): { node: Extract<ModelNode, { kind: 'gear' }>; index: number } | null {
  const p = pickedGearNode(ctx);
  return p && p.node.kind === 'gear' ? { node: p.node, index: p.index } : null;
}
/** The one gear, internal gear or bevel gear (as made) the selection picks (R12b.2a: a pinion meshes inside a ring; R12b.3: a bevel gear's mate). */
function pickedGearNode(ctx: Ctx): { node: Extract<ModelNode, { kind: 'gear' | 'internal-gear' | 'bevel-gear' }>; index: number } | null {
  const picked = new Set<number>(ctx.selection.bodies); ctx.selection.faces.forEach(f => picked.add(f.body)); ctx.selection.edges.forEach(e => picked.add(e.body));
  if (picked.size !== 1) return null;
  const body = ctx.bodies[[...picked][0]], ref = body?.ref, node = ref ? ctx.doc.nodes[ref.node] : undefined;
  return (node?.kind === 'gear' || node?.kind === 'internal-gear' || node?.kind === 'bevel-gear') && ref!.side === 'solid' ? { node, index: ref!.node } : null;
}
const bevelPicked = (ctx: Ctx) => { const p = pickedGearNode(ctx); return p && p.node.kind === 'bevel-gear' ? { node: p.node, index: p.index } : null; };

/** Placed with its centre (axis) at the pointer. */
const centred = (v: Values, [x, y, z]: [number, number, number]): Values => ({ ...v, x, y, z });

const HAND_RL_OPTIONS = [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }] as const;
const HAND_LR_OPTIONS = [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] as const;
const SHARP_ENDS_OPTIONS = [{ value: 'no', label: 'Smooth' }, { value: 'yes', label: 'Creased rims' }] as const;
const PIPE_FLANGE_STYLE_OPTIONS = [
  { value: 'slip-on', label: 'Slip-on collar' },
  { value: 'weld-neck', label: 'Weld-neck tapered' },
  { value: 'blind', label: 'Blind cover' },
] as const;
const PIPE_FLANGE_FIELDS: readonly Field[] = [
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
const LOBED_KNOB_FIELDS: readonly Field[] = [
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
const RATCHET_WHEEL_FIELDS: readonly Field[] = [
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
const GENEVA_WHEEL_FIELDS: readonly Field[] = [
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
const HANDWHEEL_FIELDS: readonly Field[] = [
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
const EYE_BOLT_FIELDS: readonly Field[] = [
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
const SHAFT_COLLAR_FIELDS: readonly Field[] = [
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
const BELLCRANK_FIELDS: readonly Field[] = [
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
const T_SLOT_NUT_FIELDS: readonly Field[] = [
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
const T_SLOT_NUT_DEFAULTS_BASE = {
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
const CLEVIS_FORK_FIELDS: readonly Field[] = [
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
const CLEVIS_FORK_DEFAULTS_BASE: Readonly<Record<string, number>> = {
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
const TURNBUCKLE_FIELDS: readonly Field[] = [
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
const TURNBUCKLE_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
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
const JAW_COUPLING_FIELDS: readonly Field[] = [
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
const JAW_COUPLING_DEFAULTS_BASE: Readonly<Record<string, number>> = {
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

const PILLOW_BLOCK_FIELDS: readonly Field[] = [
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
const PILLOW_BLOCK_DEFAULTS_BASE: Readonly<Record<string, number>> = {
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
const CORNER_BRACKET_FIELDS: readonly Field[] = [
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
const CORNER_BRACKET_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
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

const WING_NUT_FIELDS: readonly Field[] = [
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
const WING_NUT_DEFAULTS_BASE: Readonly<Record<string, number>> = {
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
const ROD_END_FIELDS: readonly Field[] = [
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
const ROD_END_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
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

const SPHERE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 0.5 }, ...at];
const CONE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Base radius', kind: 'mm', min: 0.5 }, { key: 'rt', label: 'Top radius', kind: 'mm', min: 0 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, ...at];
const TORUS_FIELDS: readonly Field[] = [{ key: 'R', label: 'Ring radius', kind: 'mm', min: 1 }, { key: 'r', label: 'Tube radius', kind: 'mm', min: 0.5 }, ...at];
const GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 6, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'shift', label: 'Profile shift x', kind: 'number', min: -0.5, max: 1, step: 0.05 },
  { key: 'helix', label: 'Helix angle β', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS, when: v => Number(v.helix) > 0 },
  { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
const INTERNAL_GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 8, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'rim', label: 'Rim Ø', kind: 'mm', min: 1 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, { key: 'shift', label: 'Profile shift x (default 0.5: clears rack-cut pinions, D132)', kind: 'number', min: -0.5, max: 0.75, step: 0.05 },
  { key: 'helix', label: 'Helix angle β', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS, when: v => Number(v.helix) > 0 },
  // (R12b.2b, D133: the cutter that cuts its root — the shop's; 24 teeth an estimate. 0: the schematic root. A helical ring's root is schematic.)
  { key: 'cutter', label: 'Cutter teeth (estimate: the shop\'s; 0 schematic)', kind: 'count', min: 0, max: 196, when: v => !(Number(v.helix) > 0) }, ...at,
];
const BEVEL_GEAR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Module (heel)', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 5, max: 200 }, { key: 'mate', label: 'Mate\'s teeth', kind: 'count', min: 5, max: 200 }, { key: 'sigma', label: 'Shaft angle Σ', kind: 'deg', min: 1, max: 179 },
  { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 },
  // (R12b.4, D135: a spiral one, the ideal conjugate; its cutter radius the shop's — 0 takes the mean cone distance, an estimate.)
  { key: 'spiral', label: 'Spiral angle β (0 straight; above 0: an ideal model)', kind: 'deg', min: 0, max: 45 }, { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_LR_OPTIONS, when: v => Number(v.spiral) > 0 },
  { key: 'rc', label: 'Cutter radius (0: the mean cone distance, an estimate)', kind: 'mm', min: 0, when: v => Number(v.spiral) > 0 }, ...at,
];
const WORM_PAIR_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Axial module', kind: 'mm', min: 0.2 }, { key: 'starts', label: 'Starts', kind: 'count', min: 1, max: 4 }, { key: 'd1', label: 'Worm reference Ø', kind: 'mm', min: 1 },
  { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS },
  // (R12b.6, D137: the wheel cylindrical — a helical gear — or throated, enveloping its worm, which is then ZA.)
  { key: 'wheel', label: 'Wheel', kind: 'choice', options: [{ value: 'cylindrical', label: 'Cylindrical (helical gear)' }, { value: 'throated', label: 'Throated (enveloping; ZA worm)' }] },
  { key: 'form', label: 'Worm form', kind: 'choice', options: [{ value: 'ZI', label: 'ZI (involute helicoid)' }, { value: 'ZA', label: 'ZA (straight axial sides)' }], when: v => v.wheel !== 'throated' },
  { key: 'z2', label: 'Wheel teeth', kind: 'count', min: 10, max: 200 }, { key: 'b', label: 'Wheel face width', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Wheel bore', kind: 'mm', min: 0 }, { key: 'wbore', label: 'Worm bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
const WORM_WHEEL_FIELDS: readonly Field[] = [
  { key: 'm', label: 'Axial module', kind: 'mm', min: 0.2 }, { key: 'starts', label: 'Mating worm starts', kind: 'count', min: 1, max: 4 }, { key: 'd1', label: 'Mating worm Ø', kind: 'mm', min: 1 },
  { key: 'hand', label: 'Hand', kind: 'choice', options: HAND_RL_OPTIONS },
  { key: 'z2', label: 'Teeth', kind: 'count', min: 10, max: 200 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at,
];
const SPRING_FIELDS: readonly Field[] = [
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
const CAM_FIELDS: readonly Field[] = [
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
const BEVEL_MESH_FIELDS: readonly Field[] = [{ key: 'dir', label: 'Direction', kind: 'deg' }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }];
const SPUR_MESH_FIELDS: readonly Field[] = [{ key: 'teeth', label: 'Teeth', kind: 'count', min: 6, max: 200 }, { key: 'dir', label: 'Direction', kind: 'deg' }, { key: 'shift', label: 'Profile shift x', kind: 'number', min: -0.5, max: 1, step: 0.05 }, { key: 'bore', label: 'Bore', kind: 'mm', min: 0 }];
const MESHED_RACK_FIELDS: readonly Field[] = [{ key: 'teeth', label: 'Teeth', kind: 'count', min: 1, max: 500 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, { key: 'dir', label: 'Direction', kind: 'deg' }];
const FREE_RACK_FIELDS: readonly Field[] = [{ key: 'm', label: 'Module', kind: 'mm', min: 0.2 }, { key: 'teeth', label: 'Teeth', kind: 'count', min: 1, max: 500 }, { key: 'b', label: 'Face width', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, { key: 'backlash', label: 'Backlash (thinner by)', kind: 'mm', min: 0, step: 0.02 }, ...at];
const SUBD_TORUS_FIELDS: readonly Field[] = [{ key: 'R', label: 'Ring radius', kind: 'mm', min: 1 }, { key: 'r', label: 'Tube radius', kind: 'mm', min: 0.5 }, { key: 'nu', label: 'Quads round', kind: 'count', min: 4, max: 64 }, { key: 'nv', label: 'Quads across', kind: 'count', min: 4, max: 32 }, ...at];
const SUBD_TUBE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Outer radius', kind: 'mm', min: 1 }, { key: 'ri', label: 'Inner radius', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Length', kind: 'mm', min: 1 }, { key: 'nu', label: 'Quads round', kind: 'count', min: 6, max: 64 }, { key: 'nh', label: 'Quads along', kind: 'count', min: 1, max: 24 }, ...at];
const SUBD_BOX_FIELDS: readonly Field[] = [{ key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 }, { key: 'n', label: 'Quads along a side', kind: 'count', min: 1, max: 12 }, ...at];
const SUBD_SPHERE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 1 }, { key: 'n', label: 'Quads per face', kind: 'count', min: 1, max: 8 }, ...at];
const SUBD_CYLINDER_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 1 },
  { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'n', label: 'Cap grid (n × n)', kind: 'count', min: 2, max: 8 },
  { key: 'nh', label: 'Quads along height', kind: 'count', min: 1, max: 16 },
  { key: 'creased', label: 'Sharp ends', kind: 'choice', options: SHARP_ENDS_OPTIONS },
  ...at,
];
const SUBD_CONE_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Base radius', kind: 'mm', min: 1 },
  { key: 'rt', label: 'Top radius (0: point)', kind: 'mm', min: 0 },
  { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'n', label: 'Cap grid (n × n)', kind: 'count', min: 2, max: 8 },
  { key: 'nh', label: 'Rings along height', kind: 'count', min: 1, max: 16 },
  { key: 'creased', label: 'Sharp ends', kind: 'choice', options: SHARP_ENDS_OPTIONS },
  ...at,
];
const SUBD_PLANE_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 },
  { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 },
  { key: 'nx', label: 'Quads along X', kind: 'count', min: 1, max: 24 },
  { key: 'ny', label: 'Quads along Y', kind: 'count', min: 1, max: 24 },
  ...at,
];
const TUBE_FIELDS: readonly Field[] = [{ key: 'r', label: 'Outer radius', kind: 'mm', min: 1 }, { key: 'ri', label: 'Inner radius', kind: 'mm', min: 0.1 }, { key: 'h', label: 'Length', kind: 'mm', min: 0.5 }, ...at];
const WEDGE_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 },
  { key: 'x', label: 'At X', kind: 'mm' }, { key: 'y', label: 'At Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
const PRISM_FIELDS: readonly Field[] = [{ key: 'n', label: 'Sides', kind: 'count', min: 3, max: 64 }, { key: 's', label: 'Across flats', kind: 'mm', min: 1 }, { key: 'h', label: 'Height', kind: 'mm', min: 0.5 }, ...at];
const COIL_FIELDS: readonly Field[] = [
  { key: 'section', label: 'Section', kind: 'choice', options: [{ value: 'circular', label: 'Circular' }, { value: 'square', label: 'Square' }, { value: 'triangular', label: 'Triangular' }] },
  { key: 'd', label: 'Coil diameter', kind: 'mm', min: 4 },
  { key: 'revs', label: 'Revolutions', kind: 'number', min: 0.5, max: 10, step: 0.5 },
  { key: 'h', label: 'Height', kind: 'mm', min: 2 },
  { key: 's', label: 'Section size', kind: 'mm', min: 0.5 },
  { key: 'taper', label: 'Taper angle', kind: 'deg', min: -45, max: 45, step: 5 },
  { key: 'hand', label: 'Handedness', kind: 'choice', options: [{ value: 'right', label: 'Right-hand' }, { value: 'left', label: 'Left-hand' }] },
  ...at,
];
const CAPSULE_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 0.5 },
  { key: 'h', label: 'Total length', kind: 'mm', min: 1 },
  { key: 'axis', label: 'Orientation', kind: 'choice', options: [{ value: 'z', label: 'Vertical (Z)' }, { value: 'x', label: 'Horizontal (X)' }, { value: 'y', label: 'Horizontal (Y)' }] },
  ...at,
];
const ELLIPSOID_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: [{ value: 'full', label: 'Full ellipsoid' }, { value: 'dome', label: 'Dome (half)' }] },
  { key: 'rx', label: 'Radius X', kind: 'mm', min: 0.5 },
  { key: 'ry', label: 'Radius Y', kind: 'mm', min: 0.5 },
  { key: 'rz', label: 'Radius Z', kind: 'mm', min: 0.5 },
  ...at,
];

export const primitives: Command[] = [
  {
    id: 'sphere', label: 'Sphere', icon: 'cad-sphere', hint: 'A ball by radius, standing on At Z', group: 'create', keywords: 'ball globe dome round',
    available: () => ok,
    fields: () => SPHERE_FIELDS,
    defaults: ctx => ({ r: 10, ...beside(ctx, 14) }),
    place: centred,
    handles: (_, v) => { const [r, x, y, z] = n(v, 'r', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z + r], X)]; },
    // A half disc right of the axis, from the bottom pole to the top one.
    build: (ctx, v) => { const r = Number(v.r); return turned(ctx.doc, { kind: 'sketch', profile: 'loop', segments: [{ kind: 'arc', start: [0, 0], center: [0, r], direction: 'ccw' }, { kind: 'line', start: [0, 2 * r] }], plane: upright(v) }); },
  },
  {
    id: 'cone', label: 'Cone', icon: 'cad-cone', hint: 'A cone, or a frustum with a top radius', group: 'create', keywords: 'taper frustum point spike funnel',
    available: () => ok,
    fields: () => CONE_FIELDS,
    defaults: ctx => ({ r: 10, rt: 0, h: 20, ...beside(ctx, 14) }),
    place: centred,
    handles: (_, v) => { const [r, rt, h, x, y, z] = n(v, 'r', 'rt', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z], X), arrow('rt', [x + rt, y, z + h], X, { min: 0 }), arrow('h', [x, y, z + h], Z)]; },
    build: (ctx, v) => {
      const r = Number(v.r), rt = Number(v.rt), h = Number(v.h);
      const points: [number, number][] = rt > 0 ? [[0, 0], [r, 0], [rt, h], [0, h]] : [[0, 0], [r, 0], [0, h]];
      return turned(ctx.doc, { kind: 'sketch', profile: 'polygon', points, plane: upright(v) });
    },
  },
  {
    id: 'torus', label: 'Torus', icon: 'cad-torus', hint: 'A ring: a tube radius turned at a ring radius', group: 'create', keywords: 'ring donut o-ring',
    available: () => ok,
    fields: () => TORUS_FIELDS,
    defaults: ctx => ({ R: 20, r: 5, ...beside(ctx, 30) }),
    place: centred,
    handles: (_, v) => { const [R, r, x, y, z] = n(v, 'R', 'r', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('R', [x + R + r, y, z + r], X, { min: 1 }), arrow('r', [x + R, y, z + 2 * r], Z, { scale: 0.5 })]; },
    build: (ctx, v) => {
      const R = Number(v.R), r = Number(v.r);
      if (!(r < R)) throw refusal('PRIMITIVE_SIZE', 'The tube radius must be smaller than the ring radius.');
      return turned(ctx.doc, { kind: 'sketch', profile: 'circle', center: [R, r], radius: r, plane: upright(v) });
    },
  },
  {
    id: 'gear', label: 'Spur gear', icon: 'cad-gear', hint: 'An involute spur or helical gear by module, teeth and face width (20°; helical: normal module, helix angle and hand). Its root is the one the basic rack cuts (tip radius 0.38 m). Not validated for manufacturing', group: 'create', keywords: 'gear spur involute module teeth pinion wheel cog transmission',
    available: () => ok,
    fields: () => GEAR_FIELDS,
    defaults: ctx => ({ m: 2, teeth: 20, b: 10, shift: 0, helix: 0, hand: 'right', bore: 8, backlash: 0, ...beside(ctx, 30) }),
    place: centred,
    handles: (_, v) => { const [m, z, b, x, y, zz] = n(v, 'm', 'teeth', 'b', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('b', [x + m * z / 2, y, zz + b], Z)]; },
    build: (ctx, v) => {
      const [m, z, b, bore, backlash, x, y, zz, shift, helix] = n(v, 'm', 'teeth', 'b', 'bore', 'backlash', 'x', 'y', 'z', 'shift', 'helix');
      return withNode(ctx.doc, { kind: 'gear', module: m, teeth: Math.round(z), faceWidth: b, ...(shift ? { profileShift: shift } : {}), ...(helix ? { helixAngle: helix, hand: v.hand === 'left' ? 'left' as const : 'right' as const } : {}), ...(bore > 0 ? { bore } : {}), ...(backlash > 0 ? { thicknessReduction: backlash } : {}), center: [x, y], ...(zz ? { from: zz } : {}), generator: 'spur-gear@1' });
    },
  },
  {
    id: 'internal-gear', label: 'Internal gear', icon: 'cad-gear', hint: 'An involute internal (ring) gear by module, teeth, face width and rim diameter (20°; helical: normal module, helix angle and hand). Shifted x2 0.5 by default, so a rack-cut pinion inside clears its tips. Its root is the one a pinion-type cutter cuts (24 teeth by default: an estimate, the shop\'s to give); a helical ring\'s is schematic. Not validated for manufacturing. Select it and add a Meshing gear to put a pinion inside', group: 'create', keywords: 'internal gear ring annulus planetary epicyclic inner teeth',
    available: () => ok,
    fields: () => INTERNAL_GEAR_FIELDS,
    // (x2 0.5 by default: unshifted, the ring's tip corners run into a rack-cut pinion's root fillet at no backlash — D132.)
    defaults: ctx => ({ m: 2, teeth: 60, b: 10, rim: 140, backlash: 0, shift: RING_SHIFT, helix: 0, hand: 'right', cutter: 24, ...beside(ctx, 75) }),
    place: centred,
    handles: (_, v) => { const [m, z, b, x, y, zz] = n(v, 'm', 'teeth', 'b', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('b', [x + m * z / 2, y, zz + b], Z)]; },
    build: (ctx, v) => {
      const [m, z, b, rim, backlash, x, y, zz, shift, helix, cutter] = n(v, 'm', 'teeth', 'b', 'rim', 'backlash', 'x', 'y', 'z', 'shift', 'helix', 'cutter');
      const shaped = !helix && cutter > 0;
      return withNode(ctx.doc, { kind: 'internal-gear', module: m, teeth: Math.round(z), faceWidth: b, rim, ...(backlash > 0 ? { thicknessReduction: backlash } : {}), ...(shift ? { profileShift: shift } : {}), ...(helix ? { helixAngle: helix, hand: v.hand === 'left' ? 'left' as const : 'right' as const } : {}), center: [x, y], ...(zz ? { from: zz } : {}), generator: shaped ? 'internal-gear@1' : 'internal-gear@0', ...(shaped ? { cutter: { teeth: Math.round(cutter) } } : {}), ...(shift === RING_SHIFT ? { shiftDefault: true } : {}) });
    },
  },
  {
    id: 'bevel-gear', label: 'Bevel gear', icon: 'cad-gear', hint: 'A straight or spiral bevel gear by module (at the heel), teeth, its mate\'s teeth, shaft angle and face width: the exact spherical involute, standard proportions (the cones through the apex), spherical ends (20°). A spiral one (a spiral angle above 0) is the ideal conjugate — line contact, not a face-milled or face-hobbed tooth: an ideal model. Its root is schematic. Not validated for manufacturing. Select it and add a Meshing gear for its mate', group: 'create', keywords: 'bevel gear conical miter mitre right angle crown pinion spherical involute spiral',
    available: () => ok,
    fields: () => BEVEL_GEAR_FIELDS,
    defaults: ctx => ({ m: 2, teeth: 20, mate: 40, sigma: 90, b: 10, bore: 8, backlash: 0, spiral: 0, hand: 'left', rc: 0, ...beside(ctx, 30) }),
    place: centred,
    handles: (_, v) => { const [m, z, x, y, zz] = n(v, 'm', 'teeth', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('b', [x + m * z / 2, y, zz], X)]; },
    build: (ctx, v) => {
      const [m, z, zm, sigma, b, bore, backlash, x, y, zz, beta, rc] = n(v, 'm', 'teeth', 'mate', 'sigma', 'b', 'bore', 'backlash', 'x', 'y', 'z', 'spiral', 'rc');
      // (Standing on At Z: its apex below by the toe's lowest point, Ri cos(δ + θa), the teeth above it.)
      const spec = { module: m, teeth: Math.round(z), mateTeeth: Math.round(zm), shaftAngle: sigma, faceWidth: b }, g = bevelGearDimensions(spec), low = g.Ri * Math.cos(g.tipPolar);
      // (A spiral one's cutter radius left 0: the mean cone distance, said to be an estimate.)
      const spiral = beta > 0 ? { angle: beta, hand: v.hand === 'right' ? 'right' as const : 'left' as const, cutterRadius: rc > 0 ? rc : +((g.Re + g.Ri) / 2).toFixed(3), ...(rc > 0 ? {} : { cutterEstimate: true }) } : undefined;
      return withNode(ctx.doc, { kind: 'bevel-gear', module: m, teeth: Math.round(z), mateTeeth: Math.round(zm), ...(sigma !== 90 ? { shaftAngle: sigma } : {}), faceWidth: b, ...(bore > 0 ? { bore } : {}), ...(backlash > 0 ? { thicknessReduction: backlash } : {}), center: [x, y], from: zz - low, generator: 'bevel-gear@0', ...(spiral ? { spiral } : {}) });
    },
  },
  {
    id: 'worm-pair', label: 'Worm gear pair', icon: 'cad-gear', hint: 'A cylindrical worm (ZI involute helicoid or ZA straight axial sides) and its wheel — a helical gear at the worm\'s lead angle and hand, or a throated wheel enveloping a ZA worm (cut by a hob of its thread) — crossed at 90° by the axial module, starts, the worm\'s reference diameter and the wheel\'s teeth (α_n 20°). The worm meshes with the wheel and follows it as the wheel is edited. Not validated for manufacturing', group: 'create', keywords: 'worm wheel gear pair reducer screw crossed right angle ratio ZI ZA',
    available: () => ok,
    fields: () => WORM_PAIR_FIELDS,
    defaults: ctx => ({ m: 3, starts: 2, d1: 44, hand: 'right', wheel: 'cylindrical', form: 'ZI', z2: 30, b: 20, bore: 20, wbore: 12, backlash: 0, ...beside(ctx, 60) }),
    // (Not placed at the pointer: placed commands fill the top bar's shapes strip, which is full at 1440 px — one more
    // pushes the page sideways. It sits in the side toolbar, which scrolls; its position by its fields.)
    handles: (_, v) => { const [m, z2, x, y, zz] = n(v, 'm', 'z2', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('b', [x + m * z2 / 2, y, zz], X)]; },
    build: (ctx, v) => {
      const [m, z1, d1, z2, b, bore, wbore, backlash, x, y, zz] = n(v, 'm', 'starts', 'd1', 'z2', 'b', 'bore', 'wbore', 'backlash', 'x', 'y', 'z'), hand = v.hand === 'left' ? 'left' as const : 'right' as const, throated = v.wheel === 'throated', form = throated || v.form === 'ZA' ? 'ZA' as const : 'ZI' as const;
      // (The wheel: a helical gear at β = γ of the worm's hand, its normal module m_x cos γ. The worm long enough for the
      // mesh zone — where the wheel's tips reach its thread — and an axial pitch on either side.)
      const worm = { axialModule: m, starts: Math.round(z1), diameter: d1, hand, length: 1, form }, g = wormDimensions(worm), wh = wormWheelSpec(worm, { teeth: Math.round(z2), faceWidth: b });
      const zone = checkWormPair(worm, wh, { mode: 'verdict', samples: 16 }).meshZoneHalfLength, L = Math.ceil(2 * zone + 2 * Math.PI * m);
      // (The wheel's root schematic, spur-gear@0: a worm wheel is hobbed by a hob of the worm's own form, not cut by the
      // basic rack — whose generated root, at m_n, puts its fillet where an axial-module worm's crest reaches: a ZA worm
      // cuts it at no backlash, D136.)
      const wheel = throated ? withNode(ctx.doc, { kind: 'worm-wheel', module: m, starts: Math.round(z1), diameter: d1, hand, teeth: Math.round(z2), faceWidth: b, ...(bore > 0 ? { bore } : {}), ...(backlash > 0 ? { thicknessReduction: backlash } : {}), center: [x, y], ...(zz ? { from: zz } : {}), generator: 'worm-wheel@0' })
        : withNode(ctx.doc, { kind: 'gear', module: g.mn, helixAngle: g.gamma * 180 / Math.PI, hand, teeth: Math.round(z2), faceWidth: b, ...(bore > 0 ? { bore } : {}), ...(backlash > 0 ? { thicknessReduction: backlash } : {}), center: [x, y], ...(zz ? { from: zz } : {}), generator: 'spur-gear@0' });
      return withNode(wheel, { kind: 'worm', starts: Math.round(z1), form, length: L, ...(wbore > 0 ? { bore: wbore } : {}), mesh: { gear: wheel.nodes.length - 1 }, generator: 'worm@0' });
    },
  },
  {
    id: 'worm-wheel', label: 'Worm wheel', icon: 'cad-gear', hint: 'A standalone throated enveloping worm wheel cut to conjugate a mating ZA cylindrical worm by axial module, worm starts, reference diameter, teeth and face width', group: 'create', keywords: 'worm wheel throated enveloping gear reducer screw bronze crown',
    available: () => ok,
    fields: () => WORM_WHEEL_FIELDS,
    defaults: ctx => ({ m: 3, starts: 2, d1: 44, hand: 'right', z2: 30, b: 20, bore: 20, backlash: 0, ...beside(ctx, 60) }),
    handles: (_, v) => { const [m, z2, x, y, zz] = n(v, 'm', 'z2', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('b', [x + m * z2 / 2, y, zz], X)]; },
    build: (ctx, v) => {
      const [m, z1, d1, z2, b, bore, backlash, x, y, zz] = n(v, 'm', 'starts', 'd1', 'z2', 'b', 'bore', 'backlash', 'x', 'y', 'z');
      const hand = v.hand === 'left' ? 'left' as const : 'right' as const;
      return withNode(ctx.doc, {
        kind: 'worm-wheel',
        module: m,
        starts: Math.round(z1),
        diameter: d1,
        hand,
        teeth: Math.round(z2),
        faceWidth: b,
        ...(bore > 0 ? { bore } : {}),
        ...(backlash > 0 ? { thicknessReduction: backlash } : {}),
        center: [x, y],
        ...(zz ? { from: zz } : {}),
        generator: 'worm-wheel@0',
      });
    },
  },
  {
    id: 'spring', label: 'Spring', icon: 'cad-spring', hint: 'A coil spring of round wire — the wire\'s exact circle swept along the coil, fitted within 1e-4 of its diameter: compression (open, closed, or closed and ground ends), extension (close-wound, machine-loop or crossover hooks) or torsion (close-wound, tangent legs). Its rate from G (E for torsion; steel\'s prefilled, an estimate), its lengths and the stress at a working load in its notes. Not validated for manufacturing', group: 'create', keywords: 'spring coil compression extension torsion',
    available: () => ok,
    fields: () => SPRING_FIELDS,
    defaults: ctx => ({ type: 'compression', d: 2, D: 20, n: 6, p: 5, pw: 0, ends: 'closed-ground', hooks: 'machine-loop', Fi: 0, L0: 20, L1: 20, hand: 'right', G: STEEL_G_ESTIMATE_MPA, E: STEEL_E_ESTIMATE_MPA, F: 0, M: 0, ...beside(ctx, 20) }),
    handles: (_, v) => { const [D, x, y, zz] = n(v, 'D', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('D', [x + D / 2, y, zz], X, { scale: 2 })]; },
    build: (ctx, v) => {
      const [d, D, na, p, pw, Fi, L0, L1, G, E, F, M, x, y, zz] = n(v, 'd', 'D', 'n', 'p', 'pw', 'Fi', 'L0', 'L1', 'G', 'E', 'F', 'M', 'x', 'y', 'z'), hand = v.hand === 'left' ? 'left' as const : 'right' as const, place = { center: [x, y] as [number, number], ...(zz ? { from: zz } : {}), generator: 'spring@0' as const };
      // (G and E prefilled with steel's are flagged estimates, the owner's decision for R12c; a value typed in is the user's.)
      const g = G > 0 ? { shearModulus: G, ...(G === STEEL_G_ESTIMATE_MPA ? { shearModulusEstimate: true } : {}) } : {};
      if (v.type === 'torsion') return withNode(ctx.doc, { kind: 'spring', type: 'torsion', wire: d, diameter: D, activeCoils: na, ...(pw > 0 ? { pitch: pw } : {}), hand, legLengths: [L0, L1], ...(E > 0 ? { youngsModulus: E, ...(E === STEEL_E_ESTIMATE_MPA ? { youngsModulusEstimate: true } : {}) } : {}), ...(M > 0 ? { moment: M } : {}), ...place });
      if (v.type === 'extension') return withNode(ctx.doc, { kind: 'spring', type: 'extension', wire: d, diameter: D, activeCoils: na, ...(pw > 0 ? { pitch: pw } : {}), hand, hooks: v.hooks === 'crossover' ? 'crossover' : 'machine-loop', ...(Fi > 0 ? { initialTension: Fi } : {}), ...g, ...(F > 0 ? { load: F } : {}), ...place });
      const ends = v.ends === 'open' || v.ends === 'closed' ? v.ends : 'closed-ground' as const;
      return withNode(ctx.doc, { kind: 'spring', wire: d, diameter: D, activeCoils: na, pitch: p, hand, ends, ...g, ...(F > 0 ? { load: F } : {}), ...place });
    },
  },
  {
    id: 'cam', label: 'Cam', icon: 'cad-cam', hint: 'A disc cam for a roller or flat-faced follower, translating or oscillating: a rise, a dwell, a return and a dwell under closed-form laws (cycloidal, 3-4-5, modified trapezoid, harmonic). The profile fitted within 1e-4 of the base radius; the pressure angle, undercut and the follower on the built profile in its notes. Not validated for manufacturing', group: 'create', keywords: 'cam follower',
    available: () => ok,
    fields: () => CAM_FIELDS,
    defaults: ctx => ({ follower: 'roller', motion: 'translating', rb: 20, rr: 5, e: 0, a: 50, l: 40, c: 0, h: 8, br: 120, lr: 'cycloidal', d1: 60, bf: 120, lf: 'cycloidal', t: 10, bore: 8, ...beside(ctx, 30) }),
    handles: (_, v) => { const [rb, x, y, zz] = n(v, 'rb', 'x', 'y', 'z'); return [puck([x, y, zz]), arrow('rb', [x + rb, y, zz], X, { scale: 1 })]; },
    build: (ctx, v) => {
      const [rb, rr, e, a, l, c, h, br, d1, bf, t, bore, x, y, zz] = n(v, 'rb', 'rr', 'e', 'a', 'l', 'c', 'h', 'br', 'd1', 'bf', 't', 'bore', 'x', 'y', 'z');
      const follower = v.follower === 'flat' ? 'flat' as const : 'roller' as const, osc = v.motion === 'oscillating', law = (k: string) => LAW_OPTIONS.some(o => o.value === v[k]) ? v[k] as CamLawName : 'cycloidal';
      // (The rest of the turn is the dwell before the rise; the kernel refuses a program off 360°.)
      const rest = 360 - br - d1 - bf, segments = [{ angle: br, to: h, law: law('lr') }, ...(d1 > 0 ? [{ angle: d1 }] : []), { angle: bf, to: 0, law: law('lf') }, ...(Math.abs(rest) > 1e-9 ? [{ angle: rest }] : [])];
      return withNode(ctx.doc, { kind: 'cam', follower, ...(osc ? { motion: 'oscillating' as const, pivotDistance: a, ...(follower === 'roller' ? { armLength: l } : c ? { faceOffset: c } : {}) } : e ? { offset: e } : {}), base: rb, ...(follower === 'roller' ? { roller: rr } : {}),
        segments, thickness: t, ...(bore > 0 ? { bore } : {}), center: [x, y], ...(zz ? { from: zz } : {}), generator: 'cam@0' });
    },
  },
  {
    id: 'pipe-flange',
    label: 'Pipe Flange',
    icon: 'cad-pipe-flange',
    hint: 'An ANSI/DIN bolted pipe flange (slip-on collar, tapered weld-neck, or blind cover) with raised sealing face and PCD bolt circle',
    group: 'create',
    keywords: 'pipe flange ansi din bolted pcd raised face slip-on weld-neck blind gasket coupling',
    available: () => ok,
    fields: () => PIPE_FLANGE_FIELDS,
    defaults: ctx => ({
      style: 'slip-on',
      outerDiameter: 110,
      flangeThickness: 12,
      boreDiameter: 35,
      boltCircleDiameter: 80,
      boltCount: 6,
      boltHoleDiameter: 10,
      raisedFaceDiameter: 60,
      raisedFaceHeight: 2,
      hubDiameter: 54,
      hubHeight: 14,
      neckDiameter: 44,
      rotation: 0,
      ...beside(ctx, 60),
    }),
    handles: (_, v): HandleSpec[] => {
      const [od, t, pcd, hh, rfH, x, y, zz] = n(v, 'outerDiameter', 'flangeThickness', 'boltCircleDiameter', 'hubHeight', 'raisedFaceHeight', 'x', 'y', 'z');
      const baseZ = zz + (v.style === 'blind' ? 0 : Math.max(0, rfH));
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('outerDiameter', [x + od / 2, y, baseZ + t / 2], X, { scale: 2, min: 20 }),
        arrow('flangeThickness', [x, y + pcd / 2, baseZ + t], Z, { scale: 1, min: 2 }),
      ];
      if (v.style !== 'blind') {
        out.push(arrow('hubHeight', [x, y, baseZ + t + hh], Z, { scale: 1, min: 2 }));
      } else {
        out.push(arrow('boltCircleDiameter', [x, y + pcd / 2, zz + t / 2], Y, { scale: 2, min: 10 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const style = v.style === 'weld-neck' || v.style === 'blind' ? v.style : 'slip-on' as const;
      const [od, t, bore, pcd, bolts, boltDia, rfDia, rfH, hubDia, hubH, neckDia, rot, x, y, zz] = n(
        v,
        'outerDiameter', 'flangeThickness', 'boreDiameter', 'boltCircleDiameter', 'boltCount', 'boltHoleDiameter',
        'raisedFaceDiameter', 'raisedFaceHeight', 'hubDiameter', 'hubHeight', 'neckDiameter', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'pipe-flange',
        style,
        outerDiameter: od,
        flangeThickness: t,
        ...(style !== 'blind' ? { boreDiameter: bore, hubDiameter: hubDia, hubHeight: hubH } : {}),
        ...(style === 'weld-neck' ? { neckDiameter: neckDia } : {}),
        boltCircleDiameter: pcd,
        boltCount: Math.round(bolts),
        boltHoleDiameter: boltDia,
        ...(rfDia > 0 && rfH > 0 ? { raisedFaceDiameter: rfDia, raisedFaceHeight: rfH } : {}),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'lobed-knob',
    label: 'Star Knob',
    icon: 'cad-lobed-knob',
    hint: 'A DIN 6336 ergonomic star / lobed clamping knob with scalloped finger cutouts, mounting hub, shaft bore, and optional hex-nut pocket',
    group: 'create',
    keywords: 'star knob lobed grip clamping handle handwheel din 6336 thumb knob hex nut pocket jig fixture',
    available: () => ok,
    fields: () => LOBED_KNOB_FIELDS,
    defaults: ctx => ({
      outerDiameter: 48,
      gripHeight: 16,
      lobeCount: 5,
      scallopRadius: 8,
      scallopDepth: 5.5,
      hubDiameter: 22,
      hubHeight: 10,
      boreDiameter: 6.4,
      boreDepth: 0,
      pocketSide: 'top',
      hexAcrossFlats: 10.2,
      hexDepth: 5.5,
      topChamfer: 1.5,
      rotation: 0,
      ...beside(ctx, 30),
    }),
    handles: (_, v): HandleSpec[] => {
      const [od, gh, hh, hd, x, y, zz] = n(v, 'outerDiameter', 'gripHeight', 'hubHeight', 'hubDiameter', 'x', 'y', 'z');
      const hHub = Math.max(0, hh);
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('outerDiameter', [x + od / 2, y, zz + hHub + gh / 2], X, { scale: 2, min: 16 }),
        arrow('gripHeight', [x, y + od * 0.3, zz + hHub + gh], Z, { scale: 1, min: 4 }),
      ];
      if (hHub > 0) {
        out.push(arrow('hubDiameter', [x, y + hd / 2, zz + hHub / 2], Y, { scale: 2, min: 6 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const pocketSide = v.pocketSide === 'bottom' || v.pocketSide === 'none' ? v.pocketSide : 'top' as const;
      const [od, gh, lobes, sRad, sDep, hDia, hH, bDia, bDep, hexAf, hexD, cham, rot, x, y, zz] = n(
        v,
        'outerDiameter', 'gripHeight', 'lobeCount', 'scallopRadius', 'scallopDepth',
        'hubDiameter', 'hubHeight', 'boreDiameter', 'boreDepth', 'hexAcrossFlats', 'hexDepth',
        'topChamfer', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'lobed-knob',
        outerDiameter: od,
        gripHeight: gh,
        lobeCount: Math.round(lobes),
        scallopRadius: sRad,
        scallopDepth: sDep,
        ...(hH > 0 ? { hubDiameter: hDia, hubHeight: hH } : { hubHeight: 0 }),
        boreDiameter: bDia,
        ...(bDia > 0 && bDep > 0 ? { boreDepth: bDep } : {}),
        pocketSide,
        ...(pocketSide !== 'none' ? { hexAcrossFlats: hexAf, hexDepth: hexD } : {}),
        topChamfer: cham,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'ratchet-wheel',
    label: 'Ratchet Wheel',
    icon: 'cad-ratchet-wheel',
    hint: 'A parametric asymmetric sawtooth ratchet / escapement wheel with configurable tooth count, rake angle, CW/CCW hand, optional hub, and keyed shaft bore',
    group: 'create',
    keywords: 'ratchet wheel pawl escapement sawtooth clutch indexing tooth hub keyway mechanism',
    available: () => ok,
    fields: () => RATCHET_WHEEL_FIELDS,
    defaults: ctx => ({
      hand: 'ccw',
      outerDiameter: 64,
      toothCount: 16,
      toothDepth: 5.5,
      thickness: 8,
      tipLand: 1.5,
      rakeAngle: 12,
      hubDiameter: 26,
      hubHeight: 8,
      boreDiameter: 12,
      keywayWidth: 4,
      keywayDepth: 1.8,
      rotation: 0,
      ...beside(ctx, 40),
    }),
    handles: (_, v): HandleSpec[] => {
      const [od, td, t, hubH, x, y, zz] = n(v, 'outerDiameter', 'toothDepth', 'thickness', 'hubHeight', 'x', 'y', 'z');
      const rOut = Math.max(8, od / 2);
      const rRoot = Math.max(4, rOut - Math.max(0.8, td));
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('outerDiameter', [x + rOut, y, zz + t / 2], X, { scale: 2, min: 16 }),
        arrow('thickness', [x, y + rRoot, zz + t], Z, { scale: 1, min: 1.5 }),
      ];
      if (hubH > 0) {
        out.push(arrow('hubHeight', [x, y, zz + t + hubH], Z, { scale: 1, min: 0 }));
      } else {
        out.push(arrow('toothDepth', [x + rRoot, y, zz + t], [-1, 0, 0], { scale: 1, min: 0.8 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const hand = v.hand === 'cw' ? 'cw' as const : 'ccw' as const;
      const [od, teeth, td, t, tipLand, rake, hubDia, hubH, bore, kwW, kwD, rot, x, y, zz] = n(
        v,
        'outerDiameter', 'toothCount', 'toothDepth', 'thickness', 'tipLand', 'rakeAngle',
        'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'ratchet-wheel',
        outerDiameter: od,
        toothCount: Math.round(teeth),
        toothDepth: td,
        thickness: t,
        tipLand,
        rakeAngle: rake,
        hand,
        ...(hubH > 0 ? { hubDiameter: hubDia, hubHeight: hubH } : { hubHeight: 0 }),
        ...(bore > 0
          ? {
              boreDiameter: bore,
              ...(kwW > 0 && kwD > 0 ? { keywayWidth: kwW, keywayDepth: kwD } : {}),
            }
          : { boreDiameter: 0 }),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'geneva-wheel',
    label: 'Geneva Wheel',
    icon: 'cad-geneva-wheel',
    hint: 'A parametric external Geneva / Maltese-cross intermittent indexing wheel with exact radial drive slots, concave locking crescents, optional hub, and keyed shaft bore',
    group: 'create',
    keywords: 'geneva wheel maltese cross intermittent indexing rotary slot crescent dwell mechanism',
    available: () => ok,
    fields: () => GENEVA_WHEEL_FIELDS,
    defaults: ctx => ({
      slotCount: 6,
      centerDistance: 60,
      pinDiameter: 6,
      slotClearance: 0.2,
      thickness: 8,
      lockingRadius: 0,
      hubDiameter: 24,
      hubHeight: 8,
      boreDiameter: 10,
      keywayWidth: 3,
      keywayDepth: 1.4,
      rotation: 0,
      ...beside(ctx, 55),
    }),
    handles: (_, v): HandleSpec[] => {
      const [slots, cDist, pinD, clr, t, hubH, x, y, zz] = n(
        v,
        'slotCount', 'centerDistance', 'pinDiameter', 'slotClearance', 'thickness', 'hubHeight', 'x', 'y', 'z',
      );
      const nSlots = Math.max(3, Math.min(12, Math.round(slots || 6)));
      const alpha = Math.PI / nSlots;
      const rOut = Math.hypot(cDist * Math.cos(alpha), pinD / 2 + Math.max(0, clr));
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('centerDistance', [x + rOut, y, zz + t / 2], X, { scale: 1 / Math.max(0.4, Math.cos(alpha)), min: 24 }),
        arrow('thickness', [x, y + Math.max(8, rOut * 0.65), zz + t], Z, { scale: 1, min: 1.5 }),
      ];
      if (hubH > 0) {
        out.push(arrow('hubHeight', [x, y, zz + t + hubH], Z, { scale: 1, min: 0 }));
      } else {
        out.push(arrow('pinDiameter', [x + rOut * 0.75, y + pinD / 2, zz + t], Y, { scale: 2, min: 2 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const [slots, cDist, pinD, clr, t, lockR, hubDia, hubH, bore, kwW, kwD, rot, x, y, zz] = n(
        v,
        'slotCount', 'centerDistance', 'pinDiameter', 'slotClearance', 'thickness', 'lockingRadius',
        'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'geneva-wheel',
        slotCount: Math.round(slots),
        centerDistance: cDist,
        pinDiameter: pinD,
        slotClearance: clr,
        thickness: t,
        ...(lockR > 0 ? { lockingRadius: lockR } : {}),
        ...(hubH > 0 ? { hubDiameter: hubDia, hubHeight: hubH } : { hubHeight: 0 }),
        ...(bore > 0
          ? {
              boreDiameter: bore,
              ...(kwW > 0 && kwD > 0 ? { keywayWidth: kwW, keywayDepth: kwD } : {}),
            }
          : { boreDiameter: 0 }),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'handwheel',
    label: 'Handwheel',
    icon: 'cad-handwheel',
    hint: 'A DIN 950 spoked machine handwheel with chamfered circular rim, 2–6 radial spokes, keyed hub, and optional revolving crank handle',
    group: 'create',
    keywords: 'handwheel din 950 spoked wheel crank handle valve leadscrew machine wheel grip',
    available: () => ok,
    fields: () => HANDWHEEL_FIELDS,
    defaults: ctx => ({
      outerDiameter: 100,
      rimDiameter: 14,
      spokeCount: 3,
      spokeWidth: 10,
      spokeThickness: 8,
      hubDiameter: 28,
      hubHeight: 24,
      boreDiameter: 12,
      keywayWidth: 4,
      keywayDepth: 1.8,
      handleHeight: 36,
      handleDiameter: 14,
      rotation: 0,
      ...beside(ctx, 60),
    }),
    handles: (_, v): HandleSpec[] => {
      const [od, rimD, spokes, hubH, hH, rotDeg, x, y, zz] = n(
        v,
        'outerDiameter', 'rimDiameter', 'spokeCount', 'hubHeight', 'handleHeight', 'rotation', 'x', 'y', 'z',
      );
      const rOut = Math.max(20, od / 2);
      const rRimC = Math.max(10, rOut - rimD / 2);
      const zRimC = Math.max(rimD / 2, hubH - rimD / 2);
      const zRimTop = zRimC + rimD / 2;
      const nSpokes = Math.max(2, Math.min(6, Math.round(spokes || 3)));
      const hAng = Math.PI / nSpokes + ((rotDeg || 0) * Math.PI) / 180;
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('outerDiameter', [x + rOut, y, zz + zRimC], X, { scale: 2, min: 40 }),
        arrow('hubHeight', [x, y, zz + hubH], Z, { scale: 1, min: 8 }),
      ];
      if (hH > 0) {
        out.push(arrow('handleHeight', [x + rRimC * Math.cos(hAng), y + rRimC * Math.sin(hAng), zz + zRimTop + hH], Z, { scale: 1, min: 0 }));
      } else {
        out.push(arrow('rimDiameter', [x, y + rRimC, zz + zRimTop], Z, { scale: 2, min: 6 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const [od, rimD, spokes, sw, st, hDia, hH, bore, kwW, kwD, handleH, handleD, rot, x, y, zz] = n(
        v,
        'outerDiameter', 'rimDiameter', 'spokeCount', 'spokeWidth', 'spokeThickness',
        'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth',
        'handleHeight', 'handleDiameter', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'handwheel',
        outerDiameter: od,
        rimDiameter: rimD,
        spokeCount: Math.round(spokes),
        spokeWidth: sw,
        spokeThickness: st,
        hubDiameter: hDia,
        hubHeight: hH,
        ...(bore > 0
          ? {
              boreDiameter: bore,
              ...(kwW > 0 && kwD > 0 ? { keywayWidth: kwW, keywayDepth: kwD } : {}),
            }
          : { boreDiameter: 0 }),
        ...(handleH > 0 ? { handleHeight: handleH, handleDiameter: handleD } : { handleHeight: 0 }),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'eye-bolt',
    label: 'Eye Bolt',
    icon: 'cad-eye-bolt',
    hint: 'A DIN 580 forged shoulder lifting eye bolt with stud shank or DIN 582 lifting eye nut with tapped base bore',
    group: 'create',
    keywords: 'eye bolt eye nut lifting ring din 580 din 582 hoist shackle shoulder anchor hardware',
    available: () => ok,
    fields: () => EYE_BOLT_FIELDS,
    defaults: ctx => ({
      style: 'bolt',
      eyeInnerDiameter: 28,
      ringDiameter: 10,
      shoulderDiameter: 28,
      shoulderHeight: 12,
      shankDiameter: 12,
      shankLength: 22,
      boreDiameter: 10,
      boreDepth: 10,
      rotation: 0,
      ...beside(ctx, 28),
    }),
    handles: (_, v): HandleSpec[] => {
      const [eyeD, ringD, shD, shH, shankL, rotDeg, x, y, zz] = n(
        v,
        'eyeInnerDiameter', 'ringDiameter', 'shoulderDiameter', 'shoulderHeight', 'shankLength', 'rotation', 'x', 'y', 'z',
      );
      const rRing = Math.max(2, ringD / 2);
      const rMajor = Math.max(4, eyeD / 2) + rRing;
      const embed = Math.min(shH * 0.45, rRing * 0.65);
      const zCenter = shH - embed + rMajor;
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const rx: V3 = [Math.cos(rad), Math.sin(rad), 0];
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('eyeInnerDiameter', [x + rx[0] * (eyeD / 2), y + rx[1] * (eyeD / 2), zz + zCenter], rx, { scale: 2, min: 8 }),
        arrow('ringDiameter', [x, y, zz + zCenter + rMajor + rRing], Z, { scale: 2, min: 4 }),
      ];
      if (v.style === 'nut') {
        out.push(arrow('shoulderDiameter', [x + rx[0] * (shD / 2), y + rx[1] * (shD / 2), zz + shH / 2], rx, { scale: 2, min: 10 }));
      } else {
        out.push(arrow('shankLength', [x, y, zz - shankL], [0, 0, -1], { scale: 1, min: 4 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const style = v.style === 'nut' ? 'nut' as const : 'bolt' as const;
      const [eyeD, ringD, shD, shH, shankD, shankL, boreD, boreDep, rot, x, y, zz] = n(
        v,
        'eyeInnerDiameter', 'ringDiameter', 'shoulderDiameter', 'shoulderHeight',
        'shankDiameter', 'shankLength', 'boreDiameter', 'boreDepth', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'eye-bolt',
        style,
        eyeInnerDiameter: eyeD,
        ringDiameter: ringD,
        shoulderDiameter: shD,
        shoulderHeight: shH,
        ...(style === 'bolt' ? { shankDiameter: shankD, shankLength: shankL } : { boreDiameter: boreD, boreDepth: boreDep }),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'shaft-collar',
    label: 'Shaft Collar',
    icon: 'cad-shaft-collar',
    hint: 'A single-split clamping shaft collar with radial saw-cut slit & tangential bolt or DIN 705 set-screw shaft collar',
    group: 'create',
    keywords: 'shaft collar clamping split din 705 set screw stop ring lock collar shaft stop',
    available: () => ok,
    fields: () => SHAFT_COLLAR_FIELDS,
    defaults: ctx => ({
      style: 'split-clamp',
      boreDiameter: 20,
      outerDiameter: 40,
      width: 14,
      chamfer: 1.0,
      screwDiameter: 4.5,
      screwCount: 1,
      slitWidth: 2.0,
      rotation: 0,
      ...beside(ctx, 26),
    }),
    handles: (_, v): HandleSpec[] => {
      const [boreD, outD, w, x, y, zz] = n(v, 'boreDiameter', 'outerDiameter', 'width', 'x', 'y', 'z');
      const rBore = Math.max(1.5, boreD / 2);
      const rOut = Math.max(rBore + 3, outD / 2);
      return [
        puck([x, y, zz]),
        arrow('outerDiameter', [x - rOut, y, zz + w / 2], [-1, 0, 0], { scale: 2, min: 8 }),
        arrow('boreDiameter', [x, y + rBore, zz + w], Y, { scale: 2, min: 3 }),
        arrow('width', [x, y - (rBore + rOut) / 2, zz + w], Z, { scale: 1, min: 4 }),
      ];
    },
    build: (ctx, v) => {
      const style = v.style === 'set-screw' ? 'set-screw' as const : 'split-clamp' as const;
      const [boreD, outD, w, cham, screwD, screwN, slitW, rot, x, y, zz] = n(
        v,
        'boreDiameter', 'outerDiameter', 'width', 'chamfer', 'screwDiameter', 'screwCount', 'slitWidth', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'shaft-collar',
        style,
        boreDiameter: boreD,
        outerDiameter: outD,
        width: w,
        chamfer: cham,
        screwDiameter: screwD,
        ...(style === 'set-screw' ? { screwCount: Math.round(screwN) } : { slitWidth: slitW }),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'bellcrank',
    label: 'Bellcrank',
    icon: 'cad-bellcrank',
    hint: 'A parametric 60°–180° bellcrank or rocker lever arm with coaxial pivot hub, end pin bores, optional keyway, and optional stroke-adjustment slot',
    group: 'create',
    keywords: 'bellcrank rocker arm lever linkage crank link slotted arm pivot mechanism',
    available: () => ok,
    fields: () => BELLCRANK_FIELDS,
    defaults: ctx => ({
      armAngle: 90,
      arm1Length: 55,
      arm2Length: 45,
      thickness: 8,
      pivotOuterDiameter: 24,
      pivotBoreDiameter: 10,
      endOuterDiameter: 16,
      endBoreDiameter: 6,
      hubHeight: 6,
      slotLength: 0,
      slotWidth: 5,
      keywayWidth: 3,
      keywayDepth: 1.4,
      rotation: 0,
      ...beside(ctx, 50),
    }),
    handles: (_, v): HandleSpec[] => {
      const [armDeg, l1, l2, t, hubH, rotDeg, x, y, zz] = n(
        v,
        'armAngle', 'arm1Length', 'arm2Length', 'thickness', 'hubHeight', 'rotation', 'x', 'y', 'z',
      );
      const r0 = ((rotDeg || 0) * Math.PI) / 180;
      const r2 = r0 + ((armDeg || 90) * Math.PI) / 180;
      const d1: V3 = [Math.cos(r0), Math.sin(r0), 0];
      const d2: V3 = [Math.cos(r2), Math.sin(r2), 0];
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('arm1Length', [x + d1[0] * l1, y + d1[1] * l1, zz + t / 2], d1, { scale: 1, min: 16 }),
        arrow('arm2Length', [x + d2[0] * l2, y + d2[1] * l2, zz + t / 2], d2, { scale: 1, min: 16 }),
      ];
      if (hubH > 0) {
        out.push(arrow('hubHeight', [x, y, zz + t + hubH], Z, { scale: 1, min: 0 }));
      } else {
        out.push(arrow('thickness', [x + d1[0] * (l1 * 0.5), y + d1[1] * (l1 * 0.5), zz + t], Z, { scale: 1, min: 2 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const [armDeg, l1, l2, t, pOD, pBore, eOD, eBore, hubH, sLen, sW, kwW, kwD, rot, x, y, zz] = n(
        v,
        'armAngle', 'arm1Length', 'arm2Length', 'thickness', 'pivotOuterDiameter', 'pivotBoreDiameter',
        'endOuterDiameter', 'endBoreDiameter', 'hubHeight', 'slotLength', 'slotWidth',
        'keywayWidth', 'keywayDepth', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'bellcrank',
        armAngle: armDeg,
        arm1Length: l1,
        arm2Length: l2,
        thickness: t,
        pivotOuterDiameter: pOD,
        pivotBoreDiameter: pBore,
        endOuterDiameter: eOD,
        endBoreDiameter: eBore,
        hubHeight: hubH,
        ...(sLen > 0 ? { slotLength: sLen, slotWidth: sW } : {}),
        ...(pBore > 0 && kwW > 0 && kwD > 0 ? { keywayWidth: kwW, keywayDepth: kwD } : {}),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 't-slot-nut',
    label: 'T-Slot Nut',
    icon: 'cad-t-slot-nut',
    hint: 'A DIN 508 machined T-slot nut or 2020/4040 aluminum extrusion profile drop-in T-nut with locating neck and coaxial center bore',
    group: 'create',
    keywords: 't-slot nut t nut tnut din 508 extrusion 2020 3030 4040 aluminum profile slot fastener fixture table',
    available: () => ok,
    fields: () => T_SLOT_NUT_FIELDS,
    defaults: ctx => ({
      ...T_SLOT_NUT_DEFAULTS_BASE,
      ...beside(ctx, 20),
    }),
    handles: (_, v): HandleSpec[] => {
      const [fw, ft, nw, nh, len, boreD, rotDeg, x, y, zz] = n(
        v,
        'flangeWidth', 'flangeThickness', 'neckWidth', 'neckHeight', 'length', 'boreDiameter', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: [number, number, number] = [cs, sn, 0];
      const ry: [number, number, number] = [-sn, cs, 0];
      const zFlangeMid = zz + Math.max(1, ft / 2);
      const zTop = zz + ft + nh;
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('flangeWidth', [x + rx[0] * (fw / 2), y + rx[1] * (fw / 2), zFlangeMid], rx, { scale: 2, min: 8 }),
        arrow('length', [x + ry[0] * (len / 2), y + ry[1] * (len / 2), zFlangeMid], ry, { scale: 2, min: 8 }),
        arrow('neckHeight', [x, y, zTop], Z, { scale: 1, min: 1.5 }),
      ];
      if (boreD > 0) {
        out.push(arrow('boreDiameter', [x + rx[0] * (boreD / 2), y + rx[1] * (boreD / 2), zTop], rx, { scale: 2, min: 0 }));
      } else {
        out.push(arrow('neckWidth', [x + rx[0] * (nw / 2), y + rx[1] * (nw / 2), zz + ft + nh / 2], rx, { scale: 2, min: 4 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const style = v.style === 'extrusion' ? 'extrusion' as const : 'din-508' as const;
      const [fw, ft, nw, nh, len, boreD, boreDep, bev, rot, x, y, zz] = n(
        v,
        'flangeWidth', 'flangeThickness', 'neckWidth', 'neckHeight', 'length',
        'boreDiameter', 'boreDepth', 'neckBevel', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 't-slot-nut',
        style,
        flangeWidth: fw,
        flangeThickness: ft,
        neckWidth: nw,
        neckHeight: nh,
        length: len,
        boreDiameter: boreD,
        ...(boreD > 0 && boreDep > 0 ? { boreDepth: boreDep } : {}),
        neckBevel: bev,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'clevis-fork',
    label: 'Clevis Fork',
    icon: 'cad-clevis-fork',
    hint: 'A DIN 71752 / ISO 8140 U-yoke clevis fork rod end with rounded ears, mating tang slot, transverse pin bore, and coaxial rear shank',
    group: 'create',
    keywords: 'clevis fork yoke rod end linkage pin bore pneumatic cylinder din 71752 iso 8140 u-fork',
    available: () => ok,
    fields: () => CLEVIS_FORK_FIELDS,
    defaults: ctx => ({
      ...CLEVIS_FORK_DEFAULTS_BASE,
      ...beside(ctx, 26),
    }),
    handles: (_, v): HandleSpec[] => {
      const [fl, fw, fh, sd, sl, rotDeg, x, y, zz] = n(
        v,
        'forkLength', 'forkWidth', 'forkHeight', 'shankDiameter', 'shankLength', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const rxNeg: V3 = [-cs, -sn, 0];
      const zMid = zz + Math.max(fh, sl > 0 ? sd : 0) / 2;
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('forkLength', [x + rx[0] * fl, y + rx[1] * fl, zMid], rx, { scale: 1, min: 16 }),
        arrow('forkWidth', [x + rx[0] * (fl * 0.5) + ry[0] * (fw / 2), y + rx[1] * (fl * 0.5) + ry[1] * (fw / 2), zMid], ry, { scale: 2, min: 8 }),
        arrow('forkHeight', [x + rx[0] * (fl * 0.5), y + rx[1] * (fl * 0.5), zMid + fh / 2], Z, { scale: 2, min: 8 }),
      ];
      if (sl > 0) {
        out.push(arrow('shankLength', [x + rxNeg[0] * sl, y + rxNeg[1] * sl, zMid], rxNeg, { scale: 1, min: 0 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const [fl, fw, fh, sw, sdep, pinD, sd, sl, rodD, rodDep, rot, x, y, zz] = n(
        v,
        'forkLength', 'forkWidth', 'forkHeight', 'slotWidth', 'slotDepth',
        'pinBoreDiameter', 'shankDiameter', 'shankLength', 'rodBoreDiameter', 'rodBoreDepth',
        'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'clevis-fork',
        forkLength: fl,
        forkWidth: fw,
        forkHeight: fh,
        slotWidth: sw,
        slotDepth: sdep,
        pinBoreDiameter: pinD,
        shankDiameter: sd,
        shankLength: sl,
        ...(sl > 0 ? { rodBoreDiameter: rodD } : { rodBoreDiameter: 0 }),
        ...(sl > 0 && rodD > 0 ? { rodBoreDepth: rodDep } : {}),
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'turnbuckle',
    label: 'Turnbuckle',
    icon: 'cad-turnbuckle',
    hint: 'An open-body forged rigging turnbuckle or machined hexagonal tensioner sleeve with central wrench window and coaxial rod bores',
    group: 'create',
    keywords: 'turnbuckle tensioner sleeve rigging open body hex linkage tie rod pushrod adjuster',
    available: () => ok,
    fields: () => TURNBUCKLE_FIELDS,
    defaults: ctx => ({
      ...TURNBUCKLE_DEFAULTS_BASE,
      ...beside(ctx, 48),
    }),
    handles: (_, v): HandleSpec[] => {
      const [bl, bw, bh, wl, bd, bossL, rotDeg, x, y, zz] = n(
        v,
        'bodyLength', 'bodyWidth', 'bodyHeight', 'windowLength', 'bossDiameter', 'bossLength', 'rotation', 'x', 'y', 'z',
      );
      const isHex = v.style === 'hex-body';
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const zMid = zz + (isHex ? bw / 2 : Math.max(bh, bossL > 0 ? bd : 0) / 2);
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('bodyLength', [x + rx[0] * (bl / 2), y + rx[1] * (bl / 2), zMid], rx, { scale: 2, min: 32 }),
        arrow('bodyWidth', [x + ry[0] * (bw / 2), y + ry[1] * (bw / 2), zMid], ry, { scale: 2, min: 10 }),
      ];
      if (!isHex) {
        out.push(arrow('windowLength', [x + rx[0] * (wl / 2), y + rx[1] * (wl / 2), zMid + bh / 2], rx, { scale: 2, min: 10 }));
        out.push(arrow('bodyHeight', [x, y + ry[1] * (bw / 2), zMid + bh / 2], Z, { scale: 2, min: 6 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const style = v.style === 'hex-body' ? 'hex-body' as const : 'open-body' as const;
      const [bl, bw, bh, wl, ww, bd, bossL, boreD, rot, x, y, zz] = n(
        v,
        'bodyLength', 'bodyWidth', 'bodyHeight', 'windowLength', 'windowWidth',
        'bossDiameter', 'bossLength', 'boreDiameter', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'turnbuckle',
        style,
        bodyLength: bl,
        bodyWidth: bw,
        ...(style === 'open-body'
          ? { bodyHeight: bh, windowLength: wl, windowWidth: ww, bossDiameter: bd, bossLength: bossL }
          : { windowWidth: Math.min(ww, Math.max(0, bw - 4.5)) }),
        boreDiameter: boreD,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'jaw-coupling',
    label: 'Jaw Coupling',
    icon: 'cad-jaw-coupling',
    hint: 'A Lovejoy / Rotex curved-jaw spider coupling hub with 3 or 4 axial interlocking drive jaws, keyed shaft bore, and radial set-screw bore',
    group: 'create',
    keywords: 'jaw coupling lovejoy rotex spider flexible shaft hub keyway set screw servo stepper cnc',
    available: () => ok,
    fields: () => JAW_COUPLING_FIELDS,
    defaults: ctx => ({
      ...JAW_COUPLING_DEFAULTS_BASE,
      ...beside(ctx, 26),
    }),
    handles: (_, v): HandleSpec[] => {
      const [od, hl, jh, boreD, rotDeg, x, y, zz] = n(
        v,
        'outerDiameter', 'hubLength', 'jawHeight', 'boreDiameter', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const out: HandleSpec[] = [
        puck([x, y, zz]),
        arrow('outerDiameter', [x + rx[0] * (od / 2), y + rx[1] * (od / 2), zz + hl / 2], rx, { scale: 2, min: 18 }),
        arrow('hubLength', [x + ry[0] * (od / 2), y + ry[1] * (od / 2), zz + hl], Z, { scale: 1, min: 6 }),
        arrow('jawHeight', [x + rx[0] * (od * 0.42), y + rx[1] * (od * 0.42), zz + hl + jh], Z, { scale: 1, min: 4 }),
      ];
      if (boreD > 0) {
        out.push(arrow('boreDiameter', [x + rx[0] * (boreD / 2), y + rx[1] * (boreD / 2), zz + hl], rx, { scale: 2, min: 0 }));
      }
      return out;
    },
    build: (ctx, v) => {
      const [od, hl, jh, jc, jid, jfr, boreD, kwW, kwD, ssD, rot, x, y, zz] = n(
        v,
        'outerDiameter', 'hubLength', 'jawHeight', 'jawCount', 'jawInnerDiameter', 'jawFillRatio',
        'boreDiameter', 'keywayWidth', 'keywayDepth', 'setScrewDiameter', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'jaw-coupling',
        outerDiameter: od,
        hubLength: hl,
        jawHeight: jh,
        jawCount: Math.round(jc),
        jawInnerDiameter: jid,
        jawFillRatio: jfr,
        boreDiameter: boreD,
        ...(boreD > 0 && kwW > 0 && kwD > 0 ? { keywayWidth: kwW, keywayDepth: kwD } : {}),
        setScrewDiameter: ssD,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'pillow-block',
    label: 'Pillow Block',
    icon: 'cad-pillow-block',
    hint: 'A bolted pedestal pillow-block bearing housing with rounded mounting foot, slotted bolt holes, coaxial arch bearing bore, and top lubrication boss',
    group: 'create',
    keywords: 'pillow block bearing housing pedestal ucp plummer block shaft mount flange foot grease boss',
    available: () => ok,
    fields: () => PILLOW_BLOCK_FIELDS,
    defaults: ctx => ({
      ...PILLOW_BLOCK_DEFAULTS_BASE,
      ...beside(ctx, 64),
    }),
    handles: (_, v): HandleSpec[] => {
      const [boreD, houseD, centerH, houseW, baseL, baseT, bossH, rotDeg, x, y, zz] = n(
        v,
        'boreDiameter', 'housingOuterDiameter', 'centerHeight', 'housingWidth',
        'baseLength', 'baseThickness', 'greaseBossHeight', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const crownZ = zz + centerH + houseD / 2 + Math.max(0, bossH);
      return [
        puck([x, y, zz]),
        arrow('baseLength', [x + rx[0] * (baseL / 2), y + rx[1] * (baseL / 2), zz + baseT / 2], rx, { scale: 2, min: 30 }),
        arrow('centerHeight', [x, y, crownZ], Z, { scale: 1, min: 12 }),
        arrow('housingWidth', [x + ry[0] * (houseW / 2), y + ry[1] * (houseW / 2), zz + centerH], ry, { scale: 2, min: 8 }),
        arrow('boreDiameter', [x + rx[0] * (boreD / 2) + ry[0] * (houseW / 2), y + rx[1] * (boreD / 2) + ry[1] * (houseW / 2), zz + centerH], rx, { scale: 2, min: 6 }),
      ];
    },
    build: (ctx, v) => {
      const [boreD, houseD, centerH, houseW, baseL, baseW, baseT, boltS, boltD, slotL, bossH, rot, x, y, zz] = n(
        v,
        'boreDiameter', 'housingOuterDiameter', 'centerHeight', 'housingWidth',
        'baseLength', 'baseWidth', 'baseThickness',
        'boltSpacing', 'boltHoleDiameter', 'boltSlotLength', 'greaseBossHeight',
        'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'pillow-block',
        boreDiameter: boreD,
        housingOuterDiameter: houseD,
        centerHeight: centerH,
        housingWidth: houseW,
        baseLength: baseL,
        baseWidth: baseW,
        baseThickness: baseT,
        boltSpacing: boltS,
        boltHoleDiameter: boltD,
        boltSlotLength: slotL,
        greaseBossHeight: bossH,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'frame-corner-bracket',
    label: 'Corner Bracket',
    icon: 'cad-frame-corner-bracket',
    hint: 'A 90° gusseted structural frame corner L-bracket with twin flush side ribs or center web and slotted mounting bores on both legs',
    group: 'create',
    keywords: 'corner bracket l-bracket gusset frame extrusion 4040 8020 rexroth angle bracket connector structural',
    available: () => ok,
    fields: () => CORNER_BRACKET_FIELDS,
    defaults: ctx => ({
      ...CORNER_BRACKET_DEFAULTS_BASE,
      ...beside(ctx, 26),
    }),
    handles: (_, v): HandleSpec[] => {
      const [legL, legH, w, wallT, rotDeg, x, y, zz] = n(
        v,
        'legLength', 'legHeight', 'width', 'wallThickness', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      return [
        puck([x, y, zz]),
        arrow('legLength', [x + rx[0] * legL, y + rx[1] * legL, zz + wallT / 2], rx, { scale: 1, min: 18 }),
        arrow('legHeight', [x + rx[0] * (wallT / 2), y + rx[1] * (wallT / 2), zz + legH], Z, { scale: 1, min: 18 }),
        arrow('width', [x + rx[0] * (legL * 0.5) + ry[0] * (w / 2), y + rx[1] * (legL * 0.5) + ry[1] * (w / 2), zz + wallT / 2], ry, { scale: 2, min: 12 }),
        arrow('wallThickness', [x + rx[0] * (legL - 3), y + rx[1] * (legL - 3), zz + wallT], Z, { scale: 1, min: 2.5 }),
      ];
    },
    build: (ctx, v) => {
      const gussetStyle = v.gussetStyle === 'center' ? 'center' as const : v.gussetStyle === 'none' ? 'none' as const : 'twin-side' as const;
      const holesPerLeg: 1 | 2 = Number(v.holesPerLeg) === 2 ? 2 : 1;
      const [legL, legH, w, wallT, gusT, boltD, slotL, rot, x, y, zz] = n(
        v,
        'legLength', 'legHeight', 'width', 'wallThickness', 'gussetThickness',
        'boltDiameter', 'slotLength', 'rotation', 'x', 'y', 'z',
      );
      return withNode(ctx.doc, {
        kind: 'frame-corner-bracket',
        gussetStyle,
        legLength: legL,
        legHeight: legH,
        width: w,
        wallThickness: wallT,
        ...(gussetStyle !== 'none' ? { gussetThickness: gusT } : {}),
        boltDiameter: boltD,
        slotLength: slotL,
        holesPerLeg,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'wing-nut',
    label: 'Wing Nut',
    icon: 'cad-wing-nut',
    hint: 'An ergonomic butterfly wing nut with central tapped barrel, optional seating washer flange, and twin sweeping rounded grip wings',
    group: 'create',
    keywords: 'wing nut butterfly thumb nut fastener hand clamp quick release din 315 hardware',
    available: () => ok,
    fields: () => WING_NUT_FIELDS,
    defaults: ctx => ({
      ...WING_NUT_DEFAULTS_BASE,
      ...beside(ctx, 28),
    }),
    handles: (_, v): HandleSpec[] => {
      const [hubD, hubH, span, wingH, _wingT, rotDeg, x, y, zz] = n(
        v,
        'hubDiameter', 'hubHeight', 'wingSpan', 'wingHeight', 'wingThickness', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const tipR = Number(v.wingTipRadius ?? 6.5);
      return [
        puck([x, y, zz]),
        arrow('wingSpan', [x + rx[0] * (span / 2), y + rx[1] * (span / 2), zz + Math.max(4, wingH - tipR)], rx, { scale: 2, min: hubD + 8 }),
        arrow('wingHeight', [x + rx[0] * (span / 2 - tipR), y + rx[1] * (span / 2 - tipR), zz + wingH], Z, { scale: 1, min: Math.ceil(hubH * 0.85) }),
        arrow('hubDiameter', [x + ry[0] * (hubD / 2), y + ry[1] * (hubD / 2), zz + hubH * 0.5], ry, { scale: 2, min: 6 }),
        arrow('hubHeight', [x, y, zz + hubH], Z, { scale: 1, min: 4 }),
      ];
    },
    build: (ctx, v) => {
      const [boreD, boreDepth, hubD, hubH, flD, flH, span, wingH, wingT, tipR, rot, x, y, zz] = n(
        v,
        'boreDiameter', 'boreDepth', 'hubDiameter', 'hubHeight',
        'flangeDiameter', 'flangeHeight', 'wingSpan', 'wingHeight', 'wingThickness', 'wingTipRadius',
        'rotation', 'x', 'y', 'z',
      );
      if (!(hubD >= 6 && hubH >= 4 && span >= hubD + 8 && wingH >= hubH * 0.85 && wingT >= 1.5 && tipR >= 1.5)) {
        throw refusal('PRIMITIVE_SIZE', 'Wing Nut requires hub Ø ≥ 6 mm, hub height ≥ 4 mm, span ≥ hub Ø + 8 mm, and wing thickness ≥ 1.5 mm.');
      }
      return withNode(ctx.doc, {
        kind: 'wing-nut',
        boreDiameter: boreD,
        ...(boreD > 0 && boreDepth > 0 ? { boreDepth } : {}),
        hubDiameter: hubD,
        hubHeight: hubH,
        ...(flH > 0 && flD > hubD + 0.4 ? { flangeDiameter: flD, flangeHeight: flH } : { flangeHeight: 0 }),
        wingSpan: span,
        wingHeight: wingH,
        wingThickness: wingT,
        wingTipRadius: tipR,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'rod-end',
    label: 'Rod End',
    icon: 'cad-rod-end',
    hint: 'An ISO 12240-4 spherical rod end bearing (Heim joint) with protruding inner ball race, forged eye, hex wrench collar, and male or female shank',
    group: 'create',
    keywords: 'rod end heim joint spherical bearing rose joint linkage tie rod clevis actuator robotics suspension',
    available: () => ok,
    fields: () => ROD_END_FIELDS,
    defaults: ctx => ({
      ...ROD_END_DEFAULTS_BASE,
      ...beside(ctx, 26),
    }),
    handles: (_, v): HandleSpec[] => {
      const [boreD, ballW, headD, cToEnd, shankD, rotDeg, x, y, zz] = n(
        v,
        'boreDiameter', 'ballWidth', 'headDiameter', 'centerToEnd', 'shankDiameter', 'rotation', 'x', 'y', 'z',
      );
      const rad = ((rotDeg || 0) * Math.PI) / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const rx: V3 = [cs, sn, 0];
      const ry: V3 = [-sn, cs, 0];
      const zMid = zz + ballW / 2;
      return [
        puck([x, y, zz]),
        arrow('centerToEnd', [x + rx[0] * cToEnd, y + rx[1] * cToEnd, zMid], rx, { scale: 1, min: Math.ceil(headD / 2 + 10) }),
        arrow('headDiameter', [x + ry[0] * (headD / 2), y + ry[1] * (headD / 2), zMid], ry, { scale: 2, min: boreD + 6 }),
        arrow('ballWidth', [x, y, zz + ballW], Z, { scale: 1, min: 4 }),
        arrow('shankDiameter', [x + rx[0] * (cToEnd - 4) + ry[0] * (shankD / 2), y + rx[1] * (cToEnd - 4) + ry[1] * (shankD / 2), zMid], ry, { scale: 2, min: 4 }),
      ];
    },
    build: (ctx, v) => {
      const shankStyle = v.shankStyle === 'female' ? 'female' as const : 'male' as const;
      const [boreD, ballW, headD, headT, cToEnd, shankD, shankBoreD, shankBoreDepth, wrenchFlat, rot, x, y, zz] = n(
        v,
        'boreDiameter', 'ballWidth', 'headDiameter', 'headThickness', 'centerToEnd', 'shankDiameter',
        'shankBoreDiameter', 'shankBoreDepth', 'wrenchFlat', 'rotation', 'x', 'y', 'z',
      );
      if (!(boreD >= 3 && headT >= 4 && ballW >= headT && headD >= boreD + 6 && shankD >= 4 && cToEnd >= headD / 2 + 10)) {
        throw refusal('PRIMITIVE_SIZE', 'Rod End requires eye bore ≥ 3 mm, ball width ≥ eye thickness, eye Ø ≥ bore + 6 mm, and center-to-end ≥ eye radius + 10 mm.');
      }
      return withNode(ctx.doc, {
        kind: 'rod-end',
        shankStyle,
        boreDiameter: boreD,
        ballWidth: ballW,
        headDiameter: headD,
        headThickness: headT,
        centerToEnd: cToEnd,
        shankDiameter: shankD,
        ...(shankStyle === 'female' ? { shankBoreDiameter: shankBoreD, shankBoreDepth } : {}),
        wrenchFlat,
        ...(x !== 0 || y !== 0 ? { center: [x, y] as [number, number] } : {}),
        ...(zz !== 0 ? { from: zz } : {}),
        ...(rot !== 0 ? { rotation: rot } : {}),
      });
    },
  },
  {
    id: 'gear-mesh', label: 'Meshing gear', icon: 'cad-gear', hint: 'A spur gear meshing with the selected one: beside it at the centre distance, turned to mesh, following its turn — or, with an internal gear selected, a pinion inside it; with a bevel gear selected, its mate (the same apex, the shaft angle toward the direction)', group: 'create', keywords: 'gear mesh mate pair wheel pinion train ratio planet internal ring bevel',
    available: ctx => pickedGearNode(ctx) !== null ? ok : { ok: false as const, reason: 'Select one spur, internal or bevel gear to mesh with.' },
    // (A bevel gear's mate: its teeth are the selected gear's mate's — the direction and bore only.)
    fields: ctx => bevelPicked(ctx) ? BEVEL_MESH_FIELDS : SPUR_MESH_FIELDS,
    // (Inside a ring: 2/5 of its teeth by default — 24 in 60, clear of the interference conditions.)
    defaults: (ctx): Values => { const p = pickedGearNode(ctx); if (p?.node.kind === 'bevel-gear') return { dir: 0, bore: 8 }; return { teeth: p ? p.node.kind === 'internal-gear' ? Math.max(6, Math.round(0.4 * p.node.teeth)) : Math.min(200, 2 * p.node.teeth) : 40, dir: 0, shift: 0, bore: 8 }; },
    handles: (ctx, v): HandleSpec[] => {
      const p = pickedGearNode(ctx);
      if (!p) return [];
      const [cx, cy] = p.node.center, cz = Number(p.node.from ?? 0) + Number(p.node.faceWidth ?? 10) / 2;
      const m = Number(p.node.module) || 2, z1 = Number(p.node.teeth) || 20, z2 = Number(v.teeth) || z1;
      const dist = p.node.kind === 'internal-gear' ? Math.max(12, Math.abs(z1 - z2) * m / 2) : Math.max(15, (z1 + z2) * m / 2);
      const rad = (Number(v.dir) || 0) * Math.PI / 180;
      return [
        { key: 'dir', at: [cx + Math.cos(rad) * dist, cy + Math.sin(rad) * dist, cz], dir: [-Math.sin(rad), Math.cos(rad), 0], min: -360, max: 360, step: 5, arc: { centre: [cx, cy, cz], axis: Z, from: [cx + dist, cy, cz] } },
      ];
    },
    build: (ctx, v) => {
      const bevel = bevelPicked(ctx);
      if (bevel) {
        const [dir, bore] = n(v, 'dir', 'bore'), g = bevel.node;
        return withNode(ctx.doc, { kind: 'bevel-gear', module: g.module, teeth: g.mateTeeth, mateTeeth: g.teeth, ...(g.shaftAngle !== undefined ? { shaftAngle: g.shaftAngle } : {}), faceWidth: g.faceWidth, ...(bore > 0 ? { bore } : {}), ...(g.thicknessReduction !== undefined ? { thicknessReduction: g.thicknessReduction } : {}), center: [0, 0], mesh: { gear: bevel.index, ...(dir ? { direction: dir } : {}) }, generator: 'bevel-gear@0' });
      }
      const ring = pickedGearNode(ctx);
      if (ring && ring.node.kind === 'internal-gear') {
        const [z, dir, bore, shift] = n(v, 'teeth', 'dir', 'bore', 'shift');
        return withNode(ctx.doc, { kind: 'gear', module: ring.node.module, teeth: Math.round(z), faceWidth: ring.node.faceWidth, ...(shift ? { profileShift: shift } : {}), ...(bore > 0 ? { bore } : {}), ...(ring.node.thicknessReduction !== undefined ? { thicknessReduction: ring.node.thicknessReduction } : {}), center: [0, 0], mesh: { gear: ring.index, ...(dir ? { direction: dir } : {}) }, generator: 'spur-gear@1' });
      }
      const g = gearPicked(ctx); if (!g) throw refusal('GEAR_PICK', 'Select one spur gear or internal gear to mesh with.');
      const [z, dir, bore, shift] = n(v, 'teeth', 'dir', 'bore', 'shift');
      return withNode(ctx.doc, { kind: 'gear', module: g.node.module, teeth: Math.round(z), faceWidth: g.node.faceWidth, ...(shift ? { profileShift: shift } : {}), ...(bore > 0 ? { bore } : {}), ...(g.node.thicknessReduction !== undefined ? { thicknessReduction: g.node.thicknessReduction } : {}), center: [0, 0], mesh: { gear: g.index, ...(dir ? { direction: dir } : {}) }, generator: 'spur-gear@1' });
    },
  },
  {
    id: 'gear-rack', label: 'Gear rack', icon: 'cad-rack', hint: 'A rack (teeth on a bar): meshing with the selected gear — helical too, its teeth inclined, the opposite hand — under it and travelling with its turn; or on its own (straight). Its root has the basic rack\'s fillet (0.38 m)', group: 'create', keywords: 'rack gear linear pinion straight teeth bar slide',
    available: () => ok,
    // (Meshing with a selected gear: its module and face width; where it stands, from the gear.)
    fields: ctx => gearPicked(ctx) ? MESHED_RACK_FIELDS : FREE_RACK_FIELDS,
    defaults: (ctx): Values => { const g = gearPicked(ctx); return g ? { teeth: Math.max(4, Math.round(g.node.teeth * 0.8)), h: 4 * Number(g.node.module), dir: -90 } : { m: 2, teeth: 15, b: 10, h: 8, backlash: 0, ...beside(ctx, 10) }; },
    place: centred,
    handles: (ctx, v): HandleSpec[] => {
      const g = gearPicked(ctx);
      if (g) {
        const [cx, cy] = g.node.center, cz = Number(g.node.from ?? 0) + Number(g.node.faceWidth ?? 10) / 2;
        const r = Math.max(12, Number(g.node.module) * Number(g.node.teeth) / 2 + Number(v.h || 8));
        const rad = (Number(v.dir) || -90) * Math.PI / 180;
        const dx = Math.cos(rad), dy = Math.sin(rad);
        return [
          arrow('h', [cx + dx * r, cy + dy * r, cz], [dx, dy, 0]),
          { key: 'dir', at: [cx + dx * (r + 8), cy + dy * (r + 8), cz], dir: [-dy, dx, 0], min: -360, max: 360, step: 5, arc: { centre: [cx, cy, cz], axis: Z, from: [cx + r + 8, cy, cz] } },
        ];
      }
      const [b, h, x, y, zz] = n(v, 'b', 'h', 'x', 'y', 'z');
      return [puck([x, y, zz]), arrow('b', [x, y, zz + b], Z), arrow('h', [x, y - h, zz + b / 2], [0, -1, 0])];
    },
    build: (ctx, v) => {
      const g = gearPicked(ctx), [z, h] = n(v, 'teeth', 'h');
      if (g) {
        const dir = Number(v.dir);
        return withNode(ctx.doc, { kind: 'rack', module: g.node.module, teeth: Math.round(z), faceWidth: g.node.faceWidth, height: h, ...(g.node.thicknessReduction !== undefined ? { thicknessReduction: g.node.thicknessReduction } : {}), origin: [0, 0], mesh: { gear: g.index, ...(dir !== -90 ? { direction: dir } : {}) }, generator: 'spur-rack@1' });
      }
      const [m, b, backlash, x, y, zz] = n(v, 'm', 'b', 'backlash', 'x', 'y', 'z');
      return withNode(ctx.doc, { kind: 'rack', module: m, teeth: Math.round(z), faceWidth: b, height: h, ...(backlash > 0 ? { thicknessReduction: backlash } : {}), origin: [x, y], ...(zz ? { from: zz } : {}), generator: 'spur-rack@1' });
    },
  },
  {
    id: 'subd-torus', label: 'SubD torus', icon: 'cad-subd', hint: 'A smooth ring from a quad cage (SubD): its exact limit surface, B-spline faces', group: 'create', keywords: 'subd subdivision smooth cage organic ring freeform',
    available: () => ok,
    fields: () => SUBD_TORUS_FIELDS,
    defaults: ctx => ({ R: 20, r: 6, nu: 16, nv: 8, ...beside(ctx, 30) }),
    place: centred,
    handles: (_, v) => { const [R, r, x, y, z] = n(v, 'R', 'r', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('R', [x + R + r, y, z + r], X, { min: 1 }), arrow('r', [x + R, y, z + 2 * r], Z, { scale: 0.5 })]; },
    build: (ctx, v) => {
      const values = subdPrimitiveValues('subd-torus', v), { R, r, nu, nv, x, y, z } = values;
      const cage = torusCage(R, r, nu, nv, [x, y, z]);
      if (!cage.positions.every(Number.isFinite)) throw refusal('PRIMITIVE_SIZE', 'SubD primitive coordinates must remain finite.');
      return withNode(ctx.doc, { kind: 'subd', name: 'torus', cage, made: { command: 'subd-torus', values, nodes: 1 } });
    },
  },
  {
    id: 'subd-tube', label: 'SubD tube', icon: 'cad-subd', hint: 'A smooth thick-walled tube open at both ends from a quad cage (SubD): exact B-spline faces; insert holding loops to tighten its rims, extrude a lug from its wall', group: 'create', keywords: 'subd subdivision smooth cage organic tube pipe sleeve clamp collar ring freeform',
    available: () => ok,
    fields: () => SUBD_TUBE_FIELDS,
    defaults: ctx => ({ r: 20, ri: 17, h: 40, nu: 24, nh: 7, ...beside(ctx, 22) }),
    place: centred,
    handles: (_, v) => { const [r, ri, h, x, y, z] = n(v, 'r', 'ri', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z + h / 2], X, { min: 1 }), arrow('ri', [x - ri, y, z + h], [-1, 0, 0], { min: 0.5 }), arrow('h', [x + (r + ri) / 2, y, z + h], Z, { min: 1 })]; },
    build: (ctx, v) => {
      const values = subdPrimitiveValues('subd-tube', v), { r, ri, h, nu, nh, x, y, z } = values;
      const cage = tubeCage(r, ri, h, nu, nh, [x, y, z]);
      if (!cage.positions.every(Number.isFinite)) throw refusal('PRIMITIVE_SIZE', 'SubD primitive coordinates must remain finite.');
      return withNode(ctx.doc, { kind: 'subd', name: 'tube', cage, made: { command: 'subd-tube', values, nodes: 1 } });
    },
  },
  {
    id: 'subd-box', label: 'SubD box', icon: 'cad-subd', hint: 'A smooth block from a box cage (SubD): exact B-spline faces, G1 caps at its eight corners (extraordinary vertices)', group: 'create', keywords: 'subd subdivision smooth cage organic box block rounded freeform pebble',
    available: () => ok,
    fields: () => SUBD_BOX_FIELDS,
    defaults: ctx => ({ w: 30, d: 20, h: 16, n: 3, ...beside(ctx, 15) }),
    place: centred,
    handles: (_, v) => { const [w, d, h, x, y, z] = n(v, 'w', 'd', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('w', [x + w / 2, y, z + h / 2], X, { min: 1 }), arrow('d', [x, y + d / 2, z + h / 2], Y, { min: 1 }), arrow('h', [x, y, z + h], Z, { min: 1 })]; },
    build: (ctx, v) => {
      const [w, d, h] = n(v, 'w', 'd', 'h');
      return withNode(ctx.doc, { kind: 'subd', name: 'box', cage: boxCage(w, d, h, Math.round(Number(v.n)), n(v, 'x', 'y', 'z') as [number, number, number]) });
    },
  },
  {
    id: 'subd-sphere', label: 'SubD sphere', icon: 'cad-subd', hint: 'A smooth pure-quad sphere (quadball) from a projected cube cage (SubD): zero polar pinching, exact B-spline faces', group: 'create', keywords: 'subd subdivision sphere quadball ball organic dome freeform',
    available: () => ok,
    fields: () => SUBD_SPHERE_FIELDS,
    defaults: ctx => ({ r: 16, n: 2, ...beside(ctx, 18) }),
    place: centred,
    handles: (_, v) => { const [r, x, y, z] = n(v, 'r', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z + r], X, { min: 1 })]; },
    build: (ctx, v) => {
      const [r, x, y, z] = n(v, 'r', 'x', 'y', 'z');
      const segs = Math.max(1, Math.min(8, Math.round(Number(v.n) || 2)));
      if (!(Number.isFinite(r) && r > 0)) throw refusal('PRIMITIVE_SIZE', 'SubD sphere radius must be greater than 0 mm.');
      return withNode(ctx.doc, { kind: 'subd', name: 'sphere', cage: quadballCage(r, segs, [x, y, z]) });
    },
  },
  {
    id: 'subd-cylinder', label: 'SubD cylinder', icon: 'cad-subd', hint: 'A pure-quad capped cylinder (SubD): zero pole triangles, optional sharp creased ends, exact B-spline faces', group: 'create', keywords: 'subd subdivision cylinder capsule pill drum organic freeform',
    available: () => ok,
    fields: () => SUBD_CYLINDER_FIELDS,
    defaults: ctx => ({ r: 14, h: 30, n: 2, nh: 3, creased: 'no', ...beside(ctx, 18) }),
    place: centred,
    handles: (_, v) => { const [r, h, x, y, z] = n(v, 'r', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z + h / 2], X, { min: 1 }), arrow('h', [x, y, z + h], Z, { min: 1 })]; },
    build: (ctx, v) => {
      const [r, h, x, y, z] = n(v, 'r', 'h', 'x', 'y', 'z');
      const segs = Math.max(2, Math.min(8, Math.round(Number(v.n) || 2)));
      const rings = Math.max(1, Math.min(16, Math.round(Number(v.nh) || 3)));
      if (!(Number.isFinite(r) && r > 0)) throw refusal('PRIMITIVE_SIZE', 'SubD cylinder radius must be greater than 0 mm.');
      if (!(Number.isFinite(h) && h > 0)) throw refusal('PRIMITIVE_SIZE', 'SubD cylinder height must be greater than 0 mm.');
      return withNode(ctx.doc, { kind: 'subd', name: 'cylinder', cage: cylinderCage(r, h, segs, rings, [x, y, z], v.creased === 'yes') });
    },
  },
  {
    id: 'subd-cone', label: 'SubD cone', icon: 'cad-subd-cone', hint: 'A subdivision cone or frustum (SubD) with optional sharp creased rims and exact B-spline faces', group: 'create', keywords: 'subd subdivision cone frustum taper funnel nozzle organic freeform',
    available: () => ok,
    fields: () => SUBD_CONE_FIELDS,
    defaults: ctx => ({ r: 14, rt: 4, h: 30, n: 2, nh: 3, creased: 'no', ...beside(ctx, 18) }),
    place: centred,
    handles: (_, v) => {
      const [r, rt, h, x, y, z] = n(v, 'r', 'rt', 'h', 'x', 'y', 'z');
      return [
        puck([x, y, z]),
        arrow('r', [x + r, y, z], X, { min: 1 }),
        arrow('rt', [x + rt, y, z + h], X, { min: 0 }),
        arrow('h', [x, y, z + h], Z, { min: 1 }),
      ];
    },
    build: (ctx, v) => {
      const [r, rt, h, x, y, z] = n(v, 'r', 'rt', 'h', 'x', 'y', 'z');
      const segs = Math.max(2, Math.min(8, Math.round(Number(v.n) || 2)));
      const rings = Math.max(1, Math.min(16, Math.round(Number(v.nh) || 3)));
      if (!(Number.isFinite(r) && r > 0)) throw refusal('PRIMITIVE_SIZE', 'SubD cone base radius must be greater than 0 mm.');
      if (!(Number.isFinite(rt) && rt >= 0)) throw refusal('PRIMITIVE_SIZE', 'SubD cone top radius must be 0 or greater.');
      if (!(Number.isFinite(h) && h > 0)) throw refusal('PRIMITIVE_SIZE', 'SubD cone height must be greater than 0 mm.');
      return withNode(ctx.doc, { kind: 'subd', name: 'cone', cage: coneCage(r, rt, h, segs, rings, [x, y, z], v.creased === 'yes') });
    },
  },
  {
    id: 'subd-plane', label: 'SubD plane', icon: 'cad-subd-plane', hint: 'An open subdivided quad patch (SubD) for freeform sculpting of panels, hoods, and shells; use Thicken in Cage Editor to solidify', group: 'create', keywords: 'subd subdivision plane grid patch sheet quad surface organic freeform sculpt',
    available: () => ok,
    fields: () => SUBD_PLANE_FIELDS,
    defaults: ctx => ({ w: 60, d: 40, nx: 4, ny: 4, ...beside(ctx, 36) }),
    place: centred,
    handles: (_, v) => {
      const [w, d, x, y, z] = n(v, 'w', 'd', 'x', 'y', 'z');
      return [
        puck([x, y, z]),
        arrow('w', [x + w / 2, y, z], X, { min: 1 }),
        arrow('d', [x, y + d / 2, z], Y, { min: 1 }),
      ];
    },
    build: (ctx, v) => {
      const values = subdPrimitiveValues('subd-plane', v), { w, d, nx, ny, x, y, z } = values;
      const cage = planeCage(w, d, nx, ny, [x, y, z]);
      if (!cage.positions.every(Number.isFinite)) throw refusal('PRIMITIVE_SIZE', 'SubD primitive coordinates must remain finite.');
      return withNode(ctx.doc, { kind: 'subd', name: 'plane', cage, made: { command: 'subd-plane', values, nodes: 1 } });
    },
  },
  {
    id: 'tube', label: 'Tube', icon: 'cad-tube', hint: 'A hollow round bar: outer and inner radius, length', group: 'create', keywords: 'pipe hollow sleeve bush spacer ring',
    available: () => ok,
    fields: () => TUBE_FIELDS,
    defaults: ctx => ({ r: 10, ri: 6, h: 24, ...beside(ctx, 14) }),
    place: centred,
    handles: (_, v) => { const [r, ri, h, x, y, z] = n(v, 'r', 'ri', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('r', [x + r, y, z + h / 2], X, { min: 1 }), arrow('ri', [x - ri, y, z + h], [-1, 0, 0], { min: 0.1 }), arrow('h', [x + (r + ri) / 2, y, z + h], Z)]; },
    build: (ctx, v) => {
      const r = Number(v.r), ri = Number(v.ri), x = Number(v.x), y = Number(v.y), z = Number(v.z);
      if (!(ri < r)) throw refusal('PRIMITIVE_SIZE', 'The inner radius must be smaller than the outer one.');
      const d = withNode(ctx.doc, { kind: 'sketch', profile: 'circle', center: [x, y], radius: r, holes: [circleLoop(x, y, ri)] });
      return withNode(d, { kind: 'extrude', sketch: d.nodes.length - 1, height: Number(v.h), ...(z ? { from: z } : {}) });
    },
  },
  {
    id: 'wedge', label: 'Wedge', icon: 'cad-wedge', hint: 'A ramp: width, depth and height, sloping down along X', group: 'create', keywords: 'ramp slope triangle prism chock',
    available: () => ok,
    fields: () => WEDGE_FIELDS,
    defaults: ctx => ({ w: 32, d: 16, h: 16, ...beside(ctx, 16), y: 0 }),
    // Its middle at the pointer.
    place: (v, [x, y, z]) => ({ ...v, x: r1(x - Number(v.w) / 2), y: r1(y - Number(v.d) / 2), z }),
    handles: (_, v) => { const [w, d, h, x, y, z] = n(v, 'w', 'd', 'h', 'x', 'y', 'z'); return [puck([x + w / 2, y + d / 2, z]), arrow('w', [x + w, y + d / 2, z], X, { min: 1 }), arrow('d', [x + w / 4, y + d, z + h / 4], Y, { min: 1 }), arrow('h', [x, y + d / 2, z + h], Z, { min: 1 })]; },
    // The triangle on the plane at the far side (Y + depth), pulled towards −Y through the depth.
    build: (ctx, v) => {
      const w = Number(v.w), dpt = Number(v.d), h = Number(v.h), plane = { ...upright(v), origin: [Number(v.x), Number(v.y) + dpt, Number(v.z)] as [number, number, number] };
      const d = withNode(ctx.doc, { kind: 'sketch', profile: 'polygon', points: [[0, 0], [w, 0], [0, h]], plane });
      return withNode(d, { kind: 'extrude', sketch: d.nodes.length - 1, height: dpt });
    },
  },
  {
    id: 'prism', label: 'Polygon prism', icon: 'cad-prism', hint: 'A regular prism (hexagon by default): sides, size across the flats, height', group: 'create', keywords: 'hexagon hex nut bolt head octagon polygon',
    available: () => ok,
    fields: () => PRISM_FIELDS,
    defaults: ctx => ({ n: 6, s: 16, h: 10, ...beside(ctx, 14) }),
    place: centred,
    handles: (_, v) => { const [s, h, x, y, z] = n(v, 's', 'h', 'x', 'y', 'z'); return [puck([x, y, z]), arrow('s', [x, y + s / 2, z + h / 2], Y, { scale: 2, min: 1 }), arrow('h', [x, y, z + h], Z)]; },
    build: (ctx, v) => {
      const n = Math.round(Number(v.n)), s = Number(v.s), x = Number(v.x), y = Number(v.y), z = Number(v.z), R = s / 2 / Math.cos(Math.PI / n);
      // A flat at the bottom: corners at half a step either side of −Y.
      const points = Array.from({ length: n }, (_, k) => { const a = -Math.PI / 2 + Math.PI / n + 2 * Math.PI * k / n; return [Math.round((x + R * Math.cos(a)) * 1e6) / 1e6, Math.round((y + R * Math.sin(a)) * 1e6) / 1e6] as [number, number]; });
      const d = withNode(ctx.doc, n <= 8 ? { kind: 'sketch', profile: 'polygon', points } : { kind: 'sketch', profile: 'loop', segments: points.map(p => ({ kind: 'line' as const, start: p })) });
      return withNode(d, { kind: 'extrude', sketch: d.nodes.length - 1, height: Number(v.h), ...(z ? { from: z } : {}) });
    },
  },
  {
    id: 'coil', label: 'Coil', icon: 'cad-coil', hint: 'A helical coil solid (circular, square, or triangular section) with optional conical taper', group: 'create', keywords: 'coil helix spiral spring thread conical taper helical square triangular',
    available: () => ok,
    fields: () => COIL_FIELDS,
    defaults: ctx => ({ section: 'circular', d: 24, revs: 3, h: 36, s: 4, taper: 0, hand: 'right', ...beside(ctx, 18) }),
    place: centred,
    handles: (_, v) => {
      const [d, h, taper, x, y, z] = n(v, 'd', 'h', 'taper', 'x', 'y', 'z');
      const r0 = d / 2;
      const r1 = Math.max(1, r0 + h * Math.tan((taper * Math.PI) / 180));
      return [
        puck([x, y, z]),
        arrow('d', [x + r0, y, z], X, { scale: 2, min: 4 }),
        arrow('h', [x + r1, y, z + h], Z, { min: 2 }),
      ];
    },
    build: (ctx, v) => {
      const [d, revs, h, s, taper, x, y, z] = n(v, 'd', 'revs', 'h', 's', 'taper', 'x', 'y', 'z');
      if (!(d >= 2 && revs >= 0.5 && revs <= 10 && h > 0 && s > 0 && taper >= -45 && taper <= 45)) {
        throw refusal('PRIMITIVE_SIZE', 'Coil: enter valid diameter, revolutions (0.5–10), height, section size, and taper (-45°..45°).');
      }
      const r0 = d / 2;
      const r1 = r0 + h * Math.tan((taper * Math.PI) / 180);
      const minR = Math.min(r0, r1);
      if (minR <= s * 0.65) {
        throw refusal('PRIMITIVE_SIZE', 'Coil radius is too small for the section size (reduce taper angle or section size, or increase diameter).');
      }
      const pitch = h / revs;
      if (pitch <= s * 1.05) {
        throw refusal('PRIMITIVE_SIZE', `Coil pitch (${pitch.toFixed(1)} mm) must exceed section size (${s} mm) so adjacent turns do not collide.`);
      }
      const sign = v.hand === 'left' ? -1 : 1;
      const steps = Math.max(12, Math.min(192, Math.ceil(revs * 12)));
      const pts: [number, number, number][] = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const theta = sign * 2 * Math.PI * revs * u;
        const rad = r0 + (r1 - r0) * u;
        pts.push([
          Math.round((x + rad * Math.cos(theta)) * 1e6) / 1e6,
          Math.round((y + rad * Math.sin(theta)) * 1e6) / 1e6,
          Math.round((z + h * u) * 1e6) / 1e6,
        ]);
      }
      const fit = interpolateCurvePlain(pts, 3);
      const path = {
        degree: fit.degree,
        knots: fit.knots,
        controlPoints: fit.points.map(p => [p[0], p[1], p[2]] as [number, number, number]),
        weights: fit.weights,
      };
      const d1 = evaluateCurveD1({ kind: 'curve', id: 'coil', ...path }, path.knots[path.degree]);
      const tLen = Math.hypot(d1.derivative[0], d1.derivative[1], d1.derivative[2]) || 1;
      const normal: [number, number, number] = [d1.derivative[0] / tLen, d1.derivative[1] / tLen, d1.derivative[2] / tLen];
      // Project outward radial vector (+X at theta=0) orthogonal to tangent normal
      const dotR = normal[0];
      const rx = 1 - dotR * normal[0], ry = -dotR * normal[1], rz = -dotR * normal[2];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const xAxis: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];
      const plane = { origin: pts[0], normal, xAxis };
      const half = s / 2;
      const section = String(v.section ?? 'circular');
      const sketch: ModelNode = section === 'square'
        ? { kind: 'sketch', profile: 'rectangle', min: [-half, -half], max: [half, half], plane }
        : section === 'triangular'
          ? {
              kind: 'sketch',
              profile: 'polygon',
              points: [
                [half, 0],
                [-half * 0.5, Math.round(half * Math.sqrt(3) * 0.5 * 1e6) / 1e6],
                [-half * 0.5, Math.round(-half * Math.sqrt(3) * 0.5 * 1e6) / 1e6],
              ],
              plane,
            }
          : { kind: 'sketch', profile: 'circle', center: [0, 0], radius: half, plane };
      const docWithSketch = withNode(ctx.doc, sketch);
      return withNode(docWithSketch, { kind: 'sweep-curve', sketch: docWithSketch.nodes.length - 1, name: 'coil', path });
    },
  },
  {
    id: 'capsule', label: 'Capsule', icon: 'cad-capsule', hint: 'A rounded-end cylinder (pill / stadium solid) with hemispherical caps, standing on At Z', group: 'create', keywords: 'capsule pill stadium rounded cylinder dome lozenge',
    available: () => ok,
    fields: () => CAPSULE_FIELDS,
    defaults: ctx => ({ r: 10, h: 40, axis: 'z', ...beside(ctx, 16) }),
    place: centred,
    handles: (_, v) => {
      const [r, h, x, y, z] = n(v, 'r', 'h', 'x', 'y', 'z');
      const axis = String(v.axis ?? 'z');
      if (axis === 'x') {
        return [puck([x, y, z]), arrow('r', [x, y, z + 2 * r], Z), arrow('h', [x + h / 2, y, z + r], X, { scale: 2, min: Math.max(1, 2 * r) })];
      }
      if (axis === 'y') {
        return [puck([x, y, z]), arrow('r', [x, y, z + 2 * r], Z), arrow('h', [x, y + h / 2, z + r], Y, { scale: 2, min: Math.max(1, 2 * r) })];
      }
      return [puck([x, y, z]), arrow('r', [x + r, y, z + h / 2], X), arrow('h', [x, y, z + h], Z, { min: Math.max(1, 2 * r) })];
    },
    build: (ctx, v) => {
      const [r, h, x, y, z] = n(v, 'r', 'h', 'x', 'y', 'z');
      if (!(r > 0 && h > 0)) throw refusal('PRIMITIVE_SIZE', 'Capsule radius and total length must be positive.');
      if (h < 2 * r - 1e-6) {
        throw refusal('PRIMITIVE_SIZE', `Capsule total length (${h} mm) must be at least twice the radius (${2 * r} mm).`);
      }
      const axis = String(v.axis ?? 'z');
      const plane = axis === 'x'
        ? { origin: [x - h / 2, y, z + r] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [0, -1, 0] as [number, number, number] }
        : axis === 'y'
          ? { origin: [x, y - h / 2, z + r] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] }
          : upright(v);
      const segments: LoopSegment[] = h <= 2 * r + 1e-6
        ? [{ kind: 'arc', start: [0, 0], center: [0, r], direction: 'ccw' }, { kind: 'line', start: [0, 2 * r] }]
        : [
            { kind: 'arc', start: [0, 0], center: [0, r], direction: 'ccw' },
            { kind: 'line', start: [r, r] },
            { kind: 'arc', start: [r, h - r], center: [0, h - r], direction: 'ccw' },
            { kind: 'line', start: [0, h] },
          ];
      return turned(ctx.doc, { kind: 'sketch', profile: 'loop', segments, plane });
    },
  },
  {
    id: 'ellipsoid', label: 'Ellipsoid', icon: 'cad-ellipsoid', hint: 'A 3-axis ellipsoid or flat-bottomed dome (half-ellipsoid) by Rx, Ry, Rz, standing on At Z', group: 'create', keywords: 'ellipsoid dome hemisphere egg oval spheroid semi-axes',
    available: () => ok,
    fields: () => ELLIPSOID_FIELDS,
    defaults: ctx => ({ shape: 'full', rx: 20, ry: 14, rz: 10, ...beside(ctx, 24) }),
    place: centred,
    handles: (_, v) => {
      const [rx, ry, rz, x, y, z] = n(v, 'rx', 'ry', 'rz', 'x', 'y', 'z');
      const dome = String(v.shape ?? 'full') === 'dome';
      const midZ = dome ? z : z + rz;
      const topZ = dome ? z + rz : z + 2 * rz;
      return [
        puck([x, y, z]),
        arrow('rx', [x + rx, y, midZ], X),
        arrow('ry', [x, y + ry, midZ], Y),
        arrow('rz', [x, y, topZ], Z, dome ? {} : { scale: 0.5 }),
      ];
    },
    build: (ctx, v) => {
      const [rx, ry, rz, x, y, z] = n(v, 'rx', 'ry', 'rz', 'x', 'y', 'z');
      if (!(rx > 0 && ry > 0 && rz > 0)) {
        throw refusal('PRIMITIVE_SIZE', 'Ellipsoid semi-axes Rx, Ry, and Rz must all be positive.');
      }
      const dome = String(v.shape ?? 'full') === 'dome';
      const uniform = Math.abs(rx - ry) < 1e-6 && Math.abs(ry - rz) < 1e-6;
      const r0 = uniform ? rx : 10;
      const segments: LoopSegment[] = dome
        ? [
            { kind: 'line', start: [0, 0] },
            { kind: 'arc', start: [r0, 0], center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: [0, r0] },
          ]
        : [
            { kind: 'arc', start: [0, 0], center: [0, r0], direction: 'ccw' },
            { kind: 'line', start: [0, 2 * r0] },
          ];
      const revolved = turned(ctx.doc, { kind: 'sketch', profile: 'loop', segments, plane: upright(v) });
      if (uniform) return revolved;
      return withNode(revolved, {
        kind: 'scale',
        parent: { node: revolved.nodes.length - 1, side: 'solid' },
        factor: 1,
        scaleX: rx / r0,
        scaleY: ry / r0,
        scaleZ: rz / r0,
        pivot: [x, y, z],
      });
    },
  },
];

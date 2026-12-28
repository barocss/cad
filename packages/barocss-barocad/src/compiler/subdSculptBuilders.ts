import type { ModelNode } from '@barocss/cad-model/doc';
import {
  boxCage,
  cylinderCage,
  quadballCage,
  torusCage,
  tubeCage,
} from '@barocss/cad-model/app/primitivesSketchAndSolidBuilders';
import {
  commitDrag,
  runOp,
  select,
  selectedVertices,
  selectionCentre,
  setCreaseWeight,
  startSession,
  transformCageSelection,
  type CageSession,
  type StudioCage,
  type WeightedCageCrease,
} from '@barocss/cad-model/subd/cageEdit';
import { resolvePointRefOrVec3 } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  dot3,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import {
  SHELL_OPEN_DIRS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

type MirrorAxis = 'x' | 'y' | 'z';
type SubdNode = Extract<ModelNode, { kind: 'subd' }>;

const VALID_SUBD_BOX_KEYS: ReadonlySet<string> = new Set([
  'size', 'divs', 'level', 'steps', 'mirror', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_CYLINDER_KEYS: ReadonlySet<string> = new Set([
  'r', 'radius', 'h', 'height', 'segs', 'rings', 'level', 'steps', 'mirror', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_SPHERE_KEYS: ReadonlySet<string> = new Set([
  'r', 'radius', 'level', 'steps', 'mirror', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_TORUS_KEYS: ReadonlySet<string> = new Set([
  'R', 'major', 'r', 'minor', 'major_segs', 'minor_segs', 'level', 'steps', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_TUBE_KEYS: ReadonlySet<string> = new Set([
  'r_out', 'r_in', 'h', 'height', 'segs', 'rings', 'level', 'steps', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_CAGE_KEYS: ReadonlySet<string> = new Set([
  'verts', 'faces', 'creases', 'weighted_creases', 'mirror', 'level', 'steps', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_EXTRUDE_KEYS: ReadonlySet<string> = new Set(['face', 'd', 'scale', 'offset']);
const VALID_SUBD_CREASE_KEYS: ReadonlySet<string> = new Set(['edges', 'weight']);
const VALID_SUBD_SCALE_KEYS: ReadonlySet<string> = new Set(['face', 'factor']);
const VALID_SUBD_MOVE_KEYS: ReadonlySet<string> = new Set(['face', 'by']);

const MIRROR_AXIS_INDEX: Readonly<Record<MirrorAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
const FACE_DIR_NAMES = new Set(['top', 'bottom', 'front', 'back', 'left', 'right']);

function parseMirrorAxisOpt(raw: string | undefined, label: string): MirrorAxis | undefined {
  if (raw === undefined) return undefined;
  const cleaned = (parseIdent(raw) ?? raw.replace(/^["']|["']$/g, '')).trim().toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`Invalid ${label} mirror "${raw}" (expected x | y | z)`);
}

function parseLevelOpt(kv: Record<string, string>, env: Readonly<Record<string, number>>, label: string): 1 | 2 | 3 {
  if (kv.level !== undefined && kv.steps !== undefined) {
    throw new Error(`${label}: specify level or steps, not both`);
  }
  const levelRaw = kv.level ?? kv.steps;
  if (levelRaw === undefined) return 1;
  const level = evalScalarExpr(levelRaw, env, `${label} level`);
  if (!Number.isFinite(level) || !Number.isInteger(level) || level < 1 || level > 3) {
    throw new Error(`${label} level must be 1, 2, or 3, got "${levelRaw}"`);
  }
  return level as 1 | 2 | 3;
}

function parseIntRange(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (raw === undefined) return fallback;
  const val = evalScalarExpr(raw, env, label);
  if (!Number.isFinite(val) || !Number.isInteger(val) || val < min || val > max) {
    throw new Error(`${label} must be an integer in [${min}..${max}], got "${raw}"`);
  }
  return val;
}

function parsePositiveLen(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`${label} must be a positive finite length, got "${raw}"`);
  }
  return val;
}

function maybeHalfCage(cage: StudioCage, mirror: MirrorAxis | undefined): StudioCage {
  if (!mirror) return cage;
  const sess = runOp(startSession(0, cage), `mirror-${mirror}` as 'mirror-x' | 'mirror-y' | 'mirror-z');
  return sess.cage;
}

function cloneCage(c: StudioCage): StudioCage {
  return {
    positions: [...c.positions],
    faces: c.faces.map((f) => [...f]),
    ...(c.creases?.length ? { creases: c.creases.map(([a, b]) => [a, b] as [number, number]) } : {}),
    ...(c.weightedCreases?.length
      ? { weightedCreases: c.weightedCreases.map((w) => ({ edge: [w.edge[0], w.edge[1]] as [number, number], sharpness: w.sharpness })) }
      : {}),
  };
}

function computeFaceNormalAndCentroid(
  cage: StudioCage,
  face: readonly number[],
): { normal: [number, number, number]; centroid: [number, number, number] } {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const m = face.length;
  for (let i = 0; i < m; i++) {
    const a = face[i];
    const b = face[(i + 1) % m];
    const ax = cage.positions[3 * a];
    const ay = cage.positions[3 * a + 1];
    const az = cage.positions[3 * a + 2];
    const bx = cage.positions[3 * b];
    const by = cage.positions[3 * b + 1];
    const bz = cage.positions[3 * b + 2];
    cx += ax;
    cy += ay;
    cz += az;
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const normal = normalize3([nx, ny, nz]);
  return { normal, centroid: [cx / m, cy / m, cz / m] };
}

function computeCageSpan(cage: StudioCage): number {
  let minX = Infinity; let maxX = -Infinity;
  let minY = Infinity; let maxY = -Infinity;
  let minZ = Infinity; let maxZ = -Infinity;
  for (let i = 0; i < cage.positions.length; i += 3) {
    const x = cage.positions[i];
    const y = cage.positions[i + 1];
    const z = cage.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return Math.max(1, maxX - minX, maxY - minY, maxZ - minZ);
}

function selectCageFaces(
  cage: StudioCage,
  faceRaw: string | undefined,
  env: Readonly<Record<string, number>>,
  op: string,
  targetId: string,
): number[] {
  if (faceRaw === undefined) {
    throw new Error(`${op} requires face=<top|bottom|front|back|left|right|index>`);
  }
  const cleaned = faceRaw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (FACE_DIR_NAMES.has(cleaned)) {
    const dir = SHELL_OPEN_DIRS[cleaned];
    const span = computeCageSpan(cage);
    const tol = 1e-3 * span;
    const candidates: { idx: number; proj: number }[] = [];
    let maxProj = -Infinity;
    for (let i = 0; i < cage.faces.length; i++) {
      const { normal, centroid } = computeFaceNormalAndCentroid(cage, cage.faces[i]);
      if (dot3(normal, dir) > 0.7) {
        const proj = dot3(centroid, dir);
        candidates.push({ idx: i, proj });
        if (proj > maxProj) maxProj = proj;
      }
    }
    const picked = candidates.filter((c) => maxProj - c.proj <= tol).map((c) => c.idx);
    if (picked.length === 0) {
      throw new Error(`${op}: no "${cleaned}" faces found on "${targetId}"`);
    }
    return picked;
  }
  const idx = evalScalarExpr(faceRaw, env, `${op} face`);
  if (!Number.isFinite(idx) || !Number.isInteger(idx) || idx < 0 || idx >= cage.faces.length) {
    throw new Error(`${op}: face index "${faceRaw}" out of range [0..${cage.faces.length - 1}]`);
  }
  return [idx];
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function selectCageEdges(
  cage: StudioCage,
  edgesRaw: string | undefined,
  op: string,
  targetId: string,
): [number, number][] {
  if (edgesRaw === undefined) {
    throw new Error(`${op} requires edges=<all|top|bottom|front|back|left|right|sharp>`);
  }
  const cleaned = edgesRaw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  const incidence = new Map<string, { edge: [number, number]; faces: number[] }>();
  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      const k = edgeKey(a, b);
      let entry = incidence.get(k);
      if (!entry) {
        entry = { edge: [Math.min(a, b), Math.max(a, b)], faces: [] };
        incidence.set(k, entry);
      }
      entry.faces.push(fi);
    }
  }
  if (cleaned === 'all') {
    return [...incidence.values()].map((e) => e.edge);
  }
  if (cleaned === 'sharp') {
    const normals = cage.faces.map((f) => computeFaceNormalAndCentroid(cage, f).normal);
    const cosThresh = Math.cos(Math.PI / 4);
    const sharp = [...incidence.values()]
      .filter((e) => e.faces.length === 2 && dot3(normals[e.faces[0]], normals[e.faces[1]]) <= cosThresh)
      .map((e) => e.edge);
    if (sharp.length === 0) {
      throw new Error(`${op}: no "sharp" edges found on "${targetId}"`);
    }
    return sharp;
  }
  if (FACE_DIR_NAMES.has(cleaned)) {
    const pickedFaces = new Set(selectCageFaces(cage, cleaned, {}, op, targetId));
    const boundary = [...incidence.values()]
      .filter((e) => {
        const inside = e.faces.filter((fi) => pickedFaces.has(fi)).length;
        return inside === 1;
      })
      .map((e) => e.edge);
    if (boundary.length === 0) {
      throw new Error(`${op}: no "${cleaned}" boundary edges found on "${targetId}"`);
    }
    return boundary;
  }
  throw new Error(`Invalid ${op} edges "${edgesRaw}" (expected all | top | bottom | front | back | left | right | sharp)`);
}

function getEditableSubdTarget(
  targetId: string,
  op: string,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
): { target: BodyRecord; rootNode: SubdNode; chainIndices: number[] } {
  const target = localBodies.get(targetId);
  if (!target || target.consumed) {
    throw new Error(`Unknown body "${targetId}" in ${op}`);
  }
  const rootNode = ctx.nodes[target.rootIdx];
  if (!rootNode || rootNode.kind !== 'subd') {
    throw new Error(`${op} requires a Sub-D body ("${targetId}" is "${rootNode?.kind ?? 'unknown'}")`);
  }
  const chainIndices: number[] = [target.rootIdx];
  let cur = target.nodeIdx;
  const seen = new Set<number>();
  while (cur !== target.rootIdx && !seen.has(cur)) {
    seen.add(cur);
    const n = ctx.nodes[cur];
    if (!n || (n.kind !== 'translate' && n.kind !== 'rotate')) {
      throw new Error(`${op} must run before solid boolean/edge operations on "${targetId}"`);
    }
    chainIndices.push(cur);
    cur = n.parent.node;
  }
  return { target, rootNode, chainIndices };
}

function commitSculptedCage(
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
  rootNode: SubdNode,
  chainIndices: readonly number[],
  nextCage: StudioCage,
  nextMirror?: MirrorAxis,
): void {
  const updated: SubdNode = {
    kind: 'subd',
    name: rootNode.name,
    cage: nextCage,
    steps: rootNode.steps,
    ...(nextMirror ? { mirror: nextMirror } : {}),
  };
  ctx.nodes[target.rootIdx] = updated;
  if (ctx.invalidateSliceCache) {
    for (const idx of chainIndices) ctx.invalidateSliceCache(idx);
  }
}

function parseNestedTupleList(raw: string, label: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [[...], ...])`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return splitTopLevelCommas(inner);
}

function parseSubdCageNode(
  id: string,
  kv: Record<string, string>,
  env: Readonly<Record<string, number>>,
): SubdNode {
  if (!kv.verts || !kv.faces) {
    throw new Error('subd_cage requires verts=[[x,y,z],...] and faces=[[i0,i1,...],...]');
  }
  const vertItems = parseNestedTupleList(kv.verts, 'subd_cage verts');
  if (vertItems.length < 4) {
    throw new Error('subd_cage requires at least 4 vertices');
  }
  const positions: number[] = [];
  for (let i = 0; i < vertItems.length; i++) {
    const pt = parseVec3(vertItems[i], env, [0, 0, 0], 'length', `subd_cage verts[${i}]`);
    if (!pt.every(Number.isFinite)) {
      throw new Error(`subd_cage verts[${i}] must contain finite coordinates`);
    }
    positions.push(pt[0], pt[1], pt[2]);
  }
  const nv = positions.length / 3;
  const faceItems = parseNestedTupleList(kv.faces, 'subd_cage faces');
  if (faceItems.length < 1) {
    throw new Error('subd_cage requires at least 1 face');
  }
  const faces: number[][] = [];
  for (let i = 0; i < faceItems.length; i++) {
    const t = faceItems[i].trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Invalid subd_cage faces[${i}] "${faceItems[i]}"`);
    }
    const idxStrs = splitTopLevelCommas(t.slice(1, -1));
    if (idxStrs.length < 3) {
      throw new Error(`subd_cage faces[${i}] must have at least 3 vertex indices`);
    }
    const seen = new Set<number>();
    const face = idxStrs.map((s) => {
      const v = evalScalarExpr(s, env, `subd_cage faces[${i}]`);
      if (!Number.isInteger(v) || v < 0 || v >= nv) {
        throw new Error(`subd_cage faces[${i}] vertex index "${s}" out of range [0..${nv - 1}]`);
      }
      if (seen.has(v)) {
        throw new Error(`subd_cage faces[${i}] contains duplicate vertex index ${v}`);
      }
      seen.add(v);
      return v;
    });
    faces.push(face);
  }
  let creases: [number, number][] | undefined;
  if (kv.creases !== undefined) {
    const items = parseNestedTupleList(kv.creases, 'subd_cage creases');
    creases = items.map((item, i) => {
      const t = item.trim();
      if (!t.startsWith('[') || !t.endsWith(']')) {
        throw new Error(`Invalid subd_cage creases[${i}] "${item}"`);
      }
      const parts = splitTopLevelCommas(t.slice(1, -1));
      if (parts.length !== 2) throw new Error(`subd_cage creases[${i}] must have 2 vertex indices`);
      const a = evalScalarExpr(parts[0], env, `subd_cage creases[${i}][0]`);
      const b = evalScalarExpr(parts[1], env, `subd_cage creases[${i}][1]`);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= nv || b >= nv || a === b) {
        throw new Error(`subd_cage creases[${i}] indices [${a}, ${b}] invalid`);
      }
      return [a, b] as [number, number];
    });
  }
  let weightedCreases: WeightedCageCrease[] | undefined;
  if (kv.weighted_creases !== undefined) {
    const items = parseNestedTupleList(kv.weighted_creases, 'subd_cage weighted_creases');
    weightedCreases = items.map((item, i) => {
      const t = item.trim();
      if (!t.startsWith('[') || !t.endsWith(']')) {
        throw new Error(`Invalid subd_cage weighted_creases[${i}] "${item}"`);
      }
      const parts = splitTopLevelCommas(t.slice(1, -1));
      if (parts.length !== 3) throw new Error(`subd_cage weighted_creases[${i}] must be [a, b, sharpness]`);
      const a = evalScalarExpr(parts[0], env, `subd_cage weighted_creases[${i}][0]`);
      const b = evalScalarExpr(parts[1], env, `subd_cage weighted_creases[${i}][1]`);
      const sharpness = evalScalarExpr(parts[2], env, `subd_cage weighted_creases[${i}][2]`);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= nv || b >= nv || a === b) {
        throw new Error(`subd_cage weighted_creases[${i}] indices [${a}, ${b}] invalid`);
      }
      if (!Number.isFinite(sharpness) || sharpness <= 0) {
        throw new Error(`subd_cage weighted_creases[${i}] sharpness must be finite and > 0`);
      }
      return { edge: [a, b] as [number, number], sharpness };
    });
  }
  const mirror = parseMirrorAxisOpt(kv.mirror, 'subd_cage');
  const level = parseLevelOpt(kv, env, 'subd_cage');
  return {
    kind: 'subd',
    name: id,
    cage: {
      positions,
      faces,
      ...(creases?.length ? { creases } : {}),
      ...(weightedCreases?.length ? { weightedCreases } : {}),
    },
    steps: level,
    ...(mirror ? { mirror } : {}),
  };
}

function makeFaceSession(cage: StudioCage, mirror: MirrorAxis | undefined, faces: readonly number[]): CageSession {
  let session = startSession(0, cloneCage(cage), mirror);
  for (let i = 0; i < faces.length; i++) {
    session = select(session, { kind: 'face', f: faces[i] }, i > 0);
  }
  return session;
}

function makeEdgeSession(cage: StudioCage, mirror: MirrorAxis | undefined, edges: readonly [number, number][]): CageSession {
  let session = startSession(0, cloneCage(cage), mirror);
  for (let i = 0; i < edges.length; i++) {
    session = select(session, { kind: 'edge', a: edges[i][0], b: edges[i][1] }, i > 0);
  }
  return session;
}

function applyScaleToSession(
  session: CageSession,
  factor: number | readonly [number, number, number],
  mirror: MirrorAxis | undefined,
): StudioCage {
  const rawPivot = selectionCentre(session);
  if (!rawPivot) throw new Error('subd scale: empty face selection');
  const pivot: [number, number, number] = [rawPivot[0], rawPivot[1], rawPivot[2]];
  if (mirror) pivot[MIRROR_AXIS_INDEX[mirror]] = 0;

  if (typeof factor === 'number') {
    if (Math.abs(factor - 1) <= 1e-9) return session.cage;
    return transformCageSelection(session, { kind: 'scale', factor, pivot }).cage;
  }
  const verts = selectedVertices(session);
  const positions = [...session.cage.positions];
  const mirrorIdx = mirror ? MIRROR_AXIS_INDEX[mirror] : -1;
  for (const v of verts) {
    for (let k = 0; k < 3; k++) {
      if (k === mirrorIdx && Math.abs(positions[3 * v + k]) <= 1e-9) {
        positions[3 * v + k] = 0;
        continue;
      }
      positions[3 * v + k] = pivot[k] + (positions[3 * v + k] - pivot[k]) * factor[k];
    }
  }
  if (!positions.every(Number.isFinite)) {
    throw new Error('subd_scale: resulting vertex coordinates are non-finite');
  }
  return { ...session.cage, positions };
}

function registerSubdPrimitive(
  id: string,
  subdNode: SubdNode,
  kv: Record<string, string>,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  label: string,
): void {
  const subdIdx = ctx.pushNode(subdNode);
  const finalIdx = ctx.applyTransforms(
    subdIdx,
    parseAngleVec3(kv.rot, env, [0, 0, 0], `${label} rot`),
    resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', `${label} at`, scope),
  );
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: subdIdx, color: look.color, material: look.material });
}

/**
 * Emits BaroCAD Sub-D primitives (`subd_box`, `subd_cylinder`, `subd_sphere`, `subd_torus`,
 * `subd_tube`, `subd_cage`) and deterministic cage sculpting modifiers (`subd_extrude`,
 * `subd_crease`, `subd_scale`, `subd_move`) backed directly by `@barocss/cad-model`.
 */
export function tryEmitSubdSculptStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^subd_box\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_BOX_KEYS, 'subd_box');
    if (!kv.size) throw new Error('subd_box requires size=[w, d, h]');
    const [w, d, h] = parseVec3(kv.size, env, [0, 0, 0], 'length', 'subd_box size');
    if (![w, d, h].every((v) => Number.isFinite(v) && v > 0)) {
      throw new Error(`subd_box size must have 3 positive finite lengths, got "${kv.size}"`);
    }
    const mirror = parseMirrorAxisOpt(kv.mirror, 'subd_box');
    const divs = parseIntRange(kv.divs, env, mirror ? 2 : 1, 1, 6, 'subd_box divs');
    if (mirror && divs % 2 !== 0) {
      throw new Error(`subd_box with mirror=${mirror} requires even divs (2, 4, or 6)`);
    }
    const level = parseLevelOpt(kv, env, 'subd_box');
    const cage = maybeHalfCage(boxCage(w, d, h, divs, [0, 0, -h / 2]), mirror);
    registerSubdPrimitive(id, {
      kind: 'subd',
      name: id,
      cage,
      steps: level,
      ...(mirror ? { mirror } : {}),
      ...(mirror ? { made: { command: 'barocad-subd-box', values: { w, d, h, divs }, nodes: 1 } } : {}),
    }, kv, env, scope, ctx, localBodies, 'subd_box');
    return true;
  }

  if ((m = text.match(/^subd_cylinder\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_CYLINDER_KEYS, 'subd_cylinder');
    if (kv.r !== undefined && kv.radius !== undefined) throw new Error('subd_cylinder: specify r or radius, not both');
    if (kv.h !== undefined && kv.height !== undefined) throw new Error('subd_cylinder: specify h or height, not both');
    const r = parsePositiveLen(kv.r ?? kv.radius, env, 'subd_cylinder r');
    const h = parsePositiveLen(kv.h ?? kv.height, env, 'subd_cylinder h');
    const mirror = parseMirrorAxisOpt(kv.mirror, 'subd_cylinder');
    const segs = parseIntRange(kv.segs, env, 8, 3, 24, 'subd_cylinder segs');
    const rings = parseIntRange(kv.rings, env, 2, 1, 8, 'subd_cylinder rings');
    const nQuad = Math.max(1, Math.min(6, Math.round(segs / 4)));
    if ((mirror === 'x' || mirror === 'y') && nQuad % 2 !== 0) {
      throw new Error(`subd_cylinder with mirror=${mirror} requires segs yielding an even quadrant grid (8, 16, or 24)`);
    }
    if (mirror === 'z' && rings % 2 !== 0) {
      throw new Error('subd_cylinder with mirror=z requires even rings (2, 4, 6, or 8)');
    }
    const level = parseLevelOpt(kv, env, 'subd_cylinder');
    const cage = maybeHalfCage(cylinderCage(r, h, nQuad, rings, [0, 0, -h / 2]), mirror);
    registerSubdPrimitive(id, {
      kind: 'subd',
      name: id,
      cage,
      steps: level,
      ...(mirror ? { mirror } : {}),
      made: { command: 'barocad-subd-cylinder', values: { r, h, segs: nQuad * 4, rings }, nodes: 1 },
    }, kv, env, scope, ctx, localBodies, 'subd_cylinder');
    return true;
  }

  if ((m = text.match(/^subd_sphere\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_SPHERE_KEYS, 'subd_sphere');
    if (kv.r !== undefined && kv.radius !== undefined) throw new Error('subd_sphere: specify r or radius, not both');
    const r = parsePositiveLen(kv.r ?? kv.radius, env, 'subd_sphere r');
    const mirror = parseMirrorAxisOpt(kv.mirror, 'subd_sphere');
    const level = parseLevelOpt(kv, env, 'subd_sphere');
    const cage = maybeHalfCage(quadballCage(r, 2, [0, 0, -r]), mirror);
    registerSubdPrimitive(id, {
      kind: 'subd',
      name: id,
      cage,
      steps: level,
      ...(mirror ? { mirror } : {}),
      made: { command: 'barocad-subd-sphere', values: { r }, nodes: 1 },
    }, kv, env, scope, ctx, localBodies, 'subd_sphere');
    return true;
  }

  if ((m = text.match(/^subd_torus\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_TORUS_KEYS, 'subd_torus');
    if (kv.R !== undefined && kv.major !== undefined) throw new Error('subd_torus: specify R or major, not both');
    if (kv.r !== undefined && kv.minor !== undefined) throw new Error('subd_torus: specify r or minor, not both');
    const majorR = parsePositiveLen(kv.R ?? kv.major, env, 'subd_torus R');
    const minorR = parsePositiveLen(kv.r ?? kv.minor, env, 'subd_torus r');
    if (minorR >= majorR) {
      throw new Error(`subd_torus minor radius r (${minorR}) must be strictly less than major radius R (${majorR})`);
    }
    const majorSegs = parseIntRange(kv.major_segs, env, 16, 4, 24, 'subd_torus major_segs');
    const minorSegs = parseIntRange(kv.minor_segs, env, 8, 3, 16, 'subd_torus minor_segs');
    const level = parseLevelOpt(kv, env, 'subd_torus');
    const cage = torusCage(majorR, minorR, majorSegs, minorSegs, [0, 0, -minorR]);
    registerSubdPrimitive(id, {
      kind: 'subd',
      name: id,
      cage,
      steps: level,
      made: { command: 'subd-torus', values: { R: majorR, r: minorR, nu: majorSegs, nv: minorSegs, x: 0, y: 0, z: -minorR }, nodes: 1 },
    }, kv, env, scope, ctx, localBodies, 'subd_torus');
    return true;
  }

  if ((m = text.match(/^subd_tube\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_TUBE_KEYS, 'subd_tube');
    if (kv.h !== undefined && kv.height !== undefined) throw new Error('subd_tube: specify h or height, not both');
    const rOut = parsePositiveLen(kv.r_out, env, 'subd_tube r_out');
    const rIn = parsePositiveLen(kv.r_in, env, 'subd_tube r_in');
    if (rIn >= rOut) {
      throw new Error(`subd_tube r_in (${rIn}) must be strictly less than r_out (${rOut})`);
    }
    const h = parsePositiveLen(kv.h ?? kv.height, env, 'subd_tube h');
    const segs = parseIntRange(kv.segs, env, 16, 4, 24, 'subd_tube segs');
    const rings = parseIntRange(kv.rings, env, 3, 1, 8, 'subd_tube rings');
    const level = parseLevelOpt(kv, env, 'subd_tube');
    const cage = tubeCage(rOut, rIn, h, segs, rings, [0, 0, -h / 2]);
    registerSubdPrimitive(id, {
      kind: 'subd',
      name: id,
      cage,
      steps: level,
      made: { command: 'subd-tube', values: { r: rOut, ri: rIn, h, nu: segs, nh: rings, x: 0, y: 0, z: -h / 2 }, nodes: 1 },
    }, kv, env, scope, ctx, localBodies, 'subd_tube');
    return true;
  }

  if ((m = text.match(/^subd_cage\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, id, rest] = m;
    if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_CAGE_KEYS, 'subd_cage');
    const subdNode = parseSubdCageNode(id, kv, env);
    registerSubdPrimitive(id, subdNode, kv, env, scope, ctx, localBodies, 'subd_cage');
    return true;
  }

  if ((m = text.match(/^subd_extrude\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, targetId, rest] = m;
    const { target, rootNode, chainIndices } = getEditableSubdTarget(targetId, 'subd_extrude', ctx, localBodies);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_EXTRUDE_KEYS, 'subd_extrude');
    if (kv.d === undefined) throw new Error('subd_extrude requires d=<mm>');
    const d = evalLengthExpr(kv.d, env, 'subd_extrude d');
    if (!Number.isFinite(d) || Math.abs(d) <= 1e-6) {
      throw new Error(`subd_extrude d must be finite and non-zero, got "${kv.d}"`);
    }
    const offset = kv.offset !== undefined
      ? parseVec3(kv.offset, env, [0, 0, 0], 'length', 'subd_extrude offset')
      : [0, 0, 0] as [number, number, number];
    if (!offset.every(Number.isFinite)) throw new Error('subd_extrude offset must be finite');
    const scaleVal = kv.scale !== undefined ? evalScalarExpr(kv.scale, env, 'subd_extrude scale') : 1;
    if (!Number.isFinite(scaleVal) || scaleVal <= 0) {
      throw new Error(`subd_extrude scale must be finite and > 0, got "${kv.scale}"`);
    }
    const faces = selectCageFaces(rootNode.cage, kv.face, env, 'subd_extrude', targetId);
    let nx = 0; let ny = 0; let nz = 0;
    for (const fi of faces) {
      const fn = computeFaceNormalAndCentroid(rootNode.cage, rootNode.cage.faces[fi]).normal;
      nx += fn[0]; ny += fn[1]; nz += fn[2];
    }
    const avgN = normalize3([nx, ny, nz]);
    const delta: [number, number, number] = [avgN[0] * d + offset[0], avgN[1] * d + offset[1], avgN[2] * d + offset[2]];
    const session = commitDrag(makeFaceSession(rootNode.cage, rootNode.mirror, faces), delta, true);
    const nextCage = Math.abs(scaleVal - 1) > 1e-6
      ? applyScaleToSession(session, scaleVal, rootNode.mirror)
      : session.cage;
    commitSculptedCage(ctx, target, rootNode, chainIndices, nextCage, rootNode.mirror);
    return true;
  }

  if ((m = text.match(/^subd_crease\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, targetId, rest] = m;
    const { target, rootNode, chainIndices } = getEditableSubdTarget(targetId, 'subd_crease', ctx, localBodies);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_CREASE_KEYS, 'subd_crease');
    const weight = kv.weight !== undefined ? evalScalarExpr(kv.weight, env, 'subd_crease weight') : 1;
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
      throw new Error(`subd_crease weight must be finite in [0..1], got "${kv.weight}"`);
    }
    const edges = selectCageEdges(rootNode.cage, kv.edges, 'subd_crease', targetId);
    const session = setCreaseWeight(makeEdgeSession(rootNode.cage, rootNode.mirror, edges), Math.round(weight * 100));
    commitSculptedCage(ctx, target, rootNode, chainIndices, session.cage, rootNode.mirror);
    return true;
  }

  if ((m = text.match(/^subd_scale\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, targetId, rest] = m;
    const { target, rootNode, chainIndices } = getEditableSubdTarget(targetId, 'subd_scale', ctx, localBodies);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_SCALE_KEYS, 'subd_scale');
    if (kv.factor === undefined) throw new Error('subd_scale requires factor=<e|[sx,sy,sz]>');
    const factorTrim = kv.factor.trim();
    let factor: number | [number, number, number];
    if (factorTrim.startsWith('[')) {
      const vec = parseVec3(factorTrim, env, [1, 1, 1], 'scalar', 'subd_scale factor');
      if (!vec.every((v) => Number.isFinite(v) && v > 0)) {
        throw new Error(`subd_scale factor components must be finite and > 0, got "${kv.factor}"`);
      }
      factor = vec;
    } else {
      const s = evalScalarExpr(factorTrim, env, 'subd_scale factor');
      if (!Number.isFinite(s) || s <= 0) {
        throw new Error(`subd_scale factor must be finite and > 0, got "${kv.factor}"`);
      }
      factor = s;
    }
    const faces = selectCageFaces(rootNode.cage, kv.face, env, 'subd_scale', targetId);
    const nextCage = applyScaleToSession(makeFaceSession(rootNode.cage, rootNode.mirror, faces), factor, rootNode.mirror);
    commitSculptedCage(ctx, target, rootNode, chainIndices, nextCage, rootNode.mirror);
    return true;
  }

  if ((m = text.match(/^subd_move\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, targetId, rest] = m;
    const { target, rootNode, chainIndices } = getEditableSubdTarget(targetId, 'subd_move', ctx, localBodies);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_MOVE_KEYS, 'subd_move');
    if (kv.by === undefined) throw new Error('subd_move requires by=[dx,dy,dz]');
    const by = parseVec3(kv.by, env, [0, 0, 0], 'length', 'subd_move by');
    if (!by.every(Number.isFinite)) throw new Error('subd_move by coordinates must be finite');
    const faces = selectCageFaces(rootNode.cage, kv.face, env, 'subd_move', targetId);
    const session = commitDrag(makeFaceSession(rootNode.cage, rootNode.mirror, faces), by, false);
    commitSculptedCage(ctx, target, rootNode, chainIndices, session.cage, rootNode.mirror);
    return true;
  }

  return false;
}

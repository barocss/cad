import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { oneProfile } from './profileCommands';
import { refOf } from './bodyRef';
import type { Command, Field, HandleSpec } from './commands';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayMesh } from '../engine/mesh';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';
import { ok, no, RULES, SHEET_FLANGE_DEFAULTS, SHEET_BEAD_DEFAULTS, SHEET_CORNER_NO_EDGE, SHEET_PATH_FLANGE_NO_TARGET, SHEET_BEAD_NO_FACE, SHEET_SKIN_NO_FACE, rulesOf, sheetEdge, FLANGE_PICK, flangeEdgeProblem, SHEET_FLANGE_FIELDS, SHEET_CORNER_RELIEF_FIELDS, SHEET_PATH_FLANGE_FIELDS, SHEET_BEAD_FIELDS, SHEET_LOUVER_FIELDS, SHEET_EXTRUDED_HOLE_FIELDS, SHEET_BRIDGE_LANCE_FIELDS, cleanZero, sheetFlangeHandles } from './sheetCommandsBaseAndFlange';

/**
 * An edge flange (R12.3, D118) on a picked straight edge of a sheet's skin: bent up from that skin, its length to the
 * outer virtual sharp by default, the plate trimmed so that sharp lies on the edge (material inside); a part width by
 * offsets from the edge's ends, with a relief cut at each end inside the edge (T wide and T past the bend unless given:
 * estimates).
 */
/** Whether the picked sheet edge shares an endpoint with an existing bend or flange wall on the same body. */
function edgeMeetsExistingBend(body: BodyResult, edge: BodyResult['mesh']['edges'][number]): boolean {
  if (!body.sheet) return false;
  const tol2 = 1e-6;
  const nearPt = (p: Vec3, q: Vec3) => {
    const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
    return dx * dx + dy * dy + dz * dz <= tol2;
  };
  const isBendFace = (faceIdx: number) => {
    const f = body.mesh.faces[faceIdx];
    if (!f) return false;
    if (f.kind === 'curved') return true;
    const name = f.nativePlaneName ?? f.name;
    return /\.(bend|leg|trim|start|end)\b/.test(name);
  };
  for (const other of body.mesh.edges) {
    if (other === edge) continue;
    const touchesEnd = nearPt(other.a, edge.a) || nearPt(other.b, edge.a) || nearPt(other.a, edge.b) || nearPt(other.b, edge.b);
    if (!touchesEnd) continue;
    if (other.faces.some(isBendFace)) return true;
  }
  return false;
}

export const sheetFlangeCommand: Command = {
  id: 'sheet-flange', label: 'Flange', icon: 'cad-sheet-flange', group: 'modify', keywords: 'sheet metal edge flange bend tab lip return',
  hint: 'Bend a flange up from a straight edge of a sheet: its length, angle and position, part width with reliefs at its ends',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_FLANGE_FIELDS,
  defaults: ctx => {
    const p = sheetEdge(ctx);
    if (p && edgeMeetsExistingBend(p.body, p.edge)) {
      return { ...SHEET_FLANGE_DEFAULTS, cornerOverlap: 'butt', cornerGap: 0.2 };
    }
    return SHEET_FLANGE_DEFAULTS;
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? FLANGE_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetFlangeHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? FLANGE_PICK);
    const [length, angle, r, o0, o1, rw, rd] = ['length', 'angle', 'r', 'o0', 'o1', 'rw', 'rd'].map(k => Number(v[k]));
    if (!(length > 0) || !(angle > 0 && angle < 180)) throw refusal('SHEET_VALUE', 'A flange has a length above 0 and bends between 0 and 180°.');
    const rawOverlap = v.cornerOverlap;
    const cornerOverlap = rawOverlap === 'butt' || rawOverlap === 'partial' || rawOverlap === 'full' || rawOverlap === 'miter' ? rawOverlap : undefined;
    const cornerGap = Number(v.cornerGap ?? 0.2);
    const overlapRatio = Number(v.overlapRatio ?? 0.5);
    if (cornerOverlap && !(cornerGap > 0)) throw refusal('SHEET_VALUE', 'Give a corner gap above 0 mm.');
    if (cornerOverlap === 'partial' && !(overlapRatio > 0 && overlapRatio < 1)) throw refusal('SHEET_VALUE', 'Give an overlap ratio strictly between 0 and 1.');
    // (Part width: its relief written whole — the kernel defaults none (D119); 0 here is the sheet's T, an estimate.)
    const partWidth = o0 > 0 || o1 > 0, relief = !partWidth ? undefined : v.relief === 'none' ? { kind: 'none' as const } : { kind: v.relief as 'rectangular' | 'obround', width: rw > 0 ? rw : p.T, depth: rd > 0 ? rd : p.T };
    const node: ModelNode = { kind: 'sheet-flange', parent: refOf(p.body), edges: [p.edge.names[0]], length,
      ...(angle !== 90 ? { angle: angle } : {}), ...(r > 0 ? { bendRadius: r } : {}), ...(v.measure !== 'outer' ? { measure: v.measure as 'inner' | 'tangent' } : {}),
      ...(v.position !== 'material-inside' ? { position: v.position as 'material-outside' | 'bend-outside' } : {}), ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}), ...(relief ? { relief } : {}),
      ...(cornerOverlap ? { cornerOverlap, cornerGap, ...(cornerOverlap === 'partial' ? { overlapRatio } : {}) } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}) };
    return withNode(ctx.doc, node);
  },
};

/**
 * A corner relief (R12.3b, D119): pick the edge of a plate's corner (between its two thickness faces) before flanging its
 * two edges; a square or a round quarter cut off it, its size by default the sheet's R + T — the setback of a square
 * bend, so flanges on both edges, full length, clear each other (a round one needs √2 that).
 */
export const sheetCornerReliefCommand: Command = {
  id: 'sheet-corner-relief', label: 'Corner relief', icon: 'cad-sheet-corner', group: 'modify', keywords: 'sheet metal corner relief notch cut',
  hint: 'Cut a square or round relief off a sheet plate\u2019s corner (pick its corner edge) so the flanges of its two edges clear each other',
  available: ctx => sheetEdge(ctx) ? ok : SHEET_CORNER_NO_EDGE,
  fields: () => SHEET_CORNER_RELIEF_FIELDS,
  defaults: ctx => { const p = sheetEdge(ctx), b = p?.body.sheet; return { shape: 'square', size: b ? +(b.bendRadius + b.thickness).toFixed(6) : 3 }; },
  steps: ctx => { const p = sheetEdge(ctx); return [{ label: 'Corner', text: p ? p.edge.names[0] : 'pick a corner edge of a sheet', done: !!p }]; },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetEdge(ctx);
    const size = Number(v.size);
    if (!p || !Number.isFinite(size) || !(size > 0)) return [];
    const mid = scale(add(p.edge.a, p.edge.b), 0.5);
    const b = p.body.mesh.bounds;
    const center: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const eAxis = unitVec(sub(p.edge.b, p.edge.a));
    const toCenter = sub(center, mid);
    const radial = sub(toCenter, scale(eAxis, dot(toCenter, eAxis)));
    const rLen = len(radial);
    const dir: Vec3 = rLen > 1e-6 ? [radial[0] / rLen, radial[1] / rLen, radial[2] / rLen] : [1, 0, 0];
    return [{
      key: 'size',
      at: cleanZero(add(mid, scale(dir, size))),
      dir: cleanZero(dir),
      min: 0.1,
      step: 0.5,
    }];
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx); if (!p) throw refusal('SHEET_PICK', 'Pick a corner edge of a sheet.');
    const size = Number(v.size); if (!(size > 0)) throw refusal('SHEET_VALUE', 'Give the relief a size above 0.');
    const shape: 'square' | 'round' | 'obround' | 'tear' = v.shape === 'round' || v.shape === 'obround' || v.shape === 'tear' ? v.shape : 'square';
    return withNode(ctx.doc, { kind: 'sheet-corner-relief', parent: refOf(p.body), edges: [p.edge.names[0]], shape, size });
  },
};

/** Selected connected edges on one sheet body, or null if not an attached edge selection. */
function pathFlangeEdges(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.edges;
  if (!sel.length) return null;
  const body = ctx.bodies[sel[0].body];
  if (!body?.sheet || sel.some(s => s.body !== sel[0].body)) return null;
  const edges = sel.map(s => body.mesh.edges[s.edge]).filter(Boolean);
  if (edges.length !== sel.length) return null;
  return { body, edges, names: edges.map(e => e.names[0]).filter(Boolean) };
}

/** One selected planar face on a sheet-metal body (plus an optional single sketch path). */
export function sheetBeadPick(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.faces;
  if (sel.length !== 1) return null;
  const body = ctx.bodies[sel[0].body], face = body?.mesh.faces[sel[0].face];
  if (!body?.sheet || !face || face.kind !== 'plane') return null;
  const sketch = oneProfile(ctx);
  return { body, face, faceIndex: sel[0].face, faceName: face.nativePlaneName ?? face.name.split('+')[0], sketch };
}

interface FaceTriangulation2D {
  readonly frame: ReturnType<typeof sheetFaceFrame>;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly triangles: readonly (readonly [[number, number], [number, number], [number, number]])[];
  readonly boundaries: readonly (readonly [[number, number], [number, number]])[];
}

function extractSheetFaceTriangulation2D(body: BodyResult, faceIndex: number): FaceTriangulation2D | null {
  const face = body.mesh.faces[faceIndex];
  if (!face) return null;
  const frame = sheetFaceFrame(face);
  const { positions, indices, faceOfVertex } = body.mesh;
  const triangles: [[number, number], [number, number], [number, number]][] = [];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const project = (vi: number): [number, number] => {
    const d = sub([positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]], frame.origin);
    const u = dot(d, frame.uAxis), v = dot(d, frame.vAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    return [u, v];
  };
  const qKey = (p: [number, number]) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const halfEdges = new Map<string, [[number, number], [number, number]]>();
  const allDirected = new Set<string>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
    if (
      Math.round(faceOfVertex[i0]) !== faceIndex
      || Math.round(faceOfVertex[i1]) !== faceIndex
      || Math.round(faceOfVertex[i2]) !== faceIndex
    ) {
      continue;
    }
    const p0 = project(i0), p1 = project(i1), p2 = project(i2);
    triangles.push([p0, p1, p2]);
    for (const [a, b] of [[p0, p1], [p1, p2], [p2, p0]] as const) {
      const ka = qKey(a), kb = qKey(b);
      if (ka === kb) continue;
      const dirKey = `${ka}>${kb}`;
      allDirected.add(dirKey);
      halfEdges.set(dirKey, [a, b]);
    }
  }
  if (!triangles.length || !Number.isFinite(minU) || !Number.isFinite(maxU)) return null;
  const boundaries: [[number, number], [number, number]][] = [];
  for (const [dirKey, seg] of halfEdges) {
    const sep = dirKey.indexOf('>');
    const revKey = `${dirKey.slice(sep + 1)}>${dirKey.slice(0, sep)}`;
    if (!allDirected.has(revKey)) boundaries.push(seg);
  }
  return { frame, minU, maxU, minV, maxV, triangles, boundaries };
}

function pointInFaceTriangulation(tri2d: FaceTriangulation2D, u: number, v: number, margin: number): boolean {
  let insideAny = false;
  for (const [a, b, c] of tri2d.triangles) {
    const c1 = (b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]);
    const c2 = (c[0] - b[0]) * (v - b[1]) - (c[1] - b[1]) * (u - b[0]);
    const c3 = (a[0] - c[0]) * (v - c[1]) - (a[1] - c[1]) * (u - c[0]);
    if ((c1 >= -1e-5 && c2 >= -1e-5 && c3 >= -1e-5) || (c1 <= 1e-5 && c2 <= 1e-5 && c3 <= 1e-5)) {
      insideAny = true;
      break;
    }
  }
  if (!insideAny) return false;
  if (margin <= 0) return true;
  const marginSq = margin * margin;
  for (const [a, b] of tri2d.boundaries) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 1e-12 ? ((u - a[0]) * dx + (v - a[1]) * dy) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = a[0] + t * dx - u, py = a[1] + t * dy - v;
    if (px * px + py * py < marginSq) return false;
  }
  return true;
}

function defaultBeadPathOnFace(body: BodyResult, faceIndex: number, width: number): [[number, number], [number, number]] {
  const tri2d = extractSheetFaceTriangulation2D(body, faceIndex);
  if (!tri2d) {
    const face = body.mesh.faces[faceIndex];
    const c = face ? sheetFaceFrame(face).centerUV : [0, 0];
    return [[c[0] - 4, c[1]], [c[0] + 4, c[1]]];
  }
  const { minU, maxU, minV, maxV } = tri2d;
  const spanU = maxU - minU, spanV = maxV - minV;
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2;
  const baseSpan = Math.max(4, Math.min(spanU - width * 1.4, spanU * 0.55));
  const margin = Math.max(0.8, width * 0.55);
  const segmentClear = (a: [number, number], b: [number, number]): boolean => {
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const u = a[0] + (b[0] - a[0]) * t;
      const v = a[1] + (b[1] - a[1]) * t;
      if (!pointInFaceTriangulation(tri2d, u, v, margin)) return false;
    }
    return true;
  };
  if (segmentClear([midU - baseSpan / 2, midV], [midU + baseSpan / 2, midV])) {
    return [[+(midU - baseSpan / 2).toFixed(3), +midV.toFixed(3)], [+(midU + baseSpan / 2).toFixed(3), +midV.toFixed(3)]];
  }
  const uOffsets = [0, -0.25, 0.25, -0.3, 0.3, -0.2, 0.2, -0.35, 0.35];
  const vOffsets = [0, 0.25, -0.25, 0.33, -0.33, 0.18, -0.18];
  for (const spanFactor of [1, 0.7, 0.5, 0.35]) {
    const span = Math.max(4, baseSpan * spanFactor);
    for (const uf of uOffsets) {
      const cu = midU + uf * spanU;
      for (const vf of vOffsets) {
        const cv = midV + vf * spanV;
        const p0: [number, number] = [cu - span / 2, cv];
        const p1: [number, number] = [cu + span / 2, cv];
        if (segmentClear(p0, p1)) {
          return [[+p0[0].toFixed(3), +p0[1].toFixed(3)], [+p1[0].toFixed(3), +p1[1].toFixed(3)]];
        }
      }
    }
    const vSpan = Math.max(4, Math.min(spanV - width * 1.4, spanV * 0.55) * spanFactor);
    for (const uf of uOffsets) {
      const cu = midU + uf * spanU;
      for (const vf of vOffsets) {
        const cv = midV + vf * spanV;
        const p0: [number, number] = [cu, cv - vSpan / 2];
        const p1: [number, number] = [cu, cv + vSpan / 2];
        if (segmentClear(p0, p1)) {
          return [[+p0[0].toFixed(3), +p0[1].toFixed(3)], [+p1[0].toFixed(3), +p1[1].toFixed(3)]];
        }
      }
    }
  }
  return [[+(midU - baseSpan / 2).toFixed(3), +midV.toFixed(3)], [+(midU + baseSpan / 2).toFixed(3), +midV.toFixed(3)]];
}

export function unitVec(v: Vec3): Vec3 {
  const l = len(v);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

/**
 * Sheet Metal Path Flange (#1335): sweeps a sheet-metal flange profile along connected lines and tangent arcs —
 * either attached along selected sheet skin edges or standalone from a sketch path.
 */
export const sheetPathFlangeCommand: Command = {
  id: 'sheet-path-flange', label: 'Path flange', icon: 'cad-sheet-path-flange', group: 'modify', keywords: 'sheet metal path flange sweep contour curved rim bead',
  hint: 'Sweep a sheet-metal flange along connected sheet edges (lines and tangent arcs) or a sketch path',
  available: ctx => (pathFlangeEdges(ctx) || oneProfile(ctx)) ? ok : SHEET_PATH_FLANGE_NO_TARGET,
  fields: () => SHEET_PATH_FLANGE_FIELDS,
  defaults: ctx => ({
    height: 18,
    angle: 90,
    position: 'bend-outside',
    measure: 'outer',
    direction: 'up',
    width: 24,
    t: RULES.t,
    r: pathFlangeEdges(ctx) ? 0 : RULES.r,
    k: RULES.k,
    side: 'left',
  }),
  steps: ctx => {
    const ep = pathFlangeEdges(ctx);
    if (ep) return [{ label: 'Edges', text: `${ep.names.length} connected edge${ep.names.length === 1 ? '' : 's'}`, done: true }];
    const sk = oneProfile(ctx);
    return [{ label: 'Path', text: sk ? `Sketch ${sk.index + 1}` : 'pick connected sheet edges or a sketch', done: !!sk }];
  },
  handles: (ctx, v): HandleSpec[] => {
    const height = Number(v.height);
    if (!Number.isFinite(height) || !(height > 0)) return [];
    const sign = v.direction === 'down' ? -1 : 1;
    const ep = pathFlangeEdges(ctx);
    if (ep && ep.edges[0]) {
      const edge = ep.edges[0];
      const mid = scale(add(edge.a, edge.b), 0.5);
      const skin = ep.body.mesh.faces[edge.faces[0]];
      const rawN = skin?.normal ? unitVec(skin.normal) : ([0, 0, 1] as Vec3);
      const dir: Vec3 = cleanZero([rawN[0] * sign, rawN[1] * sign, rawN[2] * sign]);
      return [{
        key: 'height',
        at: cleanZero(add(mid, scale(dir, height))),
        dir,
        min: 0.1,
        step: 1,
      }];
    }
    const sk = oneProfile(ctx);
    if (sk) {
      const dir: Vec3 = [0, 0, sign];
      return [{
        key: 'height',
        at: [0, 0, height * sign],
        dir,
        min: 0.1,
        step: 1,
      }];
    }
    return [];
  },
  build: (ctx, v) => {
    const height = Number(v.height), angle = Number(v.angle), r = Number(v.r);
    if (!(height > 0) || !(angle > 0 && angle < 180)) throw refusal('SHEET_VALUE', 'Give the path flange a positive height and a bend angle between 0 and 180°.');
    const direction = v.direction === 'down' ? 'down' : 'up';
    const ep = pathFlangeEdges(ctx);
    if (ep) {
      if (r < 0) throw refusal('SHEET_VALUE', 'Bend radius cannot be negative.');
      const node: ModelNode = {
        kind: 'sheet-path-flange',
        parent: refOf(ep.body),
        edges: ep.names,
        height,
        ...(angle !== 90 ? { angle } : {}),
        ...(r > 0 ? { bendRadius: r } : {}),
        ...(v.measure && v.measure !== 'outer' ? { measure: v.measure as 'inner' | 'tangent' } : {}),
        ...(v.position && v.position !== 'material-inside' ? { position: v.position as 'material-outside' | 'bend-outside' } : {}),
        ...(direction !== 'up' ? { direction } : {}),
      };
      return withNode(ctx.doc, node);
    }
    const sk = oneProfile(ctx);
    if (!sk) throw refusal('SHEET_PICK', 'Pick connected sheet edges or a finished sketch path.');
    const width = Number(v.width);
    if (!(width > 0)) throw refusal('SHEET_VALUE', 'Give a positive base width for a standalone path flange.');
    const rules = rulesOf({ t: v.t, r: r > 0 ? r : RULES.r, k: v.k });
    const node: ModelNode = {
      kind: 'sheet-path-flange',
      sketch: sk.index,
      width,
      height,
      ...rules,
      side: v.side === 'right' ? 'right' : 'left',
      ...(angle !== 90 ? { angle } : {}),
      ...(direction !== 'up' ? { direction } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Formed Stiffening Bead (#1335): embosses/forms a rib along an open or closed sketch or default path on a planar sheet face
 * with selectable end condition (`rounded`, `lance`, `flat`), draft angle, and fillet radius.
 */
export const sheetBeadCommand: Command = {
  id: 'sheet-bead', label: 'Bead', icon: 'cad-sheet-bead', group: 'modify', keywords: 'sheet metal bead rib stiffener form lance louver emboss',
  hint: 'Form a stiffening bead along a sketch path (or centered across a picked sheet face)',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_BEAD_NO_FACE,
  fields: () => SHEET_BEAD_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    if (T <= 2) return SHEET_BEAD_DEFAULTS;
    const depth = Math.max(2.5, Math.ceil((0.76 * (T + 1) + 0.6) * 2) / 2);
    const width = Math.max(8, Math.ceil((2 * (T + 1) + 1) * 2) / 2);
    return { ...SHEET_BEAD_DEFAULTS, width, depth };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const width = Number(v.width), depth = Number(v.depth);
    if (!Number.isFinite(width) || !Number.isFinite(depth)) return [];
    const n = unitVec(p.face.exact?.kind === 'plane' ? p.face.exact.n : p.face.normal);
    const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
    const vAxis = unitVec(cross(n, uAxis));
    const c: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    const sign = v.direction === 'down' ? -1 : 1;
    const depthDir: Vec3 = [n[0] * sign, n[1] * sign, n[2] * sign];
    return [
      {
        key: 'depth',
        at: add(c, scale(depthDir, depth)),
        dir: depthDir,
        min: 0.2,
        step: 0.5,
        flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.2 },
      },
      {
        key: 'width',
        at: add(c, scale(vAxis, width / 2)),
        dir: vAxis,
        scale: 2,
        min: 0.5,
        step: 0.5,
      },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? `${p.faceName}${p.sketch ? ` + Sketch ${p.sketch.index + 1}` : ''}` : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const width = Number(v.width), depth = Number(v.depth), draftAngle = Number(v.draftAngle), filletRadius = Number(v.filletRadius);
    if (!(width > 0) || !(depth > 0) || draftAngle < 0 || draftAngle >= 85 || filletRadius < 0) {
      throw refusal('SHEET_VALUE', 'Give positive bead width and depth, nonnegative fillet radius, and draft angle under 85°.');
    }
    const endCondition = v.endCondition === 'lance' || v.endCondition === 'flat' ? v.endCondition : 'rounded';
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-bead',
      parent: refOf(p.body),
      face: p.faceName,
      ...(p.sketch ? { sketch: p.sketch.index } : { path: defaultBeadPathOnFace(p.body, p.faceIndex, width) }),
      width,
      depth,
      ...(draftAngle > 0 ? { draftAngle } : {}),
      ...(filletRadius > 0 ? { filletRadius } : {}),
      endCondition,
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export function sheetFaceFrame(face: DisplayMesh['faces'][number]) {
  const n = unitVec(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
  const o: Vec3 = face.exact?.kind === 'plane' ? [face.exact.o[0], face.exact.o[1], face.exact.o[2]] : [face.centroid[0], face.centroid[1], face.centroid[2]];
  const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
  const vAxis = unitVec(cross(n, uAxis));
  const d = sub(face.centroid, o);
  return { origin: o, uAxis, vAxis, normal: n, centerUV: [Math.round(dot(d, uAxis) * 10) / 10, Math.round(dot(d, vAxis) * 10) / 10] as [number, number] };
}

function defaultLouverDefaultsOnFace(
  p: NonNullable<ReturnType<typeof sheetBeadPick>> | null,
  T: number,
) {
  const height = Math.max(4, Math.ceil((T + 2.5) * 2) / 2);
  const uv: [number, number] = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
  const canonical = {
    length: 24,
    width: 8,
    height,
    count: 3,
    spacing: 12,
    angle: 0,
    direction: 'up',
    u: uv[0],
    v: uv[1],
  };
  if (!p) return canonical;
  const tri2d = extractSheetFaceTriangulation2D(p.body, p.faceIndex);
  if (!tri2d) return canonical;

  const clearMargin = Math.max(0.6, T * 0.35);
  const minLength = Math.max(6, Math.ceil((2 * T + 3) * 2) / 2);
  const stackFits = (cu: number, cv: number, length: number, width: number, count: number, spacing: number): boolean => {
    if (length < minLength || width < 2.5) return false;
    const halfL = length / 2, halfW = width / 2;
    for (let idx = 0; idx < count; idx++) {
      const shiftV = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
      const vCenter = cv + shiftV;
      const samples: [number, number][] = [
        [cu - halfL, vCenter - halfW],
        [cu + halfL, vCenter - halfW],
        [cu + halfL, vCenter + halfW],
        [cu - halfL, vCenter + halfW],
        [cu, vCenter - halfW],
        [cu, vCenter + halfW],
        [cu - halfL, vCenter],
        [cu + halfL, vCenter],
        [cu, vCenter],
      ];
      for (const [su, sv] of samples) {
        if (!pointInFaceTriangulation(tri2d, su, sv, clearMargin)) return false;
      }
    }
    return true;
  };

  if (stackFits(uv[0], uv[1], 24, 8, 3, 12)) return canonical;

  const { minU, maxU, minV, maxV } = tri2d;
  const spanU = maxU - minU, spanV = maxV - minV;
  const roundHalf = (x: number) => Math.max(3, Math.floor(x * 2) / 2);
  const candidatesUV: [number, number][] = [[uv[0], uv[1]]];
  const gridSteps = 7;
  for (let iu = 1; iu <= gridSteps; iu++) {
    const cu = Math.round((minU + (spanU * iu) / (gridSteps + 1)) * 10) / 10;
    for (let iv = 1; iv <= gridSteps; iv++) {
      const cv = Math.round((minV + (spanV * iv) / (gridSteps + 1)) * 10) / 10;
      candidatesUV.push([cu, cv]);
    }
  }
  candidatesUV.sort((a, b) => Math.hypot(a[0] - uv[0], a[1] - uv[1]) - Math.hypot(b[0] - uv[0], b[1] - uv[1]));

  const sizeTiers: readonly [number, number, number, number][] = [
    [Math.max(minLength, Math.min(24, roundHalf(spanU * 0.45))), 6, 3, 9],
    [Math.max(minLength, Math.min(20, roundHalf(spanU * 0.36))), 6, 2, 9],
    [Math.max(minLength, Math.min(18, roundHalf(spanU * 0.32))), 5, 2, 8],
    [Math.max(minLength, Math.min(20, roundHalf(spanU * 0.35))), 6, 1, 10],
    [Math.max(minLength, Math.min(16, roundHalf(spanU * 0.28))), 4.5, 1, 8],
    [minLength, 3.5, 1, 6],
  ];

  for (const [length, width, count, spacing] of sizeTiers) {
    for (const [cu, cv] of candidatesUV) {
      if (stackFits(cu, cv, length, width, count, spacing)) {
        return {
          length,
          width,
          height,
          count,
          spacing,
          angle: 0,
          direction: 'up',
          u: cu,
          v: cv,
        };
      }
    }
  }
  return canonical;
}

/**
 * Stamped Directional Louver (#2535): forms one or a linear stack of directional ventilation louvers on a planar sheet face.
 */
export const sheetLouverCommand: Command = {
  id: 'sheet-louver', label: 'Louver', icon: 'cad-sheet-louver', group: 'modify', keywords: 'sheet metal louver vent hood stamp form air cooling slot',
  hint: 'Stamp a directional ventilation louver (or stacked array of louvers) on a planar sheet-metal skin face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_LOUVER_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    return defaultLouverDefaultsOnFace(p, T);
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![length, width, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 1, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 1 } },
      { key: 'length', at: add(c, scale(f.uAxis, length / 2)), dir: f.uAxis, scale: 2, min: 4, step: 1 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 4);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && width > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive louver length, width, and height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-louver',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      height,
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Stamped Sheet-Metal Bridge Lance (#2760): punches a constant-thickness U-bridge cable-tie / clip loop on a planar sheet face.
 */
/**
 * Stamped Sheet-Metal Extruded Hole / Burring Collar (#2795): draws a flanged cylindrical collar
 * (for M3-M10 tapped screw holes, shaft bushings, or wire pass-throughs) out of a planar sheet face.
 */
export const sheetExtrudedHoleCommand: Command = {
  id: 'sheet-extruded-hole', label: 'Extruded hole', icon: 'cad-sheet-extruded-hole', group: 'modify', keywords: 'sheet metal extruded hole burring collar tapped boss flange sleeve bushing punch form',
  hint: 'Punch and draw a flanged burring collar (or row of collars) out of a planar sheet-metal face for tapping or shaft support',
  available: ctx => sheetBeadPick(ctx) ? ok : no('Pick one planar skin face of a sheet-metal body.'),
  fields: () => SHEET_EXTRUDED_HOLE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      innerDiameter: 5,
      height: Math.max(2.5, Math.ceil((T * 2) * 2) / 2),
      wallThickness: Math.max(0.4, Number((T * 0.75).toFixed(2))),
      flare: Number((T * 0.45).toFixed(2)),
      count: 1,
      spacing: 18,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const innerDiameter = Number(v.innerDiameter), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![innerDiameter, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 0.5, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.5 } },
      { key: 'innerDiameter', at: add(add(c, scale(hDir, height)), scale(f.uAxis, innerDiameter / 2)), dir: f.uAxis, scale: 2, min: 1.2, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const innerDiameter = Number(v.innerDiameter), height = Number(v.height);
    const wallThickness = v.wallThickness === undefined ? undefined : Number(v.wallThickness);
    const flare = v.flare === undefined ? undefined : Number(v.flare);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? innerDiameter + 12);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(innerDiameter > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive extruded hole inner diameter and collar height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-extruded-hole',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      innerDiameter,
      height,
      ...(wallThickness !== undefined && Number.isFinite(wallThickness) ? { wallThickness } : {}),
      ...(flare !== undefined && Number.isFinite(flare) ? { flare } : {}),
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export const sheetBridgeLanceCommand: Command = {
  id: 'sheet-bridge-lance', label: 'Bridge lance', icon: 'cad-sheet-bridge-lance', group: 'modify', keywords: 'sheet metal bridge lance cable tie clip strap loop harness anchor form stamp',
  hint: 'Punch a raised U-bridge cable-tie or clip loop (or array of bridges) out of a planar sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_BRIDGE_LANCE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      length: 22,
      width: 6,
      height: Math.max(4.5, Math.ceil((T + 3) * 2) / 2),
      legAngle: 60,
      count: 1,
      spacing: 12,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![length, width, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 1, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 1 } },
      { key: 'length', at: add(c, scale(f.uAxis, length / 2)), dir: f.uAxis, scale: 2, min: 6, step: 1 },
      { key: 'width', at: add(c, scale(f.vAxis, width / 2)), dir: f.vAxis, scale: 2, min: 1.5, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const legAngle = Number(v.legAngle ?? 60);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 6);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && width > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive bridge lance length, width, and height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-bridge-lance',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      height,
      ...(legAngle !== 60 ? { legAngle } : {}),
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export const SHEET_KNOCKOUT_NO_FACE = no('Pick one planar skin face of a sheet-metal body.');

const SHEET_CARD_GUIDE_STYLE_OPTIONS = [
  { value: 'lanced', label: 'Lanced bridge rails' },
  { value: 'embossed', label: 'Embossed sealed rails' },
] as const;

export const SHEET_CARD_GUIDE_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: SHEET_CARD_GUIDE_STYLE_OPTIONS },
  { key: 'length', label: 'Guide length', kind: 'mm', min: 10, max: 500, step: 2 },
  { key: 'slotWidth', label: 'Card slot width', kind: 'mm', min: 0.8, max: 30, step: 0.2 },
  { key: 'railHeight', label: 'Rail height', kind: 'mm', min: 1, max: 40, step: 0.5 },
  { key: 'railWidth', label: 'Rail width', kind: 'mm', min: 1, max: 20, step: 0.5 },
  { key: 'leadIn', label: 'Entry ramp', kind: 'mm', min: 0, max: 30, step: 0.5 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];

const SHEET_HALF_SHEAR_SHAPE_OPTIONS = [
  { value: 'round', label: 'Round dowel' },
  { value: 'obround', label: 'Obround locator' },
] as const;

const SHEET_HALF_SHEAR_RECESS_OPTIONS = [
  { value: 'yes', label: 'Stamped half-shear (with opposite recess)' },
  { value: 'no', label: 'Solid projection boss (no recess)' },
] as const;

const SHEET_HALF_SHEAR_DIRECTION_OPTIONS = [
  { value: 'up', label: 'Outward (+face normal)' },
  { value: 'down', label: 'Opposite side (−face normal)' },
] as const;

export const SHEET_HALF_SHEAR_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: SHEET_HALF_SHEAR_SHAPE_OPTIONS },
  { key: 'diameter', label: 'Dowel Ø / width', kind: 'mm', min: 1.5, max: 60, step: 0.5 },
  { key: 'slotLength', label: 'Obround length', kind: 'mm', min: 3, max: 120, step: 1, when: v => v.shape === 'obround' },
  { key: 'depth', label: 'Shear depth', kind: 'mm', min: 0.2, max: 10, step: 0.1 },
  { key: 'chamfer', label: 'Tip chamfer', kind: 'mm', min: 0, max: 5, step: 0.1, when: v => v.shape !== 'obround' },
  { key: 'recess', label: 'Opposite recess', kind: 'choice', options: SHEET_HALF_SHEAR_RECESS_OPTIONS },
  { key: 'direction', label: 'Direction', kind: 'choice', options: SHEET_HALF_SHEAR_DIRECTION_OPTIONS },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15, when: v => v.shape === 'obround' },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];

export const SHEET_LANCE_TAB_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Tab length', kind: 'mm', min: 4, max: 120, step: 1 },
  { key: 'width', label: 'Tab width', kind: 'mm', min: 2.5, max: 80, step: 1 },
  { key: 'bendAngle', label: 'Bend angle', kind: 'deg', min: 20, max: 90, step: 5 },
  { key: 'holeDiameter', label: 'Hole Ø (0: solid)', kind: 'mm', min: 0, max: 40, step: 0.5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: SHEET_HALF_SHEAR_DIRECTION_OPTIONS },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];
export const SHEET_FLAT_CUT_SHAPE_OPTIONS = [
  { value: 'circle', label: 'Round hole' },
  { value: 'rectangle', label: 'Rectangle cutout' },
  { value: 'slot', label: 'Stadium slot' },
] as const;

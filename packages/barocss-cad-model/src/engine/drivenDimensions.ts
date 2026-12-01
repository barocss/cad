import { closestPointOnTriangle, type Brep, type CadPartSnapshot } from '@barocss/cad';
import { dimParameterNames, isDimObject } from '../doc/dim';
import { parentsOf } from '../doc/graph';
import { bodyKeyFor, featureId, nodeIndexOf, serialOf } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import type { SketchReferenceDimension } from '../doc/sketchTypes';
import type { BodyRef, DrivenDimensionSpec, ModelNode, SketchNode, StudioDoc } from '../doc/types';
import { finiteBinary64Integer } from './binary64';
import { bodyMesh, type DisplayFace, type DisplayMesh } from './mesh';
import { refusal } from './refusal';
import { cross, dot, len, sub, unit, type Vec3 } from './vec3';

export const DRIVEN_PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

export interface DrivenBodyInput {
  readonly key?: string;
  readonly ref?: BodyRef;
  readonly mesh: DisplayMesh;
}

export interface DrivenDimensionEntry {
  readonly name: string;
  readonly kind: 'face-distance' | 'edge-length' | 'sketch-reference';
  readonly producers: readonly number[];
  readonly evalAt: number;
  readonly sourceSummary: string;
  readonly spec: DrivenDimensionSpec | { kind: 'sketch-reference'; sketch: number; ref: SketchReferenceDimension };
}

export interface DrivenDimensionPlan {
  readonly entries: readonly DrivenDimensionEntry[];
  readonly byNode: ReadonlyMap<number, readonly DrivenDimensionEntry[]>;
  readonly allNames: ReadonlySet<string>;
}

export interface ParameterUsage {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly label: string;
  readonly kind: ModelNode['kind'];
  readonly fields: readonly string[];
  readonly bodyKey?: string;
}

export function collectReferencedParameterNames(value: unknown, out = new Set<string>()): Set<string> {
  if (!value || typeof value !== 'object') return out;
  if (isDimObject(value)) {
    for (const name of dimParameterNames(value)) out.add(name);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object') collectReferencedParameterNames(item, out);
    }
    return out;
  }
  for (const item of Object.values(value)) {
    if (item && typeof item === 'object') collectReferencedParameterNames(item, out);
  }
  return out;
}

function collectFieldPaths(value: unknown, name: string, prefix: string, out: string[]): void {
  if (!value || typeof value !== 'object') return;
  if (isDimObject(value)) {
    if (dimParameterNames(value).includes(name)) out.push(prefix || 'value');
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (child && typeof child === 'object') {
        collectFieldPaths(child, name, prefix ? `${prefix}[${i}]` : `[${i}]`, out);
      }
    }
    return;
  }
  for (const [k, child] of Object.entries(value)) {
    if (k === 'id' || k === 'kind' || k === 'sigs' || k === 'rematched') continue;
    if (child && typeof child === 'object') {
      collectFieldPaths(child, name, prefix ? `${prefix}.${k}` : k, out);
    }
  }
}

/** Collect every feature/sketch node using parameter or driven dimension `name`. */
export function parameterUsages(doc: Pick<StudioDoc, 'nodes' | 'outputs'>, name: string): ParameterUsage[] {
  const out: ParameterUsage[] = [];
  const outputsByNode = new Map<number, string>();
  for (const [key, ref] of Object.entries(doc.outputs ?? {})) {
    if (ref && Number.isInteger(ref.node) && !outputsByNode.has(ref.node)) {
      outputsByNode.set(ref.node, key);
    }
  }
  doc.nodes.forEach((node, i) => {
    const fields: string[] = [];
    collectFieldPaths(node, name, '', fields);
    if (!fields.length) return;
    const bodyKey = outputsByNode.get(i) ?? (node.kind !== 'sketch' && node.kind !== 'driven-sketch' && node.kind !== 'skeleton' ? bodyKeyFor(doc.nodes, i) : undefined);
    out.push({
      nodeIndex: i,
      nodeId: featureId(doc.nodes, i),
      label: featureLabel(node, i, doc.nodes),
      kind: node.kind,
      fields,
      ...(bodyKey ? { bodyKey } : {}),
    });
  });
  return out;
}

function drivenProducerNodes(spec: DrivenDimensionSpec): number[] {
  if (spec.kind === 'edge-length') return [spec.target.body.node];
  return spec.a.body.node === spec.b.body.node ? [spec.a.body.node] : [spec.a.body.node, spec.b.body.node];
}

function summarizeSpec(doc: Pick<StudioDoc, 'nodes'>, spec: DrivenDimensionSpec | { kind: 'sketch-reference'; sketch: number; ref: SketchReferenceDimension }): string {
  if (spec.kind === 'sketch-reference') {
    const label = spec.ref.kind === 'distance' ? 'distance' : spec.ref.kind === 'dx' ? 'horizontal' : 'vertical';
    return `Sketch ${spec.sketch + 1} ${label}`;
  }
  if (spec.kind === 'edge-length') {
    const feat = featureId(doc.nodes, spec.target.body.node);
    return `Edge length · ${spec.target.edge || feat}`;
  }
  return `Face distance · ${spec.a.face} ↔ ${spec.b.face}`;
}

export function collectDrivenEntries(doc: StudioDoc, limit = doc.nodes.length): DrivenDimensionEntry[] {
  const entries: DrivenDimensionEntry[] = [];
  const seenNames = new Set<string>();
  const register = (entry: DrivenDimensionEntry) => {
    if (!DRIVEN_PARAMETER_NAME.test(entry.name)) {
      throw refusal('PARAMETER_NAME', `driven dimension name must start with a letter or _ and contain only letters, digits and _ (up to 32), not ${JSON.stringify(entry.name)}`);
    }
    if (Object.hasOwn(doc.parameters ?? {}, entry.name)) {
      throw refusal('PARAMETER_EXISTS', `driven dimension ${entry.name} conflicts with existing document parameter ${entry.name}`);
    }
    if (seenNames.has(entry.name)) {
      throw refusal('PARAMETER_EXISTS', `duplicate driven dimension name ${entry.name}`);
    }
    seenNames.add(entry.name);
    entries.push(entry);
  };

  doc.nodes.forEach((node, i) => {
    if (i >= limit || node.kind !== 'sketch') return;
    const refs = [...(node.outline?.references ?? []), ...(node.references ?? [])];
    if (!refs.length) return;
    const seenIds = new Set<string>();
    for (const ref of refs) {
      if (seenIds.has(ref.id)) continue;
      seenIds.add(ref.id);
      if (ref.name === undefined) continue;
      register({
        name: ref.name,
        kind: 'sketch-reference',
        producers: [i],
        evalAt: i,
        sourceSummary: summarizeSpec(doc, { kind: 'sketch-reference', sketch: i, ref }),
        spec: { kind: 'sketch-reference', sketch: i, ref },
      });
    }
  });

  for (const [name, spec] of Object.entries(doc.drivenDimensions ?? {})) {
    const producers = drivenProducerNodes(spec);
    for (const p of producers) {
      if (!Number.isInteger(p) || p < 0 || p >= doc.nodes.length) {
        throw refusal('BAD_REFERENCE', `driven dimension ${name} references missing feature index ${p}`);
      }
    }
    const evalAt = Math.max(...producers);
    if (evalAt >= limit) continue;
    register({
      name,
      kind: spec.kind,
      producers,
      evalAt,
      sourceSummary: summarizeSpec(doc, spec),
      spec,
    });
  }

  return entries;
}

/**
 * Validate driven dimension declarations and check for cyclic dependencies across
 * parameter expressions, driven dimensions, and upstream feature parents.
 */
export function planDrivenDimensions(doc: StudioDoc, limit = doc.nodes.length): DrivenDimensionPlan {
  const activeEntries = collectDrivenEntries(doc, limit);
  const allEntries = limit < doc.nodes.length ? collectDrivenEntries(doc, doc.nodes.length) : activeEntries;
  const byName = new Map(allEntries.map(e => [e.name, e] as const));
  const allNames = new Set(byName.keys());

  if (allEntries.length) {
    const n = doc.nodes.length;
    const adj = Array.from({ length: n }, (_, i): number[] => {
      const node = doc.nodes[i];
      const deps = new Set<number>(parentsOf(node).filter(p => Number.isInteger(p) && p >= 0 && p < n));
      const usedParams = collectReferencedParameterNames(node);
      for (const param of usedParams) {
        const entry = byName.get(param);
        if (!entry) continue;
        // Same-feature or backward reference against a driven dimension produced at or after node i is a cycle.
        if (i <= entry.evalAt) {
          throw refusal(
            'PARAMETER_CYCLE',
            `Circular dependency: feature ${featureLabel(node, i, doc.nodes)} (${featureId(doc.nodes, i)}) references driven dimension "${entry.name}" produced at or downstream of that feature.`,
          );
        }
        for (const p of entry.producers) deps.add(p);
      }
      return [...deps];
    });

    // 3-color DFS across structural + driven-dimension dependencies.
    const state = new Uint8Array(n); // 0 unvisited, 1 visiting, 2 visited
    const stack: number[] = [];
    const visit = (u: number): void => {
      state[u] = 1;
      stack.push(u);
      for (const v of adj[u]) {
        if (state[v] === 1) {
          const cycle = [...stack.slice(stack.indexOf(v)), v].map(idx => featureId(doc.nodes, idx)).join(' -> ');
          throw refusal('PARAMETER_CYCLE', `Circular dependency detected involving driven dimension references: ${cycle}.`);
        }
        if (state[v] === 0) visit(v);
      }
      stack.pop();
      state[u] = 2;
    };
    for (let i = 0; i < n; i++) {
      if (state[i] === 0) visit(i);
    }
  }

  const byNode = new Map<number, DrivenDimensionEntry[]>();
  for (const entry of activeEntries) {
    const list = byNode.get(entry.evalAt) ?? [];
    list.push(entry);
    byNode.set(entry.evalAt, list);
  }
  return { entries: activeEntries, byNode, allNames };
}

function findFaceIndex(mesh: DisplayMesh, faceName: string): number {
  return mesh.faces.findIndex(f =>
    f.name === faceName
    || f.nativePlaneName === faceName
    || Boolean(f.nativeFaces?.some(nf => nf.name === faceName)),
  );
}

function faceTriangles(mesh: DisplayMesh, faceIndex: number): [Vec3, Vec3, Vec3][] {
  const { positions, indices, faceOfVertex } = mesh;
  const tris: [Vec3, Vec3, Vec3][] = [];
  const pt = (v: number): Vec3 => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (faceOfVertex[a] === faceIndex || faceOfVertex[b] === faceIndex || faceOfVertex[c] === faceIndex) {
      tris.push([pt(a), pt(b), pt(c)]);
    }
  }
  return tris;
}

function facePlaneInfo(face: DisplayFace): { n: Vec3; o: Vec3 } | null {
  if (face.exact?.kind === 'plane') return { n: unit(face.exact.n), o: face.exact.o };
  if (face.kind === 'plane') return { n: unit(face.normal), o: face.centroid };
  return null;
}

type Triangle = readonly [Vec3, Vec3, Vec3];
type TriBox = readonly [number, number, number, number, number, number];

const ordinary = (x: number): boolean => x === 0 || (Math.abs(x) >= 2 ** -300 && Math.abs(x) <= 2 ** 300);

function exactVolume(a: Vec3, b: Vec3, c: Vec3, d: Vec3): bigint {
  const ox = finiteBinary64Integer(a[0]);
  const oy = finiteBinary64Integer(a[1]);
  const oz = finiteBinary64Integer(a[2]);
  const ux = finiteBinary64Integer(b[0]) - ox, uy = finiteBinary64Integer(b[1]) - oy, uz = finiteBinary64Integer(b[2]) - oz;
  const vx = finiteBinary64Integer(c[0]) - ox, vy = finiteBinary64Integer(c[1]) - oy, vz = finiteBinary64Integer(c[2]) - oz;
  const wx = finiteBinary64Integer(d[0]) - ox, wy = finiteBinary64Integer(d[1]) - oy, wz = finiteBinary64Integer(d[2]) - oz;
  return ux * (vy * wz - vz * wy) + uy * (vz * wx - vx * wz) + uz * (vx * wy - vy * wx);
}

function volumeSign(a: Vec3, b: Vec3, c: Vec3, d: Vec3): -1 | 0 | 1 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const wx = d[0] - a[0], wy = d[1] - a[1], wz = d[2] - a[2];
  if (
    ordinary(ux) && ordinary(uy) && ordinary(uz)
    && ordinary(vx) && ordinary(vy) && ordinary(vz)
    && ordinary(wx) && ordinary(wy) && ordinary(wz)
  ) {
    const x = vy * wz, y = vz * wx, z = vx * wy;
    const xx = vz * wy, yy = vx * wz, zz = vy * wx;
    const det = ux * (x - xx) + uy * (y - yy) + uz * (z - zz);
    const mag = Math.abs(ux) * (Math.abs(x) + Math.abs(xx))
      + Math.abs(uy) * (Math.abs(y) + Math.abs(yy))
      + Math.abs(uz) * (Math.abs(z) + Math.abs(zz));
    if (mag === 0 || Math.abs(det) > 16 * Number.EPSILON * mag) {
      return det > 0 ? 1 : det < 0 ? -1 : 0;
    }
  }
  const ex = exactVolume(a, b, c, d);
  return ex > 0n ? 1 : ex < 0n ? -1 : 0;
}

function exactOrient2d(a: Vec3, b: Vec3, c: Vec3, ix: number, iy: number): bigint {
  const ax = finiteBinary64Integer(a[ix]), ay = finiteBinary64Integer(a[iy]);
  const ux = finiteBinary64Integer(b[ix]) - ax, uy = finiteBinary64Integer(b[iy]) - ay;
  const vx = finiteBinary64Integer(c[ix]) - ax, vy = finiteBinary64Integer(c[iy]) - ay;
  return ux * vy - uy * vx;
}

function orient2dSign(a: Vec3, b: Vec3, c: Vec3, ix: number, iy: number): -1 | 0 | 1 {
  const ux = b[ix] - a[ix], uy = b[iy] - a[iy];
  const vx = c[ix] - a[ix], vy = c[iy] - a[iy];
  if (ordinary(ux) && ordinary(uy) && ordinary(vx) && ordinary(vy)) {
    const p1 = ux * vy, p2 = uy * vx;
    const det = p1 - p2;
    const mag = Math.abs(p1) + Math.abs(p2);
    if (mag === 0 || Math.abs(det) > 16 * Number.EPSILON * mag) {
      return det > 0 ? 1 : det < 0 ? -1 : 0;
    }
  }
  const ex = exactOrient2d(a, b, c, ix, iy);
  return ex > 0n ? 1 : ex < 0n ? -1 : 0;
}

function triBox([a, b, c]: Triangle): TriBox {
  return [
    Math.min(a[0], b[0], c[0]),
    Math.min(a[1], b[1], c[1]),
    Math.min(a[2], b[2], c[2]),
    Math.max(a[0], b[0], c[0]),
    Math.max(a[1], b[1], c[1]),
    Math.max(a[2], b[2], c[2]),
  ];
}

function boxesOverlap(a: TriBox, b: TriBox): boolean {
  return a[0] <= b[3] && a[3] >= b[0]
    && a[1] <= b[4] && a[4] >= b[1]
    && a[2] <= b[5] && a[5] >= b[2];
}

function boxDistSq(a: TriBox, b: TriBox): number {
  const dx = Math.max(a[0] - b[3], 0, b[0] - a[3]);
  const dy = Math.max(a[1] - b[4], 0, b[1] - a[4]);
  const dz = Math.max(a[2] - b[5], 0, b[2] - a[5]);
  return dx * dx + dy * dy + dz * dz;
}

function segmentIntersectsTriangle(p: Vec3, q: Vec3, [a, b, c]: Triangle): boolean {
  for (let k = 0; k < 3; k++) {
    if (Math.max(p[k], q[k]) < Math.min(a[k], b[k], c[k])
      || Math.min(p[k], q[k]) > Math.max(a[k], b[k], c[k])) return false;
  }
  const sp = volumeSign(a, b, c, p), sq = volumeSign(a, b, c, q);
  if (sp === sq) return false;
  const s0 = volumeSign(p, q, a, b), s1 = volumeSign(p, q, b, c), s2 = volumeSign(p, q, c, a);
  const hasPos = s0 > 0 || s1 > 0 || s2 > 0;
  const hasNeg = s0 < 0 || s1 < 0 || s2 < 0;
  return !(hasPos && hasNeg);
}

function nonDegenerateDropAxis(a: Vec3, b: Vec3, c: Vec3): 0 | 1 | 2 | null {
  const n = cross(sub(b, a), sub(c, a));
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  const order: (0 | 1 | 2)[] = ax >= ay && ax >= az
    ? [0, 1, 2]
    : ay >= az ? [1, 0, 2] : [2, 0, 1];
  for (const drop of order) {
    const ix = drop === 0 ? 1 : 0;
    const iy = drop === 2 ? 1 : 2;
    if (orient2dSign(a, b, c, ix, iy) !== 0) return drop;
  }
  return null;
}

function pointInTriangle2d(p: Vec3, [a, b, c]: Triangle, ix: number, iy: number): boolean {
  const s1 = orient2dSign(a, b, p, ix, iy);
  const s2 = orient2dSign(b, c, p, ix, iy);
  const s3 = orient2dSign(c, a, p, ix, iy);
  if ((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0)) return false;
  if (s1 === 0 && s2 === 0 && s3 === 0) {
    return p[ix] >= Math.min(a[ix], b[ix], c[ix]) && p[ix] <= Math.max(a[ix], b[ix], c[ix])
      && p[iy] >= Math.min(a[iy], b[iy], c[iy]) && p[iy] <= Math.max(a[iy], b[iy], c[iy]);
  }
  return true;
}

function segmentsIntersect2d(a: Vec3, b: Vec3, c: Vec3, d: Vec3, ix: number, iy: number): boolean {
  if (
    Math.max(a[ix], b[ix]) < Math.min(c[ix], d[ix])
    || Math.min(a[ix], b[ix]) > Math.max(c[ix], d[ix])
    || Math.max(a[iy], b[iy]) < Math.min(c[iy], d[iy])
    || Math.min(a[iy], b[iy]) > Math.max(c[iy], d[iy])
  ) return false;
  const o1 = orient2dSign(a, b, c, ix, iy);
  const o2 = orient2dSign(a, b, d, ix, iy);
  const o3 = orient2dSign(c, d, a, ix, iy);
  const o4 = orient2dSign(c, d, b, ix, iy);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) return true;
  const onBox = (p: Vec3, u: Vec3, v: Vec3) =>
    p[ix] >= Math.min(u[ix], v[ix]) && p[ix] <= Math.max(u[ix], v[ix])
    && p[iy] >= Math.min(u[iy], v[iy]) && p[iy] <= Math.max(u[iy], v[iy]);
  return (o1 === 0 && onBox(c, a, b))
    || (o2 === 0 && onBox(d, a, b))
    || (o3 === 0 && onBox(a, c, d))
    || (o4 === 0 && onBox(b, c, d));
}

function coplanarTrianglesIntersect(ta: Triangle, tb: Triangle): boolean {
  const [a0, a1, a2] = ta, [b0, b1, b2] = tb;
  let drop = nonDegenerateDropAxis(a0, a1, a2);
  if (drop !== null) {
    if (volumeSign(a0, a1, a2, b0) !== 0 || volumeSign(a0, a1, a2, b1) !== 0 || volumeSign(a0, a1, a2, b2) !== 0) {
      return false;
    }
  } else {
    drop = nonDegenerateDropAxis(b0, b1, b2);
    if (drop === null) return false;
    if (volumeSign(b0, b1, b2, a0) !== 0 || volumeSign(b0, b1, b2, a1) !== 0 || volumeSign(b0, b1, b2, a2) !== 0) {
      return false;
    }
  }
  const ix = drop === 0 ? 1 : 0;
  const iy = drop === 2 ? 1 : 2;
  for (const p of ta) if (pointInTriangle2d(p, tb, ix, iy)) return true;
  for (const p of tb) if (pointInTriangle2d(p, ta, ix, iy)) return true;
  const edgesA: [Vec3, Vec3][] = [[a0, a1], [a1, a2], [a2, a0]];
  const edgesB: [Vec3, Vec3][] = [[b0, b1], [b1, b2], [b2, b0]];
  for (const [p0, p1] of edgesA) {
    for (const [q0, q1] of edgesB) {
      if (segmentsIntersect2d(p0, p1, q0, q1, ix, iy)) return true;
    }
  }
  return false;
}

function trianglesIntersect(ta: Triangle, tb: Triangle): boolean {
  const [a0, a1, a2] = ta, [b0, b1, b2] = tb;
  for (const p of [a0, a1, a2, b0, b1, b2]) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) return false;
  }
  if (segmentIntersectsTriangle(a0, a1, tb) || segmentIntersectsTriangle(a1, a2, tb) || segmentIntersectsTriangle(a2, a0, tb)) {
    return true;
  }
  if (segmentIntersectsTriangle(b0, b1, ta) || segmentIntersectsTriangle(b1, b2, ta) || segmentIntersectsTriangle(b2, b0, ta)) {
    return true;
  }
  return coplanarTrianglesIntersect(ta, tb);
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function pointSegmentDistSq(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t = lenSq > 1e-300 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / lenSq)) : 0;
  const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
  return dx * dx + dy * dy + dz * dz;
}

function pointTriangleDistSq(p: Vec3, [a, b, c]: Triangle, scratch: Vec3): number {
  closestPointOnTriangle(p, a, b, c, scratch);
  if (Number.isFinite(scratch[0]) && Number.isFinite(scratch[1]) && Number.isFinite(scratch[2])) {
    return distSq(p, scratch);
  }
  return Math.min(pointSegmentDistSq(p, a, b), pointSegmentDistSq(p, b, c), pointSegmentDistSq(p, c, a));
}

function segmentSegmentDistSq(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1x = q1[0] - p1[0], d1y = q1[1] - p1[1], d1z = q1[2] - p1[2];
  const d2x = q2[0] - p2[0], d2y = q2[1] - p2[1], d2z = q2[2] - p2[2];
  const rx = p1[0] - p2[0], ry = p1[1] - p2[1], rz = p1[2] - p2[2];
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  if (a <= 1e-300 && e <= 1e-300) return rx * rx + ry * ry + rz * rz;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (a <= 1e-300) {
    t = Math.min(1, Math.max(0, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-300) {
      s = Math.min(1, Math.max(0, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-20 * a * e ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }
  const dx = rx + d1x * s - d2x * t;
  const dy = ry + d1y * s - d2y * t;
  const dz = rz + d1z * s - d2z * t;
  return dx * dx + dy * dy + dz * dz;
}

function triangleTriangleDistSq(ta: Triangle, tb: Triangle, scratch: Vec3): number {
  let best = Infinity;
  for (const p of ta) {
    const d = pointTriangleDistSq(p, tb, scratch);
    if (d === 0) return 0;
    if (d < best) best = d;
  }
  for (const p of tb) {
    const d = pointTriangleDistSq(p, ta, scratch);
    if (d === 0) return 0;
    if (d < best) best = d;
  }
  const [a0, a1, a2] = ta, [b0, b1, b2] = tb;
  const edgesA: [Vec3, Vec3][] = [[a0, a1], [a1, a2], [a2, a0]];
  const edgesB: [Vec3, Vec3][] = [[b0, b1], [b1, b2], [b2, b0]];
  for (const [p1, q1] of edgesA) {
    for (const [p2, q2] of edgesB) {
      const d = segmentSegmentDistSq(p1, q1, p2, q2);
      if (d === 0) return 0;
      if (d < best) best = d;
    }
  }
  return best;
}

/** Measure exact planar normal distance or closest surface distance between two named faces. */
export function measureFaceDistanceFromMeshes(
  meshA: DisplayMesh,
  faceNameA: string,
  meshB: DisplayMesh,
  faceNameB: string,
  mode: 'normal' | 'min' = 'normal',
): number | null {
  const ia = findFaceIndex(meshA, faceNameA);
  const ib = findFaceIndex(meshB, faceNameB);
  if (ia < 0 || ib < 0) return null;
  const fa = meshA.faces[ia], fb = meshB.faces[ib];
  const pa = facePlaneInfo(fa), pb = facePlaneInfo(fb);
  if (mode !== 'min' && pa && pb && Math.abs(Math.abs(dot(pa.n, pb.n)) - 1) <= 1e-6) {
    return Math.abs(dot(sub(pb.o, pa.o), pa.n));
  }
  const ta = faceTriangles(meshA, ia), tb = faceTriangles(meshB, ib);
  if (!ta.length || !tb.length) return null;
  const boxesA = ta.map(triBox);
  const boxesB = tb.map(triBox);
  const scratch: Vec3 = [0, 0, 0];
  let bestSq = Infinity;
  for (let i = 0; i < ta.length; i++) {
    const triA = ta[i], boxA = boxesA[i];
    for (let j = 0; j < tb.length; j++) {
      const triB = tb[j], boxB = boxesB[j];
      if (boxesOverlap(boxA, boxB) && trianglesIntersect(triA, triB)) return 0;
      if (boxDistSq(boxA, boxB) > bestSq) continue;
      const dSq = triangleTriangleDistSq(triA, triB, scratch);
      if (dSq === 0) return 0;
      if (dSq < bestSq) bestSq = dSq;
    }
  }
  return Number.isFinite(bestSq) ? Math.sqrt(bestSq) : null;
}

/** Measure the curve/chord length of a persistent named edge on a DisplayMesh. */
export function measureEdgeLengthFromMesh(mesh: DisplayMesh, edgeName: string): number | null {
  const edge = mesh.edges.find(e => e.names.includes(edgeName));
  if (!edge) return null;
  if (edge.straight) return len(sub(edge.b, edge.a));
  if (edge.nativeCircle && len(sub(edge.b, edge.a)) <= 1e-6) {
    return 2 * Math.PI * edge.nativeCircle.radius;
  }
  let total = 0;
  for (let i = 0; i < mesh.edgeOfSegment.length; i++) {
    if (mesh.edgeOfSegment[i] !== edge.index) continue;
    const base = i * 6;
    const dx = mesh.edgeLines[base + 3] - mesh.edgeLines[base];
    const dy = mesh.edgeLines[base + 4] - mesh.edgeLines[base + 1];
    const dz = mesh.edgeLines[base + 5] - mesh.edgeLines[base + 2];
    total += Math.hypot(dx, dy, dz);
  }
  return total > 0 ? total : len(sub(edge.b, edge.a));
}

function sketchEndpointCoords(node: SketchNode): { ids: readonly string[]; points: readonly [number, number][] } | null {
  const ids = node.sideTags?.outer;
  if (!ids?.length) return null;
  if (node.profile === 'polygon') {
    const pts = node.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
    return pts.length === ids.length && pts.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1])) ? { ids, points: pts } : null;
  }
  if (node.profile === 'rectangle') {
    const x0 = Number(node.min[0]), y0 = Number(node.min[1]), x1 = Number(node.max[0]), y1 = Number(node.max[1]);
    if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
    const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return pts.length === ids.length ? { ids, points: pts } : null;
  }
  if (node.profile === 'loop') {
    const pts = node.segments.map(s => [Number(s.start[0]), Number(s.start[1])] as [number, number]);
    return pts.length === ids.length && pts.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1])) ? { ids, points: pts } : null;
  }
  return null;
}

/** Compute the current numeric value of one resolved SketchReferenceDimension by endpoint IDs. */
export function measureSketchReferenceFromNode(resolvedSketch: SketchNode, ref: SketchReferenceDimension): number | null {
  const data = sketchEndpointCoords(resolvedSketch);
  if (!data) return null;
  let ia = -1, ib = -1;
  for (let i = 0; i < data.ids.length; i++) {
    if (data.ids[i] === ref.aId) {
      if (ia >= 0) return null;
      ia = i;
    }
    if (data.ids[i] === ref.bId) {
      if (ib >= 0) return null;
      ib = i;
    }
  }
  if (ia < 0 || ib < 0 || ia === ib) return null;
  const a = data.points[ia], b = data.points[ib];
  if (ref.kind === 'dx') return Math.abs(b[0] - a[0]);
  if (ref.kind === 'dy') return Math.abs(b[1] - a[1]);
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function outputForBodyRef(doc: StudioDoc, outputs: CadPartSnapshot['outputs'], bodyRef: BodyRef): CadPartSnapshot['outputs'][number] | undefined {
  const targetKey = bodyKeyFor(doc.nodes, bodyRef.node, bodyRef.side);
  return outputs.find(o => {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(o.id);
    if (!m) return o.id === targetKey;
    const idx = nodeIndexOf(doc.nodes, m[1]);
    const k = serialOf(m[1]);
    if (bodyRef.side === 'solid') return (idx === bodyRef.node || k === bodyRef.node) && m[2] === undefined;
    if (bodyRef.side === 'negative') return (idx === bodyRef.node || k === bodyRef.node) && m[2] === '0';
    if (bodyRef.side === 'positive') return (idx === bodyRef.node || k === bodyRef.node) && m[2] === '1';
    if (bodyRef.side.startsWith('part')) return (idx === bodyRef.node || k === bodyRef.node) && m[2] === bodyRef.side.slice(4);
    return false;
  });
}

const snapshotMeshCache = new WeakMap<Brep, DisplayMesh>();
function brepDisplayMesh(brep: Brep): DisplayMesh {
  let mesh = snapshotMeshCache.get(brep);
  if (!mesh) {
    mesh = bodyMesh(brep, 0);
    snapshotMeshCache.set(brep, mesh);
  }
  return mesh;
}

/** Measure one model-level driven dimension against an evaluated prefix snapshot. */
export function evaluateModelDrivenFromSnapshot(doc: StudioDoc, entry: DrivenDimensionEntry, snapshot: CadPartSnapshot): number | null {
  const spec = entry.spec;
  if (spec.kind === 'edge-length') {
    const out = outputForBodyRef(doc, snapshot.outputs, spec.target.body);
    if (!out) return null;
    return measureEdgeLengthFromMesh(brepDisplayMesh(out.brep), spec.target.edge);
  }
  if (spec.kind === 'face-distance') {
    const outA = outputForBodyRef(doc, snapshot.outputs, spec.a.body);
    const outB = outputForBodyRef(doc, snapshot.outputs, spec.b.body);
    if (!outA || !outB) return null;
    return measureFaceDistanceFromMeshes(
      brepDisplayMesh(outA.brep),
      spec.a.face,
      brepDisplayMesh(outB.brep),
      spec.b.face,
      spec.mode,
    );
  }
  return null;
}

/** Resolve all driven dimension values against already-evaluated Studio bodies for UI display and expression preview. */
export function evaluateDrivenDimensionsFromBodies(
  doc: StudioDoc,
  bodies: readonly DrivenBodyInput[],
  resolveSketch?: (node: SketchNode, params: Readonly<Record<string, number>>) => SketchNode,
): {
  entries: readonly DrivenDimensionEntry[];
  values: Readonly<Record<string, number>>;
  unresolved: Readonly<Record<string, string>>;
  error?: string;
} {
  let plan: DrivenDimensionPlan;
  try {
    plan = planDrivenDimensions(doc);
  } catch (err) {
    return {
      entries: [],
      values: {},
      unresolved: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const values: Record<string, number> = {};
  const unresolved: Record<string, string> = {};
  const workingParams: Record<string, number> = { ...(doc.parameters ?? {}) };

  const bodyByRef = (ref: BodyRef) => bodies.find(b => b.ref?.node === ref.node && b.ref?.side === ref.side);

  for (const entry of plan.entries) {
    const spec = entry.spec;
    if (spec.kind === 'sketch-reference') {
      const raw = doc.nodes[spec.sketch];
      if (raw?.kind !== 'sketch') {
        unresolved[entry.name] = 'Source sketch is missing';
        continue;
      }
      try {
        const resolved = resolveSketch ? resolveSketch(raw, workingParams) : raw;
        const val = measureSketchReferenceFromNode(resolved, spec.ref);
        if (val !== null && Number.isFinite(val)) {
          values[entry.name] = val;
          workingParams[entry.name] = val;
        } else {
          unresolved[entry.name] = 'Reference endpoints are unresolved';
        }
      } catch (e) {
        unresolved[entry.name] = e instanceof Error ? e.message : 'Reference evaluation failed';
      }
      continue;
    }
    if (spec.kind === 'edge-length') {
      const b = bodyByRef(spec.target.body);
      const val = b ? measureEdgeLengthFromMesh(b.mesh, spec.target.edge) : null;
      if (val !== null && Number.isFinite(val)) {
        values[entry.name] = val;
        workingParams[entry.name] = val;
      } else {
        unresolved[entry.name] = `Edge ${spec.target.edge} not found on current body`;
      }
      continue;
    }
    if (spec.kind === 'face-distance') {
      const ba = bodyByRef(spec.a.body);
      const bb = bodyByRef(spec.b.body);
      const val = ba && bb ? measureFaceDistanceFromMeshes(ba.mesh, spec.a.face, bb.mesh, spec.b.face, spec.mode) : null;
      if (val !== null && Number.isFinite(val)) {
        values[entry.name] = val;
        workingParams[entry.name] = val;
      } else {
        unresolved[entry.name] = 'Referenced faces are missing or suppressed';
      }
    }
  }
  return { entries: plan.entries, values, unresolved };
}

// Restore only whole straight contours at a G1 join of two exact cubic-by-linear
// extrusions. All normal signs are those of the represented binary64 coefficients,
// not sampled/near-zero normals. Ordinary triangle visibility still tests the native edge.
import type { Point } from '../types.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from './brep-core.js';
import { binary64Dyadic } from '../core/dyadic.js';
import { indexById } from '../core/kernel-ssot-utils.js';

type I3 = [bigint, bigint, bigint];
interface Certificate { ends: [Point, Point][]; normals: I3[]; u: [number, number]; v: [number, number] }
interface Use { face: string; coedge: BrepCoedge; loop: BrepLoop }
interface Topology { faces: Map<string, BrepFace>; edges: Map<string, BrepEdge>; uses: Map<string, Use[]> }
const sub = (a: I3, b: I3): I3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: I3, b: I3): I3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: I3, b: I3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const zero = (a: I3) => a[0] === 0n && a[1] === 0n && a[2] === 0n;
const sign = (a: bigint) => a < 0n ? -1 : a > 0n ? 1 : 0;
function integers(points: readonly Point[]): I3[] {
  const parts = points.map(point => point.map(binary64Dyadic)); let exponent = 0;
  for (const point of parts) for (const part of point) exponent = Math.max(exponent, part.k);
  return parts.map(point => point.map(part => part.m << BigInt(exponent - part.k)) as I3);
}
const weldIntegers = (edge: readonly Point[], line: readonly Point[], toward: Point, tolerance: number) => integers([edge[0], edge[1], line[0], line[1], toward, [tolerance, 0, 0]]);
const finite = (point: Point) => point.every(Number.isFinite);
function clamped(knots: readonly number[], degree: number): [number, number] | null {
  if (knots.length !== 2 * (degree + 1) || !knots.every(Number.isFinite)) return null;
  const a = knots[degree], b = knots[degree + 1];
  return a < b && knots.every((value, i) => value === (i <= degree ? a : b)) ? [a, b] : null;
}

/** Cache and the hard coefficient/topology/query budget are shared across ALL B-reps
 * of one projection call. Fixed-degree dyadic integer widths are bounded by binary64.
 * No budget exception becomes an unqualified false result or a dropped contour.
 */
export function cubicExtrusionSilhouette(toward: Point): (body: Brep, edge: BrepEdge, a: BrepFace, b: BrepFace) => boolean {
  const faces = new WeakMap<BrepFace, Certificate | null>(), bodies = new WeakMap<Brep, Topology>();
  let work = 0;
  const charge = (count: number) => { work += count; if (work > 2000000) throw new Error('Cubic extrusion contour coefficient work budget exceeded.'); };
  const view = finite(toward) ? integers([toward])[0] : null;
  const topology = (body: Brep) => {
    let result = bodies.get(body); if (result) return result;
    charge(body.faces.length + body.loops.length + body.coedges.length + body.edges.length);
    const loops = new Map<string, { loop: BrepLoop; members: Set<string>; valid: boolean }>();
    for (const loop of body.loops) { charge(loop.coedges.length); const members = new Set(loop.coedges); loops.set(loop.id, { loop, members, valid: members.size === loop.coedges.length }); }
    result = { faces: indexById(body.faces), edges: new Map(), uses: new Map() };
    for (const edge of body.edges) result.edges.set(edge.id, edge);
    for (const coedge of body.coedges) {
      const entry = loops.get(coedge.loop); if (!entry?.valid || !entry.members.has(coedge.id)) continue;
      const loop = entry.loop;
      let uses = result.uses.get(coedge.edge); if (!uses) { uses = new Array<Use>(); result.uses.set(coedge.edge, uses); }
      uses.push({ face: loop.face, coedge, loop });
    }
    bodies.set(body, result); return result;
  };
  const certificate = (face: BrepFace): Certificate | null => {
    if (faces.has(face)) return faces.get(face)!;
    charge(1); const S = face.surface; let result: Certificate | null = null;
    if (S.kind === 'surface') {
      // Check sizes before allocating integer/control-net copies. Unsupported nets
      // cost only these fixed shape checks and keep the existing HLR route.
      charge(S.controlPoints.length + S.weights.length + S.knotsU.length + S.knotsV.length);
      if (S.degreeU === 3 && S.degreeV === 1 && S.controlPoints.length === 4 && S.weights.length === 4) {
        const u = clamped(S.knotsU, 3), v = clamped(S.knotsV, 1);
        if (u && v && S.controlPoints.every(row => row.length === 2 && row.every(finite)) && S.weights.every(row => row.length === 2 && row.every(weight => weight === 1))) {
          charge(512);
          const grid = integers(S.controlPoints.flat()), delta = sub(grid[1], grid[0]);
          if (!zero(delta) && [1, 2, 3].every(i => zero(sub(sub(grid[2 * i + 1], grid[2 * i]), delta)))) {
            const normals = [cross(sub(grid[2], grid[0]), delta), cross(sub(grid[4], grid[2]), delta), cross(sub(grid[6], grid[4]), delta)];
            if (face.sense === 'reversed') for (const n of normals) { n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; }
            if (normals.every(n => !zero(n))) result = { ends: [[S.controlPoints[0][0], S.controlPoints[0][1]], [S.controlPoints[3][0], S.controlPoints[3][1]]], normals, u, v };
          }
        }
      }
    }
    faces.set(face, result); return result;
  };
  const bound = (edge: BrepEdge, support: Certificate, use: Use): { normal: I3; side: number } | null => {
    const c = edge.curve, e = c.controlPoints;
    for (let end = 0; end < 2; end++) {
      charge(128);
      const line = support.ends[end];
      // Only a depth-only native endpoint weld is allowed. Its projected station
      // and whole extrusion span are exact; its distance uses the existing declared
      // edge tolerance. No new geometric or angular tolerance is introduced.
      const all = weldIntegers(e, line, toward, edge.tolerance), delta = sub(all[1], all[0]), supportDelta = sub(all[3], all[2]);
      let direction = 0;
      if (zero(sub(delta, supportDelta))) direction = 1;
      else if (zero(sub(delta, supportDelta.map(value => -value) as I3))) direction = -1;
      if (!direction) continue;
      const d0 = sub(all[0], direction === 1 ? all[2] : all[3]), d1 = sub(all[1], direction === 1 ? all[3] : all[2]);
      if (!zero(cross(d0, all[4])) || !zero(cross(d1, all[4])) || dot(d0, d0) > all[5][0] * all[5][0] || dot(d1, d1) > all[5][0] * all[5][0]) continue;
      const pc = use.coedge.pcurve;
      if (pc) {
        charge(pc.controlPoints.length + pc.weights.length + pc.knots.length);
        const domain = clamped(pc.knots, 1), expectedU = support.u[end], expectedV0 = support.v[direction === 1 ? 0 : 1], expectedV1 = support.v[direction === 1 ? 1 : 0];
        if (pc.degree !== 1 || !domain || pc.controlPoints.length !== 2 || pc.weights.length !== 2 || !(pc.weights[0] > 0) || !Number.isFinite(pc.weights[0]) || pc.weights[0] !== pc.weights[1]
          || domain[0] !== c.knots[1] || domain[1] !== c.knots[2] || pc.controlPoints[0][0] !== expectedU || pc.controlPoints[1][0] !== expectedU
          || pc.controlPoints[0][1] !== expectedV0 || pc.controlPoints[1][1] !== expectedV1 || pc.controlPoints[0][2] !== 0 || pc.controlPoints[1][2] !== 0) continue;
      }
      const normal = support.normals[end === 0 ? 0 : 2];
      if (dot(normal, view!) !== 0n) continue;
      const firstSign = sign(dot(support.normals[end === 0 ? 1 : 0], view!)), secondSign = sign(dot(support.normals[end === 0 ? 2 : 1], view!));
      if (firstSign !== 0 && firstSign === secondSign) return { normal, side: firstSign };
    }
    return null;
  };
  return (body, edge, a, b) => {
    charge(64);
    if (!view || zero(view) || a === b || !Number.isFinite(edge.tolerance) || edge.tolerance <= 0) return false;
    const c = edge.curve;
    if (c.degree !== 1 || c.controlPoints.length !== 2 || !c.controlPoints.every(finite) || c.weights.length !== 2 || c.weights.some(w => w !== 1) || !clamped(c.knots, 1)) return false;
    const table = topology(body), uses = table.uses.get(edge.id);
    if (table.faces.get(a.id) !== a || table.faces.get(b.id) !== b || table.edges.get(edge.id) !== edge || uses?.length !== 2 || uses[0].face === uses[1].face || uses.some(use => use.loop.kind !== 'outer')) return false;
    charge(a.loops.length + b.loops.length);
    const ua = uses.find(use => use.face === a.id), ub = uses.find(use => use.face === b.id);
    if (!ua || !ub || ua.coedge.twin !== ub.coedge.id || ub.coedge.twin !== ua.coedge.id || !a.loops.includes(ua.loop.id) || !b.loops.includes(ub.loop.id)) return false;
    const ca = certificate(a), cb = certificate(b); if (!ca || !cb) return false;
    const na = bound(edge, ca, ua), nb = bound(edge, cb, ub);
    return !!na && !!nb && na.side === -nb.side && zero(cross(na.normal, nb.normal)) && dot(na.normal, nb.normal) > 0n;
  };
}

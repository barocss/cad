// R5.3 (D223): the edge finishes of the part model — fillet and chamfer — moved out of part-model.ts's operation() as
// they were there. Since D361 the finishing helpers (`finishEdges` and what it calls) live here too; they reach
// part-model's values through a function-level import. The dispatcher calls `finishOperation` for those kinds.
import { type FilletReport } from '../blend/rolling-ball.js';
import { BrepError, buildBrep, isFacetFace, lineCurve, type Brep, bilinearSurface, orientSense, brepSolidBody } from '../brep/brep-core.js';
import { buildBrokenReferenceDiagnostic, type BrokenReferenceExpectedHint } from '../brep/tnp-reference-diagnostics.js';
import { kernelDiagnosticOf, MESH_FACE_CONVERT_DIAGNOSTIC, makeDiagnostic } from '../core/barocss-error.js';
import { brepFromPrismatic, type PrismaticSolid } from '../features/prismatic-solid.js';
import { booleanCurveRegions, curveTolerance, segEnd, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { faceReach, finishBrepEdges, guardTangentEdges, type ChamferProfile, type FilletContinuity, type FilletCornerMode } from '../blend/edge-finish.js';
import { finishTopology, validateStraightPlanarFillets } from '../blend/edge-finish-rings.js';
import { chamferLegs, geoOf, isStraightCurve } from '../blend/edge-finish-reach.js';
import { expectOf } from './part-expect.js';
import { filletRevolvedMeridian } from './part-revolve-nurbs-shell.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, lerp, scale, sub, unit, dist, addScaled, subScaled, dotSub, dist2, clamp, dir3, neg, triCross, unitCross, midpoint3, div3, dot2, cross2, addScaled2 } from '../core/vec3.js';
import { brepOf, profiling, planarBoolean, planarBrep } from './part-runtime.js';
import type { CadPartDim, CadPartPoint3, CadPartFeature, Result, Tools, PartHelpers, Part, Solid, CadPartErrorCode } from './part-model.js';
import { indexById, indexFieldById, incMapCount } from '../core/kernel-ssot-utils.js';

const stationFractionTolerance = 1e-9;

/** A fillet or chamfer feature's evaluation (part-model.ts's operation() for these kinds). */
export function finishOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: PartHelpers): () => Result {
  const { dim, xyz, solids, fail, at } = t;
  const { CadPartLimits } = k;
  switch (f.kind) {
    case 'chamfer': case 'fillet': {
      const target = solids(f.target, 'target'), varying = f.kind === 'fillet' && f.radii !== undefined;
      const hasEdgeRadii = f.kind === 'fillet' && f.edgeRadii !== undefined;
      if (varying && f.radius !== undefined) fail('INPUT', 'give radius or radii, not both');
      if (hasEdgeRadii && varying) fail('INPUT', 'give edgeRadii or radii, not both');
      if (hasEdgeRadii && (!Array.isArray(f.edgeRadii) || f.edgeRadii.length === 0)) fail('INPUT', 'edgeRadii must be a non-empty array of positive radii matching edges');
      const resolvedEdgeRadii = hasEdgeRadii
        ? (f.edgeRadii as readonly CadPartDim[]).map((r, k) => dim(r, `edgeRadii[${k}]`, true))
        : undefined;
      if (resolvedEdgeRadii && Array.isArray(f.edges) && resolvedEdgeRadii.length !== f.edges.length) {
        fail('INPUT', `[EDGE_RADII_LENGTH_MISMATCH] edgeRadii length (${resolvedEdgeRadii.length}) must match edges length (${f.edges.length})`, makeDiagnostic('EDGE_RADII_LENGTH_MISMATCH', undefined, undefined, resolvedEdgeRadii.length, f.edges.length, 'count'));
      }
      const continuity = f.kind === 'fillet' ? (f.continuity as FilletContinuity | undefined) : undefined;
      if (continuity !== undefined && continuity !== 'tangent' && continuity !== 'g1' && continuity !== 'curvature' && continuity !== 'g2') {
        fail('INPUT', `continuity must be "tangent", "g1", "curvature", or "g2" (got ${String(continuity)})`);
      }
      const corner = f.kind === 'fillet' ? (f.corner as FilletCornerMode | undefined) : undefined;
      if (corner !== undefined && corner !== 'ball' && corner !== 'g2') {
        fail('INPUT', `corner must be "ball" or "g2" (got ${String(corner)})`);
      }
      const cornerSolution = f.kind === 'fillet' ? (f.cornerSolution as 'hollow' | 'raised' | undefined) : undefined;
      if (cornerSolution !== undefined && cornerSolution !== 'hollow' && cornerSolution !== 'raised') {
        fail('INPUT', `cornerSolution must be "hollow" or "raised" (got ${String(cornerSolution)})`);
      }
      if (f.kind === 'chamfer' && f.cornerSolution !== undefined) {
        fail('INPUT', 'cornerSolution applies only to fillets');
      }
      const setback = f.kind === 'fillet' && f.setback !== undefined ? dim(f.setback as CadPartDim, 'setback', true) : undefined;
      if (varying && (!Array.isArray(f.radii) || f.radii.length < 2 || f.radii.length > 16)) fail('INPUT', 'radii must list 2 to 16 points, each { at: [x, y, z], radius }');
      const authored = varying ? (f.radii as { at: CadPartPoint3; radius: CadPartDim; atEnd?: unknown; fraction?: unknown }[]).map((p, k) => {
        if (p?.atEnd !== undefined && p.atEnd !== true) fail('INPUT', `radii[${k}].atEnd is true or left out`);
        const fraction = p?.fraction;
        if (fraction !== undefined && (p.atEnd || typeof fraction !== 'number' || !Number.isFinite(fraction) ||
            fraction <= stationFractionTolerance || fraction >= 1 - stationFractionTolerance))
          return fail('INPUT', 'an interior fillet station must be strictly between the edge ends.');
        return { at: xyz(p?.at, `radii[${k}].at`), radius: dim(p?.radius as CadPartDim, `radii[${k}].radius`, true), atEnd: p?.atEnd === true, fraction };
      }) : undefined;
      if (authored && authored.filter(p => p.atEnd).length > 2) fail('INPUT', 'at most two radii are at the chain\'s ends');
      const sec = f.kind === 'fillet' ? f.section : undefined;
      if (sec !== undefined && (typeof sec !== 'object' || !['circular', 'conic', 'g2'].includes((sec as { kind?: string }).kind ?? ''))) fail('INPUT', 'section must be { kind: circular | conic (rho) | g2 (tension?) }');
      if (sec?.kind === 'conic' && !(typeof sec.rho === 'number' && sec.rho > 0 && sec.rho < 1)) fail('INPUT', 'a conic section needs rho between 0 and 1');
      if (sec?.kind === 'g2' && sec.tension !== undefined && !(typeof sec.tension === 'number' && sec.tension > 0 && sec.tension < 1)) fail('INPUT', 'a G2 section\'s tension lies between 0 and 1');
      const shape = sec?.kind === 'conic' ? { kind: 'conic' as const, rho: sec.rho } : sec?.kind === 'g2' ? { kind: 'g2' as const, tension: sec.tension ?? 0.5 } : undefined;
      const size = authored
        ? Math.max(...authored.map(p => p.radius))
        : resolvedEdgeRadii
          ? Math.max(...resolvedEdgeRadii)
          : dim((f.kind === 'chamfer' ? f.distance : f.radius) as CadPartDim, f.kind === 'chamfer' ? 'distance' : 'radius', true);
      let chamferProfile: ChamferProfile | undefined;
      if (f.kind === 'chamfer') {
        if (f.distance2 !== undefined && f.angle !== undefined) fail('INPUT', 'give distance2 or angle, not both');
        const distance2 = f.distance2 !== undefined ? dim(f.distance2 as CadPartDim, 'distance2', true) : undefined;
        let angle: number | undefined;
        if (f.angle !== undefined) {
          if (typeof f.angle !== 'number' || !Number.isFinite(f.angle) || !(f.angle > 0 && f.angle < 90))
            fail('INPUT', 'chamfer angle must be strictly between 0 and 90 degrees');
          angle = f.angle;
        }
        if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'chamfer flip must be a boolean');
        if (distance2 !== undefined || angle !== undefined) {
          chamferProfile = {
            ...(distance2 !== undefined ? { distance2 } : {}),
            ...(angle !== undefined ? { angle } : {}),
            ...(f.flip ? { flip: true } : {}),
          };
        }
      }
      if (Array.isArray(f.edges) && f.edges.length > CadPartLimits.edges && f.edges.every(e => typeof e === 'string')) fail('INPUT', `[FINISH_EDGES_LIMIT] a ${f.kind} takes at most ${CadPartLimits.edges} edges: this one lists ${f.edges.length}`, makeDiagnostic('FINISH_EDGES_LIMIT', undefined, `A fillet or chamfer takes up to ${CadPartLimits.edges} edges at once. Split the edges between two fillets (or two chamfers).`, f.edges.length, CadPartLimits.edges, 'count'));
      if (!Array.isArray(f.edges) || !f.edges.length || f.edges.length > CadPartLimits.edges || !f.edges.every(e => typeof e === 'string')) fail('INPUT', `edges must list 1 to ${CadPartLimits.edges} edge names`);
      if (target.length !== 1) fail('REFERENCE', 'finish one part at a time (name it as id/k)');
      const keepTopEdge = f.kind === 'fillet' ? f.keepTopEdge : undefined;
      const rollOver = f.kind === 'fillet' ? f.rollOver : undefined;
      const overflow = f.overflow;
      if (keepTopEdge !== undefined && typeof keepTopEdge !== 'boolean') fail('INPUT', 'keepTopEdge must be a boolean');
      if (rollOver !== undefined && typeof rollOver !== 'boolean') fail('INPUT', 'rollOver must be a boolean');
      if (overflow !== undefined && overflow !== 'auto' && overflow !== 'none') fail('INPUT', 'overflow must be "auto" or "none"');
      if (f.kind === 'chamfer' && (f.keepTopEdge !== undefined || f.rollOver !== undefined)) fail('INPUT', 'keepTopEdge and rollOver apply only to fillets');
      const cliffOptions = (keepTopEdge || rollOver || overflow === 'auto' || continuity !== undefined || resolvedEdgeRadii !== undefined || corner !== undefined || cornerSolution !== undefined || setback !== undefined)
        ? {
            ...(keepTopEdge ? { keepTopEdge } : {}),
            ...(rollOver ? { rollOver } : {}),
            ...(overflow === 'auto' ? { overflow: 'auto' as const } : {}),
            ...(continuity !== undefined ? { continuity } : {}),
            ...(resolvedEdgeRadii !== undefined ? { edgeRadii: resolvedEdgeRadii } : {}),
            ...(corner !== undefined ? { corner } : {}),
            ...(cornerSolution !== undefined ? { cornerSolution } : {}),
            ...(setback !== undefined ? { setback } : {}),
          }
        : undefined;
      const finishExpect = expectOf(f, fail);
      return () => {
        const t = target[0], kind = f.kind as 'chamfer' | 'fillet', reports: FilletReport[] = [];
        const targetId = typeof f.target === 'string' && f.target.length ? f.target : 'target';
        if (kind === 'fillet' && !authored && !shape && !cliffOptions && !finishExpect) {
          const revFillet = filletRevolvedMeridian(t, f.edges as string[], size, at, targetId);
          if (revFillet) {
            return { kind: 'solid', parts: [revFillet] };
          }
        }
        const radii = authored && atChainEnds(authored, k.brepOf(t, targetId), f.edges as string[], fail, kind, finishExpect);
        const targets = !shape && !continuity && !resolvedEdgeRadii && !corner ? new Set<string>() : undefined;
        const singleConvexEdge = authored?.length === 4 && authored.some(point => point.fraction !== undefined);
        const solid = finishEdges(t, f.edges as string[], size, kind, at, fail, reports, radii, shape, targets, singleConvexEdge, chamferProfile, cliffOptions, finishExpect, targetId);
        // A body that left the upright family keeps how it was made, so that it can still be shelled — past a
        // variable-radius fillet too (its hollow's radius is the outer one less the wall, D108), not past a conic or G2 one
        // or an asymmetric chamfer.
        const base = t.solid.kind === 'upright' ? t.solid.solid : t.history?.base, before = t.solid.kind === 'upright' ? [] : t.history?.finishes ?? [];
        const history = solid.kind === 'brep' && base && !shape && !chamferProfile && !keepTopEdge && !rollOver && overflow !== 'auto' && !continuity && !resolvedEdgeRadii && !corner && !cornerSolution && setback === undefined
          ? { base, finishes: [...before, { kind, edges: f.edges as string[], size, id: at, ...(radii ? { radii } : {}) }] } : undefined;
        const scope = targets?.size
          ? kind === 'chamfer' ? { chamferTargets: [...targets] } : { filletTargets: [...targets] }
          : {};
        return { kind: 'solid', parts: [{ solid, ...(history ? { history } : {}), ...(reports.length ? { fillet: reports } : {}), ...scope }] };
      };
    }
  }
  throw new Error(`finishOperation: ${f.kind} is not one of its features`);
}

type Point = [number, number, number];
/**
 * The radii with the points `atEnd` ones stand for on this body: the two ends of the open chain the edges make, each
 * radius at the end nearest its authored point (a pair: the pairing nearer in all). Other points are kept as given.
 */
function atChainEnds(radii: readonly { at: Point; radius: number; atEnd: boolean; fraction?: number }[], brep: ReturnType<PartHelpers['brepOf']>,
  names: readonly string[], fail: Tools['fail'], featureKind: 'chamfer' | 'fillet' = 'fillet', expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): { at: Point; radius: number }[] {
  const plain = radii.map(p => ({ at: p.at, radius: p.radius })), ending = radii.flatMap((p, i) => p.atEnd ? [i] : []);
  if (radii.some(point => point.fraction !== undefined)) return atStraightEdgeStations(radii, brep, names, fail, featureKind, expect);
  if (!ending.length) return plain;
  const uses = new Map<string, number>();
  for (const name of names) {
    const e = brep.edges.find(x => x.name === name) ?? brep.edges.find(x => x.id === name);
    if (!e) fail('SELECTION', `no edge named ${name}`, buildBrokenReferenceDiagnostic(brep, 'edge', name, { expected: expect?.get(name), featureKind }));
    for (const v of e!.vertices) incMapCount(uses, v);
  }
  const ends = [...uses].filter(([, n]) => n === 1).map(([v]) => brep.vertices.find(x => x.id === v)!.point as Point);
  if (ends.length !== 2) fail('SELECTION', 'a radius at the chain\'s end needs the edges to make one open chain');
  const d = (a: Point, b: Point) => dist(a, b);
  if (ending.length === 1) { const p = radii[ending[0]].at; plain[ending[0]].at = [...(d(p, ends[0]) <= d(p, ends[1]) ? ends[0] : ends[1])]; return plain; }
  const [i, j] = ending;
  const forward = d(radii[i].at, ends[0]) + d(radii[j].at, ends[1]);
  const backward = d(radii[i].at, ends[1]) + d(radii[j].at, ends[0]);
  let keep = forward <= backward;
  // A straight edge moved beyond both authored points gives equal distance sums.
  // Recover the endpoint order from the authored and live directions in this tie.
  if (names.length === 1 && Math.abs(forward - backward) <= 4 * Number.EPSILON * Math.max(forward, backward)) {
    const edge = brep.edges.find(e => e.name === names[0]) ?? brep.edges.find(e => e.id === names[0]);
    if (edge && isStraightCurve(edge.curve)) {
      const alignment = dotSub(radii[j].at, radii[i].at, sub(ends[1], ends[0]));
      if (alignment !== 0) keep = alignment > 0;
    }
  }
  plain[i].at = [...ends[keep ? 0 : 1]]; plain[j].at = [...ends[keep ? 1 : 0]];
  return plain;
}
function atStraightEdgeStations(
  radii: readonly { at: Point; radius: number; atEnd: boolean; fraction?: number }[],
  brep: Brep,
  names: readonly string[],
  fail: Tools['fail'],
  featureKind: 'chamfer' | 'fillet' = 'fillet',
  expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null,
): { at: Point; radius: number }[] {
  const start = radii[0], end = radii[radii.length - 1], stations = radii.slice(1, -1);
  if (names.length !== 1 || stations.length < 1 || stations.length > 2 || !start.atEnd || !end.atEnd)
    return fail('SELECTION', 'interior fillet stations need one straight edge and two end radii.');
  const resolved = stations.map(({ fraction, radius }) => {
    if (fraction === undefined) return fail('SELECTION', 'each interior fillet station needs an edge fraction.');
    return { fraction, radius };
  });
  if (resolved.length === 2 && resolved[1].fraction - resolved[0].fraction <= stationFractionTolerance)
    return fail('INPUT', 'interior fillet station fractions must increase from the original start and be distinct.');
  const byNameMatches = brep.edges.filter(edge => edge.name === names[0]);
  const edges = byNameMatches.length ? byNameMatches : brep.edges.filter(edge => edge.id === names[0]);
  if (edges.length !== 1) return fail('SELECTION', 'the interior fillet station needs one unique native edge.', edges.length === 0 ? buildBrokenReferenceDiagnostic(brep, 'edge', names[0], { expected: expect?.get(names[0]), featureKind }) : undefined);
  const edge = edges[0], { curve } = edge;
  const [a, b] = edge.vertices.map(id => brep.vertices.find(vertex => vertex.id === id)?.point);
  if (!a || !b || curve.degree !== 1 || curve.controlPoints.length !== 2 || curve.weights.length !== 2 ||
      !(curve.weights[0] > 0) || curve.weights[0] !== curve.weights[1] ||
      !a.every((value, axis) => value === curve.controlPoints[0][axis]) ||
      !b.every((value, axis) => value === curve.controlPoints[1][axis]))
    return fail('SELECTION', 'the interior fillet station needs a native straight edge.');
  const original = sub(end.at, start.at), live = sub(b, a);
  if (!(len(original) > 0 && len(live) > 0) || len(cross(unit(original), unit(live))) > 1e-9)
    return fail('SELECTION', 'the original fillet edge direction changed. Select the edge again.');
  const [first, last] = dot(original, live) > 0 ? [a, b] : [b, a];
  return [
    { at: [...first], radius: start.radius },
    ...resolved.map(({ fraction, radius }) => ({ at: lerp(first, last, fraction), radius })),
    { at: [...last], radius: end.radius },
  ];
}
// Edge-finishing helpers moved from part-model.ts (3b, D361).
// ---- chamfers and fillets ------------------------------------------------------------------------------
export function finishEdges(part: Part, names: string[], size: number, kind: 'chamfer' | 'fillet', at: string, fail: Tools['fail'], reports?: FilletReport[], radii?: readonly { at: Point; radius: number }[], shape?: { kind: 'conic'; rho: number } | { kind: 'g2'; tension: number }, targets?: Set<string>, singleConvexEdge = false, chamfer?: ChamferProfile, cliffOptions?: { readonly keepTopEdge?: boolean; readonly rollOver?: boolean; readonly overflow?: 'auto' | 'none'; readonly continuity?: FilletContinuity; readonly edgeRadii?: readonly number[]; readonly corner?: FilletCornerMode; readonly cornerSolution?: 'hollow' | 'raised'; readonly setback?: number }, expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null, targetId = 'target'): Solid {
  if (profiling) profiling.finishes++;
  // Vertical corners of an upright body keep it upright (its section is finished exactly); straight
  // chamfers elsewhere cut a wedge; every other edge (sloping or curved, on any body) gets a rolling-ball
  // tool (finishBrepEdges).
  const brep = brepOf(part, targetId);
  const byName = new Map<string | undefined, Brep['edges'][number]>();
  for (const e of brep.edges) byName.set(e.id, e);
  for (const e of brep.edges) if (e.name) byName.set(e.name, e);
  // (F0: a mesh body's region edges cannot be rounded yet; its names would not survive the planar path.)
  if (brep.faces.some(isFacetFace)) fail('CAPABILITY', `${kind} on mesh faces is not supported yet (general fillet and chamfer arrive with R10)`, MESH_FACE_CONVERT_DIAGNOSTIC);
  const vertical: { x: number; y: number; z0: number; z1: number; name: string }[] = [], wedges: Brep['edges'][number][] = [], general: string[] = [];
  const loopFaceForEdge = indexFieldById(brep.loops, 'face');
  const faceById = indexById(brep.faces);
  const bothFacesPlanar = (edge: Brep['edges'][number]): boolean => {
    const adj = brep.coedges.filter(c => c.edge === edge.id).map(c => faceById.get(loopFaceForEdge.get(c.loop)!)!);
    return adj.length === 2 && adj.every(f => faceGeometry(f).kind === 'plane');
  };
  for (const name of names) {
    const e = byName.get(name);
    if (!e) fail('SELECTION', `no edge named ${name}; edges: ${brep.edges.slice(0, 12).map(x => x.name).join(', ')}${brep.edges.length > 12 ? ', …' : ''}`, buildBrokenReferenceDiagnostic(brep, 'edge', name, { expected: expect?.get(name), featureKind: kind }));
    const p = e!.curve.controlPoints, a = p[0], b = p[p.length - 1], straight = isStraightCurve(e!.curve);
    const tol = 1e-9 * Math.max(1, ...a.map(Math.abs), ...b.map(Math.abs));
    // (A variable radius, cliff/rollover, smooth overflow, G2 continuity, per-edge radii, or G2 corner routes directly through finishBrepEdges.)
    if (radii || shape || cliffOptions?.keepTopEdge || cliffOptions?.rollOver || cliffOptions?.overflow === 'auto' || cliffOptions?.continuity === 'curvature' || cliffOptions?.continuity === 'g2' || cliffOptions?.edgeRadii || cliffOptions?.corner === 'g2' || cliffOptions?.cornerSolution !== undefined || cliffOptions?.setback !== undefined) { general.push(name); continue; }
    if (straight && part.solid.kind === 'upright' && Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && uprightCorner(part.solid.solid, a[0], a[1], tol)) vertical.push({ x: a[0], y: a[1], z0: Math.min(a[2], b[2]), z1: Math.max(a[2], b[2]), name: name });
    else if (straight && kind === 'chamfer' && bothFacesPlanar(e!)) wedges.push(e!);
    else general.push(name);
  }
  try { guardTangentEdges(brep, names); }
  catch (cause) { failFromBrepError(cause, fail); }
  // Straight chamfer edges that close a tangent loop with curved general edges (e.g., face-picked slot or
  // rounded-rectangle rims) must stay in the single general pass so wedge cuts do not notch the adjacent cylinders.
  if (kind === 'chamfer' && wedges.length && general.length) {
    const loopFace = indexFieldById(brep.loops, 'face');
    const facesOfEdge = (edgeId: string) => new Set(brep.coedges.filter(c => c.edge === edgeId).map(c => loopFace.get(c.loop)!));
    const endTangent = (edge: Brep['edges'][number], vertexId: string): Point | null => {
      const [t0, t1] = curveDomain(edge.curve), h = 1e-6 * (t1 - t0);
      if (edge.vertices[0] === vertexId) { const p = evaluateCurve(edge.curve, t0); return dir3(evaluateCurve(edge.curve, t0 + h), p); }
      if (edge.vertices[1] === vertexId) { const q = evaluateCurve(edge.curve, t1); return dir3(evaluateCurve(edge.curve, t1 - h), q); }
      return null;
    };
    const tangentPeers = (edge: Brep['edges'][number], v: string): Brep['edges'][number][] => {
      const et = endTangent(edge, v);
      if (!et) return [];
      const ef = facesOfEdge(edge.id);
      return brep.edges.filter(cand => {
        if (cand.id === edge.id || !cand.vertices.includes(v)) return false;
        const ct = endTangent(cand, v);
        if (!ct || dot(et, ct) > -1 + 1e-9) return false;
        const cf = facesOfEdge(cand.id);
        return [...ef].some(f => cf.has(f));
      });
    };
    // Any straight wedge edge lying on a tangent chain reachable from `general` will be swept by
    // finishBrepEdges's own tangent-chain expansion; promote it into `general` up front so wedgeChamfer
    // does not pre-notch the adjacent cylinder before the general pass runs (#4198).
    const reachableIds = new Set<string>(general.map(n => byName.get(n)!.id));
    const queue: Brep['edges'][number][] = general.map(n => byName.get(n)!);
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const v of new Set(cur.vertices)) {
        for (const peer of tangentPeers(cur, v)) {
          if (!reachableIds.has(peer.id)) {
            reachableIds.add(peer.id);
            queue.push(peer);
          }
        }
      }
    }
    const generalVerts = new Set<string>();
    for (const id of reachableIds) {
      const ge = brep.edges.find(e => e.id === id);
      if (ge) for (const v of ge.vertices) generalVerts.add(v);
    }
    for (let i = wedges.length - 1; i >= 0; i--) {
      const w = wedges[i];
      if (reachableIds.has(w.id) || w.vertices.some(v => generalVerts.has(v))) {
        general.push(w.name ?? w.id);
        wedges.splice(i, 1);
      }
    }
  }
  if (wedges.length >= 2) {
    const vCount = new Map<string, number>();
    for (const w of wedges) for (const v of w.vertices) incMapCount(vCount, v);
    for (let i = wedges.length - 1; i >= 0; i--) if (wedges[i].vertices.some(v => vCount.get(v)! >= 2)) general.push(wedges.splice(i, 1)[0].name ?? '');
  }
  // A vertical edge meeting another finished edge at a vertex goes with it (their corner is one blend).
  if (general.length || wedges.length) {
    const ends = [...general.map(n => byName.get(n)!), ...wedges].flatMap(e => [e.curve.controlPoints[0], e.curve.controlPoints[e.curve.controlPoints.length - 1]]);
    for (let i = vertical.length - 1; i >= 0; i--) {
      const c = vertical[i], tol = 1e-9 * Math.max(1, Math.abs(c.x), Math.abs(c.y), Math.abs(c.z0), Math.abs(c.z1));
      if (ends.some(p => Math.abs(p[0] - c.x) <= tol && Math.abs(p[1] - c.y) <= tol && (Math.abs(p[2] - c.z0) <= tol || Math.abs(p[2] - c.z1) <= tol))) { general.push(c.name); vertical.splice(i, 1); }
    }
  }
  let solid = part.solid;
  const tangentTargets = targets ? new Set<string>() : undefined;
  if (vertical.length) {
    try {
      solid = { kind: 'upright', solid: cornerFinish((solid as Extract<Solid, { kind: 'upright' }>).solid, vertical, size, kind, at, fail, chamfer) };
    } catch (cause) {
      if (cause === VERTICAL_BOUNDARY_FALLBACK) {
        general.push(...vertical.map(v => v.name));
        vertical.length = 0;
      } else {
        throw cause;
      }
    }
  }
  if (wedges.length >= 2) {
    const top = finishTopology(brep);
    try { validateStraightPlanarFillets(brep, indexById(wedges), new Set(), undefined, size, 1e-9 * top.scaleMM, top.scaleMM, top.usesOf, top.atVertex, top.ends, top.facesOf, top.continues, top.geom, false, false, 'chamfer', chamfer); }
    catch (cause) { failFromBrepError(cause, fail); }
  }
  for (const e of wedges) solid = wedgeChamfer(solid, brep, e, size, at, fail, chamfer);
  if (general.length) {
    const body = solid.kind === 'upright' ? brepFromPrismatic(solid.solid) : solid.brep;
    let resolvedGeneral = general;
    if (vertical.length || wedges.length) {
      const remainingNames = new Set<string>();
      for (const edge of body.edges) { remainingNames.add(edge.id); if (edge.name) remainingNames.add(edge.name); }
      const needsRemap = general.some(name => !remainingNames.has(name));
      if (needsRemap) {
        const pairKey = (nm: string) => nm.split('|').map(x => x.replace(/#\d+$/, '')).sort().join('|');
        const edgeTriplet = (edge: Brep['edges'][number]): readonly [Point, Point, Point] => {
          const [t0, t1] = curveDomain(edge.curve);
          return [
            evaluateCurve(edge.curve, t0),
            evaluateCurve(edge.curve, 0.5 * (t0 + t1)),
            evaluateCurve(edge.curve, t1),
          ];
        };
        const usedBodyEdgeIds = new Set<string>();
        resolvedGeneral = general.map(name => {
          if (remainingNames.has(name)) return name;
          const orig = byName.get(name);
          if (!orig) return name;
          const [oa, om, ob] = edgeTriplet(orig);
          const tolMatch = 1e-4 * Math.max(1, len(oa), len(ob));
          const origPair = pairKey(orig.name ?? name);
          let match = body.edges.find(cand => {
            if (!cand.name || usedBodyEdgeIds.has(cand.id)) return false;
            if (pairKey(cand.name) !== origPair) return false;
            const [ca, cm, cb] = edgeTriplet(cand);
            if (dist(cm, om) > tolMatch) return false;
            return (
              (dist(ca, oa) <= tolMatch && dist(cb, ob) <= tolMatch)
              || (dist(ca, ob) <= tolMatch && dist(cb, oa) <= tolMatch)
            );
          });
          // Fallback for straight edges trimmed by preceding vertical/wedge chamfers (#4213):
          // the surviving edge keeps the same face-pair key and stays collinear within [oa, ob],
          // even though its endpoints shifted inward by the chamfer distance.
          if (!match) {
            const origVec = sub(ob, oa);
            const origLen = len(origVec);
            if (origLen > tolMatch) {
              const dir = div3(origVec, origLen) as Point;
              const proj = (pt: Point) => {
                const v = sub(pt, oa);
                const t = dot(v, dir);
                const perp = Math.sqrt(Math.max(0, dot(v, v) - t * t));
                return { t, perp };
              };
              const omProj = proj(om);
              if (omProj.perp <= tolMatch) {
                let bestLen = -1;
                for (const cand of body.edges) {
                  if (!cand.name || usedBodyEdgeIds.has(cand.id)) continue;
                  if (pairKey(cand.name) !== origPair) continue;
                  const [ca, cm, cb] = edgeTriplet(cand);
                  const pa = proj(ca), pm = proj(cm), pb = proj(cb);
                  if (pa.perp > tolMatch || pm.perp > tolMatch || pb.perp > tolMatch) continue;
                  const lo = Math.min(pa.t, pb.t), hi = Math.max(pa.t, pb.t);
                  const segLen = hi - lo;
                  if (segLen <= tolMatch) continue;
                  if (lo < -tolMatch || hi > origLen + tolMatch) continue;
                  if (segLen > bestLen) { bestLen = segLen; match = cand; }
                }
              }
            }
          }
          if (match?.name) {
            usedBodyEdgeIds.add(match.id);
            return match.name;
          }
          return name;
        });
      }
      if (kind === 'chamfer') {
        const missing = resolvedGeneral.find(name => !remainingNames.has(name));
        if (missing !== undefined) fail('SELECTION', `Chamfer intermediate edge ${missing} is unavailable at this distance.`);
      }
    }
    try { solid = { kind: 'brep', brep: finishBrepEdges(body, resolvedGeneral, size, kind, at, { reports, tangentTargets, singleConvexEdge, ...(radii ? { radii } : {}), ...(shape ? { shape } : {}), ...(chamfer ? { chamfer } : {}), ...(cliffOptions ? cliffOptions : {}) }) }; }
    catch (cause) { failFromBrepError(cause, fail, true); }
  }
  if (targets) {
    if (!general.length) {
      for (const edge of vertical) targets.add(edge.name);
      for (const edge of wedges) targets.add(edge.name ?? edge.id);
    // When every edge resolved by the general pass existed on the original body, publish the complete original scope.
    } else if (tangentTargets && [...tangentTargets].every(name => byName.has(name))) {
      for (const edge of vertical) targets.add(edge.name);
      for (const edge of wedges) targets.add(edge.name ?? edge.id);
      for (const edge of tangentTargets) targets.add(edge);
    }
  }
  return solid;
}
/** Translate a kernel BrepError refusal (`SELECTION` / `CAPABILITY` / `PARAMETER`) into the part feature error. */
function failFromBrepError(cause: unknown, fail: Tools['fail'], mapUnsupported = false): never {
  const diagnostic = kernelDiagnosticOf(cause);
  const m = cause instanceof BrepError ? /^B-rep: (SELECTION|CAPABILITY|PARAMETER): (.*)$/s.exec(cause.message) : null;
  if (m) fail(m[1] as CadPartErrorCode, m[2], diagnostic);
  if (mapUnsupported && cause instanceof BrepError && /not supported yet/.test(cause.message)) {
    fail('CAPABILITY', cause.message.replace(/^B-rep: analytic Boolean: /, ''), diagnostic);
  }
  throw cause;
}
/** Whether (x, y) is a corner between two straight walls in some slab of an upright body. */
function uprightCorner(solid: PrismaticSolid, x: number, y: number, tol: number): boolean {
  return solid.slabs.some(slab => slab.regions.some(r => [r.outer, ...r.holes].some(ring => ring.some((s, i) => {
    const n = ring[(i + 1) % ring.length], p = segEnd(s);
    return Math.hypot(p[0] - x, p[1] - y) <= Math.max(tol, 1e-9) && s.kind === 'line' && n.kind === 'line';
  }))));
}

/** Resolve chamfer leg lengths and translate any kernel BrepError into the feature's typed refusal. */
function resolveChamferLegs(faceName0: string | undefined, faceName1: string | undefined, alpha: number, distance: number, chamfer: ChamferProfile | undefined, edgeName: string, fail: Tools['fail']): [number, number] {
  try { return chamferLegs(faceName0, faceName1, alpha, distance, chamfer, edgeName); }
  catch (cause) { failFromBrepError(cause, fail); }
}

/** Chamfer or round the ring corners at the selected vertical edges, in every slab the edge spans. */
const VERTICAL_BOUNDARY_FALLBACK = Symbol('vertical-boundary-fallback');

/** Chamfer or round the ring corners at the selected vertical edges, in every slab the edge spans. */
function cornerFinish(solid: PrismaticSolid, corners: { x: number; y: number; z0: number; z1: number; name: string }[], size: number, kind: 'chamfer' | 'fillet', at: string, fail: Tools['fail'], chamfer?: ChamferProfile): PrismaticSolid {
  const tol = curveTolerance(solid.slabs.flatMap(s => s.regions.flatMap(r => [r.outer, ...r.holes])));
  const done = new Set<string>();
  const slabs = solid.slabs.map(slab => {
    const here = corners.filter(c => c.z0 <= slab.z0 + tol && c.z1 >= slab.z1 - tol);
    if (!here.length) return slab;
    const rings = slab.regions.flatMap(r => [r.outer, ...r.holes]).map(ring => {
      let out = [...ring];
      const shortened = new WeakSet<CurveSegment2>();
      for (const c of here) {
        let i = out.findIndex(s => Math.hypot(segEnd(s)[0] - c.x, segEnd(s)[1] - c.y) <= tol);
        if (i < 0) continue;
        // Rotate so the corner's two segments are consecutive without wrapping.
        if (i === out.length - 1) { out = [out[i], ...out.slice(0, i)]; i = 0; }
        const s1 = out[i], s2 = out[(i + 1) % out.length];
        if (s1.kind !== 'line' || s2.kind !== 'line') fail('CAPABILITY', `edge ${c.name}: only corners between two straight walls can be finished yet`);
        const l1 = s1 as Extract<CurveSegment2, { kind: 'line' }>, l2 = s2 as Extract<CurveSegment2, { kind: 'line' }>;
        const L1 = dist2(l1.b, l1.a), L2 = dist2(l2.b, l2.a);
        const u: XY = [(l1.b[0] - l1.a[0]) / L1, (l1.b[1] - l1.a[1]) / L1], v: XY = [(l2.b[0] - l2.a[0]) / L2, (l2.b[1] - l2.a[1]) / L2];
        const cross = cross2(u, v), dot = dot2(u, v);
        if (Math.abs(cross) < 1e-9) fail('SELECTION', `edge ${c.name} joins two walls in line; there is no corner to finish`);
        const turn = Math.atan2(cross, dot), alpha = Math.PI - Math.abs(turn);
        const [back1, back2] = kind === 'chamfer'
          ? resolveChamferLegs(l1.tag, l2.tag, alpha, size, chamfer, c.name, fail)
          : (() => { const b = size * Math.tan(Math.abs(turn) / 2); return [b, b] as [number, number]; })();
        if (back1 >= L1 - tol || back2 >= L2 - tol) {
          const wallTol = 1e-7 * Math.max(1, L1, L2);
          // Delegate exact-limit wall consumption or multi-corner shared-wall competition to finishBrepEdges.
          if ((back1 <= L1 + wallTol && back2 <= L2 + wallTol) || shortened.has(l1) || shortened.has(l2)) {
            throw VERTICAL_BOUNDARY_FALLBACK;
          }
          const over1 = back1 >= L1 - tol;
          const minWall = Math.min(L1, L2);
          const limit = kind === 'chamfer' ? (over1 ? L1 : L2) : minWall / Math.tan(Math.abs(turn) / 2);
          const safeMax = Math.min(back1 > 0 ? size * (L1 / back1) : Infinity, back2 > 0 ? size * (L2 / back2) : Infinity);
          const measured = kind === 'chamfer' ? (over1 ? back1 : back2) : size;
          fail('PARAMETER', `[RADIUS_EXCEEDS_FACE] edge ${c.name}: ${kind} ${+measured.toFixed(6)} mm is too large for walls of ${+L1.toFixed(6)} and ${+L2.toFixed(6)} mm`, {
            diagnosticCode: 'RADIUS_EXCEEDS_FACE',
            entityIds: [c.name],
            measured: +measured.toFixed(6),
            ...(Number.isFinite(limit) && limit > 0 ? { limit: +limit.toFixed(6) } : {}),
            unit: 'mm',
            recoveryHint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.',
            ...(Number.isFinite(safeMax) && safeMax > 0 ? { context: { safeMax: +safeMax.toFixed(6) } } : {}),
          });
        }
        const p = l1.b, A: XY = [p[0] - u[0] * back1, p[1] - u[1] * back1], B: XY = addScaled2(p, v, back2);
        let corner: CurveSegment2;
        if (kind === 'chamfer') corner = { kind: 'line', a: A, b: B, tag: `${at}.face` };
        else {
          const n: XY = turn > 0 ? [-u[1], u[0]] : [u[1], -u[0]], centre: XY = addScaled2(A, n, size);
          corner = { kind: 'arc', c: centre, r: size, t0: Math.atan2(A[1] - centre[1], A[0] - centre[0]), sweep: turn, tag: `${at}.face` };
        }
        const next1: CurveSegment2 = { ...l1, b: A }, next2: CurveSegment2 = { ...l2, a: B };
        shortened.add(next1); shortened.add(next2);
        out.splice(i, 2, next1, corner, next2);
        done.add(c.name);
      }
      return out;
    });
    return { ...slab, regions: booleanCurveRegions(rings, [], 'union', tol) };
  });
  for (const c of corners) if (!done.has(c.name)) fail('SELECTION', `edge ${c.name} is not a corner of a wall section`);
  return { ...solid, slabs };
}

/** A straight edge between two planar faces: cut away (convex) or fill (concave) a triangular prism. */
function wedgeChamfer(solid: Solid, source: Brep, edge: Brep['edges'][number], d: number, at: string, fail: Tools['fail'], chamfer?: ChamferProfile): Solid {
  const uses = source.coedges.filter(c => c.edge === edge.id);
  if (uses.length !== 2) fail('SELECTION', `edge ${edge.name} does not join exactly two faces`);
  const faceOf = (loopId: string) => source.faces.find(f => f.loops.includes(loopId))!;
  const pts = edge.curve.controlPoints, P = pts[0], Q = pts[pts.length - 1], e = dir3(Q, P);
  const sides = uses.map(c => {
    const f = faceOf(c.loop), g = geoOf(f, 1);
    if (g.kind !== 'plane') fail('CAPABILITY', `edge ${edge.name}: chamfers along horizontal edges need planar faces`);
    const n = unit(g.n);
    const dir: Point = orientSense(e, c.sense);
    return { n, w: unitCross(n, dir), name: f.name }; // w: into the face, perpendicular to the edge
  });
  const [s1, s2] = sides, convex = dot(s2.w, s1.n) < 0;
  const alpha = Math.acos(clamp(dot(s1.w, s2.w), -1, 1));
  const [d1, d2] = resolveChamferLegs(s1.name, s2.name, alpha, d, chamfer, edge.name ?? edge.id, fail);
  const legs = [d1, d2] as const;
  // The chamfer must fit on both faces: each leg at most its face's reach across the edge — cutting, or filling (where
  // every boundary of the face bounds it: a round already made beside a concave edge too, D97).
  const walls = uses.map((c, k) => faceReach(source, faceOf(c.loop).id, edge, sides[k].w, convex)), tol = 1e-7 * Math.max(1, ...P.map(Math.abs), ...Q.map(Math.abs));
  const over = walls.findIndex((w, k) => legs[k] > w + tol);
  if (over >= 0) {
    const safeMax = Math.min(
      d1 > 0 ? d * (walls[0] / d1) : Infinity,
      d2 > 0 ? d * (walls[1] / d2) : Infinity,
    );
    fail('PARAMETER', `[RADIUS_EXCEEDS_FACE] edge ${edge.name}: chamfer ${+legs[over].toFixed(6)} mm is too large for walls of ${+walls[0].toFixed(6)} and ${+walls[1].toFixed(6)} mm`, {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: [edge.name ?? edge.id],
      measured: +legs[over].toFixed(6),
      limit: +walls[over].toFixed(6),
      unit: 'mm',
      recoveryHint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.',
      ...(Number.isFinite(safeMax) && safeMax > 0 ? { context: { safeMax: +safeMax.toFixed(6) } } : {}),
    });
  }
  const corner = (X: Point) => {
    const A1 = addScaled(X, s1.w, d1), A2 = addScaled(X, s2.w, d2), M = midpoint3(A1, A2);
    // Grown about the chamfer line so no wedge face lies on a face of the body.
    return [sub(scale(A1, 2), A2), sub(scale(A2, 2), A1), sub(scale(X, 2), M)];
  };
  // The wedge ends where the edge's end face is — oblique too: its corners carried along the edge onto that face's
  // plane. A cutting one runs past an end where the body ends (the Boolean trims it) but not into a wall there; a filling
  // one stops at either (it stopped square before, adding past an oblique end, and a cutting one notched a wall, D98).
  const planes = [0, 1].map(k => endPlaneOf(source, edge, k as 0 | 1)), away = (k: number) => k ? e : neg(e);
  const ends = planes.map((pl, k) => pl && !(convex && dot(pl.n, away(k)) > 0) ? pl : null), past = planes.map((pl, k) => convex && !ends[k] ? Math.max(d1, d2) : 0);
  const onto = (T: Point[], pl: { o: Point; n: Point } | null) => pl ? T.map(X => addScaled(X, e, dotSub(pl.o, X, pl.n) / dot(e, pl.n))) : T;
  const T0 = onto(corner(subScaled(P, e, past[0])), ends[0]), T1 = onto(corner(addScaled(Q, e, past[1])), ends[1]);
  const wedge = prismBrep(T0, T1, `${at}.face`);
  const body = solid.kind === 'upright' ? brepFromPrismatic(solid.solid) : solid.brep;
  // (A wedge ending in an end face's plane: the analytic Boolean, which takes the coplanar cap; the polyhedral one does not, D98.)
  if (planarBrep(body) && !ends.some(Boolean)) return { kind: 'brep', brep: planarBoolean(body, wedge, convex ? 'difference' : 'union', at) };
  try { return { kind: 'brep', brep: booleanAnalytic(body, wedge, convex ? 'difference' : 'union', { id: at }) }; }
  catch (cause) { if (cause instanceof BrepError && /not supported yet/.test(cause.message)) fail('CAPABILITY', `edge ${edge.name}: the chamfer would cut a curved face at an angle (not supported yet)`); throw cause; }
}

/**
 * The plane of the faces (not the edge's own two) meeting a straight edge at its end k — one face, or several in one
 * plane (a step's two blocks' ends) — when planar and not along the edge, its normal out of the body; else null (the
 * wedge stops square there, a cutting one run past).
 */
function endPlaneOf(source: Brep, edge: Brep['edges'][number], k: 0 | 1): { o: Point; n: Point } | null {
  const v = edge.vertices[k], loopFace = indexFieldById(source.loops, 'face'), facesOf = (id: string) => source.coedges.filter(c => c.edge === id).map(c => loopFace.get(c.loop)!);
  const own = new Set(facesOf(edge.id)), at = [...new Set(source.edges.filter(x => x.vertices.includes(v)).flatMap(x => facesOf(x.id)).filter(f => !own.has(f)))];
  const p = edge.curve.controlPoints, e = dir3(p[p.length - 1], p[0]), tol = 1e-9 * Math.max(1, ...p.flat().map(Math.abs));
  let plane: { o: Point; n: Point } | null = null;
  for (const id of at) {
    const face = source.faces.find(x => x.id === id)!, g = geoOf(face, 1);
    if (g.kind !== 'plane') return null;
    const p00 = g.o, n = unit(g.n);
    if (!plane) plane = { o: p00, n };
    else if (dist(n, plane.n) > 1e-9 || Math.abs(dotSub(p00, plane.o, plane.n)) > tol) return null;
  }
  return plane && Math.abs(dot(plane.n, e)) > 1e-6 ? plane : null;
}
/** A triangular prism between triangles T0 and T1 (corresponding corners), faces pointing out. */
function prismBrep(T0: Point[], T1: Point[], name: string): Brep {
  const a = T0[0], A = T1[0];
  let [b, c] = [T0[1], T0[2]], [B, C] = [T1[1], T1[2]];
  if (dot(triCross(a, b, c), sub(A, a)) > 0) { [b, c] = [c, b]; [B, C] = [C, B]; }
  const pts = [a, b, c, A, B, C], edgeIds = new Map<string, { id: string; v: [number, number] }>();
  const use = (i: number, j: number) => {
    const k = i < j ? `${i}-${j}` : `${j}-${i}`;
    let e = edgeIds.get(k);
    if (!e) edgeIds.set(k, e = { id: 'e' + edgeIds.size, v: i < j ? [i, j] : [j, i] });
    return { edge: e.id, sense: (e.v[0] === i ? 'forward' : 'reversed') as 'forward' | 'reversed' };
  };
  const faces = [[0, 1, 2], [3, 5, 4], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]].map((ids, fi) => {
    const p = ids.map(i => pts[i]), n = unit(triCross(p[0], p[1], p[2])), e1 = dir3(p[1], p[0]), e2 = cross(n, e1);
    const us = p.map(q => dotSub(q, p[0], e1)), vs = p.map(q => dotSub(q, p[0], e2));
    const u0 = Math.min(...us) - 1, u1 = Math.max(...us) + 1, v0 = Math.min(...vs) - 1, v1 = Math.max(...vs) + 1;
    const pt = (u: number, v: number): Point => add(p[0], addScaled(scale(e1, u), e2, v));
    return { id: 'f' + fi, name, surface: bilinearSurface('w', pt(u0, v0), pt(u0, v1), pt(u1, v0), pt(u1, v1)), sense: 'forward' as const, loops: [{ kind: 'outer' as const, uses: ids.map((v, k) => use(v, ids[(k + 1) % ids.length])) }] };
  });
  return buildBrep({
    source: { family: 'wedge', id: 'wedge' },
    vertices: pts.map((p, i) => ({ id: 'v' + i, point: p })),
    edges: [...edgeIds.values()].map(e => ({ id: e.id, curve: lineCurve(e.id, pts[e.v[0]], pts[e.v[1]]), vertices: ['v' + e.v[0], 'v' + e.v[1]] as [string, string] })),
    bodies: [brepSolidBody('wedge', [{ id: 's', closed: true, faces }])],
  });
}

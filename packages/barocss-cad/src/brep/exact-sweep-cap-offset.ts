import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { validateCurve } from '../core/math.js';
import { ExtrudedProfileLimits } from '../features/extruded-profile-solid.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';
import { BrepError, checkBrep, type Brep, type BrepCoedge } from './brep-core.js';
import { faceGeometry } from './analytic-boolean.js';
import { trimExactSweepEnd } from './exact-sweep-end-trim.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { circleOf as nativeCircleOf } from './brep-tessellate.js';
import {
  perpendicularQuarterEnds, tangentArcLine, tangentLineArcLine, tangentLineArcLineArcLine,
  type Refuse,
} from './exact-sweep-rails.js';
import {
  circleOf, closedRingPlaneBinding, exactSweep, ringChartEdge,
  type ExactSweepInput,
} from './exact-sweep-core.js';

type PairedElbowOutletSource = Pick<ExactSweepInput, 'id' | 'mode' | 'path'>;
const pairedOutletFailure: Refuse = (code, message) => { throw new BrepError(code === 'GEOMETRY' ? 'GEOMETRY' : 'INPUT', `Exact paired elbow outlet offset: ${message}`); };
const pairedInletFailure: Refuse = (code, message) => { throw new BrepError(code === 'GEOMETRY' ? 'GEOMETRY' : 'INPUT', `Exact paired elbow inlet offset: ${message}`); };
const perpendicularAnnularInletFailure: Refuse = (code, message) => {
  throw new BrepError(code === 'GEOMETRY' ? 'GEOMETRY' : 'INPUT', `Exact perpendicular annular inlet offset: ${message}`);
};
const perpendicularAnnularOutletFailure: Refuse = (code, message) => {
  throw new BrepError(code === 'GEOMETRY' ? 'GEOMETRY' : 'INPUT', `Exact perpendicular annular outlet offset: ${message}`);
};

export interface ExactPerpendicularAnnularCapReceipt {
  readonly face: string;
  readonly faceId: string;
  readonly center: Point;
  readonly normal: Point;
  readonly outerEdges: readonly string[];
  readonly innerEdges: readonly string[];
}
export interface ExactPerpendicularAnnularSweepReceipt {
  readonly pathKind: 'line-arc-arc-line';
  readonly feature: string;
  readonly section: { readonly outerRadius: number; readonly boreRadius: number };
  readonly dimensions: { readonly leadLength: number; readonly tailLength: number };
  readonly caps: readonly [ExactPerpendicularAnnularCapReceipt, ExactPerpendicularAnnularCapReceipt];
  readonly junctions: readonly { readonly pieces: readonly [string, string]; readonly outerEdges: readonly string[]; readonly innerEdges: readonly string[] }[];
  readonly maximumGapMM: number;
  readonly roundoffMM: number;
}

/** Read both original annular cap packets and native carriers without replaying a geometry producer. */
export function exactPerpendicularAnnularSweepReceipt(brep: Brep,
  source: PairedElbowOutletSource): ExactPerpendicularAnnularSweepReceipt | undefined {
  try {
    if (source.mode !== 'exact' || brep.source.family !== 'sweep-curve'
      || brep.source.id !== source.id || brep.bodies.length !== 1 || brep.shells.length !== 1 || !brep.shells[0].closed
      || brep.faces.length !== 18 || brep.loops.length !== 20 || brep.coedges.length !== 72 || brep.edges.length !== 36 || brep.vertices.length !== 20) return;
    validateCurve(source.path);
    const rail = perpendicularQuarterEnds(source.path, perpendicularAnnularOutletFailure);
    if (!rail) return;
    const { first, second } = rail.inlet.pair, path = source.path.controlPoints;
    const extent = geometryScaleMM(brep.vertices.map(vertex => vertex.point)), roundoff = 512 * Number.EPSILON * Math.max(1, extent);
    const uses = new Map(brep.coedges.map(use => [use.id, use])), edges = new Map(brep.edges.map(edge => [edge.id, edge]));
    const owners = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
    const start = brep.faces.filter(face => face.name === `${source.id}.start`), end = brep.faces.filter(face => face.name === `${source.id}.end`);
    if (start.length !== 1 || end.length !== 1) return;
    const normal = scale(first.tangent, -1), terminal = rail.outlet.rail.line.tangent;
    const radii: number[] = [], required = new Set<string>();
    for (const [cap, center, axis] of [[start[0], path[0], normal], [end[0], path[8], terminal]] as const) {
      const geometry = faceGeometry(cap, extent);
      if (geometry.kind !== 'plane' || cap.surface.kind !== 'surface' || cap.loops.length !== 2
        || len(sub(geometry.n, axis)) * Math.max(1, first.radius, second.radius) > roundoff
        || cap.surface.controlPoints.flat().some(point => Math.abs(dot(sub(point, center), axis)) > roundoff)) return;
      const loops = cap.loops.map(id => brep.loops.find(loop => loop.id === id));
      if (loops.filter(loop => loop?.kind === 'outer').length !== 1 || loops.filter(loop => loop?.kind === 'inner').length !== 1) return;
      for (const kind of ['outer', 'inner']) {
        const loop = loops.find(loop => loop?.kind === kind);
        if (!loop || loop.coedges.length !== 2) return;
        const halves = loop.coedges.map(id => {
          const use = uses.get(id), edge = use && edges.get(use.edge), circle = edge && nativeCircleOf(edge.curve);
          if (!use || !edge || !circle || edge.curve.degree !== 2 || edge.curve.controlPoints.length !== 5
            || len(sub(circle.c, center)) > roundoff || Math.abs(circle.spans.reduce((sum, span) => sum + span.phi, 0) - Math.PI) > 512 * Number.EPSILON) return;
          required.add(edge.id);
          return circle.r;
        });
        if (halves[0] === undefined || halves[1] === undefined || Math.abs(halves[0] - halves[1]) > roundoff) return;
        if (cap === start[0]) radii.push(halves[0]);
        else if (Math.abs(halves[0] - radii[kind === 'outer' ? 0 : 1]) > roundoff) return;
      }
    }
    const [outside, bore] = radii;
    if (!(outside > bore && bore >= ExtrudedProfileLimits.minimumRadiusMM)) return;
    const carrier = (face: Brep['faces'][number], piece: 'lead' | 'first' | 'second' | 'tail') => {
      if (face.surface.kind !== 'surface' || face.surface.weights.some(row => row.some(weight => !(weight > 0)))) return;
      const geometry = faceGeometry(face, extent);
      if (piece === 'lead' || piece === 'tail') {
        const axis = piece === 'lead' ? first.tangent : terminal, center = piece === 'lead' ? path[2] : path[6];
        if (geometry.kind !== 'cylinder' || len(cross(geometry.a, axis)) * outside > roundoff
          || len(cross(sub(geometry.c, center), axis)) > roundoff) return;
        const lane = Math.abs(geometry.r - outside) <= roundoff ? 0 : Math.abs(geometry.r - bore) <= roundoff ? 1 : undefined;
        return lane !== undefined && geometry.out === (lane ? -1 : 1) ? lane : undefined;
      }
      const arc = piece === 'first' ? first : second, native = revolutionOf(face.surface, extent);
      if (!native || native.profile.kind !== 'arc') return;
      const center = add(native.c, scale(native.a, native.profile.c[1])), axis = unit(cross(arc.tangent, arc.toCentre));
      if (len(sub(center, add(arc.start, arc.toCentre))) > roundoff || Math.abs(native.profile.c[0] - arc.radius) > roundoff
        || len(cross(native.a, axis)) * arc.radius > roundoff) return;
      return Math.abs(native.profile.r - outside) <= roundoff ? 0 : Math.abs(native.profile.r - bore) <= roundoff ? 1 : undefined;
    };
    const lanes = new Map<string, number>();
    for (const piece of ['lead', 'first', 'second', 'tail'] as const) {
      const faces = brep.faces.filter(face => face.name?.startsWith(`${source.id}.${piece}.`)), counts = [0, 0];
      if (faces.length !== 4) return;
      for (const face of faces) {
        const lane = carrier(face, piece); if (lane === undefined) return;
        counts[lane]++; lanes.set(face.id, lane);
      }
      if (counts.some(count => count !== 2)) return;
    }
    const junctions: { pieces: [string, string]; outerEdges: string[]; innerEdges: string[] }[] = [];
    for (const [a, b, center] of [['lead', 'first', path[2]], ['first', 'second', path[4]], ['second', 'tail', path[6]]] as const) {
      const joints = brep.edges.filter(edge => {
        const faces = brep.coedges.filter(use => use.edge === edge.id).map(use => owners.get(use.loop));
        return faces.some(face => face?.name?.startsWith(`${source.id}.${a}.`)) && faces.some(face => face?.name?.startsWith(`${source.id}.${b}.`));
      });
      const counts = [0, 0], rings: [string[], string[]] = [[], []];
      if (joints.length !== 4) return;
      for (const edge of joints) {
        const pair = brep.coedges.filter(use => use.edge === edge.id), lane = lanes.get(owners.get(pair[0]?.loop)?.id ?? '');
        const circle = nativeCircleOf(edge.curve);
        if (lane === undefined || !circle || len(sub(circle.c, center)) > roundoff
          || Math.abs(circle.r - (lane ? bore : outside)) > roundoff
          || pair.some(use => lanes.get(owners.get(use.loop)?.id ?? '') !== lane)) return;
        counts[lane]++; rings[lane].push(edge.id); required.add(edge.id);
      }
      if (counts.some(count => count !== 2)) return;
      junctions.push({ pieces: [a, b], outerEdges: rings[0], innerEdges: rings[1] });
    }
    if (required.size !== 20) return;
    // Each cap circle and all three joins retain their actual complete native chart correspondence.
    for (const id of required) {
      const edge = edges.get(id)!, pair = brep.coedges.filter(use => use.edge === id);
      if (pair.length !== 2 || pair[0].twin !== pair[1].id || pair[1].twin !== pair[0].id || pair[0].sense === pair[1].sense) return;
      for (const use of pair) {
        const face = owners.get(use.loop), actual = use.pcurve;
        if (!face || face.surface.kind !== 'surface' || !actual) return;
        const expected = face === start[0] || face === end[0] ? closedRingPlaneBinding(edge.curve, face.surface, roundoff)
          : ringChartEdge(edge.curve, face.surface, roundoff)?.pcurve;
        if (!expected || actual.degree !== expected.degree || actual.knots.length !== expected.knots.length
          || actual.controlPoints.length !== expected.controlPoints.length || actual.weights.length !== expected.weights.length
          || actual.knots.some((knot, i) => knot !== expected.knots[i])
          || actual.weights.some((weight, i) => !(weight > 0) || Math.abs(weight / actual.weights[0] - expected.weights[i] / expected.weights[0]) > 512 * Number.EPSILON)
          || actual.controlPoints.some((point, i) => len(sub(point, expected.controlPoints[i])) > 512 * Number.EPSILON * Math.max(1, geometryScaleMM(expected.controlPoints)))) return;
      }
    }
    const report = checkBrep(brep, { strict: true });
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== 1) return;
    const capReceipt = (face: Brep['faces'][number], center: Point, normal: Point): ExactPerpendicularAnnularCapReceipt => {
      const ring = (kind: 'outer' | 'inner') => {
        const loop = brep.loops.find(loop => face.loops.includes(loop.id) && loop.kind === kind)!;
        return loop.coedges.map(id => uses.get(id)!.edge);
      };
      return { face: face.name!, faceId: face.id, center: [...center], normal: [...normal], outerEdges: ring('outer'), innerEdges: ring('inner') };
    };
    return { pathKind: 'line-arc-arc-line', feature: source.id, section: { outerRadius: outside, boreRadius: bore },
      dimensions: { leadLength: rail.inlet.line.length, tailLength: rail.outlet.rail.line.length },
      caps: [capReceipt(start[0], path[0], normal), capReceipt(end[0], path[8], terminal)], junctions,
      maximumGapMM: report.maximumPcurveGap, roundoffMM: roundoff };
  } catch { return; }
}

/** The public wrappers select one end after the same complete two-cap native proof. */
function perpendicularAnnularCapOffsetFrame(brep: Brep, faceName: string,
  source: PairedElbowOutletSource, inlet: boolean): { anchor: Point; normal: Point } | undefined {
  if (faceName !== `${source.id}.${inlet ? 'start' : 'end'}`) return;
  const receipt = exactPerpendicularAnnularSweepReceipt(brep, source), cap = receipt?.caps[inlet ? 0 : 1];
  return cap && { anchor: cap.center, normal: cap.normal };
}

/** The original circular inlet only; the minimal source supplies the four exact spans. */
export function exactPerpendicularAnnularInletOffsetFrame(brep: Brep, faceName: string,
  source: PairedElbowOutletSource): { anchor: Point; normal: Point } | undefined {
  return perpendicularAnnularCapOffsetFrame(brep, faceName, source, true);
}

/** The original circular outlet only, with its native terminal forward direction. */
export function exactPerpendicularAnnularOutletOffsetFrame(brep: Brep, faceName: string,
  source: PairedElbowOutletSource): { anchor: Point; normal: Point } | undefined {
  return perpendicularAnnularCapOffsetFrame(brep, faceName, source, false);
}

/** Signed original annular inlet only. */
export function offsetExactPerpendicularAnnularInletIfAdmitted(brep: Brep, faceName: string,
  source: ExactSweepInput, distance: number): Brep | undefined {
  return offsetExactPerpendicularAnnularCapIfAdmitted(brep, faceName, source, distance, true);
}

/** Signed original annular outlet only. */
export function offsetExactPerpendicularAnnularOutletIfAdmitted(brep: Brep, faceName: string,
  source: ExactSweepInput, distance: number): Brep | undefined {
  return offsetExactPerpendicularAnnularCapIfAdmitted(brep, faceName, source, distance, false);
}

/** Replaying the original producer binds every coefficient and owner before either end moves. */
function offsetExactPerpendicularAnnularCapIfAdmitted(brep: Brep, faceName: string,
  source: ExactSweepInput, distance: number, inlet: boolean): Brep | undefined {
  const frame = perpendicularAnnularCapOffsetFrame(brep, faceName, source, inlet), disk = circleOf(source.outer);
  if (!frame || !disk || source.holes?.length !== 1 || !circleOf(source.holes[0])) return;
  const refuse = inlet ? perpendicularAnnularInletFailure : perpendicularAnnularOutletFailure, original = exactSweep(source, refuse).brep;
  if (JSON.stringify(original) !== JSON.stringify(brep)) return;
  if (!Number.isFinite(distance) || distance === 0 || Math.abs(distance) > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'distance must be nonzero and within the modeling range.');
  const rail = perpendicularQuarterEnds(source.path, refuse)!;
  const length = inlet ? rail.inlet.line.length : rail.outlet.rail.line.length;
  if (!(length + distance >= ExtrudedProfileLimits.minimumLengthMM))
    return refuse('GEOMETRY', inlet ? 'the offset would reach or cross the retained inlet-to-bend join.' : 'the offset would reach or cross the retained bend-to-outlet join.');
  const path = structuredClone(source.path), end = inlet ? 0 : 8, middle = inlet ? 1 : 7;
  path.controlPoints[end] = add(path.controlPoints[end], scale(frame.normal, distance));
  path.controlPoints[middle] = add(path.controlPoints[middle], scale(frame.normal, distance / 2));
  if (path.controlPoints[end].every((value, axis) => value === source.path.controlPoints[end][axis]))
    return refuse('GEOMETRY', `distance is too small to move the ${inlet ? 'inlet' : 'outlet'}.`);
  const candidate = exactSweep({ ...source, path }, refuse).brep;
  for (const key of ['bodies', 'shells', 'faces', 'loops', 'coedges', 'edges', 'vertices'] as const) {
    const identity = (value: { id: string; name?: string }) => [value.id, value.name];
    if (JSON.stringify(brep[key].map(identity)) !== JSON.stringify(candidate[key].map(identity)))
      return refuse('GEOMETRY', 'the offset cannot preserve the original native names and incidence.');
  }
  for (const face of brep.faces) if (face.name !== faceName && !face.name?.startsWith(`${source.id}.${inlet ? 'lead' : 'tail'}.`)
    && !retainedElbowBoundary(brep, candidate, face))
    return refuse('GEOMETRY', `the offset cannot preserve both bends, the ${inlet ? 'outlet' : 'inlet'} and all three joins.`);
  const next = perpendicularAnnularCapOffsetFrame(candidate, faceName, { ...source, path }, inlet);
  if (!next || len(sub(next.anchor, add(frame.anchor, scale(frame.normal, distance)))) > linearToleranceMM(geometryScaleMM(candidate.vertices.map(vertex => vertex.point))))
    return refuse('GEOMETRY', `the ${inlet ? 'inlet' : 'outlet'} cap cannot preserve the signed native displacement.`);
  return candidate;
}

/** Certified straight-cap recipes keep their original producer and native entity counts. */
function pairedStraightCapRail(path: Curve, inlet: boolean) {
  const refuse = inlet ? pairedInletFailure : pairedOutletFailure;
  const ended = tangentLineArcLineArcLine(path, refuse);
  if (ended) {
    const counts = { faces: 62, loops: 66, coedges: 264, edges: 132, vertices: 72 };
    if (inlet) return { length: ended.leadLength, normal: scale(ended.first.tangent, -1), wallPiece: 'lead' as const,
      endpoint: path.controlPoints[0], counts };
    const { second } = ended;
    const inward = unit(sub(second.toCentre, scale(second.tangent, dot(second.toCentre, second.tangent))));
    const normal = add(scale(second.tangent, Math.cos(second.angle)), scale(inward, Math.sin(second.angle)));
    return { length: ended.tailLength, normal, wallPiece: 'tail' as const, endpoint: path.controlPoints[10],
      counts };
  }
  const elbow = tangentLineArcLine(path, refuse);
  if (elbow?.tailLength !== undefined) {
    const counts = { faces: 38, loops: 42, coedges: 168, edges: 84, vertices: 48 };
    if (inlet) return { length: elbow.length, normal: scale(elbow.tangent, -1), wallPiece: 'line' as const, counts };
    const inward = unit(sub(elbow.toCentre, scale(elbow.tangent, dot(elbow.toCentre, elbow.tangent))));
    const normal = add(scale(elbow.tangent, Math.cos(elbow.angle)), scale(inward, Math.sin(elbow.angle)));
    return { length: elbow.tailLength, normal, wallPiece: 'tail' as const, counts };
  }
  if (inlet) return;
  const reversed = tangentArcLine(path, pairedOutletFailure);
  if (!reversed) return;
  return { length: reversed.length, normal: scale(reversed.tangent, -1), wallPiece: 'line' as const,
    counts: { faces: 26, loops: 30, coedges: 120, edges: 60, vertices: 36 } };
}

/** The five-span handle requires both native charts at both original caps and every retained join. */
function pairedEndedCharts(brep: Brep, id: string): boolean {
  const owners = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face.name] as const)));
  const byEdge = new Map<string, BrepCoedge[]>();
  for (const use of brep.coedges) {
    const uses = byEdge.get(use.edge) ?? [];
    uses.push(use); byEdge.set(use.edge, uses);
  }
  const required = new Set<string>();
  for (const end of ['start', 'end']) {
    const cap = brep.faces.filter(face => face.name === `${id}.${end}`);
    if (cap.length !== 1) return false;
    const uses = brep.coedges.filter(use => cap[0].loops.includes(use.loop));
    if (uses.length !== 12) return false;
    for (const use of uses) required.add(use.edge);
  }
  for (const [first, second] of [['lead', 'first'], ['first', 'line'], ['line', 'second'], ['second', 'tail']]) {
    const joins = brep.edges.filter(edge => {
      const names = (byEdge.get(edge.id) ?? []).map(use => owners.get(use.loop));
      return names.some(name => name?.startsWith(`${id}.${first}.`)) && names.some(name => name?.startsWith(`${id}.${second}.`));
    });
    if (joins.length !== 12) return false;
    for (const edge of joins) required.add(edge.id);
  }
  if (required.size !== 72) return false;
  return [...required].every(edge => {
    const uses = byEdge.get(edge) ?? [];
    return uses.length === 2 && uses.every(use => use.pcurve !== undefined);
  });
}

/** Original straight caps only. Native incidence supplies the handle; the authored path supplies its rail. */
export function exactPairedElbowOutletOffsetFrame(brep: Brep, faceName: string,
  source: PairedElbowOutletSource): { anchor: Point; normal: Point } | undefined {
  try {
    const inlet = faceName === `${source.id}.start`;
    if (source.mode !== 'exact' || (!inlet && faceName !== `${source.id}.end`) || brep.source?.family !== 'sweep-curve'
      || brep.source.id !== source.id) return;
    validateCurve(source.path);
    const rail = pairedStraightCapRail(source.path, inlet);
    if (!rail || Object.entries(rail.counts).some(([key, count]) => brep[key as keyof typeof rail.counts].length !== count)) return;
    const matches = brep.faces.filter(face => face.name === faceName), cap = matches[0];
    if (matches.length !== 1 || cap.loops.length !== 3) return;
    const loops = brep.loops.filter(loop => cap.loops.includes(loop.id));
    if (loops.length !== 3 || loops.some(loop => loop.coedges.length !== 4)
      || loops.filter(loop => loop.kind === 'inner').length !== 2) return;
    const outer = loops.find(loop => loop.kind === 'outer');
    if (!outer) return;
    const support = faceGeometry(cap);
    if (support.kind !== 'plane') return;
    if (len(sub(support.n, rail.normal)) > 256 * Number.EPSILON) return;
    const anchor: Point = [0, 0, 0];
    for (const id of outer.coedges) {
      const use = brep.coedges.find(use => use.id === id), edge = use && brep.edges.find(edge => edge.id === use.edge);
      const vertex = edge && brep.vertices.find(vertex => vertex.id === edge.vertices[use!.sense === 'forward' ? 0 : 1]);
      if (!vertex) return;
      for (let axis = 0; axis < 3; axis++) anchor[axis] += vertex.point[axis] / 4;
    }
    const endpoint = 'endpoint' in rail ? rail.endpoint
      : rail.wallPiece === 'line' ? source.path.controlPoints[inlet ? 0 : source.path.controlPoints.length - 1] : undefined;
    if (endpoint && len(sub(anchor, endpoint)) > CadNumericPolicy.linearTolerance) return;
    if ('endpoint' in rail && !pairedEndedCharts(brep, source.id)) return;
    const report = checkBrep(brep, { strict: true });
    if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 2 || report.topology[0].shells !== 1) return;
    return { anchor, normal: support.n };
  } catch { return; }
}

function retainedElbowBoundary(before: Brep, after: Brep, face: Brep['faces'][number]): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const loops = new Set(face.loops), uses = before.coedges.filter(use => loops.has(use.loop));
  const edges = new Set(uses.map(use => use.edge));
  const vertices = new Set(before.edges.filter(edge => edges.has(edge.id)).flatMap(edge => edge.vertices));
  return same(face, after.faces.find(value => value.id === face.id))
    && before.loops.every(loop => !loops.has(loop.id) || same(loop, after.loops.find(value => value.id === loop.id)))
    && uses.every(use => same(use, after.coedges.find(value => value.id === use.id)))
    && before.edges.every(edge => !edges.has(edge.id) || same(edge, after.edges.find(value => value.id === edge.id)))
    && before.vertices.every(vertex => !vertices.has(vertex.id) || same(vertex, after.vertices.find(value => value.id === vertex.id)));
}

type SweepTrimPlane = { readonly origin: Point; readonly normal: Point };
const pairedReplacementFailure: Refuse = (code, detail) => {
  throw new BrepError(code === 'GEOMETRY' ? 'GEOMETRY' : 'INPUT', detail);
};

function pairedSweepTrimRail(brep: Brep, faceName: string, source: ExactSweepInput) {
  const inlet = faceName === `${source.id}.start`;
  if (source.path.controlPoints.length !== 11 ||
    !exactPairedElbowOutletOffsetFrame(brep, faceName, source) || source.outer.length !== 4 ||
    source.outer.some(segment => segment.kind !== 'line') || source.holes?.length !== 2 ||
    source.holes.some(loop => loop.length !== 4 || loop.some(segment => segment.kind !== 'line'))) return;
  const rail = pairedStraightCapRail(source.path, inlet);
  if (!rail || !('endpoint' in rail)) return;
  const path = source.path.controlPoints;
  const axis = inlet ? unit(sub(path[0], path[2])) : unit(sub(path[10], path[8]));
  return { end: inlet ? 'inlet' as const : 'outlet' as const, axis, length: rail.length, wallPrefix: `${source.id}.${rail.wallPiece}.` };
}

/** Trim an original five-span paired cap against a tilted plane inside its straight end span. */
export function replaceExactPairedSweepEndIfAdmitted(brep: Brep, faceName: string, source: ExactSweepInput,
  plane: SweepTrimPlane): Brep | undefined {
  const rail = pairedSweepTrimRail(brep, faceName, source);
  if (!rail || JSON.stringify(exactSweep(source, pairedReplacementFailure).brep) !== JSON.stringify(brep)) return;
  return trimExactSweepEnd(brep, faceName, rail, plane);
}

/** Replay one original tilted end before trimming its untouched opposite cap. */
export function replaceExactPairedSweepEndAfterOppositeIfAdmitted(brep: Brep, faceName: string, source: ExactSweepInput,
  prior: { face: string; plane: SweepTrimPlane }, plane: SweepTrimPlane): Brep | undefined {
  const inlet = `${source.id}.start`, outlet = `${source.id}.end`;
  if (!((prior.face === inlet && faceName === outlet) || (prior.face === outlet && faceName === inlet))) return;
  const rail = pairedSweepTrimRail(brep, faceName, source);
  if (!rail) return;
  const original = exactSweep(source, pairedReplacementFailure).brep;
  const priorRail = pairedSweepTrimRail(original, prior.face, source);
  if (!priorRail) return;
  const replay = trimExactSweepEnd(original, prior.face, priorRail, prior.plane);
  if (JSON.stringify(replay) !== JSON.stringify(brep)) return;
  return trimExactSweepEnd(brep, faceName, rail, plane);
}

/** Continue only an admitted original straight cap. Replaying its producer binds every original native coefficient. */
export function offsetExactPairedElbowOutletIfAdmitted(brep: Brep, faceName: string,
  source: ExactSweepInput, distance: number): Brep | undefined {
  const frame = exactPairedElbowOutletOffsetFrame(brep, faceName, source);
  if (!frame || source.outer.length !== 4 || source.outer.some(segment => segment.kind !== 'line')
    || source.holes?.length !== 2 || source.holes.some(loop => loop.length !== 4 || loop.some(segment => segment.kind !== 'line'))) return;
  const inlet = faceName === `${source.id}.start`, refuse = inlet ? pairedInletFailure : pairedOutletFailure;
  const original = exactSweep(source, refuse).brep;
  if (JSON.stringify(original) !== JSON.stringify(brep)) return;
  if (!Number.isFinite(distance) || distance === 0 || Math.abs(distance) > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'distance must be nonzero and within the modeling range.');
  const rail = pairedStraightCapRail(source.path, inlet)!;
  const length = rail.length + distance;
  if (!(length >= ExtrudedProfileLimits.minimumLengthMM))
    return refuse('GEOMETRY', inlet ? 'the offset would reach or cross the retained inlet-to-bend join.' : 'the offset would reach or cross the retained bend-to-outlet join.');
  const path = structuredClone(source.path), end = inlet ? 0 : path.controlPoints.length - 1, middle = inlet ? 1 : end - 1;
  const normal = unit(sub(source.path.controlPoints[end], source.path.controlPoints[inlet ? 2 : end - 2]));
  path.controlPoints[middle] = add(path.controlPoints[middle], scale(normal, distance / 2));
  path.controlPoints[end] = add(path.controlPoints[end], scale(normal, distance));
  if (path.controlPoints[end].every((value, axis) => value === source.path.controlPoints[end][axis]))
    return refuse('GEOMETRY', inlet ? 'distance is too small to move the inlet.' : 'distance is too small to move the outlet.');
  const candidate = exactSweep({ ...source, path }, refuse).brep;
  const keys = ['bodies', 'shells', 'faces', 'loops', 'coedges', 'edges', 'vertices'] as const;
  for (const key of keys) {
    const identity = (value: { id: string; name?: string }) => [value.id, value.name];
    if (JSON.stringify(brep[key].map(identity)) !== JSON.stringify(candidate[key].map(identity)))
      return refuse('GEOMETRY', 'the offset cannot preserve the original native names and incidence.');
  }
  for (const face of brep.faces) if (face.name !== faceName && !face.name?.startsWith(`${source.id}.${rail.wallPiece}.`)
    && !retainedElbowBoundary(brep, candidate, face))
    return refuse('GEOMETRY', inlet ? 'the offset cannot preserve the bend, outlet and tangent joins.' : 'the offset cannot preserve the inlet, bend and tangent joins.');
  const next = exactPairedElbowOutletOffsetFrame(candidate, faceName, { ...source, path });
  const expected = add(frame.anchor, scale(frame.normal, distance));
  if (!next || len(sub(next.anchor, expected)) > linearToleranceMM(geometryScaleMM(candidate.vertices.map(vertex => vertex.point))))
    return refuse('GEOMETRY', 'the terminal cap cannot preserve the signed native displacement.');
  return candidate;
}

import { booleanAnalytic, brepMassProperties, CadNumericPolicy, checkBrep, faceGeometry, type Brep, type Curve } from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import { partBreps } from '../engine/evaluate';
import { bodyKeyFor, featureId } from '../doc/ids';
import type { Proposal } from '../engine/schema/proposals';
import { dot, len, sub, type Vec3 } from '../engine/vec3';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { canonical, revisionContent, revisionOf } from '../util/revision';
import { isolatedDuctShell, outwardDuctCavity } from './closedRectangularDuctEvidence';
import { pairedDuctSection } from './rectangularDuctProposalReview';
import { measurePairedRacetrackCavity } from './racetrackPairedCavityEvidence';
import { racetrackFrame } from './racetrackSweepEvidence';

const tolerance = CadNumericPolicy.linearTolerance;
const near = (a: number, b: number, limit: number = tolerance) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= limit;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const solid = (node: number) => ({ node, side: 'solid' as const });
const content = (doc: StudioDoc) => [revisionContent(doc), doc.direct, doc.nextId];
const plain = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

function scope(doc: StudioDoc) {
  if (doc.nodes.length !== 4 || doc.instances?.length || doc.nodes.some(node => node.suppressed || node.held !== undefined)) return;
  const [profile, sweep, rectangle, tool] = doc.nodes;
  if (!pairedDuctSection(profile) || profile.kind !== 'sketch' || profile.profile !== 'rectangle'
    || sweep.kind !== 'sweep-curve' || sweep.sketch !== 0 || sweep.mode !== 'exact'
    || !plain(sweep, ['kind', 'id', 'name', 'sketch', 'path', 'mode', 'made'])
    || rectangle.kind !== 'sketch' || rectangle.profile !== 'rectangle'
    || !plain(rectangle, ['kind', 'id', 'profile', 'min', 'max'])
    || tool.kind !== 'extrude' || tool.sketch !== 2 || !plain(tool, ['kind', 'id', 'sketch', 'from', 'height', 'made'])) return;
  const [x0, y0] = rectangle.min, [x1, y1] = rectangle.max, { from, height } = tool;
  if (!finite(from) || !finite(height) || !finite(x0) || !finite(y0) || !finite(x1) || !finite(y1)
    || !(x1 > x0 && y1 > y0 && height > 0)) return;
  const frame = racetrackFrame(sweep.path);
  // The authored Box command is world-XY. Other placements require their own source qualification.
  if (!frame || !near(frame.binormal[0], 0) || !near(frame.binormal[1], 0) || !near(Math.abs(frame.binormal[2]), 1)
    || !near(Math.abs(frame.tangent[0]), 1) || !near(frame.tangent[1], 0) || !near(frame.tangent[2], 0)) return;
  const pair = bodyKeyFor(doc.nodes, 1), cutter = bodyKeyFor(doc.nodes, 3);
  if (canonical(doc.outputs) !== canonical({ [pair]: solid(1), [cutter]: solid(3) })) return;
  return { profile, frame, pair, cutter, pairFeature: featureId(doc.nodes, 1), cutterFeature: featureId(doc.nodes, 3),
    x0, y0, x1, y1, z0: from, z1: from + height };
}

// Only the object returned for this original proposal can authorize a native review.
const bindings = new WeakMap<object, { base: string; proposal: Proposal; revision: string }>();

/** One ordered Subtract: a native paired racetrack and its detached access Box. */
export function racetrackAccessProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'run_command' || !isObj(args) || Object.keys(args).sort().join(',') !== 'bodies,command,expectedRevision'
    || args.command !== 'difference' || args.expectedRevision !== revisionOf(doc) || !Array.isArray(args.bodies)) return;
  const source = scope(doc);
  if (!source || canonical(args.bodies) !== canonical([source.pair, source.cutter])) return;
  const edit = Object.freeze({ revision: digestOf(proposal) });
  bindings.set(edit, { base: digestOf(content(doc)), proposal, revision: edit.revision });
  return edit;
}

type Edit = NonNullable<ReturnType<typeof racetrackAccessProposal>>;

/** Ignore only dissolved coplanar seams. Every remaining native edge must have the same coefficients. */
function shellBoundary(brep: Brep) {
  const owners = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  return brep.edges.filter(edge => {
    const faces = brep.coedges.filter(use => use.edge === edge.id).map(use => owners.get(use.loop));
    if (faces.length !== 2 || !faces[0] || !faces[1]) return true;
    const a = faceGeometry(faces[0]), b = faceGeometry(faces[1]);
    return !(a.kind === 'plane' && b.kind === 'plane' && near(dot(a.n, b.n), 1)
      && near(dot(sub(a.o, b.o), a.n), 0));
  }).map(edge => edge.curve);
}

function sameCurve(a: Curve, b: Curve) {
  if (a.degree !== b.degree || a.controlPoints.length !== b.controlPoints.length || a.knots.length !== b.knots.length
    || a.weights.length !== b.weights.length) return false;
  const normalize = (knots: number[]) => knots.map(k => (k - knots[0]) / (knots.at(-1)! - knots[0]));
  return [false, true].some(reverse => {
    const poles = reverse ? b.controlPoints.slice().reverse() : b.controlPoints;
    const weights = reverse ? b.weights.slice().reverse() : b.weights;
    const knots = normalize(b.knots), ordered = reverse ? knots.reverse().map(k => 1 - k) : knots;
    return a.controlPoints.every((p, i) => near(len(sub(p, poles[i])), 0))
      && a.weights.every((w, i) => near(w / a.weights[0], weights[i] / weights[0], 512 * Number.EPSILON))
      && normalize(a.knots).every((k, i) => near(k, ordered[i], 512 * Number.EPSILON));
  });
}

function retainedCavity(before: Brep, after: Brep, feature: string) {
  const prefix = `${feature}.hole0.`, original = before.shells.find(shell => shell.faces.every(id => before.faces.find(f => f.id === id)?.name?.startsWith(prefix)));
  const retained = after.shells.find(shell => shell.faces.every(id => after.faces.find(f => f.id === id)?.name?.startsWith(prefix)));
  if (!original || !retained || !original.closed || !retained.closed) return;
  const a = isolatedDuctShell(before, original), b = isolatedDuctShell(after, retained);
  const reports = [a, b].map(native => checkBrep(native, { strict: true }));
  if (reports.some(report => !report.valid || report.topology.length !== 1 || report.topology[0].genus !== 1)) return;
  const sourceEdges = shellBoundary(a), resultEdges = shellBoundary(b), unmatched = resultEdges.slice();
  if (sourceEdges.length !== resultEdges.length) return;
  for (const edge of sourceEdges) {
    const index = unmatched.findIndex(other => sameCurve(edge, other));
    if (index < 0) return;
    unmatched.splice(index, 1);
  }
  // Boundary equality alone does not establish support equality. Check every oriented native support too.
  for (const face of b.faces) {
    const support = faceGeometry(face);
    if (!a.faces.some(source => {
      const other = faceGeometry(source);
      if (support.kind === 'plane' && other.kind === 'plane') return near(dot(support.n, other.n), 1)
        && near(dot(sub(support.o, other.o), support.n), 0);
      if (support.kind === 'cylinder' && other.kind === 'cylinder') return near(support.r, other.r)
        && support.out === other.out && near(Math.abs(dot(support.a, other.a)), 1)
        && near(len(sub(sub(support.c, other.c), support.a.map(v => v * dot(sub(support.c, other.c), support.a)) as Vec3)), 0);
      return false;
    })) return;
  }
  const masses = [a, b].map(native => brepMassProperties(outwardDuctCavity(native), 1));
  if (masses.some(mass => mass.method !== 'quadrature') || !near(masses[0].volume, masses[1].volume,
    masses[0].volume * CadNumericPolicy.relativeComparison) || !near(len(sub(masses[0].centroid, masses[1].centroid)), 0)) return;
  return { faces: b.faces.map(face => face.name!), sourceSha256: digestOf(a), resultSha256: digestOf(b),
    matchedBoundaryEdges: sourceEdges.length, beforeVolumeMM3: masses[0].volume, afterVolumeMM3: masses[1].volume };
}

/** Bind the exact replay, D2335 native access charts, authored cavity identity and removed material. */
export function reviewedRacetrackAccessEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  const binding = bindings.get(edit), source = scope(base);
  if (!binding || !source || binding.base !== digestOf(content(base)) || binding.revision !== edit.revision
    || digestOf(binding.proposal) !== binding.revision) return;
  const expected = withNode(base, { kind: 'difference', parent: solid(1), tool: solid(3) });
  if (digestOf(content(candidate)) !== digestOf(content(expected))) return;
  try {
    const pairDoc = { ...base, nodes: base.nodes.slice(0, 2), outputs: { [source.pair]: solid(1) } };
    const original = measurePairedRacetrackCavity(pairDoc, source.pair, source.pairFeature, source.frame, source.profile);
    const inputs = partBreps(base), cutter = inputs.find(part => part.key === source.cutter)?.brep;
    if (!original || inputs.length !== 2 || !cutter || cutter.source.id !== source.cutterFeature
      || cutter.source.family !== 'prismatic-solid' || !checkBrep(cutter, { strict: true }).valid) return;
    const { frame } = source, local = (p: Vec3) => [frame.tangent, frame.inward, frame.binormal].map(axis => dot(sub(p, frame.stations[0]), axis));
    const corners = [[source.x0, source.y0, source.z0], [source.x1, source.y1, source.z1]].map(p => local(p as Vec3));
    const low = corners[0].map((v, i) => Math.min(v, corners[1][i])), high = corners[0].map((v, i) => Math.max(v, corners[1][i]));
    const [first, second] = [original.dimensions.firstAxialIntervalMM, original.dimensions.secondAxialIntervalMM];
    const sign = second[0] > first[1] ? 1 : -1;
    const cavityRoof = sign > 0 ? second[1] : -second[0];
    const outerRoof = Math.max(...original.brep.vertices.map(v => sign * local(v.point)[2]));
    const bottom = sign > 0 ? low[2] : -high[2], top = sign > 0 ? high[2] : -low[2];
    const section = original.brep.shells[2].faces.slice(0, 4).map(id => original.brep.faces.find(face => face.id === id)!);
    const radial = section.map(face => face.surface.kind === 'surface' ? local(face.surface.controlPoints[0][0])[1] : NaN);
    const radialLow = Math.min(...radial), radialHigh = Math.max(...radial);
    const straights = [0, 2 * frame.bendRadius].filter(center => low[1] > center + radialLow + 10 * tolerance
      && high[1] < center + radialHigh - 10 * tolerance);
    if (!(low[0] > 10 * tolerance && frame.straightLength - high[0] > 10 * tolerance
      && bottom > (sign > 0 ? second[0] : -second[1]) + 10 * tolerance && bottom < cavityRoof - 10 * tolerance
      && top > outerRoof + 10 * tolerance) || straights.length !== 1) return;
    const outputs = partBreps(candidate), body = bodyKeyFor(candidate.nodes, 4), feature = featureId(candidate.nodes, 4), brep = outputs[0]?.brep;
    if (outputs.length !== 1 || outputs[0].key !== body || !brep || brep.source.family !== 'analytic-boolean' || brep.source.id !== feature
      || brep.bodies.length !== 1 || brep.shells.length !== 2 || brep.coedges.some(use => !use.pcurve)) return;
    // This reuses the kernel's complete producer/box/result ownership certificate and native pcurve rebind.
    if (digestOf(booleanAnalytic(original.brep, cutter, 'difference', { id: feature })) !== digestOf(brep)) return;
    const report = checkBrep(brep, { strict: true }), maximumGapMM = Math.max(report.maximumVertexGap, report.maximumEdgeSurfaceGap, report.maximumPcurveGap);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 3 || maximumGapMM > tolerance) return;
    const portWallFaces = [0, 1, 2, 3].map(i => `${source.cutterFeature}.side${i}`);
    if (portWallFaces.some(name => brep.faces.filter(face => face.name === name).length !== 1)) return;
    const retainedFirstCavity = retainedCavity(original.brep, brep, source.pairFeature);
    if (!retainedFirstCavity) return;
    const widthMM = high[0] - low[0], lengthMM = high[1] - low[1], wallDepthMM = outerRoof - cavityRoof;
    const expectedRemoved = widthMM * lengthMM * wallDepthMM, before = original.dimensions.materialVolumeMM3;
    const mass = brepMassProperties(brep, 1), after = mass.volume, removed = before - after;
    if (mass.method !== 'quadrature' || !(expectedRemoved > 0 && after > 0)
      || !near(removed, expectedRemoved, CadNumericPolicy.relativeComparison * before)) return;
    return { brep, racetrackAccess: { body, feature, pair: source.pair, cutter: source.cutter, pairFeature: source.pairFeature,
      cutterFeature: source.cutterFeature, portWallFaces, cavityFaces: brep.faces.filter(face => face.name?.startsWith(`${source.pairFeature}.hole1.`)).map(face => face.name!),
      inspectFaces: portWallFaces, maximumGapMM, retainedFirstCavity,
      dimensions: { widthMM, lengthMM, wallDepthMM, firstAxialIntervalMM: first, secondAxialIntervalMM: second },
      volume: { before, after, removed, expectedRemoved } } };
  } catch { return; }
}

import { brepMassProperties, CadNumericPolicy, checkBrep, type Brep } from '@barocss/cad';
import { racetrackPathPattern } from '../app/profileCommands';
import type { StudioDoc } from '../engine/doc';
import { partBreps } from '../engine/evaluate';
import { bodyKeyFor } from '../engine/ids';
import type { Proposal } from '../engine/schema/proposals';
import { add, cross, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { isolatedDuctShell, outwardDuctCavity } from './closedRectangularDuctEvidence';

const tolerance = CadNumericPolicy.linearTolerance;
const meridianKnots = [0, 0, 0, .5, .5, 1, 1, 1];
const meridianWeights = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];
const volumeNear = (actual: number, expected: number) => expected > 0 && Number.isFinite(actual) &&
  Math.abs(actual - expected) <= CadNumericPolicy.relativeComparison * expected;

/** Admit a single parameter bound to one concentric circular hole in the original Sweep sketch. */
export function racetrackBoreProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || doc.nodes.length !== 2 || doc.instances?.length) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'set_parameters' || !isObj(args) || Object.keys(args).join() !== 'set' || !isObj(args.set)) return;
  const keys = Object.keys(args.set);
  if (keys.length !== 1) return;
  const [parameter] = keys, value = args.set[parameter], prior = doc.parameters[parameter];
  if (!Object.hasOwn(doc.parameters, parameter) || typeof value !== 'number' || !Number.isFinite(value) || value === prior) return;

  const [sketch, sweep] = doc.nodes, body = bodyKeyFor(doc.nodes, 1, 'solid');
  if (Object.keys(doc.outputs).length !== 1 || doc.outputs[body]?.node !== 1 || doc.outputs[body]?.side !== 'solid' ||
    sketch.kind !== 'sketch' || sketch.profile !== 'circle' || sketch.plane || sketch.on || sketch.outline ||
    sketch.holeOutlines?.length || sketch.regions?.length || sketch.association || sketch.pocketFloor ||
    sketch.suppressed || sketch.held !== undefined || sweep.kind !== 'sweep-curve' || sweep.sketch !== 0 ||
    sweep.mode !== 'exact' || !sweep.id || sweep.suppressed || sweep.held !== undefined || !racetrackPathPattern(sweep.path)) return;
  const hole = sketch.holes?.[0]?.[0];
  if (sketch.holes?.length !== 1 || sketch.holes[0].length !== 1 || hole?.kind !== 'arc' ||
    typeof sketch.radius !== 'number' || sketch.center.some((coordinate, i) =>
      typeof coordinate !== 'number' || coordinate !== hole.center[i])) return;
  const [x, y] = hole.start;
  const axis = typeof x === 'object' && x.parameter === parameter && y === hole.center[1] ? 0
    : typeof y === 'object' && y.parameter === parameter && x === hole.center[0] ? 1 : undefined;
  if (axis === undefined) return;
  const center = hole.center[axis];
  if (typeof center !== 'number') return;
  const before = Math.abs(prior - center), after = Math.abs(value - center), outer = sketch.radius;
  if (!(before > 0 && after > 0 && before < outer && after < outer) || before === after) return;

  const { controlPoints, weights } = sweep.path;
  const start = [0, 1, 2, 3, 4, 5].findIndex(span => weights[2 * span + 1] === weights[0]);
  const stations = [0, 1, 3, 4].map(offset => controlPoints[2 * ((start + offset) % 6)]);
  const along = sub(stations[1], stations[0]), across = sub(stations[2], stations[1]);
  const inward = unit(across), binormal = unit(cross(along, across));
  const railLength = 2 * len(along) + Math.PI * len(across);
  return { revision: digestOf(proposal), body, feature: sweep.id, parameter, value, before, after, outer,
    stations, inward, binormal, railLength };
}

type Edit = NonNullable<ReturnType<typeof racetrackBoreProposal>>;

/** Check both rational semicircles at each join of the native shell against the authored rail station. */
function meridiansMatch(shell: Brep, key: string, edit: Edit, radius: number) {
  const edges = new Map(shell.edges.map(edge => [edge.id, edge.curve]));
  return edit.stations.every((center, station) => [0, 1].every(half => {
    const curve = edges.get(`${key}_section${station}_${half}`);
    if (!curve || curve.degree !== 2 || curve.controlPoints.length !== 5 ||
      curve.knots.length !== meridianKnots.length || curve.knots.some((knot, i) => knot !== meridianKnots[i]) ||
      curve.weights.length !== meridianWeights.length || curve.weights.some((weight, i) => weight !== meridianWeights[i])) return false;
    const sign = half === 0 ? 1 : -1;
    const across = scale(edit.inward, (station < 2 ? 1 : -1) * sign * radius);
    const down = scale(edit.binormal, -sign * radius);
    const opposite = scale(across, -1);
    const offsets: readonly Vec3[] = [across, add(across, down), down, add(opposite, down), opposite];
    return curve.controlPoints.every((pole, i) => len(sub(sub(pole, center), offsets[i])) <= tolerance);
  }));
}

function measureBore(doc: StudioDoc, edit: Edit, radius: number) {
  const [part, extra] = partBreps(doc);
  if (!part || extra || part.key !== edit.body) return;
  const { brep } = part, [body] = brep.bodies;
  if (brep.source.family !== 'sweep-curve' || brep.source.id !== edit.feature || brep.bodies.length !== 1 ||
    body.kind !== 'solid' || brep.shells.length !== 2 || brep.faces.length !== 16 ||
    brep.coedges.length !== 64 || brep.coedges.some(use => !use.pcurve)) return;
  const report = checkBrep(brep, { strict: true });
  if (!report.valid || report.topology[0]?.genus !== 2) return;
  const exterior = brep.shells.find(shell => shell.id === `${body.id}/s`);
  const cavity = brep.shells.find(shell => shell.id === `${body.id}/hole0`);
  if (!exterior?.closed || !cavity?.closed || exterior.faces.length !== 8 || cavity.faces.length !== 8) return;
  const outside = isolatedDuctShell(brep, exterior), inside = isolatedDuctShell(brep, cavity);
  if (!meridiansMatch(outside, edit.feature, edit, edit.outer) || !meridiansMatch(inside, `${edit.feature}_hole0`, edit, radius)) return;
  const outsideMass = brepMassProperties(outside, 1), cavityMass = brepMassProperties(outwardDuctCavity(inside), 1);
  const material = brepMassProperties(brep, 1);
  if ([outsideMass, cavityMass, material].some(mass => mass.method !== 'quadrature')) return;
  const outsideVolume = Math.PI * edit.outer ** 2 * edit.railLength, cavityVolume = Math.PI * radius ** 2 * edit.railLength;
  if (!volumeNear(outsideMass.volume, outsideVolume) || !volumeNear(cavityMass.volume, cavityVolume) ||
    !volumeNear(material.volume, outsideVolume - cavityVolume)) return;
  const faces = inside.faces.map(face => face.name ?? face.id);
  const straightFaces = inside.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeV === 1);
  if (straightFaces.length !== 4) return;
  return { brep, exteriorSha256: digestOf(outside), faces, inspectFaces: straightFaces.map(face => face.name ?? face.id),
    dimensions: { boreRadiusMM: radius, wallThicknessMM: edit.outer - radius, cavityVolumeMM3: cavityMass.volume,
      materialVolumeMM3: material.volume } };
}

export function reviewedRacetrackBoreEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  if (digestOf([candidate.nodes, candidate.outputs, candidate.direct]) !== digestOf([base.nodes, base.outputs, base.direct]) ||
    digestOf(candidate.parameters) !== digestOf({ ...base.parameters, [edit.parameter]: edit.value })) return;
  try {
    const original = measureBore(base, edit, edit.before), revised = measureBore(candidate, edit, edit.after);
    if (!original || !revised || original.exteriorSha256 !== revised.exteriorSha256) return;
    return { brep: revised.brep, racetrackBoreEdit: { body: edit.body, feature: edit.feature,
      parameter: { name: edit.parameter, before: base.parameters[edit.parameter], after: edit.value },
      exteriorSha256: revised.exteriorSha256, exteriorRadiusMM: edit.outer, railLengthMM: edit.railLength,
      cavityFaces: revised.faces, inspectFaces: revised.inspectFaces, before: original.dimensions, after: revised.dimensions } };
  } catch { return; }
}

import { brepMassProperties, CadNumericPolicy, checkBrep, type Brep, type Curve } from '@barocss/cad';
import { racetrackPathPattern } from '../app/profileCommands';
import type { StudioDoc } from '../engine/doc';
import { partBreps } from '../engine/evaluate';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { digestOf } from '../util/digest';
import { isolatedDuctShell, outwardDuctCavity } from './closedRectangularDuctEvidence';

const tolerance = CadNumericPolicy.linearTolerance;
const meridianKnots = [0, 0, 0, .5, .5, 1, 1, 1];
const meridianWeights = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];
const volumeNear = (actual: number, expected: number) => expected > 0 && Number.isFinite(actual) &&
  Math.abs(actual - expected) <= CadNumericPolicy.relativeComparison * expected;

/** Read the fitted producer frame. The native replay and meridians qualify this layout before reporting measurements. */
export function racetrackFrame(path: Pick<Curve, 'degree' | 'knots' | 'controlPoints' | 'weights'>) {
  if (!racetrackPathPattern(path)) return;
  const { controlPoints, weights } = path;
  const first = [0, 1, 2, 3, 4, 5].findIndex(span => weights[2 * span + 1] === weights[0]);
  const pole = (span: number, offset = 0) => controlPoints[2 * ((first + span) % 6) + offset];
  const start = pole(0), travel = sub(pole(1), start), handle = sub(pole(1, 1), pole(1));
  const tangent = unit(len(travel) >= len(handle) ? travel : handle);
  const straightLength = dot(travel, tangent), across = sub(pole(3), pole(1));
  const width = sub(across, scale(tangent, dot(tangent, across)));
  const bendRadius = len(width) / 2;
  if (!(straightLength > 0 && bendRadius > 0)) return;
  const inward = unit(width), binormal = unit(cross(tangent, inward));
  const end = add(start, scale(tangent, straightLength));
  const stations = [start, end, add(end, width), add(start, width)];
  return { stations, tangent, inward, binormal, straightLength, bendRadius,
    railLength: 2 * straightLength + 2 * Math.PI * bendRadius };
}

type Frame = NonNullable<ReturnType<typeof racetrackFrame>>;

/**
 * Rail support is the segment between the bend centers plus the planar bend radius.
 * At a support point the tangent is perpendicular to the tested axis. The circular section adds its full radius.
 */
export function racetrackExteriorBounds(frame: Frame, radius: number) {
  const [start, end] = frame.stations, across = scale(frame.inward, frame.bendRadius);
  const a = add(start, across), b = add(end, across);
  const reach = a.map((_, axis) => frame.bendRadius * Math.hypot(frame.tangent[axis], frame.inward[axis]) + radius);
  return { min: a.map((coordinate, axis) => Math.min(coordinate, b[axis]) - reach[axis]),
    max: a.map((coordinate, axis) => Math.max(coordinate, b[axis]) + reach[axis]) };
}

/** Check both rational semicircles at each join of the native shell against the authored rail station. */
function meridiansMatch(shell: Brep, key: string, frame: Frame, radius: number) {
  const edges = new Map(shell.edges.map(edge => [edge.id, edge.curve]));
  return frame.stations.every((center, station) => [0, 1].every(half => {
    const curve = edges.get(`${key}_section${station}_${half}`);
    if (!curve || curve.degree !== 2 || curve.controlPoints.length !== 5 ||
      curve.knots.length !== meridianKnots.length || curve.knots.some((knot, i) => knot !== meridianKnots[i]) ||
      curve.weights.length !== meridianWeights.length || curve.weights.some((weight, i) => weight !== meridianWeights[i])) return false;
    const sign = half === 0 ? 1 : -1;
    const across = scale(frame.inward, (station < 2 ? 1 : -1) * sign * radius);
    const down = scale(frame.binormal, -sign * radius);
    const opposite = scale(across, -1);
    const offsets: readonly Vec3[] = [across, add(across, down), down, add(opposite, down), opposite];
    return curve.controlPoints.every((pole, i) => len(sub(sub(pole, center), offsets[i])) <= tolerance);
  }));
}

export function measureRacetrackBore(doc: StudioDoc, source: { body: string; feature: string; outer: number }, frame: Frame, radius: number) {
  const [part, extra] = partBreps(doc);
  if (!part || extra || part.key !== source.body) return;
  const { brep } = part, [body] = brep.bodies;
  if (brep.source.family !== 'sweep-curve' || brep.source.id !== source.feature || brep.bodies.length !== 1 ||
    body.kind !== 'solid' || brep.shells.length !== 2 || brep.faces.length !== 16 ||
    brep.coedges.length !== 64 || brep.coedges.some(use => !use.pcurve)) return;
  const report = checkBrep(brep, { strict: true });
  if (!report.valid || report.topology[0]?.genus !== 2) return;
  const exterior = brep.shells.find(shell => shell.id === `${body.id}/s`);
  const cavity = brep.shells.find(shell => shell.id === `${body.id}/hole0`);
  if (!exterior?.closed || !cavity?.closed || exterior.faces.length !== 8 || cavity.faces.length !== 8) return;
  const outside = isolatedDuctShell(brep, exterior), inside = isolatedDuctShell(brep, cavity);
  if (!meridiansMatch(outside, source.feature, frame, source.outer) || !meridiansMatch(inside, `${source.feature}_hole0`, frame, radius)) return;
  const outsideMass = brepMassProperties(outside, 1), cavityMass = brepMassProperties(outwardDuctCavity(inside), 1);
  const material = brepMassProperties(brep, 1);
  if ([outsideMass, cavityMass, material].some(mass => mass.method !== 'quadrature')) return;
  const outsideVolume = Math.PI * source.outer ** 2 * frame.railLength, cavityVolume = Math.PI * radius ** 2 * frame.railLength;
  if (!volumeNear(outsideMass.volume, outsideVolume) || !volumeNear(cavityMass.volume, cavityVolume) ||
    !volumeNear(material.volume, outsideVolume - cavityVolume)) return;
  const faces = inside.faces.map(face => face.name ?? face.id);
  const straightFaces = inside.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeV === 1);
  if (straightFaces.length !== 4) return;
  return { brep, exteriorSha256: digestOf(outside), faces, inspectFaces: straightFaces.map(face => face.name ?? face.id),
    signedShellVolumeMM3: { exterior: outsideMass.volume, cavity: -cavityMass.volume },
    dimensions: { boreRadiusMM: radius, wallThicknessMM: source.outer - radius, cavityVolumeMM3: cavityMass.volume,
      materialVolumeMM3: material.volume } };
}

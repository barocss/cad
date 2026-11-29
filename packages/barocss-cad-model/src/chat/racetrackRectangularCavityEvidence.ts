import { brepMassProperties, CadNumericPolicy, checkBrep, faceGeometry, type Brep } from '@barocss/cad';
import type { DocPlane, SketchNode, StudioDoc } from '../engine/doc';
import { partBreps } from '../engine/evaluate';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { digestOf } from '../util/digest';
import { isolatedDuctShell, outwardDuctCavity } from './closedRectangularDuctEvidence';
import type { racetrackFrame } from './racetrackSweepEvidence';

type Frame = NonNullable<ReturnType<typeof racetrackFrame>>;
type Sketch = Extract<SketchNode, { profile: 'rectangle' }>;
type Size = { radial: number; axial: number };
const tolerance = CadNumericPolicy.linearTolerance;
const near = (a: number, b: number, limit: number = tolerance) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= limit;
const parallel = (axis: Vec3, direction: Vec3) => near(len(cross(axis, direction)), 0);

function sketchXIsRadial(frame: Frame, plane?: DocPlane) {
  const project = (axis: Vec3) => sub(axis, scale(frame.tangent, dot(axis, frame.tangent)));
  const normal = unit(plane?.normal ?? [0, 0, 1]), givenX = unit(plane?.xAxis ?? [1, 0, 0]);
  const x = unit(sub(givenX, scale(normal, dot(givenX, normal))));
  const projectedX = project(x);
  const roll = unit(len(projectedX) < 1e-6 ? project(cross(normal, x)) : projectedX);
  if (near(len(roll), 1)) {
    if (parallel(roll, frame.inward)) return true;
    if (parallel(roll, frame.binormal)) return false;
  }
}

/** Each shared transverse rectangle is on the corresponding station of the certified rail. */
function sectionSize(shell: Brep, key: string, frame: Frame) {
  const edges = new Map(shell.edges.map(edge => [edge.id, edge]));
  let first: Size | undefined;
  for (const [station, origin] of frame.stations.entries()) {
    const joins = [0, 1, 2, 3].map(side => edges.get(`${key}_section${station}_${side}`));
    if (!joins.every(edge => edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 &&
      edge.curve.weights.length === 2 && edge.curve.weights[0] === edge.curve.weights[1])) return;
    const corners = joins.map(edge => sub(edge!.curve.controlPoints[0], origin));
    if (corners.some(point => !near(dot(point, frame.tangent), 0)) ||
      joins.some((edge, i) => !near(len(sub(edge!.curve.controlPoints[1], add(origin, corners[(i + 1) % 4]))), 0))) return;
    const xy = corners.map(point => [dot(point, frame.inward), dot(point, frame.binormal)]);
    const u = Math.max(...xy.map(point => point[0])), v = Math.max(...xy.map(point => point[1]));
    if (!(u > tolerance && v > tolerance) || xy.some(([x, y]) => !near(Math.abs(x), u) || !near(Math.abs(y), v)) ||
      new Set(xy.map(([x, y]) => 2 * Math.sign(x) + Math.sign(y))).size !== 4 ||
      xy.some(([x, y], i) => near(x, xy[(i + 1) % 4][0]) === near(y, xy[(i + 1) % 4][1]))) return;
    const size = { radial: 2 * u, axial: 2 * v };
    if (first && (!near(first.radial, size.radial) || !near(first.axial, size.axial))) return;
    first ??= size;
  }
  return first;
}

function shellWalls(shell: Brep, name: string, frame: Frame, size: Size, inward: boolean) {
  const direction = inward ? -1 : 1, inspectFaces: string[] = [];
  for (const [span, station] of frame.stations.entries()) {
    const faces = shell.faces.filter(face => face.name?.startsWith(`${name}.span${span + 1}.`));
    const curved = span % 2 === 1, sides = new Set<string>();
    const bendCenter = add(station, scale(frame.inward, span === 3 ? -frame.bendRadius : frame.bendRadius));
    if (faces.length !== 4) return;
    for (const face of faces) {
      const native = faceGeometry(face);
      if (native.kind === 'plane') {
        const offset = sub(native.o, station);
        const axial = parallel(native.n, frame.binormal);
        const axis = axial ? frame.binormal : frame.inward;
        const distance = dot(offset, axis), sign = Math.sign(distance);
        if ((!axial && (curved || !parallel(native.n, axis))) ||
          !near(Math.abs(distance), (axial ? size.axial : size.radial) / 2) ||
          !near(dot(native.n, axis), sign * direction)) return;
        sides.add(axial ? `axial:${sign}` : `radial:${sign}`);
        if (!curved) inspectFaces.push(face.name!);
      } else if (curved && native.kind === 'cylinder') {
        const sign = Math.sign(native.r - frame.bendRadius);
        if (!parallel(native.a, frame.binormal) || !near(len(cross(sub(native.c, bendCenter), frame.binormal)), 0) ||
          !near(Math.abs(native.r - frame.bendRadius), size.radial / 2) || native.out !== sign * direction) return;
        sides.add(`radial:${sign}`);
      } else return;
    }
    if (sides.size !== 4) return;
  }
  return inspectFaces;
}

function exteriorBounds(frame: Frame, size: Size) {
  const across = scale(frame.inward, frame.bendRadius);
  const a = add(frame.stations[0], across), b = add(frame.stations[1], across);
  const reach = a.map((_, i) => (frame.bendRadius + size.radial / 2) * Math.hypot(frame.tangent[i], frame.inward[i])
    + size.axial / 2 * Math.abs(frame.binormal[i]));
  return { min: a.map((x, i) => Math.min(x, b[i]) - reach[i]), max: a.map((x, i) => Math.max(x, b[i]) + reach[i]) };
}

export function measureRectangularRacetrackCavity(doc: StudioDoc, bodyKey: string, feature: string, frame: Frame, sketch: Sketch) {
  const [part, extra] = partBreps(doc);
  if (!part || extra || part.key !== bodyKey) return;
  const { brep } = part, [body] = brep.bodies;
  if (brep.source.family !== 'sweep-curve' || brep.source.id !== feature || brep.bodies.length !== 1 ||
    body.kind !== 'solid' || brep.shells.length !== 2 || brep.coedges.some(use => !use.pcurve)) return;
  const report = checkBrep(brep, { strict: true });
  const { faces, edges, vertices, coedges, loops } = report.counts;
  const maximumGapMM = Math.max(report.maximumVertexGap, report.maximumEdgeSurfaceGap, report.maximumPcurveGap);
  if (!report.valid || report.topology[0]?.genus !== 2 || faces !== 32 || edges !== 64 || vertices !== 32 ||
    coedges !== 128 || loops !== 32 || !(maximumGapMM <= tolerance)) return;
  const outerShell = brep.shells.find(shell => shell.id === `${body.id}/s`);
  const innerShell = brep.shells.find(shell => shell.id === `${body.id}/hole0`);
  if (!outerShell?.closed || !innerShell?.closed || outerShell.faces.length !== 16 || innerShell.faces.length !== 16) return;
  const exterior = isolatedDuctShell(brep, outerShell), cavity = isolatedDuctShell(brep, innerShell);
  const outside = sectionSize(exterior, feature, frame), inside = sectionSize(cavity, `${feature}_hole0`, frame);
  if (!outside || !inside || !shellWalls(exterior, feature, frame, outside, false)) return;
  const inspectFaces = shellWalls(cavity, `${feature}.hole0`, frame, inside, true);
  const radial = sketchXIsRadial(frame, sketch.plane);
  if (!inspectFaces || radial === undefined) return;
  const dimensions = (size: Size) => radial ? [size.radial, size.axial] : [size.axial, size.radial];
  const [outerWidthMM, outerDepthMM] = dimensions(outside), [cavityWidthMM, cavityDepthMM] = dimensions(inside);
  const widthWallMM = (outerWidthMM - cavityWidthMM) / 2, depthWallMM = (outerDepthMM - cavityDepthMM) / 2;
  if (!(widthWallMM > 10 * tolerance && depthWallMM > 10 * tolerance)) return;
  const outerMass = brepMassProperties(exterior, 1), voidMass = brepMassProperties(outwardDuctCavity(cavity), 1), mass = brepMassProperties(brep, 1);
  const outerVolume = outerWidthMM * outerDepthMM * frame.railLength;
  const cavityVolume = cavityWidthMM * cavityDepthMM * frame.railLength;
  const grossRounding = 16 * Number.EPSILON * (outerVolume + cavityVolume);
  const volumeNear = (a: number, b: number) => near(a, b, Math.abs(b) * CadNumericPolicy.relativeComparison + grossRounding);
  const remaining = ((outerWidthMM - cavityWidthMM) * outerDepthMM + cavityWidthMM * (outerDepthMM - cavityDepthMM)) * frame.railLength;
  if ([outerMass, voidMass, mass].some(value => value.method !== 'quadrature') ||
    !volumeNear(outerMass.volume, outerVolume) || !volumeNear(voidMass.volume, cavityVolume) ||
    !volumeNear(mass.volume, remaining) || !volumeNear(mass.volume - outerMass.volume, -voidMass.volume)) return;
  return { brep, exteriorSha256: digestOf(exterior), exteriorBoundsMM: exteriorBounds(frame, outside), maximumGapMM,
    cavityFaces: cavity.faces.map(face => face.name!), inspectFaces,
    dimensions: { outerWidthMM, outerDepthMM, cavityWidthMM, cavityDepthMM, widthWallMM, depthWallMM,
      materialVolumeMM3: mass.volume, signedShellVolumeMM3: { exterior: outerMass.volume, cavity: -voidMass.volume } } };
}

import { brepMassProperties, CadNumericPolicy, checkBrep, faceGeometry, type Brep } from '@barocss/cad';
import type { SketchNode, StudioDoc } from '../engine/doc';
import { partBreps } from '../engine/evaluate';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { digestOf } from '../util/digest';
import { isolatedDuctShell, outwardDuctCavity } from './closedRectangularDuctEvidence';
import type { racetrackFrame } from './racetrackSweepEvidence';

type Frame = NonNullable<ReturnType<typeof racetrackFrame>>;
type Sketch = Extract<SketchNode, { profile: 'rectangle' }>;
type Section = { radial: number; interval: [number, number] };
const tolerance = CadNumericPolicy.linearTolerance;
const near = (a: number, b: number, limit: number = tolerance) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= limit;
const parallel = (a: Vec3, b: Vec3) => near(len(cross(a, b)), 0);

/** Preserve the producer's signed sketch roll, including its projected-X fallback. */
function sections(sketch: Sketch, frame: Frame) {
  const normal = unit(sketch.plane?.normal ?? [0, 0, 1]), given = unit(sketch.plane?.xAxis ?? [1, 0, 0]);
  const sketchX = unit(sub(given, scale(normal, dot(given, normal))));
  const project = (axis: Vec3) => sub(axis, scale(frame.tangent, dot(axis, frame.tangent)));
  const projected = project(sketchX), x = unit(len(projected) < 1e-6 ? project(cross(normal, sketchX)) : projected);
  const y = cross(frame.tangent, x), axes = [x, y];
  const radial = axes.findIndex(axis => parallel(axis, frame.inward));
  if (radial < 0 || !parallel(axes[1 - radial], frame.binormal) || !near(len(x), 1)) return;
  const axial = 1 - radial, sign = dot(axes[axial], frame.binormal);
  const low = sketch.min.map(Number), high = sketch.max.map(Number);
  if (![...low, ...high].every(Number.isFinite)) return;
  const center = low.map((v, i) => v + (high[i] - v) / 2);
  const outer: Section = { radial: high[radial] - low[radial], interval: [-(high[axial] - low[axial]) / 2, (high[axial] - low[axial]) / 2] };
  const holes = sketch.holes?.map(hole => {
    const r = hole.map(({ start }) => Number(start[radial]) - center[radial]);
    const z = hole.map(({ start }) => sign * (Number(start[axial]) - center[axial]) || 0);
    if (!near(Math.min(...r) + Math.max(...r), 0)) return;
    return { radial: Math.max(...r) - Math.min(...r), interval: [Math.min(...z), Math.max(...z)] as [number, number] };
  });
  if (!holes || holes.length !== 2 || holes.some(hole => !hole)) return;
  const [first, second] = holes as [Section, Section];
  const web = Math.max(second.interval[0] - first.interval[1], first.interval[0] - second.interval[1]);
  if (!(web > 10 * tolerance && frame.bendRadius - outer.radial / 2 > tolerance) || [first, second].some(hole =>
    !(hole.radial > tolerance && outer.radial - hole.radial > 20 * tolerance && hole.interval[1] - hole.interval[0] > tolerance
      && hole.interval[0] - outer.interval[0] > 10 * tolerance && outer.interval[1] - hole.interval[1] > 10 * tolerance))) return;
  return { outer, first, second, web };
}

/** All four native section rectangles must close at the rail stations at the signed axial offsets. */
function joinsMatch(shell: Brep, key: string, frame: Frame, section: Section) {
  const edges = new Map(shell.edges.map(edge => [edge.id, edge.curve]));
  return frame.stations.every((station, index) => {
    const curves = [0, 1, 2, 3].map(side => edges.get(`${key}_section${index}_${side}`));
    if (curves.some(curve => !curve || curve.degree !== 1 || curve.controlPoints.length !== 2 || curve.weights.length !== 2
      || !(curve.weights[0] > 0) || curve.weights[0] !== curve.weights[1])) return false;
    const corners = curves.map(curve => sub(curve!.controlPoints[0], station));
    const sides = corners.map(point => [dot(point, frame.inward), dot(point, frame.binormal)]);
    return corners.every(point => near(dot(point, frame.tangent), 0)) &&
      curves.every((curve, i) => near(len(sub(sub(curve!.controlPoints[1], station), corners[(i + 1) % 4])), 0)) &&
      sides.every(([r, z], i) => near(Math.abs(r), section.radial / 2) &&
        (near(z, section.interval[0]) || near(z, section.interval[1])) &&
        near(r, sides[(i + 1) % 4][0]) !== near(z, sides[(i + 1) % 4][1])) &&
      new Set(sides.map(([r, z]) => `${Math.sign(r)}:${near(z, section.interval[0]) ? 0 : 1}`)).size === 4;
  });
}

function wallsMatch(shell: Brep, name: string, frame: Frame, section: Section, inward: boolean) {
  const direction = inward ? -1 : 1, inspectFaces: string[] = [], axialWalls: [string[], string[]] = [[], []];
  for (const [span, station] of frame.stations.entries()) {
    const faces = shell.faces.filter(face => face.name?.startsWith(`${name}.span${span + 1}.`));
    const curved = span % 2 === 1, sides = new Set<string>();
    const bendCenter = add(station, scale(frame.inward, span === 3 ? -frame.bendRadius : frame.bendRadius));
    if (faces.length !== 4) return;
    for (const face of faces) {
      const geometry = faceGeometry(face);
      if (geometry.kind === 'plane') {
        const axial = parallel(geometry.n, frame.binormal), axis = axial ? frame.binormal : frame.inward;
        const offset = dot(sub(geometry.o, station), axis);
        if (!axial && (curved || !parallel(geometry.n, frame.inward))) return;
        const low = axial ? section.interval[0] : -section.radial / 2;
        const high = axial ? section.interval[1] : section.radial / 2;
        const side = near(offset, low) ? 0 : near(offset, high) ? 1 : -1;
        if (side < 0 || !near(dot(geometry.n, axis), (side === 0 ? -1 : 1) * direction)) return;
        sides.add(`${axial ? 'axial' : 'radial'}:${side}`);
        if (axial) axialWalls[side === 0 ? 0 : 1].push(face.name!);
        if (axial || !curved) inspectFaces.push(face.name!);
      } else if (curved && geometry.kind === 'cylinder') {
        const sign = Math.sign(geometry.r - frame.bendRadius);
        if (!parallel(geometry.a, frame.binormal) || !near(len(cross(sub(geometry.c, bendCenter), frame.binormal)), 0)
          || !near(Math.abs(geometry.r - frame.bendRadius), section.radial / 2) || geometry.out !== sign * direction) return;
        sides.add(`radial:${sign < 0 ? 0 : 1}`);
      } else return;
    }
    if (sides.size !== 4) return;
  }
  return { inspectFaces, axialWalls };
}

function measuredShell(brep: Brep, id: string, key: string, name: string, frame: Frame, section: Section, inward: boolean) {
  const shell = brep.shells.find(shell => shell.id === id);
  if (!shell?.closed || shell.faces.length !== 16) return;
  const native = isolatedDuctShell(brep, shell), report = checkBrep(native, { strict: true });
  if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 1 || native.faces.length !== 16
    || native.edges.length !== 32 || native.vertices.length !== 16 || native.coedges.length !== 64 || native.loops.length !== 16
    || new Set(native.faces.map(face => face.name)).size !== 16 || !joinsMatch(native, key, frame, section)) return;
  const walls = wallsMatch(native, name, frame, section, inward);
  if (!walls) return;
  const mass = brepMassProperties(inward ? outwardDuctCavity(native) : native, 1);
  const volume = section.radial * (section.interval[1] - section.interval[0]) * frame.railLength;
  const center = add(scale(add(frame.stations[0], frame.stations[1]), .5), scale(frame.inward, frame.bendRadius));
  const centroid = add(center, scale(frame.binormal, (section.interval[0] + section.interval[1]) / 2));
  if (mass.method !== 'quadrature' || !near(mass.volume, volume, volume * CadNumericPolicy.relativeComparison)
    || !near(len(sub(mass.centroid, centroid)), 0)) return;
  return { native, mass, volume, ...walls };
}

/** Bounded native evidence for the saved, radially centered two-cavity racetrack producer. */
export function measurePairedRacetrackCavity(doc: StudioDoc, bodyKey: string, feature: string, frame: Frame, sketch: Sketch) {
  const sizes = sections(sketch, frame), [part, extra] = partBreps(doc);
  if (!sizes || !part || extra || part.key !== bodyKey) return;
  const { brep } = part, [body] = brep.bodies;
  if (brep.source.family !== 'sweep-curve' || brep.source.id !== feature || brep.bodies.length !== 1 || body.kind !== 'solid'
    || brep.shells.length !== 3 || brep.coedges.some(use => !use.pcurve)) return;
  const report = checkBrep(brep, { strict: true });
  const maximumGapMM = Math.max(report.maximumVertexGap, report.maximumEdgeSurfaceGap, report.maximumPcurveGap);
  if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 3 || !(maximumGapMM <= tolerance)
    || report.counts.faces !== 48 || report.counts.edges !== 96 || report.counts.vertices !== 48
    || report.counts.coedges !== 192 || report.counts.loops !== 48 || new Set(body.shells).size !== 3) return;
  const exterior = measuredShell(brep, `${body.id}/s`, feature, feature, frame, sizes.outer, false);
  const first = measuredShell(brep, `${body.id}/hole0`, `${feature}_hole0`, `${feature}.hole0`, frame, sizes.first, true);
  const second = measuredShell(brep, `${body.id}/hole1`, `${feature}_hole1`, `${feature}.hole1`, frame, sizes.second, true);
  if (!exterior || !first || !second) return;
  // Integrate positive material bands rather than subtracting nearly equal gross shell moments.
  const cuts = [sizes.outer.interval[0], ...sizes.first.interval, ...sizes.second.interval, sizes.outer.interval[1]].sort((a, b) => a - b);
  const bands = cuts.slice(0, -1).map((low, i) => {
    const high = cuts[i + 1], middle = low + (high - low) / 2;
    const cavity = [sizes.first, sizes.second].find(section => section.interval[0] < middle && middle < section.interval[1]);
    return { area: (sizes.outer.radial - (cavity?.radial ?? 0)) * (high - low), middle };
  });
  const area = bands.reduce((sum, band) => sum + band.area, 0), expected = area * frame.railLength;
  const material = brepMassProperties(brep, 1);
  const rounding = 16 * Number.EPSILON * (exterior.volume + first.volume + second.volume);
  const axialCenter = bands.reduce((sum, band) => sum + band.area * band.middle, 0) / area;
  const centroid = add(exterior.mass.centroid, scale(frame.binormal, axialCenter));
  const centroidRounding = rounding * Math.max(1, ...sizes.outer.interval.map(Math.abs)) / expected;
  if (material.method !== 'quadrature' || !(expected > 0) || !near(material.volume, expected, expected * CadNumericPolicy.relativeComparison + rounding)
    || !near(len(sub(material.centroid, centroid)), 0, tolerance + centroidRounding)) return;
  const across = scale(frame.inward, frame.bendRadius), a = add(frame.stations[0], across), b = add(frame.stations[1], across);
  const reach = a.map((_, i) => (frame.bendRadius + sizes.outer.radial / 2) * Math.hypot(frame.tangent[i], frame.inward[i])
    + sizes.outer.interval[1] * Math.abs(frame.binormal[i]));
  return { brep, exteriorSha256: digestOf(exterior.native), firstCavitySha256: digestOf(first.native), maximumGapMM,
    exteriorBoundsMM: { min: a.map((v, i) => Math.min(v, b[i]) - reach[i]), max: a.map((v, i) => Math.max(v, b[i]) + reach[i]) },
    cavityFaces: second.native.faces.map(face => face.name!), inspectFaces: second.inspectFaces, axialWalls: second.axialWalls,
    dimensions: { cavityDepthMM: sizes.second.interval[1] - sizes.second.interval[0], axialWebMM: sizes.web,
      firstAxialIntervalMM: sizes.first.interval, secondAxialIntervalMM: sizes.second.interval, materialVolumeMM3: material.volume,
      signedShellVolumeMM3: { exterior: exterior.mass.volume, firstCavity: -first.mass.volume, secondCavity: -second.mass.volume } } };
}

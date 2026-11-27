import type { Curve, Point, Surface } from '@barocss/cad';
import type { ProjectionCamera, ProjectionItem } from '../src/index.js';
import { buildRobot } from './robot-fixture.js';
import { buildCableTube, buildSubdHousing } from './robot-cable-tubes.js';

export interface MixedRobotFixture {
  items: ProjectionItem[];
  camera: ProjectionCamera;
  metadata: {
    pose: 'reach';
    counts: { bodies: number; curves: number; trimmedSurfaces: number; meshes: number; total: number; cableTubes: number; cablePaths: number; subdGeneratedBodies: number };
    cables: ReturnType<typeof buildCableTube>['proof'][];
    tubeAttachments: { id: string; start: { center: Point; surfaceY: number; burialDepth: number }; end: { center: Point; surfaceY: number; burialDepth: number } }[];
    elbowPorts: { upper: Point; fore: Point; spacing: number; outerDiameter: number; clearance: number };
    subd: ReturnType<typeof buildSubdHousing>['proof'];
    components: { id: string; representation: string; attachment: string }[];
    notes: string[];
  };
}
const shoulder: Point = [0, 0, 47];
const direction = (degrees: number): Point => [Math.cos(degrees * Math.PI / 180), 0, Math.sin(degrees * Math.PI / 180)];
const upper = direction(35), fore = direction(12);
const point = (origin: Point, axis: Point, distance: number, across: number, y: number): Point => [origin[0] + axis[0] * distance - axis[2] * across, y, origin[2] + axis[2] * distance + axis[0] * across];
const elbow = point(shoulder, upper, 80, 0, 0), wrist = point(elbow, fore, 65, 0, 0);
function cable(id: string, poles: Point[]): Curve {
  return { id, kind: 'curve', degree: 3, knots: [0, 0, 0, 0, .25, .5, .75, 1, 1, 1, 1], controlPoints: poles, weights: poles.map(() => 1) };
}
function guard(): Surface {
  const longitudinal = [13, 31, 49, 67];
  return { kind: 'surface', id: 'upper-guard', degreeU: 3, degreeV: 2, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: longitudinal.map((distance, u) => [-8, 0, 8].map((across, v) => point(shoulder, upper, distance, across, -15 - (u === 0 || u === 3 ? 0 : v === 1 ? 10 : 4)))),
    weights: longitudinal.map(() => [1, 1, 1]) };
}
function gearboxCover(): Extract<ProjectionItem, { kind: 'mesh' }> {
  // Six-sided raised end cover: back touches the elbow cap at Y=-23; the front faces the camera.
  const positions: number[] = [elbow[0], -23, elbow[2]];
  for (let k = 0; k < 6; k++) { const angle = k * Math.PI / 3; positions.push(elbow[0] + 8 * Math.cos(angle), -23, elbow[2] + 8 * Math.sin(angle)); }
  positions.push(elbow[0], -29, elbow[2]);
  for (let k = 0; k < 6; k++) { const angle = k * Math.PI / 3; positions.push(elbow[0] + 7 * Math.cos(angle), -29, elbow[2] + 7 * Math.sin(angle)); }
  const indices: number[] = [];
  for (let k = 0; k < 6; k++) {
    const a = 1 + k, b = 1 + (k + 1) % 6, c = 8 + k, d = 8 + (k + 1) % 6;
    indices.push(0, b, a, 7, c, d, a, b, d, a, d, c);
  }
  return { id: 'elbow-gearbox-cover', kind: 'mesh', positions: Float64Array.from(positions), indices: Uint32Array.from(indices), open: false };
}
/** Attached robot parts with real annular cable tubes and a native SubD-generated housing. No files or rendering are produced here. */
export function buildMixedRobot(): MixedRobotFixture {
  const robot = buildRobot('reach');
  const originalParts = robot.parts.filter(part => part.name !== 'gripper');
  const items: ProjectionItem[] = originalParts.map(({ name, brep }) => ({ id: name, kind: 'brep', brep }));
  // Separate ports and normal end tangents keep the annular cut rims inside their mounts.
  const burialDepth = .4;
  const shoulderPort: Point = [shoulder[0], -23 + burialDepth, shoulder[2]], wristPort: Point = [wrist[0], -15 + burialDepth, wrist[2]];
  const upperPort: Point = [elbow[0] - 3, -29 + burialDepth, elbow[2]], forePort: Point = [elbow[0] + 3, -29 + burialDepth, elbow[2]];
  const upperCable = cable('upper-cable', [shoulderPort, [shoulderPort[0], -35, shoulderPort[2]],
    point(shoulder, upper, 22, 14, -36), point(shoulder, upper, 40, 14, -36), point(shoulder, upper, 58, 14, -36),
    [upperPort[0], -38, upperPort[2]], upperPort]);
  const foreCable = cable('fore-cable', [forePort, [forePort[0], -40, forePort[2]],
    point(elbow, fore, 18, 13, -34), point(elbow, fore, 32.5, 13, -31), point(elbow, fore, 47, 13, -28),
    [wristPort[0], -27, wristPort[2]], wristPort]);
  const upperTube = buildCableTube('upper-cable-tube', upperCable), foreTube = buildCableTube('fore-cable-tube', foreCable);
  items.push({ id: 'upper-cable-tube', kind: 'brep', brep: upperTube.brep }, { id: 'fore-cable-tube', kind: 'brep', brep: foreTube.brep });
  const housing = buildSubdHousing('subd-gripper-housing', { origin: point(wrist, fore, 18, 0, 0), direction: fore });
  items.push({ id: 'subd-gripper-housing', kind: 'brep', brep: housing.brep });
  items.push({ id: 'upper-vented-guard', kind: 'surface', surface: guard(), trims: [
    { keep: 'outside', uv: [[.18, .25], [.26, .25], [.26, .75], [.18, .75]] },
    { keep: 'outside', uv: [[.36, .25], [.44, .25], [.44, .75], [.36, .75]] },
    { keep: 'outside', uv: [[.56, .25], [.64, .25], [.64, .75], [.56, .75]] },
    { keep: 'outside', uv: [[.74, .25], [.82, .25], [.82, .75], [.74, .75]] },
  ] });
  items.push(gearboxCover());
  return { items, camera: { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] }, metadata: {
    pose: 'reach', counts: { bodies: 23, curves: 0, trimmedSurfaces: 1, meshes: 1, total: items.length, cableTubes: 2, cablePaths: 2, subdGeneratedBodies: 1 },
    cables: [upperTube.proof, foreTube.proof], subd: housing.proof,
    tubeAttachments: [
      { id: 'upper-cable-tube', start: { center: shoulderPort, surfaceY: -23, burialDepth }, end: { center: upperPort, surfaceY: -29, burialDepth } },
      { id: 'fore-cable-tube', start: { center: forePort, surfaceY: -29, burialDepth }, end: { center: wristPort, surfaceY: -15, burialDepth } },
    ],
    elbowPorts: { upper: upperPort, fore: forePort, spacing: 6, outerDiameter: 3.2, clearance: 2.8 },
    components: [
      ...originalParts.map(p => ({ id: p.name, representation: 'native B-rep', attachment: 'Existing articulated robot assembly' })),
      { id: 'upper-cable-tube', representation: 'hollow annular sweep along a cubic NURBS path', attachment: 'Shoulder cap to raised elbow cover' },
      { id: 'fore-cable-tube', representation: 'hollow annular sweep along a cubic NURBS path', attachment: 'Raised elbow cover to wrist cap' },
      { id: 'subd-gripper-housing', representation: 'native SubD cage converted by subdBrep', attachment: 'Replaces the gripper box between the tool flange and jaws' },
      { id: 'upper-vented-guard', representation: 'curved NURBS Surface with four UV vent loops', attachment: 'Both longitudinal ends contact the near upper-link plate' },
      { id: 'elbow-gearbox-cover', representation: 'closed indexed triangle mesh', attachment: 'Back face contacts the near elbow cap' },
    ],
    notes: ['Hand-posed industrial robot inspection fixture; no kinematic, collision, load, or dynamics certification.', 'Cables are real hollow swept solids with sampled cubic NURBS paths and polygonal annular profiles. End tangents are normal to their mounting faces; annular cut rims lie 0.4 mm inside the mounts. The source paths are construction data and are not drawn as overlaid centerlines.', 'The two elbow ports have separate centers 6 mm apart, leaving 2.8 mm between nominal outer tube walls at the mounting plane.', 'The gripper housing is generated from the recorded genuine SubD cage; its emitted representation is a native B-rep.', 'The guard is an unthickened sheet with diagnosed sampling; mesh edges retain supplied facet geometry.', 'One orthographic custom camera; model bounds are auto-fitted; hidden-line rendering is disabled.'],
  } };
}

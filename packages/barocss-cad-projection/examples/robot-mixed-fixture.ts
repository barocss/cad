import type { Curve, Point, Surface } from '@barocss/cad';
import { projectionGeometryFromDirect, projectionGeometryFromModel, type ProjectionCamera, type ProjectionItem } from '../src/index.js';
import { buildRobot } from './robot-fixture.js';

export interface MixedRobotFixture {
  items: ProjectionItem[];
  camera: ProjectionCamera;
  metadata: {
    pose: 'reach';
    counts: { bodies: number; curves: number; trimmedSurfaces: number; meshes: number; total: number };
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
  return { id, kind: 'curve', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: poles, weights: [1, 1, 1, 1] };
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
/** Attached robot parts in four representation families. No files or rendering are produced here. */
export function buildMixedRobot(): MixedRobotFixture {
  const robot = buildRobot('reach');
  const items: ProjectionItem[] = robot.parts.map(({ name, brep }) => ({ id: name, kind: 'brep', brep }));
  const upperCable = cable('upper-cable', [point(shoulder, upper, 0, 0, -23), point(shoulder, upper, 22, 14, -34), point(shoulder, upper, 58, 14, -34), point(elbow, fore, 0, 0, -29)]);
  items.push(...projectionGeometryFromModel({ name: 'robot-harness', version: 0, lengthUnit: 'mm', objects: [upperCable] }));
  const foreCable = cable('fore-cable', [point(elbow, fore, 0, 0, -29), point(elbow, fore, 20, 13, -27), point(elbow, fore, 49, 13, -23), point(wrist, fore, 0, 0, -15)]);
  const source = `@model robot_cables { version:0; length-unit:mm; @curve #fore_cable { type:nurbs; degree:3; knots:[0,0,0,0,1,1,1,1]; control-points:${JSON.stringify(foreCable.controlPoints)}; weights:[1,1,1,1]; } }`;
  items.push(...projectionGeometryFromDirect({ sources: { harness: source }, objects: [{ id: 'fore-cable', name: 'Forearm cable', source: 'harness', geometry: 'fore_cable' }] }));
  items.push({ id: 'upper-vented-guard', kind: 'surface', surface: guard(), trims: [
    { keep: 'outside', uv: [[.18, .25], [.26, .25], [.26, .75], [.18, .75]] },
    { keep: 'outside', uv: [[.36, .25], [.44, .25], [.44, .75], [.36, .75]] },
    { keep: 'outside', uv: [[.56, .25], [.64, .25], [.64, .75], [.56, .75]] },
    { keep: 'outside', uv: [[.74, .25], [.82, .25], [.82, .75], [.74, .75]] },
  ] });
  items.push(gearboxCover());
  return { items, camera: { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] }, metadata: {
    pose: 'reach', counts: { bodies: 21, curves: 2, trimmedSurfaces: 1, meshes: 1, total: items.length },
    components: [
      ...robot.parts.map(p => ({ id: p.name, representation: 'native B-rep', attachment: 'Existing articulated robot assembly' })),
      { id: 'upper-cable', representation: 'cubic NURBS Curve via native Model', attachment: 'Shoulder cap to raised elbow cover' },
      { id: 'fore-cable', representation: 'cubic NURBS Curve via Direct source', attachment: 'Raised elbow cover to wrist cap' },
      { id: 'upper-vented-guard', representation: 'curved NURBS Surface with four UV vent loops', attachment: 'Both longitudinal ends contact the near upper-link plate' },
      { id: 'elbow-gearbox-cover', representation: 'closed indexed triangle mesh', attachment: 'Back face contacts the near elbow cap' },
    ],
    notes: ['Hand-posed industrial robot inspection fixture; no kinematic, collision, load, or dynamics certification.', 'Cables are centerline traces and the guard is an unthickened sheet. NURBS curves and trimmed surface traces use diagnosed sampling; mesh edges retain supplied facet geometry.', 'One orthographic custom camera; model bounds are auto-fitted; hidden-line rendering is disabled.'],
  } };
}

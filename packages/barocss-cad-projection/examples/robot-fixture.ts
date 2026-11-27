import { evaluateCadPart, transformBrep, type Brep, type BrepAffine, type CadPartFeature } from '@barocss/cad';

export const ROBOT_POSES = ['home', 'reach', 'folded'] as const;
export type RobotPose = typeof ROBOT_POSES[number];
export interface RobotPart { name: string; brep: Brep }
export interface RobotFixture { pose: RobotPose; parts: RobotPart[]; breps: Brep[]; prefixes: string[] }
type P3 = [number, number, number];
const identity: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
function part(features: CadPartFeature[]): Brep {
  const result = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  if (result.outputs.length !== 1) throw new Error('The robot fixture component must produce one native solid.');
  return result.outputs[0].brep;
}
function cylinder(radius: number, height: number): Brep {
  return part([{ id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius }, { id: 'e', kind: 'extrude', sketch: 's', height }]);
}
function box(x0: number, y0: number, x1: number, y1: number, height: number): Brep {
  return part([{ id: 's', kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] }, { id: 'e', kind: 'extrude', sketch: 's', height }]);
}
function link(length: number): Brep {
  return part([
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[-10, -5], [-5, -10], [length + 5, -10], [length + 10, -5], [length + 10, 5], [length + 5, 10], [-5, 10], [-10, 5]] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 6 },
    { id: 'h0', kind: 'hole', target: 'e', center: [0, 0], radius: 5.5 },
    { id: 'h1', kind: 'hole', target: 'h0', center: [length, 0], radius: 5.5 },
    { id: 'lightening', kind: 'hole', target: 'h1', center: [length / 2, 0], radius: 5 },
  ]);
}
let shapes: ReturnType<typeof makeShapes> | undefined;
function makeShapes() {
  const features: CadPartFeature[] = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [-34, -29], max: [34, 29] }, { id: 'e', kind: 'extrude', sketch: 's', height: 8 }];
  let target = 'e';
  for (const [i, center] of [[-25, -20], [25, -20], [-25, 20], [25, 20]].entries()) {
    const id = `mount${i}`;
    features.push({ id, kind: 'hole', target, center: center as [number, number], radius: 3 }); target = id;
  }
  return { base: part(features), pedestal: cylinder(21, 17), column: box(-10, -9, 10, 9, 22), upper: link(80), fore: link(65), shaft: cylinder(5, 46), cap: cylinder(12, 8), wristShaft: cylinder(5, 30), wristCap: cylinder(10, 8), coupler: cylinder(5, 12), flange: cylinder(11, 6), gripper: box(0, -7, 14, 7, 12), jaw: box(0, -3, 22, 3, 4) };
}
const add = (p: P3, d: P3, amount: number): P3 => [p[0] + d[0] * amount, p[1] + d[1] * amount, p[2] + d[2] * amount];
/** A visual articulated assembly. This fixture makes no kinematics, collision, or dynamics claim. */
export function buildRobot(pose: RobotPose = 'home'): RobotFixture {
  const s = shapes ??= makeShapes(), parts: RobotPart[] = [];
  const place = (name: string, brep: Brep, offset: P3, matrix = identity) => parts.push({ name, brep: transformBrep(brep, { matrix, offset }) });
  const angles: Record<RobotPose, [number, number]> = { home: [72, -8], reach: [35, 12], folded: [108, 18] };
  const [upperDegrees, foreDegrees] = angles[pose];
  const frame = (degrees: number) => {
    const a = degrees * Math.PI / 180, c = Math.cos(a), t = Math.sin(a);
    return { direction: [c, 0, t] as P3, matrix: [c, -t, 0, 0, 0, -1, t, c, 0] as BrepAffine['matrix'], flange: [0, -t, c, 1, 0, 0, 0, c, t] as BrepAffine['matrix'] };
  };
  const upper = frame(upperDegrees), fore = frame(foreDegrees), shoulder: P3 = [0, 0, 47], elbow = add(shoulder, upper.direction, 80), wrist = add(elbow, fore.direction, 65);
  place('base', s.base, [0, 0, 0]); place('pedestal', s.pedestal, [0, 0, 8]); place('column', s.column, [0, 0, 25]);
  const jointMatrix: BrepAffine['matrix'] = [1, 0, 0, 0, 0, 1, 0, -1, 0];
  for (const [name, center] of [['shoulder', shoulder], ['elbow', elbow]] as const) {
    place(`${name}-shaft`, s.shaft, [center[0], -23, center[2]], jointMatrix);
    place(`${name}-cap-near`, s.cap, [center[0], -23, center[2]], jointMatrix);
    place(`${name}-cap-far`, s.cap, [center[0], 15, center[2]], jointMatrix);
  }
  for (const [side, y] of [['near', -9], ['far', 15]] as const) place(`upper-${side}`, s.upper, [shoulder[0], y, shoulder[2]], upper.matrix);
  for (const [side, y] of [['near', -1], ['far', 7]] as const) place(`forearm-${side}`, s.fore, [elbow[0], y, elbow[2]], fore.matrix);
  place('wrist-shaft', s.wristShaft, [wrist[0], -15, wrist[2]], jointMatrix);
  place('wrist-cap-near', s.wristCap, [wrist[0], -15, wrist[2]], jointMatrix);
  place('wrist-cap-far', s.wristCap, [wrist[0], 7, wrist[2]], jointMatrix);
  place('wrist-coupler', s.coupler, wrist, fore.flange);
  place('tool-flange', s.flange, add(wrist, fore.direction, 12), fore.flange);
  const hand = add(wrist, fore.direction, 18); place('gripper', s.gripper, [hand[0], 6, hand[2]], fore.matrix);
  const fingers = add(wrist, fore.direction, 32);
  place('jaw-near', s.jaw, [fingers[0], -2, fingers[2]], fore.matrix);
  place('jaw-far', s.jaw, [fingers[0], 6, fingers[2]], fore.matrix);
  return { pose, parts, breps: parts.map(p => p.brep), prefixes: parts.map(p => `${p.name}/`) };
}

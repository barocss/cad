import { checkBrep, evaluateCadPart, threadSolid, transformBrep, type BearingRow, type Brep, type BrepAffine, type CadPartFeature, type PlacedSpurGear, type PlacedSpurGearPairCheck, type Point, type SpurGearReport, type SpurGearSpec } from '@barocss/cad';
import { bearingEnvelope, checkPlacedSpurGears, spurGear } from '@barocss/cad-parts';
import type { ProjectionCamera, ProjectionItem, SceneFillSelection } from '../src/index.js';
import { buildMixedRobot, type MixedRobotFixture } from './robot-mixed-fixture.js';

export interface ReducerGearProof { id: string; spec: SpurGearSpec; placement: PlacedSpurGear; report: SpurGearReport; centerWorld: Point; axisWorld: Point }
export interface ReducerBoltProof { id: string; role: string; centerNative: Point; centerWorld: Point; diameter: number; pitch: number; length: number; across: number; generator: 'threadSolid'; form: 'faceted'; around: 12; along: 2 }
export interface ReducerRobotFixture {
  items: ProjectionItem[]; camera: ProjectionCamera; fills: SceneFillSelection[]; zoomItemIds: string[];
  metadata: {
    base: MixedRobotFixture['metadata']; retainedBaseItemIds: string[]; removedBaseItemIds: string[];
    counts: { total: number; breps: number; surfaces: number; meshes: number; gears: 2; bolts: number; bearings: 2 };
    frame: { origin: Point; matrix: BrepAffine['matrix']; longitudinal: Point; across: Point; axial: Point; convention: string };
    gearPair: { placements: [PlacedSpurGear, PlacedSpurGear]; check: PlacedSpurGearPairCheck; ratio: 2; centerDistance: 15; generator: 'spurGear/checkPlacedSpurGears' };
    gears: ReducerGearProof[]; bolts: ReducerBoltProof[]; bearings: { id: string; row: BearingRow; centerWorld: Point }[];
    housing: { id: string; inspectionFrameId: string; opening: { min: [number, number]; max: [number, number]; frontNative: number; floorNative: number }; windowProbePoints: Point[] };
    jaws: { opening: number; axisWorld: Point; carriageCentersWorld: Point[]; rodCentersNative: Point[] };
    components: { id: string; role: string; sourceFamily: string; valid: boolean; closed: boolean; genus: number[] }[];
    notes: string[];
  };
}
const identity: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
function solid(features: CadPartFeature[]): Brep {
  const result = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  if (result.outputs.length !== 1) throw new Error('A reducer component must produce one native solid.');
  return result.outputs[0].brep;
}
function rectangle(id: string, min: [number, number], max: [number, number], from: number, height: number, holes: { center: [number, number]; radius: number; axis?: 'x' | 'y' | 'z' }[] = []): Brep {
  const features: CadPartFeature[] = [{ id: `${id}_s`, kind: 'sketch', profile: 'rectangle', min, max }, { id, kind: 'extrude', sketch: `${id}_s`, from, height }];
  let target = id;
  holes.forEach((hole, i) => { const next = `${id}_h${i}`; features.push({ id: next, kind: 'hole', target, ...hole }); target = next; });
  return solid(features);
}
function ring(id: string, radius: number, bore: number, from: number, height: number): Brep {
  const features: CadPartFeature[] = [{ id: `${id}_s`, kind: 'sketch', profile: 'circle', center: [0, 0], radius }, { id, kind: 'extrude', sketch: `${id}_s`, from, height }];
  if (bore) features.push({ id: `${id}_bore`, kind: 'hole', target: id, center: [0, 0], radius: bore });
  return solid(features);
}
const rimCenters: [number, number][] = [[1.5, -13.5], [1.5, 13.5], [44.5, -13.5], [44.5, 13.5]];
const rodDepths = [7.5, 10.5];
function housing(): Brep {
  const features: CadPartFeature[] = [
    { id: 'case_s', kind: 'sketch', profile: 'rectangle', min: [0, -15], max: [46, 15] },
    { id: 'case_blank', kind: 'extrude', sketch: 'case_s', height: 13 },
    { id: 'case_open', kind: 'rectangular-relief', target: 'case_blank', min: [3, -12], max: [43, 12], depth: 10, mode: 'engrave' },
  ];
  let target = 'case_open';
  const hole = (id: string, center: [number, number], radius: number, axis?: 'x' | 'y' | 'z') => { features.push({ id, kind: 'hole', target, center, radius, axis }); target = id; };
  hole('drive_bearing_seat', [10, 0], 3.5); hole('output_bearing_seat', [25, 0], 4);
  rimCenters.forEach((center, i) => hole(`case_bolt${i}`, center, .9));
  rodDepths.forEach((depth, i) => hole(`case_guide${i}`, [40, depth], .9, 'y'));
  for (const [index, span] of [[4.5, 11.5], [-11.5, -4.5]].entries()) {
    const sketch = `jaw_slot_s${index}`, tool = `jaw_slot_t${index}`, cut = `jaw_slot${index}`;
    features.push({ id: sketch, kind: 'sketch', profile: 'rectangle', min: [42.8, span[0]], max: [47, span[1]] },
      { id: tool, kind: 'extrude', sketch, from: 5.5, height: 7 }, { id: cut, kind: 'difference', target, tool }); target = cut;
  }
  return solid(features);
}
function inspectionFrame(): Brep {
  const features: CadPartFeature[] = [
    { id: 'bezel_s', kind: 'sketch', profile: 'rectangle', min: [0, -15], max: [46, 15] },
    { id: 'bezel', kind: 'extrude', sketch: 'bezel_s', from: 13, height: 1.5 },
    { id: 'window_s', kind: 'sketch', profile: 'rectangle', min: [3, -12], max: [43, 12] },
    { id: 'window_tool', kind: 'extrude', sketch: 'window_s', from: 12, height: 4 },
    { id: 'open_bezel', kind: 'difference', target: 'bezel', tool: 'window_tool' },
  ];
  let target = 'open_bezel';
  rimCenters.forEach((center, i) => { const id = `bezel_bolt${i}`; features.push({ id, kind: 'hole', target, center, radius: .9 }); target = id; });
  return solid(features);
}

/** A posed inspection assembly. It makes no load, motion, fit-class or manufacturing certification. */
export function buildReducerRobot(): ReducerRobotFixture {
  const base = buildMixedRobot(), removedBaseItemIds = ['jaw-near', 'jaw-far'];
  const items = base.items.filter(item => !removedBaseItemIds.includes(item.id)), retainedBaseItemIds = items.map(item => item.id);
  const c35 = Math.cos(35 * Math.PI / 180), s35 = Math.sin(35 * Math.PI / 180), c = Math.cos(12 * Math.PI / 180), s = Math.sin(12 * Math.PI / 180);
  const longitudinal: Point = [c, 0, s], across: Point = [-s, 0, c], axial: Point = [0, -1, 0];
  // Native XY is the gear/inspection plane. Native +Z points toward the open front.
  const origin: Point = [80 * c35 + (65 + 32) * c, 5, 47 + 80 * s35 + (65 + 32) * s];
  const matrix: BrepAffine['matrix'] = [c, -s, 0, 0, 0, -1, s, c, 0];
  const world = (point: Point): Point => [origin[0] + c * point[0] - s * point[1], origin[1] - point[2], origin[2] + s * point[0] + c * point[1]];
  const components: ReducerRobotFixture['metadata']['components'] = [], zoomItemIds = ['subd-gripper-housing', 'tool-flange'];
  const add = (id: string, brep: Brep, role: string, offset: Point = [0, 0, 0], rotation: BrepAffine['matrix'] = identity) => {
    const local = transformBrep(brep, { matrix: rotation, offset }), placed = transformBrep(local, { matrix, offset: origin });
    const check = checkBrep(placed);
    if (!check.valid || placed.shells.some(shell => !shell.closed)) throw new Error(`${id}: invalid native component: ${check.issues.join('; ')}`);
    items.push({ id, kind: 'brep', brep: placed }); zoomItemIds.push(id);
    components.push({ id, role, sourceFamily: placed.source.family, valid: check.valid, closed: placed.shells.every(shell => shell.closed), genus: check.topology.map(body => body.genus) });
  };
  add('reducer-housing', housing(), 'Native blind pocket, bearing seats, guide bores and two actual jaw exit slots');
  add('reducer-inspection-frame', inspectionFrame(), 'Removable front bezel with a real through-window, not a transparent cover');
  const driveSpec: SpurGearSpec = { module: .5, teeth: 20, faceWidth: 4, boreDiameter: 3, toothThicknessReduction: .02, rootPolicy: 'generated' };
  const drivenSpec: SpurGearSpec = { ...driveSpec, teeth: 40, boreDiameter: 4 };
  const placements: [PlacedSpurGear, PlacedSpurGear] = [
    { spec: driveSpec, center: [10, 0], from: 9, rotation: 0 },
    { spec: drivenSpec, center: [25, 0], from: 9, rotation: Math.PI - Math.PI / 40 },
  ];
  const pair = checkPlacedSpurGears(placements[0], placements[1], { mode: 'verdict', samples: 32 });
  if (pair.sweep.interference || pair.relativePhase !== 0 || Math.abs(pair.centerDistance - 15) > 1e-10) throw new Error('The reducer nominal gear placement is not compatible.');
  const gears: ReducerGearProof[] = [];
  for (const [i, id] of ['reducer-drive-gear', 'reducer-driven-gear'].entries()) {
    const placement = placements[i], generated = spurGear(placement.spec, { id }), co = Math.cos(placement.rotation), si = Math.sin(placement.rotation);
    add(id, generated.brep, 'Actual generated-root involute spur gear', [placement.center[0], placement.center[1], placement.from], [co, -si, 0, si, co, 0, 0, 0, 1]);
    gears.push({ id, spec: placement.spec, placement, report: generated.report, centerWorld: world([placement.center[0], placement.center[1], placement.from + 2]), axisWorld: axial });
  }
  const bearings: ReducerRobotFixture['metadata']['bearings'] = [];
  for (const [index, x] of [10, 25].entries()) {
    const row: BearingRow = { id: `illustrative-bearing${index}`, bore: index ? 4 : 3, outside: index ? 8 : 7, width: 3, chamfer: 0, estimate: true };
    const id = `reducer-bearing${index}`;
    add(id, bearingEnvelope(row, id), 'Estimated bearing envelope seated in the actual backplate bore', [x, 0, 0]);
    bearings.push({ id, row, centerWorld: world([x, 0, 1.5]) });
    add(`reducer-shaft${index}`, ring(`shaft${index}`, row.bore / 2, index ? .85 : .7, 0, index ? 14.5 : 13), 'Bored shaft through its bearing and gear', [x, 0, 0]);
  }
  const guideAxis: BrepAffine['matrix'] = [1, 0, 0, 0, 0, 1, 0, -1, 0];
  rodDepths.forEach((depth, i) => add(`gripper-guide-rod${i}`, ring(`guide${i}`, .8, 0, 0, 30), 'Guide rod through case support bores and both sliding jaw carriages', [40, -15, depth], guideAxis));
  for (const [index, sign] of [1, -1].entries()) {
    const z = sign * 8, min = Math.min(sign * 6, sign * 10), max = Math.max(sign * 6, sign * 10);
    add(`gripper-carriage${index}`, rectangle(`carriage${index}`, [36.5, min], [42.5, max], 6, 6, [
      ...rodDepths.map(depth => ({ center: [40, depth] as [number, number], radius: .9, axis: 'y' as const })), { center: [38, z], radius: .65 },
    ]), 'Sliding carriage with actual guide-rod and link-pivot bores');
    add(`gripper-finger${index}`, rectangle(`finger${index}`, [42.5, min], [65, max], 6, 6), 'Parallel finger attached to its sliding carriage');
    const padMin = sign > 0 ? 4 : -6, padMax = sign > 0 ? 6 : -4;
    add(`gripper-pad${index}`, rectangle(`pad${index}`, [58, padMin], [65, padMax], 6.5, 5), 'Opposed inner gripping pad; nominal opening8mm');
    add(`gripper-pivot-spacer${index}`, ring(`spacer${index}`, 1.5, .65, 12, 2.5), 'Physical spacer from carriage front to crank-link plane', [38, z, 0]);
    const start: [number, number] = [25 + sign * 3.8, 0], end: [number, number] = [38, z], angle = Math.atan2(end[1] - start[1], end[0] - start[0]), length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    const co = Math.cos(angle), si = Math.sin(angle);
    add(`gripper-crank-link${index}`, rectangle(`link${index}`, [-1.5, -1.5], [length + 1.5, 1.5], 0, 1.1, [{ center: [0, 0], radius: .65 }, { center: [length, 0], radius: .65 }]),
      'Posed crank link between an eccentric output-hub pin and a sliding carriage', [start[0], start[1], 14.5], [co, -si, 0, si, co, 0, 0, 0, 1]);
  }
  const hub = solid([{ id: 'hub_s', kind: 'sketch', profile: 'circle', center: [25, 0], radius: 5 }, { id: 'hub', kind: 'extrude', sketch: 'hub_s', from: 13, height: 1.5 },
    { id: 'hub_bore', kind: 'hole', target: 'hub', center: [25, 0], radius: 2 }, { id: 'hub_pin0', kind: 'hole', target: 'hub_bore', center: [28.8, 0], radius: .65 }, { id: 'hub_pin1', kind: 'hole', target: 'hub_pin0', center: [21.2, 0], radius: .65 }]);
  add('reducer-output-crank', hub, 'Bored output crank hub with two opposed real pin holes');
  add('reducer-drive-washer', ring('drive_washer', 2.3, .7, 13, .6), 'Drive-gear retaining washer', [10, 0, 0]);
  add('reducer-output-washer', ring('output_washer', 2.6, .85, 14.5, .6), 'Output-crank retaining washer', [25, 0, 0]);
  const bolts: ReducerBoltProof[] = [];
  const bolt = (id: string, center: Point, diameter: number, pitch: number, length: number, acrossFlat: number, role: string) => {
    add(id, threadSolid({ id, diameter, pitch, length, center: [center[0], center[1]], seat: center[2], hex: { across: acrossFlat, height: 1.1 }, form: 'faceted', around: 12, along: 2 }), role);
    bolts.push({ id, role, centerNative: center, centerWorld: world(center), diameter, pitch, length, across: acrossFlat, generator: 'threadSolid', form: 'faceted', around: 12, along: 2 });
  };
  rimCenters.forEach((center, i) => bolt(`reducer-frame-bolt${i}`, [center[0], center[1], 14.5], 1.6, .35, 4, 2.8, 'Front inspection-bezel fastener in a matching case/bezel hole; tap detail omitted'));
  bolt('reducer-drive-bolt', [10, 0, 13.6], 1.2, .25, 3, 2.2, 'Drive washer/shaft retaining fastener');
  bolt('reducer-output-bolt', [25, 0, 15.1], 1.6, .35, 4, 2.8, 'Output crank/shaft retaining fastener');
  for (const [index, sign] of [1, -1].entries()) {
    bolt(`gripper-crank-bolt${index}`, [25 + sign * 3.8, 0, 15.6], 1.2, .25, 2.6, 2.2, 'Crank-link eccentric pivot fastener');
    bolt(`gripper-carriage-bolt${index}`, [38, sign * 8, 15.6], 1.2, .25, 6.6, 2.2, 'Carriage/link pivot fastener through the spacer');
  }
  const counts = { total: items.length, breps: items.filter(item => item.kind === 'brep').length, surfaces: items.filter(item => item.kind === 'surface').length, meshes: items.filter(item => item.kind === 'mesh').length, gears: 2 as const, bolts: bolts.length, bearings: 2 as const };
  return { items, camera: base.camera, fills: [{ item: 'reducer-housing', color: '#dbeafe' }, { item: 'reducer-drive-gear', color: '#fed7aa' }], zoomItemIds,
    metadata: { base: base.metadata, retainedBaseItemIds, removedBaseItemIds, counts,
      frame: { origin, matrix, longitudinal, across, axial, convention: 'nativeX=longitudinal; nativeY=jaw travel in worldXZ; nativeZ=minus worldY; coordinates inmm' },
      gearPair: { placements, check: pair, ratio: 2, centerDistance: 15, generator: 'spurGear/checkPlacedSpurGears' }, gears, bolts, bearings,
      housing: { id: 'reducer-housing', inspectionFrameId: 'reducer-inspection-frame', opening: { min: [3, -12], max: [43, 12], frontNative: 14.5, floorNative: 3 }, windowProbePoints: [world([10, 0, 14.5]), world([25, 0, 14.5]), world([18, 8, 14.5])] },
      jaws: { opening: 8, axisWorld: across, carriageCentersWorld: [world([39.5, 8, 9]), world([39.5, -8, 9])], rodCentersNative: rodDepths.map(depth => [40, 0, depth]) }, components,
      notes: ['Static inspection fixture, not a motion, load, collision, bearing-life or manufacturing certification.',
        'The actual20/40-tooth generated-root native spur gears have module0.5mm,15mm centers,4mm face overlap and nominal2:1 reduction; the kernel placed-pair check is retained.',
        'The front has an actual open inspection window. No transparent material, hidden-line cheat, raster gear decal or x-ray view is used.',
        'Bearing sizes are estimated envelopes with square corners: the small corner chamfers are deliberately omitted from this fixture geometry. Bolts are real closed3D threadSolid outputs at a coarse faceted display LOD; mating taps and fit classes are omitted.',
        'Both sliding fingers have native guide bores and actual case exit slots. Opposed crank links are shown at one pose; their full stroke and collision clearance are not certified.',
        'Original arm, hollow cable tubes, SubD transition, trimmed guard and indexed elbow cover remain unchanged; only the two old simple jaws are replaced.',
        'Only reducer-housing and reducer-drive-gear are colored. Camera and hidden-line setting remain unchanged.'] } };
}

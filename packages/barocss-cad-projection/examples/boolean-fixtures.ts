import {
  booleanAnalytic, booleanPolyhedra, brepMassProperties, checkBrep, evaluateCadPart, facetBrepFromTriangles, facetBoolean, transformBrep,
  type Brep, type CadPartFeature, type Point,
} from '@barocss/cad';
import type { ProjectionCamera, ProjectionFillSelection } from '../src/index.js';

export const booleanCaseIds = ['planar-union', 'planar-difference', 'planar-intersect', 'analytic-difference', 'analytic-union', 'analytic-intersect', 'facet-difference', 'facet-union', 'facet-intersect'] as const;
export type BooleanCaseId = typeof booleanCaseIds[number];
type BooleanOperation = 'union' | 'difference' | 'intersection';
type Group = 'planar' | 'analytic' | 'facet';
export interface BooleanCase {
  id: BooleanCaseId; group: Group; operation: BooleanOperation; brep: Brep; camera: ProjectionCamera; fillSelections: ProjectionFillSelection[];
  metadata: {
    route: { api: 'evaluateCadPart' | 'booleanAnalytic' | 'facetBoolean'; authoredKind?: 'union' | 'difference' | 'intersect'; representation?: string };
    references: { file: string; line: number; note: string }[];
    features?: CadPartFeature[]; inputBreps: Brep[]; inputUnchanged: boolean;
    expectedVolume: number; volumeFormula: string; volumeTolerance: number; actualVolume: number; massMethod: string;
    expectedTopology: { bodies: 1; shells: 1; genus: 0 | 1 }; actualCheck: ReturnType<typeof checkBrep>;
    sourceFamily: string; faceKinds: { facets: number; parametric: number };
    pointProbes: { point: Point; inside: boolean; note: string }[];
    approximationNotes: string[]; notes: string[];
  };
}
const camera = (): ProjectionCamera => ({ position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
const document = (features: CadPartFeature[]) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
const native = (features: CadPartFeature[]) => {
  const outputs = evaluateCadPart(document(features)).outputs;
  if (outputs.length !== 1) throw new Error('The native input must produce exactly one solid.');
  return outputs[0].brep;
};
function box(min: Point, max: Point, id: string): Brep {
  return native([{ id: `${id}s`, kind: 'sketch', profile: 'rectangle', min: [min[0], min[1]], max: [max[0], max[1]] }, { id, kind: 'extrude', sketch: `${id}s`, from: min[2], height: max[2] - min[2] }]);
}
/** Same cyclic rigid transform as the native analytic-boolean test constructor. */
function cylinder(axis: 'x' | 'z', center: readonly [number, number], radius: number, from: number, to: number, id: string): Brep {
  const brep = native([{ id: `${id}s`, kind: 'sketch', profile: 'circle', center: [...center], radius }, { id, kind: 'extrude', sketch: `${id}s`, height: to - from, from }]);
  return axis === 'z' ? brep : transformBrep(brep, { matrix: [0, 0, 1, 1, 0, 0, 0, 1, 0] });
}
/** The admitted facet test's real outward 4×4 quad grid on each cube face. */
function facetCube(): Brep {
  const positions: number[] = [], indices: number[] = [], keys = new Map<string, number>(), n = 4, size = 20;
  const vertex = (p: number[]) => { const key = p.join(','); let index = keys.get(key); if (index === undefined) { index = positions.length / 3; keys.set(key, index); positions.push(...p); } return index; };
  const faces = [[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, 0], [1, 0, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]];
  for (const [origin, u, v] of faces) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const point = (a: number, b: number) => vertex([0, 1, 2].map(k => size * (origin[k] + u[k] * a / n + v[k] * b / n)));
    const a = point(i, j), b = point(i + 1, j), c = point(i + 1, j + 1), d = point(i, j + 1); indices.push(a, b, c, a, c, d);
  }
  return facetBrepFromTriangles(positions, indices, { id: 'm' });
}
function cornerSphere(): Brep {
  return native([{ id: 'ss', kind: 'sketch', profile: 'loop', segments: [{ kind: 'line', start: [0, -6] }, { kind: 'arc', start: [0, 6], center: [0, 0], direction: 'cw' }], plane: { origin: [20, 20, 20], normal: [0, -1, 0], xAxis: [1, 0, 0] } }, { id: 'sp', kind: 'revolve', sketch: 'ss', axis: { origin: [0, 0], direction: 'y' }, angle: 360 }]);
}
export function planarBooleanFeatures(kind: 'union' | 'difference' | 'intersect'): CadPartFeature[] {
  return [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }, { id: 'a', kind: 'extrude', sketch: 's', height: 30 }, { id: 'r', kind: 'rotate', target: 'a', axis: 'x', angle: 90 }, { id: 't', kind: 'sketch', profile: 'rectangle', min: [-5, -40], max: [15, 5] }, { id: 'b', kind: 'extrude', sketch: 't', height: 5 }, { id: 'result', kind, target: 'b', tool: 'r' }];
}

/** Nine specific native Boolean cases, not a guarantee for arbitrary feature combinations. */
export function buildBooleanCase(id: BooleanCaseId): BooleanCase {
  if (!(booleanCaseIds as readonly string[]).includes(id)) throw new Error(`Unknown Boolean case ${String(id)}.`);
  const group = id.split('-')[0] as Group, suffix = id.split('-')[1], operation: BooleanOperation = suffix === 'intersect' ? 'intersection' : suffix as BooleanOperation;
  let brep: Brep, inputBreps: Brep[], features: CadPartFeature[] | undefined, route: BooleanCase['metadata']['route'];
  let expectedVolume: number, volumeFormula: string, referenceLine: number, pointProbes: BooleanCase['metadata']['pointProbes'];
  let inputBefore: string, featuresUnchanged = true;
  if (group === 'planar') {
    const authoredKind = suffix as 'union' | 'difference' | 'intersect'; features = planarBooleanFeatures(authoredKind);
    const featuresBefore = JSON.stringify(features), inputs = evaluateCadPart(document(features.slice(0, -1))).outputs;
    inputBreps = ['b', 'r'].map(name => { const output = inputs.find(output => output.id === name); if (!output) throw new Error(`Missing planar input ${name}.`); return output.brep; });
    inputBefore = JSON.stringify(inputBreps);
    const output = evaluateCadPart(document(features)).outputs;
    featuresUnchanged = JSON.stringify(features) === featuresBefore;
    if (output.length !== 1) throw new Error(`${id} must produce one nonempty output.`);
    brep = output[0].brep; route = { api: 'evaluateCadPart', authoredKind, representation: output[0].representation };
    expectedVolume = operation === 'union' ? 6000 : operation === 'difference' ? 3000 : 1500;
    volumeFormula = operation === 'union' ? '4500+3000-1500' : operation === 'difference' ? '4500-1500' : '10*30*5'; referenceLine = 23;
    pointProbes = operation === 'difference' ? [{ point: [5, -15, 2], inside: false, note: 'Through opening' }, { point: [-2, -15, 2], inside: true, note: 'Surrounding stock' }]
      : [{ point: [5, -15, 2], inside: true, note: 'Overlap interior' }, { point: [30, 0, 0], inside: false, note: 'Outside both inputs' }];
  } else {
    if (group === 'analytic') {
      inputBreps = operation === 'intersection' ? [cylinder('z', [0, 0], 10, 0, 20, 'k'), box([-20, -3, 5], [20, 3, 9], 'bar')]
        : [box([0, 0, 0], [20, 20, 10], 'stock'), cylinder('x', [10, operation === 'union' ? 10 : 5], 3, operation === 'union' ? -5 : -1, operation === 'union' ? 25 : 21, 'pin')];
      route = { api: 'booleanAnalytic' }; referenceLine = operation === 'difference' ? 36 : operation === 'union' ? 38 : 39;
      expectedVolume = operation === 'difference' ? 4000 - 180 * Math.PI : operation === 'union' ? 4000 + 180 * Math.PI : 8 * (3 * Math.sqrt(91) + 100 * Math.asin(.3));
      volumeFormula = operation === 'difference' ? '4000-20*pi*3^2' : operation === 'union' ? '4000+30*pi*3^2-20*pi*3^2/2' : '8*(3*sqrt(91)+100*asin(.3))';
      pointProbes = operation === 'difference' ? [{ point: [10, 10, 5], inside: false, note: 'Bore center' }, { point: [10, 2, 5], inside: true, note: 'Stock away from bore' }]
        : operation === 'union' ? [{ point: [-2, 10, 10], inside: true, note: 'Exposed pin beyond stock' }, { point: [-2, 2, 10], inside: false, note: 'Outside pin and stock' }]
          : [{ point: [0, 0, 7], inside: true, note: 'Cylinder strip interior' }, { point: [15, 0, 7], inside: false, note: 'Bar beyond cylinder wall' }];
    } else {
      inputBreps = [facetCube(), operation === 'intersection' ? cornerSphere() : cylinder('z', [10, 10], 3, operation === 'union' ? 15 : -5, 25, 'c')];
      route = { api: 'facetBoolean' }; referenceLine = operation === 'difference' ? 25 : operation === 'union' ? 27 : 31;
      expectedVolume = operation === 'difference' ? 8000 - 180 * Math.PI : operation === 'union' ? 8000 + 45 * Math.PI : 36 * Math.PI;
      volumeFormula = operation === 'difference' ? '8000-20*pi*3^2' : operation === 'union' ? '8000+5*pi*3^2' : '(4*pi*6^3/3)/8';
      pointProbes = operation === 'difference' ? [{ point: [10, 10, 10], inside: false, note: 'Through bore center' }, { point: [2, 10, 10], inside: true, note: 'Cube stock' }]
        : operation === 'union' ? [{ point: [10, 10, 23], inside: true, note: 'Exposed boss' }, { point: [2, 2, 23], inside: false, note: 'Above stock outside boss' }]
          : [{ point: [18, 18, 18], inside: true, note: 'Sphere octant interior' }, { point: [10, 10, 10], inside: false, note: 'Cube outside corner sphere' }];
    }
    inputBefore = JSON.stringify(inputBreps);
    brep = group === 'analytic' ? booleanAnalytic(inputBreps[0], inputBreps[1], operation, { id }) : facetBoolean(inputBreps[0], inputBreps[1], operation, { id });
  }
  const inputUnchanged = featuresUnchanged && JSON.stringify(inputBreps) === inputBefore;
  if (!inputUnchanged) throw new Error(`${id}: native Boolean mutated its inputs.`);
  const actualCheck = checkBrep(brep), genus = operation === 'difference' ? 1 : 0;
  if (!actualCheck.valid || brep.bodies.length !== 1 || brep.shells.length !== 1 || !brep.shells[0].closed || brep.bodies[0].kind !== 'solid' || actualCheck.topology.length !== 1 || actualCheck.topology[0].genus !== genus) throw new Error(`${id}: actual native topology differs from its oracle: ${actualCheck.issues.join('; ')}`);
  const mass = brepMassProperties(brep, 1), volumeTolerance = group === 'planar' ? 1e-7 : group === 'facet' ? expectedVolume * 1e-9 : expectedVolume * 2e-4;
  if (!(mass.volume > 0) || Math.abs(mass.volume - expectedVolume) > volumeTolerance) throw new Error(`${id}: native volume ${mass.volume} differs from ${expectedVolume}.`);
  const approximationNotes = group === 'facet' ? ['Facet/exact Boolean cut rims can be polylines on exact tool faces with a chord-based tolerance; they are not promised to be exact SVG conics.', 'The admitted facet cube uses a real 4 by 4 quad grid per face; the sphere and cylinders are actual native generators.']
    : group === 'analytic' ? ['The analytic engine keeps supported exact surfaces and recognized conic edges; trimmed-face mass and projected silhouettes may use numerical integration or sampling.'] : ['The authored nonupright planar pair uses the existing planar Boolean dispatch; no sampled display body replaces the native result.'];
  return { id, group, operation, brep, camera: camera(), fillSelections: [{ bodyIndex: 0, color: operation === 'union' ? '#dbeafe' : operation === 'difference' ? '#fed7aa' : '#dcfce7' }], metadata: {
    route, references: [{ file: `packages/barocss-cad/test/${group === 'planar' ? 'part-model' : group === 'analytic' ? 'analytic-boolean' : 'facet-boolean'}.test.mjs`, line: referenceLine, note: group === 'planar' && operation !== 'union' ? 'New operation on the existing admitted rotated-box union inputs; independent volume and topology oracle.' : 'Existing admitted native operation and inputs.' }],
    ...(features ? { features } : {}), inputBreps, inputUnchanged, expectedVolume, volumeFormula, volumeTolerance, actualVolume: mass.volume, massMethod: mass.method,
    expectedTopology: { bodies: 1, shells: 1, genus }, actualCheck, sourceFamily: brep.source.family,
    faceKinds: { facets: brep.faces.filter(face => face.surface.kind === 'facets').length, parametric: brep.faces.filter(face => face.surface.kind === 'surface').length }, pointProbes, approximationNotes,
    notes: ['These nine admitted cases do not establish every Boolean parameter range, representation, or feature sequence.', 'For the authored route, input B-reps are independent prefix-evaluation reference bodies; the operation arguments are the checked unchanged authored features.', 'Whole-body color is an optional selection of the actual Boolean result, not a claim about changed-face provenance.', 'The camera is unchanged; hidden-line display is disabled by the runner.'],
  } };
}

export const booleanSemanticCaseIds = ['disjoint-union', 'disjoint-difference', 'disjoint-intersect', 'empty-union', 'empty-difference', 'empty-target-difference', 'empty-intersect', 'full-removal', 'multi-body-difference', 'native-empty-intersection', 'polyhedral-edge-refusal', 'facet-open-refusal', 'facet-budget-refusal'] as const;
export type BooleanSemanticCaseId = typeof booleanSemanticCaseIds[number];
export interface BooleanSemanticCase {
  id: BooleanSemanticCaseId; api: 'evaluateCadPart' | 'booleanPolyhedra' | 'facetBoolean'; camera: ProjectionCamera;
  expected: { outcome: 'empty' | 'solid' | 'refusal'; volume?: number; bodies?: number; category?: string; messagePattern?: string };
  outputs: Brep[]; expectedOutputCount: number; actualVolume: number; actualBodies: number; error?: { category: string; message: string }; features?: CadPartFeature[];
}
function authoredBox(id: string, min: Point, max: Point): CadPartFeature[] {
  return [{ id: `${id}s`, kind: 'sketch', profile: 'rectangle', min: [min[0], min[1]], max: [max[0], max[1]] }, { id, kind: 'extrude', sketch: `${id}s`, from: min[2], height: max[2] - min[2] }];
}
/** Empty results and refusals remain explicit; no nonempty display body is substituted. */
export function evaluateBooleanSemanticCase(id: BooleanSemanticCaseId): BooleanSemanticCase {
  if (!(booleanSemanticCaseIds as readonly string[]).includes(id)) throw new Error(`Unknown Boolean semantic case ${String(id)}.`);
  let api: BooleanSemanticCase['api'] = 'evaluateCadPart', features: CadPartFeature[] | undefined, run: () => Brep[], expected: BooleanSemanticCase['expected'];
  if (id.startsWith('disjoint-')) {
    const kind = id.slice('disjoint-'.length) as 'union' | 'difference' | 'intersect';
    features = [...authoredBox('a', [0, 0, 0], [2, 2, 2]), ...authoredBox('b', [10, 10, 0], [11, 11, 1]), { id: 'result', kind, target: 'a', tool: 'b' }];
    expected = kind === 'intersect' ? { outcome: 'empty', volume: 0, bodies: 0 } : { outcome: 'solid', volume: kind === 'union' ? 9 : 8, bodies: kind === 'union' ? 2 : 1 };
  } else if (id.startsWith('empty-')) {
    const kind = id === 'empty-union' ? 'union' : id === 'empty-intersect' ? 'intersect' : 'difference', emptyTarget = id === 'empty-target-difference';
    features = [...authoredBox('a', [0, 0, 0], [2, 2, 2]), ...authoredBox('b', [10, 10, 0], [11, 11, 1]), { id: 'none', kind: 'intersect', target: 'a', tool: 'b' }, ...authoredBox('c', [0, 0, 0], [3, 1, 1]), { id: 'result', kind, target: emptyTarget ? 'none' : 'c', tool: emptyTarget ? 'c' : 'none' }];
    expected = emptyTarget || kind === 'intersect' ? { outcome: 'empty', volume: 0, bodies: 0 } : { outcome: 'solid', volume: 3, bodies: 1 };
  } else if (id === 'full-removal') {
    features = [...authoredBox('a', [0, 0, 0], [20, 10, 5]), ...authoredBox('b', [-1, -1, -1], [21, 11, 6]), { id: 'result', kind: 'difference', target: 'a', tool: 'b' }];
    expected = { outcome: 'empty', volume: 0, bodies: 0 };
  } else if (id === 'multi-body-difference') {
    features = [...authoredBox('a', [0, 0, 0], [30, 10, 5]), ...authoredBox('b', [10, -5, -1], [20, 15, 6]), { id: 'result', kind: 'difference', target: 'a', tool: 'b' }];
    expected = { outcome: 'solid', volume: 1000, bodies: 2 };
  } else if (id === 'native-empty-intersection') {
    api = 'booleanPolyhedra'; expected = { outcome: 'empty', volume: 0, bodies: 0 };
    run = () => [booleanPolyhedra(box([0, 0, 0], [2, 2, 2], 'a'), box([10, 10, 0], [11, 11, 1], 'b'), 'intersection')];
  } else if (id === 'polyhedral-edge-refusal') {
    api = 'booleanPolyhedra'; expected = { outcome: 'refusal', category: 'TOPOLOGY', messagePattern: 'not a manifold solid' };
    run = () => [booleanPolyhedra(box([0, 0, 0], [10, 10, 10], 'a'), box([10, 10, 0], [20, 20, 10], 'b'), 'union')];
  } else if (id === 'facet-open-refusal') {
    api = 'facetBoolean'; expected = { outcome: 'refusal', category: 'GEOMETRY', messagePattern: 'open \\(a sheet\\)' };
    run = () => [facetBoolean(facetBrepFromTriangles([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 5, 5, 4], [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4], { id: 'p', open: true }), cylinder('z', [5, 5], 1, -5, 25, 'tool'), 'difference', { id })];
  } else {
    api = 'facetBoolean'; expected = { outcome: 'refusal', category: 'CAPABILITY', messagePattern: 'more than the 1 ' };
    run = () => [facetBoolean(facetCube(), cylinder('z', [10, 10], 3, -5, 25, 'tool'), 'difference', { id, nearTriangles: 1 })];
  }
  if (features) { const authored = features; run = () => evaluateCadPart(document(authored)).outputs.map(output => output.brep); }
  let outputs: Brep[] = [], error: BooleanSemanticCase['error'];
  try { outputs = run!(); } catch (caught) {
    if (!(caught instanceof Error)) throw caught;
    const nativeError = caught as Error & { code?: string; details?: { category?: string } };
    error = { category: nativeError.details?.category ?? nativeError.code ?? caught.name, message: caught.message };
  }
  if (expected.outcome === 'refusal') {
    if (!error || error.category !== expected.category || !new RegExp(expected.messagePattern!).test(error.message)) throw new Error(`${id}: native refusal does not match its expected category and reason: ${JSON.stringify(error)}.`);
  } else if (error) throw new Error(`${id}: unexpected native refusal ${error.category}: ${error.message}`);
  const actualBodies = outputs.reduce((count, brep) => count + brep.bodies.length, 0);
  const expectedOutputCount = expected.outcome === 'refusal' || (api === 'evaluateCadPart' && expected.outcome === 'empty') ? 0 : 1;
  if (outputs.length !== expectedOutputCount) throw new Error(`${id}: actual output count differs from its semantic oracle.`);
  const actualVolume = outputs.reduce((sum, brep) => sum + (brep.bodies.length ? brepMassProperties(brep, 1).volume : 0), 0);
  for (const brep of outputs) if (brep.bodies.length && (!checkBrep(brep).valid || brep.shells.some(shell => !shell.closed))) throw new Error(`${id}: native output is invalid or open.`);
  if (expected.outcome !== 'refusal' && (actualBodies !== expected.bodies || Math.abs(actualVolume - expected.volume!) > 1e-7)) throw new Error(`${id}: actual native body count or volume differs from its semantic oracle.`);
  return { id, api, camera: camera(), expected, outputs, expectedOutputCount, actualVolume, actualBodies, ...(error ? { error } : {}), ...(features ? { features } : {}) };
}

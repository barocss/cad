import {
  brepMassProperties, checkBrep, curveDomain, evaluateCadPart, evaluateCurve, faceGeometry,
  type Brep, type BrepFace, type CadPartFeature, type Point,
} from '@barocss/cad';
import type { ProjectionCamera } from '../src/index.js';
import { chainFeatures } from './chain-fixtures.js';

export const repeatedLoftCaseIds = ['loft-rotate-linear-pattern'] as const;
export type RepeatedLoftCaseId = typeof repeatedLoftCaseIds[number];
interface VertexMap { beforeId: string; id: string; before: Point; actual: Point; expected: Point }
interface FaceMap { beforeId: string; id: string; beforeName: string; name: string; normal: Point; center: Point; vertices: string[] }
interface EdgeMap { beforeId: string; id: string; beforeName: string; name: string; reversed: boolean; samples: { actual: Point; expected: Point }[] }
export interface RepeatedLoftCopy {
  index: number; body: string; offset: Point; volume: number; massMethod: string; check: ReturnType<typeof checkBrep>;
  bounds: { min: Point; max: Point }; vertices: VertexMap[]; faces: FaceMap[]; edges: EdgeMap[];
}
export interface RepeatedLoftFixture {
  id: RepeatedLoftCaseId; brep: Brep; features: CadPartFeature[]; camera: ProjectionCamera;
  metadata: {
    route: { api: 'evaluateCadPart'; authoredKinds: readonly ['loft', 'rotate', 'linear-pattern']; finalKind: 'linear-pattern'; outputId: string; representation: string; sourceFamily: string };
    checks: ReturnType<typeof checkBrep>; volume: { source: number; expected: 5600; actual: number; method: string };
    bounds: { min: Point; max: Point; expectedMin: Point; expectedMax: Point }; copies: RepeatedLoftCopy[];
    selectedFaces: (FaceMap & { body: string; copy: number; expectedCenter: Point })[];
    sourceBrep: Brep; profile: NonNullable<ReturnType<typeof evaluateCadPart>['profile']>;
    inputUnchanged: boolean; invalidControls: { id: string; category: 'INPUT' | 'PARAMETER'; message: string; inputUnchanged: boolean }[];
    identity: { faceIdsChanged: number; edgeIdsChanged: number; vertexIdsChanged: number; rule: string }; notes: string[];
  };
}
const doc = (features: CadPartFeature[]) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
export function repeatedLoftFeatures(): CadPartFeature[] {
  return [...chainFeatures('loft-rotate'), { id: 'repeat', kind: 'linear-pattern', target: 'r', axis: 'x', spacing: 30, count: 2 }];
}
export function repeatedLoftInvalidCases(): { id: string; features: CadPartFeature[]; category: 'INPUT' | 'PARAMETER'; messagePattern: string }[] {
  return [
    { id: 'zero-count', features: repeatedLoftFeatures().map(f => f.kind === 'linear-pattern' ? { ...f, count: 0 } : f), category: 'INPUT', messagePattern: 'count must be an integer from 1 to 512' },
    { id: 'excess-count', features: repeatedLoftFeatures().map(f => f.kind === 'linear-pattern' ? { ...f, count: 513 } : f), category: 'INPUT', messagePattern: 'count must be an integer from 1 to 512' },
    { id: 'zero-spacing', features: repeatedLoftFeatures().map(f => f.kind === 'linear-pattern' ? { ...f, spacing: 0 } : f), category: 'PARAMETER', messagePattern: 'spacing must not be zero' },
  ];
}
const errorOf = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const shifted = (p: Point, x: number): Point => [p[0] + x, p[1], p[2]];
function require(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`Repeated loft: ${message}`); }
function bounds(brep: Brep): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  for (const vertex of brep.vertices) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], vertex.point[k]); max[k] = Math.max(max[k], vertex.point[k]); }
  return { min, max };
}
/** Read-only partition of the actual output topology, used for material checks only. */
function bodyPart(brep: Brep, id: string): Brep {
  const body = brep.bodies.find(body => body.id === id); require(body, 'missing actual body');
  const shells = brep.shells.filter(shell => body.shells.includes(shell.id)), faceIds = new Set(shells.flatMap(shell => shell.faces)), faces = brep.faces.filter(face => faceIds.has(face.id));
  const loopIds = new Set(faces.flatMap(face => face.loops)), loops = brep.loops.filter(loop => loopIds.has(loop.id)), useIds = new Set(loops.flatMap(loop => loop.coedges)), coedges = brep.coedges.filter(use => useIds.has(use.id));
  const edgeIds = new Set(coedges.map(use => use.edge)), edges = brep.edges.filter(edge => edgeIds.has(edge.id)), vertexIds = new Set(edges.flatMap(edge => edge.vertices)), vertices = brep.vertices.filter(vertex => vertexIds.has(vertex.id));
  return { ...brep, bodies: [body], shells, faces, loops, coedges, edges, vertices };
}
function faceVertices(brep: Brep, face: BrepFace): string[] {
  return [...new Set(face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).flatMap(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!.vertices))];
}
function invalidControls(): RepeatedLoftFixture['metadata']['invalidControls'] {
  return repeatedLoftInvalidCases().map(control => {
    const before = JSON.stringify(control.features); let caught: unknown;
    try { evaluateCadPart(doc(control.features)); } catch (error) { caught = error; }
    require(caught instanceof Error, `${control.id} must refuse natively`);
    const error = caught as Error & { code?: string; details?: { category?: string } }, category = error.details?.category ?? error.code;
    require(category === control.category && new RegExp(control.messagePattern).test(error.message), `${control.id} has an unexpected native refusal`);
    require(JSON.stringify(control.features) === before, `${control.id} mutated its input`);
    return { id: control.id, category: control.category, message: error.message, inputUnchanged: true };
  });
}

/** One admitted native pattern of the committed loft/rotation chain. No display copies replace it. */
export function buildRepeatedLoft(): RepeatedLoftFixture {
  const features = repeatedLoftFeatures(), featureBefore = JSON.stringify(features), prefix = evaluateCadPart(doc(features.slice(0, -1))), snapshot = evaluateCadPart(doc(features), undefined, { profile: true });
  require(prefix.outputs.length === 1 && snapshot.outputs.length === 1, 'expected one source output and one actual patterned output');
  const sourceBrep = prefix.outputs[0].brep, sourceBefore = JSON.stringify(sourceBrep), output = snapshot.outputs[0], brep = output.brep, checks = checkBrep(brep), mass = brepMassProperties(brep, 1), sourceMass = brepMassProperties(sourceBrep, 1);
  require(checks.valid && brep.bodies.length === 2 && brep.shells.length === 2 && brep.bodies.every(body => body.kind === 'solid') && brep.shells.every(shell => shell.closed) && checks.topology.every(body => body.genus === 0), 'expected two valid closed genus-0 solids');
  require(Number.isFinite(mass.volume) && Math.abs(mass.volume - 5600) <= 1e-8 && Math.abs(sourceMass.volume - 2800) <= 1e-8, 'native material differs from two exact square-frustum volumes');
  require(output.representation === 'planar' && brep.source.family === 'polyhedral-boolean', 'the actual admitted pattern route changed');
  const parts = brep.bodies.map(body => bodyPart(brep, body.id)).sort((a, b) => bounds(a).min[0] - bounds(b).min[0]);
  const copies: RepeatedLoftCopy[] = parts.map((part, index) => {
    const x = 30 * index, check = checkBrep(part), partMass = brepMassProperties(part, 1);
    require(check.valid && check.topology.length === 1 && check.topology[0].genus === 0 && Math.abs(partMass.volume - 2800) <= 1e-8, 'an actual component has invalid topology or volume');
    require(part.vertices.length === sourceBrep.vertices.length && part.edges.length === sourceBrep.edges.length && part.faces.length === sourceBrep.faces.length, 'the pattern changed the disjoint copy incidence counts');
    const vertices = sourceBrep.vertices.map(vertex => {
      const expected = shifted(vertex.point, x), matches = part.vertices.filter(candidate => errorOf(candidate.point, expected) <= 1e-9);
      require(matches.length === 1, 'an actual native copy vertex is missing or ambiguous');
      return { beforeId: vertex.id, id: matches[0].id, before: vertex.point, expected, actual: matches[0].point };
    });
    const mapped = new Map(vertices.map(vertex => [vertex.beforeId, vertex.id]));
    const faces = sourceBrep.faces.map(before => {
      const ids = faceVertices(sourceBrep, before).map(id => mapped.get(id)!), matches = part.faces.filter(face => { const actual = faceVertices(part, face); return actual.length === ids.length && actual.every(id => ids.includes(id)); });
      require(matches.length === 1, 'an actual translated face polygon is missing or ambiguous');
      const face = matches[0], a = faceGeometry(before), b = faceGeometry(face);
      require(a.kind === 'plane' && b.kind === 'plane', 'the repeated loft must retain its actual planar faces');
      require(errorOf(a.n, b.n) <= 1e-9 && Math.abs((b.o[0] - a.o[0] - x) * a.n[0] + (b.o[1] - a.o[1]) * a.n[1] + (b.o[2] - a.o[2]) * a.n[2]) <= 1e-9, 'an actual face plane or outward normal changed');
      require(before.name && face.name === `${before.name}${index ? `@${index}` : ''}`, 'native face naming differs from the inspected affine rename rule');
      const center: Point = [0, 0, 0]; for (const id of ids) { const p = part.vertices.find(vertex => vertex.id === id)!.point; for (let k = 0; k < 3; k++) center[k] += p[k] / ids.length; }
      return { beforeId: before.id, id: face.id, beforeName: before.name, name: face.name, normal: b.n, center, vertices: ids };
    });
    const edges = sourceBrep.edges.map(before => {
      const ids = before.vertices.map(id => mapped.get(id)!), matches = part.edges.filter(edge => edge.vertices.every(id => ids.includes(id)));
      require(matches.length === 1, 'an actual translated edge is missing or ambiguous');
      const edge = matches[0], reversed = edge.vertices[0] !== ids[0], A = curveDomain(before.curve), B = curveDomain(edge.curve);
      const samples = [0, .25, .5, .75, 1].map(u => {
        const expected = shifted(evaluateCurve(before.curve, A[0] + (A[1] - A[0]) * u), x), actual = evaluateCurve(edge.curve, B[0] + (B[1] - B[0]) * (reversed ? 1 - u : u));
        require(errorOf(actual, expected) <= 1e-9, 'the actual edge curve differs from the translated source'); return { actual, expected };
      });
      const owners = part.coedges.filter(use => use.edge === edge.id).map(use => part.faces.find(face => face.loops.includes(use.loop))!.name!);
      const nativeName = [...new Set(owners)].sort().join('|'); require(edge.name === nativeName, 'the Boolean edge name does not match its actual incident faces');
      return { beforeId: before.id, id: edge.id, beforeName: before.name ?? '', name: edge.name!, reversed, samples };
    });
    const actualBounds = bounds(part), expectedMin = shifted([-10, -7, -9], x), expectedMax = shifted([10, 5, 11], x);
    require(errorOf(actualBounds.min, expectedMin) <= 1e-9 && errorOf(actualBounds.max, expectedMax) <= 1e-9, 'a repeated body has incorrect bounds');
    return { index, body: part.bodies[0].id, offset: [x, 0, 0], volume: partMass.volume, massMethod: partMass.method, check, bounds: actualBounds, vertices, faces, edges };
  });
  const selectedFaces = copies.map(copy => {
    const selected = copy.faces.filter(face => face.beforeName === 'L.top'); require(selected.length === 1, 'the actual top selector is missing or ambiguous');
    const expectedCenter: Point = [30 * copy.index, -7, 1]; require(errorOf(selected[0].center, expectedCenter) <= 1e-9 && errorOf(selected[0].normal, [0, -1, 0]) <= 1e-9, 'the selected native top plane differs from its camera-visible oracle');
    return { ...selected[0], body: copy.body, copy: copy.index, expectedCenter };
  });
  const actualBounds = bounds(brep), expectedMin: Point = [-10, -7, -9], expectedMax: Point = [40, 5, 11];
  require(errorOf(actualBounds.min, expectedMin) <= 1e-9 && errorOf(actualBounds.max, expectedMax) <= 1e-9, 'total native bounds differ from the repeated-frustum oracle');
  const inputUnchanged = JSON.stringify(features) === featureBefore && JSON.stringify(sourceBrep) === sourceBefore;
  require(inputUnchanged, 'native evaluation mutated its source inputs');
  require(snapshot.profile?.repeat.calls.booleans === 1 && snapshot.profile.repeat.calls.planarBooleans === 1, 'the actual pattern did not use the admitted native planar union dispatch');
  return { id: 'loft-rotate-linear-pattern', brep, features, camera: { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] }, metadata: {
    route: { api: 'evaluateCadPart', authoredKinds: ['loft', 'rotate', 'linear-pattern'], finalKind: 'linear-pattern', outputId: output.id, representation: output.representation, sourceFamily: brep.source.family },
    checks, volume: { source: sourceMass.volume, expected: 5600, actual: mass.volume, method: mass.method }, bounds: { ...actualBounds, expectedMin, expectedMax }, copies, selectedFaces, sourceBrep, profile: snapshot.profile,
    inputUnchanged, invalidControls: invalidControls(), identity: { faceIdsChanged: copies[0].faces.filter(face => face.id !== face.beforeId).length, edgeIdsChanged: copies[0].edges.filter(edge => edge.id !== edge.beforeId).length, vertexIdsChanged: copies[0].vertices.filter(vertex => vertex.id !== vertex.beforeId).length, rule: 'The native Boolean rebuilds topology IDs. Face names follow the inspected affine suffix; edge names are rebuilt from actual incident face names. Each source-to-output identity is observed and checked geometrically.' },
    notes: ['The result comes from the actual authored loft, rotate and linear-pattern dispatcher. No display clone or substitute mesh is projected.', 'The two actual native solids are disjoint and each has volume 2800 mm^3 and genus 0.', 'This one spacing/count/axis/chain is qualified. Other repetition combinations are not implied.', 'Per-body read-only topology partitions are used only for proof; projection receives the original complete native result.'],
  } };
}

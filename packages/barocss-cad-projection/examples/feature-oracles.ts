import { brepMassProperties, checkBrep, faceGeometry, type Brep, type BrepFace, type CadPartDocument, type CadPartSnapshot, type Point } from '@barocss/cad';
import type { FeatureCaseId } from './feature-inputs.js';

export interface FeatureSnapshotCapture {
  snapshot: CadPartSnapshot;
  authoredInputBefore?: string;
  previousInputBefore?: { document: string; breps: readonly string[] };
}
export type FeatureStage = FeatureSnapshotCapture;
export type FeatureStageMap = ReadonlyMap<string, FeatureSnapshotCapture>;
export interface FeatureGeometryProof {
  id: FeatureCaseId;
  volume: { expected: number; actual: number; tolerance: number; method: string };
  topology: ReturnType<typeof checkBrep>;
  bounds: { expectedMin: Point; expectedMax: Point; min: Point; max: Point };
  geometry: Record<string, unknown>;
  identity: { policy: string; sourceStage: string; faces: { name: string; beforeId: string | null; id: string; idPreserved: boolean; sameSurfaceObject: boolean }[]; nativeFaceNames: string[]; nativeEdgeNames: string[] };
  operandImmutability: { authoredInputUnchanged: true; stages: { feature: string; previousFeature: string; nativeOutputs: number; documentUnchanged: true; brepsUnchanged: true }[] };
}
const EPS = 1e-8;
function require(value: unknown, detail: string): asserts value { if (!value) throw new Error(`Feature geometry: ${detail}`); }
const pointError = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function close(actual: number, expected: number, detail: string, tolerance = EPS): void { require(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${detail}: ${actual} differs from ${expected}`); }
function bounds(brep: Brep): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  for (const vertex of brep.vertices) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], vertex.point[i]); max[i] = Math.max(max[i], vertex.point[i]); }
  return { min, max };
}
function corners(brep: Brep, expected: readonly Point[], exactCount = true): void {
  if (exactCount) require(brep.vertices.length === expected.length, 'native vertex count differs from the independent corner set');
  for (const point of expected) require(brep.vertices.some(vertex => pointError(vertex.point, point) <= EPS), `missing native corner ${point}`);
}
function boxCorners(min: Point, max: Point): Point[] {
  const result: Point[] = []; for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) result.push([x, y, z]); return result;
}
function faceVertices(brep: Brep, face: BrepFace): Point[] {
  const ids = new Set(face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).flatMap(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!.vertices));
  return [...ids].map(id => brep.vertices.find(vertex => vertex.id === id)!.point);
}
function named(brep: Brep, name: string): BrepFace {
  const faces = brep.faces.filter(face => face.name === name); require(faces.length === 1, `native face ${name} is missing or ambiguous`); return faces[0];
}
function planar(face: BrepFace) { const geometry = faceGeometry(face); require(geometry.kind === 'plane', `native face ${face.name} is not planar`); return geometry; }
function output(stages: FeatureStageMap, id: string): Brep {
  const stage = stages.get(id); require(stage, `missing actual prefix ${id}`); require(stage.snapshot.outputs.length === 1, `prefix ${id} does not have exactly one native output`); return stage.snapshot.outputs[0].brep;
}
function immutable(input: CadPartDocument, stages: FeatureStageMap, final: CadPartSnapshot): FeatureGeometryProof['operandImmutability'] {
  require(stages.size === input.features.length, 'every authored prefix must have a captured native snapshot');
  const first = stages.get(input.features[0].id); require(first?.authoredInputBefore === JSON.stringify(input), 'the actual authored input changed during evaluation');
  const result: FeatureGeometryProof['operandImmutability']['stages'] = [];
  for (let i = 0; i < input.features.length; i++) {
    const feature = input.features[i], stage = stages.get(feature.id); require(stage, `missing captured stage ${feature.id}`);
    require(stage.snapshot.document.features.map(feature => feature.id).join('|') === input.features.slice(0, i + 1).map(feature => feature.id).join('|'), 'a snapshot does not represent its actual authored prefix');
    if (!i) continue;
    const previousId = input.features[i - 1].id, previous = stages.get(previousId)!.snapshot, before = stage.previousInputBefore;
    require(before && before.document === JSON.stringify(previous.document), `stage ${feature.id} mutated the actual previous document`);
    const actual = previous.outputs.map(output => JSON.stringify(output.brep));
    require(before.breps.length === actual.length && actual.every((bytes, k) => bytes === before.breps[k]), `stage ${feature.id} mutated an actual cached native operand`);
    result.push({ feature: feature.id, previousFeature: previousId, nativeOutputs: actual.length, documentUnchanged: true, brepsUnchanged: true });
  }
  require(stages.get(input.features.at(-1)!.id)!.snapshot === final, 'the final argument is not the actual final cached stage');
  return { authoredInputUnchanged: true, stages: result };
}
function boxEditIdentity(before: Brep, after: Brep, changed: string): void {
  const bytes = (value: unknown) => JSON.stringify(value);
  require(bytes(before.bodies) === bytes(after.bodies) && bytes(before.shells) === bytes(after.shells) && bytes(before.loops) === bytes(after.loops), 'box edit changed body/shell/loop identity');
  require(bytes(before.vertices.map(v => v.id)) === bytes(after.vertices.map(v => v.id)), 'box edit changed native vertex IDs');
  require(bytes(before.edges.map(e => [e.id, e.name, e.vertices, e.curve.id])) === bytes(after.edges.map(e => [e.id, e.name, e.vertices, e.curve.id])), 'box edit changed native edge/curve identity');
  const uses = (brep: Brep) => brep.coedges.map(({ pcurve, ...use }) => [use, pcurve?.id]);
  require(bytes(uses(before)) === bytes(uses(after)), 'box edit changed native coedge/pcurve identity');
  require(bytes(before.faces.map(f => [f.id, f.name, f.loops, f.surface.id])) === bytes(after.faces.map(f => [f.id, f.name, f.loops, f.surface.id])), 'box edit changed native face/support IDs');
  for (const face of after.faces) if (face.name !== changed) {
    const old = planar(before.faces.find(f => f.id === face.id)!), actual = planar(face);
    require(pointError(old.n, actual.n) <= EPS && Math.abs(dot(actual.n, [actual.o[0] - old.o[0], actual.o[1] - old.o[1], actual.o[2] - old.o[2]])) <= EPS, 'box edit changed an unselected support plane');
  }
}
function rectangularOpenings(brep: Brep, countY: number): Record<string, unknown> {
  const allCorners = boxCorners([0, 0, 0], [60, countY === 1 ? 30 : 40, 10]), cells: { min: Point; max: Point; wallFaces: string[] }[] = [];
  for (let j = 0; j < countY; j++) for (let i = 0; i < 3; i++) {
    const min: Point = [8 + 16 * i, 8 + 16 * j, 0], max: Point = [12 + 16 * i, 12 + 16 * j, 10], wanted = boxCorners(min, max), suffix = !i && !j ? '' : countY === 1 ? `@${i}` : `@${i},${j}`, walls: string[] = [];
    allCorners.push(...wanted);
    const directions = new Set<string>();
    for (let k = 0; k < 4; k++) {
      const face = named(brep, `tool.side${k}${suffix}`), g = planar(face), vertices = faceVertices(brep, face);
      require(vertices.length === 4 && vertices.every(p => wanted.some(q => pointError(p, q) <= EPS)), 'a cut wall has the wrong actual rectangle');
      const center: Point = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 5];
      close(dot(g.n, [center[0] - g.o[0], center[1] - g.o[1], center[2] - g.o[2]]), 2, 'the actual cut-wall normal must point into the opening');
      require(Math.abs(g.n[2]) <= EPS && (Math.abs(Math.abs(g.n[0]) - 1) <= EPS || Math.abs(Math.abs(g.n[1]) - 1) <= EPS), 'cut wall is not axis-aligned');
      directions.add(g.n.map(value => Math.round(value)).join(',')); walls.push(face.id);
    }
    require(directions.size === 4, 'opening needs four distinct native side planes');
    for (const z of [0, 10]) {
      const caps = brep.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'plane' && Math.abs(Math.abs(g.n[2]) - 1) <= EPS && Math.abs(g.o[2] - z) <= EPS; });
      require(caps.length === 1, 'expected one native cap with true through-opening loops');
      const cap = caps[0], wantedXY = wanted.filter(p => p[2] === z);
      const matching = cap.loops.filter(id => {
        const loop = brep.loops.find(loop => loop.id === id)!; if (loop.kind !== 'inner') return false;
        const points = faceVertices(brep, { ...cap, loops: [id] }); return points.length === 4 && points.every(p => wantedXY.some(q => pointError(p, q) <= EPS));
      });
      require(matching.length === 1, 'an actual cap is missing its rectangular through-opening');
    }
    cells.push({ min, max, wallFaces: walls });
  }
  corners(brep, allCorners);
  return { openings: cells, actualCorners: allCorners.length, grid: [3, countY] };
}

/** Independent material, support and identity checks for these eight literal native inputs. */
export function verifyFeatureGeometry(id: FeatureCaseId, input: CadPartDocument, stages: FeatureStageMap, final: CadPartSnapshot): FeatureGeometryProof {
  const operandImmutability = immutable(input, stages, final);
  require(final.outputs.length === 1, 'expected one actual final native output');
  const out = final.outputs[0], brep = out.brep, topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  const expectedVolume = id === 'mirror' ? 525 : id === 'scale' ? 4000 : id === 'linear-pattern-touching' ? 600 - 6 * Math.PI : id === 'linear-feature-pattern' ? 17520 : id === 'rectangular-feature-pattern' ? 23040 : id === 'offset-face' ? 7000 : id === 'replace-face' ? 11850 : 12000;
  const genus = id === 'linear-pattern-touching' || id === 'linear-feature-pattern' ? 3 : id === 'rectangular-feature-pattern' ? 6 : 0;
  require(topology.valid, topology.issues.join('; ')); require(brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && brep.shells.length === 1 && brep.shells[0].closed && topology.topology[0].genus === genus, 'actual closed-solid topology differs from its independent oracle');
  close(mass.volume, expectedVolume, 'actual native volume', 1e-7);
  require(brep.faces.every(f => !!f.name) && new Set(brep.faces.map(f => f.name)).size === brep.faces.length && brep.edges.every(e => !!e.name) && new Set(brep.edges.map(e => e.name)).size === brep.edges.length, 'native persistent face/edge names must be present and unique');
  let expectedMin: Point = [0, 0, 0], expectedMax: Point, sourceStage: string, policy = 'Record actual native IDs/names after the operation; no blanket retention claim.';
  const geometry: Record<string, unknown> = {};
  if (id === 'mirror') {
    sourceStage = 'a'; expectedMin = [-10, 0, 0]; expectedMax = [10, 10, 3];
    const polygon = [[-10, 0], [10, 0], [10, 5], [5, 10], [-5, 10], [-10, 5]];
    const wanted: Point[] = []; for (const z of [0, 3]) for (const [x, y] of polygon) wanted.push([x, y, z]); corners(brep, wanted, false);
    for (const vertex of brep.vertices) {
      const [x, y, z] = vertex.point; require((Math.abs(z) <= EPS || Math.abs(z - 3) <= EPS) && y >= -EPS && y <= 10 + EPS && Math.abs(x) <= 10 + EPS && Math.abs(x) + y <= 15 + EPS, 'mirror native vertex is outside the joined reflected polygon');
    }
    require(brep.faces.some(f => f.name?.includes('@m')), 'actual retained reflected faces have no native @m ownership');
    require(final.profile?.m.calls.booleans === 1, 'mirror did not run the actual native keep/union operation');
    geometry.polygon = polygon; geometry.shoelaceArea = 175; geometry.reflectedFaceNames = brep.faces.filter(f => f.name?.includes('@m')).map(f => f.name);
  } else if (id === 'scale') {
    sourceStage = 't'; const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const transform = ([x, y, z]: Point): Point => [c * (2 * x + 1) - s * (2 * y + 2), s * (2 * x + 1) + c * (2 * y + 2), 2 * z + 3];
    const wanted = boxCorners([0, 0, 0], [10, 10, 5]).map(transform); corners(brep, wanted);
    expectedMin = [Infinity, Infinity, Infinity]; expectedMax = [-Infinity, -Infinity, -Infinity];
    for (const p of wanted) for (let k = 0; k < 3; k++) { expectedMin[k] = Math.min(expectedMin[k], p[k]); expectedMax[k] = Math.max(expectedMax[k], p[k]); }
    const centroid = transform([5, 5, 2.5]); require(pointError(mass.centroid, centroid) <= EPS, 'scale/translation/rotation centroid is wrong');
    geometry.corners = wanted; geometry.centroid = centroid; geometry.transform = 'Rz(30deg)*(2*p+[1,2,3])';
    geometry.placementEvidence = 'Actual transformed native corners, not a fictional placement counter.';
  } else if (id === 'linear-pattern-touching') {
    sourceStage = 'h'; expectedMax = [30, 10, 2];
    const walls = brep.faces.flatMap(face => { const g = faceGeometry(face); return g.kind === 'cylinder' ? [{ face, geometry: g }] : []; });
    const holes = [5, 15, 25].map(x => {
      const own = walls.filter(wall => Math.abs(wall.geometry.c[0] - x) <= EPS && Math.abs(wall.geometry.c[1] - 5) <= EPS);
      require(own.length > 0, 'one of the three actual native bores is missing');
      for (const { face, geometry: g } of own) { close(g.r, 1, 'native bore radius'); close(Math.abs(g.a[2]), 1, 'native bore axis'); require(g.out === -1, 'the cylinder is not an inward bore wall'); const points = faceVertices(brep, face); require(points.some(p => Math.abs(p[2]) <= EPS) && points.some(p => Math.abs(p[2] - 2) <= EPS), 'a native bore wall does not span both caps'); }
      return { center: [x, 5], radius: 1, faces: own.map(wall => ({ id: wall.face.id, name: wall.face.name })) };
    });
    require(walls.every(wall => [5, 15, 25].some(x => Math.abs(wall.geometry.c[0] - x) <= EPS && Math.abs(wall.geometry.c[1] - 5) <= EPS)), 'unexpected cylindrical walls appeared');
    for (const face of brep.faces) { const g = faceGeometry(face); if (g.kind === 'plane' && Math.abs(Math.abs(g.n[2]) - 1) <= EPS) require(face.loops.filter(id => brep.loops.find(loop => loop.id === id)!.kind === 'inner').length === 3, 'both caps need three actual through-bore loops'); }
    geometry.bores = holes; geometry.nativePatternCalls = final.profile?.p.calls;
  } else if (id === 'linear-feature-pattern' || id === 'rectangular-feature-pattern') {
    sourceStage = 'seed'; const countY = id === 'linear-feature-pattern' ? 1 : 2; expectedMax = [60, countY === 1 ? 30 : 40, 10]; Object.assign(geometry, rectangularOpenings(brep, countY));
    require(final.profile?.repeat.calls.booleans === (countY === 1 ? 2 : 5), 'native feature pattern did not perform the actual additional cuts');
    geometry.nativePatternCalls = final.profile?.repeat.calls;
  } else if (id === 'offset-face' || id === 'replace-face') {
    sourceStage = 'b'; const before = output(stages, sourceStage), changed = id === 'offset-face' ? 'b.top' : 'b.side1';
    boxEditIdentity(before, brep, changed); policy = 'Native rectangular face edit retains all topology, curve and pcurve IDs; geometry is checked separately.';
    require(JSON.stringify(topology.counts) === JSON.stringify({ bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 }), 'box edit changed exact incidence counts');
    require(topology.maximumPcurveGap < 1e-9 && topology.maximumEdgeSurfaceGap < 1e-9, 'box edit has a support binding gap');
    for (const old of before.vertices) {
      const actual = brep.vertices.find(v => v.id === old.id); require(actual, 'box edit lost an actual vertex');
      const p = old.point, expected: Point = id === 'offset-face' ? [p[0], p[1], p[2] === 30 ? 35 : p[2]] : [p[0] === 40 ? 37 + p[2] / 2 : p[0], p[1], p[2]];
      require(pointError(actual.point, expected) <= EPS, 'native edited vertex differs from the independent signed-plane oracle');
    }
    const edited = named(brep, changed), g = planar(edited);
    if (id === 'offset-face') { expectedMax = [10, 20, 35]; corners(brep, boxCorners([0, 0, 0], expectedMax)); close(g.o[2], 35, 'signed cap station'); require(pointError(g.n, [0, 0, 1]) <= EPS && pointError(mass.centroid, [5, 10, 17.5]) <= EPS, 'signed offset cap/centroid is wrong'); geometry.signedOffset = { face: changed, from: 30, to: 35, distance: 5, normal: g.n }; }
    else { expectedMax = [42, 30, 10]; const wanted: Point[] = []; for (const y of [0, 30]) for (const [x, z] of [[0, 0], [37, 0], [42, 10], [0, 10]]) wanted.push([x, y, z]); corners(brep, wanted); require(edited.surface.kind === 'surface' && edited.surface.controlPoints.flat().every(p => Math.abs(2 * p[0] - p[2] - 74) <= EPS), 'replacement support is not x=37+z/2'); require(dot(g.n, [1, 0, 0]) > 0, 'replacement outward orientation is wrong'); const centroid: Point = [4687 / 237, 15, 1210 / 237]; require(pointError(mass.centroid, centroid) <= EPS, 'tilted trapezoid centroid is wrong'); geometry.replacement = { face: changed, plane: 'x=37+z/2', centroid, normal: g.n }; }
  } else {
    sourceStage = 'h'; expectedMax = [40, 30, 10]; const before = output(stages, sourceStage);
    close(brepMassProperties(before, 1).volume, 12000 - 90 * Math.PI, 'actual source bore material', 1e-7);
    const walls = before.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'cylinder' && Math.abs(g.r - 3) <= EPS && Math.abs(g.c[0] - 11) <= EPS && Math.abs(g.c[1] - 9) <= EPS; }); require(walls.length === 2 && walls.some(f => f.name === 'h.side0#1'), 'the source is not the actual sole radius-3 bore');
    require(brep.faces.length === 6 && brep.faces.every(face => faceGeometry(face).kind === 'plane' && !face.name?.startsWith('h.')), 'delete-face did not heal the whole sole bore');
    require(brep.bodies === before.bodies && brep.source === before.source, 'bore healing replaced the retained stock ownership');
    for (const face of brep.faces) { const old = before.faces.find(f => f.id === face.id); require(old && face.surface === old.surface, 'bore healing changed a surviving native support object'); }
    for (const key of ['loops', 'coedges', 'edges', 'vertices'] as const) for (const item of brep[key]) require(item === before[key].find(previous => previous.id === item.id), 'bore healing rebuilt a retained native entity');
    corners(brep, boxCorners([0, 0, 0], expectedMax)); require(pointError(mass.centroid, [20, 15, 5]) <= EPS, 'healed-stock centroid is wrong');
    policy = 'Healing one selected cylindrical half removes the whole sole bore; surviving native support/entity objects retain identity.';
    geometry.healedBore = { center: [11, 9], radius: 3, removedWallIds: walls.map(f => f.id), addedVolume: mass.volume - brepMassProperties(before, 1).volume, survivingSupportObjects: brep.faces.length };
  }
  const actualBounds = bounds(brep); require(pointError(actualBounds.min, expectedMin) <= EPS && pointError(actualBounds.max, expectedMax) <= EPS, 'actual native bounds differ from the independent oracle');
  const source = output(stages, sourceStage);
  const faces = brep.faces.map(face => { const old = source.faces.find(f => f.name === face.name); return { name: face.name!, beforeId: old?.id ?? null, id: face.id, idPreserved: old?.id === face.id, sameSurfaceObject: old?.surface === face.surface }; });
  return { id, volume: { expected: expectedVolume, actual: mass.volume, tolerance: 1e-7, method: mass.method }, topology, bounds: { ...actualBounds, expectedMin, expectedMax }, geometry,
    identity: { policy, sourceStage, faces, nativeFaceNames: brep.faces.map(f => f.name!), nativeEdgeNames: brep.edges.map(e => e.name!) }, operandImmutability };
}

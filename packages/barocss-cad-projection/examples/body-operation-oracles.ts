import {
  brepMassProperties, checkBrep, curveDomain, evaluateCurve, faceGeometry,
  type Brep, type BrepFace, type CadPartDocument, type CadPartSnapshot, type Curve, type Point,
} from '@barocss/cad';
import { bodyOperationInput, type BodyOperationCaseId } from './body-operation-inputs.js';

const modelTolerance = 1e-8;
function require(value: unknown, detail: string): asserts value { if (!value) throw new Error(`Body operation geometry: ${detail}`); }
function close(actual: number, expected: number, detail: string, tolerance = modelTolerance): void {
  require(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${detail}: ${actual} differs from ${expected}`);
}
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const slope = Math.tan(Math.PI / 18);
export interface BodyOperationWitness { view: 'camera' | 'front' | 'top' | 'right'; kind: 'outline' | 'material' | 'void'; points: Point[]; note: string }
export interface BodyOperationNativeProof {
  id: BodyOperationCaseId;
  volume: { expected: number; actual: number; tolerance: number; formula: string; method: string };
  centroid: { expected: Point; actual: Point; tolerance: number; formula: string };
  topology: ReturnType<typeof checkBrep>;
  nativeSource: Brep['source'];
  geometry: Record<string, unknown>;
  actualNames: { faces: string[]; edges: string[] };
  witnesses: BodyOperationWitness[];
  notes: string[];
}
interface ExpectedMaterial { volume: number; tolerance: number; formula: string; centroid: Point; centroidFormula: string; genus: 0 | 1; family: string }
function material(id: BodyOperationCaseId): ExpectedMaterial {
  if (id === 'prep-tagged-revolve') return { volume: 2000 * Math.PI, tolerance: 2000 * Math.PI * 1e-9, formula: 'pi*(15^2-5^2)*10', centroid: [0, 5, 0], centroidFormula: 'Axial and rotational symmetry.', genus: 1, family: 'revolve' };
  if (id === 'prep-shell-open-box') return { volume: 7152, tolerance: 7152 * 1e-12, formula: '40*30*20-36*26*18', centroid: [20, 15, (24000 * 10 - 16848 * 11) / 7152], centroidFormula: '(outer box first moment - hollow first moment)/7152', genus: 0, family: 'prismatic-solid' };
  if (id === 'prep-thicken-flat-both') return { volume: 400, tolerance: 1e-6, formula: '20*10*2', centroid: [10, 5, 0], centroidFormula: 'Symmetric 20x10 patch and symmetric thickness [-1,1].', genus: 0, family: 'mesh' };
  require(id === 'prep-draft-one-wall', 'unknown body operation case');
  const volume = 4000 - 1000 * slope;
  return { volume, tolerance: volume * 1e-6, formula: '4000-1000*tan(10deg)', centroid: [10, (40000 - 10000 * slope ** 2 / 3) / volume, (20000 - 20000 * slope / 3) / volume], centroidFormula: 'Subtract the wedge of volume1000*tan10 and centroid[10,10*tan10/3,20/3] from the 20x20x10 box.', genus: 0, family: 'polyhedral-boolean' };
}
function named(brep: Brep, name: string): BrepFace {
  const matches = brep.faces.filter(face => face.name === name); require(matches.length === 1, `native face ${name} is missing or ambiguous`); return matches[0];
}
function loopPoints(brep: Brep, loopId: string): Point[] {
  const loop = brep.loops.find(loop => loop.id === loopId); require(loop, 'missing actual trim loop');
  return loop.coedges.map(id => {
    const use = brep.coedges.find(use => use.id === id); require(use, 'missing actual coedge');
    const edge = brep.edges.find(edge => edge.id === use.edge); require(edge, 'missing actual trim edge');
    require(edge.curve.degree === 1 && edge.curve.controlPoints.length === 2, 'a planar rectangle trim must use actual straight edges');
    const vertex = brep.vertices.find(vertex => vertex.id === edge.vertices[use.sense === 'forward' ? 0 : 1]); require(vertex, 'missing actual trim vertex'); return vertex.point;
  });
}
function plane(face: BrepFace, normal: Point, origin: Point): void {
  const g = faceGeometry(face); require(g.kind === 'plane', `face ${face.name} must have a native plane support`);
  require(distance(g.n, normal) <= modelTolerance, `face ${face.name} has the wrong outward normal`);
  close(dot(g.n, g.o), dot(normal, origin), `face ${face.name} plane offset`);
  if (face.surface.kind === 'surface') for (const point of face.surface.controlPoints.flat()) close(dot(normal, point), dot(normal, origin), 'native plane support pole');
}
function rectangleLoop(brep: Brep, loopId: string, axis: 0 | 1 | 2, station: number, ranges: readonly [readonly [number, number], readonly [number, number]]): void {
  const axes = [0, 1, 2].filter(k => k !== axis), points = loopPoints(brep, loopId);
  require(points.length >= 4, 'a rectangle trim must retain all four corners');
  for (const p of points) {
    close(p[axis], station, 'trim plane station');
    const uv = axes.map(k => p[k]);
    require(uv.every((v, k) => v >= ranges[k][0] - modelTolerance && v <= ranges[k][1] + modelTolerance), 'trim exceeds its independent rectangle');
    require(uv.some((v, k) => Math.abs(v - ranges[k][0]) <= modelTolerance || Math.abs(v - ranges[k][1]) <= modelTolerance), 'trim vertex is inside, rather than on, its rectangle boundary');
  }
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    require(axes.some((axis, k) => ranges[k].some(bound => Math.abs(a[axis] - bound) <= modelTolerance && Math.abs(b[axis] - bound) <= modelTolerance)), 'consecutive trim vertices must follow a true rectangle side');
  }
  const signedArea = points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[axes[0]] * q[axes[1]] - q[axes[0]] * p[axes[1]]; }, 0) / 2;
  const width = ranges[0][1] - ranges[0][0], height = ranges[1][1] - ranges[1][0];
  close(Math.abs(signedArea), width * height, 'actual rectangle trim signed-area magnitude', 2 * (width + height) * modelTolerance);
  for (const u of ranges[0]) for (const v of ranges[1]) require(points.some(p => Math.hypot(p[axes[0]] - u, p[axes[1]] - v) <= modelTolerance), 'rectangle trim loses a true corner');
}
function rectangleFace(brep: Brep, face: BrepFace, normal: Point, axis: 0 | 1 | 2, station: number, ranges: readonly [readonly [number, number], readonly [number, number]]): void {
  const origin: Point = [0, 0, 0]; origin[axis] = station; plane(face, normal, origin);
  require(face.loops.length === 1 && brep.loops.find(loop => loop.id === face.loops[0])?.kind === 'outer', 'an unperforated rectangle must have one actual outer trim');
  rectangleLoop(brep, face.loops[0], axis, station, ranges);
}
function allCorners(brep: Brep, corners: readonly Point[], exact: boolean): void {
  if (exact) require(brep.vertices.length === corners.length, 'native vertex count differs from the independent corner set');
  for (const point of corners) require(brep.vertices.some(vertex => distance(vertex.point, point) <= modelTolerance), `missing actual corner ${point}`);
}
function boxCorners(min: Point, max: Point): Point[] {
  const points: Point[] = []; for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) points.push([x, y, z]); return points;
}
/** Verify every pole and weight of the actual rational quadratic circle spans. */
function circularTrim(curve: Curve, center: Point, radius: number): void {
  const p = curve.controlPoints, w = curve.weights, domain = curveDomain(curve);
  require(curve.degree === 2 && p.length >= 3 && p.length % 2 === 1 && w?.length === p.length, 'expected actual rational quadratic circular trim spans');
  const inner = curve.knots.filter(k => k > domain[0] && k < domain[1]);
  require(inner.length === p.length - 3 && inner.every((k, i) => k === inner[i % 2 ? i - 1 : i + 1]), 'circular trim must use quadratic Bezier span knots');
  for (let i = 0; i < p.length; i += 2) { close(p[i][1], center[1], 'circular trim plane'); close(distance(p[i], center), radius, 'circular trim endpoint radius'); close(w[i], 1, 'circular trim endpoint weight'); }
  for (let i = 0; i + 2 < p.length; i += 2) {
    const a = p[i].map((v, k) => v - center[k]), b = p[i + 2].map((v, k) => v - center[k]), weight = Math.sqrt((1 + dot(a, b) / radius ** 2) / 2);
    require(weight > 0, 'a circular span cannot cover an ambiguous half turn'); close(w[i + 1], weight, 'circular trim middle weight');
    require(distance(p[i + 1], center.map((v, k) => v + (a[k] + b[k]) / (2 * weight ** 2))) <= modelTolerance, 'actual circular trim middle pole differs from its exact carrier');
  }
}

/** Bounded membership witnesses on actual cap trims; not a general containment solver. */
function capContainsXZ(brep: Brep, face: BrepFace, point: readonly [number, number]): boolean {
  const inside = (loopId: string) => {
    const loop = brep.loops.find(loop => loop.id === loopId); require(loop, 'missing actual cap loop');
    const polygon = loop.coedges.flatMap(id => {
      const use = brep.coedges.find(use => use.id === id), edge = use && brep.edges.find(edge => edge.id === use.edge); require(use && edge, 'missing actual cap trim edge');
      const domain = curveDomain(edge.curve), steps = edge.curve.degree === 1 ? 1 : 64;
      return Array.from({ length: steps }, (_, i) => { const f = use.sense === 'forward' ? i / steps : 1 - i / steps; const p = evaluateCurve(edge.curve, domain[0] + f * (domain[1] - domain[0])); return [p[0], p[2]]; });
    });
    let result = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) { const a = polygon[i], b = polygon[j]; if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result; }
    return result;
  };
  return face.loops.some(id => brep.loops.find(loop => loop.id === id)?.kind === 'outer' && inside(id)) && !face.loops.some(id => brep.loops.find(loop => loop.id === id)?.kind === 'inner' && inside(id));
}

/** Geometry-only entry point permits meaningful same-mass native negative controls in tests. */
export function verifyBodyOperationBrep(id: BodyOperationCaseId, brep: Brep): BodyOperationNativeProof {
  const expected = material(id), topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  require(topology.valid, topology.issues.join('; '));
  require(brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && brep.shells.length === 1 && brep.shells[0].closed, 'expected one native closed material-boundary shell');
  require(topology.topology.length === 1 && topology.topology[0].genus === expected.genus, 'native material has the wrong genus');
  close(mass.volume, expected.volume, 'independent volume', expected.tolerance);
  mass.centroid.forEach((v, k) => close(v, expected.centroid[k], 'independent centroid', 1e-6));
  const names = { faces: brep.faces.map(face => face.name ?? ''), edges: brep.edges.map(edge => edge.name ?? edge.id) };
  for (const values of Object.values(names)) require(values.every(Boolean) && new Set(values).size === values.length, 'native face names and edge references must be present and unique');
  const geometry: Record<string, unknown> = {}, witnesses: BodyOperationWitness[] = [];
  if (id === 'prep-tagged-revolve') {
    const families = [...new Set(names.faces.map(name => name.replace(/#\d+$/, '')))].sort();
    require(JSON.stringify(families) === JSON.stringify(['r.side[a]', 'r.side[b]', 'r.side[c]', 'r.side[d]']), 'actual source side-tag families differ from the authored annulus');
    const cylinders = brep.faces.filter(face => ['r.side[b]', 'r.side[d]'].includes((face.name ?? '').replace(/#\d+$/, ''))).map(face => {
      const g = faceGeometry(face); require(g.kind === 'cylinder', 'annular wall needs a native cylinder support');
      const outer = face.name?.startsWith('r.side[d]'); close(g.r, outer ? 15 : 5, 'native annular radius');
      close(Math.abs(g.a[1]), 1, 'native revolution axis'); close(g.c[0], 0, 'revolution axis X'); close(g.c[2], 0, 'revolution axis Z'); close(g.out, outer ? 1 : -1, 'native cylindrical material orientation'); return { face: face.id, name: face.name, ...g };
    });
    for (const face of brep.faces) if (face.name?.startsWith('r.side[a]') || face.name?.startsWith('r.side[c]')) plane(face, [0, face.name.startsWith('r.side[a]') ? -1 : 1, 0], [0, face.name.startsWith('r.side[a]') ? 0 : 10, 0]);
    const circles = [];
    for (const edge of brep.edges) {
      if (edge.curve.degree === 2) {
        const p = edge.curve.controlPoints[0], radius = Math.hypot(p[0], p[2]), y = p[1];
        require(Math.abs(y) <= modelTolerance || Math.abs(y - 10) <= modelTolerance, 'circular trim lies off an actual annular end');
        require(Math.abs(radius - 5) <= modelTolerance || Math.abs(radius - 15) <= modelTolerance, 'circular trim has an incorrect annular radius');
        circularTrim(edge.curve, [0, y, 0], radius); circles.push({ edge: edge.id, radius, y });
      } else require(edge.curve.degree === 1 && edge.curve.controlPoints.length === 2, 'annulus trims must remain actual lines or exact circles');
    }
    for (const y of [0, 10]) for (const radius of [5, 15]) require(circles.some(circle => Math.abs(circle.y - y) <= modelTolerance && Math.abs(circle.radius - radius) <= modelTolerance), 'a true annular rim is missing');
    geometry.sideTagFamilies = families; geometry.cylinders = cylinders; geometry.certifiedCircularTrims = circles;
    geometry.endTrimPolicy = 'The end supports may extend beyond the annulus. Their actual rational circular trims, not untrimmed support poles, bound the material.';
    const capMembership = [];
    for (const y of [0, 10]) {
      const caps = brep.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'plane' && Math.abs(g.o[1] - y) <= modelTolerance; });
      require(!caps.some(face => capContainsXZ(brep, face, [0, 0])), 'the actual split cap union must leave the axis void');
      for (let i = 0; i < 8; i++) for (const radius of [2, 10, 16]) {
        const angle = (i + .5) * Math.PI / 4, p: [number, number] = [radius * Math.cos(angle), radius * Math.sin(angle)], material = caps.some(face => capContainsXZ(brep, face, p));
        require(material === (radius === 10), 'actual split cap trims differ from the annular material'); capMembership.push({ y, radius, angle, material });
      }
    }
    geometry.capMembership = { sampling: '64 native parameter samples per certified circular trim. These fixed probes are at least1mm from the radial boundaries; they are sampled trim witnesses, not a general containment proof.', witnesses: capMembership, axisVoidAtBothEnds: true };
    for (const radius of [5, 15]) witnesses.push({ view: 'front', kind: 'outline', points: Array.from({ length: 16 }, (_, i): Point => [radius * Math.cos((i + .5) * Math.PI / 8), 0, radius * Math.sin((i + .5) * Math.PI / 8)]), note: 'The genuine front annular inner/outer circular trims.' });
    witnesses.push({ view: 'front', kind: 'void', points: [[0, 0, 0]], note: 'The axial ray stays inside the R5 bore and reaches no material.' });
  } else if (id === 'prep-shell-open-box') {
    const specs: [string, Point, 0 | 1 | 2, number, readonly [readonly [number, number], readonly [number, number]]][] = [
      ['e.side0', [0, -1, 0], 1, 0, [[0, 40], [0, 20]]], ['e.side1', [1, 0, 0], 0, 40, [[0, 30], [0, 20]]],
      ['e.side2', [0, 1, 0], 1, 30, [[0, 40], [0, 20]]], ['e.side3', [-1, 0, 0], 0, 0, [[0, 30], [0, 20]]],
      ['e.bottom', [0, 0, -1], 2, 0, [[0, 40], [0, 30]]], ['sh.floor', [0, 0, 1], 2, 2, [[2, 38], [2, 28]]],
      ['sh.in.e.side0', [0, 1, 0], 1, 2, [[2, 38], [2, 20]]], ['sh.in.e.side1', [-1, 0, 0], 0, 38, [[2, 28], [2, 20]]],
      ['sh.in.e.side2', [0, -1, 0], 1, 28, [[2, 38], [2, 20]]], ['sh.in.e.side3', [1, 0, 0], 0, 2, [[2, 28], [2, 20]]],
    ];
    require(brep.faces.length === 11, 'the actual open box must have ten rectangle faces and one trimmed rim');
    for (const [name, normal, axis, station, ranges] of specs) rectangleFace(brep, named(brep, name), normal, axis, station, ranges);
    const rim = named(brep, 'e.top'); plane(rim, [0, 0, 1], [0, 0, 20]); require(rim.loops.length === 2, 'the actual top rim must retain its outer loop and mouth loop');
    const outer = rim.loops.find(id => brep.loops.find(loop => loop.id === id)?.kind === 'outer'), inner = rim.loops.find(id => brep.loops.find(loop => loop.id === id)?.kind === 'inner'); require(outer && inner, 'the top rim has no actual inner opening');
    rectangleLoop(brep, outer, 2, 20, [[0, 40], [0, 30]]); rectangleLoop(brep, inner, 2, 20, [[2, 38], [2, 28]]);
    allCorners(brep, [...boxCorners([0, 0, 0], [40, 30, 20]), ...boxCorners([2, 2, 2], [38, 28, 20])], true);
    geometry.mouth = { rimFace: rim.name, floor: 2, wall: 2, innerX: [2, 38], innerY: [2, 28], topPlaneCenterIsMaterial: false, floorCenterIsMaterial: true, outerLoop: outer, innerLoop: inner };
    witnesses.push({ view: 'top', kind: 'outline', points: [[2, 15, 20], [38, 15, 20], [20, 2, 20], [20, 28, 20]], note: 'The real inner rim, not a drawn opening overlay.' }, { view: 'top', kind: 'material', points: [[20, 15, 2], [1, 1, 20]], note: 'The center ray reaches the real floor; the opening is not a through-hole.' });
  } else if (id === 'prep-thicken-flat-both') {
    require(brep.faces.length === 6, 'this actual flat thickening has six merged plane faces');
    const specs: [Point, 0 | 1 | 2, number, readonly [readonly [number, number], readonly [number, number]]][] = [
      [[1, 0, 0], 0, 20, [[0, 10], [-1, 1]]], [[-1, 0, 0], 0, 0, [[0, 10], [-1, 1]]],
      [[0, 1, 0], 1, 10, [[0, 20], [-1, 1]]], [[0, -1, 0], 1, 0, [[0, 20], [-1, 1]]],
      [[0, 0, 1], 2, 1, [[0, 20], [0, 10]]], [[0, 0, -1], 2, -1, [[0, 20], [0, 10]]],
    ];
    for (const [normal, axis, station, ranges] of specs) {
      const matches = brep.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'plane' && distance(g.n, normal) <= modelTolerance; }); require(matches.length === 1, 'each outward box support must occur once'); rectangleFace(brep, matches[0], normal, axis, station, ranges);
    }
    allCorners(brep, boxCorners([0, 0, -1], [20, 10, 1]), false);
    geometry.actualBoundaryCounts = topology.counts; geometry.boundaryPolicy = 'The actual mesh-derived B-rep has collinear boundary chains. No eight-vertex count or replacement box is assumed.';
    witnesses.push({ view: 'camera', kind: 'outline', points: [[10, 0, 1], [20, 5, 1], [10, 10, 1], [0, 5, 1], [20, 0, 0]], note: 'Exposed actual top boundaries and the front/right thickness edge.' }, { view: 'top', kind: 'material', points: [[10, 5, 1]], note: 'Actual native mesh-derived top cap.' });
  } else {
    const expectedCorners: Point[] = []; for (const x of [0, 20]) for (const z of [0, 10]) for (const y of [slope * z, 20]) expectedCorners.push([x, y, z]); allCorners(brep, expectedCorners, true); require(brep.faces.length === 6, 'the actual drafted box must have six plane faces');
    const specs: [Point, Point][] = [[[1, 0, 0], [20, 0, 0]], [[-1, 0, 0], [0, 0, 0]], [[0, 1, 0], [0, 20, 0]], [[0, 0, -1], [0, 0, 0]], [[0, 0, 1], [0, 0, 10]], [[0, -Math.cos(Math.PI / 18), Math.sin(Math.PI / 18)], [0, 0, 0]]];
    let wall: BrepFace | undefined;
    for (const [normal, origin] of specs) {
      const matches = brep.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'plane' && distance(g.n, normal) <= modelTolerance; }); require(matches.length === 1, 'each independent drafted plane must occur once'); const face = matches[0]; plane(face, normal, origin);
      require(face.loops.length === 1 && brep.loops.find(loop => loop.id === face.loops[0])?.kind === 'outer', 'each drafted plane needs one outer trim');
      const onFace = expectedCorners.filter(point => Math.abs(dot(normal, point) - dot(normal, origin)) <= modelTolerance), trim = loopPoints(brep, face.loops[0]); require(trim.length === onFace.length && onFace.every(p => trim.some(q => distance(p, q) <= modelTolerance)), 'draft trim differs from its independent four corners');
      if (normal[1] < -.9) wall = face;
    }
    require(wall?.name === 'd.draft.bottom', 'the current Boolean output must report the actual wedge-derived tilted face, not stale e.side0');
    geometry.actualTiltedWall = { id: wall.id, name: wall.name, support: faceGeometry(wall), equation: 'y=z*tan(10deg)', neutralLine: 'x=0..20,y=0,z=0' };
    geometry.sourceWedge = { sourceDerivedToolTag: 'd.draft', owner: 'part/part-face-finish.ts', route: 'draftWedge then Boolean difference', internalOperandExposedByPublicSnapshot: false };
    witnesses.push({ view: 'right', kind: 'outline', points: [2, 5, 8].map((z): Point => [20, z * slope, z]), note: 'RIGHT exposes the actual tilted boundary; FRONT alone cannot prove the angle.' });
  }
  require(brep.source?.family === expected.family, `actual source family must remain ${expected.family}`);
  return { id, volume: { expected: expected.volume, actual: mass.volume, tolerance: expected.tolerance, formula: expected.formula, method: mass.method }, centroid: { expected: expected.centroid, actual: mass.centroid, tolerance: 1e-6, formula: expected.centroidFormula }, topology, nativeSource: brep.source, geometry, actualNames: names, witnesses, notes: ['Only this literal admitted body-operation input is checked.', 'The actual native B-rep is retained, including mesh-derived topology and its approximation diagnostics.', 'No STEP round trip, generalized operation coverage or universal identity-retention rule is claimed.'] };
}

export function verifyBodyOperationGeometry(id: BodyOperationCaseId, input: CadPartDocument, final: CadPartSnapshot, authoredInputBefore: string) {
  require(authoredInputBefore === JSON.stringify(input), 'the actual authored input changed');
  require(authoredInputBefore === JSON.stringify(bodyOperationInput(id)), 'the input differs from the pinned literal protocol/parameters/features');
  require(JSON.stringify(final.document) === authoredInputBefore, 'snapshot does not contain the actual authored document');
  require(final.outputs.length === 1 && final.outputs[0].feature === input.features.at(-1)!.id, 'retain the actual authored native output');
  const proof = verifyBodyOperationBrep(id, final.outputs[0].brep);
  if (id === 'prep-draft-one-wall') require(final.profile?.d.calls.booleans === 1, 'the actual draft must record its one Boolean difference');
  return { ...proof, authoredInputUnchanged: true as const, evaluationApi: 'evaluateCadPart' as const, actualProfile: final.profile };
}

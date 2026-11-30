import { brepMassProperties, checkBrep, curveDomain, evaluateCurve, evaluateSurface, faceGeometry, surfaceDomain, type Brep, type CadPartDocument, type CadPartSnapshot, type Curve, type Point } from '@barocss/cad';
import type { GeneratorCaseId } from './generator-inputs.js';

export interface GeneratorGeometryProof {
  id: GeneratorCaseId;
  volume: { expected: number; actual: number; tolerance: number; method: string; nativeMethod: string };
  centroid: { expected: Point; actual: Point; tolerance: number };
  topology: ReturnType<typeof checkBrep>;
  geometry: Record<string, unknown>;
  provenance: { feature: string; kind: string; generator: string; nativeSource: Brep['source']; report: unknown };
  identity: { policy: string; faces: { id: string; name: string | undefined }[]; edges: { id: string; name: string | undefined }[] };
  inputImmutability: { authoredInputUnchanged: true; priorNativeOperands: 0 };
  projectionWitnesses: { view: string; kind: string; points: Point[]; note: string }[];
  approximation: string[];
}
const EPS = 1e-8;
function require(value: unknown, detail: string): asserts value { if (!value) throw new Error(`Generator geometry: ${detail}`); }
function close(actual: number, expected: number, detail: string, tolerance = EPS): void {
  require(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${detail}: ${actual} differs from ${expected}`);
}
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function samples(brep: Brep, check: (point: Point, name: string) => void): number {
  let count = 0;
  for (const face of brep.faces) {
    require(face.surface.kind === 'surface', 'a native parametric generator unexpectedly contains facets');
    // Planar supports may extend beyond their trimmed region; their native loops are checked separately.
    if (faceGeometry(face).kind === 'plane') continue;
    const domain = surfaceDomain(face.surface);
    for (const fu of [0, 0.25, 0.5, 0.75, 1]) for (const fv of [0, 0.25, 0.5, 0.75, 1]) {
      const point = evaluateSurface(face.surface, domain.u[0] + fu * (domain.u[1] - domain.u[0]), domain.v[0] + fv * (domain.v[1] - domain.v[0]));
      require(point.every(Number.isFinite), 'a native surface evaluation is nonfinite'); check(point, face.name ?? face.id); count++;
    }
  }
  return count;
}
/** Certify every pole/weight of the native quadratic Bezier spans, rather than fit a circle through samples. */
function circle(curve: Curve, center: Point, radius: number, normal: Point = [0, 0, 1]): void {
  const p = curve.controlPoints, w = curve.weights;
  require(curve.degree === 2 && p.length >= 3 && p.length % 2 === 1 && w?.length === p.length, 'expected native rational quadratic circular spans');
  const domain = curveDomain(curve), interior = curve.knots.filter(k => k > domain[0] && k < domain[1]);
  require(interior.length === p.length - 3 && interior.every((k, i) => k === interior[i % 2 ? i - 1 : i + 1]), 'circle must have quadratic Bezier span knots');
  for (let i = 0; i < p.length; i += 2) { close(distance(p[i], center), radius, 'circle endpoint radius'); close(dot(p[i].map((x, k) => x - center[k]), normal), 0, 'circle endpoint plane'); close(w[i], 1, 'circle endpoint weight'); }
  for (let i = 0; i + 2 < p.length; i += 2) {
    const a = p[i].map((x, k) => x - center[k]), b = p[i + 2].map((x, k) => x - center[k]);
    const cosine = dot(a, b) / (radius * radius), weight = Math.sqrt((1 + cosine) / 2);
    require(weight > 0, 'circular span cannot cover an ambiguous half turn'); close(w[i + 1], weight, 'circle middle weight');
    const expected = center.map((x, k) => x + (a[k] + b[k]) / (2 * weight * weight));
    require(distance(p[i + 1], expected) <= EPS, 'circle middle pole differs from the exact rational carrier');
  }
}

type V2 = [number, number];
type OutlinePiece = { kind: 'line'; a: V2; b: V2 } | { kind: 'arc'; center: V2; radius: number; start: number; span: number };
function outlineMoments(pieces: readonly OutlinePiece[], steps: number) {
  require(Number.isInteger(steps) && steps > 0 && steps % 2 === 0 && steps <= 4096 && pieces.length * (steps + 1) <= 4_000_000, 'independent outline integration budget exceeded');
  let area = 0, mx = 0, my = 0;
  for (const piece of pieces) for (let i = 0; i <= steps; i++) {
    const t = i / steps, w = (i === 0 || i === steps ? 1 : i % 2 ? 4 : 2) / (3 * steps);
    const [x, y, dx, dy] = piece.kind === 'line' ? [piece.a[0] + t * (piece.b[0] - piece.a[0]), piece.a[1] + t * (piece.b[1] - piece.a[1]), piece.b[0] - piece.a[0], piece.b[1] - piece.a[1]] : [piece.center[0] + piece.radius * Math.cos(piece.start + t * piece.span), piece.center[1] + piece.radius * Math.sin(piece.start + t * piece.span), -piece.radius * piece.span * Math.sin(piece.start + t * piece.span), piece.radius * piece.span * Math.cos(piece.start + t * piece.span)];
    area += w * (x * dy - y * dx) / 2; mx += w * x * x * dy / 2; my -= w * y * y * dx / 2;
  }
  require(Number.isFinite(area) && area > 0, 'independent outline has no positive finite area'); return { area, centroid: [mx / area, my / area] as V2, stepsPerPiece: steps, evaluations: pieces.length * (steps + 1) };
}
function faceVertices(brep: Brep, faceId: string): Point[] {
  const face = brep.faces.find(f => f.id === faceId); require(face, 'native face identity is missing');
  const ids = new Set(face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).flatMap(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!.vertices));
  return [...ids].map(id => brep.vertices.find(vertex => vertex.id === id)!.point);
}

function sprocketIntegral(angles: number) {
  require(angles === 3000 || angles === 6000, 'sprocket integration angular budget exceeded');
  const teeth = 17, pitch = 12.7, R = pitch / (2 * Math.sin(Math.PI / teeth)), rs = 4.4, rf = pitch - rs, tip = 37.5, radialSteps = 600, tangentRadius = R - rs * Math.sin(Math.PI / teeth), period = 2 * Math.PI / teeth;
  let area = 0, queries = 0;
  const center = (k: number): V2 => [R * Math.cos(period * k), R * Math.sin(period * k)];
  for (let i = 0; i < angles; i++) {
    const phi = (i + 0.5) * period / angles, cos = Math.cos(phi), sin = Math.sin(phi), k = Math.round(phi / period), c = center(k), a = center(k - 1), b = center(k + 1);
    const inside = (r: number) => { require(++queries <= 6_000_000, 'sprocket integration membership budget exceeded'); const x = r * cos, y = r * sin; return r <= tip && (x - c[0]) ** 2 + (y - c[1]) ** 2 >= rs * rs && !(x * c[0] / R + y * c[1] / R > tangentRadius && (x - a[0]) ** 2 + (y - a[1]) ** 2 > rf * rf && (x - b[0]) ** 2 + (y - b[1]) ** 2 > rf * rf); };
    let previous = inside(10), start = 10, sum = 0;
    for (let j = 1; j <= radialSteps; j++) {
      const r = 10 + (tip + 0.01 - 10) * j / radialSteps, now = inside(r);
      if (now !== previous) { let lo = 10 + (tip + 0.01 - 10) * (j - 1) / radialSteps, hi = r; for (let q = 0; q < 50; q++) { const mid = (lo + hi) / 2; if (inside(mid) === previous) lo = mid; else hi = mid; } const boundary = (lo + hi) / 2; if (previous) sum += (boundary * boundary - start * start) / 2; else start = boundary; previous = now; }
    }
    if (previous) sum += (tip * tip - start * start) / 2; area += sum;
  }
  return { volume: area * period / angles * teeth * 7, anglesPerTooth: angles, radialSteps, bisectionsPerTransition: 50, queries };
}

/** Integrate the independent modified-trapezoid acceleration pieces twice from rest. */
function trapezoidMotion(u: number): [number, number, number] {
  const pieces = [{ a: 0, b: 1 / 8, kind: 'sin', phase: 0, value: 1 }, { a: 1 / 8, b: 3 / 8, kind: 'constant', phase: 0, value: 1 }, { a: 3 / 8, b: 5 / 8, kind: 'cos', phase: 0, value: 1 }, { a: 5 / 8, b: 7 / 8, kind: 'constant', phase: 0, value: -1 }, { a: 7 / 8, b: 1, kind: 'sin', phase: -Math.PI / 2, value: 1 }];
  const integrate = (end: number): [number, number, number] => {
    let f = 0, v = 0, acceleration = 0; const k = 4 * Math.PI;
    for (const piece of pieces) {
      const d = Math.min(end, piece.b) - piece.a; if (d < 0) break;
      let velocity: number, displacement: number;
      if (piece.kind === 'constant') { velocity = piece.value * d; displacement = piece.value * d * d / 2; acceleration = piece.value; }
      else if (piece.kind === 'sin') { velocity = (Math.cos(piece.phase) - Math.cos(k * d + piece.phase)) / k; displacement = d * Math.cos(piece.phase) / k - (Math.sin(k * d + piece.phase) - Math.sin(piece.phase)) / (k * k); acceleration = Math.sin(k * d + piece.phase); }
      else { velocity = (Math.sin(k * d + piece.phase) - Math.sin(piece.phase)) / k; displacement = -d * Math.sin(piece.phase) / k + (Math.cos(piece.phase) - Math.cos(k * d + piece.phase)) / (k * k); acceleration = Math.cos(k * d + piece.phase); }
      f += v * d + displacement; v += velocity; if (end <= piece.b) break;
    }
    return [f, v, acceleration];
  };
  const scale = 1 / integrate(1)[0]; close(scale, 8 * Math.PI / (Math.PI + 2), 'independently integrated trapezoid normalization', 1e-12);
  return integrate(Math.min(1, Math.max(0, u))).map(value => value * scale) as [number, number, number];
}
function camEnvelope(theta: number): { point: V2; derivative: V2 } {
  const riseEnd = 2 * Math.PI / 3, returnStart = Math.PI, returnEnd = 5 * Math.PI / 3, duration = 2 * Math.PI / 3;
  let lift: number, velocity = 0, acceleration = 0;
  if (theta <= riseEnd) { const u = theta / duration; lift = 8 * (10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5); velocity = 8 / duration * (30 * u * u - 60 * u ** 3 + 30 * u ** 4); acceleration = 8 / (duration * duration) * (60 * u - 180 * u * u + 120 * u ** 3); }
  else if (theta <= returnStart) lift = 8;
  else if (theta <= returnEnd) { const [f, v, a] = trapezoidMotion((theta - returnStart) / duration); lift = 8 * (1 - f); velocity = -8 / duration * v; acceleration = -8 / (duration * duration) * a; }
  else lift = 0;
  const c = Math.cos(theta), s = Math.sin(theta), h = 20 + lift, rho = h + acceleration;
  return { point: [velocity * c + h * s, -velocity * s + h * c], derivative: [rho * c, -rho * s] };
}
function camMoments(steps: number) {
  require(steps === 1024 || steps === 2048, 'cam integration budget exceeded');
  const ends = [0, 2 * Math.PI / 3, Math.PI, 5 * Math.PI / 3, 2 * Math.PI]; let area = 0, mx = 0, my = 0;
  for (let k = 0; k < 4; k++) for (let i = 0; i <= steps; i++) {
    const theta = ends[k] + (ends[k + 1] - ends[k]) * i / steps, { point: [x, y], derivative: [dx, dy] } = camEnvelope(theta), w = (i === 0 || i === steps ? 1 : i % 2 ? 4 : 2) * (ends[k + 1] - ends[k]) / (3 * steps);
    area += w * (x * dy - y * dx) / 2; mx += w * x * x * dy / 2; my -= w * y * y * dx / 2;
  }
  return { volume: -area * 8, centroid: [mx / area, my / area, 4] as Point, stepsPerSegment: steps, evaluations: 4 * (steps + 1) };
}

function bevelGeometry() {
  const module = 2, teeth = 20, mate = 40, delta = Math.atan(teeth / mate), Re = module * teeth / (2 * Math.sin(delta)), Ri = Re - 10, base = Math.asin(Math.sin(delta) * Math.cos(20 * Math.PI / 180)), tip = delta + Math.atan(module / Re), root = delta - Math.atan(1.25 * module / Re), start = Math.max(base, root), step = 2 * Math.PI / teeth;
  const involute = (roll: number): Point => { const s = roll * Math.sin(base), cs = Math.cos(s), sn = Math.sin(s); return [cs * Math.sin(base) * Math.cos(roll) + sn * Math.sin(roll), cs * Math.sin(base) * Math.sin(roll) - sn * Math.cos(roll), cs * Math.cos(base)]; };
  const rollAt = (theta: number) => Math.acos(Math.min(1, Math.max(-1, Math.cos(theta) / Math.cos(base)))) / Math.sin(base);
  const azimuth = (theta: number) => { const p = involute(rollAt(theta)); return Math.atan2(p[1], p[0]); };
  const psi = Math.PI * module / 2 / (module * teeth) + azimuth(delta);
  return { teeth, delta, Re, Ri, base, tip, root, start, step, psi, involute, rollAt, azimuth };
}
function bevelIntegral(samples: number) {
  require(samples === 10000 || samples === 20000, 'bevel independent integration budget exceeded');
  const G = bevelGeometry(), fromPolar = (theta: number, azimuth: number): Point => [Math.sin(theta) * Math.cos(azimuth), Math.sin(theta) * Math.sin(azimuth), Math.cos(theta)];
  let omega = 0, moment = 0, evaluations = 0, previous: Point = fromPolar(G.root, -G.step / 2);
  const add = (point: Point) => { require(++evaluations <= 1_000_000, 'bevel independent outline work budget exceeded'); let dphi = Math.atan2(point[1], point[0]) - Math.atan2(previous[1], previous[0]); dphi -= 2 * Math.PI * Math.round(dphi / (2 * Math.PI)); omega += (1 - (previous[2] + point[2]) / 2) * dphi; moment += (2 - previous[2] ** 2 - point[2] ** 2) * dphi / 4; previous = point; };
  const a0 = G.start > G.base ? G.azimuth(G.start) : 0, at = G.azimuth(G.tip), r0 = G.rollAt(G.start), r1 = G.rollAt(G.tip);
  for (let k = 0; k < G.teeth; k++) {
    const phase = G.step * k; add(fromPolar(G.root, phase - G.psi + a0));
    for (let i = 0; i <= samples; i++) { const p = G.involute(r0 + (r1 - r0) * i / samples); add(fromPolar(Math.acos(p[2]), phase - G.psi + Math.atan2(p[1], p[0]))); }
    for (let i = 1; i < 16; i++) add(fromPolar(G.tip, phase - (G.psi - at) + 2 * (G.psi - at) * i / 16));
    for (let i = samples; i >= 0; i--) { const p = G.involute(r0 + (r1 - r0) * i / samples); add(fromPolar(Math.acos(p[2]), phase + G.psi - Math.atan2(p[1], p[0]))); }
    add(fromPolar(G.root, phase + G.psi - a0)); add(fromPolar(G.root, phase + G.step / 2));
  }
  const volume = omega * (G.Re ** 3 - G.Ri ** 3) / 3, z = moment * (G.Re ** 4 - G.Ri ** 4) / (4 * volume);
  return { volume, centroid: [0, 0, z] as Point, unitSphereArea: omega, unitSphereFirstMoment: moment, samplesPerFlank: samples, evaluations };
}

/** Independent oracles for these literal standalone inputs; unimplemented cases refuse explicitly. */
export function verifyGeneratorGeometry(id: GeneratorCaseId, input: CadPartDocument, snapshot: CadPartSnapshot, authoredInputBefore: string): GeneratorGeometryProof {
  require(authoredInputBefore === JSON.stringify(input), 'evaluation changed the actual authored input');
  require(JSON.stringify(snapshot.document) === authoredInputBefore, 'snapshot does not contain the actual authored input');
  require(input.features.length === 1 && snapshot.outputs.length === 1, 'expected the actual single-feature, single-output document');
  const feature = input.features[0], output = snapshot.outputs[0], brep = output.brep;
  require(output.feature === feature.id, 'native output belongs to a different authored feature');
  const topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  require(topology.valid, topology.issues.join('; '));
  require(brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && brep.shells.length === 1 && brep.shells[0].closed, 'expected one real closed native solid');
  require(Number.isFinite(mass.volume) && mass.volume > 0 && mass.centroid.every(Number.isFinite), 'native material is not finite and positive');
  require(new Set(brep.faces.map(f => f.id)).size === brep.faces.length && new Set(brep.edges.map(e => e.id)).size === brep.edges.length, 'native identities are not unique');
  let expected: number, relativeTolerance: number, expectedCentroid: Point, centroidTolerance: number, genus: number, method: string, generator: string, report: unknown;
  const geometry: Record<string, unknown> = {}, projectionWitnesses: GeneratorGeometryProof['projectionWitnesses'] = [], approximation: string[] = [];
  if (id === 'r12c-coupling-stepped-sleeve') {
    require(feature.kind === 'coupling', 'coupling oracle received another authored kind');
    const lo = Math.PI * (15 ** 2 - 6 ** 2) * 18, hi = Math.PI * (15 ** 2 - 7 ** 2) * 22;
    expected = lo + hi; relativeTolerance = 1e-8; expectedCentroid = [0, 0, (lo * 9 + hi * 29) / expected]; centroidTolerance = 1e-6; genus = 1;
    method = 'Closed-form volume and first moment of two annuli.'; generator = 'coupling@0'; report = output.coupling;
    require(output.coupling?.generator === generator && output.coupling.envelopeOnly === true, 'missing actual coupling envelope provenance');
    const cylinders = brep.faces.flatMap(face => { const g = faceGeometry(face); return g.kind === 'cylinder' ? [{ id: face.id, name: face.name, ...g }] : []; });
    for (const radius of [6, 7, 15]) require(cylinders.some(g => Math.abs(g.r - radius) < EPS), 'one actual stepped sleeve cylinder is missing');
    for (const g of cylinders) {
      close(g.c[0], 0, 'coupling cylinder axis X'); close(g.c[1], 0, 'coupling cylinder axis Y'); close(Math.abs(g.a[2]), 1, 'coupling cylinder axis');
      require([6, 7, 15].some(r => Math.abs(g.r - r) < EPS), 'unexpected native cylinder radius'); require(g.out === (Math.abs(g.r - 15) < EPS ? 1 : -1), 'cylinder orientation does not bound the sleeve material');
    }
    for (const face of brep.faces) {
      const g = faceGeometry(face); if (g.kind !== 'plane') continue;
      const z = face.name?.startsWith('k.face0#') ? 0 : face.name?.startsWith('k.face1#') ? 40 : face.name?.startsWith('k.step#') ? 18 : NaN;
      close(g.o[2], z, 'native annular cap plane'); close(g.n[2], z === 0 ? -1 : 1, 'native annular cap outward normal');
    }
    const onBoundary = (point: Point) => {
      const r = Math.hypot(point[0], point[1]), z = point[2];
      const boundary = Math.abs(r - 15) <= EPS && z >= -EPS && z <= 40 + EPS || Math.abs(r - 6) <= EPS && z >= -EPS && z <= 18 + EPS || Math.abs(r - 7) <= EPS && z >= 18 - EPS && z <= 40 + EPS || Math.abs(z) <= EPS && r >= 6 - EPS && r <= 15 + EPS || Math.abs(z - 40) <= EPS && r >= 7 - EPS && r <= 15 + EPS || Math.abs(z - 18) <= EPS && r >= 6 - EPS && r <= 7 + EPS;
      require(boundary, 'native material boundary is off the independent stepped annuli');
    };
    geometry.surfaceSamples = samples(brep, onBoundary);
    let edgeSamples = 0;
    for (const edge of brep.edges) { const [a, b] = curveDomain(edge.curve); for (let i = 0; i <= 8; i++) { onBoundary(evaluateCurve(edge.curve, a + (b - a) * i / 8)); edgeSamples++; } }
    geometry.trimBoundarySamples = edgeSamples;
    const rims = brep.edges.filter(edge => edge.curve.degree === 2).map(edge => {
      const first = edge.curve.controlPoints[0], radius = Math.hypot(first[0], first[1]), z = first[2];
      require([6, 7, 15].some(r => Math.abs(r - radius) <= EPS) && [0, 18, 40].some(level => Math.abs(level - z) <= EPS), 'unexpected sleeve circular rim');
      circle(edge.curve, [0, 0, z], radius); return { id: edge.id, name: edge.name, radius, z };
    });
    require(rims.length > 0 && [0, 18, 40].every(z => rims.some(rim => Math.abs(rim.z - z) <= EPS)), 'actual sleeve rim level is missing');
    geometry.cylinders = cylinders; geometry.rims = rims; geometry.annuli = [{ radius: 15, bore: 6, z: [0, 18] }, { radius: 15, bore: 7, z: [18, 40] }];
    projectionWitnesses.push({ view: 'top', kind: 'outer-circle', points: Array.from({ length: 16 }, (_, i): Point => [15 * Math.cos(i * Math.PI / 8), 15 * Math.sin(i * Math.PI / 8), 40]), note: 'True outer carrier; evaluate visibility in actual projected pieces. The opening radius is 7 at the upper end.' });
    approximation.push('Bought sleeve envelope only; source row is an estimate. Exact native rational circular rims are distinct from sampled fill/silhouette visibility.');
  } else if (id === 'r12c-pulley-v-two-grooves') {
    require(feature.kind === 'pulley', 'pulley oracle received another authored kind');
    const t = Math.tan(19 * Math.PI / 180), ro = 52, rb = 41, ri = 10, width = 28, wt = 8.5 + 4 * t, wb = 8.5 - 18 * t;
    const slope = (wt - wb) / (ro - rb), radialMoment = wb * (ro ** 2 - rb ** 2) / 2 + slope * ((ro ** 3 - rb ** 3) / 3 - rb * (ro ** 2 - rb ** 2) / 2);
    expected = Math.PI * (ro ** 2 - ri ** 2) * width - 4 * Math.PI * radialMoment; relativeTolerance = 1e-7; expectedCentroid = [0, 0, 14]; centroidTolerance = 1e-6; genus = 1;
    method = 'Closed-form Pappus integral of two affine-width trapezoidal grooves.'; generator = 'pulley@0'; report = output.pulley;
    require(output.pulley?.generator === generator && output.pulley.type === 'v' && output.pulley.grooves === 2, 'missing actual two-groove V-pulley provenance');
    const profile = [[ri, 0], [ro, 0], [ro, 8 - wt / 2], [rb, 8 - wb / 2], [rb, 8 + wb / 2], [ro, 8 + wt / 2], [ro, 20 - wt / 2], [rb, 20 - wb / 2], [rb, 20 + wb / 2], [ro, 20 + wt / 2], [ro, width], [ri, width]];
    const onBoundary = (point: Point) => {
      const r = Math.hypot(point[0], point[1]), z = point[2]; let best = Infinity;
      for (let i = 0; i < profile.length; i++) { const a = profile[i], b = profile[(i + 1) % profile.length], dr = b[0] - a[0], dz = b[1] - a[1], u = Math.min(1, Math.max(0, ((r - a[0]) * dr + (z - a[1]) * dz) / (dr * dr + dz * dz))); best = Math.min(best, Math.hypot(r - a[0] - u * dr, z - a[1] - u * dz)); }
      require(best <= EPS, 'native pulley boundary differs from the independent groove profile');
    };
    geometry.surfaceSamples = samples(brep, onBoundary);
    for (const face of brep.faces) { const g = faceGeometry(face); if (g.kind === 'plane') { require(Math.abs(g.o[2]) <= EPS || Math.abs(g.o[2] - width) <= EPS, 'pulley cap has the wrong plane'); close(Math.abs(g.n[2]), 1, 'pulley cap normal'); } }
    const rims = [];
    for (const edge of brep.edges) {
      const [a, b] = curveDomain(edge.curve); for (let i = 0; i <= 8; i++) onBoundary(evaluateCurve(edge.curve, a + (b - a) * i / 8));
      if (edge.curve.degree === 2) { const p = edge.curve.controlPoints[0], radius = Math.hypot(p[0], p[1]); circle(edge.curve, [0, 0, p[2]], radius); rims.push({ id: edge.id, radius, z: p[2] }); }
    }
    for (const z of [8 - wt / 2, 8 - wb / 2, 8 + wb / 2, 8 + wt / 2, 20 - wt / 2, 20 - wb / 2, 20 + wb / 2, 20 + wt / 2]) require(rims.some(rim => Math.abs(rim.z - z) <= EPS), 'an actual groove transition rim is missing');
    geometry.profile = profile; geometry.rims = rims; geometry.grooves = { centers: [8, 20], outsideRadius: ro, floorRadius: rb, topWidth: wt, floorWidth: wb, boreRadius: ri, axialWidth: width };
    projectionWitnesses.push({ view: 'top', kind: 'outer-circle', points: Array.from({ length: 16 }, (_, i): Point => [ro * Math.cos(i * Math.PI / 8), ro * Math.sin(i * Math.PI / 8), width]), note: 'Actual outer carrier and genuine upper bore opening; groove transitions have separate exact circular carriers.' });
    approximation.push('Estimated V-belt row and geometric pulley only. Circular edge accuracy is separate from sampled conical silhouette/fill visibility.');
  } else if (id === 'r12c-belt-flat-open') {
    require(feature.kind === 'belt', 'belt oracle received another authored kind');
    const R1 = 40, R2 = 25, C = 150, thickness = 3, width = 40, beta = Math.asin((R1 - R2) / C), g = Math.PI / 2 - beta, straight = Math.sqrt(C * C - (R1 - R2) ** 2);
    const leftAngle = Math.PI + 2 * beta, rightAngle = Math.PI - 2 * beta, length = 2 * straight + leftAngle * R1 + rightAngle * R2;
    expected = length * thickness * width; relativeTolerance = 1e-7; genus = 1; centroidTolerance = 1e-6;
    const sector = (radius: number, angle: number) => { const ro = radius + thickness / 2, ri = radius - thickness / 2; return { area: (ro * ro - ri * ri) * angle / 2, center: 2 / 3 * (ro ** 3 - ri ** 3) / (ro * ro - ri * ri) * Math.sin(angle / 2) / (angle / 2) }; };
    const left = sector(R1, leftAngle), right = sector(R2, rightAngle), straightArea = straight * thickness, straightX = (C + (R1 + R2) * Math.cos(g)) / 2;
    expectedCentroid = [(-left.area * left.center + right.area * (C + right.center) + 2 * straightArea * straightX) / (length * thickness), 0, width / 2];
    method = 'Closed-form offset-band area L*t and rectangle/annular-sector first moments.'; generator = 'belt@0'; report = output.belt;
    require(output.belt?.generator === generator && output.belt.kind === 'flat-belt', 'missing actual flat-belt provenance');
    close(output.belt.length, length, 'actual belt pitch length'); close(output.belt.bandThickness, thickness, 'actual belt thickness'); close(output.belt.bandWidth, width, 'actual belt axial width');
    const sections = [-thickness / 2, thickness / 2].map(off => ({ r1: R1 + off, r2: R2 + off }));
    const sectionDistance = (point: Point) => {
      let best = Infinity;
      for (const { r1, r2 } of sections) {
        for (const [cx, radius, start, span] of [[0, r1, g, 2 * Math.PI - 2 * g], [C, r2, -g, 2 * g]]) {
          let angle = Math.atan2(point[1], point[0] - cx) - start; angle = (angle % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          if (angle <= span + 1e-12) best = Math.min(best, Math.abs(Math.hypot(point[0] - cx, point[1]) - radius));
          for (const a of [start, start + span]) best = Math.min(best, Math.hypot(point[0] - cx - radius * Math.cos(a), point[1] - radius * Math.sin(a)));
        }
        for (const sign of [-1, 1]) {
          const ax = r1 * Math.cos(g), ay = sign * r1 * Math.sin(g), bx = C + r2 * Math.cos(g), by = sign * r2 * Math.sin(g), dx = bx - ax, dy = by - ay;
          const u = Math.min(1, Math.max(0, ((point[0] - ax) * dx + (point[1] - ay) * dy) / (dx * dx + dy * dy)));
          best = Math.min(best, Math.hypot(point[0] - ax - u * dx, point[1] - ay - u * dy));
        }
      }
      return best;
    };
    geometry.surfaceSamples = samples(brep, point => { close(sectionDistance(point), 0, 'actual curved belt side against the independent tangent/arc section'); require(point[2] >= -EPS && point[2] <= width + EPS, 'belt side has the wrong extrusion width'); });
    const rims = [];
    for (const edge of brep.edges) {
      const [a, b] = curveDomain(edge.curve); for (let i = 0; i <= 8; i++) close(sectionDistance(evaluateCurve(edge.curve, a + (b - a) * i / 8)), 0, 'actual belt trim boundary');
      if (edge.curve.degree === 2) { const first = edge.curve.controlPoints[0], cx = first[0] > C / 2 ? C : 0, radius = Math.hypot(first[0] - cx, first[1]); circle(edge.curve, [cx, 0, first[2]], radius); rims.push({ id: edge.id, center: [cx, 0, first[2]], radius }); }
    }
    for (const { r1, r2 } of sections) require(rims.some(rim => Math.abs(rim.radius - r1) <= EPS) && rims.some(rim => Math.abs(rim.radius - r2) <= EPS), 'a real inner/outer wheel arc is missing');
    for (const face of brep.faces) { const plane = faceGeometry(face); if (plane.kind !== 'plane') continue; if (Math.abs(plane.n[2]) > 1 - EPS) require(Math.abs(plane.o[2]) <= EPS || Math.abs(plane.o[2] - width) <= EPS, 'native belt cap plane has wrong width'); }
    geometry.section = { pitchRadii: [R1, R2], centerDistance: C, beta, length, bandThickness: thickness, axialWidth: width, arcs: rims }; geometry.centroidConstruction = { left, right, straightArea, straightX };
    const points: Point[] = [];
    for (const { r1, r2 } of sections) { for (let i = 1; i < 8; i++) { const a = g + leftAngle * i / 8; points.push([r1 * Math.cos(a), r1 * Math.sin(a), width]); const b = -g + rightAngle * i / 8; points.push([C + r2 * Math.cos(b), r2 * Math.sin(b), width]); } }
    projectionWitnesses.push({ view: 'top', kind: 'inner-outer-tangent-arcs', points, note: 'The uncrossed belt is a closed loop solid. Both actual arc/line trim loops are exposed in the axial top view.' });
    approximation.push('Estimated flat-belt row. Open means uncrossed belt routing, not open topology. Native rational arc carriers remain exact; silhouette/fill visibility is sampled.');
  } else if (id === 'r12b-rack-filleted-m2-n10') {
    require(feature.kind === 'spur-rack', 'rack oracle received another authored kind');
    const n = 10, m = 2, p = Math.PI * m, s = p / 2, alpha = 20 * Math.PI / 180, tangent = Math.tan(alpha), ha = 2, hf = 2.5, H = 8, width = 10, radius = 0.76, length = n * p;
    const bar = n * p * (H - hf), tooth = (ha + hf) * ((s + 2 * hf * tangent) + (s - 2 * ha * tangent)) / 2, corner = radius * radius * (1 / Math.tan(Math.PI / 4 + alpha / 2) - (Math.PI / 2 - alpha) / 2);
    expected = (bar + n * tooth + 2 * n * corner) * width; relativeTolerance = 1e-9; genus = 0; centroidTolerance = 1e-8; generator = 'spur-rack@1'; report = output.rack;
    method = 'Closed-form bar/trapezoid/circular-fillet area; independent bounded Simpson Green first moments.';
    require(output.rack?.generator === generator, 'missing actual filleted rack provenance');
    const dx = radius / Math.cos(alpha) - radius * tangent, cy = -hf + radius, theta = Math.PI + alpha, fillets = [], outline: OutlinePiece[] = [{ kind: 'line', a: [0, -H], b: [length, -H] }, { kind: 'line', a: [length, -H], b: [length, -hf] }];
    let x = length;
    for (let k = n; k >= 1; k--) {
      const c = p * (k - 0.5), cr = c + s / 2 + hf * tangent + dx, cl = c - s / 2 - hf * tangent - dx, tr: V2 = [cr + radius * Math.cos(theta), cy + radius * Math.sin(theta)], tl: V2 = [2 * c - tr[0], tr[1]], tipR: V2 = [c + s / 2 - ha * tangent, ha], tipL: V2 = [c - s / 2 + ha * tangent, ha];
      outline.push({ kind: 'line', a: [x, -hf], b: [cr, -hf] }, { kind: 'arc', center: [cr, cy], radius, start: 1.5 * Math.PI, span: alpha - Math.PI / 2 }, { kind: 'line', a: tr, b: tipR }, { kind: 'line', a: tipR, b: tipL }, { kind: 'line', a: tipL, b: tl }, { kind: 'arc', center: [cl, cy], radius, start: -alpha, span: alpha - Math.PI / 2 }); x = cl;
      for (const [side, center, end] of [['R', cr, tr], ['L', cl, tl]] as const) {
        const name = `k.fillet${side}#${k}`, face = brep.faces.find(f => f.name === name); require(face, `actual root fillet ${name} is missing`);
        const support = faceGeometry(face); require(support.kind === 'cylinder', 'actual straight rack fillet is not cylindrical'); close(support.r, radius, 'actual rack root radius'); close(support.c[0], center, 'rack fillet center X'); close(support.c[1], cy, 'rack fillet center Y'); close(Math.abs(support.a[2]), 1, 'rack fillet extrusion axis');
        const vertices = faceVertices(brep, face.id); for (const z of [0, width]) for (const point of [[center, -hf, z], [end[0], end[1], z]]) require(vertices.some(v => distance(v, point) <= EPS), 'actual rack fillet misses its independent tangent endpoint');
        const circleEdges = face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).map(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!).filter(edge => edge.curve.degree === 2);
        require(circleEdges.length === 2, 'each root fillet needs two actual rational circular trim edges'); for (const edge of circleEdges) circle(edge.curve, [center, cy, edge.curve.controlPoints[0][2]], radius);
        fillets.push({ face: face.id, name, center: [center, cy], radius, tangent: end });
      }
      const tipFace = brep.faces.find(f => f.name === `k.tip#${k}`); require(tipFace, 'actual rack tooth tip is missing'); for (const v of faceVertices(brep, tipFace.id)) close(v[1], ha, 'actual tooth tip height');
    }
    outline.push({ kind: 'line', a: [x, -hf], b: [0, -hf] }, { kind: 'line', a: [0, -hf], b: [0, -H] });
    const coarse = outlineMoments(outline, 128), fine = outlineMoments(outline, 256); close(fine.area * width, expected, 'independent rack numerical area vs closed form', 1e-7); close(fine.centroid[1], coarse.centroid[1], 'rack first-moment convergence', 1e-8);
    expectedCentroid = [length / 2, fine.centroid[1], width / 2]; close(fine.centroid[1], -3.8483072461, 'recorded independent rack reference centroid', 1e-8);
    geometry.fillets = fillets; geometry.teeth = n; geometry.pitch = p; geometry.length = length; geometry.areaFormula = { bar, tooth, corner }; geometry.momentIntegration = { coarse, fine };
    projectionWitnesses.push({ view: 'top', kind: 'rack-tip-root-fillet', points: fillets.map(fillet => { const angle = fillet.name.includes('filletR') ? 1.25 * Math.PI + alpha / 2 : -Math.PI / 4 - alpha / 2; return [fillet.center[0] + radius * Math.cos(angle), cy + radius * Math.sin(angle), width] as Point; }), note: 'Actual root circular arcs on the exposed axial profile; endpoint and rational-pole geometry is checked independently.' });
    approximation.push('Straight filleted rack only. Volume is analytic; the independently integrated first moment is numerical with N/2N convergence. No rack/gear mating or helical coverage is implied.');
  } else if (id === 'r12c-sprocket-z17') {
    require(feature.kind === 'sprocket', 'sprocket oracle received another authored kind');
    const n = 17, pitch = 12.7, R = pitch / (2 * Math.sin(Math.PI / n)), rs = 4.4, rf = pitch - rs, tip = 37.5, width = 7;
    const coarse = sprocketIntegral(3000), fine = sprocketIntegral(6000); expected = fine.volume; relativeTolerance = 2e-5; expectedCentroid = [0, 0, width / 2]; centroidTolerance = 1e-6; genus = 1;
    close(fine.volume, coarse.volume, 'sprocket independent radial convergence', expected * relativeTolerance); close(fine.volume, 21697.230025256173, 'recorded independent sprocket volume', expected * relativeTolerance);
    method = 'Independent ray-membership integration over one tooth period, 3000/6000 angular convergence, 600 radial brackets and 50 bisections per transition.'; generator = 'sprocket@0'; report = output.sprocket;
    require(output.sprocket?.generator === generator && output.sprocket.toothForm === 'pivot-clearance' && output.sprocket.manufacturingValidated === false, 'missing actual pivot-clearance sprocket provenance');
    const carrier = (name: string): { center: V2; radius: number } | null => {
      const seat = /^s\.seat(\d+)$/.exec(name), flank = /^s\.flank(\d+)$/.exec(name);
      if (seat) { const k = +seat[1] - 1; return { center: [R * Math.cos(2 * Math.PI * k / n), R * Math.sin(2 * Math.PI * k / n)], radius: rs }; }
      if (flank) { const j = +flank[1], k = Math.ceil(j / 2) - 1 + (j % 2 ? -1 : 1); return { center: [R * Math.cos(2 * Math.PI * k / n), R * Math.sin(2 * Math.PI * k / n)], radius: rf }; }
      if (/^s\.tip\d+$/.test(name)) return { center: [0, 0], radius: tip }; if (name.startsWith('s.bore#')) return { center: [0, 0], radius: 10 }; return null;
    };
    const counts = { seats: 0, flanks: 0, tips: 0 }, nativeCarriers = [];
    for (const face of brep.faces) {
      const expectedCarrier = carrier(face.name ?? ''); if (!expectedCarrier) { const plane = faceGeometry(face); require(plane.kind === 'plane' && (Math.abs(plane.o[2]) <= EPS || Math.abs(plane.o[2] - width) <= EPS), 'unexpected sprocket end support'); continue; }
      const g = faceGeometry(face); require(g.kind === 'cylinder', 'native sprocket arc side has no circular cylinder support'); close(g.r, expectedCarrier.radius, 'actual sprocket carrier radius'); close(g.c[0], expectedCarrier.center[0], 'actual sprocket carrier center X'); close(g.c[1], expectedCarrier.center[1], 'actual sprocket carrier center Y'); close(Math.abs(g.a[2]), 1, 'actual sprocket axis');
      if (face.name!.startsWith('s.seat')) counts.seats++; else if (face.name!.startsWith('s.flank')) counts.flanks++; else if (face.name!.startsWith('s.tip')) counts.tips++;
      const arcs = face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).map(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!).filter(edge => edge.curve.degree === 2);
      require(arcs.length === 2, 'actual sprocket cylinder needs two circular trim arcs'); for (const edge of arcs) circle(edge.curve, [...expectedCarrier.center, edge.curve.controlPoints[0][2]], expectedCarrier.radius);
      nativeCarriers.push({ face: face.id, name: face.name, ...expectedCarrier });
    }
    require(counts.seats === 17 && counts.flanks === 34 && counts.tips === 17, 'actual tooth-family counts differ from the seventeen-tooth profile');
    geometry.carriers = nativeCarriers; geometry.toothCounts = counts; geometry.integration = { coarse, fine }; geometry.pitchRadius = R;
    projectionWitnesses.push({ view: 'top', kind: 'sprocket-seat-bottoms', points: Array.from({ length: n }, (_, k): Point => [(R - rs) * Math.cos(2 * Math.PI * k / n), (R - rs) * Math.sin(2 * Math.PI * k / n), width]), note: 'One exact inward seat point for each actual tooth period on the exposed axial profile; not a polygon replacement.' });
    approximation.push('Pivot-clearance form derived by this kernel, not an ISO606 manufacturing profile. Volume is independent numerical integration; the native line/circular carriers are separate exact geometry.');
  } else if (id === 'r12c-cam-flat-345') {
    require(feature.kind === 'cam', 'cam oracle received another authored kind');
    const coarse = camMoments(1024), fine = camMoments(2048); expected = fine.volume; expectedCentroid = fine.centroid; relativeTolerance = 2e-4; centroidTolerance = 0.002; genus = 0; generator = 'cam@0'; report = output.cam;
    close(fine.volume, coarse.volume, 'independent cam Green integration convergence', 1e-4); close(fine.volume, 14412.2929262565, 'recorded independent cam volume', expected * relativeTolerance);
    require(distance(fine.centroid, coarse.centroid) <= 1e-6, 'cam first-moment integration did not converge'); require(distance(fine.centroid, [2.3546386144400806, -4.074553500454699, 4]) <= centroidTolerance, 'cam independent centroid differs from its reference');
    method = 'Independent flat-follower envelope and bounded Simpson Green integral; modified-trapezoid acceleration integrated twice from rest.';
    const cam = output.cam; require(cam?.generator === generator && cam.follower === 'flat' && cam.manufacturingValidated === false, 'missing actual fitted flat-follower cam provenance'); close(cam.profileTolerance, 0.002, 'actual default cam fit tolerance'); require(cam.profileDeviation <= cam.profileTolerance, 'actual cam fit exceeded its measured criterion');
    const families = [{ name: 'rise1', a: 0, b: 2 * Math.PI / 3 }, { name: 'dwell1', a: 2 * Math.PI / 3, b: Math.PI }, { name: 'return1', a: Math.PI, b: 5 * Math.PI / 3 }, { name: 'dwell2', a: 5 * Math.PI / 3, b: 2 * Math.PI }];
    let worst = 0, evaluated = 0; const faceProofs = [], axialWitnesses: Point[] = [];
    for (const family of families) {
      const own = brep.faces.filter(face => face.name?.startsWith(`f.${family.name}#`)); require(own.length > 0, 'an actual cam motion family is missing');
      for (const face of own) {
        const index = Number(face.name!.split('#')[1]); require(Number.isInteger(index) && index >= 1 && index <= own.length, 'unexpected actual cam fit occurrence'); require(face.surface.kind === 'surface' && face.surface.degreeU === 3 && face.surface.degreeV === 1 && face.surface.weights.every(row => row.every(w => w === 1)), 'native cam boundary must retain its actual unit-weight cubic fit');
        const d = surfaceDomain(face.surface); let faceWorst = 0;
        for (let j = 0; j <= 24; j++) { const u = j / 24, point = evaluateSurface(face.surface, d.u[0] + (d.u[1] - d.u[0]) * u, d.v[0]), theta = family.a + (family.b - family.a) * (index - u) / own.length, ideal = camEnvelope(theta).point; faceWorst = Math.max(faceWorst, Math.hypot(point[0] - ideal[0], point[1] - ideal[1])); close(point[2], 0, 'native cam profile plane'); evaluated++; }
        require(faceWorst <= cam.profileTolerance, 'native cubic differs from independent ideal cam beyond its fitting criterion'); worst = Math.max(worst, faceWorst); faceProofs.push({ id: face.id, name: face.name, index, interval: [family.a + (family.b - family.a) * (index - 1) / own.length, family.a + (family.b - family.a) * index / own.length], sampledDeviation: faceWorst });
        if (index === Math.ceil(own.length / 2)) { const point = evaluateSurface(face.surface, (d.u[0] + d.u[1]) / 2, d.v[1]); axialWitnesses.push(point); }
      }
    }
    require(faceProofs.length === cam.profilePieces, 'native cam report does not match the actual fitted side count');
    for (const face of brep.faces.filter(face => !face.name?.includes('#'))) { const g = faceGeometry(face); require(g.kind === 'plane' && (Math.abs(g.o[2]) <= EPS || Math.abs(g.o[2] - 8) <= EPS), 'unexpected native cam cap support'); }
    geometry.integration = { coarse, fine }; geometry.fitting = { nativeCriterion: cam.profileTolerance, nativeReportedDeviation: cam.profileDeviation, independentSampledDeviation: worst, evaluations: evaluated, faces: faceProofs, method: '25 points per actual cubic, matched by native family occurrence and true interval; sampled, not a uniform certificate.' }; geometry.program = families;
    projectionWitnesses.push({ view: 'top', kind: 'actual-cubic-profile', points: axialWitnesses, note: 'Actual native cubic points, including dwells. Their difference from the ideal cam law is recorded separately from HLR sampling and pixels.' });
    approximation.push('Every native cam program segment, including dwells, is a fitted cubic. The .002mm fit criterion is measured at sampled parameters, not a proved global bound. Numerical ideal-envelope volume and HLR/raster quality remain separate; no exact circular-dwell claim.');
  } else if (id === 'r12c-spring-open') {
    require(feature.kind === 'spring', 'spring oracle received another authored kind');
    const R = 10, radius = 1, pitch = 5, turns = 6, h = pitch / (2 * Math.PI), L = Math.hypot(R, h), gamma = R / L, sigma = h / L, startZ = radius * gamma, freeLength = turns * pitch + 2 * startZ, wireLength = 2 * Math.PI * turns * L;
    expected = Math.PI * radius * radius * wireLength; relativeTolerance = 4e-4; expectedCentroid = [0, 0, freeLength / 2]; centroidTolerance = 0.01; genus = 0; generator = 'spring@0'; report = output.spring;
    method = 'Independent ideal normal-plane tube volume pi*a^2*helixLength; whole-turn first moments. Native geometry is a measured cubic path fit.';
    const spring = output.spring; require(spring?.generator === generator && spring.type === 'compression' && spring.ends === 'open' && spring.hand === 'right' && spring.manufacturingValidated === false, 'missing actual open-end compression spring provenance'); close(spring.sweep.profileTolerance, 0.0002, 'native spring fit tolerance'); require(spring.sweep.profileDeviation <= spring.sweep.profileTolerance, 'actual spring fit exceeds its measured criterion'); close(spring.sweep.wireLength, wireLength, 'native helix length'); close(spring.dimensions.freeLength, freeLength, 'native spring free length');
    const caps = [];
    for (const end of [0, 1]) {
      const face = brep.faces.find(f => f.name === `s.end${end}`); require(face, 'actual open-coil end disc is missing');
      const g = faceGeometry(face); require(g.kind === 'plane', 'spring wire end is not planar');
      const center: Point = [R, 0, startZ + end * turns * pitch], normal: Point = [0, (end ? 1 : -1) * R / L, (end ? 1 : -1) * h / L];
      close(dot(g.n, normal), 1, 'actual end-disc outward normal'); close(dot([center[0] - g.o[0], center[1] - g.o[1], center[2] - g.o[2]], normal), 0, 'actual wire end plane');
      const uses = face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges), edges = uses.map(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!);
      require(edges.length === 4, 'spring end disc needs its four actual rational quarter rims'); for (const edge of edges) circle(edge.curve, center, radius, normal);
      caps.push({ face: face.id, name: face.name, center, radius, normal, rimEdges: edges.map(edge => edge.id) });
    }
    const wire = brep.faces.filter(face => /^s\.wire#\d+$/.test(face.name ?? '')).sort((a, b) => Number(a.name!.split('#')[1]) - Number(b.name!.split('#')[1]));
    require(wire.length > 0 && wire.length % 4 === 0, 'actual normal-section sweep faces are missing');
    let worst = 0, evaluations = 0; const groups = [];
    for (let first = 0; first < wire.length; first += 4) {
      const group = wire.slice(first, first + 4); require(group.every(face => face.surface.kind === 'surface' && face.surface.degreeU === 2 && face.surface.degreeV === 3), 'actual spring must retain rational-circle by cubic-path surfaces');
      const surfaces = group.map(face => { require(face.surface.kind === 'surface', 'native spring surface is not parametric'); return face.surface; }), D = surfaceDomain(surfaces[0]);
      const centerAt = (v: number): Point => { const points = surfaces.map(surface => evaluateSurface(surface, D.u[0], v)); return [points.reduce((sum, p) => sum + p[0], 0) / 4, points.reduce((sum, p) => sum + p[1], 0) / 4, points.reduce((sum, p) => sum + p[2], 0) / 4]; };
      const from = (centerAt(D.v[0])[2] - startZ) / h, to = (centerAt(D.v[1])[2] - startZ) / h; require(to > from && from >= -EPS && to <= 2 * Math.PI * turns + EPS, 'actual spring sweep interval is wrong');
      const knots = [...new Set(surfaces[0].knotsV.filter(v => v >= D.v[0] && v <= D.v[1]))]; let groupWorst = 0;
      for (let span = 0; span + 1 < knots.length; span++) for (let j = 0; j <= 4; j++) {
        const v = knots[span] + (knots[span + 1] - knots[span]) * j / 4, center = centerAt(v), phi = (center[2] - startZ) / h, c = Math.cos(phi), sin = Math.sin(phi);
        for (let quadrant = 0; quadrant < 4; quadrant++) for (const u of [0, 0.5, 1]) {
          const angle = Math.PI / 4 + quadrant * Math.PI / 2, den = (1 - u) ** 2 + 2 * Math.SQRT1_2 * u * (1 - u) + u * u;
          const x = radius * ((1 - u) ** 2 * Math.cos(angle) + 2 * u * (1 - u) * Math.cos(angle + Math.PI / 4) + u * u * Math.cos(angle + Math.PI / 2)) / den;
          const y = radius * ((1 - u) ** 2 * Math.sin(angle) + 2 * u * (1 - u) * Math.sin(angle + Math.PI / 4) + u * u * Math.sin(angle + Math.PI / 2)) / den;
          const ideal: Point = [(R - x) * c + y * sigma * sin, (R - x) * sin - y * sigma * c, startZ + h * phi + y * gamma], actual = evaluateSurface(surfaces[quadrant], D.u[0] + (D.u[1] - D.u[0]) * u, v);
          const error = distance(actual, ideal); groupWorst = Math.max(groupWorst, error); evaluations++; require(Math.hypot(actual[0], actual[1]) >= R - radius - spring.sweep.profileTolerance && Math.hypot(actual[0], actual[1]) <= R + radius + spring.sweep.profileTolerance, 'actual spring exceeds the fitted radial envelope');
        }
      }
      require(groupWorst <= spring.sweep.profileTolerance, 'native spring differs from independent normal-section helix beyond its fit criterion'); worst = Math.max(worst, groupWorst); groups.push({ faces: group.map(f => f.id), angularInterval: [from, to], sampledDeviation: groupWorst });
    }
    geometry.ends = caps; geometry.helix = { radius: R, wireRadius: radius, pitch, turns, startZ, freeLength, wireLength }; geometry.fitting = { nativeCriterion: spring.sweep.profileTolerance, nativeReportedDeviation: spring.sweep.profileDeviation, independentSampledDeviation: worst, evaluations, groups, method: 'Independent helix normal sections at actual knot spans and fixed rational-U sites; sampled, not a global certificate.' };
    approximation.push('Open denotes coil-end style; the actual wire has two closing discs and closed genus0 topology. Longitudinal curves are fitted cubics; end-circle rims are exact rational carriers. .0002mm native fitting and relative4e-4 volume tolerance are different limits.');
  } else if (id === 'r12b-bevel-m2-z20-z40') {
    require(feature.kind === 'bevel-gear', 'bevel oracle received another authored kind');
    const G = bevelGeometry(), coarse = bevelIntegral(10000), fine = bevelIntegral(20000); expected = fine.volume; expectedCentroid = fine.centroid; relativeTolerance = 1e-6; centroidTolerance = 1e-5; genus = 0; generator = 'bevel-gear@0'; report = output.bevelGear;
    close(fine.volume, coarse.volume, 'independent spherical-outline convergence', expected * 1e-8);
    close(fine.centroid[2], coarse.centroid[2], 'independent spherical-outline centroid convergence', 1e-7);
    close(fine.volume, 10289.1052, 'recorded numerical bevel volume', expected * relativeTolerance); close(fine.centroid[2], 37.997965, 'recorded numerical bevel centroid', centroidTolerance);
    method = 'Independent spherical-involute outline integral on the unit sphere (10000/20000 samples per flank), radial shell volume and axial first moment.';
    const gear = output.bevelGear; require(gear?.generator === generator && gear.kind === 'straight' && gear.ends === 'spherical' && gear.profile === 'spherical-involute' && gear.rootPolicy === 'schematic-meridian' && gear.manufacturingValidated === false, 'missing actual single straight bevel provenance'); close(gear.profileTolerance, 0.0002, 'native bevel flank fit criterion');
    require(Number.isFinite(gear.profileDeviation) && gear.profileDeviation >= 0, 'actual bevel fit report must be finite and nonnegative');
    require(gear.profileDeviation <= gear.profileTolerance, 'actual bevel fit exceeded its criterion');
    const wrap = (angle: number) => angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
    const counts = { flankL: new Set<number>(), flankR: new Set<number>(), tip: new Set<number>(), root: new Set<number>() }; let worst = 0, evaluated = 0; const supportProofs = [];
    for (const face of brep.faces) {
      require(face.surface.kind === 'surface', 'native bevel unexpectedly contains facets'); const S = face.surface, D = surfaceDomain(S), name = face.name?.slice(2) ?? '', tooth = Number(name.split('#')[1]), phase = G.step * (tooth - 1); let faceWorst = 0;
      for (let i = 0; i <= 12; i++) for (const j of [0, 0.5, 1]) {
        const u = D.u[0] + (D.u[1] - D.u[0]) * i / 12, v = D.v[0] + (D.v[1] - D.v[0]) * j, point = evaluateSurface(S, u, v), radius = Math.hypot(...point), theta = Math.acos(Math.min(1, Math.max(-1, point[2] / radius))), az = Math.atan2(point[1], point[0]); require(Number.isFinite(radius) && radius > 0, 'native bevel surface point is not finite'); evaluated++;
        if (name === 'heel' || name === 'toe') close(radius, name === 'heel' ? G.Re : G.Ri, 'actual spherical end radius');
        else {
          if (j === 0 || j === 1) close(radius, j ? G.Re : G.Ri, 'actual bevel side end sphere');
          const toe = evaluateSurface(S, u, D.v[0]); require(distance(point.map(x => x / radius), toe.map(x => x / G.Ri)) <= EPS, 'actual straight bevel ruling does not pass through its apex');
          if (name.startsWith('flank')) { const target = name.startsWith('flankL') ? phase - G.psi + G.azimuth(theta) : phase + G.psi - G.azimuth(theta); faceWorst = Math.max(faceWorst, Math.abs(wrap(az - target)) * Math.sin(theta) * G.Re); }
          else if (name.startsWith('tip#')) close(theta, G.tip, 'actual tooth tip cone');
          else if (name.startsWith('root#')) close(theta, G.root, 'actual tooth root cone');
          else if (name.startsWith('rootL#') || name.startsWith('rootR#')) close(wrap(az - (phase + (name.startsWith('rootL') ? -G.psi : G.psi))), 0, 'actual schematic root meridian');
          else require(false, 'unexpected actual bevel support family');
        }
      }
      if (name.startsWith('flankL')) counts.flankL.add(tooth); else if (name.startsWith('flankR')) counts.flankR.add(tooth); else if (name.startsWith('tip#')) counts.tip.add(tooth); else if (name.startsWith('root#')) counts.root.add(tooth);
      require(faceWorst <= gear.profileTolerance, 'actual fitted flank exceeds independent spherical-involute criterion'); worst = Math.max(worst, faceWorst); supportProofs.push({ id: face.id, name: face.name, sampledInvoluteDeviation: faceWorst });
      if (name.startsWith('tip#')) {
        const arcs = face.loops.flatMap(id => brep.loops.find(loop => loop.id === id)!.coedges).map(id => brep.edges.find(edge => edge.id === brep.coedges.find(use => use.id === id)!.edge)!).filter(edge => edge.curve.degree === 2);
        require(arcs.length === 2, 'actual bevel tip must have its two circular sphere/cone rims'); for (const edge of arcs) { const point = edge.curve.controlPoints[0], R = Math.abs(point[2] - G.Re * Math.cos(G.tip)) < EPS ? G.Re : G.Ri; circle(edge.curve, [0, 0, R * Math.cos(G.tip)], R * Math.sin(G.tip)); }
      }
    }
    require(Object.values(counts).every(set => set.size === G.teeth && [...set].every(k => Number.isInteger(k) && k >= 1 && k <= G.teeth)), 'actual bevel does not contain all twenty tooth families');
    geometry.integration = { coarse, fine }; geometry.dimensions = { module: 2, teeth: G.teeth, mateTeeth: 40, pitchAngle: G.delta, outerConeDistance: G.Re, innerConeDistance: G.Ri, basePolar: G.base, tipPolar: G.tip, rootPolar: G.root }; geometry.fitting = { nativeCriterion: gear.profileTolerance, nativeReportedDeviation: gear.profileDeviation, independentSampledDeviation: worst, evaluations: evaluated, supports: supportProofs, method: '13x3 native face samples against independent sphere/cone/ruling/involute equations; sampled, not a uniform flank proof.' };
    projectionWitnesses.push({ view: 'top', kind: 'twenty-real-tip-arcs', points: Array.from({ length: G.teeth }, (_, k): Point => [G.Re * Math.sin(G.tip) * Math.cos(G.step * k), G.Re * Math.sin(G.tip) * Math.sin(G.step * k), G.Re * Math.cos(G.tip)]), note: 'Exact native spherical-heel/tip-cone circular rims, one point on each of the twenty real tooth tips. The fitted flanks remain separate sampled geometry.' });
    approximation.push('One straight bevel gear only, not a mating pair. Spherical-involute flanks are fitted within the reported measured criterion, roots are schematic-meridian, and manufacture is unvalidated. Mass is an independent numerical spherical integral; exact rational tip circles are separate.');
  } else throw new Error(`Generator geometry: oracle not implemented yet for ${id}`);
  close(mass.volume, expected, 'native volume', expected * relativeTolerance);
  require(distance(mass.centroid, expectedCentroid) <= centroidTolerance, 'native centroid differs from the independent first moment');
  require(topology.topology.length === 1 && topology.topology[0].genus === genus, 'native genus differs from the material oracle');
  return { id, volume: { expected, actual: mass.volume, tolerance: expected * relativeTolerance, method, nativeMethod: mass.method }, centroid: { expected: expectedCentroid, actual: mass.centroid, tolerance: centroidTolerance }, topology, geometry,
    provenance: { feature: feature.id, kind: feature.kind, generator, nativeSource: brep.source, report }, identity: { policy: 'Actual identities of this one-shot native output; no cross-operation retention claim.', faces: brep.faces.map(({ id, name }) => ({ id, name })), edges: brep.edges.map(({ id, name }) => ({ id, name })) },
    inputImmutability: { authoredInputUnchanged: true, priorNativeOperands: 0 }, projectionWitnesses, approximation };
}

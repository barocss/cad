// Pure rigid-body placement and deferred mass transformation helpers split out of `evaluate.ts`
// so UI/main-thread callers (`editInPlace`, `bodyResults`) do not pull the B-Rep evaluation kernel.
import { pairNativeBounds } from './bounds';
import type { BodyResult } from './evaluate';
import type { DisplayEdge, DisplayFace } from './mesh';
import { placeNativeMass } from './nativeMassWire';

let sharing = false;
/** Synchronized by `shareMeshes` in `evaluate.ts`. */
export function setPlaceBodyMeshSharing(on: boolean): void {
  sharing = on;
}

const move = (m: readonly number[], t: readonly number[], p: readonly number[]): [number, number, number] => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + t[0],
  m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + t[1],
  m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + t[2],
];

const turn = (m: readonly number[], p: readonly number[]): [number, number, number] => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
  m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
  m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
];

/** In place: each xyz triple of a ← m·xyz (+ t). */
function moveAll(a: Float32Array | Float64Array, m: readonly number[], t: readonly number[] | null): void {
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i], y = a[i + 1], z = a[i + 2];
    a[i] = m[0] * x + m[1] * y + m[2] * z + (t ? t[0] : 0);
    a[i + 1] = m[3] * x + m[4] * y + m[5] * z + (t ? t[1] : 0);
    a[i + 2] = m[6] * x + m[7] * y + m[8] * z + (t ? t[2] : 0);
  }
}

/** Native member coordinates belong only to the original unplaced body. */
function stripNativeFaces(face: DisplayFace): DisplayFace {
  const { nativeFaces, nativePlaneName, nativeAxisPlane, nativeAlignFace, nativeInsetOutline, ...display } = face;
  return nativeFaces || nativePlaneName !== undefined || nativeAxisPlane || nativeAlignFace || nativeInsetOutline ? display : face;
}

/** A body's centre of mass moved and its inertia turned by a placement (what it has of them). */
function placedMass(b: Pick<BodyResult, 'centroid' | 'inertia'>, m: readonly number[], t: readonly number[]): Pick<BodyResult, 'centroid' | 'inertia'> {
  const R = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]];
  const inertia = b.inertia ? R.map((_, i) => R.map((__, j) => {
    let v = 0;
    for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += R[i][k] * b.inertia![k][l] * R[j][l];
    return v;
  })) : undefined;
  const fields = { ...(b.centroid ? { centroid: move(m, t, b.centroid) } : {}), ...(inertia ? { inertia } : {}) };
  placeNativeMass(b, fields, m);
  return fields;
}

/** Mass fields worked out unplaced (massOfRef with no placements), moved by a deferred body's `massPlace` (the studio's patch). */
export function placedMassFields<T extends Pick<BodyResult, 'centroid' | 'inertia'>>(f: T, place: readonly { m: readonly number[]; t: readonly number[] }[]): T {
  let out = f;
  for (const p of place) out = { ...out, ...placedMass(out, p.m, p.t) };
  return out;
}

/** A body moved rigidly (x ↦ m x + t: its mesh, faces, edges, centroid and inertia), as an instance is placed; RM2's pose preview too. */
export function placeBody(b: BodyResult, m: readonly number[], t: readonly number[]): BodyResult {
  // (Moved in place: a copy first when the kept mesh itself was handed out.)
  const src = b.mesh, positions = sharing ? src.positions.slice() : src.positions, normals = sharing ? src.normals.slice() : src.normals, edgeLines = sharing ? src.edgeLines.slice() : src.edgeLines;
  moveAll(positions, m, t); moveAll(normals, m, null); moveAll(edgeLines, m, t);
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { const v = positions[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const faces = src.faces.map(f => ({
    ...stripNativeFaces(f),
    normal: turn(m, f.normal),
    centroid: move(m, t, f.centroid),
    ...(f.exact ? { exact: f.exact.kind === 'plane' ? { kind: 'plane' as const, o: move(m, t, f.exact.o), n: turn(m, f.exact.n) } : { kind: 'cylinder' as const, c: move(m, t, f.exact.c), a: turn(m, f.exact.a), r: f.exact.r, ...(f.exact.out !== undefined ? { out: f.exact.out } : {}) } } : {}),
    ...(f.revolutionAxis ? { revolutionAxis: { c: move(m, t, f.revolutionAxis.c), a: turn(m, f.revolutionAxis.a) } } : {}),
    ...(f.rulingAxis ? { rulingAxis: turn(m, f.rulingAxis) } : {}),
  }));
  const edges = src.edges.map(e => {
    const a = move(m, t, e.a), z = move(m, t, e.b), d = [z[0] - a[0], z[1] - a[1], z[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]) || 1;
    // (The axis an edge runs along, as the mesh reads it: a unit direction within 1e-9 of one.)
    const axis: DisplayEdge['axis'] = e.straight ? (Math.abs(Math.abs(d[0] / l) - 1) < 1e-9 ? 'x' : Math.abs(Math.abs(d[1] / l) - 1) < 1e-9 ? 'y' : Math.abs(Math.abs(d[2] / l) - 1) < 1e-9 ? 'z' : null) : null;
    const circle = e.nativeCircle;
    const placed = { ...e, a, b: z, axis, ...(circle ? { nativeCircle: { centre: move(m, t, circle.centre), normal: turn(m, circle.normal), radius: circle.radius } } : {}) };
    delete placed.nativeLine;
    delete placed.nativeFinishLine;
    delete placed.nativeJoint;
    delete placed.nativeFilletRim;
    return placed;
  });
  const mesh = { ...src, positions, normals, edgeLines, faces, edges, bounds: { min, max } };
  // The optional packets are in the accepted part's frame.
  delete mesh.loftDetail;
  delete mesh.arcSweepDetail;
  delete mesh.arcSweepExteriorDetail;
  delete mesh.smoothDetail;
  const element = b.element?.kind === 'weld-bead' ? { ...b.element, report: { ...b.element.report,
    sharedSeams: b.element.report.sharedSeams.map(s => ({ ...s, path: [move(m, t, s.path[0]), move(m, t, s.path[1])] as const })) } } : b.element;
  const placedBody = { ...b };
  delete placedBody.nativeSourceFrame;
  delete placedBody.sheetBendOwners;
  delete placedBody.nativeFilletTorus;
  delete placedBody.nativeFilletTorusPair;
  delete placedBody.nativeClosedFilletTorus;
  delete placedBody.nativeClosedFilletTorusPair;
  delete placedBody.nativeFilletPair;
  delete placedBody.nativeVerticalFillets;
  delete placedBody.nativeBoxTopFillets;
  delete placedBody.nativeAngledTopFillet;
  delete placedBody.halfRingFilletRims;
  const axisAlignedTransform = [0, 3, 6].every(row => {
    let ones = 0;
    for (let col = 0; col < 3; col++) {
      const a = Math.abs(m[row + col]);
      if (Math.abs(a - 1) < 1e-12) ones++;
      else if (a >= 1e-12) return false;
    }
    return ones === 1;
  }) && [0, 1, 2].every(col => [0, 3, 6].reduce((n, row) => n + (Math.abs(Math.abs(m[row + col]) - 1) < 1e-12 ? 1 : 0), 0) === 1);
  if (b.nativeBounds && b.boundsBasis === 'native' && axisAlignedTransform) {
    const c = [0, 1, 2].map(k => 0.5 * (b.nativeBounds!.min[k] + b.nativeBounds!.max[k]));
    const h = [0, 1, 2].map(k => 0.5 * (b.nativeBounds!.max[k] - b.nativeBounds!.min[k]));
    const nc = move(m, t, c);
    const nh = [0, 1, 2].map(r => Math.abs(m[3 * r]) * h[0] + Math.abs(m[3 * r + 1]) * h[1] + Math.abs(m[3 * r + 2]) * h[2]);
    const nativeBounds = {
      min: [nc[0] - nh[0], nc[1] - nh[1], nc[2] - nh[2]] as [number, number, number],
      max: [nc[0] + nh[0], nc[1] + nh[1], nc[2] + nh[2]] as [number, number, number],
    };
    pairNativeBounds(mesh, nativeBounds);
    placedBody.nativeBounds = nativeBounds;
    placedBody.boundsBasis = 'native';
  } else {
    delete placedBody.nativeBounds;
    placedBody.boundsBasis = 'display mesh';
    if (b.nativeBounds && b.boundsBasis === 'native') placedBody.nativeSourceFrame = { bounds: b.nativeBounds, m: [...m], t: [...t] };
  }
  return { ...placedBody, mesh, ...placedMass(b, m, t), ...(b.massRef !== undefined ? { massPlace: [...(b.massPlace ?? []), { m: [...m], t: [...t] }] } : {}), ...(element ? { element } : {}) };
}

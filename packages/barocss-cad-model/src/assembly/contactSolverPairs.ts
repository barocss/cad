import { surfaceDomain, surfaceEvaluatorInto, surfaceD1Into, surfaceD2Evaluator, rayHit, triangleBvh, type Brep, type SurfaceD2Result } from '@barocss/cad';
import { brepEnclosingBounds, brepMassProperties, faceGeometry, tessellateBrep } from '@barocss/cad/brep';
import { partBreps } from '../engine/evaluate';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import type { StudioDoc } from '../doc/types';
import { type ContactBodyInput, type ContactPose, type ContactPairEvaluation, toWorldPoint, toWorldDir, safeUnit, orthoBasis, clamp, type PlaneFace2DLoop, type PreparedPlaneFace, type PreparedCylinderFace, type NurbsSeedSample, type PreparedNurbsFace, type PreparedContactBody, preparedBodyCache, collectFaceAnalyticEdges, collectFaceLoopPoints, evaluateNurbsPointAndNormal, computeCylinderBounds, angleWithinSpan, aabbFromPoints } from './contactSolverGeometry';

/**
 * Prepare a local-space B-Rep solid for high-precision analytic surface contact evaluation.
 * Returns `null` if the B-Rep is degenerate or cannot be tessellated.
 */
export function prepareContactBody(id: string, brep: Brep): PreparedContactBody | null {
  if (!brep || !Array.isArray(brep.faces) || brep.faces.length === 0) return null;
  const byId = preparedBodyCache.get(brep);
  const cached = byId?.get(id);
  if (cached) return cached;

  let bounds: { readonly min: Vec3; readonly max: Vec3 };
  try {
    const b = brepEnclosingBounds(brep);
    bounds = { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
  } catch {
    return null;
  }
  const span = sub(bounds.max, bounds.min);
  const scaleMM = Math.max(len(span), 1);
  if (!Number.isFinite(scaleMM) || scaleMM <= 1e-9) return null;

  let mesh;
  try {
    mesh = tessellateBrep(brep, { segmentsPerQuarter: 12 });
  } catch {
    return null;
  }
  if (!mesh || mesh.positions.length < 9 || mesh.indices.length < 3) return null;

  let volumeMm3 = 0;
  try {
    const mp = brepMassProperties(brep, 2.7);
    volumeMm3 = Number.isFinite(mp.volume) ? Math.abs(mp.volume) : 0;
  } catch {
    volumeMm3 = 0;
  }

  const planes: PreparedPlaneFace[] = [];
  const cylinders: PreparedCylinderFace[] = [];
  const nurbs: PreparedNurbsFace[] = [];
  const samplePoints: Vec3[] = [];

  for (const face of brep.faces) {
    let fg: ReturnType<typeof faceGeometry>;
    try {
      fg = faceGeometry(face, scaleMM);
    } catch {
      fg = { kind: 'other' };
    }

    if (fg.kind === 'plane') {
      const origin: Vec3 = [fg.o[0], fg.o[1], fg.o[2]];
      const normal = safeUnit([fg.n[0], fg.n[1], fg.n[2]]);
      const { e1, e2 } = orthoBasis(normal);
      const rawLoops = collectFaceLoopPoints(brep, face);
      const loops: PlaneFace2DLoop[] = [];
      const vertices3: Vec3[] = [];
      const edges3: [Vec3, Vec3][] = [];

      for (const ring of rawLoops) {
        const pts2: [number, number][] = [];
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i];
          const d = sub(p, origin);
          pts2.push([dot(d, e1), dot(d, e2)]);
          vertices3.push(p);
          const q = ring[(i + 1) % ring.length];
          edges3.push([p, q]);
        }
        loops.push({ pts2, pts3: ring });
      }
      if (loops.length > 0) {
        const analyticEdges = collectFaceAnalyticEdges(brep, face);
        planes.push({ kind: 'plane', origin, normal, e1, e2, loops, vertices3, edges3, analyticEdges, localBounds: aabbFromPoints(vertices3, 1e-3) });
        for (const edge of analyticEdges) {
          if (edge.kind === 'line') {
            if (samplePoints.length < 512) samplePoints.push(edge.a);
            if (samplePoints.length < 768) {
              samplePoints.push([
                0.5 * (edge.a[0] + edge.b[0]),
                0.5 * (edge.a[1] + edge.b[1]),
                0.5 * (edge.a[2] + edge.b[2]),
              ]);
            }
          }
        }
      }
      continue;
    }

    if (fg.kind === 'cylinder') {
      const center: Vec3 = [fg.c[0], fg.c[1], fg.c[2]];
      const axis = safeUnit([fg.a[0], fg.a[1], fg.a[2]]);
      const { e1, e2 } = orthoBasis(axis);
      const { vMin, vMax, fullCircle, thetaMin, thetaMax, localBounds: cylBounds } = computeCylinderBounds(brep, face, center, axis, e1, e2, fg.r);
      cylinders.push({
        kind: 'cylinder',
        center,
        axis,
        e1,
        e2,
        radius: fg.r,
        outward: fg.out,
        vMin,
        vMax,
        fullCircle,
        thetaMin,
        thetaMax,
        localBounds: cylBounds,
      });
      // Seed surface points for point-in-solid checks
      const vMid = 0.5 * (vMin + vMax);
      const tCount = fullCircle ? 12 : 7;
      for (let i = 0; i < tCount; i++) {
        const th = fullCircle
          ? (2 * Math.PI * i) / tCount
          : thetaMin + ((thetaMax - thetaMin) * i) / Math.max(1, tCount - 1);
        const radDir = add(scale(e1, Math.cos(th)), scale(e2, Math.sin(th)));
        const pt = add(add(center, scale(axis, vMid)), scale(radDir, fg.r));
        if (samplePoints.length < 512) samplePoints.push(pt);
      }
      continue;
    }

    if (face.surface.kind === 'surface') {
      const S = face.surface;
      const { u: uRange, v: vRange } = surfaceDomain(S);
      const sign: 1 | -1 = face.sense === 'forward' ? 1 : -1;
      const evalD0Into = surfaceEvaluatorInto(S);
      const evalD1Into = surfaceD1Into(S);
      let evalD2: ((u: number, v: number) => SurfaceD2Result) | null = null;
      try {
        evalD2 = surfaceD2Evaluator(S);
      } catch {
        evalD2 = null;
      }

      const seamA = new Float64Array(3);
      const seamB = new Float64Array(3);
      let uPeriodic = false;
      if (uRange[1] - uRange[0] > 1e-9) {
        const v0 = vRange[0];
        const vSpanSeam = vRange[1] - v0;
        uPeriodic = true;
        for (const vf of [0, 0.25, 0.5, 0.75, 1]) {
          const vTest = v0 + vSpanSeam * vf;
          evalD0Into(uRange[0], vTest, seamA);
          evalD0Into(uRange[1], vTest, seamB);
          const d = Math.hypot(seamA[0] - seamB[0], seamA[1] - seamB[1], seamA[2] - seamB[2]);
          if (d > 1e-5 || !Number.isFinite(d)) {
            uPeriodic = false;
            break;
          }
        }
      }

      const nu = 32;
      const nv = 4;
      const midJ = 2;
      const samples: NurbsSeedSample[] = [];
      const midSamples: NurbsSeedSample[] = [];
      const d1Scratch = new Float64Array(9);
      for (let i = 0; i <= nu; i++) {
        const u = uRange[0] + ((uRange[1] - uRange[0]) * i) / nu;
        for (let j = 0; j <= nv; j++) {
          const v = vRange[0] + ((vRange[1] - vRange[0]) * j) / nv;
          let p: Vec3;
          let n: Vec3;
          if (evalD1Into(u, v, d1Scratch)) {
            p = [d1Scratch[0], d1Scratch[1], d1Scratch[2]];
            const cx = d1Scratch[4] * d1Scratch[8] - d1Scratch[5] * d1Scratch[7];
            const cy = d1Scratch[5] * d1Scratch[6] - d1Scratch[3] * d1Scratch[8];
            const cz = d1Scratch[3] * d1Scratch[7] - d1Scratch[4] * d1Scratch[6];
            const cl = Math.hypot(cx, cy, cz);
            if (cl > 1e-12) {
              const inv = sign / cl;
              n = [cx * inv, cy * inv, cz * inv];
            } else {
              const ev = evaluateNurbsPointAndNormal(S, sign, u, v, uRange, vRange);
              p = ev.p;
              n = ev.n;
            }
          } else {
            const ev = evaluateNurbsPointAndNormal(S, sign, u, v, uRange, vRange);
            p = ev.p;
            n = ev.n;
          }
          const samp = { u, v, p, n };
          samples.push(samp);
          if (j === midJ) {
            midSamples.push(samp);
            if (i % 4 === 0 && samplePoints.length < 1024) {
              samplePoints.push(p);
            }
          }
        }
      }
      // Detect extruded / ruled-constant-v NURBS surfaces (e.g. gear tooth flanks & extruded cam walls)
      const vSpan = vRange[1] - vRange[0];
      let linearInV = vSpan > 1e-9;
      const spanRef = sub(samples[midJ + 2].p, samples[0].p); // i=0: j=4 minus j=0
      for (const testI of [0, 8, 16, 24, 32]) {
        const base = testI * (nv + 1);
        const p0 = samples[base].p;
        const pMid = samples[base + midJ].p;
        const p1 = samples[base + nv].p;
        const midErr = len(sub(add(p0, p1), scale(pMid, 2)));
        const spanDiff = len(sub(sub(p1, p0), spanRef));
        if (midErr > 1e-6 || spanDiff > 1e-6) {
          linearInV = false;
          break;
        }
      }
      const pvConst: Vec3 = linearInV ? scale(spanRef, 1 / vSpan) : [0, 0, 0];
      let uStepMax = 0;
      for (let i = 0; i < midSamples.length - 1; i++) {
        const d = len(sub(midSamples[i + 1].p, midSamples[i].p));
        if (d > uStepMax) uStepMax = d;
      }
      let vStepMax = 0;
      if (!linearInV) {
        for (let i = 0; i <= nu; i += 8) {
          const base = i * (nv + 1);
          for (let j = 0; j < nv; j++) {
            const d = len(sub(samples[base + j + 1].p, samples[base + j].p));
            if (d > vStepMax) vStepMax = d;
          }
        }
      }
      const sampleStepBound = 0.65 * Math.hypot(uStepMax, vStepMax) + 1e-2;
      const nurbsPts = samples.map(s => s.p);
      const aabbPad = Math.max(1.5e-2, 0.25 * uStepMax);
      nurbs.push({
        kind: 'nurbs',
        surface: S,
        sign,
        uRange,
        vRange,
        uPeriodic,
        samples,
        midSamples,
        sampleStepBound,
        linearInV,
        pvConst,
        localBounds: aabbFromPoints(nurbsPts, aabbPad),
        evalD0Into,
        evalD1Into,
        evalD2,
      });
    }
  }

  const centerLocal: Vec3 = [
    0.5 * (bounds.min[0] + bounds.max[0]),
    0.5 * (bounds.min[1] + bounds.max[1]),
    0.5 * (bounds.min[2] + bounds.max[2]),
  ];
  const boundingRadius = 0.5 * len(span);
  const meshPositions = new Float64Array(mesh.positions);
  const meshIndices = new Uint32Array(mesh.indices);
  const bvh = triangleBvh(meshPositions, meshIndices);

  const prepared: PreparedContactBody = {
    id,
    brep,
    planes,
    cylinders,
    nurbs,
    meshPositions,
    meshIndices,
    bvh,
    samplePoints,
    centerLocal,
    boundingRadius,
    localBounds: bounds,
    volumeMm3,
  };
  let map = preparedBodyCache.get(brep);
  if (!map) {
    map = new Map();
    preparedBodyCache.set(brep, map);
  }
  map.set(id, prepared);
  return prepared;
}

/** Extract local-space `ContactBodyInput[]` directly from an assembly `StudioDoc`. */
export function extractDocContactBodies(doc: StudioDoc): readonly ContactBodyInput[] {
  const out: ContactBodyInput[] = [];
  if (doc.nodes.length > 0 && (doc.instances?.length ?? 0) > 0) {
    try {
      const baseBreps = partBreps(doc);
      if (baseBreps.length > 0) {
        out.push({ id: 'base', brep: baseBreps[0].brep });
      }
    } catch {
      // Base part may be an empty assembly root without solid bodies.
    }
  }
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    try {
      const breps = partBreps(inst.doc);
      if (breps.length > 0) {
        out.push({ id: inst.id, brep: breps[0].brep });
      }
    } catch {
      // Ignore non-solid helper instances.
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Exact 2D / 3D Primitive Distance & Point-in-Solid Geometry Kernels
// ---------------------------------------------------------------------------

/** Even-odd point-in-polygon parity test across outer + hole loops in a planar face's 2D frame. */
export function pointInFaceLoops2D(loops: readonly PlaneFace2DLoop[], x: number, y: number): boolean {
  let inside = false;
  for (const loop of loops) {
    const pts = loop.pts2;
    const n = pts.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      const intersects = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-30) + xi);
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

/** Exact closest points between two 3D line segments P0-P1 and Q0-Q1. */
export function closestPointsSegments3D(
  p0: Vec3,
  p1: Vec3,
  q0: Vec3,
  q1: Vec3,
): { readonly dist: number; readonly p: Vec3; readonly q: Vec3; readonly s: number; readonly t: number } {
  const d1 = sub(p1, p0);
  const d2 = sub(q1, q0);
  const r = sub(p0, q0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;

  if (a <= 1e-18 && e <= 1e-18) {
    return { dist: len(r), p: p0, q: q0, s: 0, t: 0 };
  }
  if (a <= 1e-18) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-18) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = Math.abs(denom) > 1e-18 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const p = add(p0, scale(d1, s));
  const q = add(q0, scale(d2, t));
  return { dist: len(sub(q, p)), p, q, s, t };
}

export function closestPointOnSegment3D(pt: Vec3, a: Vec3, b: Vec3): { readonly dist: number; readonly q: Vec3 } {
  const ab = sub(b, a);
  const ab2 = dot(ab, ab);
  if (ab2 <= 1e-18) return { dist: len(sub(pt, a)), q: a };
  const t = clamp(dot(sub(pt, a), ab) / ab2, 0, 1);
  const q = add(a, scale(ab, t));
  return { dist: len(sub(pt, q)), q };
}

/** Exact closest point from 3D world point `pt` to a world-transformed bounded planar face. */
export function closestPointOnWorldPlaneFace(
  pt: Vec3,
  face: PreparedPlaneFace,
  pose: ContactPose,
): { readonly dist: number; readonly q: Vec3; readonly signedPlaneDist: number; readonly inside2D: boolean; readonly worldNormal: Vec3 } {
  const oW = toWorldPoint(pose, face.origin);
  const nW = safeUnit(toWorldDir(pose, face.normal));
  const e1W = safeUnit(toWorldDir(pose, face.e1));
  const e2W = safeUnit(toWorldDir(pose, face.e2));

  const d = sub(pt, oW);
  const signedPlaneDist = dot(d, nW);
  const u = dot(d, e1W);
  const v = dot(d, e2W);

  if (pointInFaceLoops2D(face.loops, u, v)) {
    const q = sub(pt, scale(nW, signedPlaneDist));
    return { dist: Math.abs(signedPlaneDist), q, signedPlaneDist, inside2D: true, worldNormal: nW };
  }

  let bestDist = Infinity;
  let bestQ: Vec3 = oW;
  for (const edge of face.analyticEdges) {
    if (edge.kind === 'line') {
      const aw = toWorldPoint(pose, edge.a);
      const bw = toWorldPoint(pose, edge.b);
      const res = closestPointOnSegment3D(pt, aw, bw);
      if (res.dist < bestDist) {
        bestDist = res.dist;
        bestQ = res.q;
      }
    } else {
      const cArcW = toWorldPoint(pose, edge.center);
      const nArcW = safeUnit(toWorldDir(pose, edge.normal));
      const e1ArcW = safeUnit(toWorldDir(pose, edge.e1));
      const e2ArcW = safeUnit(toWorldDir(pose, edge.e2));
      const rel = sub(pt, cArcW);
      const radInPlane = sub(rel, scale(nArcW, dot(rel, nArcW)));
      const radLen = len(radInPlane);
      let qArc: Vec3;
      if (radLen > 1e-12) {
        let ang = Math.atan2(dot(radInPlane, e2ArcW), dot(radInPlane, e1ArcW));
        if (ang < 0) ang += 2 * Math.PI;
        if (edge.sweep >= 2 * Math.PI - 1e-6 || ang <= edge.sweep + 1e-6) {
          qArc = add(cArcW, scale(radInPlane, edge.radius / radLen));
        } else {
          const aw = toWorldPoint(pose, edge.a);
          const bw = toWorldPoint(pose, edge.b);
          qArc = len(sub(pt, aw)) <= len(sub(pt, bw)) ? aw : bw;
        }
      } else {
        qArc = toWorldPoint(pose, edge.a);
      }
      const dist = len(sub(pt, qArc));
      if (dist < bestDist) {
        bestDist = dist;
        bestQ = qArc;
      }
    }
  }
  return { dist: bestDist, q: bestQ, signedPlaneDist, inside2D: false, worldNormal: nW };
}

/** Exact ray-parity solid containment test in `body`'s local coordinates (3 non-axis rays for robustness). */
const CONTAINMENT_RAYS: readonly Vec3[] = [
  safeUnit([0.9173, 0.2819, 0.2811]),
  safeUnit([-0.3117, 0.8921, 0.3271]),
  safeUnit([0.2413, -0.3519, 0.9044]),
];

const RAY_ORIGIN_BUF = new Float64Array(3);
const RAY_DIR_BUF = new Float64Array(3);

export function isPointStrictlyInsidePreparedBodyXYZ(
  body: PreparedContactBody,
  lx: number,
  ly: number,
  lz: number,
  surfaceTol = 1e-6,
): boolean {
  const bMin = body.localBounds.min;
  const bMax = body.localBounds.max;
  if (
    lx < bMin[0] - surfaceTol || lx > bMax[0] + surfaceTol
    || ly < bMin[1] - surfaceTol || ly > bMax[1] + surfaceTol
    || lz < bMin[2] - surfaceTol || lz > bMax[2] + surfaceTol
  ) {
    return false;
  }
  const cdx = lx - body.centerLocal[0];
  const cdy = ly - body.centerLocal[1];
  const cdz = lz - body.centerLocal[2];
  const rMax = body.boundingRadius + surfaceTol;
  if (cdx * cdx + cdy * cdy + cdz * cdz > rMax * rMax) return false;
  // Exact analytic bore/cavity exclusion: never let tessellated bore chords falsely mark a point inside an empty circular bore/slot as solid!
  for (let ci = 0; ci < body.cylinders.length; ci++) {
    const cyl = body.cylinders[ci];
    if (cyl.outward >= 0) continue;
    const dx = lx - cyl.center[0];
    const dy = ly - cyl.center[1];
    const dz = lz - cyl.center[2];
    const v = dx * cyl.axis[0] + dy * cyl.axis[1] + dz * cyl.axis[2];
    if (v < cyl.vMin - 1e-6 || v > cyl.vMax + 1e-6) continue;
    const rx = dx - cyl.axis[0] * v;
    const ry = dy - cyl.axis[1] * v;
    const rz = dz - cyl.axis[2] * v;
    const r = Math.hypot(rx, ry, rz);
    if (r < cyl.radius - 1e-7) {
      if (cyl.fullCircle || r <= 1e-9) return false;
      const th = Math.atan2(
        rx * cyl.e2[0] + ry * cyl.e2[1] + rz * cyl.e2[2],
        rx * cyl.e1[0] + ry * cyl.e1[1] + rz * cyl.e1[2],
      );
      if (angleWithinSpan(th, cyl.thetaMin, cyl.thetaMax, 1e-3)) return false;
    }
  }
  let insideVotes = 0;
  const oBuf = RAY_ORIGIN_BUF;
  const dBuf = RAY_DIR_BUF;

  for (let ri = 0; ri < CONTAINMENT_RAYS.length; ri++) {
    const dir = CONTAINMENT_RAYS[ri];
    let hits = 0;
    let ox = lx;
    let oy = ly;
    let oz = lz;
    dBuf[0] = dir[0];
    dBuf[1] = dir[1];
    dBuf[2] = dir[2];
    for (let guard = 0; guard < 32; guard++) {
      oBuf[0] = ox;
      oBuf[1] = oy;
      oBuf[2] = oz;
      const t = rayHit(body.bvh, oBuf, dBuf, 1e-7);
      if (!Number.isFinite(t) || t <= 0) break;
      hits++;
      const advance = t + 2e-6;
      ox += dir[0] * advance;
      oy += dir[1] * advance;
      oz += dir[2] * advance;
    }
    if ((hits & 1) === 1) insideVotes++;
    // Majority of 3 rays is already decided after 2 rays whenever rays 0 and 1 agree (insideVotes === 0 or 2).
    if (ri === 1 && insideVotes !== 1) break;
  }
  return insideVotes >= 2;
}

export function isPointStrictlyInsidePreparedBody(body: PreparedContactBody, localPt: Vec3, surfaceTol = 1e-6): boolean {
  return isPointStrictlyInsidePreparedBodyXYZ(body, localPt[0], localPt[1], localPt[2], surfaceTol);
}

// ---------------------------------------------------------------------------
// Pairwise Analytic Surface Distance Evaluators
// ---------------------------------------------------------------------------

export interface RawContactCandidate {
  readonly signedClearanceMm: number;
  readonly penetrating: boolean;
  readonly contactPoint: Vec3;
  readonly contactNormal: Vec3;
  readonly method: ContactPairEvaluation['method'];
}

export function evalCylinderVsCylinder(
  cA: PreparedCylinderFace,
  poseA: ContactPose,
  cB: PreparedCylinderFace,
  poseB: ContactPose,
): RawContactCandidate | null {
  // Two internal bores cannot collide directly as an active pair.
  if (cA.outward < 0 && cB.outward < 0) return null;

  const pA0 = toWorldPoint(poseA, add(cA.center, scale(cA.axis, cA.vMin)));
  const pA1 = toWorldPoint(poseA, add(cA.center, scale(cA.axis, cA.vMax)));
  const aA = safeUnit(toWorldDir(poseA, cA.axis));
  const cAW = toWorldPoint(poseA, cA.center);

  const pB0 = toWorldPoint(poseB, add(cB.center, scale(cB.axis, cB.vMin)));
  const pB1 = toWorldPoint(poseB, add(cB.center, scale(cB.axis, cB.vMax)));
  const aB = safeUnit(toWorldDir(poseB, cB.axis));
  const cBW = toWorldPoint(poseB, cB.center);

  const parallel = len(cross(aA, aB)) < 1e-6;

  // Case 1: External pin vs Internal cylindrical bore / slot end-cap (parallel axes)
  if (cA.outward !== cB.outward) {
    if (!parallel) return null;
    const aIsExt = cA.outward > 0;
    const ext = aIsExt ? cA : cB;
    const extPose = aIsExt ? poseA : poseB;
    const bore = aIsExt ? cB : cA;
    const borePose = aIsExt ? poseB : poseA;

    const boreC = toWorldPoint(borePose, bore.center);
    const boreA = safeUnit(toWorldDir(borePose, bore.axis));
    const extC = toWorldPoint(extPose, ext.center);
    const extA = safeUnit(toWorldDir(extPose, ext.axis));

    const extV0 = dot(sub(add(extC, scale(extA, ext.vMin)), boreC), boreA);
    const extV1 = dot(sub(add(extC, scale(extA, ext.vMax)), boreC), boreA);
    const lo = Math.max(Math.min(extV0, extV1), bore.vMin);
    const hi = Math.min(Math.max(extV0, extV1), bore.vMax);
    if (hi < lo - 1e-6) return null;

    const diff = sub(extC, boreC);
    const radial = sub(diff, scale(boreA, dot(diff, boreA)));
    const radialDist = len(radial);
    if (ext.radius >= bore.radius) return null;

    // Only apply internal-bore contact when pin center lies inside the bore's enclosing cylinder
    // AND radial direction enters the bore's angular span (e.g. semicircular slot end-cap).
    if (radialDist > bore.radius + ext.radius + 1e-4) return null;

    const e1B = safeUnit(toWorldDir(borePose, bore.e1));
    const e2B = safeUnit(toWorldDir(borePose, bore.e2));
    if (!bore.fullCircle && radialDist > 1e-9) {
      const th = Math.atan2(dot(radial, e2B), dot(radial, e1B));
      if (!angleWithinSpan(th, bore.thetaMin, bore.thetaMax, 1e-3)) return null;
    }

    const clearance = (bore.radius - ext.radius) - radialDist;
    const dirFromBoreToPin = radialDist > 1e-12 ? scale(radial, 1 / radialDist) : e1B;
    // Normal from A toward B: if A is pin and B is bore, pin hits bore along +dirFromBoreToPin.
    const normalAtoB = aIsExt ? dirFromBoreToPin : scale(dirFromBoreToPin, -1);
    const vMid = 0.5 * (lo + hi);
    const pinMid = add(boreC, add(scale(boreA, vMid), radial));
    const contactPoint = add(pinMid, scale(dirFromBoreToPin, ext.radius));

    return {
      signedClearanceMm: clearance,
      penetrating: clearance < -1e-9,
      contactPoint,
      contactNormal: normalAtoB,
      method: 'analytic-cyl-cyl',
    };
  }

  // Case 2: External cylinder vs External cylinder (e.g. eccentric cam vs roller follower, or two pins)
  if (parallel) {
    const bV0 = dot(sub(pB0, cAW), aA);
    const bV1 = dot(sub(pB1, cAW), aA);
    const lo = Math.max(cA.vMin, Math.min(bV0, bV1));
    const hi = Math.min(cA.vMax, Math.max(bV0, bV1));
    const axialGap = lo > hi ? lo - hi : 0;

    const diff = sub(cBW, cAW);
    const radial = sub(diff, scale(aA, dot(diff, aA)));
    const radialDist = len(radial);
    const radialGap = radialDist - (cA.radius + cB.radius);

    const e1A = safeUnit(toWorldDir(poseA, cA.e1));
    const e2A = safeUnit(toWorldDir(poseA, cA.e2));
    const e1B = safeUnit(toWorldDir(poseB, cB.e1));
    const e2B = safeUnit(toWorldDir(poseB, cB.e2));
    const nRad = radialDist > 1e-12 ? scale(radial, 1 / radialDist) : e1A;

    if (!cA.fullCircle) {
      const thA = Math.atan2(dot(nRad, e2A), dot(nRad, e1A));
      if (!angleWithinSpan(thA, cA.thetaMin, cA.thetaMax, 1e-3)) return null;
    }
    if (!cB.fullCircle) {
      const nB = scale(nRad, -1);
      const thB = Math.atan2(dot(nB, e2B), dot(nB, e1B));
      if (!angleWithinSpan(thB, cB.thetaMin, cB.thetaMax, 1e-3)) return null;
    }

    const vContact = axialGap === 0 ? 0.5 * (lo + hi) : clamp(0.5 * (bV0 + bV1), cA.vMin, cA.vMax);
    const ptOnAxisA = add(cAW, scale(aA, vContact));
    const contactPoint = add(ptOnAxisA, scale(nRad, cA.radius));

    if (axialGap === 0) {
      return {
        signedClearanceMm: radialGap,
        penetrating: radialGap < -1e-9,
        contactPoint,
        contactNormal: nRad,
        method: 'analytic-cyl-cyl',
      };
    }
    const dist = radialGap > 0 ? Math.hypot(radialGap, axialGap) : axialGap;
    return {
      signedClearanceMm: dist,
      penetrating: false,
      contactPoint,
      contactNormal: nRad,
      method: 'analytic-cyl-cyl',
    };
  }

  // Skew external cylinders: exact closest points between axis segments minus (R_A + R_B)
  const seg = closestPointsSegments3D(pA0, pA1, pB0, pB1);
  const diff = sub(seg.q, seg.p);
  const n = safeUnit(diff, [1, 0, 0]);
  const gap = seg.dist - (cA.radius + cB.radius);
  return {
    signedClearanceMm: gap,
    penetrating: gap < -1e-9,
    contactPoint: add(seg.p, scale(n, cA.radius)),
    contactNormal: n,
    method: 'analytic-cyl-cyl',
  };
}

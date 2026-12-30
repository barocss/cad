/**
 * Production Loft & Sweep Controls (#3492) — Pillar 3: Twist Minimization, Vertex Sync & Self-Intersection Checks.
 */
import { BrepError } from '../../brep/brep-core.js';
import { clamp, cross, dot, len, scale, sub, subScaled, unitCross } from '../../core/vec3.js';
import type { Point, XY } from '../../types.js';
import type {
  LoftSelfIntersectionDiagnostic,
  ProductionLoftSectionInput,
  ResolvedProfileSection,
  TwistAndSelfIntersectionReport,
  TwistSyncOptions,
  TwistSyncSectionSummary,
} from './types.js';
import {
  buildResolvedProfileSection,
  findOptimalPhaseU,
  prodLoftWrap01,
  sampleRingWithSyncPins,
  sampleUniformRing3D,
} from './profile-sampling.js';

function prodLoftCross2D(p: XY, q: XY, r: XY): number {
  return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

function prodLoftSegmentsIntersect2D(a: XY, b: XY, c: XY, d: XY, eps = 1e-9): boolean {
  const d1 = prodLoftCross2D(a, b, c);
  const d2 = prodLoftCross2D(a, b, d);
  const d3 = prodLoftCross2D(c, d, a);
  const d4 = prodLoftCross2D(c, d, b);
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
    && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

export function checkRingLoopSelfIntersection(
  ring: readonly Point[],
  stationV: number,
): LoftSelfIntersectionDiagnostic | null {
  const m = ring.length;
  if (m < 4) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of ring) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const center: Point = [cx / m, cy / m, cz / m];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < m; i++) {
    const a = sub(ring[i], center);
    const b = sub(ring[(i + 1) % m], center);
    const cr = cross(a, b);
    nx += cr[0];
    ny += cr[1];
    nz += cr[2];
  }
  const nl = Math.hypot(nx, ny, nz);
  if (!(nl > 1e-9)) {
    return {
      stationV,
      reason: 'degenerate-ring',
      detail: `Section ring at v=${stationV.toFixed(3)} collapsed to zero area.`,
    };
  }
  const nVec: Point = [nx / nl, ny / nl, nz / nl];
  const ref: Point = Math.abs(nVec[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unitCross(ref, nVec);
  const e2 = cross(nVec, e1);
  const pts2: XY[] = ring.map(p => {
    const r = sub(p, center);
    return [dot(r, e1), dot(r, e2)];
  });
  for (let i = 0; i < m; i++) {
    const i1 = (i + 1) % m;
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      const j1 = (j + 1) % m;
      if (prodLoftSegmentsIntersect2D(pts2[i], pts2[i1], pts2[j], pts2[j1])) {
        return {
          stationV,
          reason: 'loop-self-intersection',
          detail: `Cross-section at v=${stationV.toFixed(3)} self-intersects between edges ${i} and ${j}.`,
        };
      }
    }
  }
  return null;
}

export function measureRingPairTwistDeg(
  ringA: readonly Point[],
  cA: Point,
  ringB: readonly Point[],
  cB: Point,
): number {
  const m = ringA.length;
  const spine = sub(cB, cA);
  const spineLen = len(spine);
  if (!(spineLen > 1e-12)) return 0;
  const axis = scale(spine, 1 / spineLen);
  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < m; i++) {
    const rA = sub(ringA[i], cA);
    const pA = subScaled(rA, axis, dot(rA, axis));
    const rB = sub(ringB[i], cB);
    const pB = subScaled(rB, axis, dot(rB, axis));
    const lA = len(pA);
    const lB = len(pB);
    if (lA <= 1e-12 || lB <= 1e-12) continue;
    const uA = scale(pA, 1 / lA);
    const uB = scale(pB, 1 / lB);
    sumCos += dot(uA, uB);
    sumSin += dot(cross(uA, uB), axis);
  }
  return (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
}

export function buildSectionSynchronization(
  profileSections: readonly ResolvedProfileSection[],
  options: TwistSyncOptions,
): {
  readonly synchronizedRings: Point[][];
  readonly report: TwistAndSelfIntersectionReport;
} {
  const m = clamp(Math.round(options.sampleCount ?? 24), 8, 128);
  const minimizeTwist = options.minimizeTwist ?? true;
  const kCount = profileSections.length;

  let resolvedSyncPins: number[][] = [];
  if (options.syncPins && options.syncPins.length > 0) {
    for (let pIdx = 0; pIdx < options.syncPins.length; pIdx++) {
      const pin = options.syncPins[pIdx];
      if (pin.sectionParameters.length !== kCount) {
        throw new BrepError(
          'INPUT',
          `[INVALID_INPUT] syncPins[${pIdx}] must have ${kCount} sectionParameters (got ${pin.sectionParameters.length}).`,
        );
      }
      for (const u of pin.sectionParameters) {
        if (!Number.isFinite(u)) {
          throw new BrepError('INPUT', `[INVALID_INPUT] syncPins[${pIdx}] contains non-finite parameter.`);
        }
      }
      resolvedSyncPins.push(pin.sectionParameters.map(prodLoftWrap01));
    }
    resolvedSyncPins.sort((a, b) => a[0] - b[0]);
  }

  const synchronizedRings: Point[][] = [];
  const phaseOffsets: number[] = [];

  if (resolvedSyncPins.length > 0) {
    for (let s = 0; s < kCount; s++) {
      const pinUsForS = resolvedSyncPins.map(p => p[s]);
      phaseOffsets.push(pinUsForS[0]);
      synchronizedRings.push(sampleRingWithSyncPins(profileSections[s], pinUsForS, m));
    }
  } else {
    phaseOffsets.push(0);
    synchronizedRings.push(sampleUniformRing3D(profileSections[0], m, 0));
    for (let s = 1; s < kCount; s++) {
      const phase = minimizeTwist
        ? findOptimalPhaseU(synchronizedRings[s - 1], profileSections[s - 1].centroid3D, profileSections[s], m)
        : 0;
      phaseOffsets.push(phase);
      synchronizedRings.push(sampleUniformRing3D(profileSections[s], m, phase));
    }
    resolvedSyncPins = [phaseOffsets];
  }

  let totalTwistDeg = 0;
  let maxLocalTwistDeg = 0;
  const diagnostics: LoftSelfIntersectionDiagnostic[] = [];

  for (let s = 0; s < kCount; s++) {
    const v = kCount > 1 ? s / (kCount - 1) : 0;
    const diag = checkRingLoopSelfIntersection(synchronizedRings[s], v);
    if (diag) diagnostics.push(diag);
    if (s > 0) {
      const tw = measureRingPairTwistDeg(
        synchronizedRings[s - 1],
        profileSections[s - 1].centroid3D,
        synchronizedRings[s],
        profileSections[s].centroid3D,
      );
      totalTwistDeg += tw;
      if (Math.abs(tw) > maxLocalTwistDeg) maxLocalTwistDeg = Math.abs(tw);
    }
  }

  const sectionSummaries: TwistSyncSectionSummary[] = profileSections.map((ps, s) => ({
    sectionIndex: ps.originalIndex,
    originalSegmentCount: ps.segmentCount,
    phaseOffsetU: phaseOffsets[s],
    perimeterMM: ps.perimeter,
    centroid: ps.centroid3D,
    normal: ps.frame.normal,
  }));

  return {
    synchronizedRings,
    report: {
      synchronizedSampleCount: m,
      edgeCountsBefore: profileSections.map(ps => ps.segmentCount),
      sectionSummaries,
      resolvedSyncPins,
      totalTwistDeg,
      maxLocalTwistDeg,
      hasSelfIntersection: diagnostics.length > 0,
      selfIntersectionDiagnostics: diagnostics,
    },
  };
}

export function computeTwistFreeSync(
  sections: readonly ProductionLoftSectionInput[],
  options: TwistSyncOptions = {},
): TwistAndSelfIntersectionReport {
  if (!Array.isArray(sections) || sections.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] computeTwistFreeSync requires at least 2 sections.');
  }
  const profileSections: ResolvedProfileSection[] = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.kind === 'point') continue;
    profileSections.push(buildResolvedProfileSection(s, i));
  }
  if (profileSections.length < 1) {
    throw new BrepError('INPUT', '[INVALID_INPUT] computeTwistFreeSync requires at least 1 closed profile section.');
  }
  return buildSectionSynchronization(profileSections, options).report;
}

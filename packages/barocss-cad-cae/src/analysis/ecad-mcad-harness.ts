// #1565: ECAD–MCAD Bidirectional Co-Design — PCB Clearance, Thermal Path & 3D Wire Harness Routing
import {
  signedAabbDistance as aabbDistance,
  signedPointToAabbDistance as pointToAabbDist,
  type Vec3,
  type Aabb3,
} from '@barocss/cad';
import {
  assertAllFiniteFields,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

export type Vec3Tuple = Vec3;

export interface PcbComponentBox extends Aabb3 {
  readonly refDes: string;
  readonly powerW?: number;
  readonly maxJunctionTempC?: number;
}

export interface EnclosureKeepoutBox extends Aabb3 {
  readonly id: string;
}

export interface EcadClearanceFinding {
  readonly refDes: string;
  readonly keepoutId: string;
  readonly clearanceMM: number;
  readonly minRequiredMM: number;
  readonly pass: boolean;
}

export interface ThermalViaPathResult {
  readonly refDes: string;
  readonly powerW: number;
  readonly rThermalCPerW: number;
  readonly estimatedTempC: number;
  readonly marginC: number;
  readonly pass: boolean;
}

export interface WireHarnessSpec {
  readonly id: string;
  readonly from: Vec3Tuple;
  readonly to: Vec3Tuple;
  readonly waypoints?: readonly Vec3Tuple[];
  readonly outerDiameterMM: number;
  readonly minBendRadiusMM: number;
}

export interface RoutedWireHarness {
  readonly id: string;
  readonly polylineMM: readonly Vec3Tuple[];
  readonly totalLengthMM: number;
  readonly bendCount: number;
  readonly minObservedBendRadiusMM: number;
  readonly bendRadiusOk: boolean;
}

/**
 * Checks 3D clearances between PCB components and mechanical enclosure keepout volumes.
 */
export function checkPcbEnclosureClearance(
  components: readonly PcbComponentBox[],
  keepouts: readonly EnclosureKeepoutBox[],
  minClearanceMM = 1.0,
): readonly EcadClearanceFinding[] {
  const findings: EcadClearanceFinding[] = [];
  for (const comp of components) {
    for (const ko of keepouts) {
      const dist = Math.round(aabbDistance(comp.minMM, comp.maxMM, ko.minMM, ko.maxMM) * 1e3) / 1e3;
      findings.push({
        refDes: comp.refDes,
        keepoutId: ko.id,
        clearanceMM: dist,
        minRequiredMM: minClearanceMM,
        pass: dist >= minClearanceMM - 1e-6,
      });
    }
  }
  return findings;
}

/**
 * Evaluates 1D conduction thermal resistance from a PCB hot component through thermal vias
 * and TIM pad into a mechanical heatsink/enclosure wall.
 */
export function analyzePcbThermalPath(
  comp: PcbComponentBox,
  options: {
    readonly ambientTempC?: number;
    readonly viaCount?: number;
    readonly pcbThicknessMM?: number;
    readonly timThicknessMM?: number;
    readonly timConductivityWPerMK?: number;
  } = {},
): ThermalViaPathResult {
  const ambient = options.ambientTempC ?? 25;
  const powerW = comp.powerW ?? 0;
  const maxTemp = comp.maxJunctionTempC ?? 105;
  const viaCount = Math.max(1, options.viaCount ?? 9);
  const pcbThickM = (options.pcbThicknessMM ?? 1.6) * 1e-3;
  const timThickM = (options.timThicknessMM ?? 1.0) * 1e-3;
  const kTim = options.timConductivityWPerMK ?? 3.0;
  const padAreaM2 = Math.max(1e-6, (comp.maxMM[0] - comp.minMM[0]) * (comp.maxMM[1] - comp.minMM[1]) * 1e-6);

  // Copper thermal via wall area (~0.3 mm drill, 25 um plating)
  const kCu = 385;
  const viaCopperAreaM2 = Math.PI * 0.3e-3 * 25e-6;
  const rVias = pcbThickM / (viaCount * kCu * viaCopperAreaM2);
  const rTim = timThickM / (kTim * padAreaM2);
  const rSpread = 1.5; // enclosure convective/spreading baseline C/W
  const rTotal = Math.round((rVias + rTim + rSpread) * 1e3) / 1e3;
  const estimatedTempC = Math.round((ambient + powerW * rTotal) * 1e2) / 1e2;
  const marginC = Math.round((maxTemp - estimatedTempC) * 1e2) / 1e2;

  return {
    refDes: comp.refDes,
    powerW,
    rThermalCPerW: rTotal,
    estimatedTempC,
    marginC,
    pass: estimatedTempC <= maxTemp,
  };
}

/**
 * Routes a 3D wire harness with Manhattan-filleted corners and checks minimum bend radius compliance.
 */
export function routeWireHarness3D(spec: WireHarnessSpec): RoutedWireHarness {
  assertAllFiniteFields(spec, 'routeWireHarness3D.spec');
  assertPositive(spec.minBendRadiusMM, 'spec.minBendRadiusMM');
  assertPositive(spec.outerDiameterMM, 'spec.outerDiameterMM');

  const rawPts: Vec3Tuple[] = [spec.from, ...(spec.waypoints ?? []), spec.to];
  // Deduplicate consecutive coincident waypoints (<= 1e-6 mm) so zero-length segments
  // cannot mask sharp corners (#5184).
  const pts: Vec3Tuple[] = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const prev = pts[pts.length - 1];
    const cur = rawPts[i];
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]) > 1e-6) {
      pts.push(cur);
    }
  }
  let totalLen = 0;
  let minRadius = Infinity;
  let bendCount = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    totalLen += Math.hypot(
      pts[i + 1][0] - pts[i][0],
      pts[i + 1][1] - pts[i][1],
      pts[i + 1][2] - pts[i][2],
    );
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const d1x = b[0] - a[0], d1y = b[1] - a[1], d1z = b[2] - a[2];
    const d2x = c[0] - b[0], d2y = c[1] - b[1], d2z = c[2] - b[2];
    const l1 = Math.hypot(d1x, d1y, d1z);
    const l2 = Math.hypot(d2x, d2y, d2z);
    if (l1 > 1e-6 && l2 > 1e-6) {
      // Turn angle theta between incoming direction u and outgoing direction v (#4520):
      // R_max = min(l1, l2) / (2 * tan(theta / 2)) = 0.5 * min(l1, l2) * sqrt((1 + cosTheta) / (1 - cosTheta))
      // Straight (cosTheta = +1): no bend; 90 deg (cosTheta = 0): 0.5 * min(l1, l2); 180 deg hairpin (cosTheta = -1): 0.
      const cosTheta = Math.max(-1, Math.min(1, (d1x * d2x + d1y * d2y + d1z * d2z) / (l1 * l2)));
      if (1 - cosTheta <= 1e-12) continue;
      bendCount++;
      const cotHalf = Math.sqrt(Math.max(0, 1 + cosTheta) / (1 - cosTheta));
      const maxFilletR = 0.5 * Math.min(l1, l2) * cotHalf;
      minRadius = Math.min(minRadius, maxFilletR);
    }
  }
  const effectiveMinR = bendCount === 0 ? Infinity : Math.round(minRadius * 1e3) / 1e3;
  return {
    id: spec.id,
    polylineMM: pts,
    totalLengthMM: Math.round(totalLen * 1e3) / 1e3,
    bendCount,
    minObservedBendRadiusMM: effectiveMinR,
    bendRadiusOk: effectiveMinR >= spec.minBendRadiusMM - 1e-6,
  };
}

// ---- Bidirectional ECAD-MCAD IDX/KiCad Sync Diff ----

export interface BoardHoleSpec {
  readonly id: string;
  readonly xMM: number;
  readonly yMM: number;
  readonly diameterMM: number;
}

export interface EcadMcadBoardState {
  readonly revision: string;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly thicknessMM: number;
  readonly mountingHoles: readonly BoardHoleSpec[];
  readonly keepouts: readonly EnclosureKeepoutBox[];
}

export interface EcadMcadSyncChange {
  readonly domain: 'outline' | 'thickness' | 'mounting-hole' | 'keepout';
  readonly action: 'added' | 'removed' | 'modified';
  readonly targetId: string;
  readonly detail: string;
}

export interface EcadMcadSyncReport {
  readonly fromRevision: string;
  readonly toRevision: string;
  readonly changes: readonly EcadMcadSyncChange[];
  readonly inSync: boolean;
}

/**
 * Computes a deterministic bidirectional IDX/KiCad change proposal list between ECAD and MCAD
 * board states (board outline dimensions, mounting hole coordinates/diameters, keepout zones).
 */
export function computeEcadMcadSyncDiff(
  ecad: EcadMcadBoardState,
  mcad: EcadMcadBoardState,
  tolMM = 0.05,
): EcadMcadSyncReport {
  assertAllFiniteFields(ecad, 'computeEcadMcadSyncDiff.ecad');
  assertAllFiniteFields(mcad, 'computeEcadMcadSyncDiff.mcad');
  assertNonNegative(tolMM, 'tolMM');

  const changes: EcadMcadSyncChange[] = [];
  if (Math.abs(ecad.widthMM - mcad.widthMM) > tolMM || Math.abs(ecad.heightMM - mcad.heightMM) > tolMM) {
    changes.push({
      domain: 'outline',
      action: 'modified',
      targetId: 'BOARD_OUTLINE',
      detail: `${ecad.widthMM}×${ecad.heightMM} mm → ${mcad.widthMM}×${mcad.heightMM} mm`,
    });
  }
  if (Math.abs(ecad.thicknessMM - mcad.thicknessMM) > tolMM) {
    changes.push({
      domain: 'thickness',
      action: 'modified',
      targetId: 'BOARD_THICKNESS',
      detail: `${ecad.thicknessMM} mm → ${mcad.thicknessMM} mm`,
    });
  }

  const eHoles = new Map(ecad.mountingHoles.map(h => [h.id, h]));
  const mHoles = new Map(mcad.mountingHoles.map(h => [h.id, h]));
  for (const id of new Set([...eHoles.keys(), ...mHoles.keys()])) {
    const eh = eHoles.get(id), mh = mHoles.get(id);
    if (!eh && mh) {
      changes.push({ domain: 'mounting-hole', action: 'added', targetId: id, detail: `(${mh.xMM},${mh.yMM}) Ø${mh.diameterMM}` });
    } else if (eh && !mh) {
      changes.push({ domain: 'mounting-hole', action: 'removed', targetId: id, detail: `removed from MCAD` });
    } else if (eh && mh) {
      const d = Math.hypot(eh.xMM - mh.xMM, eh.yMM - mh.yMM);
      if (d > tolMM || Math.abs(eh.diameterMM - mh.diameterMM) > tolMM) {
        changes.push({
          domain: 'mounting-hole',
          action: 'modified',
          targetId: id,
          detail: `shift ${d.toFixed(2)} mm · Ø${eh.diameterMM}→Ø${mh.diameterMM}`,
        });
      }
    }
  }

  const eKo = new Map(ecad.keepouts.map(k => [k.id, k]));
  const mKo = new Map(mcad.keepouts.map(k => [k.id, k]));
  for (const id of new Set([...eKo.keys(), ...mKo.keys()])) {
    const ek = eKo.get(id), mk = mKo.get(id);
    if (!ek && mk) {
      changes.push({ domain: 'keepout', action: 'added', targetId: id, detail: 'new MCAD height keepout' });
    } else if (ek && !mk) {
      changes.push({ domain: 'keepout', action: 'removed', targetId: id, detail: 'keepout removed' });
    } else if (ek && mk) {
      const boundsChanged =
        Math.abs(ek.minMM[0] - mk.minMM[0]) > tolMM ||
        Math.abs(ek.minMM[1] - mk.minMM[1]) > tolMM ||
        Math.abs(ek.minMM[2] - mk.minMM[2]) > tolMM ||
        Math.abs(ek.maxMM[0] - mk.maxMM[0]) > tolMM ||
        Math.abs(ek.maxMM[1] - mk.maxMM[1]) > tolMM ||
        Math.abs(ek.maxMM[2] - mk.maxMM[2]) > tolMM;
      if (boundsChanged) {
        changes.push({
          domain: 'keepout',
          action: 'modified',
          targetId: id,
          detail: `[${ek.minMM.join(',')}]..[${ek.maxMM.join(',')}] → [${mk.minMM.join(',')}]..[${mk.maxMM.join(',')}]`,
        });
      }
    }
  }

  return {
    fromRevision: ecad.revision,
    toRevision: mcad.revision,
    changes,
    inSync: changes.length === 0,
  };
}

// ---- Multi-Branch 3D Filleted Wire Harness Router & 2D Nailboard SVG ----

export interface HarnessBranchSpec {
  readonly branchId: string;
  readonly fromConnector: string;
  readonly toConnector: string;
  readonly gaugeAwg: number;
  readonly colorHex: string;
  readonly waypoints: readonly Vec3Tuple[];
  readonly outerDiameterMM: number;
  readonly minBendRadiusMM: number;
  /** Extra manufacturing slack ratio (default: 0.05 = 5%). */
  readonly slackRatio?: number;
}

export interface RoutedHarnessBranch {
  readonly branchId: string;
  readonly fromConnector: string;
  readonly toConnector: string;
  readonly gaugeAwg: number;
  readonly colorHex: string;
  readonly sampledCurveMM: readonly Vec3Tuple[];
  readonly exactArcLengthMM: number;
  readonly tessellatedLengthMM: number;
  readonly lengthErrorMM: number;
  readonly slackMM: number;
  readonly cutLengthMM: number;
  readonly minObservedBendRadiusMM: number;
  readonly bendRadiusOk: boolean;
  readonly obstacleClearanceMM: number;
  readonly obstacleClear: boolean;
}

export interface MultiBranchHarnessReport {
  readonly harnessId: string;
  readonly spliceNodeMM: Vec3Tuple;
  readonly branches: readonly RoutedHarnessBranch[];
  readonly totalExactLengthMM: number;
  readonly totalCutLengthMM: number;
  readonly maxLengthErrorMM: number;
  readonly bendRadiusViolations: number;
  readonly obstacleViolations: number;
  readonly allValid: boolean;
}

/** Upper bound for per-bend arc subdivisions in `routeMultiBranchHarness3D`. */
export const MAX_HARNESS_ARC_SEGMENTS = 256;
/** Upper bound for total sampled polyline vertices per harness branch. */
export const MAX_HARNESS_SAMPLED_POINTS = 500_000;

/**
 * Exact O(1) analytic minimum signed distance from a 3D line segment [p0, p1]
 * to an axis-aligned bounding box [minMM, maxMM].
 * Negative values indicate interior penetration (deepest depth along the segment);
 * non-negative values give exact Euclidean clearance.
 */
function signedSegmentToAabbDist(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  minMM: Vec3Tuple,
  maxMM: Vec3Tuple,
): number {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  if (dx * dx + dy * dy + dz * dz <= 1e-24) {
    return pointToAabbDist(p0, minMM, maxMM);
  }
  const d: Vec3Tuple = [dx, dy, dz];
  const evalAt = (t: number): number =>
    pointToAabbDist([p0[0] + dx * t, p0[1] + dy * t, p0[2] + dz * t], minMM, maxMM);

  // 3D slab test for segment–AABB intersection on t in [0, 1].
  let tEnter = 0;
  let tExit = 1;
  let intersects = true;
  for (let a = 0; a < 3; a++) {
    const da = d[a];
    if (Math.abs(da) <= 1e-15) {
      if (p0[a] < minMM[a] || p0[a] > maxMM[a]) {
        intersects = false;
        break;
      }
    } else {
      const inv = 1 / da;
      let t1 = (minMM[a] - p0[a]) * inv;
      let t2 = (maxMM[a] - p0[a]) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tEnter) tEnter = t1;
      if (t2 < tExit) tExit = t2;
      if (tEnter > tExit) {
        intersects = false;
        break;
      }
    }
  }

  if (intersects) {
    // Inside [tEnter, tExit], signedPointToAabbDistance(q(t)) = -min_k (c_k + m_k * t).
    // Since min_k of affine functions is concave piecewise-linear, its maximum (most negative
    // signed distance) occurs at tEnter, tExit, or a pairwise intersection L_i(t) = L_j(t).
    const c = [
      p0[0] - minMM[0],
      maxMM[0] - p0[0],
      p0[1] - minMM[1],
      maxMM[1] - p0[1],
      p0[2] - minMM[2],
      maxMM[2] - p0[2],
    ];
    const m = [dx, -dx, dy, -dy, dz, -dz];
    let best = Math.min(evalAt(tEnter), evalAt(tExit), evalAt(0.5 * (tEnter + tExit)));
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const dm = m[i] - m[j];
        if (Math.abs(dm) <= 1e-15) continue;
        const t = (c[j] - c[i]) / dm;
        if (t >= tEnter && t <= tExit) {
          const v = evalAt(t);
          if (v < best) best = v;
        }
      }
    }
    return best;
  }

  // Outside the AABB: squared distance is convex piecewise-quadratic with breakpoints only
  // where q_a(t) crosses minMM[a] or maxMM[a].
  const ts: number[] = [0, 1];
  for (let a = 0; a < 3; a++) {
    const da = d[a];
    if (Math.abs(da) <= 1e-15) continue;
    const tLo = (minMM[a] - p0[a]) / da;
    if (tLo > 0 && tLo < 1) ts.push(tLo);
    const tHi = (maxMM[a] - p0[a]) / da;
    if (tHi > 0 && tHi < 1) ts.push(tHi);
  }
  ts.sort((a, b) => a - b);

  let best = Math.min(pointToAabbDist(p0, minMM, maxMM), pointToAabbDist(p1, minMM, maxMM));
  for (let i = 0; i + 1 < ts.length; i++) {
    const tA = ts[i];
    const tB = ts[i + 1];
    if (tB - tA <= 1e-15) continue;
    const tMid = 0.5 * (tA + tB);
    let A = 0;
    let B = 0;
    for (let a = 0; a < 3; a++) {
      const qm = p0[a] + d[a] * tMid;
      if (qm < minMM[a]) {
        A += d[a] * d[a];
        B += d[a] * (p0[a] - minMM[a]);
      } else if (qm > maxMM[a]) {
        A += d[a] * d[a];
        B += d[a] * (p0[a] - maxMM[a]);
      }
    }
    if (A > 1e-24) {
      const tStar = Math.max(tA, Math.min(tB, -B / A));
      const v = evalAt(tStar);
      if (v < best) best = v;
    }
    const vA = evalAt(tA);
    if (vA < best) best = vA;
    const vB = evalAt(tB);
    if (vB < best) best = vB;
  }
  return best;
}

/**
 * Routes a multi-branch 3D wire harness with exact circular-arc corner fillets, verifying minimum
 * bend radius compliance, obstacle clearances, exact analytical vs tessellated arc-length accuracy
 * (`< 0.5 mm`), and generating the complete wire cut-list BOM.
 */
export function routeMultiBranchHarness3D(
  harnessId: string,
  spliceNodeMM: Vec3Tuple,
  branches: readonly HarnessBranchSpec[],
  obstacles: readonly EnclosureKeepoutBox[] = [],
  arcSegmentsPerBend = 16,
): MultiBranchHarnessReport {
  if (branches.length === 0) {
    throw new RangeError('routeMultiBranchHarness3D requires at least one branch');
  }
  if (!Number.isFinite(spliceNodeMM[0]) || !Number.isFinite(spliceNodeMM[1]) || !Number.isFinite(spliceNodeMM[2])) {
    throw new RangeError('routeMultiBranchHarness3D requires finite spliceNodeMM coordinates');
  }
  if (!Number.isFinite(arcSegmentsPerBend) || arcSegmentsPerBend < 1 || arcSegmentsPerBend > MAX_HARNESS_ARC_SEGMENTS) {
    throw new RangeError(
      `routeMultiBranchHarness3D: arcSegmentsPerBend (${arcSegmentsPerBend}) must be finite and within [1, ${MAX_HARNESS_ARC_SEGMENTS}]`,
    );
  }
  for (const obs of obstacles) {
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(obs.minMM[a]) || !Number.isFinite(obs.maxMM[a])) {
        throw new RangeError(`Obstacle ${obs.id}: minMM/maxMM coordinates must be finite`);
      }
    }
  }
  const segs = Math.max(6, Math.floor(arcSegmentsPerBend));
  const routed: RoutedHarnessBranch[] = [];

  for (const br of branches) {
    if (!(Number.isFinite(br.minBendRadiusMM) && br.minBendRadiusMM > 0)) {
      throw new RangeError(`Branch ${br.branchId}: minBendRadiusMM must be > 0`);
    }
    if (!(Number.isFinite(br.outerDiameterMM) && br.outerDiameterMM > 0)) {
      throw new RangeError(`Branch ${br.branchId}: outerDiameterMM must be > 0`);
    }
    if (br.slackRatio !== undefined && !(Number.isFinite(br.slackRatio) && br.slackRatio >= 0)) {
      throw new RangeError(`Branch ${br.branchId}: slackRatio must be finite and >= 0`);
    }
    if (br.waypoints.length < 2) {
      throw new RangeError(`Branch ${br.branchId}: requires at least 2 waypoints`);
    }
    const maxSampledForBranch = 2 + Math.max(0, br.waypoints.length - 2) * (segs + 1);
    if (maxSampledForBranch > MAX_HARNESS_SAMPLED_POINTS) {
      throw new RangeError(
        `Branch ${br.branchId}: sampled point count (${maxSampledForBranch}) exceeds limit (${MAX_HARNESS_SAMPLED_POINTS})`,
      );
    }
    for (const wp of br.waypoints) {
      if (!Number.isFinite(wp[0]) || !Number.isFinite(wp[1]) || !Number.isFinite(wp[2])) {
        throw new RangeError(`Branch ${br.branchId}: waypoint coordinates must be finite`);
      }
    }
    // Deduplicate consecutive coincident waypoints (<= 1e-6 mm) so duplicate corners cannot
    // skip bend-radius evaluation (#5184).
    const pts: Vec3Tuple[] = [br.waypoints[0]];
    for (let k = 1; k < br.waypoints.length; k++) {
      const prev = pts[pts.length - 1];
      const cur = br.waypoints[k];
      if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]) > 1e-6) {
        pts.push(cur);
      }
    }
    if (pts.length < 2) {
      throw new RangeError(`Branch ${br.branchId}: requires at least 2 distinct waypoints`);
    }
    const distStartToSplice = Math.hypot(
      pts[0][0] - spliceNodeMM[0],
      pts[0][1] - spliceNodeMM[1],
      pts[0][2] - spliceNodeMM[2],
    );
    const lastWp = pts[pts.length - 1];
    const distEndToSplice = Math.hypot(
      lastWp[0] - spliceNodeMM[0],
      lastWp[1] - spliceNodeMM[1],
      lastWp[2] - spliceNodeMM[2],
    );
    const minSpliceDist = Math.min(distStartToSplice, distEndToSplice);
    if (minSpliceDist > 1e-3) {
      throw new RangeError(
        `Branch ${br.branchId}: start/end waypoints do not connect to spliceNodeMM [${spliceNodeMM.join(', ')}] (min distance ${minSpliceDist.toFixed(3)} mm > 0.001 mm)`,
      );
    }
    const sampled: Vec3Tuple[] = [pts[0]];
    let exactLen = 0;
    let minObsR = Infinity;
    let prevAnchor: Vec3Tuple = pts[0];

    for (let i = 1; i < pts.length - 1; i++) {
      const a = prevAnchor;
      const b = pts[i];
      const c = pts[i + 1];
      const v1: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v2: [number, number, number] = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
      const l1 = Math.hypot(v1[0], v1[1], v1[2]);
      const l2 = Math.hypot(v2[0], v2[1], v2[2]);
      if (l1 < 1e-6 || l2 < 1e-6) continue;
      const u1: [number, number, number] = [v1[0] / l1, v1[1] / l1, v1[2] / l1];
      const u2: [number, number, number] = [v2[0] / l2, v2[1] / l2, v2[2] / l2];
      const cosDefl = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1] + u1[2] * u2[2]));
      const defl = Math.acos(cosDefl);
      if (defl < 1e-4) {
        exactLen += l1;
        sampled.push(b);
        prevAnchor = b;
        continue;
      }

      const tanHalf = Math.tan(0.5 * defl);
      // l1 is already the remaining length from previous exit tangent t1; l2 is full length to next corner.
      const maxSetback = Math.min(0.88 * l1, 0.45 * l2);
      const maxFeasibleR = maxSetback / tanHalf;
      const filletR = Math.min(br.minBendRadiusMM * 1.15, maxFeasibleR);
      const setback = filletR * tanHalf;
      minObsR = Math.min(minObsR, filletR);

      // Tangent entry point t0 on (a -> b) and exit point t1 on (b -> c)
      const t0: Vec3Tuple = [b[0] - u1[0] * setback, b[1] - u1[1] * setback, b[2] - u1[2] * setback];
      const t1: Vec3Tuple = [b[0] + u2[0] * setback, b[1] + u2[1] * setback, b[2] + u2[2] * setback];
      exactLen += Math.hypot(t0[0] - a[0], t0[1] - a[1], t0[2] - a[2]);
      exactLen += filletR * defl;

      // Build exact circular arc basis in the bend plane
      const bisRaw: [number, number, number] = [u2[0] - u1[0], u2[1] - u1[1], u2[2] - u1[2]];
      const bisLen = Math.hypot(bisRaw[0], bisRaw[1], bisRaw[2]) || 1;
      const inPlaneNormal: [number, number, number] = [bisRaw[0] / bisLen, bisRaw[1] / bisLen, bisRaw[2] / bisLen];
      // Perpendicular to u1 lying in the bend plane toward u2
      const dot1 = inPlaneNormal[0] * u1[0] + inPlaneNormal[1] * u1[1] + inPlaneNormal[2] * u1[2];
      const pRaw: [number, number, number] = [
        inPlaneNormal[0] - dot1 * u1[0],
        inPlaneNormal[1] - dot1 * u1[1],
        inPlaneNormal[2] - dot1 * u1[2],
      ];
      const pLen = Math.hypot(pRaw[0], pRaw[1], pRaw[2]) || 1;
      const nIn: [number, number, number] = [pRaw[0] / pLen, pRaw[1] / pLen, pRaw[2] / pLen];
      const center: [number, number, number] = [
        t0[0] + nIn[0] * filletR,
        t0[1] + nIn[1] * filletR,
        t0[2] + nIn[2] * filletR,
      ];

      sampled.push(t0);
      for (let s = 1; s <= segs; s++) {
        const phi = (defl * s) / segs;
        const px = center[0] + filletR * (-Math.cos(phi) * nIn[0] + Math.sin(phi) * u1[0]);
        const py = center[1] + filletR * (-Math.cos(phi) * nIn[1] + Math.sin(phi) * u1[1]);
        const pz = center[2] + filletR * (-Math.cos(phi) * nIn[2] + Math.sin(phi) * u1[2]);
        sampled.push([px, py, pz]);
      }
      prevAnchor = t1;
    }

    const lastPt = pts[pts.length - 1];
    exactLen += Math.hypot(lastPt[0] - prevAnchor[0], lastPt[1] - prevAnchor[1], lastPt[2] - prevAnchor[2]);
    sampled.push(lastPt);

    let tessLen = 0;
    for (let k = 0; k + 1 < sampled.length; k++) {
      tessLen += Math.hypot(
        sampled[k + 1][0] - sampled[k][0],
        sampled[k + 1][1] - sampled[k][1],
        sampled[k + 1][2] - sampled[k][2],
      );
    }

    // Check exact continuous minimum obstacle clearance along every segment of the routed curve
    // (accounting for cable outer radius) using O(1) analytic segment-to-AABB signed distance.
    let minObsClear = Infinity;
    const cableRad = 0.5 * br.outerDiameterMM;
    if (obstacles.length > 0) {
      if (sampled.length === 1) {
        for (const obs of obstacles) {
          const d = pointToAabbDist(sampled[0], obs.minMM, obs.maxMM) - cableRad;
          if (d < minObsClear) minObsClear = d;
        }
      } else {
        for (let k = 0; k + 1 < sampled.length; k++) {
          const p0 = sampled[k];
          const p1 = sampled[k + 1];
          for (const obs of obstacles) {
            const d = signedSegmentToAabbDist(p0, p1, obs.minMM, obs.maxMM) - cableRad;
            if (d < minObsClear) minObsClear = d;
          }
        }
      }
    }
    if (!Number.isFinite(minObsClear)) minObsClear = 999;

    const slackRatio = br.slackRatio ?? 0.05;
    const slackMM = exactLen * slackRatio;
    const effMinR = Number.isFinite(minObsR) ? +minObsR.toFixed(3) : 999;
    const bendRadiusOk = effMinR >= br.minBendRadiusMM - 1e-4;
    const obstacleClear = minObsClear >= 0;

    routed.push({
      branchId: br.branchId,
      fromConnector: br.fromConnector,
      toConnector: br.toConnector,
      gaugeAwg: br.gaugeAwg,
      colorHex: br.colorHex,
      sampledCurveMM: sampled,
      exactArcLengthMM: +exactLen.toFixed(3),
      tessellatedLengthMM: +tessLen.toFixed(3),
      lengthErrorMM: +Math.abs(exactLen - tessLen).toFixed(4),
      slackMM: +slackMM.toFixed(2),
      cutLengthMM: +(exactLen + slackMM).toFixed(2),
      minObservedBendRadiusMM: effMinR,
      bendRadiusOk,
      obstacleClearanceMM: +minObsClear.toFixed(2),
      obstacleClear,
    });
  }

  const totalExactLengthMM = +routed.reduce((s, b) => s + b.exactArcLengthMM, 0).toFixed(2);
  const totalCutLengthMM = +routed.reduce((s, b) => s + b.cutLengthMM, 0).toFixed(2);
  const maxLengthErrorMM = +Math.max(...routed.map(b => b.lengthErrorMM)).toFixed(4);
  const bendRadiusViolations = routed.filter(b => !b.bendRadiusOk).length;
  const obstacleViolations = routed.filter(b => !b.obstacleClear).length;

  return {
    harnessId,
    spliceNodeMM,
    branches: routed,
    totalExactLengthMM,
    totalCutLengthMM,
    maxLengthErrorMM,
    bendRadiusViolations,
    obstacleViolations,
    allValid: bendRadiusViolations === 0 && obstacleViolations === 0 && maxLengthErrorMM < 0.5,
  };
}

/**
 * Generates a 2D manufacturing Harness Nailboard Drawing SVG showing the flattened trunk & branches
 * to scale, splice node, connector pin labels, exact arc & cut lengths, and bend radius compliance.
 */
export function generateHarnessNailboardSvg(
  report: MultiBranchHarnessReport,
  meta?: { readonly clearanceSummary?: string; readonly thermalSummary?: string },
): string {
  const W = 520, H = 250;
  const cx = 135, cy = 128;
  const maxLen = Math.max(40, ...report.branches.map(b => b.exactArcLengthMM));
  const scale = 235 / maxLen;
  const anglesDeg = [-32, 0, 32, -55, 55];

  const markup: string[] = [];
  // Main trunk from power entry to splice node
  markup.push(`<line x1="36" y1="${cy}" x2="${cx}" y2="${cy}" stroke="#e2e8f0" stroke-width="5" stroke-linecap="round"/>`);
  markup.push(`<rect x="18" y="${cy - 10}" width="22" height="20" rx="3" fill="#334155" stroke="#94a3b8" stroke-width="1.2"/>`);
  markup.push(`<text x="29" y="${cy + 3}" fill="#f8fafc" font-family="monospace" font-size="8" text-anchor="middle">J0</text>`);

  report.branches.forEach((br, idx) => {
    const ang = ((anglesDeg[idx % anglesDeg.length]) * Math.PI) / 180;
    const lenPx = Math.max(55, br.exactArcLengthMM * scale);
    const ex = cx + Math.cos(ang) * lenPx;
    const ey = cy + Math.sin(ang) * lenPx;
    const mx = cx + Math.cos(ang) * (lenPx * 0.52);
    const my = cy + Math.sin(ang) * (lenPx * 0.52) - 6;

    markup.push(`<line x1="${cx}" y1="${cy}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${br.colorHex}" stroke-width="3.2" stroke-linecap="round"/>`);
    markup.push(`<rect x="${(ex - 4).toFixed(1)}" y="${(ey - 8).toFixed(1)}" width="48" height="16" rx="3" fill="#1e293b" stroke="${br.colorHex}" stroke-width="1.2"/>`);
    markup.push(`<text x="${(ex + 20).toFixed(1)}" y="${(ey + 3).toFixed(1)}" fill="#f8fafc" font-family="monospace" font-size="8" text-anchor="middle">${br.toConnector}</text>`);
    markup.push(`<text x="${mx.toFixed(1)}" y="${my.toFixed(1)}" fill="#cbd5e1" font-family="monospace" font-size="8" text-anchor="middle">${br.branchId} · ${br.exactArcLengthMM.toFixed(1)}mm (cut ${br.cutLengthMM.toFixed(1)}) · AWG${br.gaugeAwg}</text>`);
  });

  // Splice node marker
  markup.push(`<circle cx="${cx}" cy="${cy}" r="7" fill="#f59e0b" stroke="#fef3c7" stroke-width="1.5"/>`);
  markup.push(`<text x="${cx}" y="${cy - 12}" fill="#fde68a" font-family="monospace" font-size="8.5" text-anchor="middle">SPL-1</text>`);

  const footer = [
    meta?.clearanceSummary ?? `Bend R viol: ${report.bendRadiusViolations}`,
    meta?.thermalSummary ?? `Err: ${report.maxLengthErrorMM} mm`,
  ].join(' · ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="14" y="20" fill="#f8fafc" font-family="monospace" font-size="11" font-weight="bold">NAILBOARD · ${report.harnessId} · ${report.branches.length} BRANCHES · TOTAL ${report.totalExactLengthMM} mm (CUT ${report.totalCutLengthMM} mm)</text>`,
    `<rect x="10" y="30" width="${W - 20}" height="${H - 56}" rx="4" fill="#111827" stroke="#334155" stroke-width="1" stroke-dasharray="4,4"/>`,
    ...markup,
    `<text x="14" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="9">${footer}</text>`,
    `</svg>`,
  ].join('');
}

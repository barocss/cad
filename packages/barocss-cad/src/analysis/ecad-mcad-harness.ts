// #1565: ECAD–MCAD Bidirectional Co-Design — PCB Clearance, Thermal Path & 3D Wire Harness Routing
import type { Point } from '../types.js';

export type Vec3Tuple = Readonly<Point>;

export interface PcbComponentBox {
  readonly refDes: string;
  readonly minMM: Vec3Tuple;
  readonly maxMM: Vec3Tuple;
  readonly powerW?: number;
  readonly maxJunctionTempC?: number;
}

export interface EnclosureKeepoutBox {
  readonly id: string;
  readonly minMM: Vec3Tuple;
  readonly maxMM: Vec3Tuple;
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

function aabbDistance(aMin: Vec3Tuple, aMax: Vec3Tuple, bMin: Vec3Tuple, bMax: Vec3Tuple): number {
  const dx = Math.max(0, Math.max(aMin[0] - bMax[0], bMin[0] - aMax[0]));
  const dy = Math.max(0, Math.max(aMin[1] - bMax[1], bMin[1] - aMax[1]));
  const dz = Math.max(0, Math.max(aMin[2] - bMax[2], bMin[2] - aMax[2]));
  if (dx === 0 && dy === 0 && dz === 0) {
    // Intersecting: return negative penetration depth
    const ox = Math.min(aMax[0], bMax[0]) - Math.max(aMin[0], bMin[0]);
    const oy = Math.min(aMax[1], bMax[1]) - Math.max(aMin[1], bMin[1]);
    const oz = Math.min(aMax[2], bMax[2]) - Math.max(aMin[2], bMin[2]);
    return -Math.min(ox, oy, oz);
  }
  return Math.hypot(dx, dy, dz);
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
  const pts: Vec3Tuple[] = [spec.from, ...(spec.waypoints ?? []), spec.to];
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
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]);
    if (l1 > 1e-6 && l2 > 1e-6) {
      bendCount++;
      // Max inscribed circular fillet radius supported by adjacent segments
      const maxFilletR = 0.5 * Math.min(l1, l2);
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
  readonly domain: 'outline' | 'mounting-hole' | 'keepout';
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
  const changes: EcadMcadSyncChange[] = [];
  if (Math.abs(ecad.widthMM - mcad.widthMM) > tolMM || Math.abs(ecad.heightMM - mcad.heightMM) > tolMM) {
    changes.push({
      domain: 'outline',
      action: 'modified',
      targetId: 'BOARD_OUTLINE',
      detail: `${ecad.widthMM}×${ecad.heightMM} mm → ${mcad.widthMM}×${mcad.heightMM} mm`,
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
    if (!ek && mk) changes.push({ domain: 'keepout', action: 'added', targetId: id, detail: 'new MCAD height keepout' });
    else if (ek && !mk) changes.push({ domain: 'keepout', action: 'removed', targetId: id, detail: 'keepout removed' });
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

function pointToAabbDist(p: Vec3Tuple, bMin: Vec3Tuple, bMax: Vec3Tuple): number {
  const dx = Math.max(0, bMin[0] - p[0], p[0] - bMax[0]);
  const dy = Math.max(0, bMin[1] - p[1], p[1] - bMax[1]);
  const dz = Math.max(0, bMin[2] - p[2], p[2] - bMax[2]);
  if (dx === 0 && dy === 0 && dz === 0) {
    return -Math.min(p[0] - bMin[0], bMax[0] - p[0], p[1] - bMin[1], bMax[1] - p[1], p[2] - bMin[2], bMax[2] - p[2]);
  }
  return Math.hypot(dx, dy, dz);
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
  const segs = Math.max(6, Math.floor(arcSegmentsPerBend));
  const routed: RoutedHarnessBranch[] = [];

  for (const br of branches) {
    if (!(Number.isFinite(br.minBendRadiusMM) && br.minBendRadiusMM > 0)) {
      throw new RangeError(`Branch ${br.branchId}: minBendRadiusMM must be > 0`);
    }
    if (br.waypoints.length < 2) {
      throw new RangeError(`Branch ${br.branchId}: requires at least 2 waypoints`);
    }
    const pts = br.waypoints;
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

    // Check continuous minimum obstacle clearance along every segment of the routed curve
    // (accounting for cable outer radius) so straight spans passing through walls are always caught.
    let minObsClear = Infinity;
    const cableRad = 0.5 * br.outerDiameterMM;
    for (let k = 0; k < sampled.length; k++) {
      const p0 = sampled[k];
      for (const obs of obstacles) {
        const d = pointToAabbDist(p0, obs.minMM, obs.maxMM) - cableRad;
        if (d < minObsClear) minObsClear = d;
      }
      if (k + 1 < sampled.length) {
        const p1 = sampled[k + 1];
        const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        const steps = Math.max(1, Math.ceil(segLen / 1.5));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const q: Vec3Tuple = [
            p0[0] + (p1[0] - p0[0]) * t,
            p0[1] + (p1[1] - p0[1]) * t,
            p0[2] + (p1[2] - p0[2]) * t,
          ];
          for (const obs of obstacles) {
            const d = pointToAabbDist(q, obs.minMM, obs.maxMM) - cableRad;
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

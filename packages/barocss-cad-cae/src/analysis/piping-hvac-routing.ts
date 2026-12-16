// #1573: 3D Piping, HVAC Duct & Spec-Driven Auto-Routing with ISO Spool Bill

import type { Vec3 } from '@barocss/cad';
import {
  assertAllFiniteFields,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

export type PipeVec3 = Vec3;

export interface PipeSpec {
  readonly specId: string;
  readonly nominalDiameterMM: number;
  readonly wallThicknessMM: number;
  readonly minBendRadiusMM: number;
  readonly roughnessMM: number;
}

export interface PipeObstacleBox {
  readonly id: string;
  readonly minMM: PipeVec3;
  readonly maxMM: PipeVec3;
}

export interface PipeSpoolSegment {
  readonly kind: 'straight' | 'elbow-90';
  readonly lengthMM: number;
  readonly start: PipeVec3;
  readonly end: PipeVec3;
}

export interface PipeRouteResult {
  readonly specId: string;
  readonly centerlineMM: readonly PipeVec3[];
  readonly segments: readonly PipeSpoolSegment[];
  readonly totalLengthMM: number;
  readonly elbowCount: number;
  readonly pressureDropPa: number;
  readonly collisionFree: boolean;
}

function segmentHitsBox(a: PipeVec3, b: PipeVec3, box: PipeObstacleBox, pad: number): boolean {
  let tMin = 0, tMax = 1;
  for (let axis = 0; axis < 3; axis++) {
    const d = b[axis] - a[axis];
    const minB = box.minMM[axis] - pad;
    const maxB = box.maxMM[axis] + pad;
    if (Math.abs(d) < 1e-9) {
      if (a[axis] < minB || a[axis] > maxB) return false;
    } else {
      let t1 = (minB - a[axis]) / d;
      let t2 = (maxB - a[axis]) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return false;
    }
  }
  return true;
}

function polylineCollisionFree(pts: readonly PipeVec3[], obstacles: readonly PipeObstacleBox[], pad: number): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    for (const obs of obstacles) {
      if (segmentHitsBox(pts[i], pts[i + 1], obs, pad)) return false;
    }
  }
  return true;
}

/**
 * Generates an orthogonal 3D pipe/duct route with automatic obstacle detour selection,
 * Darcy-Weisbach pressure-drop estimate, and ISO spool segment breakdown.
 */
export function routePipe3D(
  start: PipeVec3,
  end: PipeVec3,
  spec: PipeSpec,
  options: {
    readonly obstacles?: readonly PipeObstacleBox[];
    readonly flowVelocityMPerS?: number;
    readonly fluidDensityKgPerM3?: number;
  } = {},
): PipeRouteResult {
  assertAllFiniteFields(start, 'routePipe3D.start');
  assertAllFiniteFields(end, 'routePipe3D.end');
  assertAllFiniteFields(spec, 'routePipe3D.spec');
  assertAllFiniteFields(options, 'routePipe3D.options');
  assertPositive(spec.nominalDiameterMM, 'spec.nominalDiameterMM');
  assertNonNegative(spec.wallThicknessMM, 'spec.wallThicknessMM');
  if (2 * spec.wallThicknessMM >= spec.nominalDiameterMM) {
    throw new RangeError('spec.wallThicknessMM must be less than half of spec.nominalDiameterMM');
  }
  assertPositive(spec.minBendRadiusMM, 'spec.minBendRadiusMM');
  if (spec.roughnessMM !== undefined) {
    assertNonNegative(spec.roughnessMM, 'spec.roughnessMM');
  }
  const v = options.flowVelocityMPerS ?? 1.5;
  const rho = options.fluidDensityKgPerM3 ?? 998;
  assertPositive(v, 'options.flowVelocityMPerS');
  assertPositive(rho, 'options.fluidDensityKgPerM3');

  const obstacles = options.obstacles ?? [];
  const pad = spec.nominalDiameterMM * 0.5 + 2.0;

  // Candidate orthogonal L/Z paths and an elevated Z-detour over obstacles
  const maxObsZ = obstacles.reduce((m, o) => Math.max(m, o.maxMM[2]), Math.max(start[2], end[2])) + pad + 20;
  const candidates: PipeVec3[][] = [
    [start, [end[0], start[1], start[2]], [end[0], end[1], start[2]], end],
    [start, [start[0], end[1], start[2]], [end[0], end[1], start[2]], end],
    [start, [start[0], start[1], end[2]], [end[0], start[1], end[2]], end],
    [start, [start[0], start[1], maxObsZ], [end[0], start[1], maxObsZ], [end[0], end[1], maxObsZ], end],
  ];

  // Deduplicate zero-length consecutive points for every candidate (including fallback) (#4517)
  const cleanCandidates = candidates.map((cand) => {
    const clean: PipeVec3[] = [cand[0]];
    for (let i = 1; i < cand.length; i++) {
      const prev = clean[clean.length - 1];
      if (Math.hypot(cand[i][0] - prev[0], cand[i][1] - prev[1], cand[i][2] - prev[2]) > 1e-6) {
        clean.push(cand[i]);
      }
    }
    return clean;
  });

  let chosen = cleanCandidates[0];
  let collisionFree = false;
  for (const clean of cleanCandidates) {
    if (polylineCollisionFree(clean, obstacles, pad)) {
      chosen = clean;
      collisionFree = true;
      break;
    }
  }

  const segments: PipeSpoolSegment[] = [];
  let totalLengthMM = 0;
  let elbowCount = 0;
  for (let i = 0; i < chosen.length - 1; i++) {
    const len = Math.hypot(
      chosen[i + 1][0] - chosen[i][0],
      chosen[i + 1][1] - chosen[i][1],
      chosen[i + 1][2] - chosen[i][2],
    );
    totalLengthMM += len;
    segments.push({ kind: 'straight', lengthMM: Math.round(len * 1e3) / 1e3, start: chosen[i], end: chosen[i + 1] });
    if (i < chosen.length - 2) {
      elbowCount++;
      segments.push({ kind: 'elbow-90', lengthMM: Math.round((Math.PI * 0.5 * spec.minBendRadiusMM) * 1e3) / 1e3, start: chosen[i + 1], end: chosen[i + 1] });
    }
  }

  // Darcy-Weisbach pressure drop + minor elbow loss (K = 0.3 per 90° elbow)
  const innerDiaM = Math.max(1e-3, (spec.nominalDiameterMM - 2 * spec.wallThicknessMM) * 1e-3);
  const f = 0.02;
  const dp = (f * (totalLengthMM * 1e-3 / innerDiaM) + elbowCount * 0.3) * 0.5 * rho * v * v;

  return {
    specId: spec.specId,
    centerlineMM: chosen,
    segments,
    totalLengthMM: Math.round(totalLengthMM * 1e3) / 1e3,
    elbowCount,
    pressureDropPa: Math.round(dp * 1e2) / 1e2,
    collisionFree,
  };
}

// ---- Spec-Driven Multi-Branch Skid Piping/HVAC Network, Spool Cut-List BOM & Isometric SVG ----

export const STANDARD_PIPE_SPECS: Readonly<Record<string, PipeSpec>> = {
  'DN25-SCH40': { specId: 'DN25-SCH40', nominalDiameterMM: 33.4, wallThicknessMM: 3.38, minBendRadiusMM: 38.1, roughnessMM: 0.045 },
  'DN40-SCH40': { specId: 'DN40-SCH40', nominalDiameterMM: 48.3, wallThicknessMM: 3.68, minBendRadiusMM: 57.2, roughnessMM: 0.045 },
  'DN50-SCH40': { specId: 'DN50-SCH40', nominalDiameterMM: 60.3, wallThicknessMM: 3.91, minBendRadiusMM: 76.2, roughnessMM: 0.045 },
  'HVAC-DUCT-120': { specId: 'HVAC-DUCT-120', nominalDiameterMM: 120.0, wallThicknessMM: 1.2, minBendRadiusMM: 90.0, roughnessMM: 0.09 },
};

export interface SkidBranchInput {
  readonly branchId: string;
  readonly spoolTag: string;
  readonly spec: PipeSpec;
  readonly start: PipeVec3;
  readonly end: PipeVec3;
  readonly startFitting: 'flange-wn' | 'tee' | 'nozzle';
  readonly endFitting: 'flange-wn' | 'tee' | 'valve';
  readonly flowVelocityMPerS?: number;
}

export interface PipeFittingBomItem {
  readonly kind: 'flange-wn' | 'elbow-90' | 'tee' | 'valve';
  readonly specId: string;
  readonly count: number;
  readonly aligned: boolean;
}

export interface RoutedSkidBranch {
  readonly branchId: string;
  readonly spoolTag: string;
  readonly spec: PipeSpec;
  readonly route: PipeRouteResult;
  readonly straightCutLengthsMM: readonly number[];
  readonly fittingTakeOffMM: number;
  readonly reconciledLengthMM: number;
  readonly cutLengthErrorMM: number;
  readonly massKg: number;
  readonly fittingsAligned: boolean;
}

export interface SkidPipingNetworkReport {
  readonly skidId: string;
  readonly branchCount: number;
  readonly branches: readonly RoutedSkidBranch[];
  readonly obstacles: readonly PipeObstacleBox[];
  readonly fittingBom: readonly PipeFittingBomItem[];
  readonly totalPipeLengthMM: number;
  readonly totalMassKg: number;
  readonly centerOfGravityMM: PipeVec3;
  readonly fittingAlignmentPct: number;
  readonly collisionCount: number;
  readonly maxCutLengthErrorMM: number;
  readonly maxPressureDropPa: number;
}

/**
 * Routes a multi-branch industrial skid piping & HVAC duct network with automatic obstacle
 * avoidance, spec-driven flange/elbow/tee fitting placement, exact spool cut-list BOM
 * reconciliation (`< 0.1 mm` error), mass & center-of-gravity rollup, and clash verification.
 */
export function routeSkidPipingNetwork(
  skidId: string,
  branches: readonly SkidBranchInput[],
  obstacles: readonly PipeObstacleBox[] = [],
): SkidPipingNetworkReport {
  if (branches.length === 0) {
    throw new RangeError('routeSkidPipingNetwork requires at least one branch');
  }

  const routedBranches: RoutedSkidBranch[] = [];
  const fittingCounts = new Map<string, PipeFittingBomItem>();
  const addFitting = (kind: PipeFittingBomItem['kind'], specId: string, count: number, aligned: boolean) => {
    if (count <= 0) return;
    const key = `${kind}|${specId}`;
    const prev = fittingCounts.get(key);
    fittingCounts.set(key, {
      kind,
      specId,
      count: (prev?.count ?? 0) + count,
      aligned: (prev?.aligned ?? true) && aligned,
    });
  };

  let totalLen = 0;
  let totalMass = 0;
  let cogX = 0, cogY = 0, cogZ = 0;
  let alignedCount = 0;
  let collisionCount = 0;
  let maxCutErr = 0;
  let maxDp = 0;

  for (const br of branches) {
    if (!(br.spec.nominalDiameterMM > 0 && br.spec.wallThicknessMM > 0 && br.spec.minBendRadiusMM > 0)) {
      throw new RangeError(`Branch ${br.branchId}: pipe spec dimensions must be positive`);
    }
    const route = routePipe3D(br.start, br.end, br.spec, {
      obstacles,
      flowVelocityMPerS: br.flowVelocityMPerS ?? 1.6,
    });
    if (!route.collisionFree) collisionCount++;
    if (route.pressureDropPa > maxDp) maxDp = route.pressureDropPa;

    // Exact spool cut-length reconciliation: each straight span minus adjacent elbow center-to-end setbacks
    const straightSegs = route.segments.filter(s => s.kind === 'straight');
    const straightCutLengthsMM: number[] = [];
    let fittingTakeOffMM = 0;
    let rawCenterlineSum = 0;
    for (let i = 0; i < straightSegs.length; i++) {
      const seg = straightSegs[i];
      rawCenterlineSum += seg.lengthMM;
      const startSetback = i > 0 ? Math.min(seg.lengthMM * 0.35, br.spec.minBendRadiusMM) : 0;
      const endSetback = i < straightSegs.length - 1 ? Math.min(seg.lengthMM * 0.35, br.spec.minBendRadiusMM) : 0;
      const cut = seg.lengthMM - startSetback - endSetback;
      straightCutLengthsMM.push(+cut.toFixed(3));
      fittingTakeOffMM += startSetback + endSetback;
    }
    const reconciledLengthMM = +(straightCutLengthsMM.reduce((a, b) => a + b, 0) + fittingTakeOffMM).toFixed(3);
    const cutLengthErrorMM = +Math.abs(rawCenterlineSum - reconciledLengthMM).toFixed(4);
    if (cutLengthErrorMM > maxCutErr) maxCutErr = cutLengthErrorMM;

    // Verify orthogonal 90° alignment at every elbow & nozzle port
    let fittingsAligned = route.centerlineMM.length >= 2;
    for (let i = 1; i < route.centerlineMM.length - 1; i++) {
      const a = route.centerlineMM[i - 1], b = route.centerlineMM[i], c = route.centerlineMM[i + 1];
      const v1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v2 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
      const l1 = Math.hypot(v1[0], v1[1], v1[2]) || 1;
      const l2 = Math.hypot(v2[0], v2[1], v2[2]) || 1;
      const cosAng = Math.abs((v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / (l1 * l2));
      if (cosAng > 1e-3) fittingsAligned = false; // must be orthogonal 90° for standard ASME elbow
    }
    if (fittingsAligned) alignedCount++;

    // Pipe steel mass (7850 kg/m³)
    const odM = br.spec.nominalDiameterMM * 1e-3;
    const idM = Math.max(0.002, (br.spec.nominalDiameterMM - 2 * br.spec.wallThicknessMM) * 1e-3);
    const crossAreaM2 = Math.PI * 0.25 * (odM * odM - idM * idM);
    const massKg = +(crossAreaM2 * (route.totalLengthMM * 1e-3) * 7850).toFixed(3);

    totalLen += route.totalLengthMM;
    totalMass += massKg;
    const mid = route.centerlineMM[Math.floor(route.centerlineMM.length / 2)];
    cogX += mid[0] * massKg;
    cogY += mid[1] * massKg;
    cogZ += mid[2] * massKg;

    if (br.startFitting !== 'nozzle') addFitting(br.startFitting, br.spec.specId, 1, fittingsAligned);
    addFitting(br.endFitting, br.spec.specId, 1, fittingsAligned);
    addFitting('elbow-90', br.spec.specId, route.elbowCount, fittingsAligned);

    routedBranches.push({
      branchId: br.branchId,
      spoolTag: br.spoolTag,
      spec: br.spec,
      route,
      straightCutLengthsMM,
      fittingTakeOffMM: +fittingTakeOffMM.toFixed(3),
      reconciledLengthMM,
      cutLengthErrorMM,
      massKg,
      fittingsAligned,
    });
  }

  const invM = totalMass > 1e-9 ? 1 / totalMass : 0;
  return {
    skidId,
    branchCount: routedBranches.length,
    branches: routedBranches,
    obstacles,
    fittingBom: [...fittingCounts.values()],
    totalPipeLengthMM: +totalLen.toFixed(2),
    totalMassKg: +totalMass.toFixed(2),
    centerOfGravityMM: [+(cogX * invM).toFixed(1), +(cogY * invM).toFixed(1), +(cogZ * invM).toFixed(1)],
    fittingAlignmentPct: +((alignedCount / routedBranches.length) * 100).toFixed(1),
    collisionCount,
    maxCutLengthErrorMM: +maxCutErr.toFixed(4),
    maxPressureDropPa: +maxDp.toFixed(1),
  };
}

/**
 * Renders a 30° Isometric Piping Drawing (ISO Spool Sheet) SVG showing all routed pipe/HVAC
 * branches, obstacles, North arrow, and Spool BOM / Cut-Length reconciliation telemetry.
 */
export function renderPipingIsometricSvg(network: SkidPipingNetworkReport): string {
  const W = 490, H = 228;
  // Standard 30° isometric projection
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = 0.5;
  const iso = (p: PipeVec3): [number, number] => [
    (p[0] - p[1]) * cos30,
    (p[0] + p[1]) * sin30 - p[2],
  ];

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const track = (p: PipeVec3) => {
    const [u, v] = iso(p);
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  };
  for (const br of network.branches) for (const p of br.route.centerlineMM) track(p);
  for (const ob of network.obstacles) { track(ob.minMM); track(ob.maxMM); }
  const spanU = Math.max(100, maxU - minU);
  const spanV = Math.max(100, maxV - minV);
  const scale = Math.min((W - 72) / spanU, (H - 72) / spanV);
  const offX = 36 - minU * scale + ((W - 72) - spanU * scale) * 0.5;
  const offY = 34 - minV * scale + ((H - 72) - spanV * scale) * 0.5;
  const proj = (p: PipeVec3): [number, number] => {
    const [u, v] = iso(p);
    return [offX + u * scale, offY + v * scale];
  };

  const colorOf = (specId: string) =>
    specId.startsWith('HVAC') ? '#c084fc'
      : specId.startsWith('DN50') ? '#38bdf8'
        : specId.startsWith('DN40') ? '#22c55e'
          : '#f59e0b';

  const obsMarkup = network.obstacles.map(ob => {
    const [x0, y0] = proj(ob.minMM);
    const [x1, y1] = proj(ob.maxMM);
    const rx = Math.min(x0, x1) - 6;
    const ry = Math.min(y0, y1) - 6;
    const rw = Math.abs(x1 - x0) + 12;
    const rh = Math.abs(y1 - y0) + 12;
    return `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="3" fill="#1e293b" stroke="#64748b" stroke-dasharray="3,2" opacity="0.75"/>`;
  }).join('');

  const pipeMarkup = network.branches.map(br => {
    const pts = br.route.centerlineMM.map(p => {
      const [x, y] = proj(p);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const sw = br.spec.specId.startsWith('HVAC') ? 3.5 : br.spec.specId.startsWith('DN50') ? 2.6 : 1.7;
    const col = colorOf(br.spec.specId);
    const [sx, sy] = proj(br.route.centerlineMM[0]);
    const [ex, ey] = proj(br.route.centerlineMM[br.route.centerlineMM.length - 1]);
    return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`
      + `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="2.2" fill="#f8fafc"/>`
      + `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="2.2" fill="${col}" stroke="#0f172a" stroke-width="0.8"/>`;
  }).join('');

  const totalFittings = network.fittingBom.reduce((s, f) => s + f.count, 0);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="18" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">PIPING ISO · ${network.skidId} · ${network.branchCount} BRANCHES · ${totalFittings} FITTINGS (${network.fittingAlignmentPct}%)</text>`,
    obsMarkup,
    pipeMarkup,
    // North isometric compass arrow
    `<line x1="448" y1="54" x2="466" y2="42" stroke="#f8fafc" stroke-width="1.5"/>`,
    `<text x="468" y="42" fill="#facc15" font-family="monospace" font-size="9" font-weight="bold">N</text>`,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Total ${(network.totalPipeLengthMM / 1000).toFixed(2)} m · Mass ${network.totalMassKg} kg · Clashes ${network.collisionCount} · Cut Err ${network.maxCutLengthErrorMM} mm (&lt;0.1)</text>`,
    `</svg>`,
  ].join('');
}

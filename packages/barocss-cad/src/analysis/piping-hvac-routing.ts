// #1573: 3D Piping, HVAC Duct & Spec-Driven Auto-Routing with ISO Spool Bill

export type PipeVec3 = readonly [number, number, number];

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

  let chosen = candidates[0];
  let collisionFree = false;
  for (const cand of candidates) {
    // Deduplicate zero-length consecutive points
    const clean: PipeVec3[] = [cand[0]];
    for (let i = 1; i < cand.length; i++) {
      const prev = clean[clean.length - 1];
      if (Math.hypot(cand[i][0] - prev[0], cand[i][1] - prev[1], cand[i][2] - prev[2]) > 1e-6) {
        clean.push(cand[i]);
      }
    }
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
  const v = options.flowVelocityMPerS ?? 1.5;
  const rho = options.fluidDensityKgPerM3 ?? 998;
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

/**
 * 1-Call Manufacturing DFM & Automated Quote SDK (`@barocss/cad-cae/dfm`, M4.3).
 *
 * Accepts a raw `Brep`, `CadPartOutput`, `CadPartDocument`, or `Part` (`{ doc }`) and runs
 * process-specific deterministic B-Rep + analytic-surface + ray-cast wall-thickness checks
 * together with an itemized manufacturing quote and 1 / 10 / 100 quantity pricing tiers.
 */
import { brepMassProperties, tessellateBrep } from '@barocss/cad/brep';
import { evaluateCadPart, orthonormalBasis3, type Brep, type BrepMesh, type CadPartDocument, type CadPartOutput } from '@barocss/cad';
import { selectBody, type BodyQuery, type EdgeInfo, type FaceInfo } from '@barocss/cad/api';
import { assertOwnKey } from '../internal/validation.js';
import {
  DFM_MATERIALS,
  estimateAdditiveCost,
  estimateCncCost,
  estimateInjectionMoldingCost,
  estimateSheetMetalCost,
  type DfmMaterialId,
  type DfmMaterialSpec,
  type DfmPartCostInput,
  type ManufacturingCostEstimate,
} from './dfm-cost-estimator.js';

export type DfmProcess =
  | 'cnc-3axis'
  | 'cnc-5axis'
  | 'injection-mold'
  | 'sheet-metal'
  | 'fdm-3dp'
  | 'sla-3dp';

export type DfmFindingSeverity = 'error' | 'warning' | 'info';

export type DfmInput =
  | Brep
  | CadPartOutput
  | CadPartDocument
  | { readonly brep: Brep }
  | { readonly doc: CadPartDocument };

export interface DfmAnalyzeOptions {
  readonly process: DfmProcess;
  readonly material?: DfmMaterialId | DfmMaterialSpec;
  readonly quantity?: number;
  /** Mold pull / CNC setup axis direction (default `[0, 0, 1]`). */
  readonly pullDirection?: readonly [number, number, number];
  /** 3D printing build direction (default `[0, 0, 1]`). */
  readonly buildDirection?: readonly [number, number, number];
  /** Minimum allowable wall thickness (mm). */
  readonly minWallMm?: number;
  /** Maximum nominal wall thickness before sink-mark warning (mm, injection-mold). */
  readonly maxWallMm?: number;
  /** Minimum internal concave corner radius for CNC milling (mm). */
  readonly minToolRadiusMm?: number;
  /** Minimum draft angle for injection molding (degrees). */
  readonly minDraftDeg?: number;
  /** Maximum self-supporting overhang angle from vertical for 3DP (degrees). */
  readonly maxOverhangDeg?: number;
  /** Maximum unsupported horizontal bridge span for 3DP (mm). */
  readonly maxBridgeMm?: number;
  /** Minimum drilled/printed/punched hole diameter (mm). */
  readonly minHoleDiaMm?: number;
  /** Maximum hole length-to-diameter ratio for CNC drilling. */
  readonly maxHoleLdRatio?: number;
  /** Maximum pocket depth-to-width ratio for CNC milling. */
  readonly maxPocketAspect?: number;
  /** Minimum internal sheet-metal bend radius as a multiple of sheet thickness. */
  readonly minBendRadiusFactor?: number;
  /** Minimum sheet-metal hole-to-edge clearance as a multiple of sheet thickness. */
  readonly minHoleEdgeFactor?: number;
  /** Minimum sheet-metal hole-to-bend clearance as a multiple of sheet thickness. */
  readonly minHoleBendFactor?: number;
}

export interface DfmFinding {
  readonly id: string;
  readonly code: string;
  readonly severity: DfmFindingSeverity;
  readonly title: string;
  readonly detail: string;
  readonly suggestion: string;
  readonly measured: number;
  readonly limit: number;
  readonly unit: string;
  readonly faceNames?: readonly string[];
  readonly edgeNames?: readonly string[];
  readonly point?: readonly [number, number, number];
}

export interface DfmGeometryMetrics {
  readonly boundingBoxMm: readonly [number, number, number];
  readonly partVolumeMm3: number;
  readonly surfaceAreaMm2: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly boreCount: number;
  readonly bossCount: number;
  readonly minWallMm: number;
  readonly maxWallMm: number;
  readonly nominalWallMm: number;
  readonly worstDraftDeg: number | null;
  readonly worstOverhangDeg: number | null;
  readonly minInternalRadiusMm: number | null;
}

export interface DfmQuoteTier {
  readonly quantity: number;
  readonly unitPriceUsd: number;
  readonly totalPriceUsd: number;
  readonly leadTimeDays: number;
}

export interface DfmQuote {
  readonly process: DfmProcess;
  readonly materialId: string;
  readonly materialName: string;
  readonly quantity: number;
  readonly stockVolumeMm3: number;
  readonly partVolumeMm3: number;
  readonly removedVolumeMm3: number;
  readonly buyToFlyRatio: number;
  readonly estimatedSetups: number;
  readonly cycleTimeMinutes: number;
  readonly materialUsd: number;
  readonly machineUsd: number;
  readonly setupUsd: number;
  readonly toolingUsd: number;
  readonly unitPriceUsd: number;
  readonly totalPriceUsd: number;
  readonly tiers: readonly DfmQuoteTier[];
}

export interface DfmAnalysisReport {
  readonly ok: boolean;
  readonly process: DfmProcess;
  readonly manufacturabilityScore: number;
  readonly pass: boolean;
  readonly summary: string;
  readonly metrics: DfmGeometryMetrics;
  readonly findings: readonly DfmFinding[];
  readonly quote: DfmQuote;
}

interface ProcessDefaultSpec {
  readonly material: DfmMaterialId;
  readonly minWallMm: number;
  readonly maxWallMm: number;
  readonly minToolRadiusMm: number;
  readonly minDraftDeg: number;
  readonly maxOverhangDeg: number;
  readonly maxBridgeMm: number;
  readonly minHoleDiaMm: number;
  readonly maxHoleLdRatio: number;
  readonly maxPocketAspect: number;
  readonly minBendRadiusFactor: number;
  readonly minHoleEdgeFactor: number;
  readonly minHoleBendFactor: number;
}

export const DFM_PROCESS_DEFAULTS: Readonly<Record<DfmProcess, ProcessDefaultSpec>> = Object.freeze({
  'cnc-3axis': Object.freeze({
    material: 'aluminum-6061',
    minWallMm: 0.8,
    maxWallMm: 200,
    minToolRadiusMm: 1.5,
    minDraftDeg: 0,
    maxOverhangDeg: 90,
    maxBridgeMm: 1000,
    minHoleDiaMm: 2.0,
    maxHoleLdRatio: 4.0,
    maxPocketAspect: 4.0,
    minBendRadiusFactor: 0,
    minHoleEdgeFactor: 0,
    minHoleBendFactor: 0,
  }),
  'cnc-5axis': Object.freeze({
    material: 'aluminum-6061',
    minWallMm: 0.8,
    maxWallMm: 200,
    minToolRadiusMm: 1.0,
    minDraftDeg: 0,
    maxOverhangDeg: 90,
    maxBridgeMm: 1000,
    minHoleDiaMm: 1.5,
    maxHoleLdRatio: 6.0,
    maxPocketAspect: 6.0,
    minBendRadiusFactor: 0,
    minHoleEdgeFactor: 0,
    minHoleBendFactor: 0,
  }),
  'injection-mold': Object.freeze({
    material: 'abs',
    minWallMm: 1.0,
    maxWallMm: 4.5,
    minToolRadiusMm: 0.5,
    minDraftDeg: 1.5,
    maxOverhangDeg: 90,
    maxBridgeMm: 1000,
    minHoleDiaMm: 1.0,
    maxHoleLdRatio: 5.0,
    maxPocketAspect: 5.0,
    minBendRadiusFactor: 0,
    minHoleEdgeFactor: 0,
    minHoleBendFactor: 0,
  }),
  'sheet-metal': Object.freeze({
    material: 'steel-1018',
    minWallMm: 0.5,
    maxWallMm: 12.0,
    minToolRadiusMm: 0,
    minDraftDeg: 0,
    maxOverhangDeg: 90,
    maxBridgeMm: 1000,
    minHoleDiaMm: 1.5,
    maxHoleLdRatio: 10,
    maxPocketAspect: 10,
    minBendRadiusFactor: 0.8,
    minHoleEdgeFactor: 1.5,
    minHoleBendFactor: 2.0,
  }),
  'fdm-3dp': Object.freeze({
    material: 'abs',
    minWallMm: 1.2,
    maxWallMm: 200,
    minToolRadiusMm: 0,
    minDraftDeg: 0,
    maxOverhangDeg: 45,
    maxBridgeMm: 10.0,
    minHoleDiaMm: 2.0,
    maxHoleLdRatio: 20,
    maxPocketAspect: 20,
    minBendRadiusFactor: 0,
    minHoleEdgeFactor: 0,
    minHoleBendFactor: 0,
  }),
  'sla-3dp': Object.freeze({
    material: 'abs',
    minWallMm: 0.8,
    maxWallMm: 200,
    minToolRadiusMm: 0,
    minDraftDeg: 0,
    maxOverhangDeg: 45,
    maxBridgeMm: 5.0,
    minHoleDiaMm: 1.0,
    maxHoleLdRatio: 20,
    maxPocketAspect: 20,
    minBendRadiusFactor: 0,
    minHoleEdgeFactor: 0,
    minHoleBendFactor: 0,
  }),
});

const QUOTE_TIERS: readonly number[] = Object.freeze([1, 10, 100]);
const DEFAULT_UP: readonly [number, number, number] = Object.freeze([0, 0, 1]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unitVec(v: readonly [number, number, number] | undefined, fallback: readonly [number, number, number]): [number, number, number] {
  if (!v) return [fallback[0], fallback[1], fallback[2]];
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(Number.isFinite(l) && l > 1e-12)) return [fallback[0], fallback[1], fallback[2]];
  return [v[0] / l, v[1] / l, v[2] / l];
}

function resolveDfmBrep(input: DfmInput): Brep {
  if (!input || typeof input !== 'object') {
    throw new Error('analyzeDfm: expected a Brep, CadPartOutput, CadPartDocument, or Part instance.');
  }
  if ('format' in input && input.format === 'barocss-brep') return input;
  if ('brep' in input && input.brep && typeof input.brep === 'object' && input.brep.format === 'barocss-brep') {
    return input.brep;
  }
  if ('format' in input && input.format === 'barocss-cad-part') {
    const res = evaluateCadPart(input);
    if (!res.outputs.length) throw new Error('analyzeDfm: CadPartDocument evaluated to 0 solid outputs.');
    return res.outputs[0].brep;
  }
  if ('doc' in input && input.doc && typeof input.doc === 'object' && input.doc.format === 'barocss-cad-part') {
    const res = evaluateCadPart(input.doc);
    if (!res.outputs.length) throw new Error('analyzeDfm: Part evaluated to 0 solid outputs.');
    return res.outputs[0].brep;
  }
  throw new Error('analyzeDfm: unsupported input; pass a Brep, CadPartOutput, CadPartDocument, or Part.');
}

interface TriData {
  readonly faceName: string;
  readonly ax: number; readonly ay: number; readonly az: number;
  readonly e1x: number; readonly e1y: number; readonly e1z: number;
  readonly e2x: number; readonly e2y: number; readonly e2z: number;
  readonly nx: number; readonly ny: number; readonly nz: number;
  readonly cx: number; readonly cy: number; readonly cz: number;
  readonly area: number;
  readonly minX: number; readonly maxX: number;
  readonly minY: number; readonly maxY: number;
  readonly minZ: number; readonly maxZ: number;
}

interface WallThicknessReport {
  readonly minWallMm: number;
  readonly maxWallMm: number;
  readonly nominalWallMm: number;
  readonly thinWallFace: string | null;
  readonly thinWallPoint: readonly [number, number, number] | null;
  readonly thickWallFace: string | null;
  readonly thickWallPoint: readonly [number, number, number] | null;
  readonly minBounds: readonly [number, number, number];
  readonly maxBounds: readonly [number, number, number];
  readonly totalAreaMm2: number;
}

function rayHitTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  t: TriData,
): number {
  // Fast slab rejection along major direction sign
  if (dx === 0 && (ox < t.minX - 1e-6 || ox > t.maxX + 1e-6)) return -1;
  if (dy === 0 && (oy < t.minY - 1e-6 || oy > t.maxY + 1e-6)) return -1;
  if (dz === 0 && (oz < t.minZ - 1e-6 || oz > t.maxZ + 1e-6)) return -1;

  // Moller-Trumbore intersection
  const px = dy * t.e2z - dz * t.e2y;
  const py = dz * t.e2x - dx * t.e2z;
  const pz = dx * t.e2y - dy * t.e2x;
  const det = t.e1x * px + t.e1y * py + t.e1z * pz;
  if (Math.abs(det) < 1e-12) return -1;
  const invDet = 1 / det;
  const tx = ox - t.ax, ty = oy - t.ay, tz = oz - t.az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return -1;
  const qx = ty * t.e1z - tz * t.e1y;
  const qy = tz * t.e1x - tx * t.e1z;
  const qz = tx * t.e1y - ty * t.e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return -1;
  const dist = (t.e2x * qx + t.e2y * qy + t.e2z * qz) * invDet;
  return dist > 1e-3 ? dist : -1;
}

function measureWallThickness(brep: Brep, mesh: BrepMesh): WallThicknessReport {
  const faceNameMap = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
  const P = mesh.positions;
  const I = mesh.indices;
  const tris: TriData[] = [];
  const faceSamples = new Map<string, TriData[]>();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalAreaMm2 = 0;

  for (const mf of mesh.faces) {
    const fName = faceNameMap.get(mf.faceId) ?? mf.faceId;
    const fTris: TriData[] = [];
    for (let t = mf.indexOffset; t + 2 < mf.indexOffset + mf.indexCount; t += 3) {
      const o0 = I[t] * 3, o1 = I[t + 1] * 3, o2 = I[t + 2] * 3;
      const ax = P[o0], ay = P[o0 + 1], az = P[o0 + 2];
      const bx = P[o1], by = P[o1 + 1], bz = P[o1 + 2];
      const cx = P[o2], cy = P[o2 + 1], cz = P[o2 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const crx = e1y * e2z - e1z * e2y;
      const cry = e1z * e2x - e1x * e2z;
      const crz = e1x * e2y - e1y * e2x;
      const crLen = Math.hypot(crx, cry, crz);
      if (!(crLen > 1e-12)) continue;
      const area = 0.5 * crLen;
      totalAreaMm2 += area;
      const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx);
      const tMinY = Math.min(ay, by, cy), tMaxY = Math.max(ay, by, cy);
      const tMinZ = Math.min(az, bz, cz), tMaxZ = Math.max(az, bz, cz);
      if (tMinX < minX) minX = tMinX; if (tMaxX > maxX) maxX = tMaxX;
      if (tMinY < minY) minY = tMinY; if (tMaxY > maxY) maxY = tMaxY;
      if (tMinZ < minZ) minZ = tMinZ; if (tMaxZ > maxZ) maxZ = tMaxZ;
      const rec: TriData = {
        faceName: fName,
        ax, ay, az,
        e1x, e1y, e1z,
        e2x, e2y, e2z,
        nx: crx / crLen, ny: cry / crLen, nz: crz / crLen,
        cx: (ax + bx + cx) / 3, cy: (ay + by + cy) / 3, cz: (az + bz + cz) / 3,
        area,
        minX: tMinX, maxX: tMaxX, minY: tMinY, maxY: tMaxY, minZ: tMinZ, maxZ: tMaxZ,
      };
      tris.push(rec);
      fTris.push(rec);
    }
    if (fTris.length > 0) {
      // Sample up to 6 largest-area triangles per face for fast, deterministic O(F*T) thickness probing
      fTris.sort((u, v) => v.area - u.area);
      faceSamples.set(fName, fTris.slice(0, 6));
    }
  }

  const thicknessSamples: number[] = [];
  let minWall = Infinity;
  let maxWall = 0;
  let thinWallFace: string | null = null;
  let thinWallPoint: [number, number, number] | null = null;
  let thickWallFace: string | null = null;
  let thickWallPoint: [number, number, number] | null = null;

  for (const [, sampleTris] of faceSamples) {
    for (const s of sampleTris) {
      const dx = -s.nx, dy = -s.ny, dz = -s.nz;
      const ox = s.cx + dx * 1e-4, oy = s.cy + dy * 1e-4, oz = s.cz + dz * 1e-4;
      let bestDist = Infinity;
      let bestOpposite = false;
      for (let i = 0; i < tris.length; i++) {
        const cand = tris[i];
        if (cand === s) continue;
        const d = rayHitTriangle(ox, oy, oz, dx, dy, dz, cand);
        if (d > 0 && d < bestDist) {
          bestDist = d;
          // Opposite face exiting solid has outward normal aligned with our inward ray (dot > 0.25)
          bestOpposite = (dx * cand.nx + dy * cand.ny + dz * cand.nz) > 0.25;
        }
      }
      if (bestOpposite && Number.isFinite(bestDist) && bestDist > 1e-3) {
        // Inscribed-sphere (rolling-ball) shrinking: prevents thin rim faces (e.g. a 2.5 mm shell rim)
        // from reporting the 20 mm wall height as "wall thickness" when shooting along the wall axis!
        let localThickness = bestDist;
        for (let pass = 0; pass < 3; pass++) {
          const r = localThickness * 0.5;
          const mcx = s.cx + dx * r, mcy = s.cy + dy * r, mcz = s.cz + dz * r;
          let shrunk = localThickness;
          for (let i = 0; i < tris.length; i++) {
            const cand = tris[i];
            if (cand.faceName === s.faceName) continue;
            // Quick AABB sphere rejection
            if (mcx + r < cand.minX || mcx - r > cand.maxX || mcy + r < cand.minY || mcy - r > cand.maxY || mcz + r < cand.minZ || mcz - r > cand.maxZ) continue;
            // Check triangle centroid and vertices against current inscribed sphere
            const pts: readonly [number, number, number][] = [
              [cand.cx, cand.cy, cand.cz],
              [cand.ax, cand.ay, cand.az],
              [cand.ax + cand.e1x, cand.ay + cand.e1y, cand.az + cand.e1z],
              [cand.ax + cand.e2x, cand.ay + cand.e2y, cand.az + cand.e2z],
            ];
            for (const [qx, qy, qz] of pts) {
              const distToCenter = Math.hypot(qx - mcx, qy - mcy, qz - mcz);
              if (distToCenter < r - 1e-4) {
                const vx = qx - s.cx, vy = qy - s.cy, vz = qz - s.cz;
                const proj = vx * dx + vy * dy + vz * dz;
                if (proj > 1e-4) {
                  const dNew = (vx * vx + vy * vy + vz * vz) / (2 * proj);
                  if (dNew > 1e-3 && dNew < shrunk) shrunk = dNew;
                }
              }
            }
          }
          if (shrunk >= localThickness - 1e-3) break;
          localThickness = shrunk;
        }
        thicknessSamples.push(localThickness);
        if (localThickness < minWall) {
          minWall = localThickness;
          thinWallFace = s.faceName;
          thinWallPoint = [round3(s.cx), round3(s.cy), round3(s.cz)];
        }
        if (localThickness > maxWall) {
          maxWall = localThickness;
          thickWallFace = s.faceName;
          thickWallPoint = [round3(s.cx), round3(s.cy), round3(s.cz)];
        }
      }
    }
  }

  const sx = minX <= maxX ? maxX - minX : 0;
  const sy = minY <= maxY ? maxY - minY : 0;
  const sz = minZ <= maxZ ? maxZ - minZ : 0;
  if (thicknessSamples.length === 0) {
    const fallback = Math.max(0.01, Math.min(sx, sy, sz));
    return {
      minWallMm: fallback,
      maxWallMm: Math.max(sx, sy, sz),
      nominalWallMm: fallback,
      thinWallFace: null,
      thinWallPoint: null,
      thickWallFace: null,
      thickWallPoint: null,
      minBounds: [minX <= maxX ? minX : 0, minY <= maxY ? minY : 0, minZ <= maxZ ? minZ : 0],
      maxBounds: [minX <= maxX ? maxX : 0, minY <= maxY ? maxY : 0, minZ <= maxZ ? maxZ : 0],
      totalAreaMm2,
    };
  }

  thicknessSamples.sort((a, b) => a - b);
  const nominalWallMm = thicknessSamples[Math.floor(thicknessSamples.length * 0.5)];
  return {
    minWallMm: minWall,
    maxWallMm: maxWall,
    nominalWallMm,
    thinWallFace,
    thinWallPoint,
    thickWallFace,
    thickWallPoint,
    minBounds: [minX, minY, minZ],
    maxBounds: [maxX, maxY, maxZ],
    totalAreaMm2,
  };
}

function faceAxialSpan(f: FaceInfo, axis: readonly [number, number, number]): number {
  if (!f.bounds) return 0;
  const dx = f.bounds.max[0] - f.bounds.min[0];
  const dy = f.bounds.max[1] - f.bounds.min[1];
  const dz = f.bounds.max[2] - f.bounds.min[2];
  return Math.abs(dx * axis[0]) + Math.abs(dy * axis[1]) + Math.abs(dz * axis[2]);
}

function faceLateralSpan(f: FaceInfo, axis: readonly [number, number, number]): number {
  if (!f.bounds) return 0;
  const dx = f.bounds.max[0] - f.bounds.min[0];
  const dy = f.bounds.max[1] - f.bounds.min[1];
  const dz = f.bounds.max[2] - f.bounds.min[2];
  const axial = Math.abs(dx * axis[0]) + Math.abs(dy * axis[1]) + Math.abs(dz * axis[2]);
  return Math.max(0, Math.hypot(dx, dy, dz) - axial * 0.5);
}

function isFullCircularBore(f: FaceInfo, body: BodyQuery): boolean {
  if (f.surfaceKind !== 'cylinder' || !f.concave || f.radius === undefined) return false;
  const expectedCirc = 2 * Math.PI * f.radius;
  const h = f.axis ? faceAxialSpan(f, f.axis) : 0;
  if (!(h > 1e-4) || !(f.area && f.area > 0)) return false;
  // A cylindrical bore (even split into 2 half-cylinders by the kernel) has paired co-axial cylinders summing to ~2πr*h
  const coaxial = body.faces().bores().list().filter(other => {
    if (other.radius === undefined || !other.origin || !f.origin || !other.axis || !f.axis) return false;
    if (Math.abs(other.radius - f.radius!) > 0.05) return false;
    if (Math.abs(dot3(other.axis, f.axis)) < 0.99) return false;
    const rel = [other.origin[0] - f.origin[0], other.origin[1] - f.origin[1], other.origin[2] - f.origin[2]];
    const proj = dot3(rel, f.axis);
    const perp = Math.hypot(rel[0] - f.axis[0] * proj, rel[1] - f.axis[1] * proj, rel[2] - f.axis[2] * proj);
    return perp <= 0.1;
  });
  const totalArea = coaxial.reduce((acc, c) => acc + (c.area ?? 0), 0);
  const ratio = totalArea / Math.max(1e-6, expectedCirc * h);
  return ratio >= 0.85;
}

interface BoreGroup {
  readonly radius: number;
  readonly diameter: number;
  readonly depth: number;
  readonly axis: readonly [number, number, number];
  readonly origin: readonly [number, number, number];
  readonly centroid: readonly [number, number, number];
  readonly faceNames: readonly string[];
}

function groupCylindricalBores(body: BodyQuery): BoreGroup[] {
  const bores = body.faces().bores().list();
  const groups: {
    radius: number;
    axis: [number, number, number];
    origin: [number, number, number];
    faces: FaceInfo[];
  }[] = [];

  for (const f of bores) {
    if (f.radius === undefined || !f.axis || !f.origin) continue;
    const match = groups.find(g => {
      if (Math.abs(g.radius - f.radius!) > 0.05) return false;
      if (Math.abs(dot3(g.axis, f.axis!)) < 0.99) return false;
      const rel = [f.origin![0] - g.origin[0], f.origin![1] - g.origin[1], f.origin![2] - g.origin[2]];
      const proj = dot3(rel, g.axis);
      const perp = Math.hypot(rel[0] - g.axis[0] * proj, rel[1] - g.axis[1] * proj, rel[2] - g.axis[2] * proj);
      return perp <= 0.1;
    });
    if (match) match.faces.push(f);
    else groups.push({ radius: f.radius, axis: [f.axis[0], f.axis[1], f.axis[2]], origin: [f.origin[0], f.origin[1], f.origin[2]], faces: [f] });
  }

  const out: BoreGroup[] = [];
  for (const g of groups) {
    let minP = Infinity, maxP = -Infinity;
    let cx = 0, cy = 0, cz = 0;
    let totalArea = 0;
    for (const f of g.faces) {
      totalArea += f.area ?? 0;
      cx += f.centroid[0]; cy += f.centroid[1]; cz += f.centroid[2];
      if (f.bounds) {
        for (const x of [f.bounds.min[0], f.bounds.max[0]]) {
          for (const y of [f.bounds.min[1], f.bounds.max[1]]) {
            for (const z of [f.bounds.min[2], f.bounds.max[2]]) {
              const p = x * g.axis[0] + y * g.axis[1] + z * g.axis[2];
              if (p < minP) minP = p;
              if (p > maxP) maxP = p;
            }
          }
        }
      }
    }
    const depth = minP <= maxP ? maxP - minP : 0;
    const expectedFull = 2 * Math.PI * g.radius * depth;
    // Only treat >= 300° wrapped cylinders as drilled bores (quarter-cylinders are internal corner fillets!)
    if (expectedFull > 1e-6 && totalArea / expectedFull >= 0.82) {
      out.push({
        radius: g.radius,
        diameter: g.radius * 2,
        depth,
        axis: g.axis,
        origin: g.origin,
        centroid: [cx / g.faces.length, cy / g.faces.length, cz / g.faces.length],
        faceNames: g.faces.map(f => f.name),
      });
    }
  }
  return out;
}

function pointToSegmentDist2D(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): number {
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function buildQuote(
  process: DfmProcess,
  materialInput: DfmMaterialId | DfmMaterialSpec,
  quantity: number,
  bbox: readonly [number, number, number],
  partVolumeMm3: number,
  surfaceAreaMm2: number,
  wall: WallThicknessReport,
  derived: {
    setupCount: number;
    deepPocketsCount: number;
    sideActionsCount: number;
    bendCount: number;
    pierceCount: number;
    overhangFraction: number;
  },
): DfmQuote {
  const mat =
    typeof materialInput === 'string'
      ? assertOwnKey(DFM_MATERIALS, materialInput, 'DFM material')
      : materialInput;
  const qty = Math.max(1, Math.floor(quantity));
  const [sx, sy, sz] = bbox;
  const allowance = process === 'cnc-3axis' || process === 'cnc-5axis' ? 6 : 0;
  const stockVolumeMm3 = Math.max(partVolumeMm3, (sx + allowance) * (sy + allowance) * (sz + allowance));
  const removedVolumeMm3 = Math.max(0, stockVolumeMm3 - partVolumeMm3);
  const buyToFlyRatio = partVolumeMm3 > 1e-6 ? stockVolumeMm3 / partVolumeMm3 : 1;

  const makeInput = (q: number): DfmPartCostInput => ({
    boundingBoxMM: bbox,
    partVolumeMM3: partVolumeMm3,
    surfaceAreaMM2: surfaceAreaMm2,
    quantity: q,
    material: mat,
    cnc: {
      setupCount: derived.setupCount,
      deepPocketsCount: derived.deepPocketsCount,
      fiveAxisRequired: process === 'cnc-5axis',
    },
    injectionMold: {
      sideActionsCount: derived.sideActionsCount,
      wallThicknessMM: Math.max(0.8, Math.min(10, wall.nominalWallMm)),
    },
    sheetMetal: {
      sheetThicknessMM: Math.max(0.5, Math.min(12, wall.minWallMm)),
      bendCount: derived.bendCount,
      pierceCount: derived.pierceCount,
    },
    additive: {
      supportVolumeMM3: partVolumeMm3 * Math.min(0.65, 0.05 + derived.overhangFraction * 0.5),
      infillFraction: process === 'fdm-3dp' ? 0.25 : 1.0,
      layerHeightMM: process === 'fdm-3dp' ? 0.2 : 0.05,
    },
  });

  const estimateFor = (q: number): ManufacturingCostEstimate => {
    const inp = makeInput(q);
    switch (process) {
      case 'cnc-3axis':
      case 'cnc-5axis':
        return estimateCncCost(inp);
      case 'injection-mold':
        return estimateInjectionMoldingCost(inp);
      case 'sheet-metal':
        return estimateSheetMetalCost(inp);
      case 'fdm-3dp':
        return estimateAdditiveCost(inp, 'additive-fdm');
      case 'sla-3dp':
        return estimateAdditiveCost(inp, 'additive-sla');
    }
  };

  const est = estimateFor(qty);
  const tiers: DfmQuoteTier[] = QUOTE_TIERS.map(tQty => {
    const tEst = tQty === qty ? est : estimateFor(tQty);
    return {
      quantity: tQty,
      unitPriceUsd: round2(tEst.unitCostUSD),
      totalPriceUsd: round2(tEst.totalCostUSD),
      leadTimeDays: tEst.estimatedLeadTimeDays,
    };
  });

  return {
    process,
    materialId: mat.id,
    materialName: mat.name,
    quantity: qty,
    stockVolumeMm3: round2(stockVolumeMm3),
    partVolumeMm3: round2(partVolumeMm3),
    removedVolumeMm3: round2(removedVolumeMm3),
    buyToFlyRatio: round2(buyToFlyRatio),
    estimatedSetups: derived.setupCount,
    cycleTimeMinutes: round2(est.cycleTimeMinPerUnit),
    materialUsd: round2(est.materialCostPerUnitUSD),
    machineUsd: round2(est.machiningOrCycleCostPerUnitUSD),
    setupUsd: round2(est.setupCostPerUnitUSD),
    toolingUsd: round2(est.toolingCostTotalUSD),
    unitPriceUsd: round2(est.unitCostUSD),
    totalPriceUsd: round2(est.totalCostUSD),
    tiers,
  };
}

/**
 * 1-Call Manufacturing DFM & Automated Quote Analyzer (`@barocss/cad-cae/dfm`).
 * Runs exact B-Rep topological, analytic-surface, and ray-cast wall-thickness checks
 * for CNC 3/5-axis, Injection Molding, Sheet Metal, and FDM/SLA 3D Printing, plus an
 * itemized quote with 1 / 10 / 100 quantity tiers.
 */
export function analyzeDfm(brepOrPart: DfmInput, options: DfmAnalyzeOptions): DfmAnalysisReport {
  const process = options.process;
  const defs = assertOwnKey(DFM_PROCESS_DEFAULTS, process, 'process');

  const brep = resolveDfmBrep(brepOrPart);
  const mesh = tessellateBrep(brep);
  const body = selectBody(brep, mesh);
  const wall = measureWallThickness(brep, mesh);

  const bbox: [number, number, number] = [
    round3(wall.maxBounds[0] - wall.minBounds[0]),
    round3(wall.maxBounds[1] - wall.minBounds[1]),
    round3(wall.maxBounds[2] - wall.minBounds[2]),
  ];

  let partVolumeMm3 = 0;
  try {
    partVolumeMm3 = Math.max(0, brepMassProperties(brep, 1).volume);
  } catch {
    partVolumeMm3 = Math.max(0, bbox[0] * bbox[1] * bbox[2] * 0.5);
  }

  const material = options.material ?? defs.material;
  const quantity = Math.max(1, Math.floor(options.quantity ?? 1));
  const pullDir = unitVec(options.pullDirection, DEFAULT_UP);
  const buildDir = unitVec(options.buildDirection, DEFAULT_UP);
  const minWallLimit = options.minWallMm ?? defs.minWallMm;
  const maxWallLimit = options.maxWallMm ?? defs.maxWallMm;
  const minToolRadius = options.minToolRadiusMm ?? defs.minToolRadiusMm;
  const minDraftDeg = options.minDraftDeg ?? defs.minDraftDeg;
  const maxOverhangDeg = options.maxOverhangDeg ?? defs.maxOverhangDeg;
  const maxBridgeMm = options.maxBridgeMm ?? defs.maxBridgeMm;
  const minHoleDia = options.minHoleDiaMm ?? defs.minHoleDiaMm;
  const maxHoleLdRatio = options.maxHoleLdRatio ?? defs.maxHoleLdRatio;
  const maxPocketAspect = options.maxPocketAspect ?? defs.maxPocketAspect;
  const minBendRadiusFactor = options.minBendRadiusFactor ?? defs.minBendRadiusFactor;
  const minHoleEdgeFactor = options.minHoleEdgeFactor ?? defs.minHoleEdgeFactor;
  const minHoleBendFactor = options.minHoleBendFactor ?? defs.minHoleBendFactor;

  const findings: DfmFinding[] = [];
  let nextFindingId = 1;
  const addFinding = (f: Omit<DfmFinding, 'id'>) => {
    findings.push({ id: `DFM-${String(nextFindingId++).padStart(3, '0')}`, ...f });
  };

  const allFaces = body.faces().list();
  const allEdges = body.edges().list();
  const boreGroups = groupCylindricalBores(body);
  const bosses = body.faces().bosses().list();

  let worstDraftDeg: number | null = null;
  let worstOverhangDeg: number | null = null;
  let minInternalRadiusMm: number | null = null;

  let setupCount = 1;
  let deepPocketsCount = 0;
  let sideActionsCount = 0;
  let bendCount = 0;
  const pierceCount = boreGroups.length;
  let overhangArea = 0;

  // ── 1. Universal Thin-Wall Thickness Check ─────────────────────────────────
  if (wall.minWallMm < minWallLimit - 1e-3) {
    addFinding({
      code: 'THIN_WALL',
      severity: wall.minWallMm < minWallLimit * 0.65 ? 'error' : 'warning',
      title: 'Minimum wall thickness below process limit',
      detail: `Measured minimum wall thickness of ${round2(wall.minWallMm)} mm is below the ${process} minimum of ${minWallLimit} mm.`,
      suggestion: `Increase thin wall thickness to at least ${minWallLimit} mm to prevent distortion, chatter, or incomplete fill.`,
      measured: round3(wall.minWallMm),
      limit: minWallLimit,
      unit: 'mm',
      ...(wall.thinWallFace ? { faceNames: [wall.thinWallFace] } : {}),
      ...(wall.thinWallPoint ? { point: wall.thinWallPoint } : {}),
    });
  }

  // ── 2. CNC 3-Axis / 5-Axis Process Checks ──────────────────────────────────
  if (process === 'cnc-3axis' || process === 'cnc-5axis') {
    // 2a. Sharp vertical concave internal corners (unmachinable by rotating cylindrical endmill)
    const sharpInternalCorners = allEdges.filter(e => {
      if (e.convexity !== 'concave' || !e.straight) return false;
      const dir = e.direction ?? [0, 0, 0];
      return Math.abs(dot3(dir, pullDir)) > 0.7;
    });
    if (sharpInternalCorners.length > 0) {
      minInternalRadiusMm = 0;
      const first = sharpInternalCorners[0];
      addFinding({
        code: 'CNC_SHARP_INTERNAL_CORNER',
        severity: 'error',
        title: 'Sharp internal vertical corner cannot be CNC milled',
        detail: `Found ${sharpInternalCorners.length} sharp concave vertical corner edge(s) with 0 mm radius; cylindrical endmills require internal corner fillets >= ${minToolRadius} mm.`,
        suggestion: `Add internal vertical corner fillets of at least R${minToolRadius} mm (or use relief dogbones / EDM).`,
        measured: 0,
        limit: minToolRadius,
        unit: 'mm',
        edgeNames: sharpInternalCorners.flatMap(e => e.names),
        ...(first.midpoint ? { point: [round3(first.midpoint[0]), round3(first.midpoint[1]), round3(first.midpoint[2])] } : {}),
      });
    }

    // 2b. Undersized concave internal fillet cylinders (non-bore vertical concave cylinders)
    const smallInternalFillets: FaceInfo[] = [];
    for (const f of body.faces().bores().list()) {
      if (f.radius === undefined || !f.axis) continue;
      if (Math.abs(dot3(f.axis, pullDir)) < 0.7) continue;
      if (isFullCircularBore(f, body)) continue;
      if (minInternalRadiusMm === null || f.radius < minInternalRadiusMm) minInternalRadiusMm = f.radius;
      if (f.radius < minToolRadius - 1e-3) smallInternalFillets.push(f);
    }
    if (smallInternalFillets.length > 0) {
      const worst = smallInternalFillets.reduce((a, b) => ((a.radius ?? Infinity) < (b.radius ?? Infinity) ? a : b));
      addFinding({
        code: 'CNC_UNDERSIZED_INTERNAL_RADIUS',
        severity: (worst.radius ?? 0) < minToolRadius * 0.6 ? 'error' : 'warning',
        title: 'Internal corner radius smaller than standard endmill',
        detail: `Found ${smallInternalFillets.length} internal corner fillet(s) down to R${round2(worst.radius ?? 0)} mm (recommended >= R${minToolRadius} mm).`,
        suggestion: `Increase internal corner radius to >= R${minToolRadius} mm to avoid fragile micro-endmills and long cycle times.`,
        measured: round3(worst.radius ?? 0),
        limit: minToolRadius,
        unit: 'mm',
        faceNames: smallInternalFillets.map(f => f.name),
        point: [round3(worst.centroid[0]), round3(worst.centroid[1]), round3(worst.centroid[2])],
      });
    }

    // 2c. Deep narrow pockets (vertical concave walls / sharp internal corners whose height / min opening > maxPocketAspect)
    // Exact mesh-vertex extrema along pullDir (falls back to directional AABB support only if mesh is empty)
    let zMax = -Infinity;
    let baseProj = Infinity;
    const meshPos = mesh.positions;
    for (let i = 0; i + 2 < meshPos.length; i += 3) {
      const proj = meshPos[i] * pullDir[0] + meshPos[i + 1] * pullDir[1] + meshPos[i + 2] * pullDir[2];
      if (proj > zMax) zMax = proj;
      if (proj < baseProj) baseProj = proj;
    }
    if (!Number.isFinite(zMax) || !Number.isFinite(baseProj)) {
      zMax =
        (pullDir[0] >= 0 ? wall.maxBounds[0] : wall.minBounds[0]) * pullDir[0] +
        (pullDir[1] >= 0 ? wall.maxBounds[1] : wall.minBounds[1]) * pullDir[1] +
        (pullDir[2] >= 0 ? wall.maxBounds[2] : wall.minBounds[2]) * pullDir[2];
      baseProj =
        (pullDir[0] >= 0 ? wall.minBounds[0] : wall.maxBounds[0]) * pullDir[0] +
        (pullDir[1] >= 0 ? wall.minBounds[1] : wall.maxBounds[1]) * pullDir[1] +
        (pullDir[2] >= 0 ? wall.minBounds[2] : wall.maxBounds[2]) * pullDir[2];
    }
    const { u: pullU, v: pullV } = orthonormalBasis3(pullDir);

    const pocketFloorFaces = allFaces.filter(f => {
      if (f.kind !== 'plane' || dot3(f.normal, pullDir) < 0.95) return false;
      const zFace = dot3(f.centroid, pullDir);
      if (zMax - zFace <= 1.0) return false;
      // Check if surrounded by concave floor edges (true pocket!)
      const floorEdges = body.edges().onFace(f).list();
      return floorEdges.some(e => e.convexity === 'concave');
    });
    for (const floor of pocketFloorFaces) {
      const zFace = dot3(floor.centroid, pullDir);
      const depth = zMax - zFace;
      const floorEdges = body.edges().onFace(floor).list();
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      const projectPt = (p: readonly [number, number, number]) => {
        const pu = dot3(p, pullU);
        const pv = dot3(p, pullV);
        if (pu < minU) minU = pu;
        if (pu > maxU) maxU = pu;
        if (pv < minV) minV = pv;
        if (pv > maxV) maxV = pv;
      };
      if (floorEdges.length > 0) {
        for (const e of floorEdges) {
          projectPt(e.a);
          projectPt(e.b);
          if (e.midpoint) projectPt(e.midpoint);
        }
      } else if (floor.bounds) {
        const b = floor.bounds;
        for (const bx of [b.min[0], b.max[0]]) {
          for (const by of [b.min[1], b.max[1]]) {
            for (const bz of [b.min[2], b.max[2]]) {
              projectPt([bx, by, bz]);
            }
          }
        }
      }
      const width = Number.isFinite(minU) && Number.isFinite(minV)
        ? Math.min(Math.max(1e-3, maxU - minU), Math.max(1e-3, maxV - minV))
        : 0;
      if (width > 1e-3 && depth / width > maxPocketAspect) {
        deepPocketsCount++;
        const ratio = depth / width;
        addFinding({
          code: 'CNC_DEEP_POCKET',
          severity: ratio > maxPocketAspect * 1.5 ? 'error' : 'warning',
          title: 'Deep narrow pocket exceeds tool reach aspect ratio',
          detail: `Pocket depth ${round2(depth)} mm over opening width ${round2(width)} mm gives aspect ratio ${round2(ratio)}:1 (limit ${maxPocketAspect}:1).`,
          suggestion: `Reduce pocket depth, widen the pocket opening, or add generous corner radii to reduce tool chatter.`,
          measured: round2(ratio),
          limit: maxPocketAspect,
          unit: 'ratio',
          faceNames: [floor.name],
          point: [round3(floor.centroid[0]), round3(floor.centroid[1]), round3(floor.centroid[2])],
        });
      }
    }

    // 2d. Hole diameter & L/D depth ratio + multi-axis setup count
    const extraAxes = new Set<string>();
    for (const bore of boreGroups) {
      if (Math.abs(dot3(bore.axis, pullDir)) < 0.85) {
        extraAxes.add(`${Math.round(Math.abs(bore.axis[0]))},${Math.round(Math.abs(bore.axis[1]))},${Math.round(Math.abs(bore.axis[2]))}`);
      }
      if (bore.diameter < minHoleDia - 1e-3) {
        addFinding({
          code: 'CNC_UNDERSIZED_HOLE',
          severity: 'warning',
          title: 'Hole diameter below recommended CNC drill minimum',
          detail: `Bore diameter Ø${round2(bore.diameter)} mm is smaller than the ${minHoleDia} mm minimum drill size.`,
          suggestion: `Increase bore diameter to >= ${minHoleDia} mm to avoid micro-drill breakage.`,
          measured: round3(bore.diameter),
          limit: minHoleDia,
          unit: 'mm',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }
      const ld = bore.diameter > 1e-4 ? bore.depth / bore.diameter : 0;
      if (ld > maxHoleLdRatio + 0.05) {
        addFinding({
          code: 'CNC_DEEP_HOLE_LD',
          severity: ld > maxHoleLdRatio * 2 ? 'error' : 'warning',
          title: 'Deep hole length-to-diameter (L/D) ratio exceeds limit',
          detail: `Bore Ø${round2(bore.diameter)} mm × ${round2(bore.depth)} mm deep has L/D = ${round2(ld)}:1 (limit ${maxHoleLdRatio}:1).`,
          suggestion: `Increase hole diameter or reduce depth so L/D <= ${maxHoleLdRatio}:1 (or drill from both sides).`,
          measured: round2(ld),
          limit: maxHoleLdRatio,
          unit: 'L/D',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }
    }

    // 2e. 3-Axis undercuts (downward-facing surfaces above the base plane)
    const undercutFaces = allFaces.filter(f => {
      if (f.kind !== 'plane') return false;
      if (dot3(f.normal, pullDir) >= -0.15) return false;
      const proj = dot3(f.centroid, pullDir);
      return proj > baseProj + 0.5;
    });
    if (process === 'cnc-3axis' && (undercutFaces.length > 0 || extraAxes.size > 0)) {
      setupCount = Math.min(6, 1 + extraAxes.size + (undercutFaces.length > 0 ? 1 : 0));
      if (undercutFaces.length > 0) {
        addFinding({
          code: 'CNC_UNDERCUT_3AXIS',
          severity: 'warning',
          title: 'Undercut / shadowed face requires re-fixturing or 5-axis milling',
          detail: `Detected ${undercutFaces.length} downward-facing feature(s) inaccessible from the primary 3-axis setup (estimated ${setupCount} setups).`,
          suggestion: `Redesign to eliminate shadowed overhangs, add a secondary flip setup, or switch to cnc-5axis.`,
          measured: undercutFaces.length,
          limit: 0,
          unit: 'faces',
          faceNames: undercutFaces.map(f => f.name),
          point: [round3(undercutFaces[0].centroid[0]), round3(undercutFaces[0].centroid[1]), round3(undercutFaces[0].centroid[2])],
        });
      }
    } else if (process === 'cnc-5axis') {
      setupCount = 1;
    }
  }

  // ── 3. Injection Molding Process Checks ────────────────────────────────────
  if (process === 'injection-mold') {
    const lowDraftFaces: FaceInfo[] = [];
    let zeroDraftCount = 0;
    for (const f of allFaces) {
      let draftDeg: number | null = null;
      if (f.kind === 'plane') {
        const align = Math.abs(dot3(f.normal, pullDir));
        // Skip parting / horizontal cap planes (> 60° from vertical wall, i.e. |n·pull| > 0.866)
        if (align > 0.866) continue;
        draftDeg = (Math.asin(Math.min(1, align)) * 180) / Math.PI;
      } else if (f.surfaceKind === 'cylinder' && f.axis) {
        const axAlign = Math.abs(dot3(f.axis, pullDir));
        if (axAlign > 0.85) draftDeg = 0; // straight cylinder parallel to pull has 0° draft!
      } else if (f.surfaceKind === 'cone' && f.axis) {
        const native = brep.faces.find(bf => (bf.name ?? bf.id) === f.name);
        if (native?.analytic?.kind === 'cone' && Math.abs(dot3(f.axis, pullDir)) > 0.85) {
          draftDeg = (native.analytic.halfAngle * 180) / Math.PI;
        }
      }
      if (draftDeg !== null) {
        if (worstDraftDeg === null || draftDeg < worstDraftDeg) worstDraftDeg = draftDeg;
        if (draftDeg < minDraftDeg - 0.05) {
          lowDraftFaces.push(f);
          if (draftDeg < 0.25) zeroDraftCount++;
        }
      }
    }
    if (lowDraftFaces.length > 0) {
      const worst = worstDraftDeg ?? 0;
      addFinding({
        code: zeroDraftCount > 0 ? 'MOLD_ZERO_DRAFT' : 'MOLD_LOW_DRAFT',
        severity: zeroDraftCount > 0 ? 'error' : 'warning',
        title: zeroDraftCount > 0 ? 'Zero-draft vertical walls will drag during mold ejection' : 'Draft angle below injection-molding minimum',
        detail: `${lowDraftFaces.length} wall face(s) have draft angle as low as ${round2(worst)}° relative to pull axis (minimum ${minDraftDeg}°).`,
        suggestion: `Apply at least ${minDraftDeg}° of draft along the mold pull direction on all side walls and bosses.`,
        measured: round2(worst),
        limit: minDraftDeg,
        unit: 'deg',
        faceNames: lowDraftFaces.map(f => f.name),
        point: [round3(lowDraftFaces[0].centroid[0]), round3(lowDraftFaces[0].centroid[1]), round3(lowDraftFaces[0].centroid[2])],
      });
    }

    // Undercuts perpendicular to pull direction (side-action bores / horizontal overhangs)
    const sideBores = boreGroups.filter(b => Math.abs(dot3(b.axis, pullDir)) < 0.35);
    sideActionsCount = sideBores.length;
    if (sideBores.length > 0) {
      addFinding({
        code: 'MOLD_UNDERCUT',
        severity: 'warning',
        title: 'Cross-axis feature creates mold undercut requiring side-action slider',
        detail: `Found ${sideBores.length} bore(s) perpendicular to the mold pull axis requiring side-action sliders or lifters.`,
        suggestion: `Align holes with the mold pull axis or budget for ${sideBores.length} side-action slider(s) in tooling.`,
        measured: sideBores.length,
        limit: 0,
        unit: 'sliders',
        faceNames: sideBores.flatMap(b => b.faceNames),
        point: [round3(sideBores[0].centroid[0]), round3(sideBores[0].centroid[1]), round3(sideBores[0].centroid[2])],
      });
    }

    // Thick wall / sink-mark & non-uniform wall deviation
    if (wall.maxWallMm > maxWallLimit + 0.1) {
      addFinding({
        code: 'MOLD_THICK_WALL',
        severity: wall.maxWallMm > maxWallLimit * 2 ? 'error' : 'warning',
        title: 'Excessive wall thickness risks sink marks and long cooling cycle',
        detail: `Maximum measured wall section ${round2(wall.maxWallMm)} mm exceeds recommended injection-mold limit of ${maxWallLimit} mm.`,
        suggestion: `Core out thick solid regions with a uniform ${Math.min(3, maxWallLimit)} mm shell and reinforcing ribs.`,
        measured: round2(wall.maxWallMm),
        limit: maxWallLimit,
        unit: 'mm',
        ...(wall.thickWallFace ? { faceNames: [wall.thickWallFace] } : {}),
        ...(wall.thickWallPoint ? { point: wall.thickWallPoint } : {}),
      });
    }
    const wallRatio = wall.minWallMm > 1e-3 ? wall.maxWallMm / wall.minWallMm : 1;
    if (wallRatio > 2.2) {
      addFinding({
        code: 'MOLD_NON_UNIFORM_WALL',
        severity: 'warning',
        title: 'Non-uniform wall thickness ratio increases warp risk',
        detail: `Wall thickness varies from ${round2(wall.minWallMm)} mm to ${round2(wall.maxWallMm)} mm (${round2(wallRatio)}:1 ratio; recommended <= 1.8:1).`,
        suggestion: `Maintain uniform nominal wall thickness across the part with smooth transitions.`,
        measured: round2(wallRatio),
        limit: 1.8,
        unit: 'ratio',
      });
    }
  }

  // ── 4. 3D Printing (FDM / SLA) Process Checks ──────────────────────────────
  if (process === 'fdm-3dp' || process === 'sla-3dp') {
    const buildMin = Math.min(
      wall.minBounds[0] * buildDir[0] + wall.minBounds[1] * buildDir[1] + wall.minBounds[2] * buildDir[2],
      wall.maxBounds[0] * buildDir[0] + wall.maxBounds[1] * buildDir[1] + wall.maxBounds[2] * buildDir[2],
    );
    const overhangFaces: FaceInfo[] = [];
    const bridgeFaces: FaceInfo[] = [];
    let maxBridgeMeasured = 0;

    for (const f of allFaces) {
      if (f.kind !== 'plane') continue;
      const downDot = -dot3(f.normal, buildDir);
      if (downDot <= 1e-3) continue;
      // Skip only flat build-plate bottom faces sitting on Z = buildMin (never sloped overhangs starting at Z = 0!)
      if (downDot > 0.99 && Math.abs(dot3(f.centroid, buildDir) - buildMin) <= 0.25) continue;

      const overhangDeg = (Math.asin(Math.min(1, downDot)) * 180) / Math.PI;
      if (worstOverhangDeg === null || overhangDeg > worstOverhangDeg) worstOverhangDeg = overhangDeg;

      if (overhangDeg >= 85) {
        const span = faceLateralSpan(f, buildDir);
        if (span > maxBridgeMm + 0.1) {
          bridgeFaces.push(f);
          overhangArea += f.area ?? 0;
          if (span > maxBridgeMeasured) maxBridgeMeasured = span;
        }
      } else if (overhangDeg > maxOverhangDeg + 0.5) {
        overhangFaces.push(f);
        overhangArea += f.area ?? 0;
      }
    }

    if (overhangFaces.length > 0) {
      const worst = worstOverhangDeg ?? 0;
      addFinding({
        code: 'PRINT_OVERHANG',
        severity: worst > maxOverhangDeg + 12 ? 'error' : 'warning',
        title: 'Overhang angle exceeds self-supporting 3D print limit',
        detail: `${overhangFaces.length} downward-facing surface(s) reach ${round2(worst)}° from vertical (limit ${maxOverhangDeg}°); supports required.`,
        suggestion: `Chamfer overhangs to <= ${maxOverhangDeg}°, re-orient the part on the build plate, or enable breakaway supports.`,
        measured: round2(worst),
        limit: maxOverhangDeg,
        unit: 'deg',
        faceNames: overhangFaces.map(f => f.name),
        point: [round3(overhangFaces[0].centroid[0]), round3(overhangFaces[0].centroid[1]), round3(overhangFaces[0].centroid[2])],
      });
    }

    if (bridgeFaces.length > 0) {
      addFinding({
        code: 'PRINT_UNSUPPORTED_BRIDGE',
        severity: maxBridgeMeasured > maxBridgeMm * 2 ? 'error' : 'warning',
        title: 'Unsupported horizontal bridge span exceeds print limit',
        detail: `${bridgeFaces.length} horizontal underside face(s) span up to ${round2(maxBridgeMeasured)} mm (limit ${maxBridgeMm} mm for ${process}).`,
        suggestion: `Add self-supporting 45° chamfers, split the part for flat printing, or add sacrificial supports.`,
        measured: round2(maxBridgeMeasured),
        limit: maxBridgeMm,
        unit: 'mm',
        faceNames: bridgeFaces.map(f => f.name),
        point: [round3(bridgeFaces[0].centroid[0]), round3(bridgeFaces[0].centroid[1]), round3(bridgeFaces[0].centroid[2])],
      });
    }

    for (const bore of boreGroups) {
      if (bore.diameter < minHoleDia - 1e-3) {
        addFinding({
          code: 'PRINT_SMALL_HOLE',
          severity: 'warning',
          title: 'Small printed hole may close or require post-drilling',
          detail: `Hole diameter Ø${round2(bore.diameter)} mm is below the ${minHoleDia} mm minimum for ${process}.`,
          suggestion: `Increase hole diameter to >= ${minHoleDia} mm or plan to ream after printing.`,
          measured: round3(bore.diameter),
          limit: minHoleDia,
          unit: 'mm',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }
    }
  }

  // ── 5. Sheet Metal Process Checks ──────────────────────────────────────────
  if (process === 'sheet-metal') {
    const sheetT = Math.max(0.1, wall.nominalWallMm);

    // 5a. Uniform thickness check
    if (sheetT > maxWallLimit) {
      addFinding({
        code: 'SHEET_EXCEEDS_MAX_GAUGE',
        severity: 'error',
        title: 'Part thickness exceeds standard sheet-metal gauge range',
        detail: `Minimum measured thickness ${round2(sheetT)} mm exceeds the ${maxWallLimit} mm sheet-metal maximum.`,
        suggestion: `Use standard sheet-metal gauge (0.5–${maxWallLimit} mm) or switch to CNC machining.`,
        measured: round2(sheetT),
        limit: maxWallLimit,
        unit: 'mm',
      });
    }

    // 5b. Internal bend radii & sharp internal bends
    const internalBends = body.faces().bores().list().filter(f => !isFullCircularBore(f, body) && f.radius !== undefined);
    bendCount = internalBends.length;
    const minAllowedBendR = minBendRadiusFactor * sheetT;
    const tightBends = internalBends.filter(f => (f.radius ?? 0) < minAllowedBendR - 1e-3);
    if (tightBends.length > 0) {
      const worst = tightBends.reduce((a, b) => ((a.radius ?? Infinity) < (b.radius ?? Infinity) ? a : b));
      minInternalRadiusMm = worst.radius ?? 0;
      addFinding({
        code: 'SHEET_TIGHT_BEND_RADIUS',
        severity: 'error',
        title: 'Internal sheet-metal bend radius is too tight for material thickness',
        detail: `Internal bend radius R${round2(worst.radius ?? 0)} mm is below ${minBendRadiusFactor}× sheet thickness (${round2(minAllowedBendR)} mm for t=${round2(sheetT)} mm).`,
        suggestion: `Increase inside bend radius to >= ${round2(Math.max(sheetT, minAllowedBendR))} mm to prevent outer-bend cracking.`,
        measured: round3(worst.radius ?? 0),
        limit: round3(minAllowedBendR),
        unit: 'mm',
        faceNames: tightBends.map(f => f.name),
        point: [round3(worst.centroid[0]), round3(worst.centroid[1]), round3(worst.centroid[2])],
      });
    }

    const sharpBendEdges = allEdges.filter(e => e.convexity === 'concave' && e.straight && (e.length ?? 0) > sheetT * 1.5);
    if (sharpBendEdges.length > 0 && internalBends.length === 0) {
      bendCount = Math.max(bendCount, sharpBendEdges.length);
      minInternalRadiusMm = 0;
      addFinding({
        code: 'SHEET_SHARP_INTERNAL_BEND',
        severity: 'error',
        title: 'Sharp 0 mm internal sheet-metal bend corner detected',
        detail: `Found ${sharpBendEdges.length} sharp concave bend line(s) without an internal bend radius (minimum R${round2(minAllowedBendR)} mm for t=${round2(sheetT)} mm).`,
        suggestion: `Add an inside bend radius of at least ${round2(sheetT)} mm (1× sheet thickness) along every bend line.`,
        measured: 0,
        limit: round3(minAllowedBendR),
        unit: 'mm',
        edgeNames: sharpBendEdges.flatMap(e => e.names),
      });
    }

    // 5c. Hole-to-edge and hole-to-bend clearance
    const minEdgeClearance = minHoleEdgeFactor * sheetT;
    const minBendClearance = minHoleBendFactor * sheetT;
    for (const bore of boreGroups) {
      if (bore.diameter < Math.max(minHoleDia, sheetT) - 1e-3) {
        addFinding({
          code: 'SHEET_SMALL_HOLE',
          severity: 'warning',
          title: 'Hole diameter smaller than sheet thickness / punch minimum',
          detail: `Hole Ø${round2(bore.diameter)} mm is smaller than recommended sheet-metal minimum Ø${round2(Math.max(minHoleDia, sheetT))} mm.`,
          suggestion: `Keep punched/lasered hole diameters >= 1.0× sheet thickness (${round2(sheetT)} mm).`,
          measured: round3(bore.diameter),
          limit: round3(Math.max(minHoleDia, sheetT)),
          unit: 'mm',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }

      // Find outer-loop edges on any planar face adjacent to this bore
      const boreFaceSet = new Set(bore.faceNames);
      const adjacentPlanar = body.faces().planar().adjacentTo(bore.faceNames).list();
      let minEdgeDist = Infinity;
      for (const pf of adjacentPlanar) {
        const outerEdges: readonly EdgeInfo[] = body.edges().outerLoopOf(pf).list();
        for (const oe of outerEdges) {
          if (boreFaceSet.has(oe.faces[0]) || boreFaceSet.has(oe.faces[1])) continue;
          if (!oe.straight) continue;
          // Project bore center & outer edge onto planar face axes (XY for horizontal sheets, etc.)
          const ax = Math.abs(bore.axis[2]) > 0.9 ? [0, 1] : Math.abs(bore.axis[1]) > 0.9 ? [0, 2] : [1, 2];
          const centerToEdge = pointToSegmentDist2D(
            bore.centroid[ax[0]], bore.centroid[ax[1]],
            oe.a[ax[0]], oe.a[ax[1]],
            oe.b[ax[0]], oe.b[ax[1]],
          );
          const wallClearance = Math.max(0, centerToEdge - bore.radius);
          if (wallClearance < minEdgeDist) minEdgeDist = wallClearance;
        }
      }
      if (Number.isFinite(minEdgeDist) && minEdgeDist < minEdgeClearance - 1e-3) {
        addFinding({
          code: 'SHEET_HOLE_EDGE_CLEARANCE',
          severity: minEdgeDist < sheetT ? 'error' : 'warning',
          title: 'Hole too close to sheet-metal edge',
          detail: `Hole-to-edge web is ${round2(minEdgeDist)} mm (minimum ${round2(minEdgeClearance)} mm = ${minHoleEdgeFactor}×t for t=${round2(sheetT)} mm).`,
          suggestion: `Move the hole inward so the web to the sheet edge is at least ${round2(minEdgeClearance)} mm.`,
          measured: round3(minEdgeDist),
          limit: round3(minEdgeClearance),
          unit: 'mm',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }

      // Hole-to-bend clearance
      let minBendDist = Infinity;
      for (const bend of internalBends) {
        if (!bend.origin || !bend.axis) continue;
        const rel = [bore.centroid[0] - bend.origin[0], bore.centroid[1] - bend.origin[1], bore.centroid[2] - bend.origin[2]];
        const proj = dot3(rel, bend.axis);
        const distToBendAxis = Math.hypot(rel[0] - bend.axis[0] * proj, rel[1] - bend.axis[1] * proj, rel[2] - bend.axis[2] * proj);
        const clearance = Math.max(0, distToBendAxis - bore.radius - (bend.radius ?? 0));
        if (clearance < minBendDist) minBendDist = clearance;
      }
      if (Number.isFinite(minBendDist) && minBendDist < minBendClearance - 1e-3) {
        addFinding({
          code: 'SHEET_HOLE_BEND_CLEARANCE',
          severity: 'warning',
          title: 'Hole too close to sheet-metal bend line (distortion risk)',
          detail: `Hole-to-bend clearance is ${round2(minBendDist)} mm (recommended >= ${round2(minBendClearance)} mm = ${minHoleBendFactor}×t).`,
          suggestion: `Move hole at least ${round2(minBendClearance)} mm away from the bend tangent line to avoid ovalization.`,
          measured: round3(minBendDist),
          limit: round3(minBendClearance),
          unit: 'mm',
          faceNames: bore.faceNames,
          point: [round3(bore.centroid[0]), round3(bore.centroid[1]), round3(bore.centroid[2])],
        });
      }
    }
  }

  // ── 6. Score, Summary & Structured Manufacturing Quote ─────────────────────
  const errorCount = findings.filter(f => f.severity === 'error').length;
  const warningCount = findings.filter(f => f.severity === 'warning').length;
  const manufacturabilityScore = Math.max(0, Math.min(100, 100 - errorCount * 22 - warningCount * 8));
  const pass = errorCount === 0 && manufacturabilityScore >= 60;

  const overhangFraction = wall.totalAreaMm2 > 1e-6 ? Math.min(1, overhangArea / wall.totalAreaMm2) : 0;
  const quote = buildQuote(
    process,
    material,
    quantity,
    bbox,
    partVolumeMm3,
    wall.totalAreaMm2,
    wall,
    {
      setupCount,
      deepPocketsCount,
      sideActionsCount,
      bendCount,
      pierceCount,
      overhangFraction,
    },
  );

  const summary = pass
    ? `${process}: PASS (score ${manufacturabilityScore}/100, ${warningCount} warning(s), est. $${quote.unitPriceUsd.toFixed(2)}/unit @ qty ${quantity})`
    : `${process}: FAIL (score ${manufacturabilityScore}/100, ${errorCount} error(s), ${warningCount} warning(s), est. $${quote.unitPriceUsd.toFixed(2)}/unit @ qty ${quantity})`;

  return {
    ok: true,
    process,
    manufacturabilityScore,
    pass,
    summary,
    metrics: {
      boundingBoxMm: bbox,
      partVolumeMm3: round2(partVolumeMm3),
      surfaceAreaMm2: round2(wall.totalAreaMm2),
      faceCount: allFaces.length,
      edgeCount: allEdges.length,
      boreCount: boreGroups.length,
      bossCount: bosses.length,
      minWallMm: round3(wall.minWallMm),
      maxWallMm: round3(wall.maxWallMm),
      nominalWallMm: round3(wall.nominalWallMm),
      worstDraftDeg: worstDraftDeg !== null ? round2(worstDraftDeg) : null,
      worstOverhangDeg: worstOverhangDeg !== null ? round2(worstOverhangDeg) : null,
      minInternalRadiusMm: minInternalRadiusMm !== null ? round3(minInternalRadiusMm) : null,
    },
    findings,
    quote,
  };
}

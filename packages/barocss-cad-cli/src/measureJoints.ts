/**
 * Evidence-Based Joint Air-Gap & Interference Measurer (`cad_measure_joints` /
 * MCP `assembly` action `measure_joints` / CLI `measure-joints` — `barocss/cad#6220`).
 *
 * Simultaneously fails both unintended floating air gaps (`airGapMm > maxAirGapMm`, default 0.25 mm)
 * AND solid overlaps (`overlapMm3 > maxOverlapMm3`, default 0.5 mm³, with strict Gate G1 <= 0.001 mm³),
 * returning exact contact world positions, displacement correction vectors, and mate remediation guides.
 */
import {
  booleanAnalytic,
  brepEnclosingBounds,
  brepMassProperties,
  measureMinClearance,
  transformBrep,
  type Brep,
  type EvidenceReport,
} from '@barocss/cad';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, placeBody, snapshotOf, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { matMul, rotationMatrix } from '@barocss/cad-model/engine/placement';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { buildAnalysisEvidenceReport } from './analysisEvidence.ts';
import { CliRefusalError, roundNum, roundVec3, toCliRefusal } from './refusal.ts';

export const MEASURE_JOINTS_SCHEMA = 'barocss-cad-measure-joints' as const;
export const MEASURE_JOINTS_VERSION = 1 as const;

export const DEFAULT_MAX_AIR_GAP_MM = 0.25;
export const DEFAULT_MAX_OVERLAP_MM3 = 0.5;
export const STRICT_G1_MAX_OVERLAP_MM3 = 0.001;
const DEFAULT_AUTO_ADJACENCY_MM = 50;

export interface JointPairSpec {
  readonly a: string;
  readonly b: string;
  readonly label?: string;
  readonly maxAirGapMm?: number;
  readonly maxOverlapMm3?: number;
}

export interface MeasureJointsInput {
  readonly doc: StudioDoc;
  readonly pairs?: readonly JointPairSpec[];
  /** Maximum allowed air-gap clearance in mm before flagging floating parts (default: 0.25 mm). */
  readonly maxAirGapMm?: number;
  readonly defaultMaxAirGapMm?: number;
  readonly defaultMaxOverlapMm3?: number;
  readonly strictG1OverlapMm3?: number;
  readonly autoAdjacencyMm?: number;
  /** Detect disconnected/floating parts whose minimum clearance to the rest of the assembly exceeds maxAirGapMm (default: true unless autoAdjacencyMm overrides without maxAirGapMm). */
  readonly checkFloatingParts?: boolean;
  readonly surface?: 'cli' | 'mcp' | 'validator';
}

export interface FloatingPartAirGapFailure {
  readonly partId: string;
  readonly partName: string;
  readonly nearestPartId: string;
  readonly nearestPartName: string;
  readonly minClearanceMm: number;
  readonly maxAirGapMm: number;
  readonly kind: 'floating_part' | 'disconnected_component';
  readonly componentPartIds: readonly string[];
  readonly contactWorldPos: readonly [number, number, number];
  readonly correctionDeltaMm: readonly [number, number, number];
  readonly guidance: string;
}

export interface MeasuredJointEntry {
  readonly label: string;
  readonly a: string;
  readonly b: string;
  readonly airGapMm: number;
  readonly overlapMm3: number;
  readonly maxAirGapMm: number;
  readonly maxOverlapMm3: number;
  readonly status: 'PASS' | 'FAIL';
  readonly strictG1Passed: boolean;
  readonly failureReasons: readonly ('air_gap_exceeded' | 'overlap_exceeded')[];
  readonly contactWorldPos: readonly [number, number, number];
  readonly correctionDeltaMm: readonly [number, number, number];
  readonly guidance: string;
}

export interface MeasureJointsReport {
  readonly schema: typeof MEASURE_JOINTS_SCHEMA;
  readonly version: typeof MEASURE_JOINTS_VERSION;
  readonly ok: true;
  readonly passed: boolean;
  readonly revision: string;
  readonly digest: string;
  readonly pairSelectionMode: 'explicit' | 'auto-adjacent';
  readonly joints: readonly MeasuredJointEntry[];
  readonly airGapFailures: readonly FloatingPartAirGapFailure[];
  readonly gateG1: {
    readonly passed: boolean;
    readonly strictPassed: boolean;
    readonly totalPairs: number;
    readonly passCount: number;
    readonly failCount: number;
    readonly floatingPartCount: number;
    readonly maxAirGapObservedMm: number;
    readonly maxOverlapObservedMm3: number;
    readonly maxAirGapLimitMm: number;
    readonly maxOverlapLimitMm3: number;
    readonly strictOverlapLimitMm3: number;
  };
  readonly evidence: EvidenceReport;
}

type Vec3 = readonly [number, number, number];

interface WorldPartSolid {
  readonly id: string;
  readonly name: string;
  readonly grounded: boolean;
  readonly breps: readonly Brep[];
  readonly meshes: readonly BodyResult['mesh'][];
  readonly min: Vec3;
  readonly max: Vec3;
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function mulMatVec(m: readonly number[], v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function aabbGap(aMin: Vec3, aMax: Vec3, bMin: Vec3, bMax: Vec3): number {
  const dx = Math.max(0, Math.max(aMin[0] - bMax[0], bMin[0] - aMax[0]));
  const dy = Math.max(0, Math.max(aMin[1] - bMax[1], bMin[1] - aMax[1]));
  const dz = Math.max(0, Math.max(aMin[2] - bMax[2], bMin[2] - aMax[2]));
  return Math.hypot(dx, dy, dz);
}

/** Exact closest point on triangle (a, b, c) to point p (Ericson, Real-Time Collision Detection). */
function closestPointOnTriangle(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): [number, number, number] {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az];

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz];

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + v * abx, ay + v * aby, az + v * abz];
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz];

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + w * acx, ay + w * acy, az + w * acz];
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)];
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
}

/** Exact closest points between two 3D line segments [p1,q1] and [p2,q2]. */
function closestPointsSegments(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): { readonly c1: [number, number, number]; readonly c2: [number, number, number]; readonly distSq: number } {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const EPS = 1e-12;
  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    s = 0; t = 0;
  } else if (a <= EPS) {
    s = 0; t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0; s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const c1: [number, number, number] = [p1x + d1x * s, p1y + d1y * s, p1z + d1z * s];
  const c2: [number, number, number] = [p2x + d2x * t, p2y + d2y * t, p2z + d2z * t];
  const dx = c1[0] - c2[0], dy = c1[1] - c2[1], dz = c1[2] - c2[2];
  return { c1, c2, distSq: dx * dx + dy * dy + dz * dz };
}

interface ClosestSurfacePair {
  readonly distance: number;
  readonly pointA: Vec3;
  readonly pointB: Vec3;
}

/**
 * Computes exact minimum Euclidean distance and closest surface witness points `(pointA, pointB)`
 * between two sets of placed triangle meshes, with AABB pruning for speed.
 */
function closestMeshPair(
  meshesA: readonly BodyResult['mesh'][],
  meshesB: readonly BodyResult['mesh'][],
): ClosestSurfacePair {
  let bestDistSq = Infinity;
  let bestA: Vec3 = [0, 0, 0];
  let bestB: Vec3 = [0, 0, 0];

  const updateBest = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestA = [ax, ay, az];
      bestB = [bx, by, bz];
    }
  };

  for (const mA of meshesA) {
    const posA = mA.positions;
    const idxA = mA.indices;
    const triCountA = Math.floor(idxA.length / 3);
    for (const mB of meshesB) {
      const posB = mB.positions;
      const idxB = mB.indices;
      const triCountB = Math.floor(idxB.length / 3);

      // Build per-triangle AABBs for B once
      const bMins = new Float64Array(triCountB * 3);
      const bMaxs = new Float64Array(triCountB * 3);
      for (let tb = 0; tb < triCountB; tb++) {
        const i0 = idxB[tb * 3] * 3, i1 = idxB[tb * 3 + 1] * 3, i2 = idxB[tb * 3 + 2] * 3;
        bMins[tb * 3] = Math.min(posB[i0], posB[i1], posB[i2]);
        bMins[tb * 3 + 1] = Math.min(posB[i0 + 1], posB[i1 + 1], posB[i2 + 1]);
        bMins[tb * 3 + 2] = Math.min(posB[i0 + 2], posB[i1 + 2], posB[i2 + 2]);
        bMaxs[tb * 3] = Math.max(posB[i0], posB[i1], posB[i2]);
        bMaxs[tb * 3 + 1] = Math.max(posB[i0 + 1], posB[i1 + 1], posB[i2 + 1]);
        bMaxs[tb * 3 + 2] = Math.max(posB[i0 + 2], posB[i1 + 2], posB[i2 + 2]);
      }

      for (let ta = 0; ta < triCountA; ta++) {
        const a0 = idxA[ta * 3] * 3, a1 = idxA[ta * 3 + 1] * 3, a2 = idxA[ta * 3 + 2] * 3;
        const ax0 = posA[a0], ay0 = posA[a0 + 1], az0 = posA[a0 + 2];
        const ax1 = posA[a1], ay1 = posA[a1 + 1], az1 = posA[a1 + 2];
        const ax2 = posA[a2], ay2 = posA[a2 + 1], az2 = posA[a2 + 2];
        const aMinX = Math.min(ax0, ax1, ax2), aMinY = Math.min(ay0, ay1, ay2), aMinZ = Math.min(az0, az1, az2);
        const aMaxX = Math.max(ax0, ax1, ax2), aMaxY = Math.max(ay0, ay1, ay2), aMaxZ = Math.max(az0, az1, az2);

        for (let tb = 0; tb < triCountB; tb++) {
          const dx = Math.max(0, Math.max(aMinX - bMaxs[tb * 3], bMins[tb * 3] - aMaxX));
          const dy = Math.max(0, Math.max(aMinY - bMaxs[tb * 3 + 1], bMins[tb * 3 + 1] - aMaxY));
          const dz = Math.max(0, Math.max(aMinZ - bMaxs[tb * 3 + 2], bMins[tb * 3 + 2] - aMaxZ));
          if (dx * dx + dy * dy + dz * dz >= bestDistSq) continue;

          const b0 = idxB[tb * 3] * 3, b1 = idxB[tb * 3 + 1] * 3, b2 = idxB[tb * 3 + 2] * 3;
          const bx0 = posB[b0], by0 = posB[b0 + 1], bz0 = posB[b0 + 2];
          const bx1 = posB[b1], by1 = posB[b1 + 1], bz1 = posB[b1 + 2];
          const bx2 = posB[b2], by2 = posB[b2 + 1], bz2 = posB[b2 + 2];

          // Vertex-to-triangle checks (all 6 vertices)
          for (const [vx, vy, vz] of [[ax0, ay0, az0], [ax1, ay1, az1], [ax2, ay2, az2]] as const) {
            const q = closestPointOnTriangle(vx, vy, vz, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2);
            updateBest(vx, vy, vz, q[0], q[1], q[2]);
          }
          for (const [vx, vy, vz] of [[bx0, by0, bz0], [bx1, by1, bz1], [bx2, by2, bz2]] as const) {
            const q = closestPointOnTriangle(vx, vy, vz, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2);
            updateBest(q[0], q[1], q[2], vx, vy, vz);
          }
          // Edge-to-edge checks (9 pairs)
          const edgesA = [
            [ax0, ay0, az0, ax1, ay1, az1],
            [ax1, ay1, az1, ax2, ay2, az2],
            [ax2, ay2, az2, ax0, ay0, az0],
          ] as const;
          const edgesB = [
            [bx0, by0, bz0, bx1, by1, bz1],
            [bx1, by1, bz1, bx2, by2, bz2],
            [bx2, by2, bz2, bx0, by0, bz0],
          ] as const;
          for (const ea of edgesA) {
            for (const eb of edgesB) {
              const seg = closestPointsSegments(
                ea[0], ea[1], ea[2], ea[3], ea[4], ea[5],
                eb[0], eb[1], eb[2], eb[3], eb[4], eb[5],
              );
              if (seg.distSq < bestDistSq) {
                bestDistSq = seg.distSq;
                bestA = seg.c1;
                bestB = seg.c2;
              }
            }
          }
        }
      }
    }
  }

  return {
    distance: Number.isFinite(bestDistSq) ? Math.sqrt(Math.max(0, bestDistSq)) : 0,
    pointA: bestA,
    pointB: bestB,
  };
}

interface BrepClearancePairResult extends ClosestSurfacePair {
  readonly interferingVolumeMm3: number;
}

/**
 * Measures exact surface-to-surface clearance across two sets of world-placed B-Rep solids using
 * `@barocss/cad`'s `measureMinClearance` (which includes `#6222` analytical coaxial/parallel
 * cylindrical bore refinement), falling back to `closestMeshPair` only if a B-Rep is unavailable
 * or rejected as empty/degenerate.
 */
function measureBrepPairClearance(
  brepsA: readonly Brep[],
  brepsB: readonly Brep[],
  meshesA: readonly BodyResult['mesh'][],
  meshesB: readonly BodyResult['mesh'][],
): BrepClearancePairResult {
  let bestDist = Infinity;
  let bestA: Vec3 = [0, 0, 0];
  let bestB: Vec3 = [0, 0, 0];
  let interferingVolumeMm3 = 0;
  let anyMeasured = false;

  for (const bA of brepsA) {
    for (const bB of brepsB) {
      try {
        const res = measureMinClearance(bA, bB, {
          touchToleranceMm: 1e-3,
          computeExactVolume: true,
        });
        anyMeasured = true;
        if (
          res.interfering &&
          typeof res.exactIntersectionVolumeMm3 === 'number' &&
          Number.isFinite(res.exactIntersectionVolumeMm3) &&
          res.exactIntersectionVolumeMm3 > 0
        ) {
          interferingVolumeMm3 += res.exactIntersectionVolumeMm3;
        }
        const d = res.interfering ? 0 : res.minClearanceMm;
        if (Number.isFinite(d) && d < bestDist) {
          bestDist = d;
          bestA = [res.closestPointA[0], res.closestPointA[1], res.closestPointA[2]];
          bestB = [res.closestPointB[0], res.closestPointB[1], res.closestPointB[2]];
        }
      } catch {
        // Ignore degenerate/empty B-Rep and fall back to triangle mesh clearance below
      }
    }
  }

  if (anyMeasured && Number.isFinite(bestDist)) {
    return {
      distance: bestDist,
      pointA: bestA,
      pointB: bestB,
      interferingVolumeMm3,
    };
  }

  const meshClosest = closestMeshPair(meshesA, meshesB);
  return {
    distance: meshClosest.distance,
    pointA: meshClosest.pointA,
    pointB: meshClosest.pointB,
    interferingVolumeMm3: 0,
  };
}

function collectWorldParts(doc: StudioDoc): readonly WorldPartSolid[] {
  const solved = solveDoc(doc).doc;
  const parts: WorldPartSolid[] = [];
  const identityR: [number, number, number, number, number, number, number, number, number] = [
    1, 0, 0, 0, 1, 0, 0, 0, 1,
  ];

  const collectRecursive = (
    curDoc: StudioDoc,
    id: string,
    name: string,
    grounded: boolean,
    R: [number, number, number, number, number, number, number, number, number],
    t: Vec3,
  ) => {
    if (curDoc.nodes.length > 0) {
      const ev = evaluateDoc(curDoc, 0, 8, false);
      if (!ev.ok) {
        throw new CliRefusalError(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
      }
      const snap = snapshotOf(curDoc);
      const breps: Brep[] = [];
      const meshes: BodyResult['mesh'][] = [];
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      snap.outputs.forEach((out, idx) => {
        const body = ev.bodies[idx];
        if (!out.brep || !body) return;
        const wBrep = transformBrep(out.brep, {
          matrix: [R[0], R[1], R[2], R[3], R[4], R[5], R[6], R[7], R[8]],
          offset: [t[0], t[1], t[2]],
        });
        const placed = placeBody(
          {
            ...body,
            mesh: {
              ...body.mesh,
              positions: body.mesh.positions.slice(),
              normals: body.mesh.normals.slice(),
              edgeLines: body.mesh.edgeLines.slice(),
            },
          },
          R,
          [t[0], t[1], t[2]],
        );
        breps.push(wBrep);
        meshes.push(placed.mesh);
        minX = Math.min(minX, placed.mesh.bounds.min[0]);
        minY = Math.min(minY, placed.mesh.bounds.min[1]);
        minZ = Math.min(minZ, placed.mesh.bounds.min[2]);
        maxX = Math.max(maxX, placed.mesh.bounds.max[0]);
        maxY = Math.max(maxY, placed.mesh.bounds.max[1]);
        maxZ = Math.max(maxZ, placed.mesh.bounds.max[2]);
      });

      if (breps.length > 0) {
        // Also register per-body entries when multi-body base doc has no instances
        if (id === 'base' && (curDoc.instances?.length ?? 0) === 0 && breps.length > 1) {
          const bodyMeta = (curDoc as StudioDoc & { readonly bodies?: Readonly<Record<string, { readonly name?: string }>> }).bodies;
          for (let i = 0; i < breps.length; i++) {
            const bKey = ev.bodies[i]?.key ?? `body_${i}`;
            const mb = meshes[i].bounds;
            parts.push({
              id: bKey,
              name: bodyMeta?.[bKey]?.name || bKey,
              grounded: i === 0,
              breps: [breps[i]],
              meshes: [meshes[i]],
              min: [mb.min[0], mb.min[1], mb.min[2]],
              max: [mb.max[0], mb.max[1], mb.max[2]],
            });
          }
        } else {
          parts.push({
            id,
            name,
            grounded,
            breps,
            meshes,
            min: [minX, minY, minZ],
            max: [maxX, maxY, maxZ],
          });
        }
      }
    }

    for (const inst of curDoc.instances ?? []) {
      if (inst.hidden) continue;
      const pInst = inst as PartInstance;
      const childR = matMul(R, rotationMatrix(pInst.rotation));
      const childT = addVec3(t, mulMatVec(R, [pInst.position[0], pInst.position[1], pInst.position[2]]));
      const childId = id === 'base' ? pInst.id : `${id}/${pInst.id}`;
      collectRecursive(pInst.doc, childId, pInst.name || pInst.id, pInst.grounded === true, childR, childT);
    }
  };

  collectRecursive(solved, 'base', 'base', true, identityR, [0, 0, 0]);
  return parts;
}

function resolvePart(parts: readonly WorldPartSolid[], ref: string): WorldPartSolid {
  const wanted = ref.trim();
  const found = parts.find((p) => p.id === wanted || p.name === wanted);
  if (!found) {
    throw new CliRefusalError({
      code: 'PART_NOT_FOUND',
      message: `Joint part "${ref}" was not found. Available parts: ${parts.map((p) => `${p.id} (${p.name})`).join(', ') || 'none'}.`,
    });
  }
  return found;
}

function computeOverlapReliefDelta(
  partA: WorldPartSolid,
  partB: WorldPartSolid,
  overlapMin: Vec3,
  overlapMax: Vec3,
): Vec3 {
  const ox = Math.max(0, overlapMax[0] - overlapMin[0]);
  const oy = Math.max(0, overlapMax[1] - overlapMin[1]);
  const oz = Math.max(0, overlapMax[2] - overlapMin[2]);
  const cA = [
    0.5 * (partA.min[0] + partA.max[0]),
    0.5 * (partA.min[1] + partA.max[1]),
    0.5 * (partA.min[2] + partA.max[2]),
  ];
  const cB = [
    0.5 * (partB.min[0] + partB.max[0]),
    0.5 * (partB.min[1] + partB.max[1]),
    0.5 * (partB.min[2] + partB.max[2]),
  ];
  const extents = [ox, oy, oz];
  let bestAxis = 0;
  for (let k = 1; k < 3; k++) {
    if (extents[k] > 0 && (extents[bestAxis] <= 0 || extents[k] < extents[bestAxis])) {
      bestAxis = k;
    }
  }
  const sign = cB[bestAxis] >= cA[bestAxis] ? 1 : -1;
  const delta: [number, number, number] = [0, 0, 0];
  delta[bestAxis] = sign * extents[bestAxis];
  return delta;
}

/**
 * Measures air-gap clearance AND solid intersection volume across mating part pairs,
 * returning structured Gate G1 verdicts, contact coordinates, and displacement correction deltas.
 */
export function measureJoints(input: MeasureJointsInput): MeasureJointsReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !input.doc || typeof input.doc !== 'object') {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'measure_joints requires a valid StudioDoc.',
    });
  }

  const defaultMaxAirGapMm = input.maxAirGapMm ?? input.defaultMaxAirGapMm ?? DEFAULT_MAX_AIR_GAP_MM;
  const defaultMaxOverlapMm3 = input.defaultMaxOverlapMm3 ?? DEFAULT_MAX_OVERLAP_MM3;
  const strictG1OverlapMm3 = input.strictG1OverlapMm3 ?? STRICT_G1_MAX_OVERLAP_MM3;
  const autoAdjacencyMm = input.autoAdjacencyMm ?? DEFAULT_AUTO_ADJACENCY_MM;
  const checkFloatingParts =
    input.checkFloatingParts !== undefined
      ? input.checkFloatingParts
      : input.maxAirGapMm !== undefined || input.autoAdjacencyMm === undefined;

  for (const [label, val] of [
    ['maxAirGapMm', defaultMaxAirGapMm],
    ['defaultMaxOverlapMm3', defaultMaxOverlapMm3],
    ['strictG1OverlapMm3', strictG1OverlapMm3],
    ['autoAdjacencyMm', autoAdjacencyMm],
  ] as const) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new CliRefusalError({
        code: 'INVALID_PARAMS',
        message: `${label} must be a finite non-negative number.`,
      });
    }
  }

  const parts = collectWorldParts(input.doc);
  const partIndexById = new Map<string, number>();
  for (let i = 0; i < parts.length; i++) {
    partIndexById.set(parts[i].id, i);
  }
  let pairSelectionMode: 'explicit' | 'auto-adjacent' = 'explicit';
  interface ResolvedJointPairSpec extends JointPairSpec {
    readonly fromMate?: boolean;
  }
  const resolvedPairs: ResolvedJointPairSpec[] = [];

  if (Array.isArray(input.pairs) && input.pairs.length > 0) {
    for (let i = 0; i < input.pairs.length; i++) {
      const p = input.pairs[i];
      if (!p || typeof p !== 'object' || typeof p.a !== 'string' || !p.a.trim() || typeof p.b !== 'string' || !p.b.trim()) {
        throw new CliRefusalError({
          code: 'INVALID_PARAMS',
          message: `pairs[${i}] must specify non-empty strings "a" and "b".`,
        });
      }
      if (p.a.trim() === p.b.trim()) {
        throw new CliRefusalError({
          code: 'INVALID_PARAMS',
          message: `pairs[${i}] cannot compare part "${p.a}" with itself.`,
        });
      }
      if (p.maxAirGapMm !== undefined && (typeof p.maxAirGapMm !== 'number' || !Number.isFinite(p.maxAirGapMm) || p.maxAirGapMm < 0)) {
        throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `pairs[${i}].maxAirGapMm must be a finite non-negative number.` });
      }
      if (p.maxOverlapMm3 !== undefined && (typeof p.maxOverlapMm3 !== 'number' || !Number.isFinite(p.maxOverlapMm3) || p.maxOverlapMm3 < 0)) {
        throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `pairs[${i}].maxOverlapMm3 must be a finite non-negative number.` });
      }
      resolvedPairs.push(p);
    }
  } else {
    pairSelectionMode = 'auto-adjacent';
    const seen = new Set<string>();
    const pushUnique = (a: string, b: string, label?: string, fromMate = false) => {
      if (a === b) return;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seen.has(key)) return;
      seen.add(key);
      resolvedPairs.push({ a, b, ...(label ? { label } : {}), fromMate });
    };
    for (const mate of input.doc.mates ?? []) {
      const a = mate.a.part;
      const b = mate.b.part;
      if (parts.some((p) => p.id === a) && parts.some((p) => p.id === b)) {
        pushUnique(a, b, `mate:${mate.id}`, true);
      }
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const gap = aabbGap(parts[i].min, parts[i].max, parts[j].min, parts[j].max);
        if (gap <= autoAdjacencyMm) {
          pushUnique(parts[i].id, parts[j].id, undefined, false);
        }
      }
    }
  }

  interface StagedMeasuredPair {
    readonly idxA: number;
    readonly idxB: number;
    readonly fromMate: boolean;
    readonly airGapMm: number;
    readonly overlapMm3: number;
    readonly maxAirGapMm: number;
    readonly maxOverlapMm3: number;
    readonly entry: MeasuredJointEntry;
  }
  const stagedPairs: StagedMeasuredPair[] = [];
  const measuredPairClearance = new Map<string, { readonly dist: number; readonly contact: Vec3; readonly deltaAtoB: Vec3 }>();
  const pairCacheKey = (idA: string, idB: string): string => (idA < idB ? `${idA}\0${idB}` : `${idB}\0${idA}`);

  for (const spec of resolvedPairs) {
    const partA = resolvePart(parts, spec.a);
    const partB = resolvePart(parts, spec.b);
    const idxA = partIndexById.get(partA.id) ?? -1;
    const idxB = partIndexById.get(partB.id) ?? -1;
    const maxAirGapMm = spec.maxAirGapMm ?? defaultMaxAirGapMm;
    const maxOverlapMm3 = spec.maxOverlapMm3 ?? defaultMaxOverlapMm3;
    const label = spec.label?.trim() || `${partA.id}<->${partB.id}`;

    // 1. Analytic B-Rep overlap check when AABBs overlap
    let overlapMm3 = 0;
    let ovMinX = Infinity, ovMinY = Infinity, ovMinZ = Infinity;
    let ovMaxX = -Infinity, ovMaxY = -Infinity, ovMaxZ = -Infinity;
    const roughGap = aabbGap(partA.min, partA.max, partB.min, partB.max);

    if (roughGap <= 0.05) {
      for (const bA of partA.breps) {
        for (const bB of partB.breps) {
          try {
            const inter = booleanAnalytic(bA, bB, 'intersection', { allowEmpty: true });
            if (inter.faces.length > 0) {
              const mp = brepMassProperties(inter, 1.0);
              if (Number.isFinite(mp.volume) && mp.volume > 0) {
                overlapMm3 += mp.volume;
                const { min: imin, max: imax } = brepEnclosingBounds(inter);
                ovMinX = Math.min(ovMinX, imin[0]);
                ovMinY = Math.min(ovMinY, imin[1]);
                ovMinZ = Math.min(ovMinZ, imin[2]);
                ovMaxX = Math.max(ovMaxX, imax[0]);
                ovMaxY = Math.max(ovMaxY, imax[1]);
                ovMaxZ = Math.max(ovMaxZ, imax[2]);
              }
            }
          } catch {
            // Disjoint or tangent touch
          }
        }
      }
    }

    let airGapMm = 0;
    let contactWorldPos: Vec3;
    let correctionDeltaMm: Vec3;

    if (overlapMm3 > 1e-6 && Number.isFinite(ovMinX)) {
      airGapMm = 0;
      contactWorldPos = [
        0.5 * (ovMinX + ovMaxX),
        0.5 * (ovMinY + ovMaxY),
        0.5 * (ovMinZ + ovMaxZ),
      ];
      correctionDeltaMm = computeOverlapReliefDelta(
        partA,
        partB,
        [ovMinX, ovMinY, ovMinZ],
        [ovMaxX, ovMaxY, ovMaxZ],
      );
    } else {
      const closest = measureBrepPairClearance(partA.breps, partB.breps, partA.meshes, partB.meshes);
      if (closest.interferingVolumeMm3 > 1e-6) {
        overlapMm3 = closest.interferingVolumeMm3;
        airGapMm = 0;
        contactWorldPos = [
          0.5 * (closest.pointA[0] + closest.pointB[0]),
          0.5 * (closest.pointA[1] + closest.pointB[1]),
          0.5 * (closest.pointA[2] + closest.pointB[2]),
        ];
        correctionDeltaMm = computeOverlapReliefDelta(
          partA,
          partB,
          [
            Math.max(partA.min[0], partB.min[0]),
            Math.max(partA.min[1], partB.min[1]),
            Math.max(partA.min[2], partB.min[2]),
          ],
          [
            Math.min(partA.max[0], partB.max[0]),
            Math.min(partA.max[1], partB.max[1]),
            Math.min(partA.max[2], partB.max[2]),
          ],
        );
      } else {
        airGapMm = closest.distance;
        contactWorldPos = [
          0.5 * (closest.pointA[0] + closest.pointB[0]),
          0.5 * (closest.pointA[1] + closest.pointB[1]),
          0.5 * (closest.pointA[2] + closest.pointB[2]),
        ];
        // Vector to move B onto A to close air gap
        correctionDeltaMm = subVec3(closest.pointA, closest.pointB);
      }
    }

    const rGap = roundNum(airGapMm, 4);
    const rOverlap = roundNum(overlapMm3, 4);
    const rContact = roundVec3(contactWorldPos);
    const rDelta = roundVec3(correctionDeltaMm);

    const failureReasons: ('air_gap_exceeded' | 'overlap_exceeded')[] = [];
    if (airGapMm > maxAirGapMm) failureReasons.push('air_gap_exceeded');
    if (overlapMm3 > maxOverlapMm3) failureReasons.push('overlap_exceeded');
    const status: 'PASS' | 'FAIL' = failureReasons.length === 0 ? 'PASS' : 'FAIL';
    const strictG1Passed =
      status === 'PASS' && overlapMm3 <= Math.min(maxOverlapMm3, strictG1OverlapMm3);

    let guidance: string;
    if (failureReasons.includes('air_gap_exceeded')) {
      guidance = `Floating air gap ${rGap} mm > ${maxAirGapMm} mm between "${partA.id}" and "${partB.id}": translate "${partB.id}" by [${rDelta.join(', ')}] mm or add a coincident/fastened mate at [${rContact.join(', ')}].`;
    } else if (failureReasons.includes('overlap_exceeded')) {
      guidance = `Solid overlap ${rOverlap} mm³ > ${maxOverlapMm3} mm³ between "${partA.id}" and "${partB.id}" at [${rContact.join(', ')}]: offset "${partB.id}" by [${rDelta.join(', ')}] mm or cut a mating socket/clearance pocket.`;
    } else if (!strictG1Passed) {
      guidance = `Within tolerance (${rOverlap} mm³ <= ${maxOverlapMm3} mm³) but exceeds strict Gate G1 (${strictG1OverlapMm3} mm³): trim contact interference by [${rDelta.join(', ')}] mm.`;
    } else {
      guidance = `Mated contact verified between "${partA.id}" and "${partB.id}" (airGap=${rGap} mm, overlap=${rOverlap} mm³) at [${rContact.join(', ')}].`;
    }

    measuredPairClearance.set(pairCacheKey(partA.id, partB.id), {
      dist: airGapMm,
      contact: contactWorldPos,
      // delta to move the lexicographically second part toward the first
      deltaAtoB: partA.id < partB.id ? correctionDeltaMm : [-correctionDeltaMm[0], -correctionDeltaMm[1], -correctionDeltaMm[2]],
    });

    stagedPairs.push({
      idxA,
      idxB,
      fromMate: spec.fromMate === true,
      airGapMm,
      overlapMm3,
      maxAirGapMm,
      maxOverlapMm3,
      entry: {
        label,
        a: partA.id,
        b: partB.id,
        airGapMm: rGap,
        overlapMm3: rOverlap,
        maxAirGapMm,
        maxOverlapMm3,
        status,
        strictG1Passed,
        failureReasons,
        contactWorldPos: rContact,
        correctionDeltaMm: rDelta,
        guidance,
      },
    });
  }

  // Build assembly contact-graph connected components under edge condition:
  // exact surface clearance(i, j) <= defaultMaxAirGapMm.
  // Because the edge threshold matches `defaultMaxAirGapMm` exactly (no extra slack),
  // any pair with `airGapMm > defaultMaxAirGapMm` cannot itself be an edge; thus
  // `findComponent(i) === findComponent(j)` holds iff a multi-hop contacting chain
  // connects part i and part j through intermediate bodies (#6278).
  const nParts = parts.length;
  const distMat: number[][] = Array.from({ length: nParts }, () => new Array<number>(nParts).fill(Infinity));
  const witnessMat: Array<Array<{ readonly contact: Vec3; readonly deltaMoveJToI: Vec3 } | null>> =
    Array.from({ length: nParts }, () => new Array<{ readonly contact: Vec3; readonly deltaMoveJToI: Vec3 } | null>(nParts).fill(null));

  const getPairDist = (i: number, j: number): { readonly dist: number; readonly contact: Vec3; readonly deltaMoveJToI: Vec3 } => {
    if (Number.isFinite(distMat[i][j]) && witnessMat[i][j]) {
      return { dist: distMat[i][j], contact: witnessMat[i][j]!.contact, deltaMoveJToI: witnessMat[i][j]!.deltaMoveJToI };
    }
    const pI = parts[i];
    const pJ = parts[j];
    const cached = measuredPairClearance.get(pairCacheKey(pI.id, pJ.id));
    let dist: number;
    let contact: Vec3;
    let deltaMoveJToI: Vec3;
    if (cached) {
      dist = cached.dist;
      contact = cached.contact;
      deltaMoveJToI = pI.id < pJ.id ? cached.deltaAtoB : [-cached.deltaAtoB[0], -cached.deltaAtoB[1], -cached.deltaAtoB[2]];
    } else {
      const res = measureBrepPairClearance(pI.breps, pJ.breps, pI.meshes, pJ.meshes);
      dist = res.interferingVolumeMm3 > 1e-6 ? 0 : res.distance;
      contact = [
        0.5 * (res.pointA[0] + res.pointB[0]),
        0.5 * (res.pointA[1] + res.pointB[1]),
        0.5 * (res.pointA[2] + res.pointB[2]),
      ];
      deltaMoveJToI = subVec3(res.pointA, res.pointB);
    }
    distMat[i][j] = dist;
    distMat[j][i] = dist;
    witnessMat[i][j] = { contact, deltaMoveJToI };
    witnessMat[j][i] = { contact, deltaMoveJToI: [-deltaMoveJToI[0], -deltaMoveJToI[1], -deltaMoveJToI[2]] };
    return { dist, contact, deltaMoveJToI };
  };

  const parent = Array.from({ length: nParts }, (_, i) => i);
  const findComponent = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const uniteComponents = (a: number, b: number) => {
    const ra = findComponent(a);
    const rb = findComponent(b);
    if (ra !== rb) parent[rb] = ra;
  };

  if (nParts >= 2) {
    for (let i = 0; i < nParts; i++) {
      for (let j = i + 1; j < nParts; j++) {
        const rough = aabbGap(parts[i].min, parts[i].max, parts[j].min, parts[j].max);
        if (rough > defaultMaxAirGapMm + 1e-6) continue;
        const { dist } = getPairDist(i, j);
        if (dist <= defaultMaxAirGapMm) {
          uniteComponents(i, j);
        }
      }
    }
  }

  // Finalize reported joints: in auto-adjacent mode, exclude non-mated, non-overlapping
  // broadphase pairs separated by > maxAirGapMm that are already connected via intermediate
  // contacting bodies in the same connected component (e.g., base_pad <-> brass_knob in a
  // 3-tier vertical stack through puck_body — #6278).
  const joints: MeasuredJointEntry[] = [];
  let maxAirGapObservedMm = 0;
  let maxOverlapObservedMm3 = 0;

  for (const staged of stagedPairs) {
    const isNonAdjacentConnectedBroadphasePair =
      pairSelectionMode === 'auto-adjacent' &&
      !staged.fromMate &&
      staged.overlapMm3 <= staged.maxOverlapMm3 &&
      staged.overlapMm3 <= 1e-6 &&
      staged.airGapMm > staged.maxAirGapMm &&
      staged.idxA >= 0 &&
      staged.idxB >= 0 &&
      findComponent(staged.idxA) === findComponent(staged.idxB);

    if (isNonAdjacentConnectedBroadphasePair) {
      continue;
    }

    joints.push(staged.entry);
    if (staged.entry.airGapMm > maxAirGapObservedMm) maxAirGapObservedMm = staged.entry.airGapMm;
    if (staged.entry.overlapMm3 > maxOverlapObservedMm3) maxOverlapObservedMm3 = staged.entry.overlapMm3;
  }

  // Detect disconnected / floating parts whose minimum clearance to the rest of the assembly exceeds defaultMaxAirGapMm
  const airGapFailures: FloatingPartAirGapFailure[] = [];
  if (checkFloatingParts && nParts >= 2) {
    const compMap = new Map<number, number[]>();
    for (let i = 0; i < nParts; i++) {
      const r = findComponent(i);
      const list = compMap.get(r);
      if (list) list.push(i);
      else compMap.set(r, [i]);
    }

    if (compMap.size > 1) {
      const components = [...compMap.values()];
      // Anchor component: first component containing a grounded part, else the largest component (tie-break: index 0)
      let anchorIdx = components.findIndex((c) => c.some((idx) => parts[idx].grounded));
      if (anchorIdx < 0) {
        anchorIdx = 0;
        for (let c = 1; c < components.length; c++) {
          if (components[c].length > components[anchorIdx].length) anchorIdx = c;
        }
      }

      for (let cIdx = 0; cIdx < components.length; cIdx++) {
        if (cIdx === anchorIdx) continue;
        const comp = components[cIdx];
        const compSet = new Set(comp);
        let bestDist = Infinity;
        let bestPartIdx = comp[0];
        let bestOtherIdx = components[anchorIdx][0];
        let bestContact: Vec3 = [0, 0, 0];
        let bestDelta: Vec3 = [0, 0, 0];

        for (const pi of comp) {
          for (let oj = 0; oj < nParts; oj++) {
            if (compSet.has(oj)) continue;
            const rough = aabbGap(parts[pi].min, parts[pi].max, parts[oj].min, parts[oj].max);
            if (rough > bestDist + 1e-6) continue;
            const pair = getPairDist(oj, pi);
            if (pair.dist < bestDist) {
              bestDist = pair.dist;
              bestPartIdx = pi;
              bestOtherIdx = oj;
              bestContact = pair.contact;
              bestDelta = pair.deltaMoveJToI;
            }
          }
        }

        if (bestDist > defaultMaxAirGapMm) {
          const rMin = roundNum(bestDist, 4);
          if (rMin > maxAirGapObservedMm) maxAirGapObservedMm = rMin;
          const part = parts[bestPartIdx];
          const nearest = parts[bestOtherIdx];
          const rContact = roundVec3(bestContact);
          const rDelta = roundVec3(bestDelta);
          const kind: 'floating_part' | 'disconnected_component' =
            comp.length === 1 ? 'floating_part' : 'disconnected_component';
          airGapFailures.push({
            partId: part.id,
            partName: part.name,
            nearestPartId: nearest.id,
            nearestPartName: nearest.name,
            minClearanceMm: rMin,
            maxAirGapMm: defaultMaxAirGapMm,
            kind,
            componentPartIds: comp.map((idx) => parts[idx].id),
            contactWorldPos: rContact,
            correctionDeltaMm: rDelta,
            guidance:
              kind === 'floating_part'
                ? `Floating part "${part.id}" has minimum clearance ${rMin} mm > ${defaultMaxAirGapMm} mm to nearest part "${nearest.id}": translate "${part.id}" by [${rDelta.join(', ')}] mm to close the air gap.`
                : `Disconnected sub-assembly [${comp.map((idx) => parts[idx].id).join(', ')}] floats ${rMin} mm > ${defaultMaxAirGapMm} mm from "${nearest.id}": translate by [${rDelta.join(', ')}] mm to mate with the assembly.`,
          });
        }
      }
    }
  }

  const passCount = joints.filter((j) => j.status === 'PASS').length;
  const failCount = joints.length - passCount;
  const floatingPartCount = airGapFailures.length;
  const passed = joints.length > 0 && failCount === 0 && floatingPartCount === 0;
  const strictPassed = passed && joints.every((j) => j.strictG1Passed);

  const evidence = buildAnalysisEvidenceReport({
    kind: 'clearance',
    passed,
    doc: input.doc,
    surface: input.surface ?? 'mcp',
    checkerVersion: 'barocss-cad-measure-joints-v1',
    observation: {
      metric: 'joint_gate_g1',
      observed: failCount + floatingPartCount,
      expected: 0,
      unit: 'failing_joints',
    },
    reason: passed
      ? `All ${joints.length} measured joint(s) passed air-gap & overlap bounds with 0 floating parts.`
      : `${failCount}/${joints.length} joint(s) failed and ${floatingPartCount} floating-part air-gap failure(s) detected (maxAirGap=${maxAirGapObservedMm} mm, maxOverlap=${maxOverlapObservedMm3} mm³).`,
  });

  return {
    schema: MEASURE_JOINTS_SCHEMA,
    version: MEASURE_JOINTS_VERSION,
    ok: true,
    passed,
    revision: revisionOf(input.doc),
    digest: digestOf(input.doc),
    pairSelectionMode,
    joints,
    airGapFailures,
    gateG1: {
      passed,
      strictPassed,
      totalPairs: joints.length,
      passCount,
      failCount,
      floatingPartCount,
      maxAirGapObservedMm,
      maxOverlapObservedMm3,
      maxAirGapLimitMm: defaultMaxAirGapMm,
      maxOverlapLimitMm3: defaultMaxOverlapMm3,
      strictOverlapLimitMm3: strictG1OverlapMm3,
    },
    evidence,
  };
}

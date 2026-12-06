// Engineering physics adapter over `@barocss/physics/engineering` (#999):
// Bridges StudioDoc / evaluated BodyResult[] / assembly FK poses to static assembly stability,
// gravity drop-settle simulation, and articulated motion clearance with persistent CAD face IDs.
import {
  checkAssemblyStability,
  checkMotionClearance,
  simulateDropSettle,
  type ClearanceMeshFace,
  type ClearancePartInput,
  type EngineeringPose,
  type MotionStepSample,
  type StabilityBodyInput,
} from '@barocss/physics/engineering';
import type { Brep } from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import { lookKey } from '../doc/lookKey';
import { briefMaterial, materialData, materialOf } from '../doc/materials';
import { evaluateDoc, partBreps, placeBody, type BodyResult, type EvalResult } from '../engine/evaluate';
import { rotationMatrix } from '../engine/placement';
import { solveDoc } from '../assembly/edit';
import { BASE } from '../assembly/mates';
import { cutDocOf } from '../assembly/cuts';
import { looksDocOf } from '../assembly/looks';
import { forwardKinematics } from '../robot/fk';
import { partParent } from '../robot/sweep';
import { jointValuesIn, jointValuesOut } from '../robot/units';
import { robotViewOf, treeOf, type RobotView } from '../robot/verbs';
import { r3Signed as r3, r6 } from '../util/round';
import type { Vec3 as Vec3Tuple } from '../doc/refTypes';

export type StabilityStatus = 'stable' | 'marginal' | 'tipping';

export interface DocStabilityOptions {
  /** Support plane elevation along support normal (mm). Defaults to the assembly's lowest contact elevation. */
  readonly datumZ?: number;
  /** Minimum required stability margin (mm) to be considered stable. Defaults to 0. */
  readonly minMarginMm?: number;
  /** Optional margin threshold (mm) below which a stable assembly is flagged as 'marginal'. */
  readonly marginalThresholdMm?: number;
  /** Gravity direction vector. Defaults to [0, 0, -1]. */
  readonly gravity?: readonly [number, number, number];
  /** Include visible placed assembly instances alongside base bodies. Defaults to true. */
  readonly includeInstances?: boolean;
  /** Optional pre-evaluated instance bodies (local coordinates) to avoid re-evaluating instances. */
  readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  /** Optional pre-evaluated, already-placed instance bodies (world coordinates) from the live worker cache (#1082). */
  readonly placedInstanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  /** Maximum height above the support plane (mm) for vertices to contribute to the support polygon. */
  readonly contactToleranceMm?: number;
}

export interface DocStabilityTippingEdge {
  readonly edgeIndex: number;
  readonly startMm: readonly [number, number, number];
  readonly endMm: readonly [number, number, number];
  readonly closestPointMm: readonly [number, number, number];
}

export interface DocStabilityResult {
  readonly stable: boolean;
  readonly status: StabilityStatus;
  readonly marginMm: number;
  readonly minMarginMm: number;
  readonly datumZ: number;
  readonly centerOfMassMm: readonly [number, number, number];
  readonly projectedComMm: readonly [number, number, number];
  readonly totalMassKg: number;
  readonly supportAreaMm2: number;
  readonly supportPolygonVertices: readonly (readonly [number, number, number])[];
  readonly tippingDirection: readonly [number, number, number];
  readonly tippingEdge: DocStabilityTippingEdge | null;
  readonly bodyIds: readonly string[];
  readonly bodies: readonly {
    readonly id: string;
    readonly massKg: number;
    readonly comMm: readonly [number, number, number];
  }[];
}

export interface DocDropSettleOptions {
  /** Support datum plane elevation Z (mm). Defaults to 0 (or body bottom Z when the body sits below Z=0). */
  readonly datumZ?: number;
  /** Initial height above datumZ (mm) for the body's lowest point. Defaults to the body's current elevation. */
  readonly dropHeightMm?: number;
  /** Maximum simulated duration in seconds. Defaults to 5 s (600 steps at 1/120 s). */
  readonly durationSec?: number;
  /** Specific body key to drop. Defaults to the first solid body. */
  readonly body?: string;
  /** Optional gravity acceleration vector (m/s²). Defaults to [0, 0, -9.81]. */
  readonly gravityMps2?: readonly [number, number, number];
}

export interface DocDropSettleResult {
  readonly bodyId: string;
  readonly datumZ: number;
  readonly converged: boolean;
  readonly restingStable: boolean;
  readonly inContact: boolean;
  readonly contactCount: number;
  readonly settledPose: {
    readonly positionMm: readonly [number, number, number];
    readonly orientationXYZW: readonly [number, number, number, number];
  };
  readonly partTransformMm: {
    readonly translationMm: readonly [number, number, number];
    readonly orientationXYZW: readonly [number, number, number, number];
  };
  readonly initialBottomZMm: number;
  readonly settledBottomZMm: number;
  readonly heightDeltaMm: number;
  readonly clearanceToDatumMm: number;
  readonly tiltDeg: number;
  readonly rotationDeltaDeg: number;
  readonly contactPointMm: readonly [number, number, number] | null;
  readonly simulatedTimeSec: number;
  readonly stepsSimulated: number;
  readonly massKg: number;
}

export interface DocMotionClearanceOptions {
  /** Target joint values by joint key (degrees for turning joints, mm for prismatic joints). */
  readonly to: Readonly<Record<string, number>>;
  /** Starting joint values by joint key (defaults to 0 / solved home pose for omitted joints). */
  readonly from?: Readonly<Record<string, number>>;
  /** Number of evenly spaced trajectory samples to evaluate (default 16, range 1..200). */
  readonly steps?: number;
  /** Minimum required clearance (mm). Defaults to 0. */
  readonly minClearanceMm?: number;
  /** Stop after the first detected collision. Defaults to false. */
  readonly stopOnFirstCollision?: boolean;
  /** Optional pre-built RobotView to reuse evaluated instances. */
  readonly view?: RobotView;
}

export interface DocMotionClearanceDetail {
  readonly stepIndex: number;
  readonly t: number;
  readonly jointValues: Record<string, number>;
  readonly clearanceMm: number;
  readonly partA: string;
  readonly partB: string;
  readonly faceIdA: string | null;
  readonly faceIdB: string | null;
  readonly contactPointMm: readonly [number, number, number] | null;
}

export interface DocMotionClearanceResult {
  readonly colliding: boolean;
  readonly ok: boolean;
  readonly minClearanceMm: number | null;
  readonly requiredClearanceMm: number;
  readonly worstStep: DocMotionClearanceDetail | null;
  readonly firstCollision: DocMotionClearanceDetail | null;
  readonly stepsEvaluated: number;
  readonly partsChecked: readonly string[];
  readonly ignoredPairs: readonly (readonly [string, string])[];
}

type QuatTuple = [number, number, number, number];
type EvaluateDocFn = (doc: StudioDoc) => Promise<EvalResult | null>;

const r3v = (v: readonly number[]): [number, number, number] => [r3(v[0]), r3(v[1]), r3(v[2])];

function densityGPerCm3Of(doc: StudioDoc, body: BodyResult): number {
  const own = doc.bodies?.[lookKey(doc.nodes, body)]?.material;
  const requested = own === undefined || own === '' ? briefMaterial(doc) : own;
  const known = typeof requested === 'string' ? materialData(requested) : undefined;
  return (known ?? materialOf(undefined)).density;
}

function normalizeVec3(v: readonly [number, number, number]): Vec3Tuple {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12) || !Number.isFinite(len)) {
    throw new Error('Vector must be finite and non-zero.');
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Convert a row-major 3×3 right-handed rotation matrix to a unit XYZW quaternion. */
export function mat3ToQuatXYZW(R: ArrayLike<number>): QuatTuple {
  const m00 = R[0], m01 = R[1], m02 = R[2];
  const m10 = R[3], m11 = R[4], m12 = R[5];
  const m20 = R[6], m21 = R[7], m22 = R[8];
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = 2 * Math.sqrt(Math.max(1e-18, 1 + trace));
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(Math.max(1e-18, 1 + m00 - m11 - m22));
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(Math.max(1e-18, 1 + m11 - m00 - m22));
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(Math.max(1e-18, 1 + m22 - m00 - m11));
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const norm = Math.hypot(x, y, z, w);
  if (!(norm > 1e-12)) return [0, 0, 0, 1];
  return [x / norm, y / norm, z / norm, w / norm];
}

function clonePlacedBody(b: BodyResult, rotation: readonly number[], position: readonly number[]): BodyResult {
  return placeBody(
    {
      ...b,
      mesh: {
        ...b.mesh,
        positions: b.mesh.positions.slice(),
        normals: b.mesh.normals.slice(),
        edgeLines: b.mesh.edgeLines.slice(),
      },
    },
    rotationMatrix(rotation),
    position,
  );
}

interface ParticipatingBody {
  readonly id: string;
  readonly body: BodyResult;
  readonly densityGPerCm3: number;
  readonly brep?: Brep;
}

function collectStabilityBodies(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: DocStabilityOptions,
): ParticipatingBody[] {
  const out: ParticipatingBody[] = [];
  let cachedBaseBreps: Map<string, Brep> | null = null;
  const baseBrepFor = (key: string): Brep | undefined => {
    if (!cachedBaseBreps) {
      cachedBaseBreps = new Map();
      try {
        for (const item of partBreps(doc)) cachedBaseBreps.set(item.key, item.brep);
      } catch {
        // Fallback to direct body mass properties if B-Rep snapshot is unavailable.
      }
    }
    return cachedBaseBreps.get(key);
  };

  for (const b of bodies) {
    const densityGPerCm3 = densityGPerCm3Of(doc, b);
    const hasDirect = b.volume !== null && b.volume > 0 && Number.isFinite(b.volume) && !!b.centroid;
    const brep = hasDirect ? undefined : baseBrepFor(b.key);
    if (!hasDirect && !brep) continue;
    out.push({ id: b.key, body: b, densityGPerCm3, brep });
  }

  if (options.includeInstances !== false && doc.instances?.length) {
    if (options.placedInstanceBodies) {
      for (const inst of doc.instances) {
        if (inst.hidden) continue;
        const placedBodies = options.placedInstanceBodies.get(inst.id);
        if (!placedBodies?.length) continue;
        const looksDoc = looksDocOf(inst);
        for (const placed of placedBodies) {
          if (placed.volume === null || !(placed.volume > 0) || !placed.centroid) continue;
          const densityGPerCm3 = densityGPerCm3Of(looksDoc, placed);
          const id = placedBodies.length === 1 ? inst.id : `${inst.id}:${placed.key}`;
          out.push({ id, body: placed, densityGPerCm3 });
        }
      }
    } else {
      const solved = solveDoc(doc).doc;
      for (const inst of solved.instances ?? []) {
        if (inst.hidden) continue;
        let instBodies = options.instanceBodies?.get(inst.id);
        if (!instBodies) {
          try {
            const evalRes = evaluateDoc(cutDocOf(inst, solved), 0);
            instBodies = evalRes.ok ? evalRes.bodies : [];
          } catch {
            instBodies = [];
          }
        }
        if (!instBodies.length) continue;
        const looksDoc = looksDocOf(inst);
        for (const localBody of instBodies) {
          if (localBody.volume === null || !(localBody.volume > 0) || !localBody.centroid) continue;
          const placed = clonePlacedBody(localBody, inst.rotation, inst.position);
          const densityGPerCm3 = densityGPerCm3Of(looksDoc, localBody);
          const id = instBodies.length === 1 ? inst.id : `${inst.id}:${localBody.key}`;
          out.push({ id, body: placed, densityGPerCm3 });
        }
      }
    }
  }

  return out;
}

/**
 * Evaluate static tipping stability of the document's evaluated bodies (and placed assembly instances)
 * against a support plane using `@barocss/physics/engineering`'s `checkAssemblyStability`.
 */
export function evaluateDocStability(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: DocStabilityOptions = {},
): DocStabilityResult | null {
  const participating = collectStabilityBodies(doc, bodies, options);
  if (!participating.length) return null;

  const gravity = normalizeVec3(options.gravity ?? [0, 0, -1]);
  const normal: Vec3Tuple = [-gravity[0], -gravity[1], -gravity[2]];

  let minH = Infinity;
  let maxH = -Infinity;
  for (const item of participating) {
    const pos = item.body.mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const h = pos[i] * normal[0] + pos[i + 1] * normal[1] + pos[i + 2] * normal[2];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return null;

  const spanH = Math.max(0, maxH - minH);
  const contactTol = options.contactToleranceMm !== undefined
    ? Math.max(1e-6, options.contactToleranceMm)
    : Math.min(0.25, Math.max(1e-3, spanH * 0.25));

  const datumElevation = options.datumZ !== undefined ? options.datumZ : minH;
  const planeOrigin: Vec3Tuple = [normal[0] * datumElevation, normal[1] * datumElevation, normal[2] * datumElevation];

  const collectAtHeight = (targetH: number): Vec3Tuple[] => {
    const pts: Vec3Tuple[] = [];
    for (const item of participating) {
      const pos = item.body.mesh.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        const h = x * normal[0] + y * normal[1] + z * normal[2];
        if (Math.abs(h - targetH) <= contactTol) pts.push([x, y, z]);
      }
    }
    return pts;
  };

  let supportPoints = collectAtHeight(datumElevation);
  if (!supportPoints.length) {
    supportPoints = collectAtHeight(minH);
  }
  if (!supportPoints.length) return null;

  const stabilityBodies: StabilityBodyInput[] = participating.map(item => {
    const b = item.body;
    if (b.volume !== null && b.volume > 0 && Number.isFinite(b.volume) && b.centroid) {
      // volume (mm³) * density (g/cm³) / 1e6 -> kg
      const massKg = (b.volume * item.densityGPerCm3) / 1e6;
      return {
        id: item.id,
        massKg,
        comMM: [b.centroid[0], b.centroid[1], b.centroid[2]],
      };
    }
    return {
      id: item.id,
      brep: item.brep!,
      densityGPerCm3: item.densityGPerCm3,
    };
  });

  const minMarginMm = options.minMarginMm ?? 0;
  const raw = checkAssemblyStability({
    bodies: stabilityBodies,
    supportPointsMM: supportPoints,
    supportPlane: { originMM: planeOrigin, normal },
    gravityDirection: gravity,
    minMarginMM: minMarginMm,
  });

  const supportRadius = Math.sqrt(Math.max(0, raw.supportAreaMM2) / Math.PI);
  const marginalThreshold = options.marginalThresholdMm !== undefined
    ? options.marginalThresholdMm
    : Math.max(minMarginMm, Math.min(5, supportRadius * 0.15));

  const status: StabilityStatus = !raw.stable
    ? 'tipping'
    : raw.marginMM < marginalThreshold
      ? 'marginal'
      : 'stable';

  return {
    stable: raw.stable,
    status,
    marginMm: r3(raw.marginMM),
    minMarginMm: r3(minMarginMm),
    datumZ: r3(datumElevation),
    centerOfMassMm: r3v(raw.centerOfMassMM),
    projectedComMm: r3v(raw.projectedComMM),
    totalMassKg: r6(raw.totalMassKg),
    supportAreaMm2: r3(raw.supportAreaMM2),
    supportPolygonVertices: raw.supportPolygonMM.map(r3v),
    tippingDirection: r3v(raw.tippingDirection),
    tippingEdge: raw.tippingEdge
      ? {
          edgeIndex: raw.tippingEdge.edgeIndex,
          startMm: r3v(raw.tippingEdge.startMM),
          endMm: r3v(raw.tippingEdge.endMM),
          closestPointMm: r3v(raw.tippingEdge.closestPointMM),
        }
      : null,
    bodyIds: participating.map(p => p.id),
    bodies: raw.bodies.map(b => ({
      id: b.id,
      massKg: r6(b.massKg),
      comMm: r3v(b.comMM),
    })),
  };
}

/**
 * Simulate dropping a solid body under gravity onto a horizontal datum plane using
 * `@barocss/physics/engineering`'s `simulateDropSettle`.
 */
export function evaluateDocDropSettle(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: DocDropSettleOptions = {},
): DocDropSettleResult {
  const target = options.body !== undefined
    ? bodies.find(b => b.key === options.body)
    : bodies.find(b => b.volume !== null && b.volume > 0) ?? bodies[0];
  if (!target) {
    throw new Error(
      options.body !== undefined
        ? `No body "${options.body}"; bodies: ${bodies.map(b => b.key).join(', ') || 'none'}.`
        : 'The part has no evaluated solid body to drop-settle.',
    );
  }

  const bounds = target.mesh.bounds;
  const zMin = bounds.min[2];
  const zMax = bounds.max[2];
  if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) {
    throw new Error(`Body "${target.key}" has non-finite bounds.`);
  }

  const datumZ = options.datumZ !== undefined ? options.datumZ : (zMin >= 0 ? 0 : zMin);
  const dz = options.dropHeightMm !== undefined ? (datumZ + options.dropHeightMm) - zMin : 0;
  const initialBottomZ = zMin + dz;
  const densityGPerCm3 = densityGPerCm3Of(doc, target);

  let brep: Brep | undefined;
  try {
    brep = partBreps(doc).find(item => item.key === target.key)?.brep;
  } catch {
    brep = undefined;
  }

  const fixedStepSeconds = 1 / 120;
  const maxSteps = options.durationSec !== undefined
    ? Math.max(1, Math.min(3600, Math.round(options.durationSec / fixedStepSeconds)))
    : 600;

  let partInput: Parameters<typeof simulateDropSettle>[0]['part'];
  if (brep) {
    partInput = {
      kind: 'brep',
      id: target.key,
      brep,
      densityGPerCm3,
      initialPose: { positionMM: [0, 0, dz], orientationXYZW: [0, 0, 0, 1] },
    };
  } else {
    const halfExtentsMM: Vec3Tuple = [
      Math.max((bounds.max[0] - bounds.min[0]) * 0.5, 0.1),
      Math.max((bounds.max[1] - bounds.min[1]) * 0.5, 0.1),
      Math.max((zMax - zMin) * 0.5, 0.1),
    ];
    const centerMM: Vec3Tuple = [
      (bounds.min[0] + bounds.max[0]) * 0.5,
      (bounds.min[1] + bounds.max[1]) * 0.5,
      (zMin + zMax) * 0.5 + dz,
    ];
    const volMm3 = target.volume && target.volume > 0
      ? target.volume
      : 8 * halfExtentsMM[0] * halfExtentsMM[1] * halfExtentsMM[2];
    const massKg = Math.max(1e-6, (volMm3 * densityGPerCm3) / 1e6);
    partInput = {
      kind: 'box',
      id: target.key,
      massKg,
      halfExtentsMM,
      initialPose: { positionMM: centerMM, orientationXYZW: [0, 0, 0, 1] },
    };
  }

  const raw = simulateDropSettle({
    part: partInput,
    datumPlane: { originMM: [0, 0, datumZ], normal: [0, 0, 1] },
    ...(options.gravityMps2 ? { gravityMps2: [...options.gravityMps2] as Vec3Tuple } : {}),
    fixedStepSeconds,
    maxSteps,
  });

  const restingStable = raw.converged && raw.inContact && raw.tiltAngleDeg <= 5;
  return {
    bodyId: target.key,
    datumZ: r3(datumZ),
    converged: raw.converged,
    restingStable,
    inContact: raw.inContact,
    contactCount: raw.inContact ? 1 : 0,
    settledPose: {
      positionMm: r3v(raw.finalPose.positionMM),
      orientationXYZW: [
        r6(raw.finalPose.orientationXYZW[0]),
        r6(raw.finalPose.orientationXYZW[1]),
        r6(raw.finalPose.orientationXYZW[2]),
        r6(raw.finalPose.orientationXYZW[3]),
      ],
    },
    partTransformMm: {
      translationMm: r3v(raw.partTransformMM.translationMM),
      orientationXYZW: [
        r6(raw.partTransformMM.orientationXYZW[0]),
        r6(raw.partTransformMM.orientationXYZW[1]),
        r6(raw.partTransformMM.orientationXYZW[2]),
        r6(raw.partTransformMM.orientationXYZW[3]),
      ],
    },
    initialBottomZMm: r3(initialBottomZ),
    settledBottomZMm: r3(raw.contactHeightMM),
    heightDeltaMm: r3(raw.contactHeightMM - initialBottomZ),
    clearanceToDatumMm: r3(raw.clearanceToDatumMM),
    tiltDeg: r3(raw.tiltAngleDeg),
    rotationDeltaDeg: r3(raw.rotationDeltaDeg),
    contactPointMm: raw.contactPointMM ? r3v(raw.contactPointMM) : null,
    simulatedTimeSec: r6(raw.simulatedTimeSeconds),
    stepsSimulated: raw.stepsSimulated,
    massKg: r6(raw.massKg),
  };
}

function buildClearancePartFromBodies(id: string, partBodies: readonly BodyResult[]): ClearancePartInput | null {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const b of partBodies) {
    totalVerts += b.mesh.positions.length / 3;
    totalIndices += b.mesh.indices.length;
  }
  if (totalVerts < 3 || totalIndices < 3) return null;

  const positions = new Float64Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);
  const faces: ClearanceMeshFace[] = [];

  let vOffset = 0;
  let iOffset = 0;
  for (const b of partBodies) {
    const m = b.mesh;
    positions.set(m.positions, vOffset * 3);
    const triCount = m.indices.length / 3;

    let runFaceId: string | null = null;
    let runStart = iOffset;
    let runCount = 0;

    const flushRun = () => {
      if (runFaceId !== null && runCount > 0) {
        faces.push({ faceId: runFaceId, indexOffset: runStart, indexCount: runCount });
      }
    };

    for (let t = 0; t < triCount; t++) {
      const a = m.indices[t * 3];
      const c = m.indices[t * 3 + 1];
      const d = m.indices[t * 3 + 2];
      indices[iOffset] = a + vOffset;
      indices[iOffset + 1] = c + vOffset;
      indices[iOffset + 2] = d + vOffset;

      const faceIdx = Math.round(m.faceOfVertex[a] ?? -1);
      const dispFace = faceIdx >= 0 ? m.faces[faceIdx] : undefined;
      const faceId = dispFace ? (dispFace.name.split('+')[0] || dispFace.id || null) : null;

      if (faceId === runFaceId) {
        runCount += 3;
      } else {
        flushRun();
        runFaceId = faceId;
        runStart = iOffset;
        runCount = 3;
      }
      iOffset += 3;
    }
    flushRun();
    vOffset += m.positions.length / 3;
  }

  return {
    id,
    geometry: {
      kind: 'mesh',
      positionsMM: positions,
      indices,
      faces,
    },
  };
}

/**
 * Evaluate minimum clearance and exact face-to-face collision events across an articulated
 * joint trajectory (or multi-part assembly) using `@barocss/physics/engineering`'s `checkMotionClearance`.
 */
export async function evaluateDocMotionClearance(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: EvaluateDocFn,
  options: DocMotionClearanceOptions,
): Promise<DocMotionClearanceResult> {
  const view = options.view ?? await robotViewOf(doc, bodies, evaluate);
  const tree = treeOf(view);
  const jointKeys = new Set(tree.joints.map(j => j.key));
  const fromPublic = options.from ?? {};
  const toPublic = options.to ?? {};

  for (const map of [fromPublic, toPublic]) {
    for (const [k, v] of Object.entries(map)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`Joint value for "${k}" must be a finite number.`);
      }
      if (!jointKeys.has(k)) {
        throw new Error(`No joint ${k}; joints: ${[...jointKeys].join(', ') || 'none'}.`);
      }
    }
  }

  const stepsCount = options.steps !== undefined ? Math.floor(options.steps) : 16;
  if (!Number.isFinite(stepsCount) || stepsCount < 1 || stepsCount > 200) {
    throw new Error('"steps" must be an integer between 1 and 200.');
  }
  const requiredClearanceMm = options.minClearanceMm ?? 0;
  if (!Number.isFinite(requiredClearanceMm) || requiredClearanceMm < 0) {
    throw new Error('"minClearanceMm" must be a finite non-negative number.');
  }

  const solved = solveDoc(view.doc).doc;
  const parts: ClearancePartInput[] = [];

  if (solved.instances?.length) {
    const basePart = buildClearancePartFromBodies(BASE, view.bodies);
    if (basePart) parts.push(basePart);
    for (const inst of solved.instances) {
      if (inst.hidden) continue;
      const placedBodies = (view.parts.get(inst.id) ?? []).map(b => clonePlacedBody(b, inst.rotation, inst.position));
      const instPart = buildClearancePartFromBodies(inst.id, placedBodies);
      if (instPart) parts.push(instPart);
    }
  } else {
    // Multi-body base part without assembly instances: treat each body as an independent part.
    for (const b of view.bodies) {
      const part = buildClearancePartFromBodies(b.key, [b]);
      if (part) parts.push(part);
    }
  }

  const parentOf = new Map(tree.joints.map(j => [j.child, j.parent]));
  const ignoredPairs: [string, string][] = [];
  const partIds = parts.map(p => p.id);
  for (let i = 0; i < partIds.length; i++) {
    for (let j = i + 1; j < partIds.length; j++) {
      const A = partIds[i], B = partIds[j];
      if (partParent(parentOf, A) === B || partParent(parentOf, B) === A) {
        ignoredPairs.push([A, B]);
      }
    }
  }

  const totalPairs = (partIds.length * (partIds.length - 1)) / 2;
  if (parts.length < 2 || totalPairs <= ignoredPairs.length) {
    return {
      colliding: false,
      ok: true,
      minClearanceMm: null,
      requiredClearanceMm: r3(requiredClearanceMm),
      worstStep: null,
      firstCollision: null,
      stepsEvaluated: 0,
      partsChecked: partIds,
      ignoredPairs,
    };
  }

  const q0 = jointValuesIn(tree, fromPublic);
  const q1 = jointValuesIn(tree, toPublic);
  const activeJoints = tree.joints.filter(j => j.type !== 'fixed' && !j.mimic).map(j => j.key);
  const hasMotion = activeJoints.some(k => (q0[k] ?? 0) !== (q1[k] ?? 0) || (q0[k] ?? 0) !== 0);
  const sampleCount = hasMotion ? stepsCount : 1;

  const stepSamples: MotionStepSample[] = [];
  const stepJointValues: Record<string, number>[] = [];

  for (let k = 0; k < sampleCount; k++) {
    const s = sampleCount === 1 ? 1 : k / (sampleCount - 1);
    const qRaw: Record<string, number> = {};
    for (const key of activeJoints) {
      qRaw[key] = (q0[key] ?? 0) + s * ((q1[key] ?? 0) - (q0[key] ?? 0));
    }
    const fk = forwardKinematics(tree, qRaw);
    const poses: Record<string, EngineeringPose> = {};
    for (const part of parts) {
      const m = fk.motions.get(part.id);
      if (m) {
        poses[part.id] = {
          positionMM: [m.t[0], m.t[1], m.t[2]],
          orientationXYZW: mat3ToQuatXYZW(m.R),
        };
      } else {
        poses[part.id] = { positionMM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] };
      }
    }
    stepSamples.push({ t: s, poses });
    stepJointValues.push(jointValuesOut(tree, fk.values));
  }

  const raw = checkMotionClearance({
    parts,
    steps: stepSamples,
    ignorePairs: ignoredPairs,
    stopOnFirstCollision: options.stopOnFirstCollision ?? false,
  });

  const minClearanceMm = Number.isFinite(raw.minClearanceMM) ? r3(raw.minClearanceMM) : null;
  const worstStep: DocMotionClearanceDetail | null =
    raw.minClearanceStepIndex !== null && raw.minClearancePair !== null && Number.isFinite(raw.minClearanceMM)
      ? {
          stepIndex: raw.minClearanceStepIndex,
          t: r6(raw.minClearanceTime ?? 0),
          jointValues: stepJointValues[raw.minClearanceStepIndex] ?? {},
          clearanceMm: r3(raw.minClearanceMM),
          partA: raw.minClearancePair[0],
          partB: raw.minClearancePair[1],
          faceIdA: raw.minClearanceFaces?.[0] ?? null,
          faceIdB: raw.minClearanceFaces?.[1] ?? null,
          contactPointMm: raw.minClearancePointMM ? r3v(raw.minClearancePointMM) : null,
        }
      : null;

  const firstCollision: DocMotionClearanceDetail | null = raw.firstCollision
    ? {
        stepIndex: raw.firstCollision.stepIndex,
        t: r6(raw.firstCollision.t),
        jointValues: stepJointValues[raw.firstCollision.stepIndex] ?? {},
        clearanceMm: r3(raw.firstCollision.clearanceMM),
        partA: raw.firstCollision.pair[0],
        partB: raw.firstCollision.pair[1],
        faceIdA: raw.firstCollision.faceAId,
        faceIdB: raw.firstCollision.faceBId,
        contactPointMm: r3v(raw.firstCollision.contactPointMM),
      }
    : null;

  const ok = !raw.collides && (minClearanceMm === null || raw.minClearanceMM >= requiredClearanceMm - 1e-6);

  return {
    colliding: raw.collides,
    ok,
    minClearanceMm,
    requiredClearanceMm: r3(requiredClearanceMm),
    worstStep,
    firstCollision,
    stepsEvaluated: raw.stats.stepsEvaluated,
    partsChecked: partIds,
    ignoredPairs,
  };
}

// COTS Physical Property Resolution, Parallel-Axis (Steiner) Assembly Roll-Up & Mutators (#3877).
// Single Source of Truth consumed by massProperties, BOM, robot inertia/URDF/MJCF/USD/SDF,
// engineering physics (stability/drop-settle/clearance), and CLI/MCP tools.
import { symmetricEigen3 } from '@barocss/cad';
import {
  cloneCollisionOverride,
  clonePhysicalOverride,
  normalizeInertiaTensorLocal,
  validateCollisionOverride,
  validatePhysicalOverride,
  type CollisionOverride,
  type CollisionProxyMode,
  type PhysicalOverride,
  type PhysicalProvenance,
} from '../doc/physicalOverride';
import { materialOf } from '../doc/materials';
import type { BodyLook, PartInstance, StudioDoc } from '../doc/types';
import { bodyLookOf as lookOf, bodyMaterialIdOf as materialIdOf } from '../doc/lookKey';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { rotationMatrix, type Mat3 } from '../engine/placement';
import { refusal } from '../engine/refusal';
import type { Vec3 } from '../engine/vec3';
import { cutDocOf } from './cuts';
import { solveDoc } from './edit';
import { bodyDocOf, isExplicitlyRigidInstance } from './flexible';
import { looksDocOf } from './looks';

const KERNEL_DENSITY = 2.7;
const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export interface ResolvedBodyPhysical {
  readonly key: string;
  readonly massKg: number;
  readonly comLocalMm: Vec3;
  readonly inertiaLocalKgM2: Mat3 | null;
  readonly provenance: PhysicalProvenance;
  readonly overridden: boolean;
  readonly materialLabel: string;
  readonly materialAssumed: boolean;
  readonly sourceNote?: string;
  readonly documentRef?: string;
  readonly collisionOverride?: CollisionOverride;
}

export interface RigidBodyInertiaInput {
  readonly massKg: number;
  readonly comMm: readonly [number, number, number];
  readonly inertiaKgM2: readonly number[];
}

export interface CombinedRigidBodyInertia {
  readonly totalMassKg: number;
  readonly centerOfMassMm: Vec3;
  readonly inertiaKgM2: Mat3;
  readonly principal: { readonly moments: Vec3; readonly axes: Mat3 };
}

export interface AssemblyPhysicalItem {
  readonly id: string;
  readonly name: string;
  readonly kind: 'body' | 'instance';
  readonly massKg: number;
  readonly centerOfMassWorldMm: Vec3;
  readonly inertiaWorldKgM2: Mat3 | null;
  readonly provenance: PhysicalProvenance;
  readonly overridden: boolean;
  readonly sourceNote?: string;
  readonly documentRef?: string;
  readonly collisionEnabled: boolean;
  readonly collisionMode: CollisionProxyMode;
}

export interface AssemblyPhysicalMissingItem {
  readonly id: string;
  readonly kind: 'body' | 'instance';
  readonly reason: string;
}

export interface AssemblyPhysicalProvenanceSummary {
  readonly totalCount: number;
  readonly calculatedCount: number;
  readonly overriddenCount: number;
  readonly measuredCount: number;
  readonly vendorDatasheetCount: number;
  readonly calculatedMassKg: number;
  readonly overriddenMassKg: number;
  readonly overrideMassRatio: number;
  readonly overrideCountRatio: number;
}

export interface AssemblyPhysicalReport {
  readonly totalMassKg: number;
  readonly centerOfMassMm: Vec3;
  readonly inertiaWorldKgM2: Mat3;
  readonly principal: { readonly moments: Vec3; readonly axes: Mat3 };
  readonly items: readonly AssemblyPhysicalItem[];
  readonly provenanceSummary: AssemblyPhysicalProvenanceSummary;
  readonly missing: readonly AssemblyPhysicalMissingItem[];
}

export interface ComputeAssemblyPhysicalReportOptions {
  /** Include visible placed assembly instances alongside base bodies (default: `true`). */
  readonly includeInstances?: boolean;
  /** Solve assembly mates before computing world poses (default: `true`). */
  readonly solveMates?: boolean;
  /** Optional pre-evaluated local-coordinate bodies per top-level instance ID. */
  readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
}

export interface PhysicalOverrideEntry {
  readonly targetKind: 'body' | 'instance';
  readonly targetId: string;
  readonly physicalOverride?: PhysicalOverride;
  readonly collisionOverride?: CollisionOverride;
}

/** Validates `override` and throws a structured `BarocssError` on the first physical/domain violation. */
export function assertValidPhysicalOverride(override: unknown, prefix = 'physicalOverride'): PhysicalOverride {
  const issues = validatePhysicalOverride(override, prefix);
  if (issues.length > 0) {
    throw refusal(issues[0].code, issues[0].message, { issues });
  }
  return clonePhysicalOverride(override as PhysicalOverride);
}

/** Validates `override` and throws a structured `BarocssError` on any violation. */
export function assertValidCollisionOverride(override: unknown, prefix = 'collisionOverride'): CollisionOverride {
  const issues = validateCollisionOverride(override, prefix);
  if (issues.length > 0) {
    throw refusal(issues[0].code, issues[0].message, { issues });
  }
  return cloneCollisionOverride(override as CollisionOverride);
}

function symmetrize(m: readonly number[]): Mat3 {
  const ixy = 0.5 * (m[1] + m[3]);
  const ixz = 0.5 * (m[2] + m[6]);
  const iyz = 0.5 * (m[5] + m[7]);
  return [m[0], ixy, ixz, ixy, m[4], iyz, ixz, iyz, m[8]];
}

function mulMat3(A: readonly number[], B: readonly number[]): Mat3 {
  return [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
}

function transposeMat3(M: readonly number[]): Mat3 {
  return [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]];
}

function applyMat3Vec3(R: readonly number[], v: readonly [number, number, number]): Vec3 {
  return [
    R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
    R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
    R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
  ];
}

/**
 * Transforms an inertia tensor expressed in a local frame (`p_world = R * p_local + t`)
 * into the world frame: `I_world = R * I_local * R^T`.
 */
export function transformInertiaLocalToWorld(inertiaLocal: readonly number[], R: readonly number[]): Mat3 {
  return symmetrize(mulMat3(mulMat3(R, inertiaLocal), transposeMat3(R)));
}

/**
 * Combines rigid bodies in a common coordinate frame using Steiner's Parallel Axis Theorem:
 *   M = Σ m_i
 *   C = (1/M) Σ m_i c_i
 *   I_total = Σ [ I_i + m_i (||d_i||² E_3 - d_i d_iᵀ) ],  d_i = (c_i - C) / 1000  [m]
 */
export function combineRigidBodyInertias(items: readonly RigidBodyInertiaInput[]): CombinedRigidBodyInertia {
  let M = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!(it.massKg > 0) || !Number.isFinite(it.massKg)) continue;
    M += it.massKg;
    cx += it.massKg * it.comMm[0];
    cy += it.massKg * it.comMm[1];
    cz += it.massKg * it.comMm[2];
  }
  if (!(M > 0)) {
    return {
      totalMassKg: 0,
      centerOfMassMm: [0, 0, 0],
      inertiaKgM2: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      principal: { moments: [0, 0, 0], axes: [...IDENTITY_MAT3] as Mat3 },
    };
  }
  const C: Vec3 = [cx / M, cy / M, cz / M];
  const I: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (!(it.massKg > 0) || !Number.isFinite(it.massKg)) continue;
    const dx = (it.comMm[0] - C[0]) / 1000;
    const dy = (it.comMm[1] - C[1]) / 1000;
    const dz = (it.comMm[2] - C[2]) / 1000;
    const dd = dx * dx + dy * dy + dz * dz;
    const d = [dx, dy, dz];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        I[r * 3 + c] += it.inertiaKgM2[r * 3 + c] + it.massKg * ((r === c ? dd : 0) - d[r] * d[c]);
      }
    }
  }
  const sym = symmetrize(I);
  const eig = symmetricEigen3(sym);
  return {
    totalMassKg: M,
    centerOfMassMm: C,
    inertiaKgM2: sym,
    principal: { moments: eig.values, axes: eig.vectors },
  };
}

/**
 * Resolves effective physical properties (`massKg`, `comLocalMm`, `inertiaLocalKgM2`, `provenance`) for one body.
 * Invariant (#3877 AC3): `collisionOverride` NEVER modifies mass, CoM, or inertia.
 */
export function resolveBodyPhysicalProperties(
  doc: StudioDoc,
  body: BodyResult,
): ResolvedBodyPhysical | null {
  const look = lookOf(doc, body);
  const id = materialIdOf(doc, body);
  const mat = materialOf(id);
  const density = mat.density;
  const collisionOverride = look.collisionOverride;
  if (collisionOverride !== undefined) {
    assertValidCollisionOverride(collisionOverride, `bodies.${body.key}.collisionOverride`);
  }

  if (look.physicalOverride !== undefined) {
    const ov = assertValidPhysicalOverride(look.physicalOverride, `bodies.${body.key}.physicalOverride`);
    const comLocalMm: Vec3 | null = ov.centerOfMassLocal
      ? [ov.centerOfMassLocal[0], ov.centerOfMassLocal[1], ov.centerOfMassLocal[2]]
      : body.centroid
        ? [body.centroid[0], body.centroid[1], body.centroid[2]]
        : null;
    if (!comLocalMm) return null;

    let inertiaLocalKgM2: Mat3 | null = null;
    if (ov.inertiaTensorLocal !== undefined) {
      const norm = normalizeInertiaTensorLocal(ov.inertiaTensorLocal, `bodies.${body.key}.physicalOverride.inertiaTensorLocal`);
      if (!norm.ok) {
        throw refusal(norm.issues[0].code, norm.issues[0].message, { issues: norm.issues });
      }
      inertiaLocalKgM2 = [...norm.value.matrix] as Mat3;
    } else if (body.inertia && body.volume !== null && body.volume > 0) {
      const kernelMassKg = body.volume * KERNEL_DENSITY * 1e-6;
      const scale = kernelMassKg > 0 ? (ov.massKg / kernelMassKg) * 1e-9 : 0;
      inertiaLocalKgM2 = symmetrize(body.inertia.flat().map(x => x * scale));
    }

    return {
      key: body.key,
      massKg: ov.massKg,
      comLocalMm,
      inertiaLocalKgM2,
      provenance: ov.provenance,
      overridden: true,
      materialLabel: mat.label,
      materialAssumed: !id,
      ...(ov.sourceNote !== undefined ? { sourceNote: ov.sourceNote } : {}),
      ...(ov.documentRef !== undefined ? { documentRef: ov.documentRef } : {}),
      ...(collisionOverride !== undefined ? { collisionOverride } : {}),
    };
  }

  if (body.volume === null || !(body.volume > 0) || !Number.isFinite(body.volume) || !body.centroid) {
    return null;
  }
  const massKg = body.volume * density * 1e-6;
  const k = density / KERNEL_DENSITY;
  const inertiaLocalKgM2 = body.inertia
    ? symmetrize(body.inertia.flat().map(x => x * k * 1e-9))
    : null;

  return {
    key: body.key,
    massKg,
    comLocalMm: [body.centroid[0], body.centroid[1], body.centroid[2]],
    inertiaLocalKgM2,
    provenance: 'calculated',
    overridden: false,
    materialLabel: mat.label,
    materialAssumed: !id,
    ...(collisionOverride !== undefined ? { collisionOverride } : {}),
  };
}

function collisionStateOf(override: CollisionOverride | undefined): { enabled: boolean; mode: CollisionProxyMode } {
  if (!override) return { enabled: true, mode: 'convex_hull' };
  return { enabled: override.enabled, mode: override.mode ?? 'convex_hull' };
}

/**
 * Resolves the effective internal `StudioDoc` of a sub-assembly occurrence, settling `q = 0` mates when requested
 * and applying articulated `flexible` joint offsets via `bodyDocOf`.
 */
function posedSubassemblyDocOf(inst: PartInstance, solveMates: boolean): StudioDoc {
  if (!inst.doc.instances?.length) return inst.doc;
  const baseSubDoc = solveMates && inst.doc.mates?.length ? solveDoc(inst.doc).doc : inst.doc;
  if (!isExplicitlyRigidInstance(inst) && inst.joints && Object.keys(inst.joints).length > 0) {
    const settledInst = baseSubDoc === inst.doc ? inst : { ...inst, doc: baseSubDoc };
    return bodyDocOf(settledInst);
  }
  return baseSubDoc;
}

function resolveInstanceWorldPhysics(
  inst: PartInstance,
  container: StudioDoc,
  parentR: Mat3,
  parentT: Vec3,
  pathPrefix: string,
  host: PartInstance,
  nestedPath: readonly string[],
  preEvaluated: ReadonlyMap<string, readonly BodyResult[]> | undefined,
  solveMates: boolean,
  itemsOut: AssemblyPhysicalItem[],
  missingOut: AssemblyPhysicalMissingItem[],
): void {
  const fullId = pathPrefix ? `${pathPrefix}/${inst.id}` : inst.id;
  const localR = rotationMatrix(inst.rotation);
  const worldR = mulMat3(parentR, localR);
  const rotatedT = applyMat3Vec3(parentR, inst.position);
  const worldT: Vec3 = [parentT[0] + rotatedT[0], parentT[1] + rotatedT[1], parentT[2] + rotatedT[2]];

  if (inst.collisionOverride !== undefined) {
    assertValidCollisionOverride(inst.collisionOverride, `instances.${fullId}.collisionOverride`);
  }

  // Component/occurrence-level physical override supersedes internal body calculation
  if (inst.physicalOverride !== undefined) {
    const ov = assertValidPhysicalOverride(inst.physicalOverride, `instances.${fullId}.physicalOverride`);
    let comLocalMm: Vec3 | null = ov.centerOfMassLocal
      ? [ov.centerOfMassLocal[0], ov.centerOfMassLocal[1], ov.centerOfMassLocal[2]]
      : null;
    let inertiaLocalKgM2: Mat3 | null = null;
    if (ov.inertiaTensorLocal !== undefined) {
      const norm = normalizeInertiaTensorLocal(ov.inertiaTensorLocal, `instances.${fullId}.physicalOverride.inertiaTensorLocal`);
      if (!norm.ok) {
        throw refusal(norm.issues[0].code, norm.issues[0].message, { issues: norm.issues });
      }
      inertiaLocalKgM2 = [...norm.value.matrix] as Mat3;
    }

    // If CoM or inertia wasn't explicitly overridden, derive fallback from the instance's own geometry
    // AND any nested visible sub-assembly instances (using articulated flexible child poses, #4028).
    if (!comLocalMm || !inertiaLocalKgM2) {
      const instDoc = cutDocOf(inst, container);
      const localBodies = (nestedPath.length === 0 ? preEvaluated?.get(inst.id) : undefined) ?? (() => {
        const res = evaluateDoc(instDoc, 0);
        return res.ok ? res.bodies : [];
      })();
      const geomParts: RigidBodyInertiaInput[] = [];
      const looked = looksDocOf(host, nestedPath);
      for (const b of localBodies) {
        const resolved = resolveBodyPhysicalProperties(looked, b);
        if (!resolved) continue;
        geomParts.push({
          massKg: resolved.massKg,
          comMm: resolved.comLocalMm,
          inertiaKgM2: resolved.inertiaLocalKgM2 ?? [0, 0, 0, 0, 0, 0, 0, 0, 0],
        });
      }
      const subDoc = posedSubassemblyDocOf(inst, solveMates);
      if (subDoc.instances?.length && nestedPath.length < 16) {
        const childItems: AssemblyPhysicalItem[] = [];
        const childMissing: AssemblyPhysicalMissingItem[] = [];
        for (const child of subDoc.instances) {
          if (child.hidden) continue;
          resolveInstanceWorldPhysics(
            child,
            subDoc,
            IDENTITY_MAT3,
            [0, 0, 0],
            '',
            host,
            [...nestedPath, child.id],
            undefined,
            solveMates,
            childItems,
            childMissing,
          );
        }
        for (const ci of childItems) {
          geomParts.push({
            massKg: ci.massKg,
            comMm: ci.centerOfMassWorldMm,
            inertiaKgM2: ci.inertiaWorldKgM2 ?? [0, 0, 0, 0, 0, 0, 0, 0, 0],
          });
        }
      }
      if (geomParts.length > 0) {
        const combined = combineRigidBodyInertias(geomParts);
        if (!comLocalMm) comLocalMm = combined.centerOfMassMm;
        if (!inertiaLocalKgM2 && combined.totalMassKg > 0) {
          const scale = ov.massKg / combined.totalMassKg;
          inertiaLocalKgM2 = symmetrize(combined.inertiaKgM2.map(x => x * scale));
        }
      }
    }

    if (!comLocalMm) {
      missingOut.push({
        id: fullId,
        kind: 'instance',
        reason: 'Instance physicalOverride omits centerOfMassLocal and no evaluated solid body centroid is available.',
      });
      return;
    }

    const rCom = applyMat3Vec3(worldR, comLocalMm);
    const comWorldMm: Vec3 = [worldT[0] + rCom[0], worldT[1] + rCom[1], worldT[2] + rCom[2]];
    const inertiaWorldKgM2 = inertiaLocalKgM2 ? transformInertiaLocalToWorld(inertiaLocalKgM2, worldR) : null;
    const col = collisionStateOf(inst.collisionOverride);

    itemsOut.push({
      id: fullId,
      name: inst.name,
      kind: 'instance',
      massKg: ov.massKg,
      centerOfMassWorldMm: comWorldMm,
      inertiaWorldKgM2,
      provenance: ov.provenance,
      overridden: true,
      ...(ov.sourceNote !== undefined ? { sourceNote: ov.sourceNote } : {}),
      ...(ov.documentRef !== undefined ? { documentRef: ov.documentRef } : {}),
      collisionEnabled: col.enabled,
      collisionMode: col.mode,
    });
    return;
  }

  // Otherwise roll up the instance's own bodies + nested visible instances (posed via bodyDocOf)
  const instDoc = cutDocOf(inst, container);
  const lookedDoc = looksDocOf(host, nestedPath);
  const localBodies = (nestedPath.length === 0 ? preEvaluated?.get(inst.id) : undefined) ?? (() => {
    const res = evaluateDoc(instDoc, 0);
    return res.ok ? res.bodies : [];
  })();

  for (const b of localBodies) {
    const resolved = resolveBodyPhysicalProperties(lookedDoc, b);
    if (!resolved) {
      missingOut.push({
        id: localBodies.length === 1 ? fullId : `${fullId}:${b.key}`,
        kind: 'body',
        reason: 'Body has no closed volume or physicalOverride centerOfMassLocal.',
      });
      continue;
    }
    const rCom = applyMat3Vec3(worldR, resolved.comLocalMm);
    const comWorldMm: Vec3 = [worldT[0] + rCom[0], worldT[1] + rCom[1], worldT[2] + rCom[2]];
    const inertiaWorldKgM2 = resolved.inertiaLocalKgM2
      ? transformInertiaLocalToWorld(resolved.inertiaLocalKgM2, worldR)
      : null;
    const col = collisionStateOf(inst.collisionOverride ?? resolved.collisionOverride);
    itemsOut.push({
      id: localBodies.length === 1 ? fullId : `${fullId}:${b.key}`,
      name: localBodies.length === 1 ? inst.name : `${inst.name}:${b.key}`,
      kind: 'body',
      massKg: resolved.massKg,
      centerOfMassWorldMm: comWorldMm,
      inertiaWorldKgM2,
      provenance: resolved.provenance,
      overridden: resolved.overridden,
      ...(resolved.sourceNote !== undefined ? { sourceNote: ovSource(resolved) } : {}),
      ...(resolved.documentRef !== undefined ? { documentRef: resolved.documentRef } : {}),
      collisionEnabled: col.enabled,
      collisionMode: col.mode,
    });
  }

  const subDoc = posedSubassemblyDocOf(inst, solveMates);
  for (const child of subDoc.instances ?? []) {
    if (child.hidden) continue;
    resolveInstanceWorldPhysics(
      child,
      subDoc,
      worldR,
      worldT,
      fullId,
      host,
      [...nestedPath, child.id],
      undefined,
      solveMates,
      itemsOut,
      missingOut,
    );
  }
}

function ovSource(r: ResolvedBodyPhysical): string {
  return r.sourceNote!;
}

/**
 * Computes exact assembly-wide mass, center of mass, and world inertia tensor about the composite CoM
 * via Steiner's Parallel Axis Theorem, mixing geometry-calculated bodies and COTS physical overrides,
 * and reporting provenance mix ratios and any missing items (#3877).
 */
export function computeAssemblyPhysicalReport(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ComputeAssemblyPhysicalReportOptions = {},
): AssemblyPhysicalReport {
  const solveMates = options.solveMates !== false;
  const effectiveDoc = options.includeInstances !== false && solveMates && doc.instances?.length
    ? solveDoc(doc).doc
    : doc;

  const items: AssemblyPhysicalItem[] = [];
  const missing: AssemblyPhysicalMissingItem[] = [];

  for (const b of bodies) {
    const resolved = resolveBodyPhysicalProperties(effectiveDoc, b);
    if (!resolved) {
      missing.push({
        id: b.key,
        kind: 'body',
        reason: 'Body has no closed volume or physicalOverride centerOfMassLocal.',
      });
      continue;
    }
    const col = collisionStateOf(resolved.collisionOverride);
    items.push({
      id: b.key,
      name: b.key,
      kind: 'body',
      massKg: resolved.massKg,
      centerOfMassWorldMm: resolved.comLocalMm,
      inertiaWorldKgM2: resolved.inertiaLocalKgM2,
      provenance: resolved.provenance,
      overridden: resolved.overridden,
      ...(resolved.sourceNote !== undefined ? { sourceNote: resolved.sourceNote } : {}),
      ...(resolved.documentRef !== undefined ? { documentRef: resolved.documentRef } : {}),
      collisionEnabled: col.enabled,
      collisionMode: col.mode,
    });
  }

  if (options.includeInstances !== false && effectiveDoc.instances?.length) {
    for (const inst of effectiveDoc.instances) {
      if (inst.hidden) continue;
      resolveInstanceWorldPhysics(
        inst,
        effectiveDoc,
        IDENTITY_MAT3,
        [0, 0, 0],
        '',
        inst,
        [],
        options.instanceBodies,
        solveMates,
        items,
        missing,
      );
    }
  }

  const combinerInputs: RigidBodyInertiaInput[] = [];
  let calculatedCount = 0;
  let overriddenCount = 0;
  let measuredCount = 0;
  let vendorDatasheetCount = 0;
  let calculatedMassKg = 0;
  let overriddenMassKg = 0;

  for (const item of items) {
    if (item.overridden) {
      overriddenCount++;
      overriddenMassKg += item.massKg;
      if (item.provenance === 'measured') measuredCount++;
      else if (item.provenance === 'vendor_datasheet') vendorDatasheetCount++;
    } else {
      calculatedCount++;
      calculatedMassKg += item.massKg;
    }
    if (!item.inertiaWorldKgM2) {
      missing.push({
        id: item.id,
        kind: item.kind,
        reason: 'Inertia tensor unavailable (point-mass Steiner term only).',
      });
    }
    combinerInputs.push({
      massKg: item.massKg,
      comMm: item.centerOfMassWorldMm,
      inertiaKgM2: item.inertiaWorldKgM2 ?? [0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
  }

  const combined = combineRigidBodyInertias(combinerInputs);
  const totalCount = items.length;
  const totalMassKg = combined.totalMassKg;

  return {
    totalMassKg,
    centerOfMassMm: combined.centerOfMassMm,
    inertiaWorldKgM2: combined.inertiaKgM2,
    principal: combined.principal,
    items,
    provenanceSummary: {
      totalCount,
      calculatedCount,
      overriddenCount,
      measuredCount,
      vendorDatasheetCount,
      calculatedMassKg,
      overriddenMassKg,
      overrideMassRatio: totalMassKg > 0 ? overriddenMassKg / totalMassKg : 0,
      overrideCountRatio: totalCount > 0 ? overriddenCount / totalCount : 0,
    },
    missing,
  };
}

// ---- Pure Document Mutators & Inspection Helpers (SSOT for Studio & MCP) ----

function pruneEmptyLook(look: BodyLook): BodyLook | null {
  const next: BodyLook = { ...look };
  (Object.keys(next) as (keyof BodyLook)[]).forEach((k) => {
    if (next[k] === undefined) delete next[k];
  });
  return Object.keys(next).length > 0 ? next : null;
}

const FORBIDDEN_BODY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function updateBodyLookField(
  doc: StudioDoc,
  bodyKey: string,
  updater: (prev: BodyLook) => BodyLook,
): StudioDoc {
  const trimmed = bodyKey.trim();
  if (!trimmed || FORBIDDEN_BODY_KEYS.has(trimmed)) {
    throw refusal(
      'INPUT_TARGET',
      !trimmed ? 'bodyKey must be a non-empty string.' : `bodyKey "${trimmed}" is a reserved property name.`,
    );
  }
  const bodies: Record<string, BodyLook> = { ...(doc.bodies ?? {}) };
  const prev: BodyLook = Object.hasOwn(bodies, trimmed) ? bodies[trimmed] : {};
  const updated = pruneEmptyLook(updater(prev));
  if (updated) bodies[trimmed] = updated;
  else delete bodies[trimmed];
  const nextDoc: StudioDoc = { ...doc };
  if (Object.keys(bodies).length > 0) nextDoc.bodies = bodies;
  else delete nextDoc.bodies;
  return nextDoc;
}

function updateInstanceField(
  doc: StudioDoc,
  instanceId: string,
  updater: (inst: PartInstance) => PartInstance,
): StudioDoc {
  const trimmed = instanceId.trim();
  if (!trimmed) {
    throw refusal('INPUT_TARGET', 'instanceId must be a non-empty string.');
  }
  const instances = doc.instances ?? [];
  const idx = instances.findIndex(i => i.id === trimmed);
  if (idx < 0) {
    throw refusal('NO_PART', `No assembly instance "${trimmed}" found in document.`);
  }
  const nextInstances = instances.map((inst, i) => (i === idx ? updater(inst) : inst));
  return { ...doc, instances: nextInstances };
}

/** Sets a validated `PhysicalOverride` on a body (`doc.bodies[bodyKey]`). */
export function setBodyPhysicalOverride(
  doc: StudioDoc,
  bodyKey: string,
  override: PhysicalOverride,
): StudioDoc {
  const valid = assertValidPhysicalOverride(override, `bodies.${bodyKey}.physicalOverride`);
  return updateBodyLookField(doc, bodyKey, prev => ({ ...prev, physicalOverride: valid }));
}

/** Removes `physicalOverride` from `doc.bodies[bodyKey]`. */
export function clearBodyPhysicalOverride(doc: StudioDoc, bodyKey: string): StudioDoc {
  return updateBodyLookField(doc, bodyKey, prev => {
    const next = { ...prev };
    delete next.physicalOverride;
    return next;
  });
}

/** Sets a validated `CollisionOverride` on a body (`doc.bodies[bodyKey]`). Never alters physical properties. */
export function setBodyCollisionOverride(
  doc: StudioDoc,
  bodyKey: string,
  override: CollisionOverride,
): StudioDoc {
  const valid = assertValidCollisionOverride(override, `bodies.${bodyKey}.collisionOverride`);
  return updateBodyLookField(doc, bodyKey, prev => ({ ...prev, collisionOverride: valid }));
}

/** Removes `collisionOverride` from `doc.bodies[bodyKey]`. */
export function clearBodyCollisionOverride(doc: StudioDoc, bodyKey: string): StudioDoc {
  return updateBodyLookField(doc, bodyKey, prev => {
    const next = { ...prev };
    delete next.collisionOverride;
    return next;
  });
}

/** Sets a validated component-level `PhysicalOverride` on an assembly `PartInstance`. */
export function setInstancePhysicalOverride(
  doc: StudioDoc,
  instanceId: string,
  override: PhysicalOverride,
): StudioDoc {
  const valid = assertValidPhysicalOverride(override, `instances.${instanceId}.physicalOverride`);
  return updateInstanceField(doc, instanceId, inst => ({ ...inst, physicalOverride: valid }));
}

/** Removes component-level `physicalOverride` from an assembly `PartInstance`. */
export function clearInstancePhysicalOverride(doc: StudioDoc, instanceId: string): StudioDoc {
  return updateInstanceField(doc, instanceId, inst => {
    const next = { ...inst };
    delete next.physicalOverride;
    return next;
  });
}

/** Sets a validated component-level `CollisionOverride` on an assembly `PartInstance`. Never alters physical properties. */
export function setInstanceCollisionOverride(
  doc: StudioDoc,
  instanceId: string,
  override: CollisionOverride,
): StudioDoc {
  const valid = assertValidCollisionOverride(override, `instances.${instanceId}.collisionOverride`);
  return updateInstanceField(doc, instanceId, inst => ({ ...inst, collisionOverride: valid }));
}

/** Removes component-level `collisionOverride` from an assembly `PartInstance`. */
export function clearInstanceCollisionOverride(doc: StudioDoc, instanceId: string): StudioDoc {
  return updateInstanceField(doc, instanceId, inst => {
    const next = { ...inst };
    delete next.collisionOverride;
    return next;
  });
}

/** Lists all body-level and instance-level physical and collision overrides stored on `doc`. */
export function listPhysicalOverrides(doc: StudioDoc): readonly PhysicalOverrideEntry[] {
  const entries: PhysicalOverrideEntry[] = [];
  if (doc.bodies) {
    for (const key of Object.keys(doc.bodies).sort()) {
      const look = doc.bodies[key];
      if (!look) continue;
      if (look.physicalOverride !== undefined || look.collisionOverride !== undefined) {
        entries.push({
          targetKind: 'body',
          targetId: key,
          ...(look.physicalOverride !== undefined ? { physicalOverride: clonePhysicalOverride(look.physicalOverride) } : {}),
          ...(look.collisionOverride !== undefined ? { collisionOverride: cloneCollisionOverride(look.collisionOverride) } : {}),
        });
      }
    }
  }
  for (const inst of doc.instances ?? []) {
    if (inst.physicalOverride !== undefined || inst.collisionOverride !== undefined) {
      entries.push({
        targetKind: 'instance',
        targetId: inst.id,
        ...(inst.physicalOverride !== undefined ? { physicalOverride: clonePhysicalOverride(inst.physicalOverride) } : {}),
        ...(inst.collisionOverride !== undefined ? { collisionOverride: cloneCollisionOverride(inst.collisionOverride) } : {}),
      });
    }
  }
  return entries;
}

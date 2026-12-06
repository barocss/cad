// #1533: Rigid Sketch Block Solver — Proper SE(2) (det = +1) Rigid Group,
// DOF Analysis, External Datum Attachments, Atomic Reflection/Conflict Refusal & Atomic Ungroup.

export interface RigidBlockPoint2D {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radiusMM?: number;
}

export interface RigidBlockInternalConstraint {
  readonly id: string;
  readonly kind: 'distance' | 'horizontal' | 'vertical' | 'radius' | 'equal-radius';
  readonly entities: readonly string[];
  readonly value?: number;
}

export interface RigidBlockExternalAttachment {
  readonly id: string;
  readonly entityId: string;
  readonly kind: 'point-coincident' | 'datum-offset';
  readonly targetX: number;
  readonly targetY: number;
}

export interface RigidSketchBlock {
  readonly blockId: string;
  readonly originX: number;
  readonly originY: number;
  readonly rotationDeg: number;
  /** Local coordinates relative to the block origin (invariant under proper SE(2) rigid motion). */
  readonly localEntities: readonly RigidBlockPoint2D[];
  /** Preserved internal constraint IDs that travel intact with the block. */
  readonly internalConstraintIds: readonly string[];
  /** Full internal constraint records restored atomically on ungroup. */
  readonly internalConstraints?: readonly RigidBlockInternalConstraint[];
  /** External datum / coincidence attachments that drive the block without being dropped. */
  readonly externalAttachments?: readonly RigidBlockExternalAttachment[];
  /** Reference signed double area of the first non-collinear triple (orientation invariant under det = +1). */
  readonly signedDoubleAreaRef?: number;
}

export interface EvaluatedRigidBlock {
  readonly blockId: string;
  readonly worldEntities: readonly RigidBlockPoint2D[];
  readonly internalConstraintIds: readonly string[];
  readonly maxSpacingDriftMM: number;
  readonly determinant: 1;
  readonly signedDoubleAreaMM2: number;
}

export interface RigidBlockDofReport {
  readonly totalDof: 3;
  readonly translationDof: number;
  readonly rotationDof: number;
  readonly remainingDof: number;
  readonly drivingAttachments: number;
}

export type RigidBlockErrorCode =
  | 'RIGID_BLOCK_INVALID_INPUT'
  | 'RIGID_BLOCK_EXTERNAL_CONFLICT'
  | 'RIGID_BLOCK_REFLECTION_CONFLICT'
  | 'RIGID_BLOCK_UNGROUP_CONFLICT';

export type RigidBlockSolveResult =
  | {
      readonly ok: true;
      readonly block: RigidSketchBlock;
      readonly evaluated: EvaluatedRigidBlock;
      readonly dof: RigidBlockDofReport;
    }
  | {
      readonly ok: false;
      readonly code: RigidBlockErrorCode;
      readonly reason: string;
      /** Original unmodified block guaranteed intact on atomic refusal. */
      readonly block: RigidSketchBlock;
    };

export type RigidBlockUngroupResult =
  | {
      readonly ok: true;
      readonly blockId: string;
      readonly worldEntities: readonly RigidBlockPoint2D[];
      readonly restoredConstraints: readonly RigidBlockInternalConstraint[];
      readonly restoredConstraintIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: 'RIGID_BLOCK_UNGROUP_CONFLICT';
      readonly reason: string;
      /** Block remains 100% intact (never half-ungrouped). */
      readonly block: RigidSketchBlock;
    };

export interface ProperRigidVerification {
  readonly ok: boolean;
  readonly isReflection: boolean;
  readonly determinant: 1 | -1 | 0;
  readonly signedDoubleAreaBefore: number;
  readonly signedDoubleAreaAfter: number;
  readonly maxDistanceDriftMM: number;
  readonly maxRadiusDriftMM: number;
  readonly idsPreserved: boolean;
  readonly reason?: string;
}

const DEFAULT_TOL = 1e-6;

function cosSinDeg(deg: number): [number, number] {
  const rem = ((deg % 360) + 360) % 360;
  if (rem === 0) return [1, 0];
  if (rem === 90) return [0, 1];
  if (rem === 180) return [-1, 0];
  if (rem === 270) return [0, -1];
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

/**
 * Signed double area of triple (a, b, c): (b.x - a.x)(c.y - a.y) - (b.y - a.y)(c.x - a.x).
 * Invariant under proper SE(2) rigid motions (det = +1); negated under reflections (det = -1).
 */
export function signedDoubleArea2D(
  a: Pick<RigidBlockPoint2D, 'x' | 'y'>,
  b: Pick<RigidBlockPoint2D, 'x' | 'y'>,
  c: Pick<RigidBlockPoint2D, 'x' | 'y'>,
): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function firstNonCollinearTriple(entities: readonly RigidBlockPoint2D[]): [number, number, number] | null {
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      for (let k = j + 1; k < entities.length; k++) {
        if (Math.abs(signedDoubleArea2D(entities[i], entities[j], entities[k])) > 1e-9) {
          return [i, j, k];
        }
      }
    }
  }
  return null;
}

function primarySignedDoubleArea(entities: readonly RigidBlockPoint2D[]): number {
  const triple = firstNonCollinearTriple(entities);
  if (!triple) return 0;
  return signedDoubleArea2D(entities[triple[0]], entities[triple[1]], entities[triple[2]]);
}

function finiteEntity(e: RigidBlockPoint2D): boolean {
  return (
    typeof e.id === 'string'
    && e.id.length > 0
    && Number.isFinite(e.x)
    && Number.isFinite(e.y)
    && (e.radiusMM === undefined || (Number.isFinite(e.radiusMM) && e.radiusMM > 0))
  );
}

/**
 * Creates a persisted rigid sketch block from world-space entities, capturing local coordinates
 * relative to entity[0], internal constraints, external attachments, and orientation invariant.
 */
export function createRigidSketchBlock(input: {
  readonly blockId: string;
  readonly worldEntities: readonly RigidBlockPoint2D[];
  readonly internalConstraintIds?: readonly string[];
  readonly internalConstraints?: readonly RigidBlockInternalConstraint[];
  readonly externalAttachments?: readonly RigidBlockExternalAttachment[];
}): RigidSketchBlock {
  if (!input.blockId || input.worldEntities.length < 2) {
    throw new Error('RIGID_BLOCK_INVALID_INPUT: block requires an id and at least 2 entities');
  }
  const seen = new Set<string>();
  for (const e of input.worldEntities) {
    if (!finiteEntity(e) || seen.has(e.id)) {
      throw new Error(`RIGID_BLOCK_INVALID_INPUT: invalid or duplicate entity ${e.id}`);
    }
    seen.add(e.id);
  }
  const anchor = input.worldEntities[0];
  const localEntities: RigidBlockPoint2D[] = input.worldEntities.map(e => ({
    ...e,
    x: e.x - anchor.x,
    y: e.y - anchor.y,
  }));
  const internalConstraints = input.internalConstraints ? input.internalConstraints.map(c => ({ ...c, entities: [...c.entities] })) : [];
  const internalConstraintIds = input.internalConstraintIds
    ? [...input.internalConstraintIds]
    : internalConstraints.map(c => c.id);
  const externalAttachments = input.externalAttachments
    ? input.externalAttachments.map(a => ({ ...a }))
    : [];
  return {
    blockId: input.blockId,
    originX: anchor.x,
    originY: anchor.y,
    rotationDeg: 0,
    localEntities,
    internalConstraintIds,
    internalConstraints,
    externalAttachments,
    signedDoubleAreaRef: primarySignedDoubleArea(localEntities),
  };
}

/**
 * Computes rigid-body DOFs of a planar sketch block (SE(2): 2 translation + 1 rotation = 3 DOFs, never scale).
 * - 0 external point attachments: 2 translation + 1 rotation = 3 DOFs
 * - 1 external point attachment: 0 translation + 1 rotation = 1 DOF
 * - >= 2 distinct external point attachments: 0 translation + 0 rotation = 0 DOFs
 */
export function computeRigidBlockDof(block: RigidSketchBlock): RigidBlockDofReport {
  const attachments = block.externalAttachments ?? [];
  const distinctPinned: RigidBlockPoint2D[] = [];
  for (const att of attachments) {
    const local = block.localEntities.find(e => e.id === att.entityId);
    if (!local) continue;
    const dup = distinctPinned.some(p => Math.hypot(p.x - local.x, p.y - local.y) <= DEFAULT_TOL);
    if (!dup) distinctPinned.push(local);
  }
  if (distinctPinned.length === 0) {
    return { totalDof: 3, translationDof: 2, rotationDof: 1, remainingDof: 3, drivingAttachments: 0 };
  }
  if (distinctPinned.length === 1) {
    return { totalDof: 3, translationDof: 0, rotationDof: 1, remainingDof: 1, drivingAttachments: attachments.length };
  }
  return { totalDof: 3, translationDof: 0, rotationDof: 0, remainingDof: 0, drivingAttachments: attachments.length };
}

/**
 * Translates and rotates a rigid sketch block as a single proper SE(2) unit (det = +1),
 * optionally rotating around an explicit world-space pivot (default: translated block origin).
 */
export function transformRigidSketchBlock(
  block: RigidSketchBlock,
  deltaX: number,
  deltaY: number,
  deltaRotationDeg = 0,
  pivotWorld?: readonly [number, number],
): RigidSketchBlock {
  const translatedOriginX = block.originX + deltaX;
  const translatedOriginY = block.originY + deltaY;
  const px = pivotWorld ? pivotWorld[0] : translatedOriginX;
  const py = pivotWorld ? pivotWorld[1] : translatedOriginY;
  const [c, s] = cosSinDeg(deltaRotationDeg);
  const ux = translatedOriginX - px;
  const uy = translatedOriginY - py;
  return {
    ...block,
    originX: px + ux * c - uy * s,
    originY: py + ux * s + uy * c,
    rotationDeg: block.rotationDeg + deltaRotationDeg,
  };
}

export function evaluateRigidSketchBlock(block: RigidSketchBlock): EvaluatedRigidBlock {
  const [c, s] = cosSinDeg(block.rotationDeg);
  const worldEntities: RigidBlockPoint2D[] = block.localEntities.map(e => ({
    ...e,
    x: block.originX + e.x * c - e.y * s,
    y: block.originY + e.x * s + e.y * c,
  }));

  let maxDrift = 0;
  for (let i = 0; i < block.localEntities.length; i++) {
    for (let j = i + 1; j < block.localEntities.length; j++) {
      const dLocal = Math.hypot(
        block.localEntities[j].x - block.localEntities[i].x,
        block.localEntities[j].y - block.localEntities[i].y,
      );
      const dWorld = Math.hypot(
        worldEntities[j].x - worldEntities[i].x,
        worldEntities[j].y - worldEntities[i].y,
      );
      maxDrift = Math.max(maxDrift, Math.abs(dWorld - dLocal));
    }
  }

  return {
    blockId: block.blockId,
    worldEntities,
    internalConstraintIds: [...block.internalConstraintIds],
    maxSpacingDriftMM: maxDrift,
    determinant: 1,
    signedDoubleAreaMM2: primarySignedDoubleArea(worldEntities),
  };
}

/**
 * Independent reflection & rigid-motion verifier: checks pairwise distances, radii, entity IDs,
 * and signed double area orientation (det = +1 proper rigid vs det = -1 reflection).
 */
export function verifyProperRigidTransform(
  beforeEntities: readonly RigidBlockPoint2D[],
  afterEntities: readonly RigidBlockPoint2D[],
  tol = DEFAULT_TOL,
): ProperRigidVerification {
  if (beforeEntities.length !== afterEntities.length || beforeEntities.length < 2) {
    return {
      ok: false,
      isReflection: false,
      determinant: 0,
      signedDoubleAreaBefore: 0,
      signedDoubleAreaAfter: 0,
      maxDistanceDriftMM: Infinity,
      maxRadiusDriftMM: Infinity,
      idsPreserved: false,
      reason: 'Entity count mismatch.',
    };
  }
  let idsPreserved = true;
  let maxRadiusDriftMM = 0;
  for (let i = 0; i < beforeEntities.length; i++) {
    if (beforeEntities[i].id !== afterEntities[i].id) idsPreserved = false;
    const r0 = beforeEntities[i].radiusMM ?? 0;
    const r1 = afterEntities[i].radiusMM ?? 0;
    maxRadiusDriftMM = Math.max(maxRadiusDriftMM, Math.abs(r1 - r0));
  }
  let maxDistanceDriftMM = 0;
  for (let i = 0; i < beforeEntities.length; i++) {
    for (let j = i + 1; j < beforeEntities.length; j++) {
      const d0 = Math.hypot(beforeEntities[j].x - beforeEntities[i].x, beforeEntities[j].y - beforeEntities[i].y);
      const d1 = Math.hypot(afterEntities[j].x - afterEntities[i].x, afterEntities[j].y - afterEntities[i].y);
      maxDistanceDriftMM = Math.max(maxDistanceDriftMM, Math.abs(d1 - d0));
    }
  }
  const triple = firstNonCollinearTriple(beforeEntities);
  const areaBefore = triple
    ? signedDoubleArea2D(beforeEntities[triple[0]], beforeEntities[triple[1]], beforeEntities[triple[2]])
    : 0;
  const areaAfter = triple
    ? signedDoubleArea2D(afterEntities[triple[0]], afterEntities[triple[1]], afterEntities[triple[2]])
    : 0;

  if (!idsPreserved) {
    return { ok: false, isReflection: false, determinant: 0, signedDoubleAreaBefore: areaBefore, signedDoubleAreaAfter: areaAfter, maxDistanceDriftMM, maxRadiusDriftMM, idsPreserved: false, reason: 'Entity IDs changed.' };
  }
  if (maxRadiusDriftMM > tol) {
    return { ok: false, isReflection: false, determinant: 0, signedDoubleAreaBefore: areaBefore, signedDoubleAreaAfter: areaAfter, maxDistanceDriftMM, maxRadiusDriftMM, idsPreserved: true, reason: `Hole radius drifted by ${maxRadiusDriftMM.toExponential(3)} mm.` };
  }
  if (maxDistanceDriftMM > tol) {
    return { ok: false, isReflection: false, determinant: 0, signedDoubleAreaBefore: areaBefore, signedDoubleAreaAfter: areaAfter, maxDistanceDriftMM, maxRadiusDriftMM, idsPreserved: true, reason: `Pairwise distance drifted by ${maxDistanceDriftMM.toExponential(3)} mm.` };
  }
  if (triple && Math.abs(areaAfter + areaBefore) <= tol * Math.max(1, Math.abs(areaBefore)) && Math.abs(areaBefore) > tol) {
    return {
      ok: false,
      isReflection: true,
      determinant: -1,
      signedDoubleAreaBefore: areaBefore,
      signedDoubleAreaAfter: areaAfter,
      maxDistanceDriftMM,
      maxRadiusDriftMM,
      idsPreserved: true,
      reason: `Improper reflection (det = -1): signed double area flipped from ${areaBefore.toFixed(3)} to ${areaAfter.toFixed(3)} mm².`,
    };
  }
  const areaDrift = Math.abs(areaAfter - areaBefore);
  if (triple && areaDrift > tol * Math.max(1, Math.abs(areaBefore))) {
    return {
      ok: false,
      isReflection: false,
      determinant: 0,
      signedDoubleAreaBefore: areaBefore,
      signedDoubleAreaAfter: areaAfter,
      maxDistanceDriftMM,
      maxRadiusDriftMM,
      idsPreserved: true,
      reason: `Signed double area mismatch: ${areaBefore.toFixed(3)} vs ${areaAfter.toFixed(3)} mm².`,
    };
  }
  return {
    ok: true,
    isReflection: false,
    determinant: 1,
    signedDoubleAreaBefore: areaBefore,
    signedDoubleAreaAfter: areaAfter,
    maxDistanceDriftMM,
    maxRadiusDriftMM,
    idsPreserved: true,
  };
}

function reflectPointAcrossLine(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): [number, number] {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-18) return [px, py];
  const t = ((px - ax) * dx + (py - ay) * dy) / len2;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return [2 * projX - px, 2 * projY - py];
}

/**
 * Solves a rigid sketch block against its external datum/coincidence attachments under proper SE(2) (det = +1).
 * Atomically refuses external conflicts or improper reflections (det = -1) without mutating the input block.
 */
export function solveRigidSketchBlock(
  block: RigidSketchBlock,
  options?: {
    readonly extraAttachments?: readonly RigidBlockExternalAttachment[];
    readonly requestedDeltaX?: number;
    readonly requestedDeltaY?: number;
    readonly requestedDeltaRotationDeg?: number;
    readonly pivotWorld?: readonly [number, number];
    readonly tolerance?: number;
  },
): RigidBlockSolveResult {
  const tol = options?.tolerance ?? DEFAULT_TOL;
  const dx = options?.requestedDeltaX ?? 0;
  const dy = options?.requestedDeltaY ?? 0;
  const dRot = options?.requestedDeltaRotationDeg ?? 0;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dRot)) {
    return { ok: false, code: 'RIGID_BLOCK_INVALID_INPUT', reason: 'Transform delta values must be finite.', block };
  }

  const allAttachments: RigidBlockExternalAttachment[] = [
    ...(block.externalAttachments ?? []),
    ...(options?.extraAttachments ?? []),
  ];
  const localById = new Map<string, RigidBlockPoint2D>();
  for (const e of block.localEntities) {
    if (!finiteEntity(e)) {
      return { ok: false, code: 'RIGID_BLOCK_INVALID_INPUT', reason: `Invalid block entity ${e.id}.`, block };
    }
    localById.set(e.id, e);
  }
  for (const att of allAttachments) {
    if (!localById.has(att.entityId) || !Number.isFinite(att.targetX) || !Number.isFinite(att.targetY)) {
      return { ok: false, code: 'RIGID_BLOCK_EXTERNAL_CONFLICT', reason: `Invalid external attachment ${att.id} for entity ${att.entityId}.`, block };
    }
  }

  let candidate: RigidSketchBlock = {
    ...transformRigidSketchBlock(block, dx, dy, dRot, options?.pivotWorld),
    externalAttachments: allAttachments,
  };

  if (allAttachments.length > 0) {
    const firstAtt = allAttachments[0];
    const firstLocal = localById.get(firstAtt.entityId)!;
    // Find a second attachment pinned to a distinct local entity.
    let secondAtt: RigidBlockExternalAttachment | null = null;
    let secondLocal: RigidBlockPoint2D | null = null;
    for (let i = 1; i < allAttachments.length; i++) {
      const candLocal = localById.get(allAttachments[i].entityId)!;
      if (Math.hypot(candLocal.x - firstLocal.x, candLocal.y - firstLocal.y) > tol) {
        secondAtt = allAttachments[i];
        secondLocal = candLocal;
        break;
      }
    }

    if (!secondAtt || !secondLocal) {
      // Single pinned point: 1 rotational DOF remains around the pinned datum.
      // Check any coincident duplicate attachments on the same entity.
      for (const att of allAttachments) {
        if (Math.hypot(att.targetX - firstAtt.targetX, att.targetY - firstAtt.targetY) > tol) {
          return {
            ok: false,
            code: 'RIGID_BLOCK_EXTERNAL_CONFLICT',
            reason: `Conflicting external coincidence on entity ${att.entityId}: (${att.targetX}, ${att.targetY}) vs (${firstAtt.targetX}, ${firstAtt.targetY}).`,
            block,
          };
        }
      }
      // If user requested a nonzero translation that contradicts the pinned datum, refuse atomically!
      if (Math.hypot(dx, dy) > tol) {
        const evalTrial = evaluateRigidSketchBlock(candidate);
        const movedFirst = evalTrial.worldEntities.find(e => e.id === firstAtt.entityId)!;
        if (Math.hypot(movedFirst.x - firstAtt.targetX, movedFirst.y - firstAtt.targetY) > tol) {
          return {
            ok: false,
            code: 'RIGID_BLOCK_EXTERNAL_CONFLICT',
            reason: `Requested translation (${dx}, ${dy}) conflicts with external datum attachment ${firstAtt.id} pinning ${firstAtt.entityId} at (${firstAtt.targetX}, ${firstAtt.targetY}).`,
            block,
          };
        }
      }
      const [c, s] = cosSinDeg(candidate.rotationDeg);
      const rx = firstLocal.x * c - firstLocal.y * s;
      const ry = firstLocal.x * s + firstLocal.y * c;
      candidate = {
        ...candidate,
        originX: firstAtt.targetX - rx,
        originY: firstAtt.targetY - ry,
      };
    } else {
      // Two distinct pinned points uniquely fix the proper SE(2) pose (0 DOFs).
      const localDist = Math.hypot(secondLocal.x - firstLocal.x, secondLocal.y - firstLocal.y);
      const targetDist = Math.hypot(secondAtt.targetX - firstAtt.targetX, secondAtt.targetY - firstAtt.targetY);
      if (Math.abs(targetDist - localDist) > tol) {
        return {
          ok: false,
          code: 'RIGID_BLOCK_EXTERNAL_CONFLICT',
          reason: `External attachments ${firstAtt.id} and ${secondAtt.id} demand distance ${targetDist.toFixed(6)} mm, conflicting with rigid internal spacing ${localDist.toFixed(6)} mm.`,
          block,
        };
      }
      const localAngle = Math.atan2(secondLocal.y - firstLocal.y, secondLocal.x - firstLocal.x);
      const targetAngle = Math.atan2(secondAtt.targetY - firstAtt.targetY, secondAtt.targetX - firstAtt.targetX);
      const solvedDeg = ((targetAngle - localAngle) * 180) / Math.PI;
      const snappedDeg = Math.abs(solvedDeg - Math.round(solvedDeg / 90) * 90) < 1e-9
        ? Math.round(solvedDeg / 90) * 90
        : solvedDeg;
      const [c, s] = cosSinDeg(snappedDeg);
      const rx = firstLocal.x * c - firstLocal.y * s;
      const ry = firstLocal.x * s + firstLocal.y * c;
      candidate = {
        ...candidate,
        originX: firstAtt.targetX - rx,
        originY: firstAtt.targetY - ry,
        rotationDeg: snappedDeg,
      };

      // Verify requested transform does not violate the fully constrained pose.
      if (Math.hypot(dx, dy) > tol || Math.abs(dRot) > tol) {
        const trial = evaluateRigidSketchBlock(transformRigidSketchBlock(block, dx, dy, dRot, options?.pivotWorld));
        const t1 = trial.worldEntities.find(e => e.id === firstAtt.entityId)!;
        const t2 = trial.worldEntities.find(e => e.id === secondAtt.entityId)!;
        if (
          Math.hypot(t1.x - firstAtt.targetX, t1.y - firstAtt.targetY) > tol
          || Math.hypot(t2.x - secondAtt.targetX, t2.y - secondAtt.targetY) > tol
        ) {
          return {
            ok: false,
            code: 'RIGID_BLOCK_EXTERNAL_CONFLICT',
            reason: `Block has 0 remaining DOFs (fixed by ${firstAtt.id} and ${secondAtt.id}); requested move/rotate conflicts with external constraints.`,
            block,
          };
        }
      }

      // Verify ALL attachments against the unique det = +1 proper rigid pose; detect improper det = -1 reflection explicitly!
      const solvedEval = evaluateRigidSketchBlock(candidate);
      for (const att of allAttachments) {
        const solvedPt = solvedEval.worldEntities.find(e => e.id === att.entityId)!;
        const err = Math.hypot(solvedPt.x - att.targetX, solvedPt.y - att.targetY);
        if (err > tol) {
          const [refX, refY] = reflectPointAcrossLine(
            solvedPt.x,
            solvedPt.y,
            firstAtt.targetX,
            firstAtt.targetY,
            secondAtt.targetX,
            secondAtt.targetY,
          );
          const refErr = Math.hypot(refX - att.targetX, refY - att.targetY);
          if (refErr <= tol) {
            const areaRef = block.signedDoubleAreaRef ?? primarySignedDoubleArea(block.localEntities);
            return {
              ok: false,
              code: 'RIGID_BLOCK_REFLECTION_CONFLICT',
              reason: `External attachment ${att.id} demands reflected position (${att.targetX}, ${att.targetY}) for ${att.entityId} (det = -1, flipping signed double area from ${areaRef.toFixed(1)} to ${(-areaRef).toFixed(1)} mm²); proper SE(2) rigid transform requires (${solvedPt.x.toFixed(6)}, ${solvedPt.y.toFixed(6)}).`,
              block,
            };
          }
          return {
            ok: false,
            code: 'RIGID_BLOCK_EXTERNAL_CONFLICT',
            reason: `External attachment ${att.id} at (${att.targetX}, ${att.targetY}) conflicts with solved rigid position (${solvedPt.x.toFixed(6)}, ${solvedPt.y.toFixed(6)}) for ${att.entityId} (error ${err.toFixed(6)} mm).`,
            block,
          };
        }
      }
    }
  }

  const evaluated = evaluateRigidSketchBlock(candidate);
  const beforeEval = evaluateRigidSketchBlock(block);
  const verification = verifyProperRigidTransform(beforeEval.worldEntities, evaluated.worldEntities, tol);
  if (!verification.ok) {
    return {
      ok: false,
      code: verification.isReflection ? 'RIGID_BLOCK_REFLECTION_CONFLICT' : 'RIGID_BLOCK_EXTERNAL_CONFLICT',
      reason: verification.reason ?? 'Proper rigid transform verification failed.',
      block,
    };
  }

  return {
    ok: true,
    block: candidate,
    evaluated,
    dof: computeRigidBlockDof(candidate),
  };
}

/**
 * Atomically ungroups a rigid sketch block, restoring all internal constraints with their original IDs.
 * If restoring any constraint conflicts with `existingConstraints`, refuses atomically leaving the block intact.
 */
export function ungroupRigidSketchBlock(
  block: RigidSketchBlock,
  existingConstraints: readonly RigidBlockInternalConstraint[] = [],
  tolerance = DEFAULT_TOL,
): RigidBlockUngroupResult {
  const existingById = new Map<string, RigidBlockInternalConstraint>();
  for (const c of existingConstraints) existingById.set(c.id, c);

  const internalConstraints: readonly RigidBlockInternalConstraint[] = block.internalConstraints?.length
    ? block.internalConstraints
    : block.internalConstraintIds.map(id => ({ id, kind: 'distance' as const, entities: [] }));

  for (const ic of internalConstraints) {
    const clash = existingById.get(ic.id);
    if (clash) {
      return {
        ok: false,
        code: 'RIGID_BLOCK_UNGROUP_CONFLICT',
        reason: `Cannot restore internal constraint "${ic.id}": an existing sketch constraint already owns ID "${ic.id}".`,
        block,
      };
    }
    if (ic.kind === 'distance' && ic.entities.length === 2 && ic.value !== undefined) {
      const pairKey = [...ic.entities].sort().join('|');
      for (const ec of existingConstraints) {
        if (ec.kind === 'distance' && ec.entities.length === 2 && ec.value !== undefined) {
          if ([...ec.entities].sort().join('|') === pairKey && Math.abs(ec.value - ic.value) > tolerance) {
            return {
              ok: false,
              code: 'RIGID_BLOCK_UNGROUP_CONFLICT',
              reason: `Cannot restore internal constraint "${ic.id}" (${ic.value} mm): conflicts with existing constraint "${ec.id}" (${ec.value} mm).`,
              block,
            };
          }
        }
      }
    }
  }

  const evaluated = evaluateRigidSketchBlock(block);
  return {
    ok: true,
    blockId: block.blockId,
    worldEntities: evaluated.worldEntities,
    restoredConstraints: internalConstraints.map(c => ({ ...c, entities: [...c.entities] })),
    restoredConstraintIds: internalConstraints.map(c => c.id),
  };
}

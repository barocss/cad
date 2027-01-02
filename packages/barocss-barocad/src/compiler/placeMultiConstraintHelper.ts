import type { BarocadFaceDirection } from '../types.js';
import { evalScalarExpr } from './parseHelpers.js';
import type { PlaceCoaxialResolutionHooks } from './placeCoaxialHelper.js';
import type {
  PlaceAlignSpec,
  PlaceStatement,
  PlaceTangentFace,
  PlaceTangentSpec,
} from './types.js';
import { VALID_FACE_DIRECTIONS } from './types.js';

export interface MultiConstraintAabb3 {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly cornerRadius?: number;
}

export interface PlaceMultiConstraintHooks extends PlaceCoaxialResolutionHooks {
  readonly measureTargetWorldAabb?: (prefix: string) => MultiConstraintAabb3 | null;
  readonly measureTemplateRotatedAabb?: (
    partName: string,
    rot: readonly [number, number, number],
    mirror?: 'xy' | 'xz' | 'yz',
  ) => MultiConstraintAabb3 | null;
}

const STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const AXIS_NAMES: readonly ['x', 'y', 'z'] = ['x', 'y', 'z'];
const CONFLICT_TOL_MM = 1e-4;

interface AxisLock {
  readonly value: number;
  readonly label: string;
}

function stripOuterQuotes(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

function splitTargetAndRef(raw: string, optName: string, expected: string): { targetRef: string; ref: string } {
  const cleaned = stripOuterQuotes(raw);
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx <= 0 || dotIdx === cleaned.length - 1 || cleaned.indexOf('.', dotIdx + 1) >= 0) {
    throw new Error(`Invalid place ${optName} target "${raw}" (expected ${expected})`);
  }
  const targetRef = cleaned.slice(0, dotIdx);
  const ref = cleaned.slice(dotIdx + 1).toLowerCase();
  if (!STRICT_IDENT_RE.test(targetRef)) {
    throw new Error(
      `Invalid place ${optName} target identifier "${targetRef}" (expected [A-Za-z_][A-Za-z0-9_]*)`,
    );
  }
  return { targetRef, ref };
}

/**
 * Parses `align=<target>.<left|right|front|back|top|bottom>`.
 */
export function parsePlaceAlignOpt(raw: string | undefined): PlaceAlignSpec | undefined {
  if (raw === undefined) return undefined;
  const { targetRef, ref } = splitTargetAndRef(
    raw,
    'align',
    'align=<target>.<left|right|front|back|top|bottom>',
  );
  if (!VALID_FACE_DIRECTIONS.has(ref as BarocadFaceDirection)) {
    throw new Error(
      `Invalid place align face "${ref}" (expected top | bottom | left | right | front | back)`,
    );
  }
  return { targetRef, face: ref as BarocadFaceDirection };
}

/**
 * Parses `tangent=<target>.<left|right|front|back|top|bottom|outer>`.
 */
export function parsePlaceTangentOpt(raw: string | undefined): PlaceTangentSpec | undefined {
  if (raw === undefined) return undefined;
  const { targetRef, ref } = splitTargetAndRef(
    raw,
    'tangent',
    'tangent=<target>.<left|right|front|back|top|bottom|outer>',
  );
  if (ref !== 'outer' && !VALID_FACE_DIRECTIONS.has(ref as BarocadFaceDirection)) {
    throw new Error(
      `Invalid place tangent face "${ref}" (expected top | bottom | left | right | front | back | outer)`,
    );
  }
  return { targetRef, ref: ref as PlaceTangentFace };
}

function resolveTargetAabbLocal(
  targetRef: string,
  clauseLabel: string,
  pl: PlaceStatement,
  placedTargets: ReadonlyMap<string, string>,
  hooks: PlaceMultiConstraintHooks,
  scopePrefix?: string,
  scopeOffset?: readonly [number, number, number],
): MultiConstraintAabb3 {
  const scopedKey = scopePrefix ? `${scopePrefix}.${targetRef}` : targetRef;
  const resolvedPrefix = placedTargets.get(targetRef) ?? scopedKey;
  let targetAabb = hooks.measureTargetWorldAabb?.(resolvedPrefix) ?? null;
  if (!targetAabb && !placedTargets.has(targetRef)) {
    targetAabb = scopePrefix ? (hooks.measureTargetWorldAabb?.(targetRef) ?? null) : null;
  }
  if (!targetAabb) {
    throw new Error(
      `place ${pl.partName} ${clauseLabel}: target part/instance "${targetRef}" has not been placed yet`,
    );
  }
  const ox = scopeOffset?.[0] ?? 0;
  const oy = scopeOffset?.[1] ?? 0;
  const oz = scopeOffset?.[2] ?? 0;
  if (ox === 0 && oy === 0 && oz === 0) return targetAabb;
  return {
    min: [targetAabb.min[0] - ox, targetAabb.min[1] - oy, targetAabb.min[2] - oz],
    max: [targetAabb.max[0] - ox, targetAabb.max[1] - oy, targetAabb.max[2] - oz],
    ...(targetAabb.cornerRadius !== undefined ? { cornerRadius: targetAabb.cornerRadius } : {}),
  };
}

function faceAxisAndValue(
  target: MultiConstraintAabb3,
  tpl: MultiConstraintAabb3,
  face: BarocadFaceDirection,
  mode: 'align' | 'tangent',
  offset: number,
): { axis: 0 | 1 | 2; value: number } {
  switch (face) {
    case 'top':
      return { axis: 2, value: target.max[2] + offset - (mode === 'align' ? tpl.max[2] : tpl.min[2]) };
    case 'bottom':
      return { axis: 2, value: target.min[2] + offset - (mode === 'align' ? tpl.min[2] : tpl.max[2]) };
    case 'front':
      return { axis: 0, value: target.max[0] + offset - (mode === 'align' ? tpl.max[0] : tpl.min[0]) };
    case 'back':
      return { axis: 0, value: target.min[0] + offset - (mode === 'align' ? tpl.min[0] : tpl.max[0]) };
    case 'left':
      return { axis: 1, value: target.max[1] + offset - (mode === 'align' ? tpl.max[1] : tpl.min[1]) };
    case 'right':
      return { axis: 1, value: target.min[1] + offset - (mode === 'align' ? tpl.min[1] : tpl.max[1]) };
  }
}

function assignAxisConstraint(
  locks: (AxisLock | undefined)[],
  axis: 0 | 1 | 2,
  value: number,
  label: string,
  partName: string,
): void {
  const existing = locks[axis];
  if (!existing) {
    locks[axis] = { value, label };
    return;
  }
  const residual = Math.abs(value - existing.value);
  if (residual > CONFLICT_TOL_MM) {
    throw new Error(
      `place ${partName}: over-constrained on ${AXIS_NAMES[axis]} axis between "${existing.label}" and "${label}" (residual=${residual.toFixed(4)} mm)`,
    );
  }
}

function applyCoaxialLocks(
  locks: (AxisLock | undefined)[],
  pl: PlaceStatement,
  tplAabb: MultiConstraintAabb3,
  placedTargets: ReadonlyMap<string, string>,
  hooks: PlaceMultiConstraintHooks,
  scopePrefix?: string,
  scopeOffset?: readonly [number, number, number],
): void {
  if (!pl.coaxial || !hooks.measureTargetCoaxialAxis) return;
  const preferredAxis = pl.on
    ? (pl.on.face === 'front' || pl.on.face === 'back' ? 'x' : pl.on.face === 'left' || pl.on.face === 'right' ? 'y' : 'z')
    : undefined;
  const scopedKey = scopePrefix ? `${scopePrefix}.${pl.coaxial.hostRef}` : pl.coaxial.hostRef;
  const resolvedPrefix = placedTargets.get(pl.coaxial.hostRef) ?? scopedKey;
  let axisRes = hooks.measureTargetCoaxialAxis(resolvedPrefix, pl.coaxial.ref, preferredAxis);
  if (!axisRes.ok && axisRes.reason === 'missing_host' && !placedTargets.has(pl.coaxial.hostRef) && scopePrefix) {
    axisRes = hooks.measureTargetCoaxialAxis(pl.coaxial.hostRef, pl.coaxial.ref, preferredAxis);
  }
  if (!axisRes.ok) {
    throw new Error(
      `place ${pl.partName} coaxial="${pl.coaxial.hostRef}.${pl.coaxial.ref}": ${axisRes.message}`,
    );
  }
  const ox = scopeOffset?.[0] ?? 0;
  const oy = scopeOffset?.[1] ?? 0;
  const oz = scopeOffset?.[2] ?? 0;
  const origin: [number, number, number] = [
    axisRes.info.origin[0] - ox,
    axisRes.info.origin[1] - oy,
    axisRes.info.origin[2] - oz,
  ];
  const rawAxis = axisRes.info.axis;
  const len = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
  const axis: [number, number, number] = len > 1e-12 && Number.isFinite(len)
    ? [rawAxis[0] / len, rawAxis[1] / len, rawAxis[2] / len]
    : [0, 0, 1];
  const tplCx = 0.5 * (tplAabb.min[0] + tplAabb.max[0]);
  const tplCy = 0.5 * (tplAabb.min[1] + tplAabb.max[1]);
  const tplCz = 0.5 * (tplAabb.min[2] + tplAabb.max[2]);
  const label = `coaxial=${pl.coaxial.hostRef}.${pl.coaxial.ref}`;
  const preserveAxial = pl.on !== undefined || pl.atRaw !== undefined;

  if (Math.abs(axis[2]) > 1 - 1e-6) {
    assignAxisConstraint(locks, 0, origin[0] - tplCx, label, pl.partName);
    assignAxisConstraint(locks, 1, origin[1] - tplCy, label, pl.partName);
    if (!preserveAxial) assignAxisConstraint(locks, 2, origin[2] - tplCz, label, pl.partName);
    return;
  }
  if (Math.abs(axis[0]) > 1 - 1e-6) {
    if (!preserveAxial) assignAxisConstraint(locks, 0, origin[0] - tplCx, label, pl.partName);
    assignAxisConstraint(locks, 1, origin[1] - tplCy, label, pl.partName);
    assignAxisConstraint(locks, 2, origin[2] - tplCz, label, pl.partName);
    return;
  }
  if (Math.abs(axis[1]) > 1 - 1e-6) {
    assignAxisConstraint(locks, 0, origin[0] - tplCx, label, pl.partName);
    if (!preserveAxial) assignAxisConstraint(locks, 1, origin[1] - tplCy, label, pl.partName);
    assignAxisConstraint(locks, 2, origin[2] - tplCz, label, pl.partName);
    return;
  }
  throw new Error(
    `place ${pl.partName}: non-cardinal ${label} cannot yet be combined with align=/tangent=`,
  );
}

function minkowskiRoundedRectResidual(
  absDx: number,
  absDy: number,
  coreX: number,
  coreY: number,
  sumR: number,
): number {
  if (absDx < coreX && absDy < coreY) {
    return sumR + Math.min(coreX - absDx, coreY - absDy);
  }
  const ex = Math.max(0, absDx - coreX);
  const ey = Math.max(0, absDy - coreY);
  return Math.abs(Math.hypot(ex, ey) - sumR);
}

function solveRoundedRectRayDistance(
  ux: number,
  uy: number,
  coreX: number,
  coreY: number,
  sumR: number,
): number {
  const a = Math.abs(ux);
  const b = Math.abs(uy);
  if (a > 1e-12 && b * (coreX + sumR) <= a * coreY) {
    return (coreX + sumR) / a;
  }
  if (b > 1e-12 && a * (coreY + sumR) <= b * coreX) {
    return (coreY + sumR) / b;
  }
  if (sumR <= 1e-12) {
    return a >= b && a > 1e-12 ? coreX / a : b > 1e-12 ? coreY / b : 0;
  }
  const crossTerm = a * coreY - b * coreX;
  const disc = Math.max(0, sumR * sumR - crossTerm * crossTerm);
  return a * coreX + b * coreY + Math.sqrt(disc);
}

/**
 * Exact 2D Minkowski exterior tangency between two rounded rectangles (`Rect(cx, cy) + Disk(r)`),
 * covering cylinder-cylinder, cylinder-box (anisotropic or square, #6489), filleted-plate-cylinder,
 * and box-box combinations without circle over-approximation.
 */
function applyRadialTangentOuter(
  locks: (AxisLock | undefined)[],
  curAt: readonly [number, number, number],
  target: MultiConstraintAabb3,
  tpl: MultiConstraintAabb3,
  label: string,
  partName: string,
): void {
  const targetCx = 0.5 * (target.min[0] + target.max[0]);
  const targetCy = 0.5 * (target.min[1] + target.max[1]);
  const targetHx = Math.max(0, 0.5 * (target.max[0] - target.min[0]));
  const targetHy = Math.max(0, 0.5 * (target.max[1] - target.min[1]));
  const targetMinH = Math.min(targetHx, targetHy);
  const targetCornerR = Math.min(targetMinH, Math.max(0, target.cornerRadius ?? targetMinH));
  const targetCoreX = Math.max(0, targetHx - targetCornerR);
  const targetCoreY = Math.max(0, targetHy - targetCornerR);

  const tplCx = 0.5 * (tpl.min[0] + tpl.max[0]);
  const tplCy = 0.5 * (tpl.min[1] + tpl.max[1]);
  const tplHx = Math.max(0, 0.5 * (tpl.max[0] - tpl.min[0]));
  const tplHy = Math.max(0, 0.5 * (tpl.max[1] - tpl.min[1]));
  const tplMinH = Math.min(tplHx, tplHy);
  const tplCornerR = Math.min(tplMinH, Math.max(0, tpl.cornerRadius ?? tplMinH));
  const tplCoreX = Math.max(0, tplHx - tplCornerR);
  const tplCoreY = Math.max(0, tplHy - tplCornerR);

  const coreX = targetCoreX + tplCoreX;
  const coreY = targetCoreY + tplCoreY;
  const sumR = targetCornerR + tplCornerR;

  const dx = (curAt[0] + tplCx) - targetCx;
  const dy = (curAt[1] + tplCy) - targetCy;
  const xLock = locks[0];
  const yLock = locks[1];

  if (xLock && yLock) {
    const absDx = Math.abs((xLock.value + tplCx) - targetCx);
    const absDy = Math.abs((yLock.value + tplCy) - targetCy);
    const residual = minkowskiRoundedRectResidual(absDx, absDy, coreX, coreY, sumR);
    if (residual > CONFLICT_TOL_MM) {
      throw new Error(
        `place ${partName}: over-constrained on xy radial distance between "${xLock.label}"/"${yLock.label}" and "${label}" (residual=${residual.toFixed(4)} mm)`,
      );
    }
    return;
  }

  if (xLock) {
    const fixedDx = (xLock.value + tplCx) - targetCx;
    const absDx = Math.abs(fixedDx);
    const maxDx = coreX + sumR;
    if (absDx > maxDx + CONFLICT_TOL_MM) {
      const residual = absDx - maxDx;
      throw new Error(
        `place ${partName}: over-constrained on y axis between "${xLock.label}" and "${label}" (residual=${residual.toFixed(4)} mm)`,
      );
    }
    const excessX = Math.max(0, absDx - coreX);
    if (coreY > 0 && Math.abs(excessX - sumR) <= CONFLICT_TOL_MM) {
      const clampedDy = Math.max(-coreY, Math.min(coreY, dy));
      locks[1] = { value: targetCy + clampedDy - tplCy, label };
      return;
    }
    const signY = dy < -1e-9 ? -1 : 1;
    const remY = coreY + Math.sqrt(Math.max(0, sumR * sumR - excessX * excessX));
    locks[1] = { value: targetCy + signY * remY - tplCy, label };
    return;
  }

  if (yLock) {
    const fixedDy = (yLock.value + tplCy) - targetCy;
    const absDy = Math.abs(fixedDy);
    const maxDy = coreY + sumR;
    if (absDy > maxDy + CONFLICT_TOL_MM) {
      const residual = absDy - maxDy;
      throw new Error(
        `place ${partName}: over-constrained on x axis between "${yLock.label}" and "${label}" (residual=${residual.toFixed(4)} mm)`,
      );
    }
    const excessY = Math.max(0, absDy - coreY);
    if (coreX > 0 && Math.abs(excessY - sumR) <= CONFLICT_TOL_MM) {
      const clampedDx = Math.max(-coreX, Math.min(coreX, dx));
      locks[0] = { value: targetCx + clampedDx - tplCx, label };
      return;
    }
    const signX = dx < -1e-9 ? -1 : 1;
    const remX = coreX + Math.sqrt(Math.max(0, sumR * sumR - excessY * excessY));
    locks[0] = { value: targetCx + signX * remX - tplCx, label };
    return;
  }

  const dist = Math.hypot(dx, dy);
  const ux = dist > 1e-9 ? dx / dist : 1;
  const uy = dist > 1e-9 ? dy / dist : 0;
  const rayDist = solveRoundedRectRayDistance(ux, uy, coreX, coreY, sumR);
  locks[0] = { value: targetCx + ux * rayDist - tplCx, label };
  locks[1] = { value: targetCy + uy * rayDist - tplCy, label };
}

/**
 * Resolves multi-constraint `place` clauses (`on`, `coaxial`, `align`, `tangent`) per axis (`x`, `y`, `z`).
 * Detects over-constrained conflicts with residual > 1e-4 mm and throws a diagnostic naming both constraints.
 */
export function resolvePlaceMultiConstraints(
  pl: PlaceStatement,
  baseAt: [number, number, number],
  plRot: readonly [number, number, number],
  env: Readonly<Record<string, number>>,
  placedTargets: ReadonlyMap<string, string>,
  hooks?: PlaceMultiConstraintHooks,
  scopePrefix?: string,
  scopeOffset?: readonly [number, number, number],
): [number, number, number] {
  if (!hooks?.measureTargetWorldAabb || !hooks?.measureTemplateRotatedAabb) return baseAt;
  const tplAabb = hooks.measureTemplateRotatedAabb(pl.partName, plRot, pl.mirror);
  if (!tplAabb) {
    throw new Error(
      `place ${pl.partName}: could not evaluate bounding box for "${pl.partName}"`,
    );
  }

  const locks: (AxisLock | undefined)[] = [undefined, undefined, undefined];
  let defaultAt: [number, number, number] = [baseAt[0], baseAt[1], baseAt[2]];

  if (pl.on) {
    const gap = pl.gapRaw !== undefined ? evalScalarExpr(pl.gapRaw, env, 'place gap') : 0;
    if (!Number.isFinite(gap)) {
      throw new Error(`place gap must be a finite number (mm), got "${pl.gapRaw}" (${gap})`);
    }
    const label = `on ${pl.on.targetRef}.${pl.on.face}`;
    const target = resolveTargetAabbLocal(pl.on.targetRef, label, pl, placedTargets, hooks, scopePrefix, scopeOffset);
    if (pl.atRaw === undefined) {
      defaultAt = [
        0.5 * (target.min[0] + target.max[0]) - 0.5 * (tplAabb.min[0] + tplAabb.max[0]),
        0.5 * (target.min[1] + target.max[1]) - 0.5 * (tplAabb.min[1] + tplAabb.max[1]),
        0.5 * (target.min[2] + target.max[2]) - 0.5 * (tplAabb.min[2] + tplAabb.max[2]),
      ];
    }
    const normalOffset = pl.on.face === 'top' || pl.on.face === 'front' || pl.on.face === 'left' ? gap : -gap;
    const eq = faceAxisAndValue(target, tplAabb, pl.on.face, 'tangent', normalOffset);
    assignAxisConstraint(locks, eq.axis, eq.value, label, pl.partName);
  }

  if (pl.coaxial) {
    applyCoaxialLocks(locks, pl, tplAabb, placedTargets, hooks, scopePrefix, scopeOffset);
  }

  if (pl.align) {
    const alignOffset = pl.alignOffsetRaw !== undefined
      ? evalScalarExpr(pl.alignOffsetRaw, env, 'place align_offset')
      : 0;
    if (!Number.isFinite(alignOffset)) {
      throw new Error(`place align_offset must be a finite number (mm), got "${pl.alignOffsetRaw}" (${alignOffset})`);
    }
    const label = `align=${pl.align.targetRef}.${pl.align.face}`;
    const target = resolveTargetAabbLocal(pl.align.targetRef, label, pl, placedTargets, hooks, scopePrefix, scopeOffset);
    const eq = faceAxisAndValue(target, tplAabb, pl.align.face, 'align', alignOffset);
    assignAxisConstraint(locks, eq.axis, eq.value, label, pl.partName);
  }

  if (pl.tangent) {
    const label = `tangent=${pl.tangent.targetRef}.${pl.tangent.ref}`;
    const target = resolveTargetAabbLocal(pl.tangent.targetRef, label, pl, placedTargets, hooks, scopePrefix, scopeOffset);
    if (pl.tangent.ref === 'outer') {
      applyRadialTangentOuter(locks, defaultAt, target, tplAabb, label, pl.partName);
    } else {
      const eq = faceAxisAndValue(target, tplAabb, pl.tangent.ref, 'tangent', 0);
      assignAxisConstraint(locks, eq.axis, eq.value, label, pl.partName);
    }
  }

  return [
    locks[0] ? locks[0].value : defaultAt[0],
    locks[1] ? locks[1].value : defaultAt[1],
    locks[2] ? locks[2].value : defaultAt[2],
  ];
}

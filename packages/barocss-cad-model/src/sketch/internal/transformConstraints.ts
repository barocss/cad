import type { SketchRule } from '../../doc/sketchTypes';

export type RotationRightAngleKind = 'identity' | 'ccw90' | 'half' | 'cw90' | 'oblique';
export type MirrorAxisOrientation = 'hv' | 'diag' | 'oblique';

const ANGLE_EPS = 1e-6;

/** Classifies a rotation angle (in degrees, CCW positive) into right-angle buckets or oblique. */
export function classifyRotationAngle(angleDeg: number): RotationRightAngleKind {
  const normDeg = ((angleDeg % 360) + 360) % 360;
  if (normDeg < ANGLE_EPS || 360 - normDeg < ANGLE_EPS) return 'identity';
  if (Math.abs(normDeg - 90) < ANGLE_EPS) return 'ccw90';
  if (Math.abs(normDeg - 180) < ANGLE_EPS) return 'half';
  if (Math.abs(normDeg - 270) < ANGLE_EPS) return 'cw90';
  return 'oblique';
}

/**
 * Transforms `Polygon.hv` under a 2D rotation by `angleDeg` (CCW positive):
 * - 0° / 180°: preserves `h` and `v` (cloned);
 * - 90° / 270°: swaps `h` and `v`;
 * - oblique: drops `hv` (`undefined`).
 */
export function transformHvForRotation(
  hv: { h: number[]; v: number[] } | undefined,
  angleDeg: number,
): { h: number[]; v: number[] } | undefined {
  if (!hv) return undefined;
  const kind = classifyRotationAngle(angleDeg);
  if (kind === 'identity' || kind === 'half') {
    return { h: [...hv.h], v: [...hv.v] };
  }
  if (kind === 'ccw90' || kind === 'cw90') {
    return { h: [...hv.v], v: [...hv.h] };
  }
  return undefined;
}

/**
 * Transforms `Polygon.rules` under a rigid 2D rotation by `angleDeg` (CCW positive).
 * Preserves all Euclidean-invariant rules, rotates `fix.at`, transforms axis-aligned rules
 * on right-angle rotations (swapping X/Y on 90°/270°), and drops axis-aligned rules on oblique rotations.
 */
export function transformRulesForRotation(
  rules: readonly SketchRule[] | undefined,
  angleDeg: number,
  mapPoint: (p: readonly [number, number]) => [number, number],
): SketchRule[] | undefined {
  if (!rules || rules.length === 0) return undefined;
  const rotKind = classifyRotationAngle(angleDeg);
  const isQuarter = rotKind === 'ccw90' || rotKind === 'cw90';
  const isRightAngle = rotKind !== 'oblique';

  const out: SketchRule[] = [];
  for (const rule of rules) {
    switch (rule.kind) {
      case 'parallel':
      case 'perpendicular':
      case 'equal':
      case 'coincident':
      case 'distance':
      case 'angle':
      case 'cdist':
      case 'ccdist':
      case 'cconc':
      case 'carcconc':
      case 'ctan':
      case 'actan':
      case 'cctan':
      case 'symmetric':
      case 'csym':
        out.push({ ...rule });
        break;
      case 'fix':
        out.push({ ...rule, at: mapPoint(rule.at) });
        break;
      case 'dx':
      case 'dy':
        if (isRightAngle) {
          out.push({
            ...rule,
            kind: isQuarter ? (rule.kind === 'dx' ? 'dy' : 'dx') : rule.kind,
          });
        }
        break;
      case 'cdx':
      case 'cdy':
        if (isRightAngle) {
          out.push({
            ...rule,
            kind: isQuarter ? (rule.kind === 'cdx' ? 'cdy' : 'cdx') : rule.kind,
          });
        }
        break;
      case 'ccdx':
      case 'ccdy':
        if (isRightAngle) {
          out.push({
            ...rule,
            kind: isQuarter ? (rule.kind === 'ccdx' ? 'ccdy' : 'ccdx') : rule.kind,
          });
        }
        break;
      case 'cedge':
        if (isRightAngle) {
          out.push({
            ...rule,
            axis: isQuarter ? (rule.axis === 0 ? 1 : 0) : rule.axis,
          });
        }
        break;
      case 'cgap':
        if (rotKind === 'identity') {
          out.push({ ...rule });
        } else if (rotKind === 'half') {
          out.push({ ...rule, side: (rule.side === 1 ? -1 : 1) as -1 | 1 });
        } else if (rotKind === 'ccw90') {
          out.push({
            ...rule,
            axis: rule.axis === 0 ? 1 : 0,
            side: (rule.axis === 1 ? -rule.side : rule.side) as -1 | 1,
          });
        } else if (rotKind === 'cw90') {
          out.push({
            ...rule,
            axis: rule.axis === 0 ? 1 : 0,
            side: (rule.axis === 0 ? -rule.side : rule.side) as -1 | 1,
          });
        }
        break;
      case 'pcdx':
      case 'pcdy':
      case 'adia':
        if (rotKind === 'identity') {
          out.push({ ...rule });
        }
        break;
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Transforms `Polygon.rules` under reflection across a 2D line with unit direction `dir`.
 * Preserves all reflection-invariant rules, reflects `fix.at`, preserves/swaps axis-aligned rules
 * for horizontal/vertical or ±45° mirror lines, and drops axis-aligned rules on oblique mirrors.
 */
export function transformRulesForMirror(
  rules: readonly SketchRule[] | undefined,
  axisKind: MirrorAxisOrientation,
  dir: readonly [number, number],
  mapPoint: (p: readonly [number, number]) => [number, number],
): SketchRule[] | undefined {
  if (!rules || rules.length === 0) return undefined;

  const out: SketchRule[] = [];
  for (const rule of rules) {
    switch (rule.kind) {
      case 'parallel':
      case 'perpendicular':
      case 'equal':
      case 'coincident':
      case 'distance':
      case 'angle':
      case 'cdist':
      case 'ccdist':
      case 'cconc':
      case 'carcconc':
      case 'ctan':
      case 'actan':
      case 'cctan':
      case 'symmetric':
      case 'csym':
        out.push({ ...rule });
        break;
      case 'fix':
        out.push({ ...rule, at: mapPoint(rule.at) });
        break;
      case 'dx':
      case 'dy':
        if (axisKind === 'hv') {
          out.push({ ...rule });
        } else if (axisKind === 'diag') {
          out.push({ ...rule, kind: rule.kind === 'dx' ? 'dy' : 'dx' });
        }
        break;
      case 'cdx':
      case 'cdy':
        if (axisKind === 'hv') {
          out.push({ ...rule });
        } else if (axisKind === 'diag') {
          out.push({ ...rule, kind: rule.kind === 'cdx' ? 'cdy' : 'cdx' });
        }
        break;
      case 'ccdx':
      case 'ccdy':
        if (axisKind === 'hv') {
          out.push({ ...rule });
        } else if (axisKind === 'diag') {
          out.push({ ...rule, kind: rule.kind === 'ccdx' ? 'ccdy' : 'ccdx' });
        }
        break;
      case 'cedge':
        if (axisKind === 'hv') {
          out.push({ ...rule });
        } else if (axisKind === 'diag') {
          out.push({ ...rule, axis: rule.axis === 0 ? 1 : 0 });
        }
        break;
      case 'cgap':
        if (axisKind === 'hv') {
          const flippedAxis: 0 | 1 = Math.abs(dir[0]) < ANGLE_EPS ? 0 : 1;
          out.push({
            ...rule,
            side: (rule.axis === flippedAxis ? -rule.side : rule.side) as -1 | 1,
          });
        } else if (axisKind === 'diag') {
          const sameSign = dir[0] * dir[1] > 0;
          out.push({
            ...rule,
            axis: rule.axis === 0 ? 1 : 0,
            side: (sameSign ? rule.side : -rule.side) as -1 | 1,
          });
        }
        break;
      case 'pcdx':
      case 'pcdy':
      case 'adia':
        break;
    }
  }
  return out.length > 0 ? out : undefined;
}

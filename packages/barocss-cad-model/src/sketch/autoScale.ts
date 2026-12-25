import type { SketchRule } from '../doc/sketchTypes';
import type { P2 } from './profile';
import type { Polygon } from './rules';

const ORIGIN_TOL = 1e-6;
const MIN_MEASURE = 1e-6;
const SCALE_IDENTITY_TOL = 1e-12;
const EMPTY_RULES: readonly SketchRule[] = [];
const ORIGIN_P2: P2 = [0, 0];

const DRIVING_DIMENSIONAL_RULE_KINDS = new Set<SketchRule['kind']>([
  'distance',
  'dx',
  'dy',
  'cdist',
  'cdx',
  'cdy',
  'cedge',
  'cgap',
  'ccdist',
  'ccdx',
  'ccdy',
  'pcdx',
  'pcdy',
  'adia',
]);

/** Returns true when `shape` already carries at least one driving dimensional constraint. */
export function hasDrivingDimensionalConstraint(
  shape: Pick<Polygon, 'lengths' | 'radii' | 'rules'>,
): boolean {
  if (shape.lengths && Object.values(shape.lengths).some(v => typeof v === 'number' && Number.isFinite(v))) {
    return true;
  }
  if (shape.radii && Object.values(shape.radii).some(v => typeof v === 'number' && Number.isFinite(v))) {
    return true;
  }
  return (shape.rules ?? EMPTY_RULES).some(r => DRIVING_DIMENSIONAL_RULE_KINDS.has(r.kind));
}

function isNearOrigin(p: readonly [number, number]): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.hypot(p[0], p[1]) <= ORIGIN_TOL;
}

/**
 * Resolves the proportional scaling pivot for a sketch:
 * - Origin `[0, 0]` if any vertex or `fix` constraint lies at/is coincident to the origin;
 * - The single fixed point if one non-origin point is explicitly fixed;
 * - Otherwise the centroid of unconstrained sketch vertices.
 */
export function sketchScaleAnchor(shape: Pick<Polygon, 'points' | 'rules'>): P2 {
  const fixRules = (shape.rules ?? EMPTY_RULES).filter(
    (r): r is Extract<SketchRule, { kind: 'fix' }> => r.kind === 'fix',
  );
  if (
    fixRules.some(r => isNearOrigin(r.at))
    || (fixRules.length === 0 && shape.points.some(p => isNearOrigin(p)))
  ) {
    return ORIGIN_P2;
  }
  if (fixRules.length === 1 && Number.isFinite(fixRules[0].at[0]) && Number.isFinite(fixRules[0].at[1])) {
    return [fixRules[0].at[0], fixRules[0].at[1]];
  }
  if (shape.points.some(p => isNearOrigin(p))) {
    return ORIGIN_P2;
  }
  const fixedIndices = new Set(fixRules.map(r => r.point));
  const free = shape.points.filter((_, i) => !fixedIndices.has(i));
  const source = free.length > 0 ? free : shape.points;
  if (source.length === 0) return ORIGIN_P2;
  let sx = 0;
  let sy = 0;
  for (const p of source) {
    sx += p[0];
    sy += p[1];
  }
  return [sx / source.length, sy / source.length];
}

function scalePoint(p: P2, anchor: P2, scale: number): P2 | null {
  const x = anchor[0] + (p[0] - anchor[0]) * scale;
  const y = anchor[1] + (p[1] - anchor[1]) * scale;
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

/**
 * Uniformly scales unconstrained vertices, attached circles, and linear pattern spacing
 * around `anchor` by positive factor `scale`. Bulges (`tan(sweep / 4)`), angles,
 * turning direction, topology, and constraint relations remain invariant.
 */
export function scalePolygonProportionally<T extends Polygon>(
  shape: T,
  anchor: P2,
  scale: number,
): T {
  if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) <= SCALE_IDENTITY_TOL) {
    return shape;
  }
  const fixedIndices = new Set(
    (shape.rules ?? EMPTY_RULES)
      .filter((r): r is Extract<SketchRule, { kind: 'fix' }> => r.kind === 'fix')
      .map(r => r.point),
  );

  const scaledPoints: P2[] = [];
  for (let i = 0; i < shape.points.length; i++) {
    const p = shape.points[i];
    if (fixedIndices.has(i)) {
      scaledPoints.push([p[0], p[1]]);
      continue;
    }
    const next = scalePoint(p, anchor, scale);
    if (!next) return shape;
    scaledPoints.push(next);
  }

  let scaledBeziers = shape.beziers;
  if (shape.beziers?.length) {
    const out: (NonNullable<Polygon['beziers']>[number])[] = [];
    for (const bz of shape.beziers) {
      if (!bz) {
        out.push(null);
        continue;
      }
      const cp1 = scalePoint(bz.cp1, anchor, scale);
      const cp2 = scalePoint(bz.cp2, anchor, scale);
      if (!cp1 || !cp2) return shape;
      out.push({ cp1, cp2 });
    }
    scaledBeziers = out;
  }

  let scaledCircles = shape.circles;
  if (shape.circles?.length) {
    const out: NonNullable<Polygon['circles']> = [];
    for (const circle of shape.circles) {
      const c = scalePoint(circle.c, anchor, scale);
      const r = circle.r * scale;
      if (!c || !Number.isFinite(r) || r <= 0) return shape;
      out.push({ c, r });
    }
    scaledCircles = out;
  }

  let scaledPatterns = shape.patterns;
  if (shape.patterns?.length) {
    const out: NonNullable<Polygon['patterns']> = [];
    for (const pat of shape.patterns) {
      const spacing = pat.spacing * scale;
      if (!Number.isFinite(spacing) || spacing <= 0) return shape;
      out.push({ ...pat, spacing });
    }
    scaledPatterns = out;
  }

  let scaledSpline = shape.spline;
  if (shape.spline) {
    const fit: P2[] = [];
    for (const p of shape.spline.fit) {
      const next = scalePoint(p, anchor, scale);
      if (!next) return shape;
      fit.push(next);
    }
    scaledSpline = { ...shape.spline, fit };
  }

  let scaledEllipse = shape.ellipse;
  if (shape.ellipse) {
    const center = scalePoint(shape.ellipse.center, anchor, scale);
    const rx = shape.ellipse.rx * scale;
    const ry = shape.ellipse.ry * scale;
    if (!center || !Number.isFinite(rx) || rx <= 0 || !Number.isFinite(ry) || ry <= 0) return shape;
    scaledEllipse = { ...shape.ellipse, center, rx, ry };
  }

  return {
    ...shape,
    points: scaledPoints,
    ...(scaledBeziers !== undefined ? { beziers: scaledBeziers } : {}),
    ...(scaledCircles !== undefined ? { circles: scaledCircles } : {}),
    ...(scaledPatterns !== undefined ? { patterns: scaledPatterns } : {}),
    ...(scaledSpline !== undefined ? { spline: scaledSpline } : {}),
    ...(scaledEllipse !== undefined ? { ellipse: scaledEllipse } : {}),
  };
}

/**
 * Proportionally scales a sketch outline on its first driving dimensional constraint
 * before solving, using `targetValue / currentValue` around the sketch anchor.
 */
export function autoScaleSketchByRatio<T extends Polygon>(
  shape: T,
  currentValue: number | null | undefined,
  targetValue: number,
): T {
  if (shape.kind !== 'polygon' || shape.pending || shape.points.length < 2) return shape;
  if (hasDrivingDimensionalConstraint(shape)) return shape;
  if (
    currentValue === null
    || currentValue === undefined
    || !Number.isFinite(currentValue)
    || currentValue <= MIN_MEASURE
    || !Number.isFinite(targetValue)
    || targetValue <= 0
  ) {
    return shape;
  }
  const scale = targetValue / currentValue;
  if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) <= SCALE_IDENTITY_TOL) {
    return shape;
  }
  return scalePolygonProportionally(shape, sketchScaleAnchor(shape), scale);
}

function drivingRuleKey(rule: SketchRule): string | null {
  switch (rule.kind) {
    case 'distance': return `dist${rule.a}_${rule.b}`;
    case 'dx':
    case 'dy': return `${rule.kind}${rule.a}_${rule.b}`;
    case 'cdist':
    case 'cdx':
    case 'cdy': return `${rule.kind}${rule.a}_${rule.circle}`;
    case 'cedge': return `cedge${rule.edge}_${rule.circle}`;
    case 'cgap': return `cgap${rule.edge}_${rule.circle}`;
    case 'ccdist':
    case 'ccdx':
    case 'ccdy': return `${rule.kind}${rule.a}_${rule.b}`;
    case 'pcdx':
    case 'pcdy': return `${rule.kind}${rule.a}_${rule.pattern}_${rule.ordinal}`;
    default: return null;
  }
}

function exactPointsEqual(a: readonly P2[], b: readonly P2[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  }
  return true;
}

/**
 * Detects when a transition from `prev` (unconstrained by driving dimensions)
 * to `next` adds exactly one driving linear/radius dimension on unchanged geometry.
 */
export function findSingleFirstDrivingDimension(
  prev: Polygon,
  next: Polygon,
): { key: string; value: number } | null {
  if (prev.pending || next.pending || prev.closed !== next.closed) return null;
  if (!exactPointsEqual(prev.points, next.points)) return null;
  if (hasDrivingDimensionalConstraint(prev) || !hasDrivingDimensionalConstraint(next)) return null;

  const lengths = Object.entries(next.lengths ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
  const radii = Object.entries(next.radii ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
  const drivingRules = (next.rules ?? EMPTY_RULES).filter(r => DRIVING_DIMENSIONAL_RULE_KINDS.has(r.kind));

  const total = lengths.length + radii.length + drivingRules.length;
  if (total !== 1) return null;
  if (lengths.length === 1) return { key: `len${lengths[0][0]}`, value: lengths[0][1] };
  if (radii.length === 1) return { key: `rad${radii[0][0]}`, value: radii[0][1] };

  const rule = drivingRules[0];
  const key = drivingRuleKey(rule);
  if (!key || !('value' in rule) || typeof rule.value !== 'number') return null;
  return { key, value: rule.value };
}

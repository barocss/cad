// Non-parallel / rotated-plane 3D solid skin loft (#5917):
// Skins 2+ closed planar 3D section loops placed on arbitrary planes (xy, xz, yz, rotated or
// construction planes) into a strict watertight solid B-rep via Piegl & Tiller global NURBS
// skinning (`loftSurfaceSheet`) and exact planar end capping (`capSurfaceSheet`), supporting both
// open curved-axis lofts and closed torus-like ring lofts (`closed: true`, >= 3 sections).
import { brepGeometry, brepInput, checkBrepStrict, type Brep } from '../brep/brep-core.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { curveDomain, evaluateCurve, makeCurve, validateCurve } from '../core/math.js';
import { isFiniteNum, isPlainRecord } from '../core/kernel-ssot-utils.js';
import { clone3, cross, dist, div3, dot, len, lenSq, sub } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import { ExtrudedProfileLimits } from './extruded-profile-solid.js';
import { capSurfaceSheet, CapSurfaceError } from './cap-surface.js';
import { loftSurfaceSheet, SurfaceLoftError } from './surface-loft.js';

export interface SkinLoftInput {
  readonly id: string;
  readonly name?: string;
  readonly sections: readonly (readonly Curve[])[];
  readonly guides?: readonly Curve[];
  readonly smooth?: boolean;
  readonly closed?: boolean;
}

const GUIDE_COORD_LIMIT = ExtrudedProfileLimits.coordinateMM;
const GUIDE_QUAD_KNOTS = Object.freeze([0, 0, 0, 1, 1, 1] as const);
const GUIDE_CUBIC_KNOTS = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1] as const);

const isFiniteGuidePoint3 = (value: unknown): value is Point =>
  Array.isArray(value)
  && value.length === 3
  && value.every(x => isFiniteNum(x) && Math.abs(x) <= GUIDE_COORD_LIMIT);

/** Validate and convert a PartModel loft guide spec (`quadratic-bezier`, `cubic-bezier`, or `nurbs`) into a 3D `Curve`. */
export function loftGuideSpecToCurve(
  raw: unknown,
  index: number,
  fail: (code: 'INPUT' | 'PARAMETER', detail: string) => never,
): Curve {
  if (!isPlainRecord(raw)) {
    return fail('INPUT', `loft: guide ${index + 1} must be a quadratic-bezier, cubic-bezier, or nurbs curve`);
  }
  const g = raw as Record<string, unknown>;
  if (g.kind === 'quadratic-bezier') {
    const pts = g.controlPoints;
    if (!Array.isArray(pts) || pts.length !== 3 || !pts.every(isFiniteGuidePoint3)) {
      return fail('INPUT', `loft: guide ${index + 1} quadratic-bezier needs 3 finite control points within ±${GUIDE_COORD_LIMIT} mm`);
    }
    const c = makeCurve(`guide_${index}`, 2, [...GUIDE_QUAD_KNOTS], pts.map(p => clone3(p) as Point), [1, 1, 1]);
    try { validateCurve(c); } catch (e) { return fail('INPUT', `loft: guide ${index + 1} invalid curve: ${(e as Error).message}`); }
    return c;
  }
  if (g.kind === 'cubic-bezier') {
    const pts = g.controlPoints;
    if (!Array.isArray(pts) || pts.length !== 4 || !pts.every(isFiniteGuidePoint3)) {
      return fail('INPUT', `loft: guide ${index + 1} cubic-bezier needs 4 finite control points within ±${GUIDE_COORD_LIMIT} mm`);
    }
    const c = makeCurve(`guide_${index}`, 3, [...GUIDE_CUBIC_KNOTS], pts.map(p => clone3(p) as Point), [1, 1, 1, 1]);
    try { validateCurve(c); } catch (e) { return fail('INPUT', `loft: guide ${index + 1} invalid curve: ${(e as Error).message}`); }
    return c;
  }
  if (g.kind === 'nurbs') {
    const p = g.degree;
    const pts = g.controlPoints;
    const knots = g.knots;
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > 5) {
      return fail('INPUT', `loft: guide ${index + 1} degree must be an integer 1..5`);
    }
    if (!Array.isArray(pts) || pts.length < p + 1 || pts.length > 64 || !pts.every(isFiniteGuidePoint3)) {
      return fail('INPUT', `loft: guide ${index + 1} needs ${p + 1}..64 finite control points within ±${GUIDE_COORD_LIMIT} mm`);
    }
    if (!Array.isArray(knots) || knots.length !== pts.length + p + 1 || !knots.every(x => isFiniteNum(x))) {
      return fail('INPUT', `loft: guide ${index + 1} needs ${pts.length + p + 1} finite knots`);
    }
    let weights: number[];
    if (g.weights !== undefined) {
      const rawW = g.weights;
      if (!Array.isArray(rawW) || rawW.length !== pts.length || !rawW.every(w => isFiniteNum(w) && w > 0)) {
        return fail('INPUT', `loft: guide ${index + 1} weights must be ${pts.length} finite positive numbers`);
      }
      weights = [...(rawW as number[])];
    } else {
      weights = new Array<number>(pts.length).fill(1);
    }
    const c = makeCurve(`guide_${index}`, p, [...(knots as number[])], pts.map(pt => clone3(pt) as Point), weights);
    try { validateCurve(c); } catch (e) { return fail('INPUT', `loft: guide ${index + 1} invalid curve: ${(e as Error).message}`); }
    return c;
  }
  return fail('INPUT', `loft: guide ${index + 1} kind "${String(g.kind)}" is not supported`);
}

/** Extract and validate 1..N guide curves from a `loft` or `surface-loft` feature object. */
export function loftGuidesFromFeature(
  f: Record<string, unknown>,
  fail: (code: 'INPUT' | 'PARAMETER', detail: string) => never,
): Curve[] | undefined {
  const hasGuide = f.guide !== undefined;
  const hasGuides = Object.hasOwn(f, 'guides') && f.guides !== undefined;
  if (!hasGuide && !hasGuides) return undefined;
  if (hasGuide && hasGuides) {
    return fail('INPUT', 'loft: specify either guide or guides, not both');
  }
  if (hasGuide) {
    return [loftGuideSpecToCurve(f.guide, 0, fail)];
  }
  if (!Array.isArray(f.guides) || f.guides.length === 0) {
    return fail('INPUT', 'loft: guides must be a non-empty array of guide curves');
  }
  return f.guides.map((g, idx) => loftGuideSpecToCurve(g, idx, fail));
}

interface SectionPlaneSummary {
  readonly samples: readonly Point[];
  readonly centroid: Point;
  readonly normal: Point;
  readonly radius: number;
}

function summarizeClosedPlanarSection(curves: readonly Curve[], index: number): SectionPlaneSummary {
  if (!curves.length) brepInput(`loft: section ${index} has no curves`);
  const samples: Point[] = [];
  const perCurve = 16;
  for (const c of curves) {
    for (const p of c.controlPoints) {
      if (!p.every(x => Number.isFinite(x) && Math.abs(x) <= ExtrudedProfileLimits.coordinateMM)) {
        brepInput(`loft: section ${index} leaves the modeling coordinate range`);
      }
    }
    const [u0, u1] = curveDomain(c);
    for (let k = 0; k < perCurve; k++) {
      samples.push(evaluateCurve(c, u0 + ((u1 - u0) * k) / perCurve));
    }
  }
  const n = samples.length;
  if (n < 3) brepInput(`loft: section ${index} requires a closed profile`);
  let cx = 0, cy = 0, cz = 0;
  for (const p of samples) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const centroid: Point = [cx / n, cy / n, cz / n];
  let nx = 0, ny = 0, nz = 0;
  let maxR2 = 0;
  for (let i = 0; i < n; i++) {
    const a = sub(samples[i], centroid);
    const b = sub(samples[(i + 1) % n], centroid);
    maxR2 = Math.max(maxR2, lenSq(a));
    const cr = cross(a, b);
    nx += cr[0]; ny += cr[1]; nz += cr[2];
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (!(nLen > 1e-8 * Math.max(1e-12, maxR2))) {
    brepGeometry(`loft: section ${index} is degenerate or has zero enclosed area`);
  }
  const normal: Point = [nx / nLen, ny / nLen, nz / nLen];
  const radius = Math.sqrt(maxR2);
  const planeTol = Math.max(1e-3, 1e-4 * radius);
  for (const p of samples) {
    if (Math.abs(dot(sub(p, centroid), normal)) > planeTol) {
      brepInput(`loft: section ${index} must lie in a single plane`);
    }
  }
  return { samples, centroid, normal, radius };
}

function assertSectionsDoNotCross(
  a: SectionPlaneSummary,
  b: SectionPlaneSummary,
  idxA: number,
  idxB: number,
): void {
  const sep = dist(a.centroid, b.centroid);
  if (!(sep > 1e-4)) {
    brepGeometry(`loft: sections ${idxA} and ${idxB} have coincident centroids`);
  }
  const checkOneSide = (pts: readonly Point[], origin: Point, normal: Point, scale: number): void => {
    const tol = 1e-5 * Math.max(1, scale);
    let minD = Infinity, maxD = -Infinity;
    for (const p of pts) {
      const d = dot(sub(p, origin), normal);
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    if (minD < -tol && maxD > tol) {
      brepGeometry(
        `loft: adjacent sections ${idxA} and ${idxB} cross or fold through each other's plane (increase bend radius or reduce section size)`,
      );
    }
    if (Math.abs(minD) <= tol && Math.abs(maxD) <= tol) {
      brepGeometry(`loft: sections ${idxA} and ${idxB} are coplanar with zero separation`);
    }
  };
  checkOneSide(b.samples, a.centroid, a.normal, Math.max(sep, a.radius, b.radius));
  checkOneSide(a.samples, b.centroid, b.normal, Math.max(sep, a.radius, b.radius));
}

export function skinLoftSolid(input: SkinLoftInput): { brep: Brep; mass: (density: number) => MassProperties } {
  const closed = input.closed === true;
  const smooth = input.smooth === true;
  const guides = input.guides && input.guides.length > 0 ? input.guides : undefined;
  const count = input.sections.length;
  if (count < 2) brepInput('loft: needs at least two sections');
  if (closed && count < 3) brepInput('loft: closed loft requires at least three sections');
  if (closed && guides) brepInput('loft: guide rails are not supported on closed lofts');

  const summaries = input.sections.map((sec, i) => summarizeClosedPlanarSection(sec, i));
  const pairCount = closed ? count : count - 1;
  const chordDirs: Point[] = [];
  for (let i = 0; i < pairCount; i++) {
    const next = (i + 1) % count;
    assertSectionsDoNotCross(summaries[i], summaries[next], i, next);
    const delta = sub(summaries[next].centroid, summaries[i].centroid);
    chordDirs.push(div3(delta, len(delta)));
  }
  for (let i = 1; i < chordDirs.length; i++) {
    if (dot(chordDirs[i - 1], chordDirs[i]) < -0.95) {
      brepGeometry(`loft: section ${i} folds back onto the preceding loft path`);
    }
  }
  if (closed && chordDirs.length >= 3 && dot(chordDirs[chordDirs.length - 1], chordDirs[0]) < -0.95) {
    brepGeometry('loft: closed section loop folds back onto itself');
  }

  let sheetBrep: Brep;
  try {
    const res = loftSurfaceSheet({
      id: input.id,
      sections: input.sections,
      ...(guides ? { guides } : {}),
      smooth,
      closed,
    });
    if (!res.report.closedSections) {
      brepInput('loft: all sections must be closed profiles');
    }
    sheetBrep = res.brep;
  } catch (cause) {
    if (cause instanceof SurfaceLoftError) {
      if (cause.refusal === 'INPUT' || cause.refusal === 'PARAMETER') brepInput(`loft: ${cause.message}`);
      brepGeometry(`loft: ${cause.message}`);
    }
    throw cause;
  }

  let solidBrep: Brep;
  if (closed) {
    solidBrep = {
      ...sheetBrep,
      source: { family: 'loft', id: input.id },
      bodies: sheetBrep.bodies.map(b => ({ ...b, kind: 'solid' as const })),
    };
  } else {
    try {
      const capped = capSurfaceSheet({ id: input.id, brep: sheetBrep, mode: 'solid' });
      if (!capped.report.closed || !capped.report.solid || capped.report.cappedLoops < 2) {
        brepGeometry('loft: failed to cap both planar section ends into a watertight solid');
      }
      solidBrep = {
        ...capped.brep,
        source: { family: 'loft', id: input.id },
      };
    } catch (cause) {
      if (cause instanceof CapSurfaceError) {
        brepGeometry(`loft: ${cause.message}`);
      }
      throw cause;
    }
  }

  const chk = checkBrepStrict(solidBrep);
  if (!chk.valid) {
    brepGeometry(`loft: skinned 3D solid failed strict B-rep check: ${chk.issues[0] ?? 'invalid topology'}`);
  }
  const unitMass = brepMassProperties(solidBrep, 1);
  if (!Number.isFinite(unitMass.volume) || !(unitMass.volume > 0)) {
    brepGeometry('loft: skinned 3D solid produced non-positive or self-intersecting volume');
  }
  return {
    brep: solidBrep,
    mass: (density: number) => brepMassProperties(solidBrep, density),
  };
}

import { curveDomain, curveEvaluator, validateCurve } from '../../core/math.js';
import { BrepError, isLineCurve, type Brep, type BrepEdge, type BrepFace, type BrepLoop } from '../../brep/brep-core.js';
import { stripPieceSuffix } from '../../brep/brep-lineage.js';
import { projectCurvesOntoFaces } from '../project-curve.js';
import type { Curve, Point } from '../../types.js';
import { isFiniteNum } from '../../core/kernel-ssot-utils.js';
import type { ImprintRegionRole, ImprintFaceOptions } from './types.js';

export function imprintInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] face imprint: ${detail}`);
}

export function imprintSafeTag(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'imprint';
}

export function imprintNormalizeVec3(v: readonly number[] | undefined): readonly [number, number, number] | null {
  if (!v || v.length !== 3) return null;
  const x = v[0];
  const y = v[1];
  const z = v[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const m = Math.hypot(x, y, z);
  if (!(m > 1e-12)) return null;
  return [x / m, y / m, z / m];
}

export function imprintResolveTargetFace(brep: Brep, selector: string): BrepFace {
  const trimmed = typeof selector === 'string' ? selector.trim() : '';
  if (!trimmed) throw imprintInputError('face selector must be a non-empty string');
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].id === trimmed) return brep.faces[i];
  }
  const byName: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].name === trimmed) byName.push(brep.faces[i]);
  }
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    throw imprintInputError(`face selector "${trimmed}" matched ${byName.length} faces; specify an exact face id`);
  }
  const byBase: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    const base = stripPieceSuffix(face.name ?? face.id);
    if (base === trimmed) byBase.push(face);
  }
  if (byBase.length === 1) return byBase[0];
  if (byBase.length > 1) {
    throw imprintInputError(`face selector "${trimmed}" matched ${byBase.length} split faces; specify an exact face id`);
  }
  throw imprintInputError(`target face "${trimmed}" not found in B-Rep`);
}

export function imprintAssertSolidBrep(brep: Brep): void {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.faces) || brep.faces.length === 0) {
    throw imprintInputError('brep must be a valid non-empty barocss-brep');
  }
  const hasSolid = brep.bodies.some((b) => b.kind === 'solid');
  if (!hasSolid) {
    throw imprintInputError('face imprinting requires a closed solid B-Rep body');
  }
}

export function imprintValidateCurves(curves: Curve | readonly Curve[]): readonly Curve[] {
  const list: readonly Curve[] = Array.isArray(curves) ? curves : [curves as Curve];
  if (list.length === 0 || list.length > 64) {
    throw imprintInputError('provide between 1 and 64 imprint curves');
  }
  for (let i = 0; i < list.length; i++) {
    try {
      validateCurve(list[i]);
    } catch (cause) {
      throw imprintInputError(`curve[${i}] is invalid: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return list;
}

export function imprintBuildMaps(brep: Brep): {
  readonly faceMap: Map<string, BrepFace>;
  readonly loopMap: Map<string, BrepLoop>;
  readonly edgeMap: Map<string, BrepEdge>;
  readonly coedgeEdgeMap: Map<string, string>;
} {
  const faceMap = new Map<string, BrepFace>();
  for (let i = 0; i < brep.faces.length; i++) faceMap.set(brep.faces[i].id, brep.faces[i]);
  const loopMap = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopMap.set(brep.loops[i].id, brep.loops[i]);
  const edgeMap = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeMap.set(brep.edges[i].id, brep.edges[i]);
  const coedgeEdgeMap = new Map<string, string>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeEdgeMap.set(brep.coedges[i].id, brep.coedges[i].edge);
  return { faceMap, loopMap, edgeMap, coedgeEdgeMap };
}

export function imprintFaceEdgeIds(
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
  coedgeEdgeMap: Map<string, string>,
): Set<string> {
  const edges = new Set<string>();
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const edgeId = coedgeEdgeMap.get(loop.coedges[ci]);
      if (edgeId) edges.add(edgeId);
    }
  }
  return edges;
}

export function imprintSampleLoopPoints(
  brep: Brep,
  loop: BrepLoop,
  curvedSamplesPerEdge: number,
): Point[] {
  const coedgeMap = new Map<string, (typeof brep.coedges)[number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeMap.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeMap = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeMap.set(brep.edges[i].id, brep.edges[i]);
  const pts: Point[] = [];
  for (let ci = 0; ci < loop.coedges.length; ci++) {
    const co = coedgeMap.get(loop.coedges[ci]);
    if (!co) continue;
    const edge = edgeMap.get(co.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const evalCurve = curveEvaluator(edge.curve);
    const count = isLineCurve(edge.curve) ? 1 : curvedSamplesPerEdge;
    for (let s = 0; s < count; s++) {
      const frac = s / count;
      const t = co.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
      pts.push(evalCurve(t));
    }
  }
  return pts;
}

export function imprintPolygonArea3D(pts: readonly Point[]): { readonly area: number; readonly centroid: Point } {
  if (pts.length < 3) {
    const p = pts[0] ?? ([0, 0, 0] as Point);
    return { area: 0, centroid: p };
  }
  const p0 = pts[0];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ux = a[0] - p0[0];
    const uy = a[1] - p0[1];
    const uz = a[2] - p0[2];
    const vx = b[0] - p0[0];
    const vy = b[1] - p0[1];
    const vz = b[2] - p0[2];
    nx += uy * vz - uz * vy;
    ny += uz * vx - ux * vz;
    nz += ux * vy - uy * vx;
  }
  const normLen = Math.hypot(nx, ny, nz);
  const area = 0.5 * normLen;
  if (normLen > 1e-12) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const ux = a[0] - p0[0];
      const uy = a[1] - p0[1];
      const uz = a[2] - p0[2];
      const vx = b[0] - p0[0];
      const vy = b[1] - p0[1];
      const vz = b[2] - p0[2];
      const tx = uy * vz - uz * vy;
      const ty = uz * vx - ux * vz;
      const tz = ux * vy - uy * vx;
      const signedTri2 = (tx * nx + ty * ny + tz * nz) / normLen;
      cx += ((p0[0] + a[0] + b[0]) / 3) * signedTri2;
      cy += ((p0[1] + a[1] + b[1]) / 3) * signedTri2;
      cz += ((p0[2] + a[2] + b[2]) / 3) * signedTri2;
    }
    return { area, centroid: [cx / normLen, cy / normLen, cz / normLen] };
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    sx += pts[i][0];
    sy += pts[i][1];
    sz += pts[i][2];
  }
  return { area, centroid: [sx / pts.length, sy / pts.length, sz / pts.length] };
}

export function imprintFaceAreaAndCentroid(
  brep: Brep,
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
): { readonly area: number; readonly centroid: Point; readonly hasInnerLoop: boolean } {
  let outerArea = 0;
  let innerArea = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;
  let fallbackCentroid: Point = [0, 0, 0];
  let hasOuter = false;
  let hasInnerLoop = false;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    const pts = imprintSampleLoopPoints(brep, loop, 32);
    const poly = imprintPolygonArea3D(pts);
    if (loop.kind === 'inner') {
      hasInnerLoop = true;
      innerArea += poly.area;
      mx -= poly.area * poly.centroid[0];
      my -= poly.area * poly.centroid[1];
      mz -= poly.area * poly.centroid[2];
    } else {
      outerArea += poly.area;
      mx += poly.area * poly.centroid[0];
      my += poly.area * poly.centroid[1];
      mz += poly.area * poly.centroid[2];
      if (!hasOuter) {
        fallbackCentroid = poly.centroid;
        hasOuter = true;
      }
    }
  }
  const netArea = Math.max(0, outerArea - innerArea);
  const centroid: Point = netArea > 1e-12 ? [mx / netArea, my / netArea, mz / netArea] : fallbackCentroid;
  return { area: netArea, centroid, hasInnerLoop };
}

export function imprintResolveColorForSubFace(
  regionColors: ImprintFaceOptions['regionColors'],
  role: ImprintRegionRole,
  index: number,
): string | undefined {
  if (!regionColors) return undefined;
  if (Array.isArray(regionColors)) {
    return typeof regionColors[index] === 'string' ? regionColors[index] : undefined;
  }
  const map = regionColors as Readonly<Partial<Record<ImprintRegionRole, string>>>;
  return typeof map[role] === 'string' ? map[role] : undefined;
}

export function imprintApplyColors(
  brep: Brep,
  colorByFaceId: ReadonlyMap<string, string>,
): Brep {
  if (colorByFaceId.size === 0) return brep;
  const faces = brep.faces.map((f) => {
    const color = colorByFaceId.get(f.id);
    return color ? { ...f, color } : f;
  });
  return { ...brep, faces };
}

export function imprintIsOffSurfaceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('OFF_SURFACE');
}

export function imprintIsOffFaceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('OFF_FACE');
}

export function imprintValidatePositiveTolerance(value: number | undefined, label: string): void {
  if (value !== undefined && !(isFiniteNum(value) && value > 0)) {
    throw imprintInputError(`${label} must be a finite positive number`);
  }
}

export function imprintProjectToFace(
  brep: Brep,
  faceId: string,
  curves: readonly Curve[],
  mode: 'along-direction' | 'closest-point',
  direction?: readonly [number, number, number],
): readonly Curve[] {
  const projected = projectCurvesOntoFaces({
    brep,
    faces: [faceId],
    curves,
    mode,
    direction,
    tolerance: 1e-7,
  });
  if (!projected.curves || projected.curves.length === 0) {
    throw new BrepError('GEOMETRY', 'face imprint: curve projection produced no curves on target face');
  }
  return projected.curves;
}

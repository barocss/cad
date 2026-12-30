/**
 * Shared internal B-Rep leaf helpers (Layer 2).
 */

import type { Point } from '../types.js';
import { div3, len, unit } from '../core/vec3.js';
import { isLineCurve, isNurbsFace } from './brep-core.js';
import type { Brep, BrepFace } from './brep-core.js';
import { faceGeometry } from './boolean-geometry.js';

/** Maximum absolute coordinate magnitude across all B-Rep vertices (floored at 1 mm). */
export function brepCoordinateScaleMM(brep: Brep): number {
  let maxC = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) maxC = Math.max(maxC, Math.abs(v.point[k]));
  }
  return maxC;
}

/** Whether every face of `b` is a degree-1x1 2x2 planar NURBS patch and every edge is a line curve. */
export function isPlanarPolyhedralBrep(b: Brep): boolean {
  return b.faces.every(f => isNurbsFace(f) && f.surface.degreeU === 1 && f.surface.degreeV === 1
    && f.surface.controlPoints.length === 2 && f.surface.controlPoints[0].length === 2)
    && b.edges.every(e => isLineCurve(e.curve));
}

/** Find a B-Rep face matching either its topological `name` or its `id`. */
export function findBrepFaceByNameOrId(body: Brep, selector: string): BrepFace | undefined {
  return body.faces.find(f => f.name === selector || f.id === selector);
}

/** Extract normalized plane origin and normal for a planar face, or `null` otherwise. */
export function extractFacePlaneInfo(f: BrepFace): { n: Point; o: Point } | null {
  try {
    const g = faceGeometry(f);
    return g.kind === 'plane' ? { n: unit(g.n), o: g.o } : null;
  } catch {
    return null;
  }
}

/** Normalize a sweep path tangent vector, throwing `RangeError` on zero tangent. */
export function unitSweepTangent(a: readonly number[]): Point {
  const l = len(a);
  if (!(l > 0)) throw new RangeError('the path stops (a zero tangent)');
  return div3(a, l);
}

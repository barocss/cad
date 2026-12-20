import { BrepError, type Brep, checkBrep } from './brep-core.js';
import { closedSolidPinchOrSelfTouchIssue, edgeOnFaceShellSelfTouchIssue } from './brep-check-geometry.js';
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import { len, sub } from '../core/vec3.js';
import type { P3 } from './analytic-surface.js';
import { Refused, curve3, nearCurve, nonManifoldContactDiagnostic, onCurve } from './boolean-geometry.js';

/** Fast O((V + E) log V) vertex-pinch and vertex-on-edge self-touch check when no tangential surface touch was recorded. */
function untouchedSelfTouch(result: Brep): string | null {
  const verts = result.vertices, vLen = verts.length;
  if (vLen < 2) return null;
  let maxVertTol = 1e-12;
  for (let i = 0; i < vLen; i++) {
    const vt = verts[i].tolerance;
    if (vt > maxVertTol) maxVertTol = vt;
  }
  const vHash = new SpatialHash3(maxVertTol * 4), vPts: P3[] = new Array(vLen);
  for (let i = 0; i < vLen; i++) {
    const v = verts[i], p = v.point as P3, ta = v.tolerance;
    vPts[i] = p;
    const hit = vHash.findFirstInRadius(p[0], p[1], p[2], ta, k => {
      const pairTol = ta < verts[k].tolerance ? ta : verts[k].tolerance;
      return len(sub(vPts[k], p)) <= pairTol;
    });
    if (hit >= 0) return `vertices ${verts[hit].id} and ${v.id} coincide within tolerance`;
    vHash.insert(p[0], p[1], p[2], i);
  }
  const vBvh = buildVertexBvh(vPts), near: number[] = [], eList = result.edges;
  for (let i = 0; i < eList.length; i++) {
    const e = eList[i], eTol = e.tolerance, k = curve3(e.curve, true), hits = nearCurve(vBvh, k, eTol, near);
    for (let hi = 0; hi < hits.length; hi++) {
      const vi = hits[hi], vid = verts[vi].id;
      if (vid !== e.vertices[0] && vid !== e.vertices[1] && onCurve(k, vPts[vi], Math.min(eTol, verts[vi].tolerance)) !== null) {
        return `vertex ${vid} touches non-incident edge ${e.id}`;
      }
    }
  }
  return null;
}
/** Validates self-touching Boolean results (D205, D238, D248), using fast spatial indexing before shell/solid checks when `touchedAt` is empty. */
export function touchChecked(result: Brep, touchedAt: readonly P3[]): Brep {
  if (!touchedAt.length) {
    const pinch = untouchedSelfTouch(result) ?? edgeOnFaceShellSelfTouchIssue(result) ?? closedSolidPinchOrSelfTouchIssue(result);
    if (pinch) {
      const report = checkBrep(result);
      throw new BrepError(
        'TOPOLOGY',
        `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): geometry: ${pinch}`,
        { ...report, valid: false, issues: [...report.issues, `geometry: ${pinch}`] },
        undefined,
        nonManifoldContactDiagnostic('non-manifold-vertex-pinch'),
      );
    }
    return result;
  }
  const strict = checkBrep(result, { strict: true });
  if (!strict.valid) {
    throw new Refused(
      `the inputs touch at (${touchedAt[0].map(v => +v.toFixed(4)).join(', ')}), where their curve crosses itself, and the result there is not a manifold solid: ${strict.issues[0]}`,
      nonManifoldContactDiagnostic('tangent-surface-self-touch', [touchedAt[0][0], touchedAt[0][1], touchedAt[0][2]]),
    );
  }
  return result;
}
/** Build a 3D point BVH over stitched vertices for O(log V) T-junction queries. */
export function buildVertexBvh(points: readonly P3[]): Bvh3 {
  const n = points.length, boxes = new Float64Array(n * 6);
  for (let i = 0; i < n; i++) {
    const p = points[i], o = i * 6;
    boxes[o] = boxes[o + 3] = p[0];
    boxes[o + 1] = boxes[o + 4] = p[1];
    boxes[o + 2] = boxes[o + 5] = p[2];
  }
  return Bvh3.fromBoxes(boxes, n);
}

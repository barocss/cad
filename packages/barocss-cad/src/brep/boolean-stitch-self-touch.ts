import { BrepError, type Brep, checkBrep, checkBrepStrict } from './brep-core.js';
import { getBooleanCertifiedFrozenScope } from './brep-types-internal.js';
import { untouchedBooleanSelfTouchIssue } from './brep-check-geometry.js';
import { Bvh3 } from '../core/bvh.js';
import type { P3 } from './analytic-surface.js';
import { Refused, nonManifoldContactDiagnostic } from './boolean-geometry.js';

/** Validates self-touching Boolean results (D205, D238, D248), checking coincident vertices, edge-on-face, and solid pinches per shell/body when `touchedAt` is empty. */
export function touchChecked(result: Brep, touchedAt: readonly P3[]): Brep {
  if (!touchedAt.length) {
    const pinch = untouchedBooleanSelfTouchIssue(result, getBooleanCertifiedFrozenScope(result));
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
  const strict = checkBrepStrict(result);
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

// First-class evaluated 3D projected curve outputs, display sampling, and document validation for `project-curve`.
import { sampleCurve, type Curve, type ProjectCurveReport } from '@barocss/cad';
import type { ModelNode, ProjectCurveNode, SweepCurvePath } from '../doc/types';
import type { DirectDisplay } from './direct';

export const PROJECT_CURVE_DIRECT_PREFIX = 'proj:';

export interface ProjectedCurveResult {
  /** Stable feature key (`n<k>` or feature id). */
  readonly id: string;
  /** Feature node index in the document. */
  readonly node: number;
  /** User-facing label for the projected curve feature. */
  readonly name: string;
  /** Resulting 3D NURBS curves lying on the target surface(s), directly usable as sweep/pipe/split-face inputs. */
  readonly curves: SweepCurvePath[];
  /** Kernel projection diagnostics (mode, target faces, max surface error, trim & chaining stats). */
  readonly report: ProjectCurveReport;
  /** Viewport line overlays (one DirectDisplay per projected curve piece). */
  readonly display: DirectDisplay[];
}

export function projectedCurveDisplayId(featureId: string, pieceIndex: number): string {
  return `${PROJECT_CURVE_DIRECT_PREFIX}${featureId}:${pieceIndex}`;
}

export function parseProjectedCurveDisplayId(id: string): { featureId: string; pieceIndex: number } | null {
  if (!id.startsWith(PROJECT_CURVE_DIRECT_PREFIX)) return null;
  const rest = id.slice(PROJECT_CURVE_DIRECT_PREFIX.length);
  const colon = rest.lastIndexOf(':');
  if (colon <= 0) return null;
  const featureId = rest.slice(0, colon);
  const pieceIndex = Number(rest.slice(colon + 1));
  if (!Number.isInteger(pieceIndex) || pieceIndex < 0) return null;
  return { featureId, pieceIndex };
}

export function curveToSweepPath(curve: Curve): SweepCurvePath {
  return {
    degree: curve.degree,
    knots: [...curve.knots],
    controlPoints: curve.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
    weights: [...curve.weights],
  };
}

/** Sample projected 3D NURBS curves into DirectDisplay line segments for WebGPU and WebGL2 viewports. */
export function projectedCurveDisplay(
  featureId: string,
  label: string,
  curves: readonly Curve[],
  preview = false,
): DirectDisplay[] {
  return curves.map((curve, pieceIndex): DirectDisplay => {
    const pts = sampleCurve(curve, 128).map(s => s.point);
    const seg: number[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      seg.push(pts[i][0], pts[i][1], pts[i][2], pts[i + 1][0], pts[i + 1][1], pts[i + 1][2]);
    }
    const ctl: number[] = [];
    for (let i = 0; i + 1 < curve.controlPoints.length; i++) {
      const a = curve.controlPoints[i], b = curve.controlPoints[i + 1];
      ctl.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    return {
      id: projectedCurveDisplayId(featureId, pieceIndex),
      name: curves.length > 1 ? `${label} #${pieceIndex + 1}` : label,
      kind: 'curve',
      ...(preview ? { preview: true as const } : {}),
      positions: new Float32Array(seg),
      controls: new Float32Array(ctl),
    };
  });
}

function isRawCurveValid(c: unknown): c is SweepCurvePath {
  if (!c || typeof c !== 'object') return false;
  const r = c as Record<string, unknown>;
  if (!Number.isInteger(r.degree) || (r.degree as number) < 1) return false;
  if (!Array.isArray(r.knots) || !r.knots.every(v => typeof v === 'number' && Number.isFinite(v))) return false;
  if (!Array.isArray(r.weights) || !r.weights.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return false;
  if (!Array.isArray(r.controlPoints) || r.controlPoints.length < 2) return false;
  if (r.controlPoints.length !== r.weights.length) return false;
  return r.controlPoints.every(
    pt => Array.isArray(pt) && pt.length === 3 && pt.every(v => typeof v === 'number' && Number.isFinite(v)),
  );
}

/** Validate a stored or candidate `project-curve` node; returns a human-readable problem message or null. */
export function projectCurveNodeProblem(node: unknown, nodes?: readonly ModelNode[]): string | null {
  if (!node || typeof node !== 'object') return 'Project curve node must be an object.';
  const n = node as Partial<ProjectCurveNode> & Record<string, unknown>;
  if (n.kind !== 'project-curve') return 'Expected a project-curve node.';
  if (!n.parent || typeof n.parent !== 'object' || !Number.isInteger(n.parent.node) || n.parent.node < 0 || typeof n.parent.side !== 'string') {
    return 'Project curve needs a valid target body reference.';
  }
  if (!Array.isArray(n.faces) || n.faces.length === 0 || n.faces.length > 64 || !n.faces.every(f => typeof f === 'string' && f.trim().length > 0)) {
    return 'Project curve needs 1 to 64 non-empty target face names.';
  }
  if (n.mode !== 'along-direction' && n.mode !== 'closest-point') {
    return 'Project curve mode must be "along-direction" or "closest-point".';
  }
  const hasSketch = n.sketch !== undefined;
  const hasCurves = n.curves !== undefined;
  if (!hasSketch && !hasCurves) {
    return 'Project curve needs a source sketch or explicit curve(s).';
  }
  if (hasSketch) {
    if (!Number.isInteger(n.sketch) || (n.sketch as number) < 0) return 'Project curve sketch must be a valid node index.';
    if (nodes) {
      const sk = nodes[n.sketch as number];
      if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch' && sk.kind !== 'rounded-rectangle-inset')) {
        return 'Project curve sketch must reference a sketch feature.';
      }
    }
  }
  if (hasCurves) {
    if (!Array.isArray(n.curves) || n.curves.length === 0 || n.curves.length > 64 || !n.curves.every(isRawCurveValid)) {
      return 'Project curve curves must list 1 to 64 valid NURBS curves.';
    }
  }
  if (n.direction !== undefined) {
    if (!Array.isArray(n.direction) || n.direction.length !== 3 || !n.direction.every(v => typeof v === 'number' && Number.isFinite(v))) {
      return 'Project curve direction must be a finite [x, y, z] vector.';
    }
    if (Math.hypot(n.direction[0], n.direction[1], n.direction[2]) <= 1e-12) {
      return 'Project curve direction vector must be non-zero.';
    }
  }
  if (n.mode === 'along-direction' && !hasSketch && n.direction === undefined) {
    return 'Project curve in along-direction mode without a sketch needs an explicit direction vector.';
  }
  if (n.trimToFace !== undefined && typeof n.trimToFace !== 'boolean') {
    return 'Project curve trimToFace must be true or false.';
  }
  if (n.name !== undefined && typeof n.name !== 'string') {
    return 'Project curve name must be a string.';
  }
  return null;
}

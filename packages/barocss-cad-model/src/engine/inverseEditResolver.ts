/**
 * Direct <-> Parametric InverseEditResolver (`#3578` Wave 2 K3).
 *
 * Classifies direct 3D face/wall/edge drags into:
 * - Class 1 (`EXACT_PARAMETRIC_INVERSE`, `+0` history nodes): solves the exact upstream
 *   parametric edit (`extrude.height`, rectangle `sketch.min/max`, polygon `sketch.points[i, i+1]`
 *   normal shift, circle `sketch.radius`, `hole.radius`, `fillet.radius`, `revolve.angle`,
 *   or standalone `sweep-curve` section diameter/width).
 * - Class 2 (`MULTI_CANDIDATE_INTENT`): returns the primary parametric inverse patch AND an
 *   alternate Direct Offset patch with i18n keys for Studio's live HUD toggle chip (e.g. when a
 *   sketch is shared by multiple features or when `options.includeDirectAlternative` is set).
 * - Class 3 (`DIRECT_DELTA_FALLBACK`, `+1` node): emits a safe minimal `offset-face` / direct
 *   delta node when the target face is untagged, imported, expression-locked, or has no unique
 *   parametric inverse.
 */
import type { CadPartSnapshot } from '@barocss/cad';
import { dimNumber } from '../doc/dim';
import { featureId, nodeIndexOf } from '../doc/ids';
import type { BodyRef, Dim, ModelNode, SketchNode, StudioDoc } from '../doc/types';
import {
  applyInstant3dEdit,
  baseFaceName,
  directMoveFace,
  edgeFaceNames,
  resolveEntityProvenance,
  type Instant3dParameter,
} from './directManipulation';
import { evaluateDoc, type BodyResult } from './evaluate';
import { refusal } from './refusal';

export type InverseEditClass =
  | 'EXACT_PARAMETRIC_INVERSE'
  | 'MULTI_CANDIDATE_INTENT'
  | 'DIRECT_DELTA_FALLBACK';

export type InverseEditTarget =
  | { readonly face: string; readonly edge?: undefined; readonly body?: BodyRef }
  | { readonly edge: string; readonly face?: undefined; readonly body?: BodyRef };

export interface InverseEditDelta {
  /** Signed outward normal/radial/angular delta (mm for linear/radial edits, deg for revolve angle). */
  readonly delta: number;
  /** Optional unit override (`'mm'` or `'deg'`). Defaults to the solved parameter's natural unit. */
  readonly unit?: 'mm' | 'deg';
  /** Optional absolute target value (overrides `delta` when provided). */
  readonly value?: number;
}

export interface InverseEditOptions {
  /** Optional pre-evaluated bodies to avoid re-evaluating during direct fallback signature capture. */
  readonly bodies?: readonly BodyResult[];
  /** Optional pre-evaluated kernel snapshot for direct fallback resolution. */
  readonly snapshot?: CadPartSnapshot;
  /**
   * When true, includes a Direct Offset (`+1` node) alternate alongside a Class 1 parametric inverse,
   * promoting the result to Class 2 (`MULTI_CANDIDATE_INTENT`) so Studio can offer a HUD toggle chip.
   */
  readonly includeDirectAlternative?: boolean;
}

export interface InverseEditCandidate {
  readonly id: string;
  readonly kind: 'parametric' | 'direct-offset';
  /** i18n message key for Studio HUD toggle chips and command labels. */
  readonly labelKey: string;
  /** Human-readable English fallback label. */
  readonly label: string;
  /** Interpolation values for `labelKey`. */
  readonly labelParams?: Readonly<Record<string, string | number>>;
  /** Resulting immutable `StudioDoc` if this candidate is applied. */
  readonly doc: StudioDoc;
  /** Delta in `doc.nodes.length` (`0` for parametric inverse, `+1` for direct offset). */
  readonly nodeCountDelta: number;
  /** Feature node index mutated in place (`parametric`) or appended (`direct-offset`). */
  readonly targetNodeIndex: number;
  /** Stable feature ID (`n<k>`) of `targetNodeIndex`. */
  readonly targetFeatureId: string;
  /** Parameter/field key modified (e.g. `'height'`, `'max.x'`, `'points[1,2]'`, `'radius'`, `'angle'`, `'distance'`). */
  readonly parameterKey: string;
  readonly unit: 'mm' | 'deg';
  readonly previousValue?: number;
  readonly nextValue?: number;
}

export interface InverseEditResolution {
  readonly classification: InverseEditClass;
  readonly primary: InverseEditCandidate;
  readonly candidates: readonly InverseEditCandidate[];
  readonly doc: StudioDoc;
  readonly nodeCountDelta: number;
  readonly reason: string;
  readonly reasonKey: string;
}

const EPS = 1e-9;

function round9(x: number): number {
  const r = Math.round(x * 1e9) / 1e9;
  return Object.is(r, -0) ? 0 : r;
}

function normalizeDelta(input: InverseEditDelta | number): InverseEditDelta {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw refusal('VALUE', 'InverseEditResolver: delta must be a finite number.');
    return { delta: input };
  }
  if (!input || typeof input !== 'object') {
    throw refusal('VALUE', 'InverseEditResolver: delta must be a finite number or InverseEditDelta object.');
  }
  if (input.value !== undefined) {
    if (typeof input.value !== 'number' || !Number.isFinite(input.value)) {
      throw refusal('VALUE', 'InverseEditResolver: absolute value must be a finite number.');
    }
    return input;
  }
  if (typeof input.delta !== 'number' || !Number.isFinite(input.delta)) {
    throw refusal('VALUE', 'InverseEditResolver: delta must be a finite number.');
  }
  return input;
}

/** Outward-normal sign for rectangle `side0..3` edges in 2D sketch coordinates (`min.y`, `max.x`, `max.y`, `min.x`). */
const RECT_SIDE_OUTWARD_SIGN: Readonly<Record<string, -1 | 1>> = Object.freeze({
  'min.y': -1,
  'max.x': 1,
  'max.y': 1,
  'min.x': -1,
});

function countSketchConsumers(doc: StudioDoc, sketchIndex: number): number {
  let count = 0;
  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i] as ModelNode & Record<string, unknown>;
    if (n.suppressed) continue;
    if (typeof n.sketch === 'number' && n.sketch === sketchIndex) {
      count++;
      continue;
    }
    if (n.kind === 'loft' && Array.isArray(n.sections)) {
      if (n.sections.some(s => typeof s.sketch === 'number' && s.sketch === sketchIndex)) count++;
    }
  }
  return count;
}

function numericCoord(d: Dim, params: Readonly<Record<string, number>>): number | null {
  if (typeof d === 'number') return Number.isFinite(d) ? d : null;
  // Expression-driven polygon vertex cannot be inverted to a single vertex coordinate safely.
  if (d && typeof d === 'object' && 'expr' in d) return null;
  if (d && typeof d === 'object' && 'parameter' in d) {
    // Parameter-bound polygon vertex: only invert if literal so we don't silently clobber parameter links.
    const val = dimNumber(d, params);
    return Number.isFinite(val) ? null : null;
  }
  return null;
}

function parseFaceSource(doc: StudioDoc, rawFace: string): {
  readonly face: string;
  readonly featureId: string;
  readonly nodeIndex: number;
  readonly tag: string;
} | null {
  const clean = baseFaceName(rawFace);
  // Compound/merged display faces (e.g. "n1.top+n2.top") span multiple source faces and cannot be parsed as a single tag (#3621).
  if (clean.includes('+')) return null;
  const dot = clean.indexOf('.');
  if (dot <= 0) return null;
  const id = clean.slice(0, dot);
  const tag = clean.slice(dot + 1);
  const nodeIndex = nodeIndexOf(doc.nodes, id);
  if (nodeIndex < 0) return null;
  return { face: clean, featureId: id, nodeIndex, tag };
}

function orient2D(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment2D(a: readonly [number, number], b: readonly [number, number], p: readonly [number, number]): boolean {
  return (
    p[0] >= Math.min(a[0], b[0]) - 1e-9
    && p[0] <= Math.max(a[0], b[0]) + 1e-9
    && p[1] >= Math.min(a[1], b[1]) - 1e-9
    && p[1] <= Math.max(a[1], b[1]) + 1e-9
  );
}

function segmentsIntersect2D(
  a0: readonly [number, number],
  a1: readonly [number, number],
  b0: readonly [number, number],
  b1: readonly [number, number],
): boolean {
  const o1 = orient2D(a0, a1, b0);
  const o2 = orient2D(a0, a1, b1);
  const o3 = orient2D(b0, b1, a0);
  const o4 = orient2D(b0, b1, a1);
  if (((o1 > 1e-9 && o2 < -1e-9) || (o1 < -1e-9 && o2 > 1e-9))
    && ((o3 > 1e-9 && o4 < -1e-9) || (o3 < -1e-9 && o4 > 1e-9))) {
    return true;
  }
  if (Math.abs(o1) <= 1e-9 && onSegment2D(a0, a1, b0)) return true;
  if (Math.abs(o2) <= 1e-9 && onSegment2D(a0, a1, b1)) return true;
  if (Math.abs(o3) <= 1e-9 && onSegment2D(b0, b1, a0)) return true;
  if (Math.abs(o4) <= 1e-9 && onSegment2D(b0, b1, a1)) return true;
  return false;
}

function hasPolygonSelfIntersection(pts: readonly (readonly [number, number])[]): boolean {
  const m = pts.length;
  for (let i = 0; i < m; i++) {
    const a0 = pts[i];
    const a1 = pts[(i + 1) % m];
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue; // adjacent wrap-around pair shares vertex 0
      const b0 = pts[j];
      const b1 = pts[(j + 1) % m];
      if (segmentsIntersect2D(a0, a1, b0, b1)) return true;
    }
  }
  return false;
}

function solvePolygonSideShift(
  doc: StudioDoc,
  sketchIndex: number,
  sideIndex: number,
  deltaSpec: InverseEditDelta,
): InverseEditCandidate | null {
  const sketch = doc.nodes[sketchIndex] as SketchNode | undefined;
  if (!sketch || sketch.kind !== 'sketch' || sketch.profile !== 'polygon' || sketch.closed === false) return null;
  const rawPoints = sketch.points;
  const m = rawPoints.length;
  if (m < 3 || sideIndex < 0 || sideIndex >= m) return null;

  const params = doc.parameters ?? {};
  const pts: [number, number][] = [];
  for (let i = 0; i < m; i++) {
    const x = numericCoord(rawPoints[i][0], params);
    const y = numericCoord(rawPoints[i][1], params);
    if (x === null || y === null) return null;
    pts.push([x, y]);
  }

  // Signed 2D area determines polygon winding (CCW > 0, CW < 0).
  let twiceArea = 0;
  for (let i = 0; i < m; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % m];
    twiceArea += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(twiceArea) <= EPS) return null;
  const ccw = twiceArea > 0;

  const i0 = sideIndex;
  const i1 = (sideIndex + 1) % m;
  const dx = pts[i1][0] - pts[i0][0];
  const dy = pts[i1][1] - pts[i0][1];
  const edgeLen = Math.hypot(dx, dy);
  if (edgeLen <= EPS) return null;

  // Outward unit normal in 2D sketch plane: for CCW edge (dx, dy), right-hand normal is (dy, -dx)/L.
  const nx = (ccw ? dy : -dy) / edgeLen;
  const ny = (ccw ? -dx : dx) / edgeLen;
  // Polygon edge normal shift requires a finite signed `delta` (absolute `value` has no unique coordinate target) (#3621).
  if (deltaSpec.value !== undefined || typeof deltaSpec.delta !== 'number' || !Number.isFinite(deltaSpec.delta)) {
    return null;
  }
  const shift = deltaSpec.delta;

  const nextPts = pts.map(([x, y]): [number, number] => [x, y]);
  const p0x = round9(nextPts[i0][0] + nx * shift);
  const p0y = round9(nextPts[i0][1] + ny * shift);
  const p1x = round9(nextPts[i1][0] + nx * shift);
  const p1y = round9(nextPts[i1][1] + ny * shift);
  if (!Number.isFinite(p0x) || !Number.isFinite(p0y) || !Number.isFinite(p1x) || !Number.isFinite(p1y)) {
    return null;
  }
  nextPts[i0] = [p0x, p0y];
  nextPts[i1] = [p1x, p1y];

  // Validate post-shift polygon keeps same winding and positive non-degenerate area & edge lengths.
  let nextTwiceArea = 0;
  for (let i = 0; i < m; i++) {
    const a = nextPts[i];
    const b = nextPts[(i + 1) % m];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-6) return null;
    nextTwiceArea += a[0] * b[1] - b[0] * a[1];
  }
  if ((ccw && nextTwiceArea <= 1e-6) || (!ccw && nextTwiceArea >= -1e-6)) return null;
  // Reject non-adjacent edge crossings (self-intersecting hourglass/bow-tie polygon) (#3621).
  if (hasPolygonSelfIntersection(nextPts)) return null;

  const updatedSketch = {
    ...sketch,
    points: nextPts as [Dim, Dim][],
  } as ModelNode;
  const nextDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, idx) => (idx === sketchIndex ? updatedSketch : n)),
  };
  const fid = featureId(doc.nodes, sketchIndex);
  return {
    id: `parametric:sketch-polygon-edge:${fid}:side${sideIndex}`,
    kind: 'parametric',
    labelKey: 'directEdit.inverse.polygonSideShift',
    label: `Shift polygon edge ${sideIndex} in sketch ${fid}`,
    labelParams: { featureId: fid, edgeIndex: sideIndex },
    doc: nextDoc,
    nodeCountDelta: 0,
    targetNodeIndex: sketchIndex,
    targetFeatureId: fid,
    parameterKey: `points[${i0},${i1}]`,
    unit: 'mm',
    previousValue: 0,
    nextValue: round9(shift),
  };
}

function solveSweepCurveWall(
  doc: StudioDoc,
  sweepNodeIndex: number,
  tag: string,
  deltaSpec: InverseEditDelta,
): InverseEditCandidate | null {
  const sweepNode = doc.nodes[sweepNodeIndex];
  if (!sweepNode || sweepNode.kind !== 'sweep-curve') return null;
  // Ignore start/end caps; wall inverse targets the swept lateral wall.
  if (tag === 'start' || tag === 'end' || tag === 'cap0' || tag === 'cap1' || tag === 'bottom' || tag === 'top') {
    return null;
  }
  const sketchIndex = sweepNode.sketch;
  const sketch = doc.nodes[sketchIndex] as SketchNode | undefined;
  if (!sketch || sketch.kind !== 'sketch') return null;
  const fid = featureId(doc.nodes, sketchIndex);

  if (sketch.profile === 'circle') {
    const edit = deltaSpec.value !== undefined ? { value: deltaSpec.value } : { delta: deltaSpec.delta };
    if ('delta' in edit && (typeof edit.delta !== 'number' || !Number.isFinite(edit.delta))) return null;
    if ('value' in edit && (typeof edit.value !== 'number' || !Number.isFinite(edit.value))) return null;
    const edited = applyInstant3dEdit(doc, { nodeIndex: sketchIndex, path: ['radius'] }, edit);
    if (!Number.isFinite(edited.next) || !(edited.next > 1e-6)) return null;
    return {
      id: `parametric:sweep-curve-radius:${fid}`,
      kind: 'parametric',
      labelKey: 'directEdit.inverse.sweepPipeRadius',
      label: `Edit swept pipe section radius in ${fid}`,
      labelParams: { featureId: fid, radius: round9(edited.next), diameter: round9(edited.next * 2) },
      doc: edited.doc,
      nodeCountDelta: 0,
      targetNodeIndex: sketchIndex,
      targetFeatureId: fid,
      parameterKey: 'radius',
      unit: 'mm',
      previousValue: round9(edited.previous),
      nextValue: round9(edited.next),
    };
  }

  if (sketch.profile === 'rectangle') {
    const sideMatch = /^(?:side|wall)(\d+)$/.exec(tag);
    if (sideMatch) {
      const k = Number(sideMatch[1]);
      const sideSpecs = [
        { path: ['min', 1] as const, key: 'min.y', sign: -1 as const },
        { path: ['max', 0] as const, key: 'max.x', sign: 1 as const },
        { path: ['max', 1] as const, key: 'max.y', sign: 1 as const },
        { path: ['min', 0] as const, key: 'min.x', sign: -1 as const },
      ];
      if (k >= 0 && k < 4) {
        const s = sideSpecs[k];
        const edit = deltaSpec.value !== undefined
          ? { value: deltaSpec.value }
          : { delta: s.sign * deltaSpec.delta };
        if ('delta' in edit && (typeof edit.delta !== 'number' || !Number.isFinite(edit.delta))) return null;
        if ('value' in edit && (typeof edit.value !== 'number' || !Number.isFinite(edit.value))) return null;
        const edited = applyInstant3dEdit(doc, { nodeIndex: sketchIndex, path: s.path }, edit);
        if (!Number.isFinite(edited.next)) return null;
        const updatedSketch = edited.doc.nodes[sketchIndex] as Extract<SketchNode, { profile: 'rectangle' }>;
        const minX = dimNumber(updatedSketch.min[0], edited.doc.parameters ?? {});
        const maxX = dimNumber(updatedSketch.max[0], edited.doc.parameters ?? {});
        const minY = dimNumber(updatedSketch.min[1], edited.doc.parameters ?? {});
        const maxY = dimNumber(updatedSketch.max[1], edited.doc.parameters ?? {});
        if (!(maxX > minX + 1e-6 && maxY > minY + 1e-6)) return null;
        return {
          id: `parametric:sweep-curve-rect-side:${fid}:${s.key}`,
          kind: 'parametric',
          labelKey: 'directEdit.inverse.sweepSectionWidth',
          label: `Edit swept section ${s.key} in ${fid}`,
          labelParams: { featureId: fid, key: s.key },
          doc: edited.doc,
          nodeCountDelta: 0,
          targetNodeIndex: sketchIndex,
          targetFeatureId: fid,
          parameterKey: s.key,
          unit: 'mm',
          previousValue: round9(edited.previous),
          nextValue: round9(edited.next),
        };
      }
    }

    // Symmetric duct width/height expansion around its section bounds when wall tag is generic (#3621 finite guard).
    const params = doc.parameters ?? {};
    const minX = numericCoord(sketch.min[0], params);
    const minY = numericCoord(sketch.min[1], params);
    const maxX = numericCoord(sketch.max[0], params);
    const maxY = numericCoord(sketch.max[1], params);
    if (minX === null || minY === null || maxX === null || maxY === null) return null;
    const d = deltaSpec.value !== undefined
      ? 0.5 * (deltaSpec.value - (maxX - minX))
      : deltaSpec.delta;
    if (typeof d !== 'number' || !Number.isFinite(d)) return null;
    const nMinX = round9(minX - d);
    const nMinY = round9(minY - d);
    const nMaxX = round9(maxX + d);
    const nMaxY = round9(maxY + d);
    if (
      !Number.isFinite(nMinX) || !Number.isFinite(nMinY)
      || !Number.isFinite(nMaxX) || !Number.isFinite(nMaxY)
      || !(nMaxX > nMinX + 1e-6 && nMaxY > nMinY + 1e-6)
    ) {
      return null;
    }
    const updatedSketch = { ...sketch, min: [nMinX, nMinY] as [Dim, Dim], max: [nMaxX, nMaxY] as [Dim, Dim] } as ModelNode;
    const nextDoc: StudioDoc = {
      ...doc,
      nodes: doc.nodes.map((n, idx) => (idx === sketchIndex ? updatedSketch : n)),
    };
    return {
      id: `parametric:sweep-curve-rect-width:${fid}`,
      kind: 'parametric',
      labelKey: 'directEdit.inverse.sweepSectionWidth',
      label: `Edit swept section width in ${fid}`,
      labelParams: { featureId: fid, width: round9(nMaxX - nMinX) },
      doc: nextDoc,
      nodeCountDelta: 0,
      targetNodeIndex: sketchIndex,
      targetFeatureId: fid,
      parameterKey: 'width',
      unit: 'mm',
      previousValue: round9(maxX - minX),
      nextValue: round9(nMaxX - nMinX),
    };
  }

  if (sketch.profile === 'polygon') {
    const sideMatch = /^(?:side|wall)(\d+)$/.exec(tag);
    if (sideMatch) {
      return solvePolygonSideShift(doc, sketchIndex, Number(sideMatch[1]), deltaSpec);
    }
  }

  return null;
}

function labelMetaForParam(p: Instant3dParameter): { readonly labelKey: string; readonly label: string } {
  switch (p.role) {
    case 'extrude-height':
    case 'extrude-bottom':
      return { labelKey: 'directEdit.inverse.extrudeHeight', label: `Edit extrude height (${p.featureId})` };
    case 'sketch-rectangle-edge':
      return { labelKey: 'directEdit.inverse.sketchRectEdge', label: `Edit rectangle edge ${p.key} (${p.featureId})` };
    case 'sketch-circle-radius':
      return { labelKey: 'directEdit.inverse.sketchCircleRadius', label: `Edit circle radius (${p.featureId})` };
    case 'hole-radius':
      return { labelKey: 'directEdit.inverse.holeRadius', label: `Edit hole radius (${p.featureId})` };
    case 'hole-depth':
      return { labelKey: 'directEdit.inverse.holeDepth', label: `Edit hole depth (${p.featureId})` };
    case 'fillet-radius':
    case 'direct-edge-fillet-radius':
      return { labelKey: 'directEdit.inverse.filletRadius', label: `Edit fillet radius (${p.featureId})` };
    case 'chamfer-distance':
    case 'direct-edge-chamfer-distance':
      return { labelKey: 'directEdit.inverse.chamferDistance', label: `Edit chamfer distance (${p.featureId})` };
    case 'revolve-angle':
      return { labelKey: 'directEdit.inverse.revolveAngle', label: `Edit revolve angle (${p.featureId})` };
    case 'shell-thickness':
      return { labelKey: 'directEdit.inverse.shellThickness', label: `Edit shell thickness (${p.featureId})` };
    default:
      return { labelKey: 'directEdit.inverse.parametricFeature', label: `Edit ${p.label} (${p.featureId})` };
  }
}

function buildDirectOffsetCandidate(
  doc: StudioDoc,
  target: InverseEditTarget,
  deltaSpec: InverseEditDelta,
  options: InverseEditOptions,
  isFallback: boolean,
): InverseEditCandidate | null {
  if (!target.face) return null;
  const dist = deltaSpec.delta;
  if (typeof dist !== 'number' || !Number.isFinite(dist) || Math.abs(dist) <= 1e-12) return null;
  try {
    const moved = directMoveFace(doc, {
      faces: [target.face],
      distance: dist,
      body: target.body,
      bodies: options.bodies,
      snapshot: options.snapshot,
    });
    // Guard fallback candidates on sweep-curve caps (or other non-offsettable faces): never emit a Class 3 doc that fails evaluation (#3621).
    if (isFallback) {
      const parsedFace = parseFaceSource(doc, target.face);
      const ownerKind = parsedFace ? doc.nodes[parsedFace.nodeIndex]?.kind : undefined;
      if (ownerKind === 'sweep-curve') {
        const verify = evaluateDoc(moved.doc, 0, 8, false);
        if (!verify.ok || verify.bodies.length === 0) return null;
      }
    }
    const fid = featureId(moved.doc.nodes, moved.nodeIndex);
    return {
      id: `direct-offset:${target.face}`,
      kind: 'direct-offset',
      labelKey: isFallback
        ? 'directEdit.inverse.directOffsetFallback'
        : 'directEdit.inverse.directOffsetFace',
      label: isFallback
        ? `Offset face ${target.face} (+1 feature)`
        : `Offset face directly instead (+1 feature)`,
      labelParams: { face: target.face, distance: round9(dist), featureId: fid },
      doc: moved.doc,
      nodeCountDelta: moved.doc.nodes.length - doc.nodes.length,
      targetNodeIndex: moved.nodeIndex,
      targetFeatureId: fid,
      parameterKey: 'distance',
      unit: 'mm',
      previousValue: 0,
      nextValue: round9(dist),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves a direct 3D face/wall/edge manipulation delta into an upstream parametric inverse
 * (`EXACT_PARAMETRIC_INVERSE`, `+0` history bloat), a dual-intent proposal (`MULTI_CANDIDATE_INTENT`),
 * or a safe direct delta node (`DIRECT_DELTA_FALLBACK`, `+1` node).
 */
export function resolveDirectEditInverse(
  doc: StudioDoc,
  target: InverseEditTarget,
  deltaInput: InverseEditDelta | number,
  options: InverseEditOptions = {},
): InverseEditResolution {
  const deltaSpec = normalizeDelta(deltaInput);
  const rawNames = target.edge !== undefined ? edgeFaceNames(target.edge) : target.face !== undefined ? [target.face] : [];
  if (!rawNames.length) {
    throw refusal('BAD_REFERENCE', 'resolveDirectEditInverse: specify a target face or edge name.');
  }

  let primary: InverseEditCandidate | null = null;
  let sharedSketchDetected = false;
  let multiFeatureEdge = false;
  let parametricFailureReason: string | undefined;

  // 0. Guard (#5278): if the target body is at or downstream of a `split` feature, NEVER mutate
  //    upstream sketch/extrude parameters (which would corrupt the pre-split geometry and sibling body);
  //    route directly to Class 3 downstream `offset-face`.
  const isSplitDerivedBody = (ref: BodyRef | undefined): boolean => {
    if (!ref) return false;
    if (ref.side === 'negative' || ref.side === 'positive') return true;
    let idx = ref.node;
    const seen = new Set<number>();
    while (idx >= 0 && idx < doc.nodes.length && !seen.has(idx)) {
      seen.add(idx);
      const cur = doc.nodes[idx];
      if (!cur) break;
      if (cur.kind === 'split') return true;
      if (cur.kind === 'split-line' || cur.kind === 'split-face') {
        const targetBase = target.face ? baseFaceName(target.face) : undefined;
        const splitFaces = 'faces' in cur && Array.isArray(cur.faces)
          ? cur.faces
          : 'face' in cur && typeof cur.face === 'string'
            ? [cur.face]
            : [];
        if (!targetBase || splitFaces.length === 0 || splitFaces.some(f => baseFaceName(String(f)) === targetBase)) {
          return true;
        }
      }
      if ('parent' in cur && cur.parent && typeof cur.parent === 'object' && 'node' in cur.parent) {
        if (cur.parent.side === 'negative' || cur.parent.side === 'positive') return true;
        idx = cur.parent.node;
      } else {
        break;
      }
    }
    return false;
  };
  const splitDerived = isSplitDerivedBody(target.body);
  if (splitDerived) {
    parametricFailureReason = 'Target body is downstream of a Split feature; apply a downstream direct Offset Face so only the selected split body is modified.';
  }

  // 1. Check custom high-coverage inverse cases first (polygon side shift & sweep-curve wall).
  if (!splitDerived && target.face) {
    const parsed = parseFaceSource(doc, target.face);
    if (parsed) {
      const node = doc.nodes[parsed.nodeIndex];
      if (node?.kind === 'extrude') {
        const sideMatch = /^side(\d+)$/.exec(parsed.tag);
        if (sideMatch) {
          const sketchNode = doc.nodes[node.sketch];
          if (sketchNode?.kind === 'sketch' && sketchNode.profile === 'polygon') {
            const solved = solvePolygonSideShift(doc, node.sketch, Number(sideMatch[1]), deltaSpec);
            if (solved) {
              primary = solved;
              sharedSketchDetected = countSketchConsumers(doc, node.sketch) > 1;
            } else {
              parametricFailureReason = deltaSpec.value !== undefined
                ? `Polygon sketch ${featureId(doc.nodes, node.sketch)} side ${sideMatch[1]} normal shift requires a finite signed delta (absolute value is not supported).`
                : `Polygon sketch ${featureId(doc.nodes, node.sketch)} side ${sideMatch[1]} could not be shifted without degeneracy or expression conflict.`;
            }
          }
        }
      } else if (node?.kind === 'sweep-curve') {
        const solved = solveSweepCurveWall(doc, parsed.nodeIndex, parsed.tag, deltaSpec);
        if (solved) {
          primary = solved;
          sharedSketchDetected = countSketchConsumers(doc, node.sketch) > 1;
        } else {
          parametricFailureReason = `Sweep-curve ${parsed.featureId} wall "${parsed.tag}" has no direct parametric section inverse.`;
        }
      }
    }
  }

  // 2. Otherwise consult Instant3D entity provenance (extrude height/bottom, rect min/max, circle radius,
  //    hole radius/depth, fillet radius, chamfer distance, revolve angle, shell thickness, bound parameters).
  if (!splitDerived && !primary) {
    const isCompoundFace = Boolean(target.face && baseFaceName(target.face).includes('+'));
    const prov = isCompoundFace
      ? { parameters: [] as Instant3dParameter[], reason: `Compound merged face "${target.face}" spans multiple source faces; use direct offset.` }
      : resolveEntityProvenance(doc, target.edge ? { edge: target.edge } : { face: target.face });
    const isRevolveAngleCapTag = (tag: string): boolean =>
      tag === 'start' || tag === 'end' || tag === 'cap0' || tag === 'cap1';
    const isValidParamForTarget = (p: Instant3dParameter): boolean => {
      if (!p.editable) return false;
      // Only angular end-caps (start/end) of a revolve map to `revolve.angle`; radial side walls must never twist revolve angle (#3621).
      if (p.role === 'revolve-angle') {
        if (target.face) {
          const parsed = parseFaceSource(doc, target.face);
          return parsed !== null && isRevolveAngleCapTag(parsed.tag);
        }
        if (target.edge) {
          return edgeFaceNames(target.edge).some(fn => {
            const parsed = parseFaceSource(doc, fn);
            return parsed !== null && parsed.nodeIndex === p.nodeIndex && isRevolveAngleCapTag(parsed.tag);
          });
        }
        return false;
      }
      return true;
    };
    const editableParams = prov.parameters.filter(isValidParamForTarget);
    if (target.edge && editableParams.length >= 2) {
      const distinctNodes = new Set(editableParams.map(p => p.nodeIndex));
      multiFeatureEdge = distinctNodes.size >= 2;
    }

    // Choose best matching parameter (e.g. blind hole bottom cap -> hole-depth; wall -> hole-radius).
    let chosen: Instant3dParameter | undefined = editableParams[0];
    if (target.face && editableParams.length > 1) {
      const parsed = parseFaceSource(doc, target.face);
      if (parsed?.tag === 'bottom') {
        chosen = editableParams.find(p => p.role === 'hole-depth') ?? chosen;
      }
    }
    if (!chosen && !parametricFailureReason && prov.parameters.some(p => p.role === 'revolve-angle')) {
      parametricFailureReason = `Revolve radial/non-cap entity "${target.face ?? target.edge}" does not map to revolve.angle.`;
    }

    if (chosen) {
      try {
        // Compute signed parameter edit respecting outward normal direction on rectangle edges.
        let editPayload: { value: number } | { delta: number };
        if (deltaSpec.value !== undefined) {
          editPayload = { value: deltaSpec.value };
        } else if (chosen.role === 'sketch-rectangle-edge') {
          const sign = RECT_SIDE_OUTWARD_SIGN[chosen.key] ?? 1;
          editPayload = { delta: sign * deltaSpec.delta };
        } else {
          editPayload = { delta: deltaSpec.delta };
        }

        const edited = applyInstant3dEdit(doc, chosen, editPayload);

        // Domain validity guards: finite output, rectangle min < max, revolve 0 < angle <= 360.
        let valid = Number.isFinite(edited.next);
        if (chosen.role === 'sketch-rectangle-edge') {
          const sk = edited.doc.nodes[chosen.nodeIndex] as Extract<SketchNode, { profile: 'rectangle' }>;
          const minX = dimNumber(sk.min[0], edited.doc.parameters ?? {});
          const maxX = dimNumber(sk.max[0], edited.doc.parameters ?? {});
          const minY = dimNumber(sk.min[1], edited.doc.parameters ?? {});
          const maxY = dimNumber(sk.max[1], edited.doc.parameters ?? {});
          if (!(maxX > minX + 1e-6 && maxY > minY + 1e-6)) valid = false;
        } else if (chosen.role === 'revolve-angle') {
          if (!(edited.next > 1e-6 && edited.next <= 360 + 1e-9)) valid = false;
        }

        if (valid) {
          const meta = labelMetaForParam(chosen);
          if (chosen.nodeKind === 'sketch') {
            sharedSketchDetected = countSketchConsumers(doc, chosen.nodeIndex) > 1;
          }
          primary = {
            id: `parametric:${chosen.role}:${chosen.featureId}:${chosen.key}`,
            kind: 'parametric',
            labelKey: meta.labelKey,
            label: meta.label,
            labelParams: {
              featureId: chosen.featureId,
              key: chosen.key,
              value: round9(edited.next),
              ...(edited.parameterName ? { parameterName: edited.parameterName } : {}),
            },
            doc: edited.doc,
            nodeCountDelta: edited.doc.nodes.length - doc.nodes.length,
            targetNodeIndex: chosen.nodeIndex,
            targetFeatureId: chosen.featureId,
            parameterKey: edited.parameterName ? `parameters.${edited.parameterName}` : chosen.key,
            unit: chosen.unit,
            previousValue: round9(edited.previous),
            nextValue: round9(edited.next),
          };
        } else {
          parametricFailureReason = `Parametric inverse for ${chosen.label} produced an out-of-bounds value (${round9(edited.next)} ${chosen.unit}).`;
        }
      } catch (err) {
        parametricFailureReason = err instanceof Error ? err.message : String(err);
      }
    } else if (!parametricFailureReason) {
      parametricFailureReason = prov.reason ?? 'No editable upstream parametric feature owns this entity.';
    }
  }

  // 3. Emit Class 1 or Class 2 when an exact parametric inverse succeeded.
  if (primary) {
    const wantsAlternative = Boolean(options.includeDirectAlternative || sharedSketchDetected || multiFeatureEdge);
    if (wantsAlternative) {
      const alt = buildDirectOffsetCandidate(doc, target, deltaSpec, options, false);
      if (alt) {
        const reasonKey = sharedSketchDetected
          ? 'directEdit.inverse.reason.sharedSketch'
          : multiFeatureEdge
            ? 'directEdit.inverse.reason.multiFeatureEdge'
            : 'directEdit.inverse.reason.dualIntent';
        const reason = sharedSketchDetected
          ? `Upstream sketch ${primary.targetFeatureId} is shared by multiple features; choose parametric update (+0 nodes) or direct offset (+1 node).`
          : multiFeatureEdge
            ? 'Edge touches multiple editable features; choose parametric update or direct offset.'
            : 'Both parametric inverse (+0 nodes) and direct offset (+1 node) are available.';
        return {
          classification: 'MULTI_CANDIDATE_INTENT',
          primary,
          candidates: Object.freeze([primary, alt]),
          doc: primary.doc,
          nodeCountDelta: primary.nodeCountDelta,
          reason,
          reasonKey,
        };
      }
    }

    return {
      classification: 'EXACT_PARAMETRIC_INVERSE',
      primary,
      candidates: Object.freeze([primary]),
      doc: primary.doc,
      nodeCountDelta: 0,
      reason: `Solved exact parametric inverse on ${primary.targetFeatureId}.${primary.parameterKey} (+0 history nodes).`,
      reasonKey: 'directEdit.inverse.reason.exactParametric',
    };
  }

  // 4. Class 3 (`DIRECT_DELTA_FALLBACK`, +1 node): safe minimal `offset-face` / `transform-face`.
  const fallback = buildDirectOffsetCandidate(doc, target, deltaSpec, options, true);
  if (!fallback) {
    throw refusal(
      'BAD_REFERENCE',
      parametricFailureReason ?? `Could not solve parametric inverse or direct offset for "${target.face ?? target.edge}".`,
    );
  }
  return {
    classification: 'DIRECT_DELTA_FALLBACK',
    primary: fallback,
    candidates: Object.freeze([fallback]),
    doc: fallback.doc,
    nodeCountDelta: fallback.nodeCountDelta,
    reason: parametricFailureReason ?? 'Target face has no unique parametric inverse; fell back to direct offset-face (+1 node).',
    reasonKey: 'directEdit.inverse.reason.directFallback',
  };
}

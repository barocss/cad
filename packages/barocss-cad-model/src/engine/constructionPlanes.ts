// Unified model-layer resolution, validation, and kernel lowering for all construction plane kinds
// (`plane-along-path`, `tangent-plane`, `plane-at-angle`, `three-point-plane`, `midplane`, `offset-plane`).
import {
  curveDomain,
  evaluateCurve,
  evaluateMidplane,
  evaluateOffsetPlane,
  evaluatePlaneAtAngle,
  evaluateTangentPlane,
  evaluateThreePointPlane,
  extractAxisLineFromEdge,
  extractCurvedSurfaceCarrier,
  extractPlanarSupport,
  resolveBrepEdgeByName,
  resolveBrepVertexById,
  type AxisLine,
  type Brep,
  type CadPartAxisSource,
  type CadPartFeature,
  type CadPartPlanarTarget,
  type CadPartPointSource,
  type PlanarSupport,
  type Point,
} from '@barocss/cad';
import { dimNumber, resolveDim } from '../doc/dim';
import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import {
  isConstructionPlaneNode,
  NODE_EXTRA_FIELDS,
  type BodyRef,
  type ConstructionPlaneNode,
  type Dim,
  type DocPlane,
  type MidplaneNode,
  type ModelNode,
  type OffsetPlaneNode,
  type PlanarFaceOrPlaneSource,
  type PlaneAxisSource,
  type PlanePointSource,
  type StudioDoc,
} from '../doc/types';
import {
  evaluatePlaneAlongPathNode,
  lowerPlaneAlongPathFeature,
  planeAlongPathNodeProblem,
  resolveBrepForBodyRef,
  skeletonPoint3d,
  skeletonSegmentLine3d,
  sketchPoint3d,
  sketchSegmentLine3d,
  type EvaluatedPlaneAlongPath,
} from './planeAlongPath';
import { refusal } from './refusal';
import { cross, type Vec3 } from './vec3';
import { isObj as record } from '../util/guards';

export type EvaluatedConstructionPlane =
  | (EvaluatedPlaneAlongPath & { readonly kind: 'plane-along-path' })
  | {
      readonly kind: 'tangent-plane' | 'plane-at-angle' | 'three-point-plane' | 'midplane' | 'offset-plane';
      readonly index: number;
      readonly id: string;
      readonly label: string;
      readonly plane: DocPlane;
      readonly yAxis: Vec3;
      readonly contactPoint?: Vec3;
      readonly axisLine?: { readonly origin: Vec3; readonly direction: Vec3 };
      readonly referencePoints?: readonly Vec3[];
      readonly angleRad?: number;
      readonly parallel?: boolean;
      readonly offsetMm?: number;
    };


const DEG_TO_RAD = Math.PI / 180;

const TANGENT_ALLOWED = new Set([
  'kind', 'name', 'source', 'angleDeg', 'elevationDeg', 'referencePoint', 'parallelPlane', 'flip', ...NODE_EXTRA_FIELDS,
]);
const ANGLE_ALLOWED = new Set([
  'kind', 'name', 'axis', 'angleDeg', 'referencePlane', 'flip', ...NODE_EXTRA_FIELDS,
]);
const THREE_POINT_ALLOWED = new Set([
  'kind', 'name', 'points', 'flip', ...NODE_EXTRA_FIELDS,
]);
const MIDPLANE_ALLOWED = new Set([
  'kind', 'name', 'a', 'b', 'alternate', 'flip', ...NODE_EXTRA_FIELDS,
]);
const OFFSET_PLANE_ALLOWED = new Set([
  'kind', 'name', 'source', 'offset', 'flip', ...NODE_EXTRA_FIELDS,
]);

function degToRad(value: unknown, parameters: Record<string, number>, role: string): number {
  const deg = resolveDim(value as Parameters<typeof resolveDim>[0], parameters);
  if (deg === null || !Number.isFinite(deg)) {
    throw refusal('BAD_VALUE', `${role}: angle must be finite.`);
  }
  return deg * DEG_TO_RAD;
}

function point3(p: readonly [Dim, Dim, Dim], parameters: Record<string, number>): Point {
  return [dimNumber(p[0], parameters), dimNumber(p[1], parameters), dimNumber(p[2], parameters)];
}

function resolvePointSourceValue(
  doc: StudioDoc,
  source: PlanePointSource,
  planeResolver: (planeIndex: number) => DocPlane,
  role: string,
  options?: {
    readonly prefixFeatures?: readonly CadPartFeature[];
    readonly brepsByFeatureId?: ReadonlyMap<string, Brep>;
  },
): Point {
  const params = doc.parameters ?? {};
  switch (source.kind) {
    case 'point':
      return point3(source.point, params);
    case 'sketch-point':
      return sketchPoint3d(doc, source.sketch, source.point, planeResolver);
    case 'skeleton-point':
      return skeletonPoint3d(doc, source.skeleton, source.point);
    case 'vertex': {
      const brep = resolveBrepForBodyRef(doc, source.parent, role, options);
      return resolveBrepVertexById(brep, source.vertex, role).point;
    }
    case 'edge-end': {
      const brep = resolveBrepForBodyRef(doc, source.parent, role, options);
      const edge = resolveBrepEdgeByName(brep, source.edge, role);
      const [t0, t1] = curveDomain(edge.curve);
      const t = source.end === 'end' ? t1 : source.end === 'mid' ? 0.5 * (t0 + t1) : t0;
      return evaluateCurve(edge.curve, t);
    }
  }
}

function resolvePlanarSourceValue(
  doc: StudioDoc,
  source: PlanarFaceOrPlaneSource,
  planeResolver: (planeIndex: number) => DocPlane,
  role: string,
  options?: {
    readonly prefixFeatures?: readonly CadPartFeature[];
    readonly brepsByFeatureId?: ReadonlyMap<string, Brep>;
  },
): PlanarSupport {
  if (source.kind === 'plane') {
    const { origin, normal, xAxis } = source.plane;
    return { origin: [...origin], normal: [...normal], xAxis: [...xAxis] };
  }
  if (source.kind === 'plane-ref') {
    const p = planeResolver(source.planeRef);
    return { origin: [...p.origin], normal: [...p.normal], xAxis: [...p.xAxis] };
  }
  const brep = resolveBrepForBodyRef(doc, source.parent, role, options);
  return extractPlanarSupport(brep, source.faces);
}

function resolveAxisSourceValue(
  doc: StudioDoc,
  source: PlaneAxisSource,
  planeResolver: (planeIndex: number) => DocPlane,
  role: string,
  options?: {
    readonly prefixFeatures?: readonly CadPartFeature[];
    readonly brepsByFeatureId?: ReadonlyMap<string, Brep>;
  },
): AxisLine {
  const params = doc.parameters ?? {};
  switch (source.kind) {
    case 'datum':
      return {
        origin: [0, 0, 0],
        direction: source.axis === 'x' ? [1, 0, 0] : source.axis === 'y' ? [0, 1, 0] : [0, 0, 1],
      };
    case 'line':
      return {
        origin: point3(source.origin, params),
        direction: point3(source.direction, params),
      };
    case 'sketch':
      return sketchSegmentLine3d(doc, source.sketch, source.segment, planeResolver);
    case 'skeleton':
      return skeletonSegmentLine3d(doc, source.skeleton, source.segment);
    case 'edge': {
      const brep = resolveBrepForBodyRef(doc, source.parent, role, options);
      return extractAxisLineFromEdge(resolveBrepEdgeByName(brep, source.edge, role));
    }
  }
}

function toDocPlane(frame: { readonly origin: Point; readonly normal: Point; readonly xAxis: Point }): DocPlane {
  return {
    origin: [frame.origin[0], frame.origin[1], frame.origin[2]],
    normal: [frame.normal[0], frame.normal[1], frame.normal[2]],
    xAxis: [frame.xAxis[0], frame.xAxis[1], frame.xAxis[2]],
  };
}

/** Evaluate any construction plane node (`plane-along-path`, `tangent-plane`, `plane-at-angle`, `three-point-plane`, `midplane`). */
export function evaluateConstructionPlaneNode(
  doc: StudioDoc,
  index: number,
  prefixFeatures?: readonly CadPartFeature[],
  brepsByFeatureId?: ReadonlyMap<string, Brep>,
  visitedPlanes?: Set<number>,
): EvaluatedConstructionPlane {
  const node = doc.nodes[index];
  if (!node || !isConstructionPlaneNode(node)) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${index} is not a construction plane node.`);
  }
  if (node.suppressed) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${index} is suppressed.`);
  }
  const visited = visitedPlanes ?? new Set<number>([index]);
  const resolvePlaneRef = (planeIndex: number): DocPlane => {
    if (visited.has(planeIndex)) throw refusal('BAD_REFERENCE', 'Construction plane: cyclic plane reference.');
    const nextVisited = new Set(visited);
    nextVisited.add(planeIndex);
    return evaluateConstructionPlaneNode(doc, planeIndex, prefixFeatures, brepsByFeatureId, nextVisited).plane;
  };

  if (node.kind === 'plane-along-path') {
    const res = evaluatePlaneAlongPathNode(
      doc,
      index,
      prefixFeatures,
      brepsByFeatureId,
      visited,
      (planeIndex, v) => {
        if (v.has(planeIndex)) throw refusal('BAD_REFERENCE', 'Construction plane: cyclic plane reference.');
        const nextV = new Set(v);
        nextV.add(planeIndex);
        return evaluateConstructionPlaneNode(doc, planeIndex, prefixFeatures, brepsByFeatureId, nextV).plane;
      },
    );
    return { kind: 'plane-along-path', ...res };
  }

  const id = featureId(doc.nodes, index);
  const label = featureLabel(node, index, doc.nodes);
  const params = doc.parameters ?? {};
  const opts = { prefixFeatures, brepsByFeatureId };

  if (node.kind === 'tangent-plane') {
    const brep = resolveBrepForBodyRef(doc, node.source.parent, 'Tangent plane', opts);
    const carrier = extractCurvedSurfaceCarrier(brep, node.source.faces);
    const angle = node.angleDeg !== undefined ? degToRad(node.angleDeg, params, 'Tangent plane') : undefined;
    const elevation = node.elevationDeg !== undefined ? degToRad(node.elevationDeg, params, 'Tangent plane') : undefined;
    const referencePoint = node.referencePoint
      ? resolvePointSourceValue(doc, node.referencePoint, resolvePlaneRef, 'Tangent plane', opts)
      : undefined;
    const parallelPlane = node.parallelPlane
      ? resolvePlanarSourceValue(doc, node.parallelPlane, resolvePlaneRef, 'Tangent plane', opts)
      : undefined;
    const evaluated = evaluateTangentPlane(carrier, {
      angle,
      elevation,
      referencePoint,
      parallelPlane,
      flip: node.flip === true,
    });
    const plane = toDocPlane(evaluated.plane);
    return {
      kind: 'tangent-plane',
      index,
      id,
      label,
      plane,
      yAxis: cross(plane.normal, plane.xAxis),
      contactPoint: [evaluated.contactPoint[0], evaluated.contactPoint[1], evaluated.contactPoint[2]],
      angleRad: evaluated.angle,
    };
  }

  if (node.kind === 'plane-at-angle') {
    const axis = resolveAxisSourceValue(doc, node.axis, resolvePlaneRef, 'Plane at angle', opts);
    const angle = degToRad(node.angleDeg, params, 'Plane at angle');
    const referencePlane = node.referencePlane
      ? resolvePlanarSourceValue(doc, node.referencePlane, resolvePlaneRef, 'Plane at angle', opts)
      : undefined;
    const evaluated = evaluatePlaneAtAngle({
      axis,
      angle,
      referencePlane,
      flip: node.flip === true,
    });
    const plane = toDocPlane(evaluated.plane);
    return {
      kind: 'plane-at-angle',
      index,
      id,
      label,
      plane,
      yAxis: cross(plane.normal, plane.xAxis),
      axisLine: {
        origin: [evaluated.axis.origin[0], evaluated.axis.origin[1], evaluated.axis.origin[2]],
        direction: [evaluated.axis.direction[0], evaluated.axis.direction[1], evaluated.axis.direction[2]],
      },
      angleRad: evaluated.angle,
    };
  }

  if (node.kind === 'three-point-plane') {
    const pts: [Point, Point, Point] = [
      resolvePointSourceValue(doc, node.points[0], resolvePlaneRef, 'Three-point plane', opts),
      resolvePointSourceValue(doc, node.points[1], resolvePlaneRef, 'Three-point plane', opts),
      resolvePointSourceValue(doc, node.points[2], resolvePlaneRef, 'Three-point plane', opts),
    ];
    const evaluated = evaluateThreePointPlane({
      points: pts,
      flip: node.flip === true,
    });
    const plane = toDocPlane(evaluated.plane);
    return {
      kind: 'three-point-plane',
      index,
      id,
      label,
      plane,
      yAxis: cross(plane.normal, plane.xAxis),
      referencePoints: evaluated.points.map(p => [p[0], p[1], p[2]] as Vec3),
    };
  }

  if (node.kind === 'offset-plane') {
    const source = resolvePlanarSourceValue(doc, node.source, resolvePlaneRef, 'Offset plane', opts);
    const offset = resolveDim(node.offset, params);
    if (offset === null || !Number.isFinite(offset)) {
      throw refusal('BAD_VALUE', 'Offset plane: offset must be finite.');
    }
    const evaluated = evaluateOffsetPlane({
      source,
      offset,
      flip: node.flip === true,
    });
    const plane = toDocPlane(evaluated.plane);
    return {
      kind: 'offset-plane',
      index,
      id,
      label,
      plane,
      yAxis: cross(plane.normal, plane.xAxis),
      offsetMm: evaluated.offset,
    };
  }

  // midplane
  const a = resolvePlanarSourceValue(doc, node.a, resolvePlaneRef, 'Midplane', opts);
  const b = resolvePlanarSourceValue(doc, node.b, resolvePlaneRef, 'Midplane', opts);
  const evaluated = evaluateMidplane({
    a,
    b,
    alternate: node.alternate === true,
    flip: node.flip === true,
  });
  const plane = toDocPlane(evaluated.plane);
  return {
    kind: 'midplane',
    index,
    id,
    label,
    plane,
    yAxis: cross(plane.normal, plane.xAxis),
    parallel: evaluated.parallel,
  };
}

/** Return active construction plane feature indices across all 5 construction plane modes. */
export function constructionPlaneIndices(nodes: readonly ModelNode[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node && isConstructionPlaneNode(node) && !node.suppressed) out.push(i);
  }
  return out;
}

/** Evaluate all active construction planes in a document. */
export function resolvedConstructionPlanes(
  doc: StudioDoc,
  brepsByFeatureId?: ReadonlyMap<string, Brep>,
): EvaluatedConstructionPlane[] {
  const out: EvaluatedConstructionPlane[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (!node || !isConstructionPlaneNode(node) || node.suppressed) continue;
    try {
      out.push(evaluateConstructionPlaneNode(doc, i, undefined, brepsByFeatureId));
    } catch {
      // Skip unresolved references until upstream solid/sketch exists.
    }
  }
  return out;
}

function bodyRefProblem(raw: unknown, label: string, maxIndex: number): string | null {
  if (!record(raw) || typeof raw.node !== 'number' || !Number.isInteger(raw.node) || raw.node < 0 || raw.node >= maxIndex) {
    return `${label}: invalid parent body reference.`;
  }
  if (typeof raw.side !== 'string' || !raw.side) {
    return `${label}: invalid parent body side.`;
  }
  return null;
}

function dim3Problem(raw: unknown, label: string, parameters: Record<string, number>): string | null {
  if (!Array.isArray(raw) || raw.length !== 3 || raw.some(c => resolveDim(c as Parameters<typeof resolveDim>[0], parameters) === null)) {
    return `${label}: expected [x, y, z] finite dimensions.`;
  }
  return null;
}

function planarSourceProblem(
  raw: unknown,
  label: string,
  nodeCount: number,
  allNodes: readonly unknown[] | undefined,
  parameters: Record<string, number>,
): string | null {
  if (!record(raw) || typeof raw.kind !== 'string') return `${label}: planar source object required.`;
  if (raw.kind === 'face') {
    const refErr = bodyRefProblem(raw.parent, label, nodeCount);
    if (refErr) return refErr;
    if (!Array.isArray(raw.faces) || raw.faces.length < 1 || raw.faces.some(f => typeof f !== 'string' || !f)) {
      return `${label}: faces must be a non-empty array of face names.`;
    }
    return null;
  }
  if (raw.kind === 'plane') {
    const p = raw.plane;
    if (!record(p) || dim3Problem(p.origin, `${label}.origin`, parameters) || dim3Problem(p.normal, `${label}.normal`, parameters) || dim3Problem(p.xAxis, `${label}.xAxis`, parameters)) {
      return `${label}: plane must define origin, normal, and xAxis.`;
    }
    return null;
  }
  if (raw.kind === 'plane-ref') {
    const idx = raw.planeRef;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= nodeCount) {
      return `${label}: planeRef must reference an earlier construction plane.`;
    }
    if (allNodes) {
      const t = allNodes[idx];
      if (!record(t) || !isConstructionPlaneNode(t as unknown as ModelNode)) {
        return `${label}: planeRef must reference a construction plane feature.`;
      }
    }
    return null;
  }
  return `${label}: unsupported planar source kind "${raw.kind}".`;
}

function pointSourceProblem(
  raw: unknown,
  label: string,
  nodeCount: number,
  allNodes: readonly unknown[] | undefined,
  parameters: Record<string, number>,
): string | null {
  if (!record(raw) || typeof raw.kind !== 'string') return `${label}: point source object required.`;
  if (raw.kind === 'point') return dim3Problem(raw.point, `${label}.point`, parameters);
  if (raw.kind === 'vertex') {
    const refErr = bodyRefProblem(raw.parent, label, nodeCount);
    if (refErr) return refErr;
    if (typeof raw.vertex !== 'string' || !raw.vertex) return `${label}: vertex id required.`;
    return null;
  }
  if (raw.kind === 'edge-end') {
    const refErr = bodyRefProblem(raw.parent, label, nodeCount);
    if (refErr) return refErr;
    if (typeof raw.edge !== 'string' || !raw.edge) return `${label}: edge name required.`;
    if (raw.end !== undefined && raw.end !== 'start' && raw.end !== 'end' && raw.end !== 'mid') {
      return `${label}: edge end must be start, end, or mid.`;
    }
    return null;
  }
  if (raw.kind === 'sketch-point') {
    if (typeof raw.sketch !== 'number' || !Number.isInteger(raw.sketch) || raw.sketch < 0 || raw.sketch >= nodeCount) {
      return `${label}: sketch index must reference an earlier feature.`;
    }
    const target = allNodes?.[raw.sketch];
    if (allNodes && (!record(target) || target.kind !== 'sketch')) {
      return `${label}: target feature must be a sketch.`;
    }
    if (typeof raw.point !== 'number' || !Number.isInteger(raw.point) || raw.point < 0) return `${label}: point index must be non-negative.`;
    return null;
  }
  if (raw.kind === 'skeleton-point') {
    if (typeof raw.skeleton !== 'number' || !Number.isInteger(raw.skeleton) || raw.skeleton < 0 || raw.skeleton >= nodeCount) {
      return `${label}: skeleton index must reference an earlier feature.`;
    }
    const target = allNodes?.[raw.skeleton];
    if (allNodes && (!record(target) || target.kind !== 'skeleton')) {
      return `${label}: target feature must be a skeleton.`;
    }
    if (typeof raw.point !== 'number' || !Number.isInteger(raw.point) || raw.point < 0) return `${label}: point index must be non-negative.`;
    return null;
  }
  return `${label}: unsupported point source kind "${raw.kind}".`;
}

function axisSourceProblem(
  raw: unknown,
  label: string,
  nodeCount: number,
  allNodes: readonly unknown[] | undefined,
  parameters: Record<string, number>,
): string | null {
  if (!record(raw) || typeof raw.kind !== 'string') return `${label}: axis source object required.`;
  if (raw.kind === 'datum') {
    return raw.axis === 'x' || raw.axis === 'y' || raw.axis === 'z' ? null : `${label}: datum axis must be x, y, or z.`;
  }
  if (raw.kind === 'edge') {
    const refErr = bodyRefProblem(raw.parent, label, nodeCount);
    if (refErr) return refErr;
    if (typeof raw.edge !== 'string' || !raw.edge) return `${label}: edge name required.`;
    return null;
  }
  if (raw.kind === 'sketch') {
    if (typeof raw.sketch !== 'number' || !Number.isInteger(raw.sketch) || raw.sketch < 0 || raw.sketch >= nodeCount) {
      return `${label}: sketch index must reference an earlier feature.`;
    }
    const target = allNodes?.[raw.sketch];
    if (allNodes && (!record(target) || target.kind !== 'sketch')) {
      return `${label}: target feature must be a sketch.`;
    }
    if (typeof raw.segment !== 'number' || !Number.isInteger(raw.segment) || raw.segment < 0) return `${label}: segment index must be non-negative.`;
    return null;
  }
  if (raw.kind === 'skeleton') {
    if (typeof raw.skeleton !== 'number' || !Number.isInteger(raw.skeleton) || raw.skeleton < 0 || raw.skeleton >= nodeCount) {
      return `${label}: skeleton index must reference an earlier feature.`;
    }
    const target = allNodes?.[raw.skeleton];
    if (allNodes && (!record(target) || target.kind !== 'skeleton')) {
      return `${label}: target feature must be a skeleton.`;
    }
    if (typeof raw.segment !== 'number' || !Number.isInteger(raw.segment) || raw.segment < 0) return `${label}: segment index must be non-negative.`;
    return null;
  }
  if (raw.kind === 'line') {
    return dim3Problem(raw.origin, `${label}.origin`, parameters) ?? dim3Problem(raw.direction, `${label}.direction`, parameters);
  }
  return `${label}: unsupported axis source kind "${raw.kind}".`;
}

/** Validate any construction plane node. */
export function constructionPlaneNodeProblem(
  raw: unknown,
  nodeCount: number,
  allNodes?: readonly unknown[],
  parameters: Record<string, number> = {},
): string | null {
  if (!record(raw) || typeof raw.kind !== 'string') return 'Construction plane: node object required.';
  if (raw.kind === 'plane-along-path') {
    return planeAlongPathNodeProblem(raw, nodeCount, allNodes ?? [], parameters);
  }
  if (raw.kind === 'tangent-plane') {
    for (const k of Object.keys(raw)) if (!TANGENT_ALLOWED.has(k)) return `Tangent plane: unknown field "${k}".`;
    if (raw.name !== undefined && typeof raw.name !== 'string') return 'Tangent plane: name must be a string.';
    if (raw.flip !== undefined && typeof raw.flip !== 'boolean') return 'Tangent plane: flip must be a boolean.';
    if (!record(raw.source)) return 'Tangent plane: source is required.';
    const srcErr = bodyRefProblem(raw.source.parent, 'Tangent plane source', nodeCount);
    if (srcErr) return srcErr;
    if (!Array.isArray(raw.source.faces) || raw.source.faces.length < 1 || raw.source.faces.some(f => typeof f !== 'string' || !f)) {
      return 'Tangent plane: source.faces must contain at least one face name.';
    }
    if (raw.angleDeg !== undefined && resolveDim(raw.angleDeg as Parameters<typeof resolveDim>[0], parameters) === null) {
      return 'Tangent plane: angleDeg must be finite.';
    }
    if (raw.elevationDeg !== undefined && resolveDim(raw.elevationDeg as Parameters<typeof resolveDim>[0], parameters) === null) {
      return 'Tangent plane: elevationDeg must be finite.';
    }
    const modeCount = [raw.referencePoint !== undefined, raw.parallelPlane !== undefined, raw.angleDeg !== undefined || raw.elevationDeg !== undefined].filter(Boolean).length;
    if (modeCount > 1) return 'Tangent plane: specify at most one of angleDeg, referencePoint, or parallelPlane.';
    if (raw.referencePoint !== undefined) {
      const ptErr = pointSourceProblem(raw.referencePoint, 'Tangent plane referencePoint', nodeCount, allNodes, parameters);
      if (ptErr) return ptErr;
    }
    if (raw.parallelPlane !== undefined) {
      const plErr = planarSourceProblem(raw.parallelPlane, 'Tangent plane parallelPlane', nodeCount, allNodes, parameters);
      if (plErr) return plErr;
    }
    return null;
  }
  if (raw.kind === 'plane-at-angle') {
    for (const k of Object.keys(raw)) if (!ANGLE_ALLOWED.has(k)) return `Plane at angle: unknown field "${k}".`;
    if (raw.name !== undefined && typeof raw.name !== 'string') return 'Plane at angle: name must be a string.';
    if (raw.flip !== undefined && typeof raw.flip !== 'boolean') return 'Plane at angle: flip must be a boolean.';
    const axErr = axisSourceProblem(raw.axis, 'Plane at angle axis', nodeCount, allNodes, parameters);
    if (axErr) return axErr;
    if (resolveDim(raw.angleDeg as Parameters<typeof resolveDim>[0], parameters) === null) {
      return 'Plane at angle: angleDeg must be finite.';
    }
    if (raw.referencePlane !== undefined) {
      const plErr = planarSourceProblem(raw.referencePlane, 'Plane at angle referencePlane', nodeCount, allNodes, parameters);
      if (plErr) return plErr;
    }
    return null;
  }
  if (raw.kind === 'three-point-plane') {
    for (const k of Object.keys(raw)) if (!THREE_POINT_ALLOWED.has(k)) return `Three-point plane: unknown field "${k}".`;
    if (raw.name !== undefined && typeof raw.name !== 'string') return 'Three-point plane: name must be a string.';
    if (raw.flip !== undefined && typeof raw.flip !== 'boolean') return 'Three-point plane: flip must be a boolean.';
    if (!Array.isArray(raw.points) || raw.points.length !== 3) return 'Three-point plane: exactly 3 points are required.';
    for (let j = 0; j < 3; j++) {
      const ptErr = pointSourceProblem(raw.points[j], `Three-point plane point ${j + 1}`, nodeCount, allNodes, parameters);
      if (ptErr) return ptErr;
    }
    return null;
  }
  if (raw.kind === 'midplane') {
    for (const k of Object.keys(raw)) if (!MIDPLANE_ALLOWED.has(k)) return `Midplane: unknown field "${k}".`;
    if (raw.name !== undefined && typeof raw.name !== 'string') return 'Midplane: name must be a string.';
    if (raw.alternate !== undefined && typeof raw.alternate !== 'boolean') return 'Midplane: alternate must be a boolean.';
    if (raw.flip !== undefined && typeof raw.flip !== 'boolean') return 'Midplane: flip must be a boolean.';
    return planarSourceProblem(raw.a, 'Midplane face A', nodeCount, allNodes, parameters)
      ?? planarSourceProblem(raw.b, 'Midplane face B', nodeCount, allNodes, parameters);
  }
  if (raw.kind === 'offset-plane') {
    for (const k of Object.keys(raw)) if (!OFFSET_PLANE_ALLOWED.has(k)) return `Offset plane: unknown field "${k}".`;
    if (raw.name !== undefined && typeof raw.name !== 'string') return 'Offset plane: name must be a string.';
    if (raw.flip !== undefined && typeof raw.flip !== 'boolean') return 'Offset plane: flip must be a boolean.';
    if (resolveDim(raw.offset as Parameters<typeof resolveDim>[0], parameters) === null) {
      return 'Offset plane: offset must be finite.';
    }
    return planarSourceProblem(raw.source, 'Offset plane source', nodeCount, allNodes, parameters);
  }
  return `Construction plane: unknown kind "${raw.kind}".`;
}

/** Validate all construction plane features and downstream `planeRef` links across a document. */
export function constructionPlaneDocumentProblem(input: unknown): string | null {
  if (!record(input) || !Array.isArray(input.nodes)) return null;
  const parameters = record(input.parameters) ? input.parameters as Record<string, number> : {};
  const checkList = (nodes: unknown[]) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!record(node) || typeof node.kind !== 'string') continue;
      if (
        node.kind === 'plane-along-path'
        || node.kind === 'tangent-plane'
        || node.kind === 'plane-at-angle'
        || node.kind === 'three-point-plane'
        || node.kind === 'midplane'
        || node.kind === 'offset-plane'
      ) {
        const err = constructionPlaneNodeProblem(node, i, nodes, parameters);
        if (err) return err;
      } else if ((node.kind === 'sketch' || node.kind === 'hole') && node.planeRef !== undefined) {
        if (node.plane !== undefined) return `${node.kind === 'sketch' ? 'Sketch' : 'Hole'}: cannot specify both plane and planeRef.`;
        const refIdx = node.planeRef;
        if (typeof refIdx !== 'number' || !Number.isInteger(refIdx) || refIdx < 0 || refIdx >= i) {
          return `${node.kind === 'sketch' ? 'Sketch' : 'Hole'}: planeRef must reference an earlier construction plane feature.`;
        }
        const target = nodes[refIdx];
        if (!record(target) || !isConstructionPlaneNode(target as unknown as ModelNode)) {
          return `${node.kind === 'sketch' ? 'Sketch' : 'Hole'}: planeRef must target a construction plane feature.`;
        }
      }
    }
    return null;
  };
  const topErr = checkList(input.nodes);
  if (topErr) return topErr;
  if (Array.isArray(input.instances)) {
    for (const inst of input.instances) {
      if (record(inst) && record(inst.doc)) {
        const instErr = constructionPlaneDocumentProblem(inst.doc);
        if (instErr) return instErr;
      }
    }
  }
  return null;
}

/** Lower any construction plane ModelNode into a kernel `CadPartFeature`. */
export function lowerConstructionPlaneFeature(
  doc: StudioDoc,
  node: ConstructionPlaneNode,
  index: number,
  featureIdOf: (i: number) => string,
  refOf: (r: BodyRef) => string,
  prefixFeatures: readonly CadPartFeature[],
): Extract<CadPartFeature, { kind: 'plane-along-path' | 'tangent-plane' | 'plane-at-angle' | 'three-point-plane' | 'midplane' | 'offset-plane' }> {
  if (node.kind === 'plane-along-path') {
    return lowerPlaneAlongPathFeature(doc, node, index, featureIdOf, refOf, prefixFeatures);
  }
  const id = featureIdOf(index);
  const params = doc.parameters ?? {};
  const planeResolver = (planeIndex: number): DocPlane =>
    evaluateConstructionPlaneNode(doc, planeIndex, prefixFeatures).plane;

  const lowerPointSource = (source: PlanePointSource, role: string): CadPartPointSource => {
    switch (source.kind) {
      case 'point':
        return point3(source.point, params);
      case 'vertex':
        return { target: refOf(source.parent), vertex: source.vertex };
      case 'edge-end':
        return { target: refOf(source.parent), edge: source.edge, ...(source.end ? { end: source.end } : {}) };
      case 'sketch-point':
        return sketchPoint3d(doc, source.sketch, source.point, planeResolver);
      case 'skeleton-point':
        return skeletonPoint3d(doc, source.skeleton, source.point);
    }
    throw refusal('BAD_REFERENCE', `${role}: invalid point source.`);
  };

  const lowerPlanarSource = (source: PlanarFaceOrPlaneSource): CadPartPlanarTarget => {
    if (source.kind === 'face') return { target: refOf(source.parent), faces: source.faces };
    if (source.kind === 'plane-ref') return { planeRef: featureIdOf(source.planeRef) };
    return { plane: source.plane };
  };

  const lowerAxisSource = (source: PlaneAxisSource): CadPartAxisSource => {
    if (source.kind === 'datum') return source.axis;
    if (source.kind === 'edge') return { target: refOf(source.parent), edge: source.edge };
    if (source.kind === 'line') {
      return { origin: point3(source.origin, params), direction: point3(source.direction, params) };
    }
    if (source.kind === 'sketch') return sketchSegmentLine3d(doc, source.sketch, source.segment, planeResolver);
    return skeletonSegmentLine3d(doc, source.skeleton, source.segment);
  };

  if (node.kind === 'tangent-plane') {
    return {
      id,
      kind: 'tangent-plane',
      source: { target: refOf(node.source.parent), faces: node.source.faces },
      ...(node.angleDeg !== undefined ? { angle: degToRad(node.angleDeg, params, 'Tangent plane') } : {}),
      ...(node.elevationDeg !== undefined ? { elevation: degToRad(node.elevationDeg, params, 'Tangent plane') } : {}),
      ...(node.referencePoint !== undefined ? { referencePoint: lowerPointSource(node.referencePoint, 'Tangent plane referencePoint') } : {}),
      ...(node.parallelPlane !== undefined ? { parallelPlane: lowerPlanarSource(node.parallelPlane) } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
  }

  if (node.kind === 'plane-at-angle') {
    return {
      id,
      kind: 'plane-at-angle',
      axis: lowerAxisSource(node.axis),
      angle: degToRad(node.angleDeg, params, 'Plane at angle'),
      ...(node.referencePlane !== undefined ? { referencePlane: lowerPlanarSource(node.referencePlane) } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
  }

  if (node.kind === 'three-point-plane') {
    return {
      id,
      kind: 'three-point-plane',
      points: [
        lowerPointSource(node.points[0], 'Three-point plane point 1'),
        lowerPointSource(node.points[1], 'Three-point plane point 2'),
        lowerPointSource(node.points[2], 'Three-point plane point 3'),
      ],
      ...(node.flip ? { flip: true } : {}),
    };
  }

  if (node.kind === 'offset-plane') {
    const offset = resolveDim((node as OffsetPlaneNode).offset, params);
    if (offset === null || !Number.isFinite(offset)) {
      throw refusal('BAD_VALUE', 'Offset plane: offset must be finite.');
    }
    return {
      id,
      kind: 'offset-plane',
      source: lowerPlanarSource((node as OffsetPlaneNode).source),
      offset,
      ...(node.flip ? { flip: true } : {}),
    };
  }

  // midplane
  return {
    id,
    kind: 'midplane',
    a: lowerPlanarSource((node as MidplaneNode).a),
    b: lowerPlanarSource((node as MidplaneNode).b),
    ...(node.alternate ? { alternate: true } : {}),
    ...(node.flip ? { flip: true } : {}),
  };
}

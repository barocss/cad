// Persistent vector-network sketch graph model with shared vertices, branching (degree >= 3),
// first-class arc/circle center vertex references, construction geometry, explicit kind promotions,
// and monotonic non-reusable entity IDs.

export const VECTOR_NETWORK_SCHEMA = 'barocss-vector-network' as const;
export const VECTOR_NETWORK_VERSION = 1 as const;

export type VectorNetworkSegmentKind = 'line' | 'arc' | 'circle' | 'spline';

export type VectorNetworkErrorCode =
  | 'INVALID_INPUT'
  | 'UNKNOWN_VERTEX'
  | 'UNKNOWN_SEGMENT'
  | 'INVALID_SCHEMA';

export class VectorNetworkGraphError extends Error {
  readonly code: VectorNetworkErrorCode;
  constructor(code: VectorNetworkErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'VectorNetworkGraphError';
    this.code = code;
  }
}

export interface VectorNetworkVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly fixed?: boolean;
}

export interface VectorNetworkHandles {
  readonly c1: readonly [number, number];
  readonly c2: readonly [number, number];
}

export interface VectorNetworkSegment {
  readonly id: string;
  readonly kind: VectorNetworkSegmentKind;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly centerVertexId?: string;
  readonly ccw?: boolean;
  readonly handles?: VectorNetworkHandles;
  readonly construction: boolean;
  readonly derivedFrom?: string;
}

export interface VectorNetworkSketch {
  readonly schema: typeof VECTOR_NETWORK_SCHEMA;
  readonly version: typeof VECTOR_NETWORK_VERSION;
  readonly nextVertexSeq: number;
  readonly nextSegmentSeq: number;
  readonly retiredIds: readonly string[];
  readonly vertices: readonly VectorNetworkVertex[];
  readonly segments: readonly VectorNetworkSegment[];
  readonly selectedRegionIds: readonly string[];
}

export interface AddNetworkSegmentInput {
  readonly kind: VectorNetworkSegmentKind;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly centerVertexId?: string;
  readonly ccw?: boolean;
  readonly handles?: VectorNetworkHandles;
  readonly construction?: boolean;
  readonly derivedFrom?: string;
}

function assertFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new VectorNetworkGraphError('INVALID_INPUT', `${label} must be a finite number.`);
  }
}

function assertVertexExists(sketch: VectorNetworkSketch, vertexId: string, role: string): VectorNetworkVertex {
  const vertex = sketch.vertices.find(v => v.id === vertexId);
  if (!vertex) {
    throw new VectorNetworkGraphError('UNKNOWN_VERTEX', `${role} vertex "${vertexId}" does not exist.`);
  }
  return vertex;
}

function validateSegmentSpec(sketch: VectorNetworkSketch, input: AddNetworkSegmentInput): void {
  assertVertexExists(sketch, input.startVertexId, 'start');
  assertVertexExists(sketch, input.endVertexId, 'end');

  if (input.kind === 'arc' || input.kind === 'circle') {
    if (!input.centerVertexId) {
      throw new VectorNetworkGraphError(
        'INVALID_INPUT',
        `Segment kind "${input.kind}" requires centerVertexId.`,
      );
    }
    assertVertexExists(sketch, input.centerVertexId, 'center');
  }

  if (input.kind === 'circle' && input.startVertexId !== input.endVertexId) {
    throw new VectorNetworkGraphError(
      'INVALID_INPUT',
      'Circle segments must be closed self-loops with startVertexId === endVertexId.',
    );
  }

  if (input.kind === 'spline') {
    if (!input.handles) {
      throw new VectorNetworkGraphError('INVALID_INPUT', 'Spline segments require cubic handles (c1, c2).');
    }
    assertFinite(input.handles.c1[0], 'handles.c1[0]');
    assertFinite(input.handles.c1[1], 'handles.c1[1]');
    assertFinite(input.handles.c2[0], 'handles.c2[0]');
    assertFinite(input.handles.c2[1], 'handles.c2[1]');
  }
}

export function createVectorNetworkSketch(): VectorNetworkSketch {
  return {
    schema: VECTOR_NETWORK_SCHEMA,
    version: VECTOR_NETWORK_VERSION,
    nextVertexSeq: 1,
    nextSegmentSeq: 1,
    retiredIds: [],
    vertices: [],
    segments: [],
    selectedRegionIds: [],
  };
}

/** Add a vertex with a persistent, monotonically increasing ID that is never reused. */
export function addNetworkVertex(
  sketch: VectorNetworkSketch,
  x: number,
  y: number,
  fixed = false,
): { readonly sketch: VectorNetworkSketch; readonly vertexId: string } {
  assertFinite(x, 'x');
  assertFinite(y, 'y');
  const vertexId = `v${sketch.nextVertexSeq}`;
  const vertex: VectorNetworkVertex = fixed ? { id: vertexId, x, y, fixed: true } : { id: vertexId, x, y };
  return {
    vertexId,
    sketch: {
      ...sketch,
      nextVertexSeq: sketch.nextVertexSeq + 1,
      vertices: [...sketch.vertices, vertex],
    },
  };
}

/** Add a segment referencing existing vertices with a persistent, non-reusable ID. */
export function addNetworkSegment(
  sketch: VectorNetworkSketch,
  input: AddNetworkSegmentInput,
): { readonly sketch: VectorNetworkSketch; readonly segmentId: string } {
  validateSegmentSpec(sketch, input);
  const segmentId = `s${sketch.nextSegmentSeq}`;
  const segment: VectorNetworkSegment = {
    id: segmentId,
    kind: input.kind,
    startVertexId: input.startVertexId,
    endVertexId: input.endVertexId,
    ...(input.centerVertexId !== undefined ? { centerVertexId: input.centerVertexId } : {}),
    ...(input.ccw !== undefined ? { ccw: input.ccw } : {}),
    ...(input.handles !== undefined
      ? { handles: { c1: [input.handles.c1[0], input.handles.c1[1]], c2: [input.handles.c2[0], input.handles.c2[1]] } }
      : {}),
    construction: Boolean(input.construction),
    ...(input.derivedFrom !== undefined ? { derivedFrom: input.derivedFrom } : {}),
  };
  return {
    segmentId,
    sketch: {
      ...sketch,
      nextSegmentSeq: sketch.nextSegmentSeq + 1,
      segments: [...sketch.segments, segment],
    },
  };
}

/** Remove a segment and retire its ID so it can never be reused. */
export function removeNetworkSegment(sketch: VectorNetworkSketch, segmentId: string): VectorNetworkSketch {
  const exists = sketch.segments.some(s => s.id === segmentId);
  if (!exists) {
    throw new VectorNetworkGraphError('UNKNOWN_SEGMENT', `Segment "${segmentId}" does not exist.`);
  }
  const retiredIds = sketch.retiredIds.includes(segmentId)
    ? sketch.retiredIds
    : [...sketch.retiredIds, segmentId];
  return {
    ...sketch,
    retiredIds,
    segments: sketch.segments.filter(s => s.id !== segmentId),
  };
}

/** Remove a vertex and all incident segments referencing it, retiring every removed ID. */
export function removeNetworkVertex(sketch: VectorNetworkSketch, vertexId: string): VectorNetworkSketch {
  assertVertexExists(sketch, vertexId, 'target');
  const removedSegIds: string[] = [];
  const remainingSegments: VectorNetworkSegment[] = [];
  for (const s of sketch.segments) {
    if (s.startVertexId === vertexId || s.endVertexId === vertexId || s.centerVertexId === vertexId) {
      removedSegIds.push(s.id);
    } else {
      remainingSegments.push(s);
    }
  }
  const retiredSet = new Set(sketch.retiredIds);
  retiredSet.add(vertexId);
  for (const id of removedSegIds) retiredSet.add(id);
  return {
    ...sketch,
    retiredIds: [...retiredSet],
    vertices: sketch.vertices.filter(v => v.id !== vertexId),
    segments: remainingSegments,
  };
}

/**
 * Split a line or arc segment at an existing vertex into two new segments that record `derivedFrom`,
 * retiring the original segment ID.
 */
export function splitNetworkSegment(
  sketch: VectorNetworkSketch,
  segmentId: string,
  atVertexId: string,
): { readonly sketch: VectorNetworkSketch; readonly segmentIds: readonly [string, string] } {
  const seg = sketch.segments.find(s => s.id === segmentId);
  if (!seg) {
    throw new VectorNetworkGraphError('UNKNOWN_SEGMENT', `Segment "${segmentId}" does not exist.`);
  }
  if (seg.kind !== 'line' && seg.kind !== 'arc') {
    throw new VectorNetworkGraphError(
      'INVALID_INPUT',
      `Only "line" or "arc" segments can be split (got "${seg.kind}").`,
    );
  }
  assertVertexExists(sketch, atVertexId, 'split');
  if (atVertexId === seg.startVertexId || atVertexId === seg.endVertexId) {
    throw new VectorNetworkGraphError('INVALID_INPUT', 'Split vertex must be distinct from segment endpoints.');
  }

  let next = removeNetworkSegment(sketch, segmentId);
  const first = addNetworkSegment(next, {
    kind: seg.kind,
    startVertexId: seg.startVertexId,
    endVertexId: atVertexId,
    centerVertexId: seg.centerVertexId,
    ccw: seg.ccw,
    construction: seg.construction,
    derivedFrom: seg.id,
  });
  next = first.sketch;
  const second = addNetworkSegment(next, {
    kind: seg.kind,
    startVertexId: atVertexId,
    endVertexId: seg.endVertexId,
    centerVertexId: seg.centerVertexId,
    ccw: seg.ccw,
    construction: seg.construction,
    derivedFrom: seg.id,
  });
  return {
    sketch: second.sketch,
    segmentIds: [first.segmentId, second.segmentId],
  };
}

/** Explicit Bend command: promote a line segment to an arc segment with a first-class center vertex. */
export function bendLineToArc(
  sketch: VectorNetworkSketch,
  segmentId: string,
  centerVertexId: string,
  ccw = true,
): { readonly sketch: VectorNetworkSketch; readonly segmentId: string } {
  const seg = sketch.segments.find(s => s.id === segmentId);
  if (!seg) {
    throw new VectorNetworkGraphError('UNKNOWN_SEGMENT', `Segment "${segmentId}" does not exist.`);
  }
  if (seg.kind !== 'line') {
    throw new VectorNetworkGraphError('INVALID_INPUT', `bendLineToArc expects a "line" segment (got "${seg.kind}").`);
  }
  const withoutOld = removeNetworkSegment(sketch, segmentId);
  return addNetworkSegment(withoutOld, {
    kind: 'arc',
    startVertexId: seg.startVertexId,
    endVertexId: seg.endVertexId,
    centerVertexId,
    ccw,
    construction: seg.construction,
    derivedFrom: seg.id,
  });
}

/** Explicit spline conversion command: never happens implicitly. */
export function convertSegmentToSpline(
  sketch: VectorNetworkSketch,
  segmentId: string,
  handles: VectorNetworkHandles,
): { readonly sketch: VectorNetworkSketch; readonly segmentId: string } {
  const seg = sketch.segments.find(s => s.id === segmentId);
  if (!seg) {
    throw new VectorNetworkGraphError('UNKNOWN_SEGMENT', `Segment "${segmentId}" does not exist.`);
  }
  const withoutOld = removeNetworkSegment(sketch, segmentId);
  return addNetworkSegment(withoutOld, {
    kind: 'spline',
    startVertexId: seg.startVertexId,
    endVertexId: seg.endVertexId,
    handles,
    construction: seg.construction,
    derivedFrom: seg.id,
  });
}

/** Count incident segment endpoints on a vertex (branching occurs when degree >= 3). */
export function vertexDegree(
  sketch: VectorNetworkSketch,
  vertexId: string,
  includeConstruction = true,
): number {
  assertVertexExists(sketch, vertexId, 'query');
  let degree = 0;
  for (const s of sketch.segments) {
    if (!includeConstruction && s.construction) continue;
    if (s.startVertexId === vertexId) degree += 1;
    if (s.endVertexId === vertexId) degree += 1;
  }
  return degree;
}

/** Group arc/circle segments that share the same first-class center vertex (concentric relationship). */
export function concentricSegmentGroups(sketch: VectorNetworkSketch): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const s of sketch.segments) {
    if ((s.kind === 'arc' || s.kind === 'circle') && s.centerVertexId) {
      if (!groups[s.centerVertexId]) groups[s.centerVertexId] = [];
      groups[s.centerVertexId].push(s.id);
    }
  }
  return groups;
}

export function serializeVectorNetworkSketch(sketch: VectorNetworkSketch): string {
  return JSON.stringify(sketch);
}

export function parseVectorNetworkSketch(json: string): VectorNetworkSketch {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new VectorNetworkGraphError(
      'INVALID_SCHEMA',
      `Failed to parse sketch JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const obj = raw as Partial<VectorNetworkSketch>;
  if (!obj || obj.schema !== VECTOR_NETWORK_SCHEMA || obj.version !== VECTOR_NETWORK_VERSION) {
    throw new VectorNetworkGraphError(
      'INVALID_SCHEMA',
      `Expected schema "${VECTOR_NETWORK_SCHEMA}" version ${VECTOR_NETWORK_VERSION}.`,
    );
  }
  if (
    !Number.isInteger(obj.nextVertexSeq) ||
    !Number.isInteger(obj.nextSegmentSeq) ||
    !Array.isArray(obj.retiredIds) ||
    !Array.isArray(obj.vertices) ||
    !Array.isArray(obj.segments) ||
    !Array.isArray(obj.selectedRegionIds)
  ) {
    throw new VectorNetworkGraphError('INVALID_SCHEMA', 'Sketch JSON is missing required vector-network fields.');
  }
  return obj as VectorNetworkSketch;
}

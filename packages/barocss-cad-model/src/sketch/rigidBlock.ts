import {
  computeRigidBlockDof,
  createRigidSketchBlock,
  evaluateRigidSketchBlock,
  solveRigidSketchBlock,
  ungroupRigidSketchBlock,
  verifyProperRigidTransform,
  type EvaluatedRigidBlock,
  type ProperRigidVerification,
  type RigidBlockDofReport,
  type RigidBlockErrorCode,
  type RigidBlockExternalAttachment,
  type RigidBlockInternalConstraint,
  type RigidBlockPoint2D,
} from '@barocss/cad';
import type { LoopSegment, RigidSketchBlockRecord, SketchNode, SketchOutline, StudioDoc } from '../doc/types';

export interface RigidBlockTransformRequest {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaRotationDeg?: number;
  /** Optional world-space rotation pivot; defaults to translated first entity (block origin). */
  readonly pivotWorld?: readonly [number, number];
  /** Optional additional external datum attachments to solve against atomically. */
  readonly extraAttachments?: readonly RigidBlockExternalAttachment[];
  readonly tolerance?: number;
}

export type SketchRigidBlockPreviewResult =
  | {
      readonly ok: true;
      readonly previewDoc: StudioDoc;
      readonly record: RigidSketchBlockRecord;
      readonly evaluated: EvaluatedRigidBlock;
      readonly dof: RigidBlockDofReport;
      readonly verification: ProperRigidVerification;
      readonly centersBefore: readonly { readonly id: string; readonly center: readonly [number, number]; readonly radius: number }[];
      readonly centersAfter: readonly { readonly id: string; readonly center: readonly [number, number]; readonly radius: number }[];
    }
  | {
      readonly ok: false;
      readonly code: RigidBlockErrorCode | 'RIGID_BLOCK_NOT_FOUND' | 'RIGID_BLOCK_OUTSIDE_PLATE';
      readonly reason: string;
    };

export type SketchRigidBlockUngroupResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly blockId: string;
      readonly restoredConstraints: readonly RigidBlockInternalConstraint[];
      readonly restoredConstraintIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: 'RIGID_BLOCK_NOT_FOUND' | 'RIGID_BLOCK_UNGROUP_CONFLICT';
      readonly reason: string;
      readonly doc: StudioDoc;
    };

const EMPTY_CIRCLES: readonly NonNullable<SketchOutline['circles']>[number][] = [];
const EMPTY_RIGID_BLOCKS: readonly RigidSketchBlockRecord[] = [];
const EMPTY_HOLES: readonly (readonly LoopSegment[])[] = [];
const EMPTY_INTERNAL_CONSTRAINTS: readonly RigidBlockInternalConstraint[] = [];
const ERR_MIN_CIRCLES = { ok: false as const, reason: 'A rigid sketch block requires at least 2 circles.' };
const ERR_DUPLICATE_CIRCLES = { ok: false as const, reason: 'Duplicate circle indices in rigid block.' };

/** Builds a native full-turn CCW circle LoopSegment[] matching `sketch/loops.ts`. */
export function circleHoleLoop(cx: number, cy: number, radius: number): LoopSegment[] {
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new RangeError(`circleHoleLoop: center (${String(cx)}, ${String(cy)}) must be finite.`);
  }
  if (!Number.isFinite(radius) || !(radius > 0)) {
    throw new RangeError(`circleHoleLoop: radius must be a finite positive number (got ${String(radius)}).`);
  }
  return [{ kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' }];
}

function pointInPolygon(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function minDistanceToPolygonEdges(x: number, y: number, poly: readonly (readonly [number, number])[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-18 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
    const px = a[0] + t * dx, py = a[1] + t * dy;
    best = Math.min(best, Math.hypot(x - px, y - py));
  }
  return best;
}

function getPolygonOutline(node: SketchNode | undefined): { node: Extract<SketchNode, { profile: 'polygon' }>; outline: SketchOutline } | null {
  if (!node || node.kind !== 'sketch' || node.profile !== 'polygon' || !node.outline) return null;
  return { node, outline: node.outline };
}

/**
 * Groups the selected circle holes inside a polygon sketch into a persisted SE(2) rigid sketch block,
 * capturing stable hole IDs, pairwise internal distance/radius constraints, and optional external datum attachments.
 */
export function groupSketchCirclesAsRigidBlock(
  doc: StudioDoc,
  sketchNodeIndex: number,
  circleIndices: readonly number[],
  options: {
    readonly blockId: string;
    readonly circleIds?: readonly string[];
    readonly internalConstraints?: readonly RigidBlockInternalConstraint[];
    readonly externalAttachments?: readonly RigidBlockExternalAttachment[];
  },
): { readonly ok: true; readonly doc: StudioDoc; readonly record: RigidSketchBlockRecord; readonly dof: RigidBlockDofReport }
  | { readonly ok: false; readonly reason: string } {
  const found = getPolygonOutline(doc.nodes[sketchNodeIndex] as SketchNode | undefined);
  if (!found) return { ok: false, reason: `Node ${sketchNodeIndex} is not a polygon sketch with an outline.` };
  const circles = found.outline.circles ?? EMPTY_CIRCLES;
  if (circleIndices.length < 2) return ERR_MIN_CIRCLES;
  const unique = new Set(circleIndices);
  if (unique.size !== circleIndices.length) return ERR_DUPLICATE_CIRCLES;

  const worldEntities: RigidBlockPoint2D[] = [];
  const circleIds: string[] = [];
  for (let i = 0; i < circleIndices.length; i++) {
    const ci = circleIndices[i];
    const circle = circles[ci];
    if (!circle) return { ok: false, reason: `Circle index ${ci} out of range.` };
    const id = options.circleIds?.[i] ?? `hole_${ci}`;
    circleIds.push(id);
    worldEntities.push({ id, x: circle.c[0], y: circle.c[1], radiusMM: circle.r });
  }

  // Synthesize internal pairwise distance and radius constraints when not explicitly supplied.
  const internalConstraints: RigidBlockInternalConstraint[] = options.internalConstraints
    ? options.internalConstraints.map(c => ({ ...c, entities: [...c.entities] }))
    : [
        ...worldEntities.flatMap((a, i) =>
          worldEntities.slice(i + 1).map(b => ({
            id: `${options.blockId}:dist:${a.id}:${b.id}`,
            kind: 'distance' as const,
            entities: [a.id, b.id],
            value: Math.hypot(b.x - a.x, b.y - a.y),
          })),
        ),
        ...worldEntities.map(e => ({
          id: `${options.blockId}:rad:${e.id}`,
          kind: 'radius' as const,
          entities: [e.id],
          value: e.radiusMM,
        })),
      ];

  const block = createRigidSketchBlock({
    blockId: options.blockId,
    worldEntities,
    internalConstraints,
    externalAttachments: options.externalAttachments,
  });

  const existingBlocks = found.outline.rigidBlocks ?? EMPTY_RIGID_BLOCKS;
  if (existingBlocks.some(r => r.block.blockId === options.blockId)) {
    return { ok: false, reason: `Rigid block "${options.blockId}" already exists.` };
  }

  const record: RigidSketchBlockRecord = {
    block,
    circleIndices: [...circleIndices],
    circleIds,
  };

  const nextOutline: SketchOutline = {
    ...found.outline,
    rigidBlocks: [...existingBlocks, record],
  };
  const nextNode: SketchNode = {
    ...found.node,
    outline: nextOutline,
  };
  const nextNodes = doc.nodes.slice();
  nextNodes[sketchNodeIndex] = nextNode;

  return {
    ok: true,
    doc: { ...doc, nodes: nextNodes },
    record,
    dof: computeRigidBlockDof(block),
  };
}

/**
 * Pure preview of a rigid sketch block move/rotate (zero mutation of `doc`).
 * Verifies proper SE(2) transform (det = +1, no reflection), external attachment consistency,
 * and stationary plate containment before returning `previewDoc`.
 */
export function previewRigidBlockTransform(
  doc: StudioDoc,
  sketchNodeIndex: number,
  blockId: string,
  request: RigidBlockTransformRequest,
): SketchRigidBlockPreviewResult {
  const found = getPolygonOutline(doc.nodes[sketchNodeIndex] as SketchNode | undefined);
  if (!found) return { ok: false, code: 'RIGID_BLOCK_NOT_FOUND', reason: `Node ${sketchNodeIndex} is not a polygon sketch.` };
  const blocks = found.outline.rigidBlocks ?? EMPTY_RIGID_BLOCKS;
  const recIndex = blocks.findIndex(r => r.block.blockId === blockId);
  if (recIndex < 0) return { ok: false, code: 'RIGID_BLOCK_NOT_FOUND', reason: `Rigid block "${blockId}" not found.` };
  const record = blocks[recIndex];

  const beforeEval = evaluateRigidSketchBlock(record.block);
  const solved = solveRigidSketchBlock(record.block, {
    requestedDeltaX: request.deltaX,
    requestedDeltaY: request.deltaY,
    requestedDeltaRotationDeg: request.deltaRotationDeg ?? 0,
    pivotWorld: request.pivotWorld,
    extraAttachments: request.extraAttachments,
    tolerance: request.tolerance,
  });
  if (!solved.ok) {
    return { ok: false, code: solved.code, reason: solved.reason };
  }

  const verification = verifyProperRigidTransform(beforeEval.worldEntities, solved.evaluated.worldEntities, request.tolerance);
  if (!verification.ok) {
    return {
      ok: false,
      code: verification.isReflection ? 'RIGID_BLOCK_REFLECTION_CONFLICT' : 'RIGID_BLOCK_EXTERNAL_CONFLICT',
      reason: verification.reason ?? 'Rigid transform verification failed.',
    };
  }

  // Ensure every transformed hole stays strictly inside the stationary plate outline.
  const platePoly = found.outline.points;
  for (const e of solved.evaluated.worldEntities) {
    const r = e.radiusMM ?? 0;
    const inside = pointInPolygon(e.x, e.y, platePoly);
    const clearance = minDistanceToPolygonEdges(e.x, e.y, platePoly);
    if (!inside || clearance <= r + 1e-6) {
      return {
        ok: false,
        code: 'RIGID_BLOCK_OUTSIDE_PLATE',
        reason: `Hole ${e.id} at (${e.x.toFixed(3)}, ${e.y.toFixed(3)}) with radius ${r} mm crosses or leaves the stationary plate boundary.`,
      };
    }
  }

  const nextCircles = (found.outline.circles ?? EMPTY_CIRCLES).map(c => ({ c: [c.c[0], c.c[1]] as [number, number], r: c.r }));
  const nextHoles: LoopSegment[][] = (found.node.holes ?? EMPTY_HOLES).map(loop => loop.slice());
  const centersBefore: { id: string; center: [number, number]; radius: number }[] = [];
  const centersAfter: { id: string; center: [number, number]; radius: number }[] = [];

  for (let i = 0; i < record.circleIndices.length; i++) {
    const ci = record.circleIndices[i];
    const before = beforeEval.worldEntities[i];
    const after = solved.evaluated.worldEntities[i];
    const r = after.radiusMM ?? nextCircles[ci].r;
    centersBefore.push({ id: before.id, center: [before.x, before.y], radius: r });
    centersAfter.push({ id: after.id, center: [after.x, after.y], radius: r });
    nextCircles[ci] = { c: [after.x, after.y], r };
    if (ci < nextHoles.length) {
      nextHoles[ci] = circleHoleLoop(after.x, after.y, r);
    }
  }

  const nextRecord: RigidSketchBlockRecord = {
    ...record,
    block: solved.block,
  };
  const nextBlocks = blocks.slice();
  nextBlocks[recIndex] = nextRecord;

  const nextOutline: SketchOutline = {
    ...found.outline,
    circles: nextCircles,
    rigidBlocks: nextBlocks,
  };
  const nextNode: SketchNode = {
    ...found.node,
    ...(found.node.holes ? { holes: nextHoles } : {}),
    outline: nextOutline,
  };
  const nextNodes = doc.nodes.slice();
  nextNodes[sketchNodeIndex] = nextNode;

  return {
    ok: true,
    previewDoc: { ...doc, nodes: nextNodes },
    record: nextRecord,
    evaluated: solved.evaluated,
    dof: solved.dof,
    verification,
    centersBefore,
    centersAfter,
  };
}

/**
 * Atomically applies a rigid sketch block move/rotate to `doc`, returning the updated `StudioDoc`
 * or refusing atomically without mutating the document.
 */
export function applyRigidBlockTransform(
  doc: StudioDoc,
  sketchNodeIndex: number,
  blockId: string,
  request: RigidBlockTransformRequest,
): SketchRigidBlockPreviewResult {
  return previewRigidBlockTransform(doc, sketchNodeIndex, blockId, request);
}

/**
 * Atomically ungroups a persisted rigid block, restoring internal constraints with their exact IDs,
 * or refusing atomically on conflict without creating a half-ungrouped state.
 */
export function ungroupSketchRigidBlock(
  doc: StudioDoc,
  sketchNodeIndex: number,
  blockId: string,
  existingConstraints: readonly RigidBlockInternalConstraint[] = EMPTY_INTERNAL_CONSTRAINTS,
): SketchRigidBlockUngroupResult {
  const found = getPolygonOutline(doc.nodes[sketchNodeIndex] as SketchNode | undefined);
  if (!found) {
    return { ok: false, code: 'RIGID_BLOCK_NOT_FOUND', reason: `Node ${sketchNodeIndex} is not a polygon sketch.`, doc };
  }
  const blocks = found.outline.rigidBlocks ?? EMPTY_RIGID_BLOCKS;
  const recIndex = blocks.findIndex(r => r.block.blockId === blockId);
  if (recIndex < 0) {
    return { ok: false, code: 'RIGID_BLOCK_NOT_FOUND', reason: `Rigid block "${blockId}" not found.`, doc };
  }
  const record = blocks[recIndex];
  const ungrouped = ungroupRigidSketchBlock(record.block, existingConstraints);
  if (!ungrouped.ok) {
    return { ok: false, code: ungrouped.code, reason: ungrouped.reason, doc };
  }

  const nextBlocks = blocks.filter((_, idx) => idx !== recIndex);
  const nextOutline: SketchOutline = {
    ...found.outline,
    ...(nextBlocks.length ? { rigidBlocks: nextBlocks } : { rigidBlocks: undefined }),
  };
  if (!nextBlocks.length) delete nextOutline.rigidBlocks;
  const nextNode: SketchNode = {
    ...found.node,
    outline: nextOutline,
  };
  const nextNodes = doc.nodes.slice();
  nextNodes[sketchNodeIndex] = nextNode;

  return {
    ok: true,
    doc: { ...doc, nodes: nextNodes },
    blockId,
    restoredConstraints: ungrouped.restoredConstraints,
    restoredConstraintIds: ungrouped.restoredConstraintIds,
  };
}

/** Finds all persisted rigid sketch blocks across all sketch nodes of a StudioDoc. */
export function listDocRigidBlocks(doc: StudioDoc): { readonly sketchNodeIndex: number; readonly record: RigidSketchBlockRecord }[] {
  const out: { sketchNodeIndex: number; record: RigidSketchBlockRecord }[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.kind === 'sketch' && node.profile === 'polygon' && node.outline?.rigidBlocks?.length) {
      for (const record of node.outline.rigidBlocks) {
        out.push({ sketchNodeIndex: i, record });
      }
    }
  }
  return out;
}

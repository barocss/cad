/**
 * Typed V-E-F-B Agent Action Surface (`barocss/cad#3594`).
 *
 * Provides a single, verifiable, framework-free execution layer for:
 * - `promote`: `edge-to-pipe` (analytic `sweep-curve` along a B-Rep edge),
 *   `face-to-extrude` (planar face → sketch + extrude),
 *   `face-to-revolve` (planar face → sketch + revolve),
 *   `silhouettes-to-carve` (2–3 view silhouettes → `carve-views`).
 * - `inverse_edit` / `reverse_edit`: routes direct face/edge deltas through
 *   `InverseEditResolver` (`Class 1 +0`, `Class 2`, `Class 3`) with verifiable receipts.
 * - `delete_face_heal`: routes face removal + analytic healing through the `#3619`
 *   generalized `deleteFacesAndHeal` kernel pipeline.
 *
 * Every action supports `dryRun: true` diff preview without mutating the caller's document,
 * and returns a structured, machine-verifiable receipt (or refusal) with exact volume/history deltas.
 */
import { withNode } from '../doc/graph';
import { featureId } from '../doc/ids';
import type {
  BodyRef,
  DocPlane,
  ModelNode,
  SketchNode,
  StudioDoc,
  SweepCurvePath,
} from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import {
  resolveDirectEditInverse,
  type InverseEditClass,
  type InverseEditTarget,
} from '../engine/inverseEditResolver';
import type { DisplayEdge, DisplayFace, DisplayMesh } from '../engine/mesh';
import type { NativeCircle } from '../engine/nativeCircle';
import { isRefusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { revisionOf } from '../util/revision';
import { faceProfile } from './faceProfile';
import {
  executeSweepChainAction,
  type SweepChainActionInput,
  type SweepChainActionReceipt,
} from './sweepChainOps';
import {
  buildEffectContractRefusal,
  captureGeometryEffectSnapshot,
  validateGeometryEffectContract,
  verifyGeometryEffectContract,
  type GeometryEffectContract,
  type GeometryEffectMetrics,
  type GeometryEffectViolation,
} from '../commands/geometryEffectContract';

export interface VefbActionRefusal {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface VefbActionDiffNode {
  readonly index: number;
  readonly id: string;
  readonly kind: string;
  readonly parameter?: string;
  readonly beforeValue?: unknown;
  readonly afterValue?: unknown;
}

export interface VefbActionDiff {
  readonly revisionBefore: string;
  readonly revisionAfter: string;
  readonly nodeCountBefore: number;
  readonly nodeCountAfter: number;
  readonly historyDelta: number;
  readonly addedNodes: readonly VefbActionDiffNode[];
  readonly modifiedNodes: readonly VefbActionDiffNode[];
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
}

export type PromoteMode =
  | 'edge-to-pipe'
  | 'face-to-extrude'
  | 'face-to-revolve'
  | 'silhouettes-to-carve';

export type PromoteNamedViewPlane = 'xy' | 'xz' | 'yz' | 'front' | 'side' | 'right' | 'top';

export interface PromoteSilhouetteViewSpec {
  readonly plane: PromoteNamedViewPlane | DocPlane;
  readonly profile: 'rectangle' | 'circle' | 'polygon';
  readonly min?: readonly [number, number];
  readonly max?: readonly [number, number];
  readonly center?: readonly [number, number];
  readonly radius?: number;
  readonly points?: readonly (readonly [number, number])[];
}

export interface PromoteActionInput {
  readonly mode: PromoteMode;
  /** Target edge name (required for `edge-to-pipe`). */
  readonly edge?: string;
  /** Target planar face name (required for `face-to-extrude` and `face-to-revolve`). */
  readonly face?: string;
  /** Pipe radius in mm (`edge-to-pipe`). */
  readonly radius?: number;
  /** Extrude distance in mm (`face-to-extrude`). */
  readonly distance?: number;
  /** Symmetric extrude (`face-to-extrude`). */
  readonly symmetric?: boolean;
  /** Revolve sweep angle in degrees (`face-to-revolve`, default `360`, range `(0, 360]`). */
  readonly angle?: number;
  /** Sketch-plane axis (`face-to-revolve`, `'x' | 'y'`, default `'y'`). */
  readonly axis?: 'x' | 'y';
  /** Optional explicit 2D axis origin in the promoted face's sketch coordinates (`face-to-revolve`). */
  readonly axisOrigin?: readonly [number, number];
  /** Offset outward from the face bounding box edge when auto-placing the revolve axis (mm, default `0`). */
  readonly axisOffsetMm?: number;
  /** Optional target body ref when document has multiple solid bodies. */
  readonly body?: BodyRef;
  /** Optional boolean combination with parent body (`'new' | 'union' | 'difference'`, default `'new'`). */
  readonly booleanOp?: 'new' | 'union' | 'difference';
  /** Existing 2–3 sketch node indices (`silhouettes-to-carve`). */
  readonly viewSketches?: readonly number[];
  /** Inline 2–3 directional silhouette definitions (`silhouettes-to-carve`). */
  readonly views?: readonly PromoteSilhouetteViewSpec[];
  /** Auto-align silhouette view centers along shared axes (`silhouettes-to-carve`). */
  readonly autoAlignCenters?: boolean;
  /** Extra symmetric extrusion margin in mm (`silhouettes-to-carve`). */
  readonly extrusionMarginMM?: number;
  /** Optional soft-carve ridge fillet radius in mm (`silhouettes-to-carve`). */
  readonly softFilletRadius?: number;
  /** When true, validates and returns full receipt + diff preview without committing mutations. */
  readonly dryRun?: boolean;
  /** Optional declarative geometry effect contract enforced with atomic rollback (#4856). */
  readonly effectContract?: GeometryEffectContract;
}

export interface PromoteActionReceipt {
  readonly ok: boolean;
  readonly action: 'promote';
  readonly mode: PromoteMode;
  readonly dryRun: boolean;
  readonly historyDelta: number;
  readonly addedNodeIndices: readonly number[];
  readonly addedFeatureIds: readonly string[];
  readonly bodyCount: number;
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly diff: VefbActionDiff | null;
  readonly warnings: readonly string[];
  readonly refusal: VefbActionRefusal | null;
  readonly doc: StudioDoc;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly rolledBack?: boolean;
  readonly contractVerified?: boolean;
  readonly contractViolations?: readonly GeometryEffectViolation[];
  readonly effectMetrics?: GeometryEffectMetrics;
}

export interface InverseEditActionInput {
  readonly face?: string;
  readonly edge?: string;
  /** Signed delta in mm (or deg for revolve angle). */
  readonly delta?: number;
  /** Optional absolute target value (overrides `delta` when provided). */
  readonly value?: number;
  readonly unit?: 'mm' | 'deg';
  readonly body?: BodyRef;
  /** When true, emits Class 2 with both parametric inverse and direct-offset candidates. */
  readonly includeDirectAlternative?: boolean;
  /** Optional candidate id to select from Class 2 multi-candidate resolution. */
  readonly candidateId?: string;
  /** When true, computes receipt + diff without mutating the caller's document. */
  readonly dryRun?: boolean;
  /** Optional declarative geometry effect contract enforced with atomic rollback (#4856). */
  readonly effectContract?: GeometryEffectContract;
}

export interface InverseEditCandidateSummary {
  readonly id: string;
  readonly kind: 'parametric' | 'direct-offset';
  readonly label: string;
  readonly labelKey: string;
  readonly targetFeatureId: string;
  readonly targetNodeIndex: number;
  readonly targetParameter: string;
  readonly historyDelta: number;
  readonly beforeValue: number | null;
  readonly afterValue: number | null;
  readonly unit: 'mm' | 'deg';
}

export interface InverseEditActionReceipt {
  readonly ok: boolean;
  readonly action: 'inverse_edit';
  readonly dryRun: boolean;
  readonly class: InverseEditClass | null;
  readonly selectedCandidateId: string | null;
  readonly targetParameter: string | null;
  readonly targetFeatureId: string | null;
  readonly targetNodeIndex: number | null;
  readonly historyDelta: number;
  readonly beforeValue: number | null;
  readonly afterValue: number | null;
  readonly unit: 'mm' | 'deg' | null;
  readonly reason: string | null;
  readonly reasonKey: string | null;
  readonly candidates: readonly InverseEditCandidateSummary[];
  readonly bodyCount: number;
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly diff: VefbActionDiff | null;
  readonly warnings: readonly string[];
  readonly refusal: VefbActionRefusal | null;
  readonly doc: StudioDoc;
  readonly rolledBack?: boolean;
  readonly contractVerified?: boolean;
  readonly contractViolations?: readonly GeometryEffectViolation[];
  readonly effectMetrics?: GeometryEffectMetrics;
}

export interface DeleteFaceHealActionInput {
  readonly faces: readonly string[];
  readonly body?: BodyRef;
  /** Expand cylindrical face selection to coaxial twin faces automatically (default `true`). */
  readonly expandCoaxial?: boolean;
  /** When true, validates and returns full receipt + diff preview without committing mutations. */
  readonly dryRun?: boolean;
  /** Optional declarative geometry effect contract enforced with atomic rollback (#4856). */
  readonly effectContract?: GeometryEffectContract;
}

export interface DeleteFaceHealActionReceipt {
  readonly ok: boolean;
  readonly action: 'delete_face_heal';
  readonly dryRun: boolean;
  readonly healedFaceCount: number;
  readonly removedFaceNames: readonly string[];
  readonly faceCountBefore: number | null;
  readonly faceCountAfter: number | null;
  readonly historyDelta: number;
  readonly addedNodeIndex: number | null;
  readonly addedFeatureId: string | null;
  readonly bodyCount: number;
  readonly volumeBeforeMm3: number | null;
  readonly volumeAfterMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly diff: VefbActionDiff | null;
  readonly warnings: readonly string[];
  readonly refusal: VefbActionRefusal | null;
  readonly doc: StudioDoc;
  readonly rolledBack?: boolean;
  readonly contractVerified?: boolean;
  readonly contractViolations?: readonly GeometryEffectViolation[];
  readonly effectMetrics?: GeometryEffectMetrics;
}

export type VefbAgentActionRequest =
  | ({ readonly action: 'promote' } & PromoteActionInput)
  | ({ readonly action: 'inverse_edit' | 'reverse_edit' } & InverseEditActionInput)
  | ({ readonly action: 'delete_face_heal' } & DeleteFaceHealActionInput)
  | ({ readonly action: 'sweep_chain'; readonly effectContract?: GeometryEffectContract } & SweepChainActionInput);

export type VefbAgentActionReceipt =
  | PromoteActionReceipt
  | InverseEditActionReceipt
  | DeleteFaceHealActionReceipt
  | (SweepChainActionReceipt & {
      readonly rolledBack?: boolean;
      readonly contractVerified?: boolean;
      readonly contractViolations?: readonly GeometryEffectViolation[];
      readonly effectMetrics?: GeometryEffectMetrics;
    });

const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);
const EMPTY_INDICES: readonly number[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);
const EMPTY_CANDIDATES: readonly InverseEditCandidateSummary[] = Object.freeze([]);

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function totalSolidVolume(bodies: readonly BodyResult[]): number | null {
  let sum = 0;
  let found = false;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      found = true;
    }
  }
  return found ? round6(sum) : null;
}

function toRefusal(err: unknown, fallbackCode: string): VefbActionRefusal {
  if (isRefusal(err)) {
    return {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details as Readonly<Record<string, unknown>> } : {}),
    };
  }
  if (err && typeof err === 'object') {
    const rec = err as {
      code?: unknown;
      diagnosticCode?: unknown;
      message?: unknown;
      details?: unknown;
      summary?: unknown;
    };
    const msg = typeof rec.message === 'string'
      ? rec.message
      : typeof rec.summary === 'string'
        ? rec.summary
        : String(err);
    const code = typeof rec.diagnosticCode === 'string' && rec.diagnosticCode.length > 0
      ? rec.diagnosticCode
      : typeof rec.code === 'string' && rec.code.length > 0
        ? rec.code
        : fallbackCode;
    return {
      code,
      message: msg,
      ...(rec.details && typeof rec.details === 'object'
        ? { details: rec.details as Readonly<Record<string, unknown>> }
        : {}),
    };
  }
  return { code: fallbackCode, message: String(err) };
}

function resolveTargetBody(
  bodies: readonly BodyResult[],
  bodyRef?: BodyRef,
): BodyResult | null {
  if (bodyRef) {
    const exact = bodies.find(
      b => b.ref && b.ref.node === bodyRef.node && b.ref.side === bodyRef.side,
    );
    if (exact) return exact;
    return null;
  }
  return bodies.find(b => b.ref?.side === 'solid') ?? bodies[0] ?? null;
}

function findDisplayFace(
  body: BodyResult,
  rawName: string,
): { readonly index: number; readonly face: DisplayFace } | null {
  const target = rawName.trim();
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (
      f.name === target ||
      f.id === target ||
      f.nativePlaneName === target ||
      f.nativeFaces?.some(nf => nf.name === target)
    ) {
      return { index: i, face: f };
    }
  }
  return null;
}

function findDisplayEdge(
  body: BodyResult,
  rawName: string,
): { readonly index: number; readonly edge: DisplayEdge } | null {
  const target = rawName.trim();
  const pipeParts = target.includes('|') ? target.split('|').map(s => s.trim()).filter(Boolean) : null;
  for (let i = 0; i < body.mesh.edges.length; i++) {
    const e = body.mesh.edges[i];
    if (e.names.includes(target) || e.nativeJoint?.edgeId === target) {
      return { index: i, edge: e };
    }
    if (pipeParts && pipeParts.length === 2) {
      const [pA, pB] = pipeParts;
      const rev = `${pB}|${pA}`;
      if (e.names.includes(rev)) return { index: i, edge: e };
      const f0 = body.mesh.faces[e.faces[0]];
      const f1 = body.mesh.faces[e.faces[1]];
      if (f0 && f1) {
        const m0 = f0.name === pA || f0.nativePlaneName === pA || f0.nativeFaces?.some(nf => nf.name === pA);
        const m1 = f1.name === pB || f1.nativePlaneName === pB || f1.nativeFaces?.some(nf => nf.name === pB);
        const r0 = f0.name === pB || f0.nativePlaneName === pB || f0.nativeFaces?.some(nf => nf.name === pB);
        const r1 = f1.name === pA || f1.nativePlaneName === pA || f1.nativeFaces?.some(nf => nf.name === pA);
        if ((m0 && m1) || (r0 && r1)) return { index: i, edge: e };
      }
    }
  }
  return null;
}

/** Compute a length-weighted interior sample point along a display edge's tessellated segments (#3653). */
function sampleDisplayEdgeMidpoint(mesh: DisplayMesh, edge: DisplayEdge): Vec3 | null {
  const { edgeLines, edgeOfSegment } = mesh;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let totalLen = 0;
  for (let s = 0; 2 * s < edgeOfSegment.length && s * 6 + 5 < edgeLines.length; s++) {
    if (edgeOfSegment[2 * s] !== edge.index) continue;
    const base = s * 6;
    const ax = edgeLines[base];
    const ay = edgeLines[base + 1];
    const az = edgeLines[base + 2];
    const bx = edgeLines[base + 3];
    const by = edgeLines[base + 4];
    const bz = edgeLines[base + 5];
    const segLen = Math.hypot(bx - ax, by - ay, bz - az);
    if (!(segLen > 1e-12)) continue;
    sx += 0.5 * (ax + bx) * segLen;
    sy += 0.5 * (ay + by) * segLen;
    sz += 0.5 * (az + bz) * segLen;
    totalLen += segLen;
  }
  if (totalLen > 1e-9) {
    return [sx / totalLen, sy / totalLen, sz / totalLen];
  }
  return edge.nativeFilletRim?.midpoint ?? null;
}

/** Build an exact rational quadratic NURBS sweep path from a circular/arc B-Rep display edge. */
function buildAnalyticCircleArcPath(
  circle: NativeCircle,
  a: Vec3,
  b: Vec3,
  nativeLength?: number,
  midSample?: Vec3 | null,
): { readonly path: SweepCurvePath; readonly absSweep: number } {
  const { centre, normal, radius } = circle;
  const n = unit(normal);
  const ra = sub(a, centre);
  const uAxis = unit(ra);
  const vAxis = unit(cross(n, uAxis));

  const pointAt = (theta: number, scaleR = 1): [number, number, number] => {
    const c = Math.cos(theta) * radius * scaleR;
    const s = Math.sin(theta) * radius * scaleR;
    const p = add(centre, add(scale(uAxis, c), scale(vAxis, s)));
    return [p[0], p[1], p[2]];
  };

  const chord = len(sub(b, a));
  let sweep = 0;
  if (chord <= Math.max(1e-5, radius * 1e-4)) {
    sweep = Math.PI * 2;
  } else {
    const rb = sub(b, centre);
    let ang = Math.atan2(dot(rb, vAxis), dot(rb, uAxis));
    if (ang < 0) ang += Math.PI * 2;
    const alt = Math.PI * 2 - ang;
    let decidedBySample = false;
    if (midSample) {
      // Compare distance from the actual tessellated edge sample to the +ang vs -(2pi - ang)
      // arc midpoints (exact antipodes on the circle), disambiguating 180-degree semicircles (#3653).
      const dPos = len(sub(midSample, pointAt(ang / 2)));
      const dNeg = len(sub(midSample, pointAt(-alt / 2)));
      if (Math.abs(dPos - dNeg) > 1e-6 * radius) {
        sweep = dNeg < dPos ? -alt : ang;
        decidedBySample = true;
      }
    }
    if (!decidedBySample) {
      if (nativeLength !== undefined && Number.isFinite(nativeLength) && nativeLength > 0) {
        const expected = nativeLength / radius;
        if (Math.abs(alt - expected) < Math.abs(ang - expected)) {
          // Flip direction to match exact native arc sweep length.
          sweep = -alt;
        } else {
          sweep = ang;
        }
      } else {
        sweep = ang > Math.PI ? -alt : ang;
      }
    }
  }

  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const dTheta = sweep / spans;
  const half = dTheta / 2;
  const wMid = Math.cos(half);
  const sec = 1 / wMid;

  const controlPoints: [number, number, number][] = [pointAt(0)];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let i = 0; i < spans; i++) {
    const t0 = i * dTheta;
    const tMid = t0 + half;
    const t1 = (i + 1) * dTheta;
    controlPoints.push(pointAt(tMid, sec));
    weights.push(wMid);
    controlPoints.push(pointAt(t1));
    weights.push(1);
    const uEnd = (i + 1) / spans;
    if (i < spans - 1) {
      knots.push(uEnd, uEnd);
    } else {
      knots.push(1, 1, 1);
    }
  }

  return { path: { degree: 2, knots, controlPoints, weights }, absSweep: Math.abs(sweep) };
}

function resolveNamedViewPlane(plane: PromoteNamedViewPlane | DocPlane): DocPlane {
  if (typeof plane !== 'string') return plane;
  switch (plane) {
    case 'xy':
    case 'top':
      return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
    case 'xz':
    case 'front':
      return { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
    case 'yz':
    case 'side':
    case 'right':
      return { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  }
}

function buildDiff(
  docBefore: StudioDoc,
  docAfter: StudioDoc,
  volBefore: number | null,
  volAfter: number | null,
  modifiedNodes: readonly VefbActionDiffNode[] = [],
): VefbActionDiff {
  const addedNodes: VefbActionDiffNode[] = [];
  for (let i = docBefore.nodes.length; i < docAfter.nodes.length; i++) {
    addedNodes.push({
      index: i,
      id: featureId(docAfter.nodes, i),
      kind: docAfter.nodes[i].kind,
    });
  }
  const volumeDeltaMm3 =
    volBefore !== null && volAfter !== null ? round6(volAfter - volBefore) : null;
  return {
    revisionBefore: revisionOf(docBefore),
    revisionAfter: revisionOf(docAfter),
    nodeCountBefore: docBefore.nodes.length,
    nodeCountAfter: docAfter.nodes.length,
    historyDelta: docAfter.nodes.length - docBefore.nodes.length,
    addedNodes,
    modifiedNodes,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volAfter,
    volumeDeltaMm3,
  };
}

function failPromote(
  doc: StudioDoc,
  mode: PromoteMode,
  dryRun: boolean,
  refusal: VefbActionRefusal,
  volBefore: number | null = null,
  bodyCount = 0,
): PromoteActionReceipt {
  return {
    ok: false,
    action: 'promote',
    mode,
    dryRun,
    historyDelta: 0,
    addedNodeIndices: EMPTY_INDICES,
    addedFeatureIds: EMPTY_IDS,
    bodyCount,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volBefore,
    volumeDeltaMm3: null,
    diff: null,
    warnings: EMPTY_WARNINGS,
    refusal,
    doc,
  };
}

function sketchLoopBounds2D(sketch: Extract<SketchNode, { profile: 'loop' }>): {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
} {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const push = (u: number, v: number) => {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  };
  for (const seg of sketch.segments) {
    const sx = Number(seg.start[0]);
    const sy = Number(seg.start[1]);
    push(sx, sy);
    if (seg.kind === 'arc') {
      const cx = Number(seg.center[0]);
      const cy = Number(seg.center[1]);
      const r = Math.hypot(sx - cx, sy - cy);
      push(cx - r, cy - r);
      push(cx + r, cy + r);
    }
  }
  return { minU, maxU, minV, maxV };
}

function appendBooleanIfRequested(
  doc: StudioDoc,
  parentRef: BodyRef | undefined,
  toolNodeIndex: number,
  booleanOp: PromoteActionInput['booleanOp'],
): StudioDoc {
  if (!parentRef || !booleanOp || booleanOp === 'new') return doc;
  const toolRef: BodyRef = { node: toolNodeIndex, side: 'solid' };
  if (booleanOp === 'union') {
    return withNode(doc, { kind: 'union', left: parentRef, right: toolRef });
  }
  return withNode(doc, { kind: 'difference', parent: parentRef, tool: toolRef });
}

function runWithVefbEffectContract<
  T extends { readonly ok: boolean; readonly dryRun: boolean; readonly doc: StudioDoc; readonly refusal: VefbActionRefusal | null },
>(
  doc: StudioDoc,
  contract: GeometryEffectContract | undefined,
  dryRun: boolean,
  onInvalidContract: (refusal: VefbActionRefusal) => T,
  executeAction: (effectiveDryRun: boolean) => T,
): T {
  if (contract === undefined) {
    return executeAction(dryRun);
  }
  const checked = validateGeometryEffectContract(contract);
  if (!checked.ok) {
    return {
      ...onInvalidContract(checked.refusal),
      ok: false,
      dryRun,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: [],
      refusal: checked.refusal,
    };
  }
  const before = captureGeometryEffectSnapshot(doc, checked.contract);
  // Evaluate candidate doc even under dryRun so effect contract checks the real resulting geometry.
  const res = executeAction(false);
  if (!res.ok) {
    return {
      ...res,
      dryRun,
      doc,
      rolledBack: true,
      contractVerified: false,
    };
  }
  const after = captureGeometryEffectSnapshot(res.doc, checked.contract);
  const verification = verifyGeometryEffectContract(checked.contract, before, after);
  if (!verification.ok) {
    return {
      ...res,
      ok: false,
      dryRun,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: verification.violations,
      effectMetrics: verification.metrics,
      refusal: buildEffectContractRefusal(verification),
    };
  }
  return {
    ...res,
    dryRun,
    doc: dryRun ? doc : res.doc,
    rolledBack: false,
    contractVerified: true,
    effectMetrics: verification.metrics,
  };
}

/**
 * Execute a typed V-E-F-B promotion action (`edge-to-pipe`, `face-to-extrude`,
 * `face-to-revolve`, or `silhouettes-to-carve`).
 */
export function executePromoteAction(
  doc: StudioDoc,
  input: PromoteActionInput,
): PromoteActionReceipt {
  if (input.effectContract !== undefined) {
    const { effectContract, ...rest } = input;
    return runWithVefbEffectContract(
      doc,
      effectContract,
      input.dryRun === true,
      refusal => failPromote(doc, input.mode, input.dryRun === true, refusal, null, 0),
      effectiveDryRun => executePromoteAction(doc, { ...rest, dryRun: effectiveDryRun }),
    );
  }
  const dryRun = input.dryRun === true;
  const mode = input.mode;
  const baseEv = evaluateDoc(doc, 0, 8, false);
  const baseBodies = baseEv.ok ? baseEv.bodies : [];
  const volBefore = baseEv.ok ? totalSolidVolume(baseBodies) : null;
  const warnings: string[] = [];

  if (mode === 'edge-to-pipe') {
    if (!input.edge || typeof input.edge !== 'string' || !input.edge.trim()) {
      return failPromote(doc, mode, dryRun, {
        code: 'VALUE',
        message: 'promote(edge-to-pipe) requires a non-empty "edge" name.',
      }, volBefore, baseBodies.length);
    }
    if (typeof input.radius !== 'number' || !Number.isFinite(input.radius) || input.radius <= 0) {
      return failPromote(doc, mode, dryRun, {
        code: 'VALUE',
        message: 'promote(edge-to-pipe) requires a positive finite "radius" in mm.',
      }, volBefore, baseBodies.length);
    }
    if (!baseEv.ok) {
      return failPromote(doc, mode, dryRun, toRefusal(baseEv.error, 'EVAL_FAILED'), volBefore, 0);
    }
    const targetBody = resolveTargetBody(baseBodies, input.body);
    if (!targetBody) {
      return failPromote(doc, mode, dryRun, {
        code: 'NO_BODY',
        message: 'promote(edge-to-pipe): target solid body not found.',
      }, volBefore, baseBodies.length);
    }
    const foundEdge = findDisplayEdge(targetBody, input.edge);
    if (!foundEdge) {
      return failPromote(doc, mode, dryRun, {
        code: 'BAD_REFERENCE',
        message: `promote(edge-to-pipe): edge "${input.edge}" not found on target body.`,
        details: { edge: input.edge },
      }, volBefore, baseBodies.length);
    }

    const { edge } = foundEdge;
    let sweepPath: SweepCurvePath;
    let sweepMode: 'exact' | 'exact-straight' | undefined;
    if (edge.straight) {
      if (len(sub(edge.b, edge.a)) <= 1e-6) {
        return failPromote(doc, mode, dryRun, {
          code: 'DEGENERATE_EDGE',
          message: `promote(edge-to-pipe): edge "${input.edge}" has zero length.`,
        }, volBefore, baseBodies.length);
      }
      sweepPath = {
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [
          [edge.a[0], edge.a[1], edge.a[2]],
          [edge.b[0], edge.b[1], edge.b[2]],
        ],
        weights: [1, 1],
      };
      sweepMode = 'exact-straight';
    } else if (edge.nativeCircle) {
      const midSample = sampleDisplayEdgeMidpoint(targetBody.mesh, edge);
      const built = buildAnalyticCircleArcPath(edge.nativeCircle, edge.a, edge.b, edge.nativeLength, midSample);
      sweepPath = built.path;
      // `mode: 'exact'` admits full 360-deg circles and open circular arcs in [30 deg, 120 deg];
      // open arcs outside that range (including 180-deg semicircles) route through the general smooth sweep (#3653).
      const isFullCircle = Math.abs(built.absSweep - Math.PI * 2) <= 1e-4;
      const isExactOpenArc = built.absSweep >= Math.PI / 6 - 1e-4 && built.absSweep <= (2 * Math.PI) / 3 + 1e-4;
      sweepMode = isFullCircle || isExactOpenArc ? 'exact' : undefined;
    } else {
      return failPromote(doc, mode, dryRun, {
        code: 'UNSUPPORTED_EDGE_CURVE',
        message: `promote(edge-to-pipe): edge "${input.edge}" is neither an analytic line nor a circular arc.`,
        details: { edge: input.edge },
      }, volBefore, baseBodies.length);
    }

    const sketchIndex = doc.nodes.length;
    let nextDoc = withNode(doc, {
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: input.radius,
    });
    const sweepIndex = nextDoc.nodes.length;
    nextDoc = withNode(nextDoc, {
      kind: 'sweep-curve',
      sketch: sketchIndex,
      name: `pipe:${input.edge.trim()}`,
      ...(sweepMode ? { mode: sweepMode } : {}),
      path: sweepPath,
    });
    nextDoc = appendBooleanIfRequested(nextDoc, targetBody.ref, sweepIndex, input.booleanOp);

    const nextEv = evaluateDoc(nextDoc, 0, 8, false);
    if (!nextEv.ok) {
      return failPromote(doc, mode, dryRun, toRefusal(nextEv.error, 'PROMOTE_PIPE_FAILED'), volBefore, baseBodies.length);
    }
    const volAfter = totalSolidVolume(nextEv.bodies);
    const diff = buildDiff(doc, nextDoc, volBefore, volAfter);
    return {
      ok: true,
      action: 'promote',
      mode,
      dryRun,
      historyDelta: diff.historyDelta,
      addedNodeIndices: diff.addedNodes.map(n => n.index),
      addedFeatureIds: diff.addedNodes.map(n => n.id),
      bodyCount: nextEv.bodies.length,
      volumeBeforeMm3: volBefore,
      volumeAfterMm3: volAfter,
      volumeDeltaMm3: diff.volumeDeltaMm3,
      diff,
      warnings,
      refusal: null,
      doc: dryRun ? doc : nextDoc,
      details: {
        sourceEdge: input.edge.trim(),
        radius: input.radius,
        curveKind: edge.straight ? 'line' : 'circle',
        booleanOp: input.booleanOp ?? 'new',
      },
    };
  }

  if (mode === 'face-to-extrude' || mode === 'face-to-revolve') {
    if (!input.face || typeof input.face !== 'string' || !input.face.trim()) {
      return failPromote(doc, mode, dryRun, {
        code: 'VALUE',
        message: `promote(${mode}) requires a non-empty "face" name.`,
      }, volBefore, baseBodies.length);
    }
    if (mode === 'face-to-extrude') {
      if (typeof input.distance !== 'number' || !Number.isFinite(input.distance) || input.distance === 0) {
        return failPromote(doc, mode, dryRun, {
          code: 'VALUE',
          message: 'promote(face-to-extrude) requires a non-zero finite "distance" in mm.',
        }, volBefore, baseBodies.length);
      }
    } else {
      const angle = input.angle ?? 360;
      if (typeof angle !== 'number' || !Number.isFinite(angle) || angle <= 0 || angle > 360) {
        return failPromote(doc, mode, dryRun, {
          code: 'VALUE',
          message: 'promote(face-to-revolve) requires "angle" in (0, 360] degrees.',
        }, volBefore, baseBodies.length);
      }
    }
    if (!baseEv.ok) {
      return failPromote(doc, mode, dryRun, toRefusal(baseEv.error, 'EVAL_FAILED'), volBefore, 0);
    }
    const targetBody = resolveTargetBody(baseBodies, input.body);
    if (!targetBody) {
      return failPromote(doc, mode, dryRun, {
        code: 'NO_BODY',
        message: `promote(${mode}): target solid body not found.`,
      }, volBefore, baseBodies.length);
    }
    const foundFace = findDisplayFace(targetBody, input.face);
    if (!foundFace) {
      return failPromote(doc, mode, dryRun, {
        code: 'BAD_REFERENCE',
        message: `promote(${mode}): face "${input.face}" not found on target body.`,
        details: { face: input.face },
      }, volBefore, baseBodies.length);
    }
    if (foundFace.face.kind !== 'plane') {
      return failPromote(doc, mode, dryRun, {
        code: 'NON_PLANAR_FACE',
        message: `promote(${mode}) requires a planar face; "${input.face}" is ${foundFace.face.kind}.`,
        details: { face: input.face, faceKind: foundFace.face.kind },
      }, volBefore, baseBodies.length);
    }

    const extractedSketch = faceProfile(targetBody.mesh, foundFace.index);
    if (!extractedSketch) {
      return failPromote(doc, mode, dryRun, {
        code: 'FACE_PROFILE_FAILED',
        message: `promote(${mode}): could not extract a closed boundary loop from face "${input.face}".`,
        details: { face: input.face },
      }, volBefore, baseBodies.length);
    }

    const sketchIndex = doc.nodes.length;
    let nextDoc = withNode(doc, extractedSketch);
    const featureIndex = nextDoc.nodes.length;

    if (mode === 'face-to-extrude') {
      const dist = input.distance as number;
      nextDoc = withNode(nextDoc, {
        kind: 'extrude',
        sketch: sketchIndex,
        height: Math.abs(dist),
        ...(dist < 0 ? { flip: true } : {}),
        ...(input.symmetric ? { symmetric: true } : {}),
      } as Extract<ModelNode, { kind: 'extrude' }>);
    } else {
      const angle = input.angle ?? 360;
      const axis: 'x' | 'y' = input.axis ?? 'y';
      const offset = input.axisOffsetMm ?? 0;
      if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) {
        return failPromote(doc, mode, dryRun, {
          code: 'VALUE',
          message: 'promote(face-to-revolve): axisOffsetMm must be a non-negative finite number.',
        }, volBefore, baseBodies.length);
      }
      let origin: [number, number];
      if (input.axisOrigin) {
        if (
          input.axisOrigin.length !== 2 ||
          !Number.isFinite(input.axisOrigin[0]) ||
          !Number.isFinite(input.axisOrigin[1])
        ) {
          return failPromote(doc, mode, dryRun, {
            code: 'VALUE',
            message: 'promote(face-to-revolve): axisOrigin must be a finite [u, v] pair.',
          }, volBefore, baseBodies.length);
        }
        origin = [input.axisOrigin[0], input.axisOrigin[1]];
      } else {
        const bounds = sketchLoopBounds2D(extractedSketch);
        origin = axis === 'y' ? [round6(bounds.minU - offset), 0] : [0, round6(bounds.minV - offset)];
      }
      nextDoc = withNode(nextDoc, {
        kind: 'revolve',
        sketch: sketchIndex,
        axis,
        origin,
        angle,
      });
    }

    nextDoc = appendBooleanIfRequested(nextDoc, targetBody.ref, featureIndex, input.booleanOp);

    const nextEv = evaluateDoc(nextDoc, 0, 8, false);
    if (!nextEv.ok) {
      return failPromote(
        doc,
        mode,
        dryRun,
        toRefusal(nextEv.error, mode === 'face-to-extrude' ? 'PROMOTE_EXTRUDE_FAILED' : 'PROMOTE_REVOLVE_FAILED'),
        volBefore,
        baseBodies.length,
      );
    }
    const volAfter = totalSolidVolume(nextEv.bodies);
    const diff = buildDiff(doc, nextDoc, volBefore, volAfter);
    return {
      ok: true,
      action: 'promote',
      mode,
      dryRun,
      historyDelta: diff.historyDelta,
      addedNodeIndices: diff.addedNodes.map(n => n.index),
      addedFeatureIds: diff.addedNodes.map(n => n.id),
      bodyCount: nextEv.bodies.length,
      volumeBeforeMm3: volBefore,
      volumeAfterMm3: volAfter,
      volumeDeltaMm3: diff.volumeDeltaMm3,
      diff,
      warnings,
      refusal: null,
      doc: dryRun ? doc : nextDoc,
      details: {
        sourceFace: input.face.trim(),
        ...(mode === 'face-to-extrude'
          ? { distance: input.distance, symmetric: input.symmetric === true }
          : { angle: input.angle ?? 360, axis: input.axis ?? 'y' }),
        booleanOp: input.booleanOp ?? 'new',
      },
    };
  }

  if (mode === 'silhouettes-to-carve') {
    let nextDoc = doc;
    let sketchIndices: number[] = [];

    if (Array.isArray(input.viewSketches) && input.viewSketches.length > 0) {
      for (const idx of input.viewSketches) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= doc.nodes.length || doc.nodes[idx].kind !== 'sketch') {
          return failPromote(doc, mode, dryRun, {
            code: 'INVALID_CARVE_VIEWS',
            message: `promote(silhouettes-to-carve): viewSketches entry ${String(idx)} is not a valid sketch node index.`,
          }, volBefore, baseBodies.length);
        }
      }
      sketchIndices = [...input.viewSketches];
    } else if (Array.isArray(input.views) && input.views.length > 0) {
      for (let i = 0; i < input.views.length; i++) {
        const view = input.views[i];
        const plane = resolveNamedViewPlane(view.plane);
        let sketchNode: SketchNode;
        if (view.profile === 'rectangle') {
          if (!view.min || !view.max || view.min.length !== 2 || view.max.length !== 2) {
            return failPromote(doc, mode, dryRun, {
              code: 'INVALID_CARVE_VIEWS',
              message: `promote(silhouettes-to-carve): view[${i}] rectangle requires min and max [u, v].`,
            }, volBefore, baseBodies.length);
          }
          sketchNode = {
            kind: 'sketch',
            profile: 'rectangle',
            min: [view.min[0], view.min[1]],
            max: [view.max[0], view.max[1]],
            plane,
          };
        } else if (view.profile === 'circle') {
          if (!view.center || view.center.length !== 2 || typeof view.radius !== 'number' || !(view.radius > 0)) {
            return failPromote(doc, mode, dryRun, {
              code: 'INVALID_CARVE_VIEWS',
              message: `promote(silhouettes-to-carve): view[${i}] circle requires center [u, v] and positive radius.`,
            }, volBefore, baseBodies.length);
          }
          sketchNode = {
            kind: 'sketch',
            profile: 'circle',
            center: [view.center[0], view.center[1]],
            radius: view.radius,
            plane,
          };
        } else if (view.profile === 'polygon') {
          if (!Array.isArray(view.points) || view.points.length < 3) {
            return failPromote(doc, mode, dryRun, {
              code: 'INVALID_CARVE_VIEWS',
              message: `promote(silhouettes-to-carve): view[${i}] polygon requires at least 3 points.`,
            }, volBefore, baseBodies.length);
          }
          sketchNode = {
            kind: 'sketch',
            profile: 'polygon',
            points: view.points.map((p: readonly [number, number]) => [p[0], p[1]] as [number, number]),
            plane,
          };
        } else {
          return failPromote(doc, mode, dryRun, {
            code: 'INVALID_CARVE_VIEWS',
            message: `promote(silhouettes-to-carve): view[${i}] unsupported profile "${String(view.profile)}".`,
          }, volBefore, baseBodies.length);
        }
        sketchIndices.push(nextDoc.nodes.length);
        nextDoc = withNode(nextDoc, sketchNode);
      }
    }

    if (sketchIndices.length < 2) {
      return failPromote(doc, mode, dryRun, {
        code: 'INVALID_CARVE_VIEWS',
        message: 'promote(silhouettes-to-carve) requires at least 2 silhouette views (via viewSketches or views).',
      }, volBefore, baseBodies.length);
    }

    const carveIndex = nextDoc.nodes.length;
    nextDoc = withNode(nextDoc, {
      kind: 'carve-views',
      views: sketchIndices,
      ...(input.autoAlignCenters ? { autoAlignCenters: true } : {}),
      ...(input.extrusionMarginMM !== undefined ? { extrusionMarginMM: input.extrusionMarginMM } : {}),
      ...(input.softFilletRadius !== undefined ? { softFilletRadius: input.softFilletRadius } : {}),
    });

    const targetBody =
      input.booleanOp && input.booleanOp !== 'new' && baseEv.ok
        ? resolveTargetBody(baseBodies, input.body)
        : null;
    const effectiveBooleanOp: PromoteActionInput['booleanOp'] = targetBody?.ref ? input.booleanOp : 'new';
    if (input.booleanOp && input.booleanOp !== 'new' && !targetBody?.ref) {
      warnings.push(
        `promote(silhouettes-to-carve): requested booleanOp "${input.booleanOp}" fell back to "new" because no target solid body exists.`,
      );
    }
    nextDoc = appendBooleanIfRequested(nextDoc, targetBody?.ref, carveIndex, effectiveBooleanOp);

    const nextEv = evaluateDoc(nextDoc, 0, 8, false);
    if (!nextEv.ok) {
      return failPromote(doc, mode, dryRun, toRefusal(nextEv.error, 'PROMOTE_CARVE_FAILED'), volBefore, baseBodies.length);
    }
    const volAfter = totalSolidVolume(nextEv.bodies);
    const diff = buildDiff(doc, nextDoc, volBefore, volAfter);
    return {
      ok: true,
      action: 'promote',
      mode,
      dryRun,
      historyDelta: diff.historyDelta,
      addedNodeIndices: diff.addedNodes.map(n => n.index),
      addedFeatureIds: diff.addedNodes.map(n => n.id),
      bodyCount: nextEv.bodies.length,
      volumeBeforeMm3: volBefore,
      volumeAfterMm3: volAfter,
      volumeDeltaMm3: diff.volumeDeltaMm3,
      diff,
      warnings,
      refusal: null,
      doc: dryRun ? doc : nextDoc,
      details: {
        viewCount: sketchIndices.length,
        viewSketches: sketchIndices,
        booleanOp: effectiveBooleanOp ?? 'new',
        ...(input.softFilletRadius !== undefined ? { softFilletRadius: input.softFilletRadius } : {}),
      },
    };
  }

  return failPromote(doc, mode, dryRun, {
    code: 'VALUE',
    message: `Unsupported promote mode "${String(mode)}".`,
  }, volBefore, baseBodies.length);
}

function failInverseEdit(
  doc: StudioDoc,
  dryRun: boolean,
  refusal: VefbActionRefusal,
  volBefore: number | null = null,
  bodyCount = 0,
): InverseEditActionReceipt {
  return {
    ok: false,
    action: 'inverse_edit',
    dryRun,
    class: null,
    selectedCandidateId: null,
    targetParameter: null,
    targetFeatureId: null,
    targetNodeIndex: null,
    historyDelta: 0,
    beforeValue: null,
    afterValue: null,
    unit: null,
    reason: null,
    reasonKey: null,
    candidates: EMPTY_CANDIDATES,
    bodyCount,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volBefore,
    volumeDeltaMm3: null,
    diff: null,
    warnings: EMPTY_WARNINGS,
    refusal,
    doc,
  };
}

/**
 * Execute a typed `inverse_edit` / `reverse_edit` action via `InverseEditResolver`
 * (`Class 1 +0`, `Class 2`, `Class 3`) with verifiable receipt & `dryRun` diff preview.
 */
export function executeInverseEditAction(
  doc: StudioDoc,
  input: InverseEditActionInput,
): InverseEditActionReceipt {
  if (input.effectContract !== undefined) {
    const { effectContract, ...rest } = input;
    return runWithVefbEffectContract(
      doc,
      effectContract,
      input.dryRun === true,
      refusal => failInverseEdit(doc, input.dryRun === true, refusal, null, 0),
      effectiveDryRun => executeInverseEditAction(doc, { ...rest, dryRun: effectiveDryRun }),
    );
  }
  const dryRun = input.dryRun === true;
  const baseEv = evaluateDoc(doc, 0, 8, false);
  const baseBodies = baseEv.ok ? baseEv.bodies : [];
  const volBefore = baseEv.ok ? totalSolidVolume(baseBodies) : null;

  const hasFace = typeof input.face === 'string' && input.face.trim().length > 0;
  const hasEdge = typeof input.edge === 'string' && input.edge.trim().length > 0;
  if (hasFace === hasEdge) {
    return failInverseEdit(doc, dryRun, {
      code: 'VALUE',
      message: 'inverse_edit requires exactly one of "face" or "edge".',
    }, volBefore, baseBodies.length);
  }
  if (input.value === undefined && (typeof input.delta !== 'number' || !Number.isFinite(input.delta))) {
    return failInverseEdit(doc, dryRun, {
      code: 'VALUE',
      message: 'inverse_edit requires a finite numeric "delta" or "value".',
    }, volBefore, baseBodies.length);
  }
  if (!baseEv.ok) {
    return failInverseEdit(doc, dryRun, toRefusal(baseEv.error, 'EVAL_FAILED'), volBefore, 0);
  }

  const target: InverseEditTarget = hasFace
    ? { face: (input.face as string).trim(), ...(input.body ? { body: input.body } : {}) }
    : { edge: (input.edge as string).trim(), ...(input.body ? { body: input.body } : {}) };

  let resolution;
  try {
    resolution = resolveDirectEditInverse(
      doc,
      target,
      {
        delta: input.delta ?? 0,
        ...(input.unit ? { unit: input.unit } : {}),
        ...(input.value !== undefined ? { value: input.value } : {}),
      },
      {
        bodies: baseBodies,
        ...(input.includeDirectAlternative ? { includeDirectAlternative: true } : {}),
      },
    );
  } catch (err) {
    return failInverseEdit(doc, dryRun, toRefusal(err, 'INVERSE_EDIT_REFUSED'), volBefore, baseBodies.length);
  }

  let chosen = resolution.primary;
  if (input.candidateId !== undefined) {
    const matched = resolution.candidates.find(c => c.id === input.candidateId);
    if (!matched) {
      return failInverseEdit(doc, dryRun, {
        code: 'UNKNOWN_CANDIDATE',
        message: `inverse_edit: candidateId "${input.candidateId}" not found. Available: ${resolution.candidates.map(c => c.id).join(', ')}.`,
        details: { candidateId: input.candidateId, available: resolution.candidates.map(c => c.id) },
      }, volBefore, baseBodies.length);
    }
    chosen = matched;
  }

  const nextEv = evaluateDoc(chosen.doc, 0, 8, false);
  if (!nextEv.ok) {
    return failInverseEdit(doc, dryRun, toRefusal(nextEv.error, 'INVERSE_EDIT_EVAL_FAILED'), volBefore, baseBodies.length);
  }

  const volAfter = totalSolidVolume(nextEv.bodies);
  const warnings: string[] = [];
  if (resolution.classification === 'DIRECT_DELTA_FALLBACK') {
    warnings.push(`Fell back to Class 3 direct delta (+${chosen.nodeCountDelta} node): ${resolution.reason}`);
  } else if (resolution.classification === 'MULTI_CANDIDATE_INTENT') {
    warnings.push(
      `Multiple edit intents available (${resolution.candidates.map(c => c.id).join(', ')}); pass candidateId to override.`,
    );
  }

  const modifiedNodes: VefbActionDiffNode[] =
    chosen.kind === 'parametric'
      ? [
          {
            index: chosen.targetNodeIndex,
            id: chosen.targetFeatureId,
            kind: chosen.doc.nodes[chosen.targetNodeIndex]?.kind ?? 'unknown',
            parameter: chosen.parameterKey,
            beforeValue: chosen.previousValue ?? null,
            afterValue: chosen.nextValue ?? null,
          },
        ]
      : [];

  const diff = buildDiff(doc, chosen.doc, volBefore, volAfter, modifiedNodes);
  const candidateSummaries: InverseEditCandidateSummary[] = resolution.candidates.map(c => ({
    id: c.id,
    kind: c.kind,
    label: c.label,
    labelKey: c.labelKey,
    targetFeatureId: c.targetFeatureId,
    targetNodeIndex: c.targetNodeIndex,
    targetParameter: c.parameterKey,
    historyDelta: c.nodeCountDelta,
    beforeValue: c.previousValue ?? null,
    afterValue: c.nextValue ?? null,
    unit: c.unit,
  }));

  return {
    ok: true,
    action: 'inverse_edit',
    dryRun,
    class: resolution.classification,
    selectedCandidateId: chosen.id,
    targetParameter: chosen.parameterKey,
    targetFeatureId: chosen.targetFeatureId,
    targetNodeIndex: chosen.targetNodeIndex,
    historyDelta: chosen.nodeCountDelta,
    beforeValue: chosen.previousValue ?? null,
    afterValue: chosen.nextValue ?? null,
    unit: chosen.unit,
    reason: resolution.reason,
    reasonKey: resolution.reasonKey,
    candidates: candidateSummaries,
    bodyCount: nextEv.bodies.length,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volAfter,
    volumeDeltaMm3: diff.volumeDeltaMm3,
    diff,
    warnings,
    refusal: null,
    doc: dryRun ? doc : chosen.doc,
  };
}

function failDeleteFaceHeal(
  doc: StudioDoc,
  dryRun: boolean,
  refusal: VefbActionRefusal,
  volBefore: number | null = null,
  faceCountBefore: number | null = null,
  bodyCount = 0,
): DeleteFaceHealActionReceipt {
  return {
    ok: false,
    action: 'delete_face_heal',
    dryRun,
    healedFaceCount: 0,
    removedFaceNames: EMPTY_IDS,
    faceCountBefore,
    faceCountAfter: faceCountBefore,
    historyDelta: 0,
    addedNodeIndex: null,
    addedFeatureId: null,
    bodyCount,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volBefore,
    volumeDeltaMm3: null,
    diff: null,
    warnings: EMPTY_WARNINGS,
    refusal,
    doc,
  };
}

/**
 * Execute a typed `delete_face_heal` action routed through the `#3619` generalized
 * `deleteFacesAndHeal` kernel pipeline with verifiable receipt & `dryRun` diff preview.
 */
export function executeDeleteFaceHealAction(
  doc: StudioDoc,
  input: DeleteFaceHealActionInput,
): DeleteFaceHealActionReceipt {
  if (input.effectContract !== undefined) {
    const { effectContract, ...rest } = input;
    return runWithVefbEffectContract(
      doc,
      effectContract,
      input.dryRun === true,
      refusal => failDeleteFaceHeal(doc, input.dryRun === true, refusal, null, null, 0),
      effectiveDryRun => executeDeleteFaceHealAction(doc, { ...rest, dryRun: effectiveDryRun }),
    );
  }
  const dryRun = input.dryRun === true;
  const faces = Array.isArray(input.faces)
    ? input.faces
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map(f => f.trim())
    : [];
  const baseEv = evaluateDoc(doc, 0, 8, false);
  const baseBodies = baseEv.ok ? baseEv.bodies : [];
  const volBefore = baseEv.ok ? totalSolidVolume(baseBodies) : null;

  if (faces.length === 0) {
    return failDeleteFaceHeal(doc, dryRun, {
      code: 'VALUE',
      message: 'delete_face_heal requires a non-empty "faces" array.',
    }, volBefore, null, baseBodies.length);
  }
  if (!baseEv.ok) {
    return failDeleteFaceHeal(doc, dryRun, toRefusal(baseEv.error, 'EVAL_FAILED'), volBefore, null, 0);
  }

  const targetBody = resolveTargetBody(baseBodies, input.body);
  if (!targetBody || !targetBody.ref) {
    return failDeleteFaceHeal(doc, dryRun, {
      code: 'NO_BODY',
      message: 'delete_face_heal: target solid body not found.',
    }, volBefore, null, baseBodies.length);
  }

  const faceCountBefore = targetBody.mesh.faces.length;
  const resolvedFaces: string[] = [];
  for (const name of faces) {
    const found = findDisplayFace(targetBody, name);
    if (!found) {
      return failDeleteFaceHeal(doc, dryRun, {
        code: 'BAD_REFERENCE',
        message: `delete_face_heal: face "${name}" not found on target body.`,
        details: { face: name },
      }, volBefore, faceCountBefore, baseBodies.length);
    }
    // Preserve exact native split-face name when caller explicitly targeted a member of nativeFaces
    // (e.g. `n2.side0#2` or `[n2.side0#1, n2.side0#2]` under `expandCoaxial: false`, #3653);
    // otherwise normalize a merged curved display face to its primary native face member.
    const trimmed = name.trim();
    const matchedNative = found.face.nativeFaces?.find(nf => nf.name === trimmed)?.name;
    const canonicalName = matchedNative
      ?? found.face.nativePlaneName
      ?? found.face.nativeFaces?.[0]?.name
      ?? found.face.name;
    if (!resolvedFaces.includes(canonicalName)) {
      resolvedFaces.push(canonicalName);
    }
  }

  const addedNodeIndex = doc.nodes.length;
  const nextDoc = withNode(doc, {
    kind: 'delete-face',
    parent: targetBody.ref,
    faces: [resolvedFaces[0], ...resolvedFaces.slice(1)],
    generalized: true,
    expandCoaxial: input.expandCoaxial ?? true,
  });

  const nextEv = evaluateDoc(nextDoc, 0, 8, false);
  if (!nextEv.ok) {
    return failDeleteFaceHeal(
      doc,
      dryRun,
      toRefusal(nextEv.error, 'DELETE_FACE_HEAL_FAILED'),
      volBefore,
      faceCountBefore,
      baseBodies.length,
    );
  }

  const healedBody = nextEv.bodies.find(b => b.ref?.node === addedNodeIndex) ?? nextEv.bodies[0] ?? null;
  const faceCountAfter = healedBody ? healedBody.mesh.faces.length : null;
  const volAfter = totalSolidVolume(nextEv.bodies);
  const diff = buildDiff(doc, nextDoc, volBefore, volAfter);
  const healedFaceCount =
    faceCountAfter !== null ? Math.max(resolvedFaces.length, faceCountBefore - faceCountAfter) : resolvedFaces.length;

  return {
    ok: true,
    action: 'delete_face_heal',
    dryRun,
    healedFaceCount,
    removedFaceNames: resolvedFaces,
    faceCountBefore,
    faceCountAfter,
    historyDelta: diff.historyDelta,
    addedNodeIndex,
    addedFeatureId: featureId(nextDoc.nodes, addedNodeIndex),
    bodyCount: nextEv.bodies.length,
    volumeBeforeMm3: volBefore,
    volumeAfterMm3: volAfter,
    volumeDeltaMm3: diff.volumeDeltaMm3,
    diff,
    warnings: EMPTY_WARNINGS,
    refusal: null,
    doc: dryRun ? doc : nextDoc,
  };
}

/** Unified dispatcher for all typed V-E-F-B agent actions (`promote`, `inverse_edit`/`reverse_edit`, `delete_face_heal`, `sweep_chain`). */
export function executeVefbAgentAction(
  doc: StudioDoc,
  request: VefbAgentActionRequest,
): VefbAgentActionReceipt {
  switch (request.action) {
    case 'promote':
      return executePromoteAction(doc, request);
    case 'inverse_edit':
    case 'reverse_edit':
      return executeInverseEditAction(doc, request);
    case 'delete_face_heal':
      return executeDeleteFaceHealAction(doc, request);
    case 'sweep_chain': {
      const { effectContract, ...rest } = request;
      if (effectContract === undefined) {
        return executeSweepChainAction(doc, rest);
      }
      return runWithVefbEffectContract(
        doc,
        effectContract,
        rest.dryRun === true,
        (refusal): SweepChainActionReceipt => ({
          ok: false,
          action: 'sweep_chain',
          op: rest.op,
          dryRun: rest.dryRun === true,
          nodeIndex: rest.nodeIndex,
          featureId: null,
          stepCountBefore: null,
          stepCountAfter: null,
          historyDelta: 0,
          addedNodeIndices: EMPTY_INDICES,
          addedFeatureIds: EMPTY_IDS,
          childSweepNodeIndex: null,
          branchId: null,
          bodyCount: 0,
          volumeBeforeMm3: null,
          volumeAfterMm3: null,
          volumeDeltaMm3: null,
          chain: null,
          diff: null,
          warnings: EMPTY_WARNINGS,
          refusal,
          doc,
        }),
        effectiveDryRun => executeSweepChainAction(doc, { ...rest, dryRun: effectiveDryRun }),
      );
    }
  }
}

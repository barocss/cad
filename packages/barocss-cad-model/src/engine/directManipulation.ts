import { isFiniteTuple3 as finite3 } from '../util/math-helpers-internal.js';
// Layer 2 — Unified Human + AI Direct Manipulation & Instant3D Parametric Reverse-Edit (#113).
//
// One single source of truth shared by Studio gizmo drags, Studio AI chat, and `@barocss/cad-cli` MCP agents:
//
//   1. Direct manipulation (`classifyDocEdgeDrag`, `directMoveEdge`, `directMoveFace`, `directResizeCylinder`) classifies a
//      drag with the kernel's exact `classifyEdgeDrag` and commits it as one ordinary, undoable history node
//      (`fillet`, `chamfer`, `transform-face`, `offset-face`) with captured face/edge signatures — so a human drag,
//      an AI tool call, Undo/Redo, the History panel, and `.bcad` files all see the same deterministic edit.
//   2. Instant3D (`resolveEntityProvenance`, `applyInstant3dEdit`) resolves any persistent face or edge name back to the
//      upstream feature parameter that made it (`extrude` height, sketch rectangle edge / circle radius, `hole` radius
//      and depth, `fillet` radius, `chamfer` distance, `shell` thickness, `revolve` angle) and edits it IN PLACE: the
//      node count never changes, and a parameter-bound dimension edits the bound document parameter instead.
import {
  classifyEdgeDrag,
  type Brep,
  type CadPartSnapshot,
  type EdgeDragClassification,
  type EdgeDragIntent,
  type EdgeSelectionPropagation,
} from '@barocss/cad';
import { withNode } from '../doc/graph';
import { featureId, nodeIndexOf } from '../doc/ids';
import type { BodyRef, Dim, DirectMoveEdgeNode, ModelNode, StudioDoc } from '../doc/types';
import type { Vec3 } from '../doc/refTypes';
import { evaluateDoc, type BodyResult, type EvalResult } from './evaluate';
import { partSnapshot } from './part';
import { captureSignatures } from './references';
import { refusal } from './refusal';

// ---------------------------------------------------------------------------------------------------------------------
// Shared body + name resolution
// ---------------------------------------------------------------------------------------------------------------------

export interface DirectBodyTarget {
  /** The studio body reference (`{ node, side: 'solid' }`). */
  readonly ref: BodyRef;
  /** The kernel output id (`n<k>`). */
  readonly outputId: string;
  readonly brep: Brep;
}

/** Strips piece suffixes (`n2.side0#1` → `n2.side0`). */
export function baseFaceName(name: string): string {
  return name.replace(/#\d+/g, '');
}

/** The face names joined by an edge name (`n1.side0|n1.top` → `['n1.side0', 'n1.top']`). */
export function edgeFaceNames(edge: string): readonly string[] {
  return edge.split('|').map(s => s.trim()).filter(Boolean);
}

/**
 * Resolves the solid body the edit targets: the explicit `body`, else the body that owns `name`, else the last solid
 * output of the document. Only plain `solid` outputs (`n<k>`) are direct-manipulation targets.
 */
export function resolveDirectBody(doc: StudioDoc, snapshot: CadPartSnapshot, body?: BodyRef, name?: string): DirectBodyTarget {
  const plain = snapshot.outputs.filter(o => !o.id.includes('/'));
  const pick = (outputId: string): DirectBodyTarget | null => {
    const output = plain.find(o => o.id === outputId);
    if (!output) return null;
    const node = nodeIndexOf(doc.nodes, outputId);
    if (node < 0) return null;
    return { ref: { node, side: 'solid' }, outputId, brep: output.brep };
  };
  if (body) {
    if (body.side === 'negative' || body.side === 'positive') {
      const splitId = `${featureId(doc.nodes, body.node)}/${body.side === 'negative' ? 0 : 1}`;
      const output = snapshot.outputs.find(o => o.id === splitId);
      if (!output) throw refusal('BAD_REFERENCE', `Split body ${splitId} is not a current solid output.`);
      return { ref: { node: body.node, side: body.side }, outputId: splitId, brep: output.brep };
    }
    if (body.side !== 'solid') throw refusal('BAD_REFERENCE', `Direct manipulation targets a whole solid body (side "solid"), not "${body.side}".`);
    const hit = pick(featureId(doc.nodes, body.node));
    if (!hit) throw refusal('BAD_REFERENCE', `Body of feature ${body.node} is not a current solid output.`);
    return hit;
  }
  if (name) {
    const owner = [...plain].reverse().find(o =>
      o.brep.faces.some(f => f.name === name || (f.name !== undefined && baseFaceName(f.name) === baseFaceName(name)))
      || o.brep.edges.some(e => e.name === name));
    if (owner) {
      const hit = pick(owner.id);
      if (hit) return hit;
    }
  }
  const last = plain[plain.length - 1];
  const hit = last ? pick(last.id) : null;
  if (!hit) throw refusal('BAD_REFERENCE', 'The document has no solid body to manipulate.');
  return hit;
}

function bodiesBefore(doc: StudioDoc, provided?: readonly BodyResult[]): readonly BodyResult[] {
  if (provided) return provided;
  const ev = evaluateDoc(doc, 0, 8, false);
  if (!ev.ok) throw refusal('BAD_REFERENCE', `The document does not evaluate: ${ev.error.detail || ev.error.title}`);
  return ev.bodies;
}

function appendSigned(doc: StudioDoc, node: ModelNode, bodies?: readonly BodyResult[]): { doc: StudioDoc; nodeIndex: number } {
  const before = bodiesBefore(doc, bodies);
  const next = captureSignatures(withNode(doc, node), before);
  return { doc: next, nodeIndex: next.nodes.length - 1 };
}
const round9 = (x: number): number => {
  const r = Math.round(x * 1e9) / 1e9;
  return Object.is(r, -0) ? 0 : r;
};

// ---------------------------------------------------------------------------------------------------------------------
// 1. Direct manipulation (Layer 2 over the kernel's classifyEdgeDrag / transform-face / offset-face)
// ---------------------------------------------------------------------------------------------------------------------

export interface ClassifyDocEdgeDragInput {
  readonly edge: string;
  /** World drag vector (mm); only its direction matters for classification. */
  readonly dragVector: Vec3;
  readonly body?: BodyRef;
  readonly preferChamfer?: boolean;
  readonly snapshot?: CadPartSnapshot;
}

export interface ClassifiedDocEdgeDrag {
  readonly body: BodyRef;
  readonly edge: string;
  readonly classification: EdgeDragClassification;
}

/** Classifies a drag on a persistent edge of the current document with the kernel's exact `classifyEdgeDrag`. */
export function classifyDocEdgeDrag(doc: StudioDoc, input: ClassifyDocEdgeDragInput): ClassifiedDocEdgeDrag {
  if (typeof input.edge !== 'string' || !input.edge.includes('|')) throw refusal('BAD_REFERENCE', 'edge must be a persistent edge name such as "n1.side0|n1.top".');
  if (!finite3(input.dragVector) || Math.hypot(...input.dragVector) < 1e-12) throw refusal('VALUE', 'dragVector must be a finite non-zero [dx, dy, dz] vector.');
  const snapshot = input.snapshot ?? partSnapshot(doc);
  const target = resolveDirectBody(doc, snapshot, input.body, input.edge);
  try {
    const classification = classifyEdgeDrag(target.brep, input.edge, [...input.dragVector], {
      ...(input.preferChamfer ? { preferChamfer: true } : {}),
    });
    return { body: target.ref, edge: input.edge, classification };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw refusal('BAD_REFERENCE', `Edge drag classification refused: ${message}`);
  }
}

export interface DirectMoveEdgeInput {
  /** Single persistent edge name (convenience alias for `edges: [edge]`). */
  readonly edge?: string;
  /** One or more persistent edge names (e.g. `['n1.side0|n1.top']`). */
  readonly edges?: readonly string[];
  readonly body?: BodyRef;
  /**
   * Drag direction (world). Used to classify the intent via `classifyEdgeDrag` when `mode`/`intent` is omitted,
   * and to orient slide/translate drags.
   */
  readonly dragVector?: Vec3;
  /** Explicit kernel mode (`'translate' | 'slide' | 'tilt' | 'fillet' | 'chamfer'`). */
  readonly mode?: DirectMoveEdgeNode['mode'];
  /** Drag-classifier intent override (`'fillet' | 'chamfer' | 'slide-face' | 'tilt-face'`). */
  readonly intent?: EdgeDragIntent;
  /** Fillet radius, chamfer distance, or slide distance (mm); tilt angle in degrees. */
  readonly amount?: number;
  /** Explicit world displacement `[dx, dy, dz]` (mm) when `mode === 'translate'`. */
  readonly offset?: Vec3;
  /** Explicit signed slide/chamfer distance (mm). */
  readonly distance?: number;
  /** Alias for `distance` (mm). */
  readonly distanceMM?: number;
  /** Optional asymmetric second chamfer leg distance (mm). */
  readonly distance2?: number;
  /** Alias for `distance2` (mm). */
  readonly distance2MM?: number;
  /** Explicit tilt angle (degrees). */
  readonly angle?: number;
  /** Alias for `angle` (degrees). */
  readonly angleDeg?: number;
  /** Explicit fillet radius (mm). */
  readonly radius?: number;
  /** Alias for `radius` (mm). */
  readonly radiusMM?: number;
  /** Optional explicit adjacent face name to translate/slide/tilt. */
  readonly targetFace?: string;
  /** Optional world direction hint for `'slide'` mode. */
  readonly along?: Vec3;
  /** Optional explicit hinge pivot for `'tilt'` mode. */
  readonly pivot?: Vec3;
  /** Optional explicit hinge axis for `'tilt'` mode. */
  readonly axis?: Vec3;
  /** Edge seed propagation (`'none'`, `'tangent-chain'`, `'face-loop'`). */
  readonly propagation?: EdgeSelectionPropagation;
  /** Automatically unblend & reblend adjacent G1/G2 fillets & chamfers touching moved faces. */
  readonly autoReblend?: boolean;
  /** Optional G2 curvature-continuous fillet section. */
  readonly shape?: { readonly kind: 'g2'; readonly tension?: number };
  readonly preferChamfer?: boolean;
  /** Clamp slide distance to `classifyEdgeDrag.maxSafeDistance` instead of refusing (default: false). */
  readonly clamp?: boolean;
  readonly snapshot?: CadPartSnapshot;
  readonly bodies?: readonly BodyResult[];
}

export interface DirectEditResult {
  readonly doc: StudioDoc;
  /** Index of the single appended history node (node count grows by exactly 1). */
  readonly nodeIndex: number;
  readonly node: ModelNode;
  readonly intent: EdgeDragIntent | 'translate-edge' | 'move-face' | 'resize-cylinder';
  readonly classification?: EdgeDragClassification;
  /** The scalar amount actually committed (after optional clamping). */
  readonly amount: number;
}

/**
 * Commits a direct edge manipulation as one first-class undoable `direct-move-edge` history node powered by
 * `@barocss/cad`'s `classifyEdgeDrag` + `directMoveEdges` (supporting single edges, `tangent-chain`, `face-loop`,
 * `autoReblend`, conical rims, G1/G2 fillets, chamfers, face slides, translations, and hinged tilts).
 */
export function directMoveEdge(doc: StudioDoc, input: DirectMoveEdgeInput): DirectEditResult {
  const edges = input.edges && input.edges.length > 0
    ? [...input.edges]
    : typeof input.edge === 'string' && input.edge.length > 0
      ? [input.edge]
      : [];
  if (edges.length === 0 || edges.some(e => typeof e !== 'string' || !e.includes('|'))) {
    throw refusal('BAD_REFERENCE', 'edge/edges must contain one or more persistent edge names such as "n1.side0|n1.top".');
  }
  const primaryEdge = edges[0];
  const snapshot = input.snapshot ?? partSnapshot(doc);
  const target = resolveDirectBody(doc, snapshot, input.body, primaryEdge);
  const body = target.ref;

  let classification: EdgeDragClassification | undefined;
  if (input.dragVector) {
    classification = classifyDocEdgeDrag(doc, {
      edge: primaryEdge,
      dragVector: input.dragVector,
      body,
      snapshot,
      ...(input.preferChamfer ? { preferChamfer: true } : {}),
    }).classification;
  }

  let mode: DirectMoveEdgeNode['mode'];
  let intent: DirectEditResult['intent'];
  if (input.mode) {
    mode = input.mode;
    intent = mode === 'translate' ? 'translate-edge' : mode === 'slide' ? 'slide-face' : mode === 'tilt' ? 'tilt-face' : mode;
  } else if (input.intent) {
    intent = input.intent;
    mode = intent === 'slide-face' ? 'slide' : intent === 'tilt-face' ? 'tilt' : intent;
  } else if (classification) {
    intent = classification.intent;
    mode = intent === 'slide-face' ? 'slide' : intent === 'tilt-face' ? 'tilt' : intent;
  } else {
    throw refusal('VALUE', 'Provide either mode/intent or dragVector so the edge manipulation can be classified.');
  }

  const commonExtras = {
    ...(input.propagation ? { propagation: input.propagation } : {}),
    ...(input.autoReblend ? { autoReblend: true } : {}),
  };

  let amount: number;
  let node: DirectMoveEdgeNode;

  switch (mode) {
    case 'fillet': {
      const r = input.radius ?? input.radiusMM ?? input.amount;
      if (!(typeof r === 'number' && Number.isFinite(r) && r > 0)) {
        throw refusal('VALUE', 'Fillet requires a positive radius/amount (mm).');
      }
      amount = round9(r);
      node = {
        kind: 'direct-move-edge',
        parent: body,
        edges,
        mode: 'fillet',
        radius: amount,
        ...commonExtras,
        ...(input.shape ? { shape: { ...input.shape } } : {}),
      };
      break;
    }
    case 'chamfer': {
      const d = input.distance ?? input.distanceMM ?? input.amount;
      if (!(typeof d === 'number' && Number.isFinite(d) && d > 0)) {
        throw refusal('VALUE', 'Chamfer requires a positive distance/amount (mm).');
      }
      const d2 = input.distance2 ?? input.distance2MM;
      amount = round9(d);
      node = {
        kind: 'direct-move-edge',
        parent: body,
        edges,
        mode: 'chamfer',
        distance: amount,
        ...(d2 !== undefined ? { distance2: round9(d2) } : {}),
        ...commonExtras,
      };
      break;
    }
    case 'translate': {
      let offset: Vec3;
      if (input.offset) {
        if (!finite3(input.offset) || Math.hypot(...input.offset) < 1e-12) {
          throw refusal('VALUE', 'offset must be a finite non-zero [dx, dy, dz] vector.');
        }
        offset = input.offset.map(round9) as Vec3;
        amount = round9(Math.hypot(...offset));
      } else if (input.dragVector && typeof input.amount === 'number' && Number.isFinite(input.amount) && input.amount !== 0) {
        const L = Math.hypot(...input.dragVector);
        offset = input.dragVector.map(v => round9((v / L) * input.amount!)) as Vec3;
        amount = round9(input.amount);
      } else {
        throw refusal('VALUE', 'translate mode requires offset [dx, dy, dz] (or dragVector + amount).');
      }
      node = {
        kind: 'direct-move-edge',
        parent: body,
        edges,
        mode: 'translate',
        offset,
        ...(input.targetFace ?? classification?.targetFace ? { targetFace: input.targetFace ?? classification!.targetFace! } : {}),
        ...commonExtras,
      };
      break;
    }
    case 'slide': {
      let dist = input.distance ?? input.distanceMM ?? input.amount;
      if (!(typeof dist === 'number' && Number.isFinite(dist) && dist !== 0)) {
        throw refusal('VALUE', 'slide mode requires a finite non-zero distance/amount (mm).');
      }
      const limit = classification?.maxSafeDistance;
      if (Number.isFinite(limit) && limit! > 0 && Math.abs(dist) > limit!) {
        if (!input.clamp) {
          throw refusal('VALUE', `Slide distance ${Math.abs(dist)} mm exceeds the safe limit ${round9(limit!)} mm before the face collapses or meets a hole (pass clamp: true to clamp).`);
        }
        dist = Math.sign(dist) * limit!;
      }
      amount = round9(dist);
      const along = input.along
        ? (input.along.map(round9) as Vec3)
        : classification
          ? (classification.slideAxis.map(round9) as Vec3)
          : input.dragVector
            ? (input.dragVector.map(round9) as Vec3)
            : undefined;
      const targetFace = input.targetFace ?? classification?.targetFace ?? undefined;
      node = {
        kind: 'direct-move-edge',
        parent: body,
        edges,
        mode: 'slide',
        distance: amount,
        ...(targetFace ? { targetFace } : {}),
        ...(along ? { along } : {}),
        ...commonExtras,
      };
      break;
    }
    case 'tilt': {
      const deg = input.angle ?? input.angleDeg ?? input.amount;
      if (!(typeof deg === 'number' && Number.isFinite(deg) && deg !== 0)) {
        throw refusal('VALUE', 'tilt mode requires a finite non-zero angle/amount (degrees).');
      }
      amount = round9(deg);
      const targetFace = input.targetFace ?? classification?.targetFace ?? undefined;
      const pivot = input.pivot
        ? (input.pivot.map(round9) as Vec3)
        : targetFace && classification
          ? (farBoundaryPoint(target.brep, targetFace, classification.midpoint, classification.edgeTangent).map(round9) as Vec3)
          : undefined;
      const axis = input.axis
        ? (input.axis.map(round9) as Vec3)
        : classification
          ? (classification.edgeTangent.map(round9) as Vec3)
          : undefined;
      node = {
        kind: 'direct-move-edge',
        parent: body,
        edges,
        mode: 'tilt',
        angle: amount,
        ...(targetFace ? { targetFace } : {}),
        ...(pivot ? { pivot } : {}),
        ...(axis ? { axis } : {}),
        ...commonExtras,
      };
      break;
    }
  }

  const appended = appendSigned(doc, node, input.bodies);
  return {
    doc: appended.doc,
    nodeIndex: appended.nodeIndex,
    node: appended.doc.nodes[appended.nodeIndex],
    intent,
    ...(classification ? { classification } : {}),
    amount,
  };
}

export interface DirectMoveFaceInput {
  readonly faces: readonly string[];
  readonly body?: BodyRef;
  /** Signed push/pull distance along the face normal (mm) — commits an `offset-face` (one planar face). */
  readonly distance?: number;
  /** World translation vector (mm) — commits a `transform-face` translate (one or more faces). */
  readonly offset?: Vec3;
  readonly snapshot?: CadPartSnapshot;
  readonly bodies?: readonly BodyResult[];
}

const OFFSET_FACE_COMPATIBLE_PARENTS: ReadonlySet<ModelNode['kind']> = new Set([
  'extrude',
  'draft',
  'hole',
  'offset-face',
  'split',
  'shell',
]);

function planarFaceNormalFromBodies(bodies: readonly BodyResult[], faceName: string): Vec3 | null {
  const base = baseFaceName(faceName);
  for (const body of bodies) {
    const face = body.mesh.faces.find(f => f.name === faceName || f.name.split('+').includes(faceName))
      ?? body.mesh.faces.find(f => baseFaceName(f.name) === base);
    if (face && face.kind === 'plane') {
      const n = face.normal;
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len > 1e-12) return [n[0] / len, n[1] / len, n[2] / len];
    }
  }
  return null;
}

/**
 * Commits a planar face push/pull (`offset-face` on native box/extrude/hole/draft parents, or exact normal-directed
 * `transform-face` translate on general B-rep solids such as post-fillet/direct-move-edge bodies) or a face
 * translation (`transform-face`) as one history node.
 */
export function directMoveFace(doc: StudioDoc, input: DirectMoveFaceInput): DirectEditResult {
  if (!Array.isArray(input.faces) || !input.faces.length || input.faces.some(f => typeof f !== 'string' || !f)) {
    throw refusal('BAD_REFERENCE', 'faces must list one or more persistent face names such as "n1.top".');
  }
  const hasDistance = input.distance !== undefined, hasOffset = input.offset !== undefined;
  if (hasDistance === hasOffset) throw refusal('VALUE', 'Give exactly one of distance (push/pull along the normal) or offset (world translation).');
  const snapshot = input.snapshot ?? partSnapshot(doc);
  const target = resolveDirectBody(doc, snapshot, input.body, input.faces[0]);
  const body = target.ref;
  const before = bodiesBefore(doc, input.bodies);
  let node: ModelNode;
  let amount: number;
  if (hasDistance) {
    if (!(typeof input.distance === 'number' && Number.isFinite(input.distance) && input.distance !== 0)) throw refusal('VALUE', 'distance must be a finite non-zero number of mm.');
    if (input.faces.length !== 1) throw refusal('VALUE', 'A push/pull distance moves exactly one planar face; use offset to translate several faces.');
    const parentNode = doc.nodes[body.node];
    const useNativeOffset = parentNode !== undefined && OFFSET_FACE_COMPATIBLE_PARENTS.has(parentNode.kind);
    if (useNativeOffset) {
      node = { kind: 'offset-face', parent: body, faces: [input.faces[0]], distance: round9(input.distance) } as ModelNode;
    } else {
      const normal = planarFaceNormalFromBodies(before, input.faces[0]);
      if (!normal) {
        throw refusal('BAD_REFERENCE', `Face "${input.faces[0]}" is not a planar face; pass offset [dx, dy, dz] or use resize_cylinder for cylindrical faces.`);
      }
      const offset: Vec3 = [
        round9(normal[0] * input.distance),
        round9(normal[1] * input.distance),
        round9(normal[2] * input.distance),
      ];
      node = { kind: 'transform-face', parent: body, faces: [input.faces[0]], mode: 'translate', offset } as ModelNode;
    }
    amount = input.distance;
  } else {
    if (!finite3(input.offset) || Math.hypot(...input.offset) < 1e-12) throw refusal('VALUE', 'offset must be a finite non-zero [dx, dy, dz] vector.');
    node = { kind: 'transform-face', parent: body, faces: [...input.faces], mode: 'translate', offset: input.offset.map(round9) as Vec3 } as ModelNode;
    amount = Math.hypot(...input.offset);
  }
  const appended = appendSigned(doc, node, before);
  return { doc: appended.doc, nodeIndex: appended.nodeIndex, node: appended.doc.nodes[appended.nodeIndex], intent: 'move-face', amount };
}

export interface DirectResizeCylinderInput {
  readonly faces: readonly string[];
  readonly radius: number;
  readonly body?: BodyRef;
  readonly snapshot?: CadPartSnapshot;
  readonly bodies?: readonly BodyResult[];
}

/** Commits a cylindrical hole/boss radius change (`transform-face` resize-cylinder) as one history node. */
export function directResizeCylinder(doc: StudioDoc, input: DirectResizeCylinderInput): DirectEditResult {
  if (!Array.isArray(input.faces) || !input.faces.length) throw refusal('BAD_REFERENCE', 'faces must list the cylindrical face pieces to resize (e.g. "n2.side0#1").');
  if (!(typeof input.radius === 'number' && Number.isFinite(input.radius) && input.radius > 0)) throw refusal('VALUE', 'radius must be a positive number of mm.');
  const snapshot = input.snapshot ?? partSnapshot(doc);
  const body = resolveDirectBody(doc, snapshot, input.body, input.faces[0]).ref;
  const node = { kind: 'transform-face', parent: body, faces: [...input.faces], mode: 'resize-cylinder', radius: round9(input.radius) } as ModelNode;
  const appended = appendSigned(doc, node, input.bodies);
  return { doc: appended.doc, nodeIndex: appended.nodeIndex, node: appended.doc.nodes[appended.nodeIndex], intent: 'resize-cylinder', amount: input.radius };
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** The vertex of `faceName` farthest from the edge line (through `mid` along `tangent`): the tilt hinge. */
function farBoundaryPoint(brep: Brep, faceName: string, mid: readonly number[], tangent: readonly number[]): Vec3 {
  const face = brep.faces.find(f => f.name === faceName);
  if (!face) throw refusal('BAD_REFERENCE', `Face ${faceName} is not on the body.`);
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const vertices = new Map(brep.vertices.map(v => [v.id, v.point]));
  let best: Vec3 | null = null, bestD = -1;
  for (const loopId of face.loops) {
    for (const coId of loops.get(loopId)?.coedges ?? []) {
      const edge = edges.get(coedges.get(coId)?.edge ?? '');
      for (const vid of edge?.vertices ?? []) {
        const p = vertices.get(vid);
        if (!p) continue;
        const d = [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]];
        const along = dot3(d, tangent);
        const perp = Math.hypot(d[0] - along * tangent[0], d[1] - along * tangent[1], d[2] - along * tangent[2]);
        if (perp > bestD) { bestD = perp; best = [p[0], p[1], p[2]]; }
      }
    }
  }
  if (!best) throw refusal('BAD_REFERENCE', `Face ${faceName} has no boundary vertices.`);
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Instant3D upstream provenance & in-place reverse edit
// ---------------------------------------------------------------------------------------------------------------------

export type Instant3dBinding =
  | { readonly kind: 'literal' }
  | { readonly kind: 'parameter'; readonly name: string; readonly scale: number; readonly offset: number }
  | { readonly kind: 'expression'; readonly expr: string };

export interface Instant3dParameter {
  /** Stable key within the feature: `height`, `from`, `radius`, `depth`, `distance`, `thickness`, `angle`, `min.x`, `max.y` … */
  readonly key: string;
  readonly label: string;
  readonly role: string;
  readonly nodeIndex: number;
  readonly featureId: string;
  readonly nodeKind: string;
  /** Path of the value inside the node (`['height']`, `['max', 0]`). */
  readonly path: readonly (string | number)[];
  /** Current resolved value (mm or degrees); NaN when it cannot be read. */
  readonly value: number;
  readonly unit: 'mm' | 'deg';
  readonly min?: number;
  readonly binding: Instant3dBinding;
  /** World direction in which the value increases (for drawing a drag handle), when known. */
  readonly dragAxis?: Vec3;
  /** A second value moved together by `factor × delta` (an extrude's bottom face keeps its top fixed). */
  readonly couple?: { readonly path: readonly (string | number)[]; readonly factor: number };
  /** False when the value is bound to an expression (edit the parameters instead). */
  readonly editable: boolean;
}

export interface EntityProvenance {
  readonly face?: string;
  readonly edge?: string;
  /** The face names the entity resolves through, most specific (latest feature) first. */
  readonly sources: readonly { readonly face: string; readonly featureId: string; readonly nodeIndex: number; readonly nodeKind: string }[];
  readonly parameters: readonly Instant3dParameter[];
  readonly editable: boolean;
  readonly reason?: string;
}

export interface EntityRef {
  readonly face?: string;
  readonly edge?: string;
}

const AXIS: Readonly<Record<'x' | 'y' | 'z', Vec3>> = Object.freeze({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });

function bindingOf(value: unknown): Instant3dBinding {
  if (typeof value === 'number') return { kind: 'literal' };
  if (value && typeof value === 'object' && 'parameter' in value && typeof (value as { parameter: unknown }).parameter === 'string') {
    const v = value as { parameter: string; scale?: number; offset?: number };
    return { kind: 'parameter', name: v.parameter, scale: v.scale ?? 1, offset: v.offset ?? 0 };
  }
  if (value && typeof value === 'object' && 'expr' in value) return { kind: 'expression', expr: String((value as { expr: unknown }).expr) };
  return { kind: 'literal' };
}

function readAt(node: unknown, path: readonly (string | number)[]): unknown {
  let cur: unknown = node;
  for (const k of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

function resolveValue(value: unknown, parameters: Readonly<Record<string, number>>, fallback?: number): number {
  if (value === undefined) return fallback ?? NaN;
  const b = bindingOf(value);
  if (b.kind === 'literal') return typeof value === 'number' ? value : NaN;
  if (b.kind === 'parameter') {
    const p = parameters[b.name];
    return typeof p === 'number' ? b.scale * p + b.offset : NaN;
  }
  return NaN;
}

function param(
  doc: StudioDoc,
  nodeIndex: number,
  spec: { key: string; label: string; role: string; path: readonly (string | number)[]; unit?: 'mm' | 'deg'; min?: number; dragAxis?: Vec3; fallback?: number; couple?: Instant3dParameter['couple'] },
): Instant3dParameter {
  const node = doc.nodes[nodeIndex];
  const raw = readAt(node, spec.path);
  const binding = bindingOf(raw);
  return {
    key: spec.key,
    label: spec.label,
    role: spec.role,
    nodeIndex,
    featureId: featureId(doc.nodes, nodeIndex),
    nodeKind: node.kind,
    path: spec.path,
    value: resolveValue(raw, doc.parameters ?? {}, spec.fallback),
    unit: spec.unit ?? 'mm',
    ...(spec.min !== undefined ? { min: spec.min } : {}),
    binding,
    ...(spec.dragAxis ? { dragAxis: spec.dragAxis } : {}),
    ...(spec.couple ? { couple: spec.couple } : {}),
    editable: binding.kind !== 'expression',
  };
}

const RECT_SIDES: readonly { readonly path: readonly (string | number)[]; readonly key: string; readonly axis: Vec3; readonly label: string }[] = Object.freeze([
  Object.freeze({ path: Object.freeze(['min', 1]), key: 'min.y', axis: AXIS.y, label: 'Sketch rectangle edge (min Y)' }),
  Object.freeze({ path: Object.freeze(['max', 0]), key: 'max.x', axis: AXIS.x, label: 'Sketch rectangle edge (max X)' }),
  Object.freeze({ path: Object.freeze(['max', 1]), key: 'max.y', axis: AXIS.y, label: 'Sketch rectangle edge (max Y)' }),
  Object.freeze({ path: Object.freeze(['min', 0]), key: 'min.x', axis: AXIS.x, label: 'Sketch rectangle edge (min X)' }),
]);

/** Whether a sketch lies on the default XY plane (no explicit plane), so its local axes are world axes. */
function onDefaultPlane(node: ModelNode): boolean {
  const n = node as { plane?: unknown; planeRef?: unknown; on?: unknown };
  return n.plane === undefined && n.planeRef === undefined && n.on === undefined;
}

/** The upstream parameters behind one face of feature `nodeIndex`. */
function faceParameters(doc: StudioDoc, nodeIndex: number, tag: string): { params: Instant3dParameter[]; reason?: string } {
  const node = doc.nodes[nodeIndex] as ModelNode & Record<string, unknown>;
  switch (node.kind) {
    case 'extrude': {
      const xy = node.sketch !== undefined && doc.nodes[node.sketch as number] ? onDefaultPlane(doc.nodes[node.sketch as number]) : false;
      if (tag === 'top') {
        return { params: [param(doc, nodeIndex, { key: 'height', label: 'Extrude height', role: 'extrude-height', path: ['height'], min: 1e-6, ...(xy ? { dragAxis: AXIS.z } : {}) })] };
      }
      if (tag === 'bottom') {
        return {
          params: [param(doc, nodeIndex, {
            key: 'height', label: 'Extrude height (from bottom face, top fixed)', role: 'extrude-bottom', path: ['height'], min: 1e-6,
            ...(xy ? { dragAxis: [0, 0, -1] as Vec3 } : {}), couple: { path: ['from'], factor: -1 },
          })],
        };
      }
      const side = /^side(\d+)$/.exec(tag);
      if (side) {
        const sketchIndex = node.sketch as number;
        const sketch = doc.nodes[sketchIndex] as (ModelNode & Record<string, unknown>) | undefined;
        if (!sketch || sketch.kind !== 'sketch') return { params: [], reason: `Extrude ${featureId(doc.nodes, nodeIndex)} has no plain sketch to edit.` };
        const k = Number(side[1]);
        const sketchXY = onDefaultPlane(sketch);
        if (sketch.profile === 'rectangle' && k < 4) {
          const s = RECT_SIDES[k];
          return { params: [param(doc, sketchIndex, { key: s.key, label: s.label, role: 'sketch-rectangle-edge', path: s.path, ...(sketchXY ? { dragAxis: s.axis } : {}) })] };
        }
        if (sketch.profile === 'circle') {
          return { params: [param(doc, sketchIndex, { key: 'radius', label: 'Sketch circle radius', role: 'sketch-circle-radius', path: ['radius'], min: 1e-6 })] };
        }
        return { params: [], reason: `Sketch ${featureId(doc.nodes, sketchIndex)} (${String(sketch.profile)}) side ${k} has no single editable dimension.` };
      }
      return { params: [], reason: `Extrude face tag "${tag}" is not editable.` };
    }
    case 'hole': {
      const params = [param(doc, nodeIndex, { key: 'radius', label: 'Hole radius', role: 'hole-radius', path: ['radius'], min: 1e-6 })];
      if (node.depth !== undefined) params.push(param(doc, nodeIndex, { key: 'depth', label: 'Hole depth', role: 'hole-depth', path: ['depth'], min: 1e-6 }));
      return { params };
    }
    case 'fillet':
      if (node.radius === undefined) return { params: [], reason: 'A variable-radius fillet has no single radius to edit.' };
      return { params: [param(doc, nodeIndex, { key: 'radius', label: 'Fillet radius', role: 'fillet-radius', path: ['radius'], min: 1e-6 })] };
    case 'chamfer':
      return { params: [param(doc, nodeIndex, { key: 'distance', label: 'Chamfer distance', role: 'chamfer-distance', path: ['distance'], min: 1e-6 })] };
    case 'shell':
      return { params: [param(doc, nodeIndex, { key: 'thickness', label: 'Shell thickness', role: 'shell-thickness', path: ['thickness'], min: 1e-6 })] };
    case 'revolve':
      return { params: [param(doc, nodeIndex, { key: 'angle', label: 'Revolve angle', role: 'revolve-angle', path: ['angle'], unit: 'deg', min: 1e-6 })] };
    case 'offset-face':
      if (typeof node.distance !== 'number') return { params: [], reason: 'An offset-to-plane face has no distance to edit.' };
      return { params: [param(doc, nodeIndex, { key: 'distance', label: 'Push/pull distance', role: 'offset-face-distance', path: ['distance'] })] };
    case 'transform-face':
      if (node.mode === 'resize-cylinder') return { params: [param(doc, nodeIndex, { key: 'radius', label: 'Resized cylinder radius', role: 'resize-cylinder-radius', path: ['radius'], min: 1e-6 })] };
      if (node.mode === 'normal-offset') return { params: [param(doc, nodeIndex, { key: 'distance', label: 'Normal offset', role: 'transform-face-distance', path: ['distance'] })] };
      if (node.mode === 'rotate') return { params: [param(doc, nodeIndex, { key: 'angle', label: 'Tilt angle', role: 'transform-face-angle', path: ['angle'], unit: 'deg' })] };
      return { params: [], reason: 'A face translation has a vector, not a single dimension.' };
    case 'direct-move-edge':
      if (node.mode === 'fillet') return { params: [param(doc, nodeIndex, { key: 'radius', label: 'Direct edge fillet radius', role: 'direct-edge-fillet-radius', path: ['radius'], min: 1e-6 })] };
      if (node.mode === 'chamfer') return { params: [param(doc, nodeIndex, { key: 'distance', label: 'Direct edge chamfer distance', role: 'direct-edge-chamfer-distance', path: ['distance'], min: 1e-6 })] };
      if (node.mode === 'slide') return { params: [param(doc, nodeIndex, { key: 'distance', label: 'Direct edge slide distance', role: 'direct-edge-slide-distance', path: ['distance'] })] };
      if (node.mode === 'tilt') return { params: [param(doc, nodeIndex, { key: 'angle', label: 'Direct edge tilt angle', role: 'direct-edge-tilt-angle', path: ['angle'], unit: 'deg' })] };
      return { params: [], reason: 'A direct edge translation has a 3D offset vector, not a single scalar dimension.' };
    default:
      return { params: [], reason: `Feature kind "${node.kind}" has no Instant3D parameters.` };
  }
}

/**
 * Resolves a persistent face (`n1.top`, `n2.side0#1`) or edge (`n1.side0|n1.top`) name to the upstream feature
 * parameters that made it. Accepts either `(doc, ref)` or `(doc, evaluated, ref)` so Studio and MCP share one API.
 */
export function resolveEntityProvenance(doc: StudioDoc, ref: EntityRef): EntityProvenance;
export function resolveEntityProvenance(
  doc: StudioDoc,
  evaluated: EvalResult | CadPartSnapshot | null | undefined,
  ref: EntityRef,
): EntityProvenance;
export function resolveEntityProvenance(
  doc: StudioDoc,
  refOrEvaluated: EntityRef | EvalResult | CadPartSnapshot | null | undefined,
  maybeRef?: EntityRef,
): EntityProvenance {
  const ref: EntityRef = maybeRef !== undefined
    ? maybeRef
    : (refOrEvaluated && typeof refOrEvaluated === 'object' && ('face' in refOrEvaluated || 'edge' in refOrEvaluated))
      ? (refOrEvaluated as EntityRef)
      : {};
  const names = ref.edge !== undefined ? edgeFaceNames(ref.edge) : ref.face !== undefined ? [ref.face] : [];
  if (!names.length) throw refusal('BAD_REFERENCE', 'Give a persistent face or edge name.');
  const sources: { face: string; featureId: string; nodeIndex: number; nodeKind: string; tag: string }[] = [];
  for (const raw of names) {
    const name = baseFaceName(raw), dot = name.indexOf('.');
    if (dot <= 0) continue;
    const id = name.slice(0, dot), tag = name.slice(dot + 1);
    const nodeIndex = nodeIndexOf(doc.nodes, id);
    if (nodeIndex < 0) continue;
    if (!sources.some(s => s.face === name)) sources.push({ face: name, featureId: id, nodeIndex, nodeKind: doc.nodes[nodeIndex].kind, tag });
  }
  if (!sources.length) {
    return { ...ref, sources: [], parameters: [], editable: false, reason: `No current feature made ${ref.edge ?? ref.face}.` };
  }
  sources.sort((a, b) => b.nodeIndex - a.nodeIndex || (a.tag.startsWith('side') ? -1 : 0) - (b.tag.startsWith('side') ? -1 : 0));
  const parameters: Instant3dParameter[] = [];
  const reasons: string[] = [];
  for (const s of sources) {
    const out = faceParameters(doc, s.nodeIndex, s.tag);
    if (out.reason) reasons.push(out.reason);
    for (const p of out.params) {
      if (!parameters.some(q => q.nodeIndex === p.nodeIndex && q.key === p.key && q.role === p.role)) parameters.push(p);
    }
  }
  const editable = parameters.some(p => p.editable);
  return {
    ...ref,
    sources: sources.map(({ tag: _tag, ...rest }) => rest),
    parameters,
    editable,
    ...(editable ? {} : { reason: reasons[0] ?? 'No editable upstream dimension.' }),
  };
}

export type Instant3dEdit = { readonly value: number } | { readonly delta: number };

export interface Instant3dEditResult {
  readonly doc: StudioDoc;
  readonly parameter: Instant3dParameter;
  readonly previous: number;
  readonly next: number;
  /** `'node'` when the feature value changed in place, `'parameter'` when a bound document parameter changed. */
  readonly target: 'node' | 'parameter';
  readonly parameterName?: string;
}

function writeAt<T>(node: T, path: readonly (string | number)[], value: Dim): T {
  const out = structuredClone(node) as Record<string | number, unknown>;
  let cur: Record<string | number, unknown> = out;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (cur[k] === undefined) cur[k] = typeof path[i + 1] === 'number' ? [] : {};
    cur = cur[k] as Record<string | number, unknown>;
  }
  cur[path[path.length - 1]] = value;
  return out as T;
}

/**
 * Applies an Instant3D drag/type-in to the upstream parameter IN PLACE (no history node is added): a literal value is
 * rewritten on its node, a linear parameter binding (`scale · p + offset`) solves for and sets the document parameter,
 * and an expression is refused. Coupled values (an extrude bottom keeping its top) move by `factor × delta`.
 */
export function applyInstant3dEdit(doc: StudioDoc, target: Instant3dParameter | { readonly nodeIndex: number; readonly path: readonly (string | number)[] }, edit: Instant3dEdit): Instant3dEditResult {
  const parameter: Instant3dParameter = 'key' in target ? target : (() => {
    const node = doc.nodes[target.nodeIndex];
    if (!node) throw refusal('BAD_REFERENCE', `No feature at index ${target.nodeIndex}.`);
    return param(doc, target.nodeIndex, { key: target.path.join('.'), label: target.path.join('.'), role: 'custom', path: target.path });
  })();
  const node = doc.nodes[parameter.nodeIndex];
  if (!node || featureId(doc.nodes, parameter.nodeIndex) !== parameter.featureId) {
    throw refusal('BAD_REFERENCE', `Feature ${parameter.featureId} moved or no longer exists; resolve the entity again.`);
  }
  const raw = readAt(node, parameter.path);
  const binding = bindingOf(raw);
  const previous = resolveValue(raw, doc.parameters ?? {}, parameter.couple ? undefined : 0);
  if (!Number.isFinite(previous)) throw refusal('VALUE', `${parameter.label} cannot be read as a number.`);
  const next = 'value' in edit ? edit.value : previous + edit.delta;
  if (!(typeof next === 'number' && Number.isFinite(next))) throw refusal('VALUE', 'The edited value must be a finite number.');
  if (parameter.min !== undefined && !(next >= parameter.min)) throw refusal('VALUE', `${parameter.label} must be at least ${parameter.min} ${parameter.unit} (got ${round9(next)}).`);
  const delta = next - previous;
  if (binding.kind === 'expression') {
    throw refusal('VALUE', `${parameter.label} is the expression "${binding.expr}": edit its parameters instead.`);
  }

  let out: StudioDoc;
  let resultTarget: 'node' | 'parameter';
  let parameterName: string | undefined;
  if (binding.kind === 'parameter') {
    if (!(Math.abs(binding.scale) > 1e-12)) throw refusal('VALUE', `${parameter.label} is bound with a zero scale.`);
    const p = (next - binding.offset) / binding.scale;
    out = { ...doc, parameters: { ...(doc.parameters ?? {}), [binding.name]: round9(p) } };
    resultTarget = 'parameter';
    parameterName = binding.name;
  } else {
    let updated = writeAt(node, parameter.path, round9(next));
    if (parameter.couple) {
      const coupledRaw = readAt(node, parameter.couple.path);
      const coupledBinding = bindingOf(coupledRaw);
      if (coupledRaw !== undefined && coupledBinding.kind !== 'literal') {
        throw refusal('VALUE', `${parameter.label} moves ${parameter.couple.path.join('.')}, which is bound to a parameter or expression.`);
      }
      const coupled = (typeof coupledRaw === 'number' ? coupledRaw : 0) + parameter.couple.factor * delta;
      updated = writeAt(updated, parameter.couple.path, round9(coupled));
    }
    out = { ...doc, nodes: doc.nodes.map((n, i) => (i === parameter.nodeIndex ? updated : n)) };
    resultTarget = 'node';
  }
  return {
    doc: out,
    parameter: { ...parameter, value: next },
    previous,
    next,
    target: resultTarget,
    ...(parameterName ? { parameterName } : {}),
  };
}

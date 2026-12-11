// Explicit Fixed-Plane detachment & Plane Repair recovery (#2173 Part 1).
//
// When a sketch's construction plane (`planeRef`) or a face-backed `offset-plane` loses its upstream
// reference (suppressed, deleted, or face removed after an edit), the engine never silently guesses
// a nearby parallel face. Instead, callers inspect the attachment state and either:
// 1. Freeze the feature onto an explicit world `DocPlane` ("Use fixed plane"), preserving its exact
//    last-evaluated or caller-supplied coordinates without upstream face/plane dependencies; or
// 2. Explicitly rebind the sketch to another valid construction plane (`rebindSketchPlaneRef`).
import type { Brep } from '@barocss/cad';
import { prefixDoc } from '../doc/graph';
import { bodyNodeOf, featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import {
  isConstructionPlaneNode,
  type DocPlane,
  type ModelNode,
  type StudioDoc,
} from '../doc/types';
import { evaluateConstructionPlaneNode } from './constructionPlanes';
import { partBreps } from './evaluate';

export type PlaneAttachmentStatus =
  | 'ok'
  | 'broken-plane-ref'
  | 'suppressed-plane-ref'
  | 'broken-face-source';

export interface PlaneAttachmentDiagnostic {
  readonly nodeIndex: number;
  readonly nodeKind: 'sketch' | 'offset-plane';
  readonly status: PlaneAttachmentStatus;
  /** Human-readable description of the current plane or face attachment (e.g. "Offset plane (#2)", "Face n1.top"). */
  readonly sourceLabel: string;
  /** Clear explanation when broken/suppressed, or summary when healthy. */
  readonly reason: string;
  /** Whether a concrete world plane is available to freeze immediately via `detachNodeToFixedPlane`. */
  readonly canFreezeFixedPlane: boolean;
  /** Evaluated or cached world `DocPlane` ready for fixed-plane detachment; null when unavailable. */
  readonly fallbackPlane: DocPlane | null;
}

export interface InspectPlaneAttachmentOptions {
  /** Optional last known world `DocPlane` captured before the upstream reference broke. */
  readonly lastKnownPlane?: DocPlane;
}

function clonePlane(p: DocPlane): DocPlane {
  return {
    origin: [p.origin[0], p.origin[1], p.origin[2]],
    normal: [p.normal[0], p.normal[1], p.normal[2]],
    xAxis: [p.xAxis[0], p.xAxis[1], p.xAxis[2]],
  };
}

function finiteVec3(v: readonly number[] | undefined): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

function validDocPlane(p: DocPlane | undefined): p is DocPlane {
  if (!p) return false;
  if (!finiteVec3(p.origin) || !finiteVec3(p.normal) || !finiteVec3(p.xAxis)) return false;
  const nLen = Math.hypot(p.normal[0], p.normal[1], p.normal[2]);
  const xLen = Math.hypot(p.xAxis[0], p.xAxis[1], p.xAxis[2]);
  return nLen > 1e-9 && xLen > 1e-9;
}

function buildBrepsByFeatureId(doc: StudioDoc, upToIndex: number): Map<string, Brep> | undefined {
  try {
    const items = partBreps(prefixDoc(doc, upToIndex));
    if (!items.length) return undefined;
    const map = new Map<string, Brep>();
    for (const item of items) {
      const ref = bodyNodeOf(doc.nodes, item.key);
      const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
      const outId = ref?.side === 'negative' ? `${feature}/0`
        : ref?.side === 'positive' ? `${feature}/1`
          : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
            : feature;
      map.set(outId, item.brep);
      map.set(feature, item.brep);
    }
    return map;
  } catch {
    return undefined;
  }
}

function tryEvaluateConstructionPlane(doc: StudioDoc, planeIndex: number): DocPlane | null {
  try {
    const breps = buildBrepsByFeatureId(doc, planeIndex);
    const evaluated = evaluateConstructionPlaneNode(doc, planeIndex, undefined, breps);
    return validDocPlane(evaluated.plane) ? clonePlane(evaluated.plane) : null;
  } catch {
    return null;
  }
}

/**
 * Inspects whether a `sketch` (with `planeRef` / face association) or face/plane-backed `offset-plane`
 * has a healthy or broken upstream plane attachment, and returns the exact world `DocPlane` available
 * for explicit "Use fixed plane" detachment without guessing a nearby parallel face.
 */
export function inspectPlaneAttachment(
  doc: StudioDoc,
  index: number,
  options: InspectPlaneAttachmentOptions = {},
): PlaneAttachmentDiagnostic | null {
  const node = doc.nodes[index];
  if (!node) return null;

  if (node.kind === 'sketch') {
    if (node.planeRef === undefined) return null;
    const refIdx = node.planeRef;
    const target = Number.isInteger(refIdx) && refIdx >= 0 && refIdx < index ? doc.nodes[refIdx] : undefined;
    const cachedPlane = validDocPlane(options.lastKnownPlane)
      ? clonePlane(options.lastKnownPlane)
      : validDocPlane(node.plane)
        ? clonePlane(node.plane)
        : null;

    if (!target || !isConstructionPlaneNode(target)) {
      return {
        nodeIndex: index,
        nodeKind: 'sketch',
        status: 'broken-plane-ref',
        sourceLabel: `Missing plane (feature ${refIdx + 1})`,
        reason: `Referenced construction plane (feature ${refIdx + 1}) is missing. Detach to a fixed plane or rebind to another plane.`,
        canFreezeFixedPlane: cachedPlane !== null,
        fallbackPlane: cachedPlane,
      };
    }

    const label = featureLabel(target, refIdx, doc.nodes);
    if (target.suppressed || target.held) {
      return {
        nodeIndex: index,
        nodeKind: 'sketch',
        status: 'suppressed-plane-ref',
        sourceLabel: `${label} (suppressed)`,
        reason: `Referenced construction plane "${label}" is suppressed. Detach to a fixed plane or unsuppress the plane.`,
        canFreezeFixedPlane: cachedPlane !== null,
        fallbackPlane: cachedPlane,
      };
    }

    const livePlane = tryEvaluateConstructionPlane(doc, refIdx);
    if (!livePlane) {
      return {
        nodeIndex: index,
        nodeKind: 'sketch',
        status: 'broken-face-source',
        sourceLabel: label,
        reason: `Referenced construction plane "${label}" could not evaluate its upstream face. Detach to a fixed plane or repair the plane.`,
        canFreezeFixedPlane: cachedPlane !== null,
        fallbackPlane: cachedPlane,
      };
    }

    return {
      nodeIndex: index,
      nodeKind: 'sketch',
      status: 'ok',
      sourceLabel: label,
      reason: `Attached to ${label}.`,
      canFreezeFixedPlane: true,
      fallbackPlane: livePlane,
    };
  }

  if (node.kind === 'offset-plane') {
    if (node.source.kind === 'plane') return null;
    const cachedPlane = validDocPlane(options.lastKnownPlane) ? clonePlane(options.lastKnownPlane) : null;
    const sourceLabel = node.source.kind === 'face'
      ? `Face ${node.source.faces[0] ?? '(none)'}`
      : (() => {
          const refNode = doc.nodes[node.source.planeRef];
          return refNode && isConstructionPlaneNode(refNode)
            ? featureLabel(refNode, node.source.planeRef, doc.nodes)
            : `Missing plane (feature ${node.source.planeRef + 1})`;
        })();

    if (node.source.kind === 'plane-ref') {
      const refIdx = node.source.planeRef;
      const refNode = Number.isInteger(refIdx) && refIdx >= 0 && refIdx < index ? doc.nodes[refIdx] : undefined;
      if (!refNode || !isConstructionPlaneNode(refNode)) {
        return {
          nodeIndex: index,
          nodeKind: 'offset-plane',
          status: 'broken-plane-ref',
          sourceLabel,
          reason: `Base construction plane (feature ${refIdx + 1}) is missing. Detach to a fixed plane to preserve coordinates.`,
          canFreezeFixedPlane: cachedPlane !== null,
          fallbackPlane: cachedPlane,
        };
      }
      if (refNode.suppressed || refNode.held) {
        return {
          nodeIndex: index,
          nodeKind: 'offset-plane',
          status: 'suppressed-plane-ref',
          sourceLabel: `${sourceLabel} (suppressed)`,
          reason: `Base construction plane "${sourceLabel}" is suppressed. Detach to a fixed plane or unsuppress it.`,
          canFreezeFixedPlane: cachedPlane !== null,
          fallbackPlane: cachedPlane,
        };
      }
    }

    const livePlane = tryEvaluateConstructionPlane(doc, index);
    if (!livePlane) {
      return {
        nodeIndex: index,
        nodeKind: 'offset-plane',
        status: 'broken-face-source',
        sourceLabel,
        reason: `Offset plane source (${sourceLabel}) is no longer available. Detach to a fixed plane to preserve its position.`,
        canFreezeFixedPlane: cachedPlane !== null,
        fallbackPlane: cachedPlane,
      };
    }

    return {
      nodeIndex: index,
      nodeKind: 'offset-plane',
      status: 'ok',
      sourceLabel,
      reason: `Offset from ${sourceLabel}.`,
      canFreezeFixedPlane: true,
      fallbackPlane: livePlane,
    };
  }

  return null;
}

export type DetachFixedPlaneResult =
  | { readonly doc: StudioDoc; readonly plane: DocPlane }
  | { readonly error: string };

/**
 * Explicitly detaches a `sketch` (bound via `planeRef` or `association`) or `offset-plane` (bound via
 * `face` or `plane-ref`) onto a frozen world `DocPlane` ("Use fixed plane").
 * Never silently guesses an unrelated parallel face: requires either a live evaluated plane, the node's
 * own cached `plane`, or an explicitly supplied `fixedPlane`.
 */
export function detachNodeToFixedPlane(
  doc: StudioDoc,
  index: number,
  fixedPlane?: DocPlane,
): DetachFixedPlaneResult {
  const node = doc.nodes[index];
  if (!node) return { error: `Feature ${index + 1} does not exist.` };

  if (node.kind === 'sketch') {
    const diag = inspectPlaneAttachment(doc, index, fixedPlane ? { lastKnownPlane: fixedPlane } : {});
    const resolved = validDocPlane(fixedPlane)
      ? clonePlane(fixedPlane)
      : diag?.fallbackPlane ?? (validDocPlane(node.plane) ? clonePlane(node.plane) : null);
    if (!resolved) {
      return {
        error: 'Cannot freeze to a fixed plane because no last-known plane coordinates are available. Choose a replacement plane explicitly.',
      };
    }
    const nextSketch: Extract<ModelNode, { kind: 'sketch' }> = { ...node, plane: resolved };
    delete nextSketch.planeRef;
    if (nextSketch.association) delete nextSketch.association;
    if (nextSketch.held) {
      delete nextSketch.held;
      delete nextSketch.suppressed;
    }
    const nodes: ModelNode[] = doc.nodes.map((n, i) => (i === index ? nextSketch : n));
    return { doc: { ...doc, nodes }, plane: resolved };
  }

  if (node.kind === 'offset-plane') {
    const diag = inspectPlaneAttachment(doc, index, fixedPlane ? { lastKnownPlane: fixedPlane } : {});
    const resolved = validDocPlane(fixedPlane) ? clonePlane(fixedPlane) : diag?.fallbackPlane ?? null;
    if (!resolved) {
      return {
        error: 'Cannot freeze offset plane because no last-known plane coordinates are available. Choose a replacement face or datum plane explicitly.',
      };
    }
    const nextOffset: Extract<ModelNode, { kind: 'offset-plane' }> = {
      ...node,
      source: { kind: 'plane', plane: resolved },
      offset: 0,
      ...(node.flip ? { flip: false } : {}),
    };
    if (nextOffset.held) {
      delete nextOffset.held;
      delete nextOffset.suppressed;
    }
    const nodes: ModelNode[] = doc.nodes.map((n, i) => (i === index ? nextOffset : n));
    return { doc: { ...doc, nodes }, plane: resolved };
  }

  return { error: `Feature "${featureLabel(node, index, doc.nodes)}" does not support fixed-plane detachment.` };
}

/**
 * Rebinds a `sketch` node to a valid earlier non-suppressed construction plane (`planeRef < index`),
 * clearing any fixed `plane` override and held state.
 */
export function rebindSketchPlaneRef(
  doc: StudioDoc,
  index: number,
  planeRef: number,
): { readonly doc: StudioDoc } | { readonly error: string } {
  const node = doc.nodes[index];
  if (!node || node.kind !== 'sketch') {
    return { error: `Feature ${index + 1} is not a sketch.` };
  }
  if (!Number.isInteger(planeRef) || planeRef < 0 || planeRef >= index) {
    return { error: `Plane reference ${planeRef + 1} must be an earlier construction plane.` };
  }
  const target = doc.nodes[planeRef];
  if (!target || !isConstructionPlaneNode(target)) {
    return { error: `Feature ${planeRef + 1} is not a construction plane.` };
  }
  if (target.suppressed || target.held) {
    return { error: `Construction plane "${featureLabel(target, planeRef, doc.nodes)}" is suppressed.` };
  }
  const nextSketch: Extract<ModelNode, { kind: 'sketch' }> = { ...node, planeRef };
  delete nextSketch.plane;
  if (nextSketch.held) {
    delete nextSketch.held;
    delete nextSketch.suppressed;
  }
  const nodes: ModelNode[] = doc.nodes.map((n, i) => (i === index ? nextSketch : n));
  return { doc: { ...doc, nodes } };
}

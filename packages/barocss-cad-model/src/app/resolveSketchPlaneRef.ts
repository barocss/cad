import type { Brep } from '@barocss/cad';
import { prefixDoc } from '../doc/graph';
import { bodyNodeOf, featureId } from '../doc/ids';
import type { DocPlane, SketchNode, StudioDoc } from '../doc/types';
import { evaluateConstructionPlaneNode } from '../engine/constructionPlanes';
import { partBreps } from '../engine/evaluate';

const prefixBrepCache = new WeakMap<StudioDoc, Map<number, Map<string, Brep>>>();

function buildPrefixBrepMap(doc: StudioDoc, planeRef: number): Map<string, Brep> | undefined {
  const planeNode = doc.nodes[planeRef];
  const prefix = planeNode ? prefixDoc(doc, planeRef) : doc;
  const items = partBreps(prefix);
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
}

function prefixUnchanged(a: StudioDoc, b: StudioDoc, count: number): boolean {
  if (a.parameters !== b.parameters || a.nodes.length < count || b.nodes.length < count) return false;
  for (let i = 0; i < count; i++) {
    if (a.nodes[i] !== b.nodes[i]) return false;
  }
  return true;
}

/**
 * Evaluates a construction-plane `planeRef` to a `DocPlane`, caching upstream prefix B-Reps
 * against `baseDocForCache` so interactive 3D handle dragging evaluates analytically at 60fps.
 */
export function resolveConstructionPlaneRefToDocPlane(
  doc: StudioDoc,
  planeRef: number,
  baseDocForCache?: StudioDoc,
): DocPlane | null {
  try {
    let brepsByFeatureId: Map<string, Brep> | undefined;
    const cacheAnchor = baseDocForCache && prefixUnchanged(baseDocForCache, doc, planeRef)
      ? baseDocForCache
      : doc;
    let perDoc = prefixBrepCache.get(cacheAnchor);
    if (perDoc?.has(planeRef)) {
      brepsByFeatureId = perDoc.get(planeRef);
    } else {
      try {
        brepsByFeatureId = buildPrefixBrepMap(cacheAnchor, planeRef);
        if (brepsByFeatureId) {
          if (!perDoc) {
            perDoc = new Map();
            prefixBrepCache.set(cacheAnchor, perDoc);
          }
          perDoc.set(planeRef, brepsByFeatureId);
        }
      } catch {
        // Datum or plane-ref construction planes do not require upstream B-reps.
      }
    }
    const resolved = evaluateConstructionPlaneNode(doc, planeRef, undefined, brepsByFeatureId).plane;
    return {
      origin: [...resolved.origin],
      normal: [...resolved.normal],
      xAxis: [...resolved.xAxis],
    };
  } catch {
    return null;
  }
}

/**
 * Resolve a sketch's construction-plane `planeRef` to its evaluated world plane
 * so downstream app commands, Loft sections, and 3D handles place geometry on
 * the construction plane instead of falling back to default XY (`Z = 0`).
 */
export function resolveSketchPlaneRef(doc: StudioDoc, node: SketchNode): SketchNode {
  if (node.planeRef === undefined || node.plane) return node;
  const plane = resolveConstructionPlaneRefToDocPlane(doc, node.planeRef, doc);
  return plane ? { ...node, plane } : node;
}

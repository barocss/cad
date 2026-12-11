import { prefixDoc } from '../doc/graph';
import { bodyNodeOf, featureId } from '../doc/ids';
import type { SketchNode, StudioDoc } from '../doc/types';
import { evaluateConstructionPlaneNode } from '../engine/constructionPlanes';
import { partBreps } from '../engine/evaluate';

/**
 * Resolve a sketch's construction-plane `planeRef` to its evaluated world plane
 * so downstream app commands, Loft sections, and 3D handles place geometry on
 * the construction plane instead of falling back to default XY (`Z = 0`).
 */
export function resolveSketchPlaneRef(doc: StudioDoc, node: SketchNode): SketchNode {
  if (node.planeRef === undefined || node.plane) return node;
  try {
    let brepsByFeatureId: Map<string, ReturnType<typeof partBreps>[number]['brep']> | undefined;
    try {
      const planeNode = doc.nodes[node.planeRef];
      const prefix = planeNode ? prefixDoc(doc, node.planeRef) : doc;
      const items = partBreps(prefix);
      if (items.length) {
        brepsByFeatureId = new Map();
        for (const item of items) {
          const ref = bodyNodeOf(doc.nodes, item.key);
          const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
          const outId = ref?.side === 'negative' ? `${feature}/0`
            : ref?.side === 'positive' ? `${feature}/1`
              : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
                : feature;
          brepsByFeatureId.set(outId, item.brep);
          brepsByFeatureId.set(feature, item.brep);
        }
      }
    } catch {
      // Datum or plane-ref construction planes do not require upstream B-reps.
    }
    const resolved = evaluateConstructionPlaneNode(doc, node.planeRef, undefined, brepsByFeatureId).plane;
    return {
      ...node,
      plane: {
        origin: [...resolved.origin],
        normal: [...resolved.normal],
        xAxis: [...resolved.xAxis],
      },
    };
  } catch {
    return node;
  }
}

// Engine-layer helpers for #1194 Freeform Surface tools:
// interactive Boundary Fill cell inspection on evaluated StudioDoc bodies.
import {
  evaluateCadPart, inspectBoundaryFillCells,
  type BoundaryFillCellInfo, type BoundaryFillInput,
} from '@barocss/cad';
import { featureId } from '../doc/ids';
import { prefixDoc } from '../doc/graph';
import type { BoundaryFillToolNode, StudioDoc } from '../doc/types';
import { toPartDocument } from './part';
import { refusal } from './refusal';

/**
 * Evaluate referenced body tools in `doc` and inspect all minimal enclosed 3D volume cells
 * partitioned by the given sheet/solid bodies and infinite planes.
 */
export function inspectStudioBoundaryFillCells(
  doc: StudioDoc,
  tools: readonly BoundaryFillToolNode[],
  limit = doc.nodes.length,
): readonly BoundaryFillCellInfo[] {
  if (tools.length < 2) {
    throw refusal('VALUE', 'Boundary fill: select at least two sheets, solids, or planes.');
  }
  const partDoc = toPartDocument(limit < doc.nodes.length ? prefixDoc(doc, limit) : doc);
  const snapshot = evaluateCadPart(partDoc);
  const resolved: BoundaryFillInput[] = tools.map((tool, index) => {
    if (tool.kind === 'plane') {
      return {
        kind: 'plane',
        id: tool.id ?? `plane_${index}`,
        origin: tool.origin,
        normal: tool.normal,
      };
    }
    const fid = featureId(doc.nodes, tool.target.node);
    const outId = tool.target.side === 'negative'
      ? `${fid}/0`
      : tool.target.side === 'positive'
        ? `${fid}/1`
        : tool.target.side.startsWith('part')
          ? `${fid}/${tool.target.side.slice(4)}`
          : fid;
    const found = snapshot.outputs.find(o => o.id === outId);
    if (!found) {
      throw refusal('BAD_REFERENCE', `Boundary fill: referenced body "${outId}" is unavailable.`);
    }
    return { kind: 'brep', id: outId, brep: found.brep };
  });
  return inspectBoundaryFillCells(resolved);
}

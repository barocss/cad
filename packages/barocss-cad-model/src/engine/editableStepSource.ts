import { emptyDoc, type StudioDoc } from '../doc/types';
import { withNode } from '../doc/graph';

export function editableStepSourceShape(doc: StudioDoc) {
  const [node] = doc.nodes;
  if (node?.kind !== 'import' || node.suppressed || node.held || (node.solids ?? 1) !== 1 || doc.instances?.length)
    return;
  if (doc.nodes.length === 1) return 'raw';
}

/** Kernel importStep normalizes declared STEP length units to mm without an extra scale node. */
export function editableStepSource(name: string, step: string): StudioDoc {
  return withNode(emptyDoc(), { kind: 'import', name, step });
}

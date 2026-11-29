import { rectangularSweepCavityWidthField, rectangularSweepCavityWidthKey } from '../../app/rectangularSweepCavityEdit';
import type { Op } from '../../engine/schema/proposals';
import { isObj } from '../../util/guards';
import { accept, fail, type CallOptions, type ChatState, type Evaluate } from '../toolKit';

export const SWEEP_CAVITY_WIDTH_APPROVAL = 'Sweep cavity width';
export const sweepCavityWidthNeedsApproval = 'A Sweep cavity width edit needs approval by the user in Studio.';

export function isSweepCavityWidthOperation(op: Op) {
  const edit = op.tool === 'edit_feature' || (op.tool === 'features' && op.args?.action === 'edit');
  return edit && isObj(op.args?.values) && Object.hasOwn(op.args.values, rectangularSweepCavityWidthKey);
}

export function readSweepCavityWidth(state: ChatState, index: number) {
  if (state.partOf) return;
  const field = rectangularSweepCavityWidthField(state.doc.nodes, index);
  if (field?.kind === 'number') return field;
}

export async function editSweepCavityWidth(state: ChatState, args: Record<string, unknown>, values: Record<string, unknown>,
  evaluate: Evaluate, options: CallOptions) {
  const width = values[rectangularSweepCavityWidthKey];
  if (typeof args.index !== 'number' || !Number.isInteger(args.index) || args.expectedRevision === undefined ||
    Object.keys(values).length !== 1 || args.feature !== undefined || args.sketchChamfer !== undefined ||
    args.sketchRound !== undefined || args.retainBoxCommand !== undefined ||
    typeof width !== 'number' || !Number.isFinite(width) || width <= 0)
    return fail(state, 'Pass the Sweep index, expectedRevision, and only values.cavityWidth as a positive width in mm.', { code: 'EDIT_INPUT' });
  if (!options.proposal) return fail(state, `Use proposals.propose. ${sweepCavityWidthNeedsApproval}`, { code: 'EDIT_INPUT' });

  const { doc } = state;
  const edit = readSweepCavityWidth(state, args.index);
  if (!edit)
    return fail(state, 'Choose a saved Exact Sweep with a cavity width offered by query.edit_fields.',
      { code: 'BAD_REFERENCE', kept: 'the part is unchanged' });
  if (width === edit.get(doc.nodes))
    return fail(state, 'The saved Sweep cavity already has this width.', { code: 'EDIT_INPUT' });
  return accept(state, { ...doc, nodes: edit.set(doc.nodes, width) }, evaluate, options, `set the Sweep cavity width to ${width} mm`);
}

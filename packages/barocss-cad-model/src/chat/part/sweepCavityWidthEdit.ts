import { pairedRacetrackCavityDepthField, pairedRacetrackCavityDepthKey, rectangularSweepCavityWidthField, rectangularSweepCavityWidthKey } from '../../app/rectangularSweepCavityEdit';
import type { Op } from '../../engine/schema/proposals';
import { isObj } from '../../util/guards';
import { accept, fail, type CallOptions, type ChatState, type Evaluate } from '../toolKit';

export const SWEEP_CAVITY_WIDTH_APPROVAL = 'Sweep cavity width';
export const sweepCavityWidthNeedsApproval = 'A Sweep cavity width edit needs approval by the user in Studio.';

export const SWEEP_CAVITY_DEPTH_APPROVAL = 'Sweep cavity depth';
export const sweepCavityDepthNeedsApproval = 'A Sweep cavity 2 axial depth edit needs approval by the user in Studio.';

function hasCavityKey(op: Op, key: string) {
  const edit = op.tool === 'edit_feature' || (op.tool === 'features' && op.args?.action === 'edit');
  return edit && isObj(op.args?.values) && Object.hasOwn(op.args.values, key);
}

export const isSweepCavityWidthOperation = (op: Op) => hasCavityKey(op, rectangularSweepCavityWidthKey);
export const isSweepCavityDepthOperation = (op: Op) => hasCavityKey(op, pairedRacetrackCavityDepthKey);

export function readSweepCavityDepth(state: ChatState, index: number) {
  if (state.partOf) return;
  const field = pairedRacetrackCavityDepthField(state.doc.nodes, index);
  if (field?.kind === 'number') return field;
}

export function readSweepCavityWidth(state: ChatState, index: number) {
  if (state.partOf) return;
  const field = rectangularSweepCavityWidthField(state.doc.nodes, index);
  if (field?.kind === 'number') return field;
}

export async function editSweepCavityWidth(state: ChatState, args: Record<string, unknown>, values: Record<string, unknown>,
  evaluate: Evaluate, options: CallOptions) {
  return editCavity(state, args, values, evaluate, options, false);
}

export async function editSweepCavityDepth(state: ChatState, args: Record<string, unknown>, values: Record<string, unknown>,
  evaluate: Evaluate, options: CallOptions) {
  return editCavity(state, args, values, evaluate, options, true);
}

async function editCavity(state: ChatState, args: Record<string, unknown>, values: Record<string, unknown>,
  evaluate: Evaluate, options: CallOptions, paired: boolean) {
  const key = paired ? pairedRacetrackCavityDepthKey : rectangularSweepCavityWidthKey;
  const dimension = paired ? 'cavity 2 axial depth' : 'cavity width';
  const value = values[key];
  if (typeof args.index !== 'number' || !Number.isInteger(args.index) || args.expectedRevision === undefined ||
    Object.keys(values).length !== 1 || args.feature !== undefined || args.sketchChamfer !== undefined ||
    args.sketchRound !== undefined || args.retainBoxCommand !== undefined ||
    typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    return fail(state, `Pass the Sweep index, expectedRevision, and only values.${key} as a positive ${paired ? 'depth' : 'width'} in mm.`, { code: 'EDIT_INPUT' });
  if (!options.proposal) return fail(state, `Use proposals.propose. ${paired ? sweepCavityDepthNeedsApproval : sweepCavityWidthNeedsApproval}`, { code: 'EDIT_INPUT' });

  const { doc } = state;
  const edit = paired ? readSweepCavityDepth(state, args.index) : readSweepCavityWidth(state, args.index);
  if (!edit)
    return fail(state, `Choose a saved Exact Sweep with a ${dimension} offered by query.edit_fields.`,
      { code: 'BAD_REFERENCE', kept: 'the part is unchanged' });
  if (value === edit.get(doc.nodes))
    return fail(state, paired ? 'The saved Sweep cavity 2 already has this axial depth.' : 'The saved Sweep cavity already has this width.', { code: 'EDIT_INPUT' });
  const nodes = edit.set(doc.nodes, value);
  if (paired && edit.get(nodes) === edit.get(doc.nodes))
    return fail(state, 'The requested axial depth does not change the saved Sweep cavity.', { code: 'EDIT_INPUT' });
  return accept(state, { ...doc, nodes }, evaluate, options, `set the Sweep ${dimension} to ${value} mm`);
}

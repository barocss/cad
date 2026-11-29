import { CadPartError } from '@barocss/cad';
import type { Ctx } from '../../app/commands';
import { sweepPathHistoryEdit } from '../../app/sweepPathHistoryEdit';
import { isRefusal } from '../../engine/refusal';
import type { Op } from '../../engine/schema/proposals';
import { isObj } from '../../util/guards';
import { sweepSourceRevision } from '../sweepSource';
import { accept, fail, type CallOptions, type ChatState, type Evaluate } from '../toolKit';

export const SWEEP_PATH_APPROVAL = 'copied Sweep path';
export const sweepPathNeedsApproval = 'A copied Sweep path edit needs approval by the user in Studio.';

export function isSavedSweepPathOperation(op: Op) {
  return op.tool === 'edit_feature' && isObj(op.args?.values) && Object.hasOwn(op.args.values, 'pathRevision');
}

export function readSavedSweepPath(state: ChatState, index: number) {
  if (state.partOf) return;
  const command = sweepPathHistoryEdit(state.doc, index, 'annular');
  if (!command?.build) return;
  const ctx: Ctx = { doc: state.doc, bodies: state.bodies, selection: { bodies: [], faces: [], edges: [] } };
  const field = command.fields?.(ctx).find(entry => entry.key === 'path');
  if (field?.kind === 'choice') return { ctx, field, build: command.build };
}

export async function editSavedSweepPath(state: ChatState, args: Record<string, unknown>, values: Record<string, unknown>, evaluate: Evaluate, options: CallOptions) {
  const { path, pathRevision } = values;
  if (typeof args.index !== 'number' || args.expectedRevision === undefined || Object.keys(values).length !== 2 ||
    args.feature !== undefined || args.sketchChamfer !== undefined || args.sketchRound !== undefined || args.retainBoxCommand !== undefined ||
    typeof path !== 'string' || !path || typeof pathRevision !== 'string' || !/^[a-f0-9]{64}$/.test(pathRevision))
    return fail(state, 'Pass the Sweep index, expectedRevision, and only values.path and values.pathRevision from query.summary.', { code: 'EDIT_INPUT' });
  if (!options.proposal) return fail(state, `Use proposals.propose. ${sweepPathNeedsApproval}`, { code: 'EDIT_INPUT' });
  const edit = readSavedSweepPath(state, args.index);
  const target = edit?.field.options.find(option => option.value === path);
  if (!edit || !target) return fail(state, 'Choose a current Direct path offered by query.edit_fields for the saved annular Sweep.',
    { code: 'BAD_REFERENCE', kept: 'the part is unchanged' });

  const source = await sweepSourceRevision(state.doc, path);
  if ('error' in source) return fail(state, source.error, { code: 'BAD_REFERENCE', kept: 'the part is unchanged' });
  if (source.revision !== pathRevision)
    return fail(state, 'The Sweep path geometry changed. Read the current curve and make a new proposal.',
      { code: 'EDIT_STALE', kept: 'the part is unchanged' });
  try {
    const next = edit.build(edit.ctx, { path });
    if (next === state.doc) return fail(state, 'The saved Sweep already uses this copied path.', { code: 'EDIT_INPUT' });
    return accept(state, next, evaluate, options, `replaced the copied Sweep path with ${target.label}`);
  } catch (error) {
    if (error instanceof CadPartError || isRefusal(error, 'VALUE', 'BAD_REFERENCE'))
      return fail(state, error.message, { code: error.code, kept: 'the part is unchanged' });
    throw error;
  }
}

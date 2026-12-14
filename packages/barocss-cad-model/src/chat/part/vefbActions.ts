// Typed V-E-F-B Agent Action handlers (`barocss/cad#3594`) for the consolidated `features` tool group:
// `promote_entity` (`features.promote`), `inverse_edit` (`features.inverse_edit`), and
// `delete_face_heal` (`features.delete_face_heal`).
import {
  executeDeleteFaceHealAction,
  executeInverseEditAction,
  executePromoteAction,
  type DeleteFaceHealActionInput,
  type InverseEditActionInput,
  type PromoteActionInput,
} from '../../app/vefbAgentActions';
import type { BodyRef } from '../../doc/types';
import { isObj } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import { accept, fail, json, type PartHandler } from '../toolKit';

function parseBodyRef(raw: unknown): BodyRef | undefined {
  if (!isObj(raw)) return undefined;
  if (typeof raw.node !== 'number' || !Number.isInteger(raw.node) || raw.node < 0) return undefined;
  const side = typeof raw.side === 'string' && raw.side.trim() ? raw.side.trim() : 'solid';
  return { node: raw.node, side: side as BodyRef['side'] };
}

function checkRevisionArg(stateDocRev: string, expected: unknown): string | null {
  if (expected === undefined) return null;
  if (typeof expected !== 'string' || !expected.trim()) {
    return 'expectedRevision must be a non-empty revision string.';
  }
  if (expected.trim() !== stateDocRev) {
    return `Part revision mismatch: expected ${expected.trim()}, current is ${stateDocRev}.`;
  }
  return null;
}

const promoteEntityHandler: PartHandler = async (state, args, evaluate, options) => {
  const revErr = checkRevisionArg(revisionOf(state.doc), args.expectedRevision);
  if (revErr) return fail(state, revErr, { code: 'COMMAND_STALE' });

  const input: PromoteActionInput = {
    mode: args.mode as PromoteActionInput['mode'],
    ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
    ...(typeof args.face === 'string' ? { face: args.face } : {}),
    ...(typeof args.radius === 'number' ? { radius: args.radius } : {}),
    ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
    ...(typeof args.symmetric === 'boolean' ? { symmetric: args.symmetric } : {}),
    ...(typeof args.angle === 'number' ? { angle: args.angle } : {}),
    ...(args.axis === 'x' || args.axis === 'y' ? { axis: args.axis } : {}),
    ...(Array.isArray(args.axisOrigin) && args.axisOrigin.length === 2
      ? { axisOrigin: [Number(args.axisOrigin[0]), Number(args.axisOrigin[1])] as const }
      : {}),
    ...(typeof args.axisOffsetMm === 'number' ? { axisOffsetMm: args.axisOffsetMm } : {}),
    ...(parseBodyRef(args.body) ? { body: parseBodyRef(args.body) } : {}),
    ...(args.booleanOp === 'new' || args.booleanOp === 'union' || args.booleanOp === 'difference'
      ? { booleanOp: args.booleanOp }
      : {}),
    ...(Array.isArray(args.viewSketches) ? { viewSketches: args.viewSketches.map(Number) } : {}),
    ...(Array.isArray(args.views) ? { views: args.views as PromoteActionInput['views'] } : {}),
    ...(typeof args.autoAlignCenters === 'boolean' ? { autoAlignCenters: args.autoAlignCenters } : {}),
    ...(typeof args.extrusionMarginMM === 'number' ? { extrusionMarginMM: args.extrusionMarginMM } : {}),
    ...(typeof args.softFilletRadius === 'number' ? { softFilletRadius: args.softFilletRadius } : {}),
    ...(args.dryRun === true ? { dryRun: true } : {}),
  };

  const receipt = executePromoteAction(state.doc, input);
  if (!receipt.ok) {
    return fail(state, receipt.refusal?.message ?? 'Promote action refused.', {
      code: receipt.refusal?.code ?? 'PROMOTE_REFUSED',
      refusal: receipt.refusal,
    });
  }
  const { doc: nextDoc, ...publicReceipt } = receipt;
  if (receipt.dryRun) {
    return {
      state,
      content: json(publicReceipt),
      isError: false,
      changed: false,
      summary: `Dry-run promote(${receipt.mode}): +${receipt.historyDelta} node(s)`,
    };
  }
  return accept(state, nextDoc, evaluate, options, `promote(${receipt.mode})`, publicReceipt);
};

const inverseEditHandler: PartHandler = async (state, args, evaluate, options) => {
  const revErr = checkRevisionArg(revisionOf(state.doc), args.expectedRevision);
  if (revErr) return fail(state, revErr, { code: 'EDIT_STALE' });

  const input: InverseEditActionInput = {
    ...(typeof args.face === 'string' ? { face: args.face } : {}),
    ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
    ...(typeof args.delta === 'number' ? { delta: args.delta } : {}),
    ...(typeof args.value === 'number' ? { value: args.value } : {}),
    ...(args.unit === 'mm' || args.unit === 'deg' ? { unit: args.unit } : {}),
    ...(parseBodyRef(args.body) ? { body: parseBodyRef(args.body) } : {}),
    ...(args.includeDirectAlternative === true ? { includeDirectAlternative: true } : {}),
    ...(typeof args.candidateId === 'string' ? { candidateId: args.candidateId } : {}),
    ...(args.dryRun === true ? { dryRun: true } : {}),
  };

  const receipt = executeInverseEditAction(state.doc, input);
  if (!receipt.ok) {
    return fail(state, receipt.refusal?.message ?? 'Inverse edit refused.', {
      code: receipt.refusal?.code ?? 'INVERSE_EDIT_REFUSED',
      refusal: receipt.refusal,
    });
  }
  const { doc: nextDoc, ...publicReceipt } = receipt;
  if (receipt.dryRun) {
    return {
      state,
      content: json(publicReceipt),
      isError: false,
      changed: false,
      summary: `Dry-run inverse_edit (${receipt.class ?? 'unknown'}): ${receipt.targetParameter ?? 'n/a'}`,
    };
  }
  return accept(
    state,
    nextDoc,
    evaluate,
    options,
    `inverse_edit(${receipt.class ?? 'unknown'} ${receipt.targetParameter ?? ''})`,
    publicReceipt,
  );
};

const deleteFaceHealHandler: PartHandler = async (state, args, evaluate, options) => {
  const revErr = checkRevisionArg(revisionOf(state.doc), args.expectedRevision);
  if (revErr) return fail(state, revErr, { code: 'COMMAND_STALE' });

  const faces = Array.isArray(args.faces)
    ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : [];
  const input: DeleteFaceHealActionInput = {
    faces,
    ...(parseBodyRef(args.body) ? { body: parseBodyRef(args.body) } : {}),
    ...(typeof args.expandCoaxial === 'boolean' ? { expandCoaxial: args.expandCoaxial } : {}),
    ...(args.dryRun === true ? { dryRun: true } : {}),
  };

  const receipt = executeDeleteFaceHealAction(state.doc, input);
  if (!receipt.ok) {
    return fail(state, receipt.refusal?.message ?? 'Delete face heal refused.', {
      code: receipt.refusal?.code ?? 'DELETE_FACE_HEAL_REFUSED',
      refusal: receipt.refusal,
    });
  }
  const { doc: nextDoc, ...publicReceipt } = receipt;
  if (receipt.dryRun) {
    return {
      state,
      content: json(publicReceipt),
      isError: false,
      changed: false,
      summary: `Dry-run delete_face_heal: ${receipt.healedFaceCount} face(s)`,
    };
  }
  return accept(
    state,
    nextDoc,
    evaluate,
    options,
    `delete_face_heal(${receipt.healedFaceCount} face${receipt.healedFaceCount === 1 ? '' : 's'})`,
    publicReceipt,
  );
};

export const VEFB_ACTION_HANDLERS: Readonly<Record<string, PartHandler>> = Object.freeze({
  promote_entity: promoteEntityHandler,
  inverse_edit: inverseEditHandler,
  delete_face_heal: deleteFaceHealHandler,
});

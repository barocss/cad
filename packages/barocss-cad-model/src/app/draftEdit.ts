import type { Command, HandleSpec, Values } from './commands';
import { followDraftCornerFillet } from './draftCornerFinish';
import {
  decodeDraftPullValue,
  draftAngle2,
  draftBodyEnd,
  draftInputs,
  draftNeutral,
  draftNeutralDefault,
  draftNeutralStep,
  encodeDraftPullVector,
  isDraftPull,
  isDraftPullVector,
  type DraftPullValue,
} from './draftInputs';
import { dimNumber } from '../doc/dim';
import { prefixDoc } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { bodyKeyFor } from '../doc/ids';
import { followsRotatedPivotStock, pivotStockMode } from '../engine/pivotStock';
import { toSig } from '../engine/references';
import { refusal } from '../engine/refusal';
import { signaturesOf } from '../engine/rematch';
import { pivotAngle, pivotFaceCommand, pivotStockHinge } from './pivotFaceCommand';
import { pivotFaceAngleHandle } from './pivotFaceHandle';

export { followDraftCornerFillet } from './draftCornerFinish';

export const DRAFT_EDIT = 'draft-history-edit';
const OK = { ok: true as const };
const REOPEN_PIVOT_FACE = { ok: false as const, reason: 'Open the current Pivot face in History again.' };
const REOPEN_DRAFT = { ok: false as const, reason: 'Open the current Draft in History again.' };
const EMPTY_HANDLES: HandleSpec[] = [];

function editableDraft(doc: StudioDoc, index: number) {
  const node = doc.nodes[index];
  if (node?.kind !== 'draft' || node.held || node.suppressed || node.rematched) return null;
  return node;
}

export function savedPivotStock(doc: StudioDoc, index: number) {
  const node = editableDraft(doc, index);
  if (!node || node.hingeEdge === undefined || node.faces.length !== 1 || node.parent.side !== 'solid'
    || node.parent.node >= index || !pivotStockMode(doc.nodes, node.parent.node)) return null;
  return node.parent;
}

/** Bind each offered hinge to the exact original face and edge in the feature's input. */
export function editSavedPivotFaceCommand(doc: StudioDoc, index: number, stock: BodyResult): Command | null {
  const parent = savedPivotStock(doc, index), node = editableDraft(doc, index);
  if (!parent || !node || stock.ref?.node !== parent.node || stock.ref.side !== parent.side
    || stock.key !== bodyKeyFor(doc.nodes, parent.node, parent.side)) return null;
  const original = node.hingeEdge!, face = node.faces[0];
  const stockMode = pivotStockMode(doc.nodes, parent.node);
  if (!stockMode) return null;
  const mode = stockMode === 'rotated' && !followsRotatedPivotStock(doc.nodes, node) ? 'cardinal' : stockMode;
  const faceIndex = stock.mesh.faces.findIndex(candidate => candidate.nativePlaneName === face);
  const sigs = signaturesOf(stock, 'plane');
  const faceSig = sigs.faces.get(face);
  if (!faceSig) return null;
  const choices = stock.mesh.edges.flatMap((_edge, edgeIndex) => {
    const hinge = pivotStockHinge(stock, faceIndex, edgeIndex, mode);
    const sig = hinge && sigs.edges.get(hinge.edge);
    return hinge && sig ? [{ ...hinge, sig }] : [];
  });
  if (!choices.some(choice => choice.edge === original && choice.pull === node.pull)) return null;
  return {
    ...pivotFaceCommand, id: DRAFT_EDIT, label: 'Edit Pivot face',
    available: ctx => ctx.doc === doc ? OK : REOPEN_PIVOT_FACE,
    fields: ctx => [
      { key: 'hingeEdge', label: 'Fixed edge', kind: 'choice', options: choices.map(({ edge, label }) => ({
        value: edge, label,
      })) },
      ...pivotFaceCommand.fields!(ctx),
    ],
    defaults: () => ({ deg: node.angle, hingeEdge: original }),
    handles: (ctx, values) => {
      if (ctx.doc !== doc || !choices.some(choice => choice.edge === values.hingeEdge)) return EMPTY_HANDLES;
      const handle = pivotFaceAngleHandle(stock, face, String(values.hingeEdge));
      return handle ? [handle] : EMPTY_HANDLES;
    },
    steps: () => [{ label: 'Face', text: face, done: true }],
    build: (ctx, values) => {
      if (ctx.doc !== doc) throw refusal('BAD_REFERENCE', 'Open the current Pivot face in History again.');
      const hinge = choices.find(choice => choice.edge === values.hingeEdge);
      if (!hinge) throw refusal('BAD_REFERENCE', 'Choose a fixed edge on the original Pivot face.');
      const angle = pivotAngle(values.deg);
      const replacesEdge = hinge.edge !== original;
      if (!replacesEdge && angle === node.angle) return doc;
      const next = { ...node, angle };
      if (replacesEdge) {
        next.hingeEdge = hinge.edge;
        if (hinge.pull === undefined) delete next.pull;
        else next.pull = hinge.pull;
        next.sigs = { ...node.sigs, [face]: node.sigs?.[face] ?? toSig(faceSig), [hinge.edge]: toSig(hinge.sig) };
        delete next.sigs[original];
      }
      return { ...doc, nodes: doc.nodes.map((feature, i) => i === index ? next : feature) };
    },
  };
}

export function editSavedDraftCommand(doc: StudioDoc, index: number): Command | null {
  const node = editableDraft(doc, index);
  if (!node || node.hingeEdge !== undefined) return null;
  const pull = node.pull ?? 'z', storedNeutral = node.neutral;
  const coordinate = storedNeutral === undefined ? undefined : dimNumber(storedNeutral, doc.parameters);
  const validPull = isDraftPull(pull) || isDraftPullVector(pull);
  if (!validPull || storedNeutral !== undefined && !Number.isFinite(coordinate)) return null;
  const customPull = isDraftPullVector(pull) ? pull : undefined;
  const encodedPull: string = customPull ? encodeDraftPullVector(customPull) : (pull as string);
  let prefix: StudioDoc | undefined;
  const ends = new Map<string, number | undefined>();
  const automatic = (axis: DraftPullValue) => {
    const cacheKey = typeof axis === 'string' ? axis : axis.join(',');
    if (!ends.has(cacheKey)) {
      const key = bodyKeyFor(doc.nodes, node.parent.node, node.parent.side);
      let end: number | undefined;
      try { end = draftBodyEnd(prefix ??= prefixDoc(doc, index), key, axis, node); } catch { /* Historical prefix cannot be evaluated. */ }
      ends.set(cacheKey, end);
    }
    return ends.get(cacheKey);
  };
  const defaults = (): Values => ({
    sides: node.angle2 === undefined ? 'one' : node.angle2 === node.angle ? 'symmetric' : 'two',
    deg: node.angle,
    deg2: node.angle2 ?? node.angle,
    pull: encodedPull,
    neutralMode: storedNeutral === undefined ? 'auto' : 'fixed',
    ...(coordinate === undefined ? {} : { neutral: coordinate }),
  });
  return {
    id: DRAFT_EDIT, label: 'Edit Draft', icon: 'cad-draft', group: 'modify',
    available: ctx => ctx.doc === doc ? OK : REOPEN_DRAFT,
    fields: () => draftInputs(customPull), defaults,
    derive: (_ctx, values, changed) => draftNeutralDefault(values, changed, automatic),
    steps: (_ctx, values) => [{ label: 'Faces', text: node.faces.join(', '), done: true }, draftNeutralStep(values, automatic)],
    build: (ctx, values) => {
      if (ctx.doc !== doc) throw refusal('BAD_REFERENCE', 'Open the current Draft in History again.');
      const { deg } = values;
      const selected = decodeDraftPullValue(values.pull);
      if (!selected) throw refusal('VALUE', 'Choose a signed Draft pull axis or direction.');
      if (typeof deg !== 'number' || !Number.isFinite(deg) || deg === 0 || Math.abs(deg) >= 45)
        throw refusal('DRAFT_ANGLE', 'Draft angle must be nonzero and below 45° in size.');
      const angle2 = draftAngle2(values);
      const neutral = draftNeutral(values);
      const samePull = typeof selected !== 'string' && typeof pull !== 'string'
        ? selected.every((v, k) => v === pull[k])
        : selected === pull;
      if (deg === node.angle && angle2 === node.angle2 && samePull && neutral === coordinate) return doc;
      const next = { ...node, angle: deg };
      if (angle2 === undefined) delete next.angle2;
      else next.angle2 = angle2;
      if (!samePull) {
        if (selected === 'z') delete next.pull;
        else next.pull = typeof selected === 'string' ? selected : [selected[0], selected[1], selected[2]];
      }
      if (neutral === undefined) delete next.neutral;
      else if (neutral !== coordinate) next.neutral = neutral;
      const candidate = { ...doc, nodes: doc.nodes.map((feature, i) => i === index ? next : feature) };
      return followDraftCornerFillet(doc, candidate, index);
    }
  };
}

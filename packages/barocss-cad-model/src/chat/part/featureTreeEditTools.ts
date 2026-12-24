// Feature tree add/list/edit/delete tool handlers.
import { type Ctx } from '../../app/commands';
import { boxVertexChange, boxVertexDimension, hasBoxVertexFootprintValues } from './agentBoxVertexFootprint';
import { isEditableBox, isEditableCylinder, updateBoxFootprint } from '../../app/editCommand';
import { sweepFixedAxes } from '../../app/profileCommands';
import { editFields, type BindableField } from '../../app/editFields';
import { followDraftCornerFillet } from '../../app/draftCornerFinish';
import { editSavedOffsetFaceCommand } from '../../app/offsetFaceEdit';
import { currentOffsetBody } from '../../app/nativeOffsetFace';
import { smoothScrewAngleField, smoothScrewAngleKey, smoothScrewWindingRule, smoothScrewPitchAdvance, smoothScrewPitchField, smoothScrewPitchKey, smoothScrewTurns, smoothTurnAngleKey, smoothTurnAngleLimit, smoothTurnWidthBounds, smoothTurnWidthInvalid, smoothTurnWidthKey } from '../../app/smoothLoftTurn';
import { hasLineArcScrewSections, hasLineArcTurnSections } from '../../app/lineArcScrew';
import { dropStaleMade, prefixDoc, withNode } from '../../doc/graph';
import { exactSemicylinderRadialBoreSource, exactSemicylinderWallAfterReplacement, isAnnularReplacementSource } from '../../doc/validateFaceEdits';
import { featureLabel } from '../../doc/labels';
import type { ModelNode, StudioDoc } from '../../doc/types';
import { snapshotOf } from '../../engine/evaluate';
import { detachFaceEndExtrude } from '../../engine/faceEndExtrude';
import { currentFaceEndDistance } from '../../engine/part';
import { canonicalizeShellCornerNode, isShellNode } from '../../engine/shellCornerPolicy';
import { isExactThickenEdit } from '../../engine/exactThickenEdit';
import { datumPlane, readReferences } from '../references';
import { checkNode, deleteFeature } from '../features';
import { rematchNames } from '../../engine/rematch';
import { checkSkeletonEdit, SKELETON_CODES, solvedSkeleton, withFollowed } from '../../frames/skeleton';
import { bearingContextOf } from '../../engine/bearingContext';
import { type ChatState, type Evaluate, type ToolOutcome, type CallOptions, json, accept, fail, list } from '../toolKit';
import { isObj } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import { firstProblem, isRefusal } from '../../engine/refusal';
import { REFERENCE_CODES } from '../../engine/schema/references';
import { bodyKeyFor, featureId } from '../../doc/ids';
import { pairedRacetrackCavityDepthKey, rectangularSweepCavityWidthKey } from '../../app/rectangularSweepCavityEdit';
import { sweepSourceRevision } from '../sweepSource';
import { preparePairedFixedSpanHoleEdit } from '../../app/patternHoleSpacing';
import { editSketchCorner, sketchEditChamfers, sketchEditCorners, sketchEditFillets, sketchEditTwoDistanceChamfers } from './sketchCorner';
import { editSavedPivotHinge, readSavedPivotHinge, savedPivotHingeKey } from './pivotHingeEdit';
import { editSavedSweepPath, readSavedSweepPath } from './sweepPathEdit';
import { editSweepCavityDepth, editSweepCavityWidth, readSweepCavityDepth, readSweepCavityWidth } from './sweepCavityWidthEdit';

import { checkFeatureRevision } from './featureRevisionCheck';

const canonicalizeFeatureShell = (node: ModelNode): ModelNode =>
  isShellNode(node)
    ? (canonicalizeShellCornerNode(node as unknown as Record<string, unknown>) as ModelNode)
    : node;

export async function addFeaturesTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const list = Array.isArray(args.features) ? args.features : null;
  if (!list?.length) return fail(state, '"features" is a non-empty list of feature nodes.');
  let doc = state.doc;
  // (A sketch on a datum plane, A6.3: "plane": {"datum": id} is that plane, in the part's coordinates.)
  for (const [k, node] of list.entries()) {
    const pl = isObj(node) ? (node as Record<string, unknown>).plane : undefined;
    if (isObj(pl) && typeof pl.datum === 'string') { try { list[k] = { ...(node as object), plane: datumPlane(readReferences(doc.references), pl.datum) }; } catch (e) { return fail(state, isRefusal(e, ...REFERENCE_CODES) ? e.message : String(e)); } }
  }
  const solves: Record<string, unknown>[] = [];
  for (const [k, node] of list.entries()) {
    const why = checkNode(node, doc.nodes, doc.parameters, doc.frames?.sections, state.partOf ? null : doc.instances ?? []);
    if (why) return fail(state, `Feature ${k + 1} of ${list.length} (would be index ${doc.nodes.length}): ${why}`, { kept: 'nothing was added' });
    // (A new feature takes the next stable id: one the call brings is not used, ids are never handed out twice.)
    let solved: ReturnType<typeof solvedSkeleton>;
    try { solved = solvedSkeleton(node as ModelNode, doc.parameters); }
    catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return fail(state, `Feature ${k + 1} of ${list.length}: ${e.message}`, { kept: 'nothing was added' }); throw e; }
    if (solved.solve) solves.push({ feature: doc.nodes.length, ...solved.solve });
    doc = withNode(doc, canonicalizeFeatureShell({ ...withFollowed(doc, solved.node), id: undefined }));
  }
  return accept(state, doc, evaluate, options, `added ${list.length} feature${list.length > 1 ? 's' : ''}`, { added: doc.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, doc.nodes)}`), ...(solves.length ? { skeletons: solves } : {}) });
}
const savedWallDistanceKey = 'offsetDistance';

function isReviewedTubeWall(state: ChatState, index: number, node: Extract<ModelNode, { kind: 'offset-face' }>) {
  const { doc, bodies } = state, [face] = node.faces, [body] = bodies;
  if (index !== doc.nodes.length - 1 || node.target !== undefined || node.parent.side !== 'solid' ||
    node.sigs?.[face]?.k !== 'curved' || !isAnnularReplacementSource(doc.nodes, node.parent.node) ||
    doc.instances?.length || doc.variability || doc.configurations ||
    bodies.length !== 1 || Object.keys(doc.outputs).length !== 1 || body.ref?.node !== index || body.ref.side !== 'solid' ||
    doc.outputs[body.key]?.node !== index || doc.outputs[body.key]?.side !== 'solid') return false;
  const cylinders = body.mesh.faces.filter(candidate => candidate.exact?.kind === 'cylinder');
  const matches = cylinders.filter(candidate => candidate.nativeFaces?.some(native => native.name === face));
  if (matches.length !== 1) return false;
  const [wall] = matches;
  if (wall.nativeBoreDiameter !== undefined) return true;

  // Confirm the outside wall against the one independently verified, smaller bore.
  const boreDiameter = cylinders.find(candidate => candidate.nativeBoreDiameter !== undefined)?.nativeBoreDiameter;
  return cylinders.length === 2 && boreDiameter !== undefined && wall.nativeFaces?.length === 2 &&
    wall.exact?.kind === 'cylinder' && 2 * wall.exact.r > boreDiameter;
}

function isReviewedLinkedCapWall(state: ChatState, index: number, node: Extract<ModelNode, { kind: 'offset-face' }>) {
  const { doc, bodies } = state, { nodes, parameters } = doc, [face] = node.faces;
  if (index !== nodes.length - 1 || node.target !== undefined || node.parent.side !== 'solid' ||
    node.sigs?.[face]?.k !== 'curved' || doc.instances?.length || doc.variability || doc.configurations ||
    bodies.length !== 2 || Object.keys(doc.outputs).length !== 2) return false;
  const parent = node.parent.node;
  const bore = exactSemicylinderRadialBoreSource(nodes, parent, parameters);
  const paired = bore ? undefined : exactSemicylinderWallAfterReplacement(nodes, parent, parameters, face);
  const replace = bore ? nodes[bore.replacementIndex] : paired?.prior;
  if (replace?.kind !== 'replace-face' || !replace.target) return false;
  const donor = replace.target.body.node;
  if (![index, donor].every(owner => {
    const key = bodyKeyFor(nodes, owner, 'solid');
    const matches = bodies.filter(body => body.key === key && body.ref?.node === owner && body.ref.side === 'solid');
    return matches.length === 1 && doc.outputs[key]?.node === owner && doc.outputs[key]?.side === 'solid';
  })) return false;

  try {
    if (bore && (face !== bore.wallFace || node.suppressed || node.held !== undefined ||
      Object.keys(node.rematched ?? {}).length || !bodies.every(body => currentOffsetBody(doc, body)))) return false;
    const snapshot = snapshotOf(doc), id = featureId(nodes, index);
    const outputs = snapshot.outputs.filter(output => output.id === id && output.feature === id);
    if (outputs.length !== 1) return false;
    const [output] = outputs;
    if (bore) {
      // Native evaluation already certifies the two openings and original incidence.
      // Bind that result to this saved edit, its original Difference and the current donor.
      const cutId = featureId(nodes, parent), donorId = featureId(nodes, donor);
      const native = snapshot.document.features.find(feature => feature.id === id);
      const cut = snapshot.document.features.find(feature => feature.id === cutId);
      return snapshot.outputs.length === 2 && snapshot.outputs.some(source =>
        source.id === donorId && source.feature === donorId && source.bodyCount === 1 && source.representation !== 'faceted') &&
        native?.kind === 'offset-face' && native.target === cutId && native.face === face &&
        native.distance === node.distance && native.expect?.[face]?.kind === 'curved' &&
        cut?.kind === 'difference' && cut.target === featureId(nodes, bore.stockIndex) && cut.tool === featureId(nodes, bore.toolIndex) &&
        output.bodyCount === 1 && output.brep.source.family === 'analytic-boolean' && output.brep.source.id === cutId;
    }
    if (!paired) return false;
    const [outer, inner] = paired.source.skins;
    return isExactThickenEdit(doc, snapshot, index, output.brep, [outer, inner]);
  } catch {
    return false;
  }
}

function reviewedWallDistance(state: ChatState, index: number) {
  const { doc, bodies } = state, node = doc.nodes[index];
  if (state.partOf || node?.kind !== 'offset-face' || node.faces.length !== 1 || typeof node.distance !== 'number') return;
  const rightTaperWall = node.faces[0] === featureId(doc.nodes, node.parent.node) + '.side1';
  const nativeRadial = isReviewedTubeWall(state, index, node) || isReviewedLinkedCapWall(state, index, node);
  if (!rightTaperWall && !nativeRadial) return;
  const ctx: Ctx = { doc, bodies, selection: { bodies: [], faces: [], edges: [] } };
  const cmd = editSavedOffsetFaceCommand(doc, index);
  if (!cmd?.build || (!nativeRadial && cmd.handles?.(ctx, { d: node.distance })?.length !== 1)) return;
  return { ctx, build: cmd.build, distance: node.distance };
}

async function editReviewedWallDistance(state: ChatState, index: number, distance: unknown, evaluate: Evaluate, options: CallOptions) {
  if (typeof distance !== 'number' || !Number.isFinite(distance))
    return fail(state, 'Set values.offsetDistance to a finite signed distance in mm.', { code: 'EDIT_INPUT' });
  const edit = reviewedWallDistance(state, index);
  if (!edit) return fail(state, 'This edit needs the current terminal right wall Offset of an ordinary rectangular taper, a radial wall Offset of a coaxial tube, or a terminal wall Offset of an Exact semicylinder with a linked inclined upper-cap replacement, with or without one certified radial through bore.', { code: 'EDIT_INPUT' });
  let next: StudioDoc;
  try { next = edit.build(edit.ctx, { d: distance }); }
  catch (error) {
    if (isRefusal(error, 'VALUE', 'BAD_REFERENCE')) return fail(state, error.message, { code: 'EDIT_INPUT' });
    throw error;
  }
  if (next === state.doc) return fail(state, 'The saved wall already has this Offset distance.', { code: 'EDIT_INPUT' });
  return accept(state, next, evaluate, options, `edited ${index}: ${featureLabel(next.nodes[index], index, next.nodes)}`);
}

function featureEditFields(state: ChatState, index: number, parameters?: StudioDoc['parameters']) {
  const { nodes } = state.doc;
  // (O167, F6: a part-scoped edit offers what the bearing command offers — the draft's context and its fit tables.)
  const circularTurn = hasLineArcTurnSections(nodes, index);
  const fields = editFields(nodes, index, parameters, undefined, { context: bearingContextOf(state.doc), fits: state.doc.fits, doc: state.doc })
    .filter(field => !circularTurn || field.key !== smoothTurnAngleKey);
  const circularSegment = hasLineArcScrewSections(nodes, index);
  const screwPitch = circularSegment ? undefined : smoothScrewPitchField(nodes, index);
  const screwAngle = circularSegment ? undefined : smoothScrewAngleField(nodes, index);
  if (screwPitch) fields.push(screwPitch);
  if (screwAngle) fields.push(screwAngle);
  return fields;
}

export async function listFeatureEditFields(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate): Promise<ToolOutcome> {
  const { doc } = state, { nodes } = doc, { index } = args;
  if (typeof index !== 'number' || !Number.isInteger(index) || !nodes[index])
    return fail(state, `No feature at index ${String(index)}. Use get_part_summary to find its current index.`, { code: 'EDIT_FIELDS_INDEX' });
  const wall = reviewedWallDistance(state, index);
  const fields = featureEditFields(state, index, doc.parameters).map(field => {
    const { key, label, kind } = field;
    const value = field.get(nodes);
    if (field.kind === 'number') {
      const parameter = (field as BindableField).param?.(nodes);
      return { key, label, kind, value: Number.isFinite(value) ? value : null, unit: field.unit,
        integerRange: field.integerRange, ...(parameter ? { parameter } : {}) };
    }
    return { key, label, kind, value, ...(field.kind === 'choice' ? { options: field.options as readonly { value: string; label: string }[] } : {}) };
  });
  if (wall) fields.push({ key: savedWallDistanceKey, label: 'Offset distance', kind: 'number', unit: 'mm', value: wall.distance });
  const pivot = await readSavedPivotHinge(state, index, evaluate);
  if (pivot) fields.push({ ...pivot.field, value: pivot.values[savedPivotHingeKey] });
  const sweepPath = readSavedSweepPath(state, index);
  if (sweepPath) fields.push({ ...sweepPath.field, value: '' });
  for (const cavity of [readSweepCavityWidth(state, index), readSweepCavityDepth(state, index)]) if (cavity) fields.push({ key: cavity.key, label: cavity.label, kind: cavity.kind, unit: cavity.unit,
    value: cavity.get(nodes), integerRange: cavity.integerRange });
  const label = featureLabel(nodes[index], index, nodes);
  const corners = args.includeSketchCorners === true ? { sketchCorners: sketchEditCorners(doc, index) } : {};
  const chamfers = args.includeSketchCorners === true ? sketchEditChamfers(doc, index) : [];
  const twoDistanceChamfers = args.includeSketchCorners === true ? sketchEditTwoDistanceChamfers(doc, index) : [];
  const fillets = args.includeSketchCorners === true ? sketchEditFillets(doc, index) : [];
  return { state, content: json({ index, id: featureId(nodes, index), label, revision: revisionOf(doc), fields, ...corners,
    ...(chamfers.length ? { sketchChamfers: chamfers } : {}),
    ...(twoDistanceChamfers.length ? { sketchTwoDistanceChamfers: twoDistanceChamfers } : {}),
    ...(fillets.length ? { sketchFillets: fillets } : {}) }),
    isError: false, changed: false, summary: `${fields.length} edit fields for ${label}` };
}

export async function editFeatureTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'EDIT');
  if (refusal) return refusal;
  let given = isObj(args.values) ? args.values : {}, index = Number(args.index);
  const sweepFrameKeys = ['sweepFrame', ...sweepFixedAxes.map(axis => axis.key)], keys = Object.keys(given);
  const editsSweepFrame = keys.some(key => sweepFrameKeys.includes(key));
  if (editsSweepFrame && (args.expectedRevision === undefined || args.feature !== undefined || keys.some(key => !sweepFrameKeys.includes(key))))
    return fail(state, 'A Sweep frame edit needs the current part revision and only sweepFrame or fixed direction components.');
  if ((Object.hasOwn(given, 'sweepTwist') || Object.hasOwn(given, 'sweepScale'))
    && (args.expectedRevision === undefined || args.feature !== undefined
      || Object.keys(given).some(key => key !== 'sweepTwist' && key !== 'sweepScale')))
    return fail(state, 'A Sweep section edit needs the current part revision and only sweepTwist or sweepScale values.');
  if (state.doc.nodes[index]?.kind === 'sweep-curve' && (Object.hasOwn(given, 'sweepGuide') || Object.hasOwn(given, 'guideRevision'))) {
    const { sweepGuide, guideRevision } = given;
    if (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 2
      || typeof sweepGuide !== 'string' || typeof guideRevision !== 'string' || !/^[0-9a-f]{64}$/.test(guideRevision))
      return fail(state, 'A Sweep guide edit needs the expected part revision and only sweepGuide and its guideRevision.');
    const copied = await sweepSourceRevision(state.doc, sweepGuide);
    if ('error' in copied) return fail(state, copied.error);
    if (copied.revision !== guideRevision) return fail(state, 'The Sweep guide geometry changed. Read the current curve and make a new proposal.');
    given = { sweepGuide };
  }
  if (Object.hasOwn(given, pairedRacetrackCavityDepthKey))
    return editSweepCavityDepth(state, args, given, evaluate, options);
  if (Object.hasOwn(given, rectangularSweepCavityWidthKey))
    return editSweepCavityWidth(state, args, given, evaluate, options);
  if (Object.hasOwn(given, 'pathRevision') || (Object.hasOwn(given, 'path') && state.doc.nodes[index]?.kind === 'sweep-curve'))
    return editSavedSweepPath(state, args, given, evaluate, options);
  let boxFeature: ModelNode | undefined;
  if (hasBoxVertexFootprintValues(given)) {
    const dimension = boxVertexDimension(given);
    if (!options.proposal) return fail(state, `Use proposals.propose and approve the Box vertex ${dimension} edit in Studio.`, { code: 'EDIT_INPUT' });
    const box = boxVertexChange(state, args, given);
    if ('error' in box) return fail(state, box.error, { code: 'EDIT_INPUT' });
    if ('height' in box) {
      index = 1;
      given = { h: box.height };
    } else boxFeature = box.feature;
  }
  const detach = Object.hasOwn(given, 'detachToDistance');
  if (detach && (given.detachToDistance !== true || args.expectedRevision === undefined || typeof args.index !== 'number'
    || args.feature !== undefined || Object.keys(given).length !== 1 || args.sketchChamfer !== undefined
    || args.sketchRound !== undefined || args.retainBoxCommand !== undefined)) {
    return fail(state, 'To detach Extrude to face, pass its index, the current expectedRevision and only values.detachToDistance set to true.', { code: 'EDIT_INPUT' });
  }
  const turnField = [smoothTurnAngleKey, smoothTurnWidthKey].find(key => Object.hasOwn(given, key));
  if (turnField && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, `Edit a Smooth Turn with only values.${turnField} and the current expectedRevision from query.render or query.rebuild.`,
      { code: 'EDIT_INPUT' });
  const screwField = [smoothScrewPitchKey, smoothScrewAngleKey].find(key => Object.hasOwn(given, key));
  if (screwField && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, `Edit a Smooth Screw with only values.${screwField} and the current expectedRevision from query.render or query.rebuild.`,
      { code: 'EDIT_INPUT' });
  const editWallDistance = Object.hasOwn(given, savedWallDistanceKey);
  if (editWallDistance && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, 'Edit a supported saved wall Offset with only values.offsetDistance and the current expectedRevision from query.render or query.rebuild.',
      { code: 'EDIT_INPUT' });
  const editPivotHinge = Object.hasOwn(given, savedPivotHingeKey);
  if (editPivotHinge && (args.expectedRevision === undefined || typeof args.index !== 'number' || args.feature !== undefined
    || args.sketchChamfer !== undefined || args.sketchRound !== undefined || args.retainBoxCommand !== undefined
    || Object.keys(given).length !== 1))
    return fail(state, 'Edit a saved Pivot face with only values.hingeEdge, its index and the current expectedRevision.', { code: 'EDIT_INPUT' });
  const nodes = state.doc.nodes;
  if (!Number.isInteger(index) || !nodes[index]) return fail(state, `There is no feature ${String(args.index)} (features 0–${nodes.length - 1}).`);
  const chamfer = args.sketchChamfer !== undefined;
  const round = args.sketchRound !== undefined;
  if ((chamfer || round) && ((chamfer && round) || args.expectedRevision === undefined || args.feature !== undefined
    || args.values !== undefined || args.retainBoxCommand !== undefined))
    return fail(state, 'Pass only index, expectedRevision and one sketch corner edit.', { code: 'EDIT_INPUT' });
  const retainBox = boxFeature !== undefined || args.retainBoxCommand === true;
  if (args.retainBoxCommand !== undefined && (!retainBox || args.feature === undefined || args.values !== undefined || nodes.length !== 2 || index !== 0))
    return fail(state, 'Retaining the Box command requires a replacement sketch for one standard Box.');
  if (editWallDistance) return editReviewedWallDistance(state, index, given[savedWallDistanceKey], evaluate, options);
  if (editPivotHinge) return editSavedPivotHinge(state, index, given[savedPivotHingeKey], evaluate, options);
  let next: ModelNode[];
  if (detach) {
    const node = nodes[index];
    if (state.partOf || node.kind !== 'face-end-extrude' || node.suppressed)
      return fail(state, 'Select an active Extrude to face in the base part.', { code: 'BAD_REFERENCE' });
    let replacement: ModelNode;
    try { replacement = detachFaceEndExtrude(node, currentFaceEndDistance(state.doc, index)); }
    catch (error) {
      if (isRefusal(error, 'BAD_REFERENCE', 'VALUE')) return fail(state, error.message, { code: error.code, kept: 'the part is unchanged' });
      throw error;
    }
    next = dropStaleMade(nodes, nodes.map((n, i) => i === index ? replacement : n));
  } else if (chamfer || round) {
    const result = round
      ? editSketchCorner(state.doc, index, 'ROUND', args.sketchRound)
      : editSketchCorner(state.doc, index, 'CHAMFER', args.sketchChamfer);
    if ('error' in result) return fail(state, result.error, { code: result.code, kept: 'the part is unchanged' });
    if (result.node === nodes[index]) return fail(state,
      round ? 'The selected Fillets already have this radius.' : 'The selected Chamfers already have this distance.', { code: 'EDIT_INPUT' });
    next = dropStaleMade(nodes, nodes.map((node, at) => at === index ? result.node : node));
  } else if (boxFeature !== undefined || args.feature !== undefined) {
    const replacement = boxFeature ?? args.feature;
    const why = checkNode(replacement, nodes.slice(0, index), state.doc.parameters, state.doc.frames?.sections, state.partOf ? null : state.doc.instances ?? []);
    if (why) return fail(state, `Feature ${index}: ${why}`);
    // (The replacement is the same feature: it keeps its id, so the names of its faces stay.)
    next = nodes.map((n, i) => i === index ? canonicalizeFeatureShell({ ...withFollowed(state.doc, replacement as ModelNode), id: n.id }) : n);
    if (retainBox) {
      const updated = updateBoxFootprint(nodes, next, index);
      if (updated === next) return fail(state, 'Change a Box extent while retaining its minimum corner and command limits.');
      next = updated;
    }
  } else {
    let fields = featureEditFields(state, index);
    if (!Object.keys(given).length) {
      const wall = reviewedWallDistance(state, index);
      if (wall) return fail(state, `Pass only values.offsetDistance (signed mm, current value ${wall.distance}) and the current expectedRevision.`);
      return fail(state, `Pass "values" or a whole "feature". Feature ${index}'s values: ${fields.map(f => `${f.key} (${f.label} = ${String(f.get(nodes))})`).join(', ') || 'none — replace it with "feature"'}.`);
    }
    next = [...nodes];
    const edits = Object.entries(given);
    if (editsSweepFrame) edits.sort(([a], [b]) => Number(b === 'sweepFrame') - Number(a === 'sweepFrame'));
    for (const [key, v] of edits) {
      const f = fields.find(x => x.key === key);
      if (!f) return fail(state, `Feature ${index} has no value "${key}"; its values are ${fields.map(x => `${x.key} (${x.label})`).join(', ') || 'none'}.`);
      if (f.kind === 'number') {
        if (key === smoothTurnWidthKey && (typeof v !== 'number' || smoothTurnWidthInvalid(v)))
          return fail(state, `The existing Smooth Turn takes a width greater than ${smoothTurnWidthBounds.min} mm and at most ${smoothTurnWidthBounds.max} mm.`,
            { code: 'EDIT_INPUT' });
        if (typeof v !== 'number' || !Number.isFinite(v)) return fail(state, `"${key}" must be a number.`);
        if (key === smoothTurnWidthKey && v === f.get(nodes))
          return fail(state, 'The saved Smooth Turn already has this width.', { code: 'EDIT_INPUT' });
        if (key === smoothScrewPitchKey) {
          const turns = smoothScrewTurns(nodes, index);
          if (!turns || smoothScrewPitchAdvance(v, turns) === undefined)
            return fail(state, 'Enter a positive pitch that keeps the axial advance within the model range.', { code: 'EDIT_INPUT' });
          if (v === f.get(nodes))
            return fail(state, 'The saved Smooth Screw already has this pitch.', { code: 'EDIT_INPUT' });
        }
        if (key === smoothScrewAngleKey) {
          if (!smoothScrewWindingRule(nodes, index)?.accepts(v))
            return fail(state, 'Enter a nonzero Screw angle within its saved station count and model range.', { code: 'EDIT_INPUT' });
          if (v === f.get(nodes))
            return fail(state, 'The saved Smooth Screw already has this angle.', { code: 'EDIT_INPUT' });
        }
        const node = nodes[index];
        if (key === smoothTurnAngleKey && node.kind === 'loft') {
          const limit = smoothTurnAngleLimit(node.sections.length);
          if (Math.abs(v) > limit)
            return fail(state, `The existing Smooth Turn takes an angle from −${limit}° to +${limit}°.`, { code: 'EDIT_INPUT' });
        }
        if (key === 'h' && v >= 1 && Object.keys(given).length === 1 && node.kind === 'extrude' && node.made &&
          (isEditableBox(nodes, index - 1) || (nodes.length === 2 && isEditableCylinder(nodes, index - 1)))) {
          const { made } = node;
          next[index] = { ...node, height: v, made: { ...made, values: { ...made.values, h: v } } };
        } else next = f.set(next, v);
      }
      else if (f.kind === 'choice') {
        if (!f.options.some(o => o.value === v)) return fail(state, `"${key}" is one of ${f.options.map(o => o.value).join(', ')}.`);
        next = f.set(next, String(v));
        if (key === 'sweepFrame') fields = featureEditFields({ ...state, doc: { ...state.doc, nodes: next } }, index);
      }
      else next = f.set(next, Boolean(v));
    }
  }
  // (FRg, O122: a skeleton with constraints solved again from its edit.)
  let solved: ReturnType<typeof solvedSkeleton>;
  try { solved = solvedSkeleton(next[index], state.doc.parameters); }
  catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return fail(state, `Feature ${index}: ${e.message}`, { kept: 'the part is unchanged' }); throw e; }
  next = next.map((n, k) => k === index ? solved.node : n);
  // (FRf, O121: a skeleton frames follow keeps every point and segment they use.)
  const held = firstProblem(checkSkeletonEdit(nodes, index, next[index]));
  if (held) return fail(state, held);
  const paired = preparePairedFixedSpanHoleEdit(state.doc, next, index);
  if ('error' in paired) return fail(state, `${paired.error.title}. ${paired.error.hint}`, { kept: 'the part is unchanged' });
  const candidate = prefixDoc({ ...state.doc, nodes: paired.nodes }, paired.nodes.length);
  if (!state.partOf && nodes[index].kind === 'draft' && args.feature === undefined && Object.keys(given).length === 1 && Object.hasOwn(given, 'deg')) {
    const proved = followDraftCornerFillet(state.doc, candidate, index);
    if (proved !== candidate) {
      if (!options.proposal || args.expectedRevision === undefined)
        return fail(state, 'Propose the Draft angle with the current expectedRevision and approve it in Studio to retain the original Fillet.', { code: 'EDIT_INPUT' });
      return accept(state, proved, evaluate, options, `edited ${index}: ${featureLabel(proved.nodes[index], index, proved.nodes)} with its original Fillet`);
    }
  }
  // (Names later features store, renumbered by this edit, matched again by their geometry: engine/rematch.ts.)
  const rm = await rematchNames(state.doc, candidate, d => evaluate(d));
  if ('error' in rm) return fail(state, rm.error, { kept: 'the part is unchanged' });
  const evaluateEdit: Evaluate = screwField === smoothScrewAngleKey ? async candidate => {
    const result = await evaluate(candidate, index);
    if (!result?.ok || result.checkedScrewWinding === index) return result;
    return { ok: false, revision: result.revision, wallTime: result.wallTime,
      error: { code: 'GEOMETRY', title: 'Screw winding was not verified', hint: 'Review the edit in a Studio session with native winding validation.', detail: '' } };
  } : evaluate;
  const summary = detach ? `detached Extrude to face at ${index} to its current Distance` : `edited ${index}: ${featureLabel(rm.doc.nodes[index], index, rm.doc.nodes)}`;
  return accept(state, rm.doc, evaluateEdit, options, summary,
    rm.changes.length ? { rematched: rm.changes.map(c => ({ feature: c.node, was: c.from, now: c.to })), note_rematched: 'these stored names were renumbered by the edit and matched again by their geometry; check them' } : {}, true);
}
export async function deleteFeatureTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'DELETE');
  if (refusal) return refusal;
  const r = deleteFeature(state.doc, Number(args.index));
  if ('error' in r) return fail(state, r.error);
  return accept(state, r.doc, evaluate, options, `deleted feature${r.removed.length > 1 ? 's' : ''} ${r.removed.join(', ')}`, { note_indices: 'later features moved down; face and edge names (by feature id) stayed as they were' });
}

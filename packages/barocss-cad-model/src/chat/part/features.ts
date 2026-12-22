// The v2 `features` group's handlers (R3, moved verbatim from chat/tools.ts's runPartTool): the feature tree's
// commands, raw nodes, edits and deletes, materials, and the person's rows (stock, frame stock, sections, welds).
import { commandById, givenValues, shownFields, type Ctx, type Values } from '../../app/commands';
import { agentRotatePivot } from './agentRotatePivot';
import { agentVertexMove } from './agentVertexMove';
import { canSetAgentClosedShellCaps, canSetAgentShellCap, canSetAgentShellCorner } from '../../app/shellCorner';
import { PIVOT_FACE } from '../../app/pivotFaceCommand';
import { sweepFixedAxes } from '../../app/profileCommands';
import { featureLabel } from '../../doc/labels';
import type { StudioDoc } from '../../doc/types';
import { DIRECT_RULED_COMMAND, proposeDirectRuledCommand } from '../directRuledProposal';
import { DIRECT_GUIDED_FILL_COMMAND, proposeDirectGuidedFillCommand } from '../directGuidedFillProposal';
import { DIRECT_THICKEN_COMMAND, proposeDirectThickenCommand } from '../directThickenProposal';
import { resolveNames, resolveSelectors } from '../names';
import { type ChatState, type Evaluate, type ToolOutcome, type PartHandler, type CallOptions, json, accept, fail, checkValues, list } from '../toolKit';
import { isObj } from '../../util/guards';
import { mountRowsOf } from '../../engine/mountRows';
import { mountAxis } from '../../app/mounts';
import { featureId } from '../../doc/ids';
import { sweepSourceRevision } from '../sweepSource';
import { isReferencePlaneEdit } from '../../app/offsetPlanePick';
import { extrudeReviewedDraft, extrudeToReviewedFace } from './reviewedExtrude';
import { reviewedShellWallsProblem } from './reviewedShellWalls';

import { CHAT_COMMANDS, COMMAND_DOCS } from './featureCommandDocs';
import { checkFeatureRevision } from './featureRevisionCheck';
import { addFeaturesTool, deleteFeatureTool, editFeatureTool, listFeatureEditFields } from './featureTreeEditTools';
import { loadRowsTool, setCastingTool, setFrameSectionsTool, setFrameStockTool, setMaterialTool, setParametersTool, setStockTool, setWeldsTool } from './featureMaterialAndRowTools';

export { CHAT_COMMANDS, COMMAND_DOCS };

async function runCommandTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  if (args.command === DIRECT_RULED_COMMAND.command) return proposeDirectRuledCommand(state, args, evaluate, options);
  if (args.command === DIRECT_GUIDED_FILL_COMMAND.command) return proposeDirectGuidedFillCommand(state, args, evaluate, options);
  if (args.command === DIRECT_THICKEN_COMMAND.command) return proposeDirectThickenCommand(state, args, evaluate, options);
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'COMMAND');
  if (refusal) return refusal;
  const cmd = commandById(String(args.command));
  if (!cmd?.build) return fail(state, `Unknown command "${String(args.command)}". Commands: ${CHAT_COMMANDS.join(', ')}.`);
  const rib = cmd.id === 'rib';
  if (rib) {
    const face = Array.isArray(args.faces) && args.faces.length === 1 ? args.faces[0] : undefined;
    if (state.partOf || args.expectedRevision === undefined || typeof face !== 'string'
      || list(args.edges).length || list(args.bodies).length || args.point !== undefined
      || state.bodies.flatMap(body => body.mesh.faces.filter(candidate => candidate.nativePlaneName === face)).length !== 1)
      return fail(state, 'Rib needs the current expectedRevision and one exact original native face name in the base part.', { code: 'COMMAND_INPUT' });
    if (args.values !== undefined && (!isObj(args.values) || Object.values(args.values).some(value => !Number.isFinite(value))))
      return fail(state, 'Rib values must be finite numbers in mm.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === PIVOT_FACE) {
    const face = Array.isArray(args.faces) && args.faces.length === 1 ? args.faces[0] : undefined;
    const edge = Array.isArray(args.edges) && args.edges.length === 1 ? args.edges[0] : undefined;
    if (args.expectedRevision === undefined || typeof face !== 'string' || typeof edge !== 'string'
      || list(args.bodies).length || args.point !== undefined
      || state.bodies.flatMap(body => body.mesh.faces.filter(candidate => candidate.nativePlaneName === face)).length !== 1
      || state.bodies.flatMap(body => body.mesh.edges.filter(candidate => candidate.nativeLine && candidate.names.length === 1 && candidate.names[0] === edge)).length !== 1)
      return fail(state, 'Pivot face needs the current expectedRevision and exact, unique names for one native face and its straight edge.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === 'extrude' && isObj(args.values)) {
    if (args.values.depth === 'to-face') return extrudeToReviewedFace(state, args, args.values, evaluate, options);
    if (Object.hasOwn(args.values, 'sketch')) return extrudeReviewedDraft(state, args, args.values, evaluate, options);
  }
  const sketchTurn = cmd.id === 'ruled-turn' || cmd.id === 'smooth-turn' || cmd.id === 'smooth-screw';
  if (sketchTurn) {
    if (args.expectedRevision === undefined)
      return fail(state, `${cmd.label} needs expectedRevision from query.rebuild for the same part.`, { code: 'COMMAND_INPUT' });
    if (args.faces !== undefined || args.edges !== undefined || args.bodies !== undefined || args.point !== undefined)
      return fail(state, `${cmd.label} takes one stable sketch ID in values.sketch and no face, edge, body or point selection.`, { code: 'COMMAND_INPUT' });
  }
  // (Faces and edges by name or by selector, A1.2: each selector resolves to its name, reported back.)
  const rawBodies = list(args.bodies);
  const instanceTargets = (
    ((cmd.id === 'align' || cmd.id === 'distribute')
      && rawBodies.length >= (cmd.id === 'distribute' ? 3 : 2)
      && !list(args.faces).length && !list(args.edges).length)
    || (cmd.id === 'center-between-faces' && rawBodies.length === 1 && !list(args.edges).length)
  ) && rawBodies.every(entry => typeof entry === 'string' && !state.bodies.some(body => body.key === entry) && state.doc.instances?.some(inst => inst.id === entry));
  const sel = resolveSelectors(state.doc.nodes, state.bodies, { faces: list(args.faces), edges: list(args.edges), bodies: instanceTargets ? [] : rawBodies });
  if (sel.error) return fail(state, sel.error);
  const deleteFace = cmd.id === 'delete-face';
  if (deleteFace && sel.names.faces.length > 2) return fail(state, 'Delete face takes one original face or two distinct bore walls of the same flat two-hole plate.');
  const { selection, unknown } = resolveNames(state.bodies, sel.names, deleteFace);
  if (unknown.length) {
    const names = unknown.map(n => `"${n}"`).join(', ');
    if (deleteFace) return fail(state, `Delete face could not resolve a unique target named ${names}. Use the exact native face name from query.summary or query.render.`);
    return fail(state, `No face, edge or body named ${names} on the current part. Use the names from the last result or get_part_summary.`);
  }
  if (deleteFace && selection.faces.length !== sel.names.faces.length)
    return fail(state, 'Delete face needs distinct original faces; duplicate names or aliases of the same face are not supported.');
  if (cmd.id === 'shell' && new Set(sel.names.faces).size !== sel.names.faces.length)
    return fail(state, 'Shell needs distinct face names for its openings. Send each opening once.', { code: 'COMMAND_INPUT' });
  const point = Array.isArray(args.point) && args.point.length === 3 ? args.point.map(Number) as [number, number, number] : undefined;
  let given = isObj(args.values) ? args.values : {};
  if (cmd.id === 'draft' && Object.hasOwn(given, 'neutral') && !Object.hasOwn(given, 'neutralMode'))
    given = { ...given, neutralMode: 'fixed' };
  const perFaceShell = cmd.id === 'shell' && given.wallMode === 'per-face';
  const separateShellCaps = cmd.id === 'shell' && given.wallMode === 'separate-caps';
  const separateShellCap = cmd.id === 'shell'
    ? given.wallMode === 'separate-floor' ? 'floor' : given.wallMode === 'separate-ceiling' ? 'ceiling' : undefined
    : undefined;
  if (separateShellCap) {
    const thickness = given[`${separateShellCap}Thickness`], opening = separateShellCap === 'floor' ? 'top' : 'bottom';
    if (state.partOf || args.expectedRevision === undefined || args.bodies !== undefined || args.edges !== undefined ||
      args.point !== undefined || typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0 ||
      !canSetAgentShellCap({ doc: state.doc, bodies: state.bodies, selection }, args.faces, separateShellCap)) {
      return fail(state, `A separate Shell ${separateShellCap} needs a revision, one exact original upright L or circular ${opening} face and a positive numeric ${separateShellCap} thickness.`, { code: 'COMMAND_INPUT' });
    }
  }
  if (separateShellCaps) {
    const caps = [given.floorThickness, given.ceilingThickness];
    if (state.partOf || args.expectedRevision === undefined || args.faces !== undefined || args.edges !== undefined || args.point !== undefined
      || caps.some(value => typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      || !canSetAgentClosedShellCaps({ doc: state.doc, bodies: state.bodies, selection }, args.bodies))
      return fail(state, 'Separate Shell floor and ceiling need a revision, one exact original upright L or cylindrical body ID and two positive numeric thicknesses.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === 'shell' && (given.join === 'sharp' || given.join === 'arc')) {
    if (args.expectedRevision === undefined)
      return fail(state, 'An explicit Shell inner corner needs expectedRevision from query.rebuild for the same part.', { code: 'COMMAND_INPUT' });
    if (state.partOf || args.point !== undefined || !canSetAgentShellCorner({ doc: state.doc, bodies: state.bodies, selection }, args.bodies, args.faces))
      return fail(state, 'An explicit Shell inner corner needs one exact original body ID for a closed upright L extrusion, or its single original end cap name.', { code: 'COMMAND_INPUT' });
  }
  const toPlane = isReferencePlaneEdit(cmd.id, { offsetMode: typeof given.offsetMode === 'string' ? given.offsetMode : '' });
  const [sourceFace, referenceFace] = selection.faces;
  if (toPlane && (sel.names.faces.length !== 2 || selection.faces.length !== 2 ||
      sel.names.faces.some(name => state.bodies.flatMap(body => body.mesh.faces.filter(face => face.name === name && face.nativePlaneName === name)).length !== 1)))
    return fail(state, `${cmd.id === 'offset-face' ? 'Offset face to plane' : cmd.label} needs two unique native face names in source, reference order.`);
  const rawSketches = Array.isArray(args.sketches)
    ? args.sketches.filter((i): i is number => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < state.doc.nodes.length)
    : undefined;
  let ctx: Ctx = { doc: state.doc, bodies: state.bodies, selection: { ...(toPlane ? { ...selection, faces: [sourceFace] } : selection), ...(rawSketches?.length ? { sketches: rawSketches } : {}) }, ...(instanceTargets ? { instanceSelection: rawBodies as string[] } : {}), pick: point };
  let cutSource: { source: string; target: string; body: string } | undefined;
  let rotatePivot: { edge: string; endpoint?: 'from' | 'to' } | undefined;
  let moveReferences: Values | undefined;
  if (cmd.id === 'rotate' && Object.hasOwn(given, 'about')) {
    const pivot = agentRotatePivot(ctx, args, given, state.partOf);
    if ('error' in pivot) return fail(state, pivot.error, { code: 'COMMAND_INPUT' });
    rotatePivot = pivot;
    given = pivot.values;
  } else if (cmd.id === 'move' && given.mode === 'vertex-to-vertex') {
    const move = agentVertexMove(ctx, args, given, state.partOf);
    if ('error' in move) return fail(state, move.error, { code: 'COMMAND_INPUT' });
    ctx = move.context;
    moveReferences = move.references;
    given = {};
  } else if (cmd.id === 'sweep-curve') {
    const { sketch, path, pathRevision, representation, guide, guideRevision, ...other } = given;
    if (typeof sketch !== 'string' || typeof path !== 'string' || !sketch.trim() || !path.trim()
      || typeof pathRevision !== 'string' || !/^[0-9a-f]{64}$/.test(pathRevision))
      return fail(state, 'Sweep needs a stable sketch ID, a visible Direct curve ID and its revision from query.summary.');
    if (args.faces !== undefined || args.edges !== undefined || args.bodies !== undefined || args.point !== undefined)
      return fail(state, 'Sweep takes its profile and path from values.sketch and values.path.');
    if (representation !== 'exact' && representation !== 'exact-straight')
      return fail(state, 'Sweep representation must be exact or exact-straight.');
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === sketch ? [index] : []);
    const index = matches[0], node = state.doc.nodes[index];
    if (matches.length !== 1 || node?.kind !== 'sketch' || node.suppressed)
      return fail(state, 'Sweep needs one active finished sketch with the given ID.');
    const source = await sweepSourceRevision(state.doc, path);
    if ('error' in source) return fail(state, source.error);
    if (source.revision !== pathRevision) return fail(state, 'The Sweep path geometry changed. Read the current curve and make a new proposal.');
    if ((other.sweepFrame === 'frenet' || other.sweepFrame === 'fixed' || other.sweepFrame === 'binormal') && (guide !== undefined || guideRevision !== undefined))
      return fail(state, 'Choose a section frame or a section guide.');
    if (other.sweepFrame !== 'fixed' && sweepFixedAxes.some(({ key }) => Object.hasOwn(other, key)))
      return fail(state, 'The fixed direction components need sweepFrame set to fixed.');
    if (guide !== undefined || guideRevision !== undefined) {
      if (representation !== 'exact' || typeof guide !== 'string' || guide === path
        || typeof guideRevision !== 'string' || !/^[0-9a-f]{64}$/.test(guideRevision))
        return fail(state, 'Guided Sweep needs a distinct guide curve ID and its revision from query.summary.');
      const copied = await sweepSourceRevision(state.doc, guide);
      if ('error' in copied) return fail(state, copied.error);
      if (copied.revision !== guideRevision) return fail(state, 'The Sweep guide geometry changed. Read the current curve and make a new proposal.');
    }
    ctx = { ...ctx, selection: { ...selection, sketches: [index] }, direct: [path] };
    given = { ...other, representation, ...(typeof guide === 'string' ? { guide } : {}) };
  } else if (sketchTurn) {
    const { sketch, ...other } = given;
    if (typeof sketch !== 'string' || !sketch.trim())
      return fail(state, `${cmd.label} needs one stable sketch ID in values.sketch.`, { code: 'COMMAND_INPUT' });
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === sketch ? [index] : []);
    if (matches.length !== 1)
      return fail(state, `${cmd.label} needs one current sketch with that ID from query.summary.`, { code: 'COMMAND_INPUT' });
    ctx = { ...ctx, selection: { ...selection, sketches: matches } };
    given = other;
  } else if ((cmd.id === 'rectangular-feature-pattern' || cmd.id === 'linear-feature-pattern' || cmd.id === 'circular-feature-pattern' || cmd.id === 'fill-feature-pattern' || cmd.id === 'curve-feature-pattern') && Object.hasOwn(given, 'source')) {
    const { source, ...other } = given;
    if (args.expectedRevision === undefined)
      return fail(state, 'An explicit cut source needs expectedRevision from query.rebuild for the same part.', { code: 'COMMAND_INPUT' });
    const body = state.bodies[selection.bodies[0]];
    if (sel.names.bodies.length !== 1 || !body || body.ref?.side !== 'solid' ||
      (args.faces !== undefined && (!Array.isArray(args.faces) || args.faces.length > 0)) ||
      (args.edges !== undefined && (!Array.isArray(args.edges) || args.edges.length > 0)) || args.point !== undefined)
      return fail(state, 'An explicit cut source needs one current solid body and no face, edge or point selection.', { code: 'COMMAND_INPUT' });
    if (typeof source !== 'string' || !source.trim())
      return fail(state, 'Set values.source to the stable ID of the earlier Subtract from query.summary.', { code: 'COMMAND_INPUT' });
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === source ? [index] : []);
    const [index] = matches;
    if (matches.length !== 1 || index === body.ref.node)
      return fail(state, 'An explicit cut source must name one earlier feature distinct from the selected body’s current Subtract.', { code: 'COMMAND_INPUT' });
    ctx = { ...ctx, rectangularCutSource: { node: index, side: 'solid' } };
    given = other;
    cutSource = { source, target: featureId(state.doc.nodes, body.ref.node), body: body.key };
  }
  if (perFaceShell) {
    const problem = reviewedShellWallsProblem(ctx, sel.names, args, given);
    if (problem) return fail(state, problem, { code: 'COMMAND_INPUT' });
  }
  const avail = cmd.available(ctx);
  if (!avail.ok) return fail(state, `${cmd.label} can’t run: ${avail.reason}`);
  const fieldMode: Values | undefined = cmd.id === 'sweep-curve' ? { representation: String(given.representation) }
    : perFaceShell || separateShellCap || separateShellCaps ? { wallMode: String(given.wallMode) } : undefined;
  const fields = cmd.fields?.(ctx, fieldMode) ?? [];
  const bad = Object.keys(given).filter(k => !fields.some(f => f.key === k));
  if (bad.length) return fail(state, `${cmd.label} has no value ${bad.map(k => `"${k}"`).join(', ')}; its values are ${fields.map(f => `${f.key} (${f.label})`).join(', ') || 'none'}.`);
  let values: Values = givenValues(cmd, ctx, cmd.defaults?.(ctx) ?? {}, Object.fromEntries(Object.entries(given).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)])));
  const why = checkValues(fields, values);
  if (why) return fail(state, `${cmd.label}: ${why}`);
  if (toPlane) {
    const picked = cmd.onPick?.(ctx, values, { face: referenceFace, edge: null });
    if (!picked || typeof picked.error === 'string') return fail(state, typeof picked?.error === 'string' ? picked.error : 'The reference plane is unavailable.');
    values = picked;
  }
  // (A command's own refusal — its build throws it — comes back as the tool's, the part unchanged; O14's typed ones among them.)
  let next: StudioDoc;
  try { next = cmd.build(ctx, values); } catch (e) { return fail(state, `${cmd.label}: ${e instanceof Error ? e.message : String(e)}`); }
  const shown: Values = { ...moveReferences };
  if (cutSource) shown.source = cutSource.source;
  if (rotatePivot) {
    shown.edge = rotatePivot.edge;
    if (rotatePivot.endpoint) shown.endpoint = rotatePivot.endpoint;
  }
  for (const field of shownFields(fields, values)) shown[field.key] = field.kind === 'file' ? field.filename(values[field.key]) ?? 'Font file' : values[field.key];
  const offset = next.nodes[state.doc.nodes.length];
  if (toPlane && offset?.kind === 'offset-face' && offset.target && state.doc.nodes[offset.parent.node]?.kind === 'sweep-curve') {
    shown.sourceFace = offset.faces[0];
    shown.referenceFeature = offset.target.feature;
    shown.referenceFace = offset.target.face;
  }
  // (O14: a mount reports its row's source and its output axis — for a concentric mate, or set_frames as it is.)
  if (cmd.id === 'mount') {
    const row = mountRowsOf(state.doc).get(String(values.row))!, f = selection.faces[0], face = state.bodies[f.body].mesh.faces[f.face], k = [0, 1, 2].find(i => Math.abs(Math.abs(face.normal[i]) - 1) < 1e-6)!;
    const mount = { row: row.id, ...(row.designation ? { designation: row.designation } : {}), type: row.type, ...(row.source ? { source: row.source } : { estimate: true }), ...(row.unchecked?.length ? { unchecked: row.unchecked } : {}),
      axis: mountAxis(row, face, face.centroid[k], Number(values.x), Number(values.y), Number(values.turn ?? 0)), shaft: row.shaft };
    return accept(state, next, evaluate, options, `${cmd.label} ${json(shown)}`, { ...(sel.resolved.length ? { resolved: sel.resolved } : {}), mount, added: next.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, next.nodes)}`) });
  }
  if (cmd.id === 'remove-history') {
    const prevNodes = new Set(state.doc.nodes);
    const baseIndex = next.nodes.findIndex(n => n.kind === 'base-feature' && !prevNodes.has(n));
    const collapsed = Math.max(0, state.doc.nodes.length - next.nodes.length + (baseIndex >= 0 ? 1 : 0));
    const baseFeature = baseIndex >= 0 ? `${baseIndex}: ${featureLabel(next.nodes[baseIndex]!, baseIndex, next.nodes)}` : undefined;
    return accept(state, next, evaluate, options, `${cmd.label}`, {
      ...(sel.resolved.length ? { resolved: sel.resolved } : {}),
      ...(baseFeature ? { baseFeature } : {}),
      collapsed,
    });
  }
  return accept(state, next, evaluate, options, `${cmd.label} ${json(shown)}`, { ...(sel.resolved.length ? { resolved: sel.resolved } : {}), ...(cutSource ? { cutSource } : {}), added: next.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, next.nodes)}`) });
}

/** The feature group's handlers, by v1 tool name (R3). */
export const FEATURE_HANDLERS: Readonly<Record<string, PartHandler>> = { list_feature_edit_fields: listFeatureEditFields, run_command: runCommandTool, add_features: addFeaturesTool, edit_feature: editFeatureTool, delete_feature: deleteFeatureTool, set_material: setMaterialTool, load_rows: loadRowsTool, set_stock: setStockTool, set_casting: setCastingTool, set_frame_stock: setFrameStockTool, set_parameters: setParametersTool, set_frame_sections: setFrameSectionsTool, set_welds: setWeldsTool };

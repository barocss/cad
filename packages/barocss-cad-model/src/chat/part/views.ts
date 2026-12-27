// The part's view handlers (R3, moved verbatim from chat/tools.ts's runPartTool): rendered views, a face's or an
// edge's detail, and the selection by name.
import { resolveNames, resolveSelectors, type NameSelection } from '../names';
import { edgeDetail, faceDetail } from '../observe';
import { renderDiffViews, renderDirectViews, renderViews } from '../views';
import { type ChatState, type Evaluate, type ToolOutcome, type PartHandler, type PartRun, json, fail, strings, list } from '../toolKit';
import { isObj } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import { loadDirect } from '../../engine/directModule';
import { partBreps, type BodyResult } from '../../engine/evaluate';
import type { StudioDoc } from '../../doc/types';
import { directInspectionRevision } from '../sweepSource';
import { proposalRevisionOf } from '../proposals';
import { isDirectPin, pinnedDirectCandidate, type DirectCandidatePin } from './directCandidate';
import { reviewModelCandidate } from './modelCandidate';
import { previewProposalWith } from './previewProposal';
import { nativeFaceReview } from './nativeFaceReview';
import { inspectGuidedFill } from './guidedFillInspection';
import { evaluateCurve, surfaceDomain, type Brep } from '@barocss/cad';
import type { InspectionLabelMode } from '@barocss/cad-projection';

function brepsOf(doc: StudioDoc, bodies: readonly BodyResult[]): Brep[] {
  const all = partBreps(doc);
  if (!bodies.length) return all.map(b => b.brep);
  const keys = new Set(bodies.map(b => b.key));
  const filtered = all.filter(b => keys.has(b.key)).map(b => b.brep);
  return filtered.length ? filtered : all.map(b => b.brep);
}

async function renderDirectReview(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, dispatch: PartRun): Promise<ToolOutcome> {
  const { expectedDirectRevision, proposal, expectedProposalRevision } = args;
  if (!isDirectPin(expectedDirectRevision) || args.expectedRevision !== undefined || args.highlight !== undefined || args.section !== undefined || args.labels !== undefined || args.explode !== undefined || args.diff !== undefined)
    return fail(state, 'For Direct review, pass direct_revision from query.summary as expectedDirectRevision without expectedRevision, highlight, section, labels, explode or diff.', { code: 'DIRECT_RENDER_INPUT' });
  if (state.partOf || state.doc.instances?.length)
    return fail(state, 'Use Direct review in the base part of a document without placed parts.', { code: 'DIRECT_RENDER_SCOPE' });
  if (state.bodies.length && proposal === undefined && expectedProposalRevision === undefined)
    return fail(state, 'Use sheet and curve review on a base document with only Direct geometry to display.', { code: 'DIRECT_RENDER_SCOPE' });

  let doc = state.doc;
  const baseDirectRevision = directInspectionRevision(doc);
  if (expectedDirectRevision !== baseDirectRevision)
    return fail(state, 'The Direct inputs changed. Read query.summary again.', { code: 'DIRECT_RENDER_STALE', expectedDirectRevision, revision: baseDirectRevision });
  let candidate: DirectCandidatePin | undefined;
  if (proposal !== undefined || expectedProposalRevision !== undefined) {
    const replay = await pinnedDirectCandidate(state, args, baseDirectRevision, evaluate, dispatch, 'RENDER');
    if ('refusal' in replay) return replay.refusal;
    const { preview } = replay;
    candidate = replay.candidate;
    if (replay.kind === 'solid') {
      const result = await renderViews(preview.doc, preview.bodies, evaluate);
      if (typeof result === 'string') return fail(state, result, { code: 'DIRECT_RENDER_PROPOSAL_FAILED' });
      const { image, ...rest } = result;
      return { state, content: json({ revision: revisionOf(preview.doc), ...rest, candidate: { ...candidate, directRevision: directInspectionRevision(preview.doc) } }),
        isError: false, changed: false, summary: `Solid proposal ${candidate.proposal}`, images: [{ data: image, mediaType: 'image/png' }] };
    }
    if (preview.doc.direct === doc.direct)
      return fail(state, 'The replay did not produce a Direct candidate.', { code: 'DIRECT_RENDER_PROPOSAL_FAILED' });
    doc = preview.doc;
  }
  const result = await renderDirectViews(doc);
  if (!result) return fail(state, 'There is no visible Direct curve or sheet to render.', { code: 'DIRECT_RENDER_EMPTY' });
  const { image, ...rest } = result;
  return { state, content: json({ revision: candidate ? directInspectionRevision(doc) : baseDirectRevision, ...rest, ...(candidate ? { candidate } : {}) }),
    isError: false, changed: false, summary: candidate ? `Direct proposal ${candidate.proposal}` : `Direct views (${rest.directObjects.length} objects)`,
    images: [{ data: image, mediaType: 'image/png' }] };
}

const VALID_LABEL_MODES: ReadonlySet<string> = new Set(['faces', 'edges', 'both', 'none']);

async function renderVisualDiffTool(
  state: ChatState,
  args: Record<string, unknown>,
  evaluate: Evaluate,
  dispatch: PartRun,
  orientation: 'opposite' | undefined,
  explode: number | undefined,
): Promise<ToolOutcome> {
  if (args.expectedDirectRevision !== undefined)
    return fail(state, 'Visual diff is only supported for solid views, not Direct review.', { code: 'RENDER_DIFF_SCOPE' });
  if (args.section !== undefined || args.highlight !== undefined)
    return fail(state, 'Visual diff cannot be combined with highlight or section.', { code: 'RENDER_DIFF_INPUT' });
  if (args.expectedRevision !== undefined && (typeof args.expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(args.expectedRevision)))
    return fail(state, 'expectedRevision must be the 16-digit revision from query.rebuild for the same part.', { code: 'RENDER_INPUT' });
  const baseRevision = revisionOf(state.doc);
  if (args.expectedRevision !== undefined && args.expectedRevision !== baseRevision)
    return fail(state, 'The part changed since the requested revision. Read query.rebuild again for the same part.', { code: 'RENDER_STALE', expectedRevision: args.expectedRevision, revision: baseRevision });

  if (args.proposal !== undefined) {
    if (typeof args.proposal !== 'string' || !args.proposal)
      return fail(state, 'proposal must be a non-empty proposal ID from proposals.list.', { code: 'RENDER_DIFF_INPUT' });
    const pending = state.doc.proposals?.find(q => q.id === args.proposal);
    if (!pending) return fail(state, `No proposal ${args.proposal}.`, { code: 'RENDER_DIFF_PROPOSAL' });
    if (args.expectedProposalRevision !== undefined) {
      if (typeof args.expectedProposalRevision !== 'string' || !/^[a-f0-9]{64}$/.test(args.expectedProposalRevision))
        return fail(state, 'expectedProposalRevision must be a 64-digit revision from proposals.list.', { code: 'RENDER_DIFF_INPUT' });
      const actualRev = proposalRevisionOf(pending);
      if (args.expectedProposalRevision !== actualRev)
        return fail(state, 'The proposal changed since the requested revision. Read proposals.list again.', { code: 'RENDER_STALE', expectedProposalRevision: args.expectedProposalRevision, revision: actualRev });
    }
    const preview = await previewProposalWith(dispatch, state, args.proposal, evaluate);
    if ('error' in preview) return fail(state, preview.error, { code: 'RENDER_DIFF_PROPOSAL_FAILED' });
    const beforeBreps = brepsOf(state.doc, state.bodies);
    const afterBreps = brepsOf(preview.doc, preview.bodies);
    const diffRes = await renderDiffViews(beforeBreps, afterBreps, {
      baseline: 'proposal',
      ...(orientation ? { orientation } : {}),
      ...(explode !== undefined ? { explode } : {}),
    });
    if (typeof diffRes === 'string') return fail(state, diffRes, { code: 'RENDER_DIFF_EMPTY' });
    const { image, ...rest } = diffRes;
    return {
      state,
      content: json({ revision: revisionOf(preview.doc), baseRevision, proposal: args.proposal, ...rest }),
      isError: false,
      changed: false,
      summary: `visual diff (${args.proposal}: ${rest.diff.totalChangedPixels} changed px)`,
      images: [{ data: image, mediaType: 'image/png' }],
    };
  }

  if (args.expectedProposalRevision !== undefined)
    return fail(state, 'Pass proposal together with expectedProposalRevision for a proposal visual diff.', { code: 'RENDER_DIFF_INPUT' });
  if (!state.turnBase || state.doc === state.turnBase || revisionOf(state.doc) === revisionOf(state.turnBase))
    return fail(state, 'There is no baseline change to diff in this turn. Make an edit first or pass an open proposal ID.', { code: 'RENDER_DIFF_NO_BASELINE' });

  const beforeBreps = partBreps(state.turnBase).map(b => b.brep);
  const afterBreps = brepsOf(state.doc, state.bodies);
  const diffRes = await renderDiffViews(beforeBreps, afterBreps, {
    baseline: 'turnBase',
    ...(orientation ? { orientation } : {}),
    ...(explode !== undefined ? { explode } : {}),
  });
  if (typeof diffRes === 'string') return fail(state, diffRes, { code: 'RENDER_DIFF_EMPTY' });
  const { image, ...rest } = diffRes;
  return {
    state,
    content: json({ revision: baseRevision, baseRevision: revisionOf(state.turnBase), ...rest }),
    isError: false,
    changed: false,
    summary: `visual diff (${rest.diff.totalChangedPixels} changed px)`,
    images: [{ data: image, mediaType: 'image/png' }],
  };
}

const renderViewsTool: PartHandler = async (state, args, evaluate, _options, dispatch) => {
  const orientation = args.orientation === 'opposite' ? 'opposite' as const : undefined;
  if (orientation && (args.expectedDirectRevision !== undefined || args.section !== undefined))
    return fail(state, 'Use opposite orientation for solid views without a section.', { code: 'RENDER_ORIENTATION_SCOPE' });
  let labels: InspectionLabelMode | undefined;
  if (args.labels !== undefined) {
    if (typeof args.labels !== 'string' || !VALID_LABEL_MODES.has(args.labels))
      return fail(state, 'labels must be one of "faces", "edges", "both", or "none".', { code: 'RENDER_INPUT' });
    labels = args.labels as InspectionLabelMode;
  }
  let explode: number | undefined;
  if (args.explode !== undefined) {
    if (typeof args.explode !== 'number' || !Number.isFinite(args.explode) || args.explode <= 0 || args.explode > 3)
      return fail(state, 'explode must be a finite number greater than 0 and at most 3.', { code: 'RENDER_INPUT' });
    explode = args.explode;
  }
  if (args.diff !== undefined && typeof args.diff !== 'boolean')
    return fail(state, 'diff must be a boolean.', { code: 'RENDER_INPUT' });
  if (args.diff === true)
    return renderVisualDiffTool(state, args, evaluate, dispatch, orientation, explode);

  if (args.expectedDirectRevision === undefined && args.expectedRevision !== undefined &&
    (args.proposal !== undefined || args.expectedProposalRevision !== undefined)) {
    const review = await reviewModelCandidate(state, args, evaluate, dispatch, false);
    if ('refusal' in review) return review.refusal;
    const { image, ...views } = review.result;
    return { state, content: json({ revision: review.revision, ...views, candidate: review.candidate, ...review.geometry }),
      isError: false, changed: false, summary: `${review.label} ${review.candidate.proposal}`, images: [{ data: image, mediaType: 'image/png' }] };
  }
  if (args.expectedDirectRevision !== undefined || args.proposal !== undefined || args.expectedProposalRevision !== undefined)
    return renderDirectReview(state, args, evaluate, dispatch);
  if (args.expectedRevision !== undefined && (typeof args.expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(args.expectedRevision)))
    return fail(state, 'expectedRevision must be the 16-digit revision from query.rebuild for the same part.', { code: 'RENDER_INPUT' });
  const revision = revisionOf(state.doc);
  if (args.expectedRevision !== undefined && args.expectedRevision !== revision)
    return fail(state, 'The part changed since the requested revision. Read query.rebuild again for the same part.', { code: 'RENDER_STALE', expectedRevision: args.expectedRevision, revision });
  const highlight = strings(args.highlight), sec = isObj(args.section) ? args.section : undefined;
  if (sec && (!['x', 'y', 'z'].includes(String(sec.axis)) || !Number.isFinite(Number(sec.at)))) return fail(state, 'A section takes an axis (x, y or z) and at (mm).');
  const r = await renderViews(state.doc, state.bodies, evaluate, {
    ...(highlight.length ? { highlight } : {}),
    ...(sec ? { section: { axis: String(sec.axis) as 'x' | 'y' | 'z', at: Number(sec.at) } } : {}),
    ...(orientation ? { orientation } : {}),
    ...(labels !== undefined ? { labels } : {}),
    ...(explode !== undefined ? { explode } : {}),
  });
  if (typeof r === 'string') return fail(state, r);
  const { image, ...rest } = r;
  const faceCount = Object.keys(r.legend).length;
  const edgeCount = r.edgeLegend ? Object.keys(r.edgeLegend).length : 0;
  const labelSummary = edgeCount > 0 && faceCount > 0
    ? `${faceCount} faces, ${edgeCount} edges labelled`
    : edgeCount > 0
      ? `${edgeCount} edges labelled`
      : `${faceCount} faces labelled`;
  const summary = `views (${labelSummary}${r.exploded ? `, exploded ×${r.exploded.factor}` : ''})`;
  return { state, content: json({ revision, ...rest }), isError: false, changed: false, summary, images: [{ data: image, mediaType: 'image/png' }] };
};
async function inspectCurveJoin(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const { curve, parameter, expectedDirectRevision } = args;
  if (args.faces !== undefined || args.edges !== undefined || typeof curve !== 'string' || !curve
    || typeof parameter !== 'number' || !Number.isFinite(parameter)
    || typeof expectedDirectRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDirectRevision))
    return fail(state, 'Use a curve ID, a finite parameter and the direct_revision from query.summary, without faces or edges.', { code: 'DIRECT_JOIN_INPUT' });
  if (state.partOf) return fail(state, 'Inspect a Direct join in the base part.', { code: 'DIRECT_JOIN_SCOPE' });
  const revision = directInspectionRevision(state.doc);
  if (revision !== expectedDirectRevision)
    return fail(state, 'The Direct inputs changed. Read query.summary again.', { code: 'DIRECT_JOIN_STALE', revision });
  const direct = state.doc.direct;
  const matches = direct?.objects.filter(object => object.id === curve) ?? [];
  if (!direct || matches.length !== 1 || matches[0].hidden)
    return fail(state, 'Use the ID of a unique visible Direct curve from query.summary.', { code: 'DIRECT_JOIN_CURVE' });

  const { geometryOf, directJoinTangentAngle } = await loadDirect();
  try {
    const geometry = geometryOf(direct, matches[0]);
    if (geometry.kind === 'curve') {
      const angleDegrees = directJoinTangentAngle(geometry, parameter);
      if (angleDegrees !== null) {
        const curveJoin = { curveId: curve, parameter, point: evaluateCurve(geometry, parameter), angleDegrees, unit: 'degrees', revision };
        return { state, content: json({ curveJoin }), isError: false, changed: false, summary: 'Direct join tangent angle' };
      }
    }
  } catch {
    return fail(state, 'The Direct curve could not be read.', { code: 'DIRECT_JOIN_CURVE' });
  }
  return fail(state, 'The parameter has no supported exact Direct join angle.', { code: 'DIRECT_JOIN_UNAVAILABLE' });
}
async function inspectSurfacePoint(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const { surface, u, v, expectedDirectRevision } = args;
  if (args.faces !== undefined || args.edges !== undefined || args.curve !== undefined || args.parameter !== undefined
    || typeof surface !== 'string' || !surface || typeof u !== 'number' || typeof v !== 'number'
    || !Number.isFinite(u) || !Number.isFinite(v)
    || typeof expectedDirectRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDirectRevision))
    return fail(state, 'Use one surface ID, finite native u and v, and the direct_revision from query.summary.', { code: 'DIRECT_SURFACE_INPUT' });
  if (state.partOf) return fail(state, 'Inspect a Direct surface in the base part.', { code: 'DIRECT_SURFACE_SCOPE' });
  const revision = directInspectionRevision(state.doc);
  if (revision !== expectedDirectRevision)
    return fail(state, 'The Direct inputs changed. Read query.summary again.', { code: 'DIRECT_SURFACE_STALE', revision });
  const direct = state.doc.direct, matches = direct?.objects.filter(object => object.id === surface) ?? [];
  const unavailable = () => fail(state, 'Use the ID of a unique visible untrimmed Direct surface from query.summary.', { code: 'DIRECT_SURFACE_SOURCE' });
  if (!direct || matches.length !== 1 || matches[0].hidden || matches[0].trims?.length) return unavailable();

  const { geometryOf, analyzeSurface } = await loadDirect();
  let domain: ReturnType<typeof surfaceDomain>;
  try {
    const geometry = geometryOf(direct, matches[0]);
    if (geometry.kind !== 'surface') return unavailable();
    domain = surfaceDomain(geometry);
  } catch { return unavailable(); }
  if (u < domain.u[0] || u > domain.u[1] || v < domain.v[0] || v > domain.v[1])
    return fail(state, 'Choose u and v inside the native surface domain.', { code: 'DIRECT_SURFACE_DOMAIN', domain });
  try {
    const { point, normal } = analyzeSurface(direct, surface, u, v);
    return { state, content: json({ surfacePoint: { surfaceId: surface, u, v, point, normal, unit: 'mm', revision } }),
      isError: false, changed: false, summary: 'Direct surface point and normal' };
  } catch {
    return fail(state, 'The native surface normal is unavailable at this parameter pair.', { code: 'DIRECT_SURFACE_NORMAL' });
  }
}

async function inspectNativeFaces(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, dispatch: PartRun): Promise<ToolOutcome> {
  const { faces, expectedRevision, expectedDirectRevision, proposal, expectedProposalRevision } = args;
  if (!Array.isArray(faces) || !faces.length || !faces.every(name => typeof name === 'string' && name.length > 0)
    || [args.edges, args.curve, args.parameter, args.surface, args.u, args.v].some(value => value !== undefined))
    return fail(state, 'For pinned native inspection, supply exact face names in faces.', { code: 'NATIVE_FACE_INPUT' });
  if (expectedDirectRevision === undefined && (args.expectedReviewRevision !== undefined ||
    (expectedRevision !== undefined && (proposal !== undefined || expectedProposalRevision !== undefined)))) {
    const review = await reviewModelCandidate(state, args, evaluate, dispatch, true);
    if ('refusal' in review) return review.refusal;
    if (review.native) {
      const visible = new Set(Object.values(review.result.views).flatMap(view => view.visible_faces));
      if (faces.some(name => !visible.has(name)))
        return fail(state, 'Use an exact occurrence face from the candidate views.', { code: 'NATIVE_FACE_NAME' });
    }
    return nativeFaceReview(state, review.preview.doc, review.preview.bodies, faces, {
      candidate: review.candidate, ...review.geometry, imageSha256: review.result.imageSha256,
    }, review.native);
  }
  if (proposal === undefined && expectedProposalRevision === undefined) {
    if (expectedDirectRevision !== undefined || typeof expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(expectedRevision))
      return fail(state, 'For the current part, supply its model revision as expectedRevision.', { code: 'NATIVE_FACE_INPUT' });
    const revision = revisionOf(state.doc);
    if (expectedRevision !== revision)
      return fail(state, 'The part revision changed. Read query.rebuild again before inspecting faces.', { code: 'NATIVE_FACE_STALE', revision });
    return nativeFaceReview(state, state.doc, state.bodies, faces);
  }
  if (expectedRevision !== undefined || args.expectedReviewRevision !== undefined || !isDirectPin(expectedDirectRevision))
    return fail(state, 'For a pending proposal, supply the Direct and proposal revision pins.', { code: 'DIRECT_INSPECT_INPUT' });
  if (state.partOf || state.doc.instances?.length)
    return fail(state, 'Use pending native face review in the base part of a document without placed parts.', { code: 'DIRECT_INSPECT_SCOPE' });
  const baseDirectRevision = directInspectionRevision(state.doc);
  if (expectedDirectRevision !== baseDirectRevision)
    return fail(state, 'The Direct inputs changed. Read query.summary again.', { code: 'DIRECT_INSPECT_STALE', revision: baseDirectRevision });
  const replay = await pinnedDirectCandidate(state, args, baseDirectRevision, evaluate, dispatch, 'INSPECT');
  if ('refusal' in replay) return replay.refusal;
  const { preview, candidate } = replay;
  return nativeFaceReview(state, preview.doc, preview.bodies, faces, { candidate: { ...candidate, directRevision: directInspectionRevision(preview.doc) } });
}

const inspectTool: PartHandler = async (state, args, evaluate, _options, dispatch) => {
  if (args.guidedFill !== undefined) return inspectGuidedFill(state, args, evaluate, _options, dispatch);
  if (args.orientation === 'opposite' && (args.expectedReviewRevision === undefined || args.expectedDirectRevision !== undefined))
    return fail(state, 'Use opposite orientation with the pinned pending solid image.', { code: 'MODEL_REVIEW_INPUT' });
  if (args.expectedRevision !== undefined || args.proposal !== undefined || args.expectedProposalRevision !== undefined || args.expectedReviewRevision !== undefined)
    return inspectNativeFaces(state, args, evaluate, dispatch);
  if (args.surface !== undefined || args.u !== undefined || args.v !== undefined)
    return inspectSurfacePoint(state, args);
  if (args.curve !== undefined || args.parameter !== undefined || args.expectedDirectRevision !== undefined)
    return inspectCurveJoin(state, args);
  const r = resolveSelectors(state.doc.nodes, state.bodies, { faces: list(args.faces), edges: list(args.edges) });
  if (r.error) return fail(state, r.error);
  const faces = r.names.faces.map(n => faceDetail(state.doc, state.bodies, n) ?? { name: n, error: 'no such face' });
  const edges = r.names.edges.map(n => edgeDetail(state.doc, state.bodies, n) ?? { name: n, error: 'no such edge' });
  const out = { ...(faces.length ? { faces } : {}), ...(edges.length ? { edges } : {}), ...(r.resolved.length ? { resolved: r.resolved } : {}) };
  return { state, content: json(out), isError: false, changed: false, summary: `${faces.length + edges.length} inspected` };
};
async function selectTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const r = resolveSelectors(state.doc.nodes, state.bodies, { faces: list(args.faces), edges: list(args.edges), bodies: list(args.bodies) });
  if (r.error) return fail(state, r.error);
  const sel: NameSelection = r.names, { unknown } = resolveNames(state.bodies, sel);
  if (unknown.length) return fail(state, `No face, edge or body named ${unknown.map(n => `"${n}"`).join(', ')}.`);
  const count = sel.faces.length + sel.edges.length + sel.bodies.length;
  return { state: { ...state, selection: sel }, content: json({ ok: true, selected: sel, ...(r.resolved.length ? { resolved: r.resolved } : {}) }), isError: false, changed: false, summary: `${count} selected` };
}

/** The view group's handlers, by v1 tool name (R3). */
export const VIEW_HANDLERS: Readonly<Record<string, PartHandler>> = { render_views: renderViewsTool, inspect: inspectTool, select: selectTool };

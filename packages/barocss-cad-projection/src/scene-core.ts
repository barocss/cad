import type { Brep, HiddenLineCurve, ProjectedCurve } from '@barocss/cad';
import type { ProjectionFillSelection, ResolvedFillSelections } from './fill-selection.js';
import { adaptProjectionItem, projectionEmptyReason } from './geometry.js';
import {
  projectSceneInputsCore,
  type MultiViewMode,
  type ProjectionDiagnostic,
  type ProjectionFillBackend,
} from './project-core.js';
import type {
  GeometryProjectionDocument,
  ProjectionCoverage,
  ProjectionItem,
  SceneFillSelection,
  SceneProjectionOptions,
} from './scene-types.js';

export type { GeometryProjectionDocument, ProjectionCoverage, ProjectionItem, SceneProjectionOptions } from './scene-types.js';

/** A strict scene failure retains item-level receipts and any partial projection for inspection. */
export class ProjectionSceneError extends Error {
  constructor(message: string, readonly coverage: readonly ProjectionCoverage[], readonly document?: GeometryProjectionDocument) {
    super(message); this.name = 'ProjectionSceneError';
  }
}

export interface SceneFillAdapter {
  readonly fillColor: (color: unknown) => string;
  readonly resolveFillSelections: (breps: readonly Brep[], selections: readonly ProjectionFillSelection[] | undefined) => ResolvedFillSelections | undefined;
  readonly fillBackend: ProjectionFillBackend;
}

function pointLike(curve: ProjectedCurve): boolean {
  if (curve.kind === 'line') return curve.a[0] === curve.b[0] && curve.a[1] === curve.b[1];
  if (curve.kind === 'polyline') return curve.points.length > 0 && curve.points.every(p => p[0] === curve.points[0][0] && p[1] === curve.points[0][1]);
  return curve.u.every(n => n === 0) && curve.v.every(n => n === 0);
}

function sceneFillRequests(
  items: readonly ProjectionItem[],
  selections: readonly SceneFillSelection[] | undefined,
  validateColor: (color: unknown) => string,
): readonly SceneFillSelection[] | undefined {
  if (selections === undefined) return undefined;
  if (!Array.isArray(selections)) throw new Error('Fills must be an array of item selections.');
  if (!selections.length) return undefined;
  return selections.map(selection => {
    if (!selection || typeof selection !== 'object' || typeof selection.item !== 'string') throw new Error('Fill item must identify an input area item.');
    const item = items.find(candidate => candidate.id === selection.item);
    if (!item) throw new Error(`Fill item ${selection.item} does not exist.`);
    if (item.kind === 'empty') throw new Error(`Fill item ${selection.item} is an empty result with no area to fill.`);
    if (item.kind === 'curve' || item.kind === 'hidden' || item.hidden) throw new Error(`Fill item ${selection.item} has no visible area to fill.`);
    if (selection.face !== undefined && (typeof selection.face !== 'string' || !selection.face.length)) throw new Error('Fill face must be a nonempty native face ID or name.');
    return { item: selection.item, color: validateColor(selection.color), ...(selection.face === undefined ? {} : { face: selection.face }) };
  });
}

export function projectSceneCore(
  items: readonly ProjectionItem[],
  options: SceneProjectionOptions,
  mode: MultiViewMode,
  fillAdapter?: SceneFillAdapter,
): GeometryProjectionDocument {
  if (!items.length) throw new Error('There is no geometry to project.');
  if ('curves' in options || 'prefixes' in options) throw new Error('Scene curves and prefixes are assigned from item identities.');
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id.length || ids.has(item.id)) throw new Error('Each projection item requires a unique, nonempty id.');
    if (item.kind === 'empty') projectionEmptyReason(item.reason);
    if ('hidden' in item && item.hidden !== undefined && typeof item.hidden !== 'boolean') throw new Error('An item hidden flag must be boolean.');
    try { encodeURIComponent(item.id); } catch { throw new Error('An item id must contain valid Unicode text.'); }
    ids.add(item.id);
  }
  if (options.chordTolerance !== undefined && (!Number.isFinite(options.chordTolerance) || options.chordTolerance <= 0)) throw new Error('chordTolerance must be finite and positive.');
  if (options.surfaceSegments !== undefined && (!Number.isInteger(options.surfaceSegments) || options.surfaceSegments < 2 || options.surfaceSegments > 128)) throw new Error('surfaceSegments must be an integer from 2 to 128.');
  const { fills, ...projectionOptions } = options;
  const fillRequests = fillAdapter ? sceneFillRequests(items, fills, fillAdapter.fillColor) : undefined;
  // Validate view options independently of adaptation, and keep a deliberate empty result for failed scenes.
  const empty = projectSceneInputsCore([], projectionOptions, mode, undefined, fillAdapter?.fillBackend);
  const breps: Brep[] = [], prefixes: string[] = [], curves: HiddenLineCurve[] = [], coverage: ProjectionCoverage[] = [], diagnostics: ProjectionDiagnostic[] = [];
  const itemBodies = new Map<string, number[]>(), bodyItems: string[] = [];
  for (const item of items) {
    const receipt: ProjectionCoverage = { id: item.id, kind: item.kind, status: 'projected', views: [], diagnostics: [] };
    coverage.push(receipt);
    if (item.kind === 'empty') { receipt.status = 'empty'; receipt.reason = projectionEmptyReason(item.reason); continue; }
    if (item.kind === 'hidden' || item.hidden) {
      Object.assign(receipt, { status: 'empty', skipped: true, reason: 'The input item is deliberately hidden.' }); continue;
    }
    try {
      const adapted = adaptProjectionItem(item, options);
      receipt.diagnostics = adapted.diagnostics;
      diagnostics.push(...adapted.diagnostics.map(d => ({ ...d, item: item.id })));
      if (adapted.empty) { receipt.status = 'empty'; receipt.reason = adapted.empty; continue; }
      if (!adapted.breps.length && !adapted.curves.length) throw new Error('The adapter returned no geometry and no explicit empty reason.');
      itemBodies.set(item.id, adapted.breps.map((_, index) => breps.length + index));
      breps.push(...adapted.breps); prefixes.push(...adapted.breps.map(() => `${encodeURIComponent(item.id)}/`)); bodyItems.push(...adapted.breps.map(() => item.id)); curves.push(...adapted.curves);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      receipt.status = 'failed'; receipt.reason = message;
      receipt.diagnostics = [...receipt.diagnostics, { code: 'ADAPTATION_FAILED', message }];
      diagnostics.push({ code: 'ADAPTATION_FAILED', item: item.id, message });
    }
  }
  let preparedFills: ResolvedFillSelections | undefined;
  if (fillAdapter && fillRequests?.length) {
    const nativeFills: ProjectionFillSelection[] = [];
    for (const request of fillRequests) {
      const indices = itemBodies.get(request.item);
      if (!indices?.length) throw new Error(`Fill item ${request.item} has no adapted area to fill.`);
      if (request.face === undefined) for (const bodyIndex of indices) nativeFills.push({ bodyIndex, color: request.color });
      else {
        const matches = indices.flatMap(bodyIndex => breps[bodyIndex].faces.filter(face => face.id === request.face || face.name === request.face).map(face => ({ bodyIndex, face: face.id, color: request.color })));
        if (matches.length !== 1) throw new Error(matches.length ? `Fill face ${request.face} is ambiguous in item ${request.item}.` : `Fill face ${request.face} does not exist in item ${request.item}.`);
        nativeFills.push(matches[0]);
      }
    }
    preparedFills = fillAdapter.resolveFillSelections(breps, nativeFills);
  }
  let document = empty;
  try { document = projectSceneInputsCore(breps, { ...projectionOptions, prefixes, curves }, mode, preparedFills, fillAdapter?.fillBackend); }
  catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    for (const receipt of coverage) if (receipt.status === 'projected') { receipt.status = 'failed'; receipt.reason = `Scene projection failed: ${message}`; }
    diagnostics.push({ code: 'PROJECTION_FAILED', message });
  }
  for (const receipt of coverage) {
    const prefix = `${encodeURIComponent(receipt.id)}/`;
    receipt.views = document.views.map(({ id, projection }) => {
      const edges = projection.edges.filter(edge => edge.name.startsWith(prefix)), pieces = edges.flatMap(edge => edge.pieces).filter(piece => piece.ink !== false);
      return { id, edges: edges.length, visiblePieces: pieces.filter(piece => piece.visible).length, hiddenPieces: pieces.filter(piece => !piece.visible).length, pointLike: pieces.length > 0 && pieces.every(piece => pointLike(piece.curve)) };
    });
    if (receipt.status === 'projected' && !receipt.views.some(view => view.edges > 0)) {
      receipt.status = 'failed'; receipt.reason = 'The nonempty input produced no named projection edges in any requested view.';
      diagnostics.push({ code: 'NO_OUTPUT', item: receipt.id, message: receipt.reason });
    }
  }
  const kernelDiagnostics = document.diagnostics.map(diagnostic => {
    const edge = diagnostic.edge;
    const owner = edge === undefined ? undefined : coverage.find(receipt => edge.startsWith(`${encodeURIComponent(receipt.id)}/`));
    return owner ? { ...diagnostic, item: owner.id } : diagnostic;
  });
  for (const receipt of coverage) receipt.diagnostics = [...receipt.diagnostics, ...kernelDiagnostics.filter(diagnostic => diagnostic.item === receipt.id).map(({ code, message }) => ({ code, message }))];
  const complete = coverage.every(receipt => receipt.status !== 'failed');
  const result: GeometryProjectionDocument = { ...document, ...(document.fillSelections ? { fillSelections: document.fillSelections.map(selection => ({ ...selection, item: bodyItems[selection.bodyIndex] })) } : {}), diagnostics: [...diagnostics, ...kernelDiagnostics], coverage, complete, partial: !complete };
  if (!complete && options.strict !== false) throw new ProjectionSceneError(`Projection failed for: ${coverage.filter(receipt => receipt.status === 'failed').map(receipt => receipt.id).join(', ')}.`, coverage, result);
  return result;
}

/** Tree-shakeable wireframe-only geometry projection (no fill-visibility / polygon clipping runtime). */
export function projectGeometryWireframe(
  items: readonly ProjectionItem[],
  options: Omit<SceneProjectionOptions, 'fills' | 'fillMode' | 'fillSegmentsPerQuarter'> = {},
): GeometryProjectionDocument {
  return projectSceneCore(items, options, 'single');
}

/** Tree-shakeable wireframe-only four-view geometry projection (no fill-visibility / polygon clipping runtime). */
export function projectGeometryFourViewsWireframe(
  items: readonly ProjectionItem[],
  options: Omit<SceneProjectionOptions, 'view' | 'camera' | 'fills' | 'fillMode' | 'fillSegmentsPerQuarter'> = {},
): GeometryProjectionDocument {
  return projectSceneCore(items, options, 'four');
}

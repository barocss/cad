import type { Brep, HiddenLineCurve, ProjectedCurve } from '@barocss/cad';
import { adaptProjectionItem } from './geometry.js';
import { projectSceneInputs, type ProjectionDiagnostic } from './project.js';
import type { GeometryProjectionDocument, ProjectionCoverage, ProjectionItem, SceneProjectionOptions } from './scene-types.js';
export type { GeometryProjectionDocument, ProjectionCoverage, ProjectionItem, SceneProjectionOptions } from './scene-types.js';

/** A strict scene failure retains item-level receipts and any partial projection for inspection. */
export class ProjectionSceneError extends Error {
  constructor(message: string, readonly coverage: readonly ProjectionCoverage[], readonly document?: GeometryProjectionDocument) {
    super(message); this.name = 'ProjectionSceneError';
  }
}
/** Project native B-reps, free NURBS curves, UV-trimmed surfaces, and triangle meshes together. */
export function projectGeometry(items: readonly ProjectionItem[], options: SceneProjectionOptions = {}): GeometryProjectionDocument {
  return projectScene(items, options, false);
}
/** Explicit four-view version of the same mixed scene and shared kernel occlusion path. */
export function projectGeometryFourViews(items: readonly ProjectionItem[], options: Omit<SceneProjectionOptions, 'view' | 'camera'> = {}): GeometryProjectionDocument {
  return projectScene(items, options, true);
}
function pointLike(curve: ProjectedCurve): boolean {
  if (curve.kind === 'line') return curve.a[0] === curve.b[0] && curve.a[1] === curve.b[1];
  if (curve.kind === 'polyline') return curve.points.length > 0 && curve.points.every(p => p[0] === curve.points[0][0] && p[1] === curve.points[0][1]);
  return curve.u.every(n => n === 0) && curve.v.every(n => n === 0);
}
function projectScene(items: readonly ProjectionItem[], options: SceneProjectionOptions, four: boolean): GeometryProjectionDocument {
  if (!items.length) throw new Error('There is no geometry to project.');
  if ('curves' in options || 'prefixes' in options) throw new Error('Scene curves and prefixes are assigned from item identities.');
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id.length || ids.has(item.id)) throw new Error('Each projection item requires a unique, nonempty id.');
    if ('hidden' in item && item.hidden !== undefined && typeof item.hidden !== 'boolean') throw new Error('An item hidden flag must be boolean.');
    try { encodeURIComponent(item.id); } catch { throw new Error('An item id must contain valid Unicode text.'); }
    ids.add(item.id);
  }
  if (options.chordTolerance !== undefined && (!Number.isFinite(options.chordTolerance) || options.chordTolerance <= 0)) throw new Error('chordTolerance must be finite and positive.');
  if (options.surfaceSegments !== undefined && (!Number.isInteger(options.surfaceSegments) || options.surfaceSegments < 2 || options.surfaceSegments > 128)) throw new Error('surfaceSegments must be an integer from 2 to 128.');
  // Validate view options independently of adaptation, and keep a deliberate empty result for failed scenes.
  const empty = projectSceneInputs([], options, four);
  const breps: Brep[] = [], prefixes: string[] = [], curves: HiddenLineCurve[] = [], coverage: ProjectionCoverage[] = [], diagnostics: ProjectionDiagnostic[] = [];
  for (const item of items) {
    const receipt: ProjectionCoverage = { id: item.id, kind: item.kind, status: 'projected', views: [], diagnostics: [] };
    coverage.push(receipt);
    if (item.kind === 'hidden' || item.hidden) {
      Object.assign(receipt, { status: 'empty', skipped: true, reason: 'The input item is deliberately hidden.' }); continue;
    }
    try {
      const adapted = adaptProjectionItem(item, options);
      receipt.diagnostics = adapted.diagnostics;
      diagnostics.push(...adapted.diagnostics.map(d => ({ ...d, item: item.id })));
      if (adapted.empty) { receipt.status = 'empty'; receipt.reason = adapted.empty; continue; }
      breps.push(...adapted.breps); prefixes.push(...adapted.breps.map(() => `${encodeURIComponent(item.id)}/`)); curves.push(...adapted.curves);
      if (!adapted.breps.length && !adapted.curves.length) throw new Error('The adapter returned no geometry and no explicit empty reason.');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      receipt.status = 'failed'; receipt.reason = message;
      receipt.diagnostics = [...receipt.diagnostics, { code: 'ADAPTATION_FAILED', message }];
      diagnostics.push({ code: 'ADAPTATION_FAILED', item: item.id, message });
    }
  }
  let document = empty;
  try { document = projectSceneInputs(breps, { ...options, prefixes, curves }, four); }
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
  const result: GeometryProjectionDocument = { ...document, diagnostics: [...diagnostics, ...kernelDiagnostics], coverage, complete, partial: !complete };
  if (!complete && options.strict !== false) throw new ProjectionSceneError(`Projection failed for: ${coverage.filter(receipt => receipt.status === 'failed').map(receipt => receipt.id).join(', ')}.`, coverage, result);
  return result;
}

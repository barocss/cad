import { resolveShopTree } from '../engine/shopRows';
import { applyConfigurationToDoc, findConfigurationRow, migrateLegacyConfigurations } from '../engine/configurations';
import { canonical, canonicalOf, fnv64, revisionOf } from '../util/revision';
import { frameGeometry } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import type { DrawingSettings } from './types';
import { refusal, refused } from '../engine/refusal';
import { checkDrawingBodyOwner, checkDrawingScope } from '../engine/drawingScopeCheck';
import type { DrawingScope } from '../doc/drawingScopeTypes';
export type { DrawingBodySelector, DrawingScope } from '../doc/drawingScopeTypes';
export { checkDrawingBodyOwner, checkDrawingScope } from '../engine/drawingScopeCheck';

/** Restrict the new body subset only; existing whole-part and assembly sheets keep their contracts. */
export function assertDrawingBodySettings(s: DrawingSettings): void {
  const scope = drawingScopeOf(s);
  if (scope.kind !== 'part' || !scope.body) return;
  if (s.sheets?.length || (s.sheetContext && s.sheetContext.of !== 1)
    || s.section || s.sections?.length || s.details?.length || s.breaks?.length
    || s.tables?.some(t => t.from !== undefined) || s.balloons || s.weldSymbols
    || s.dimensions.some(d => !['front', 'top', 'right', 'iso'].includes(d.view)))
    throw refusal('DRAWING_SCOPE', 'Selected-body drawings support one ordinary sheet only: no sections, details, breaks, sourced tables, BOM, balloons or weld symbols.');
}

/** Old BOM/balloon sheets retain their assembly meaning. Ordinary drawings default to the base part. */
export function drawingScopeOf(s: DrawingSettings): DrawingScope {
  if (s.scope !== undefined) { const [why] = checkDrawingScope(s.scope); if (why) throw refused(why); return s.scope; }
  return s.balloons || s.tables?.some(t => t.from === 'bom') ? { kind: 'assembly' } : { kind: 'part' };
}
/** Whether the sheet is drawn from the part's made bodies only (O174): a part's drawing documents what it makes, its
 *  bought elements out of its views and sections. An assembly's keeps them, and so does a part's sheet with balloons
 *  (O175): a balloon points at its BOM line's item, a bought one too, so the item is drawn. */
export const drawsMadeOnly = (s: DrawingSettings): boolean => drawingScopeOf(s).kind !== 'assembly' && !s.balloons;
/** Projection identity, including root cuts that the general document revision does not cover. */
export function drawingModelKey(doc: StudioDoc): string {
  const source = canonicalOf(doc);
  return doc.assemblyCuts?.length ? source + '\n' + canonical(doc.assemblyCuts) : source;
}
export function drawingSourceRevision(doc: StudioDoc, scope: DrawingScope): string {
  return scope.kind === 'assembly' ? fnv64(drawingModelKey(doc)) : revisionOf(doc);
}
/** Authored source of a sheet, before drawing-only evaluation changes. */
export function drawingSource(doc: StudioDoc, settings: DrawingSettings): StudioDoc {
  assertDrawingBodySettings(settings);
  const scope = drawingScopeOf(settings);
  if (scope.kind === 'part' && scope.body) { const [why] = checkDrawingBodyOwner(doc, scope.body); if (why) throw refused(why); }
  const cfgSelector = settings.configurationRowId ?? settings.configuration;
  const applyConfigIfBound = (target: StudioDoc): StudioDoc => {
    if (!cfgSelector) return target;
    const table = target.designTable ?? (target.configurations && Object.keys(target.configurations).length > 0 ? migrateLegacyConfigurations(target) : null);
    if (!table || !findConfigurationRow(table, cfgSelector)) {
      throw refusal('DRAWING_SCOPE', `no configuration ${cfgSelector}; select an existing configuration`);
    }
    return applyConfigurationToDoc(target, cfgSelector).doc;
  };
  if (scope.kind === 'assembly') return applyConfigIfBound(doc);
  const local = scope.part === undefined ? doc : doc.instances?.find(i => i.id === scope.part)?.doc;
  if (!local) throw refusal('DRAWING_SCOPE', `no part ${scope.part}; select an existing part`);
  return applyConfigIfBound(local);
}
/** Drawing-only local input. Common assembly/STEP exporters keep their existing instance behavior. */
export function drawingDocument(doc: StudioDoc, settings: DrawingSettings): StudioDoc {
  const scope = drawingScopeOf(settings);
  const local = resolveShopTree(drawingSource(doc, settings), scope.kind === 'part' && scope.part !== undefined ? doc : undefined, scope.kind === 'part' ? scope.part : undefined);
  if (drawingScopeOf(settings).kind === 'assembly') return local;
  // Part-following frames still read their source sketches before instances are excluded from projection.
  // This is a derived evaluation copy only; authored follows records and file settings remain unchanged.
  const nodes = local.nodes.map(n => {
    if (n.kind !== 'frame' || !n.follows || !('part' in n.follows)) return n;
    const g = frameGeometry(local.nodes, n, local.parameters, local.instances);
    if ('code' in g) throw refusal(g.code, g.error);
    return { ...n, follows: undefined, points: g.points, segments: g.segments };
  });
  return { ...local, nodes, instances: undefined, mates: undefined };
}
/** A presentation choice must remain supported by the final effective scope. Never clear it implicitly. */
export function assertSectionHatchScope(s: DrawingSettings): void {
  if (s.sections?.some(section => section.hideHatch === true) && drawingScopeOf(s).kind !== 'part')
    throw refusal('DRAWING_OPTIONS', 'Show all section hatches before changing to assembly drawing scope. The drawing is unchanged.');
}

export function changeDrawingScope(s: DrawingSettings, scope: DrawingScope): DrawingSettings {
  const [why] = checkDrawingScope(scope); if (why) throw refused(why);
  // Snapshot the supported values, including fields the existing validator accepts through a prototype.
  const nextScope: DrawingScope = scope.kind === 'part' ? { kind: 'part', ...(scope.part !== undefined ? { part: scope.part } : {}), ...(scope.body ? { body: { ...scope.body } } : {}) } : { kind: 'assembly' };
  assertSectionHatchScope({ ...s, scope: nextScope });
  assertDrawingBodySettings({ ...s, scope: nextScope });
  const previous = drawingScopeOf(s);
  if (previous.kind === scope.kind && (previous.kind === 'assembly' || (scope.kind === 'part' && previous.part === scope.part && canonical(previous.body) === canonical(scope.body)))) return { ...s, scope: nextScope };
  if (s.dimensions.some(d => !d.auto) || s.datums?.length || s.datumTargets?.length || s.frames?.length || s.notes?.some(n => n.leader))
    throw refusal('DRAWING_SCOPE_REFERENCES', 'this sheet has manual model references; keep its scope or remove those references explicitly before changing scope');
  return { ...s, scope: nextScope, dimensions: [] };
}

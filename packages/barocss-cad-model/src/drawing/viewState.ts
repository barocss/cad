// Per-view independent drawing state binding, non-mutating evaluation, ISO 128 phantom overlays,
// and exploded drawing views with trails (#3890).
import { projectBrepHiddenLines, type Brep, type BrepProjection } from '@barocss/cad';
import {
  allViewsFor,
  appendExplodeTrailsToProjection,
  explodeBrepsWithTrails,
  mergePhantomOverlayProjection,
  type ExplodeTrailSegment,
  type Orientation,
} from '@barocss/cad-projection';
import type {
  DrawingSettings,
  DrawingViewState,
  SheetViewId,
} from '../doc/drawingTypes';
import type {
  AssemblyPositionOccurrenceOverride,
  AssemblyPositionState,
  ExplodedViewSpec,
  PartInstance,
  StudioDoc,
} from '../doc/types';
import { applyConfigurationToDoc, findConfigurationRow, migrateLegacyConfigurations } from '../engine/configurations';
import { resolveEffectiveDisplayState, type DisplayStateDiagnostic } from '../engine/displayStates';
import { brepsFor } from '../engine/evaluate';
import { isFiniteNum as finite, isVec3 } from '../util/guards';

export {
  readDrawingViewState,
  readDrawingViewStates,
  checkDrawingViewStateInput,
  checkSavedDrawingViewStates,
} from '../engine/drawingViewStateCheck';

export type DrawingViewStateDiagnosticCode =
  | DisplayStateDiagnostic['code']
  | 'UNKNOWN_CONFIG_ROW'
  | 'EMPTY_OVERLAY_MOTION';

export interface DrawingViewStateDiagnostic {
  readonly severity: 'warning';
  readonly view?: SheetViewId;
  readonly code: DrawingViewStateDiagnosticCode;
  readonly targetId?: string;
  readonly message: string;
}

function applyOccurrencePoseOverride(
  instances: readonly PartInstance[] | undefined,
  overrides: Readonly<Record<string, AssemblyPositionOccurrenceOverride>>,
  prefix = '',
): PartInstance[] | undefined {
  if (!instances) return undefined;
  let changed = false;
  const next = instances.map(inst => {
    const path = prefix ? `${prefix}/${inst.id}` : inst.id;
    const ov = Object.hasOwn(overrides, path)
      ? overrides[path]
      : (prefix === '' && Object.hasOwn(overrides, inst.id) ? overrides[inst.id] : undefined);
    const childInstances = inst.doc.instances
      ? applyOccurrencePoseOverride(inst.doc.instances, overrides, path)
      : undefined;
    const childChanged = childInstances !== undefined && childInstances !== inst.doc.instances;
    const validPos = ov?.position && isVec3(ov.position)
      ? [ov.position[0], ov.position[1], ov.position[2]] as [number, number, number]
      : undefined;
    const validRot = ov?.rotation && isVec3(ov.rotation)
      ? [ov.rotation[0], ov.rotation[1], ov.rotation[2]] as [number, number, number]
      : undefined;
    const validJoints = ov?.joints
      ? Object.fromEntries(Object.entries(ov.joints).filter(([, v]) => finite(v)))
      : undefined;
    const hasJoints = validJoints !== undefined && Object.keys(validJoints).length > 0;
    if (!validPos && !validRot && !hasJoints && !childChanged) return inst;
    changed = true;
    return {
      ...inst,
      ...(validPos ? { position: validPos } : {}),
      ...(validRot ? { rotation: validRot } : {}),
      ...(hasJoints ? { joints: { ...(inst.joints ?? {}), ...validJoints } } : {}),
      ...(childChanged ? { doc: { ...inst.doc, instances: childInstances } } : {}),
    };
  });
  return changed ? next : (instances as PartInstance[]);
}

/**
 * Return a non-mutating copy of `doc` posed to the specified `AssemblyPositionState` (#3890).
 * Never mutates the caller's active `doc`.
 */
export function applyAssemblyPositionToDoc(doc: StudioDoc, position: AssemblyPositionState): StudioDoc {
  const nextInstances = position.occurrences
    ? applyOccurrencePoseOverride(doc.instances, position.occurrences)
    : doc.instances;
  let nextMates = doc.mates;
  if (position.mateValues && doc.mates?.length) {
    let matesChanged = false;
    const mapped = doc.mates.map(mate => {
      if (!mate.id || !Object.hasOwn(position.mateValues!, mate.id)) return mate;
      const val = position.mateValues![mate.id];
      if (typeof val !== 'number' || !Number.isFinite(val)) return mate;
      matesChanged = true;
      if (mate.kind === 'angle') return { ...mate, angle: val };
      if (mate.kind === 'distance') return { ...mate, distance: val };
      return { ...mate, offset: val };
    });
    if (matesChanged) nextMates = mapped;
  }
  if (nextInstances === doc.instances && nextMates === doc.mates) return doc;
  return {
    ...doc,
    ...(nextInstances !== undefined ? { instances: nextInstances } : {}),
    ...(nextMates !== undefined ? { mates: nextMates } : {}),
  };
}

function vec3Differs(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  return Math.abs(a[0] - b[0]) > 1e-6 || Math.abs(a[1] - b[1]) > 1e-6 || Math.abs(a[2] - b[2]) > 1e-6;
}

function jointsDiffer(
  a: Readonly<Record<string, number>> | undefined,
  b: Readonly<Record<string, number>> | undefined,
): boolean {
  const aKeys = Object.keys(a ?? {});
  const bKeys = Object.keys(b ?? {});
  if (aKeys.length !== bKeys.length) return true;
  for (const k of aKeys) {
    if (Math.abs((a?.[k] ?? 0) - (b?.[k] ?? 0)) > 1e-6) return true;
  }
  return false;
}

function instanceTreeMoved(a: PartInstance, b: PartInstance): boolean {
  if (vec3Differs(a.position, b.position) || vec3Differs(a.rotation, b.rotation) || jointsDiffer(a.joints, b.joints)) {
    return true;
  }
  const aChildren = a.doc.instances ?? [];
  const bChildren = b.doc.instances ?? [];
  if (aChildren.length !== bChildren.length) return true;
  const bById = new Map(bChildren.map(c => [c.id, c]));
  for (const child of aChildren) {
    const other = bById.get(child.id);
    if (!other || instanceTreeMoved(child, other)) return true;
  }
  return false;
}

function buildMovedOnlyInstances(
  baseInstances: readonly PartInstance[] | undefined,
  overlayInstances: readonly PartInstance[] | undefined,
): { readonly instances: PartInstance[]; readonly anyMoved: boolean } {
  if (!overlayInstances?.length) return { instances: [], anyMoved: false };
  const baseById = new Map((baseInstances ?? []).map(i => [i.id, i]));
  let anyMoved = false;
  const instances = overlayInstances.map(ovInst => {
    const baseInst = baseById.get(ovInst.id);
    const selfMoved = !baseInst
      || vec3Differs(baseInst.position, ovInst.position)
      || vec3Differs(baseInst.rotation, ovInst.rotation)
      || jointsDiffer(baseInst.joints, ovInst.joints);
    if (selfMoved) {
      anyMoved = true;
      return ovInst;
    }
    if (ovInst.doc.instances?.length) {
      const nested = buildMovedOnlyInstances(baseInst.doc.instances, ovInst.doc.instances);
      if (nested.anyMoved) {
        anyMoved = true;
        return {
          ...ovInst,
          doc: {
            ...ovInst.doc,
            nodes: [],
            outputs: {},
            instances: nested.instances,
          },
        };
      }
    }
    return { ...ovInst, hidden: true };
  });
  return { instances, anyMoved };
}

/** Identify top-level occurrence IDs whose pose or joint state differs between `baseDoc` and `overlayDoc`. */
export function detectMovedOccurrenceIds(baseDoc: StudioDoc, overlayDoc: StudioDoc): Set<string> {
  const moved = new Set<string>();
  const baseById = new Map((baseDoc.instances ?? []).map(i => [i.id, i]));
  for (const ovInst of overlayDoc.instances ?? []) {
    const baseInst = baseById.get(ovInst.id);
    if (!baseInst || instanceTreeMoved(baseInst, ovInst)) {
      moved.add(ovInst.id);
    }
  }
  return moved;
}

function applyOccurrenceVisibilityOverrides(
  instances: readonly PartInstance[] | undefined,
  occHiddenMap: ReadonlyMap<string, boolean>,
  prefix = '',
): PartInstance[] | undefined {
  if (!instances) return undefined;
  return instances.map(inst => {
    const path = prefix ? `${prefix}/${inst.id}` : inst.id;
    const desiredHidden = occHiddenMap.has(path)
      ? occHiddenMap.get(path)
      : (prefix === '' && occHiddenMap.has(inst.id) ? occHiddenMap.get(inst.id) : undefined);
    const childInstances = inst.doc.instances
      ? applyOccurrenceVisibilityOverrides(inst.doc.instances, occHiddenMap, path)
      : undefined;
    const copy: PartInstance = {
      ...inst,
      ...(childInstances !== undefined ? { doc: { ...inst.doc, instances: childInstances } } : {}),
    };
    if (desiredHidden === true) copy.hidden = true;
    else if (desiredHidden === false) delete copy.hidden;
    return copy;
  });
}

function applyExplodedViewToBreps(
  breps: readonly Brep[],
  prefixes: readonly string[],
  spec: ExplodedViewSpec,
  includeTrails: boolean,
): { readonly breps: readonly Brep[]; readonly trails: readonly ExplodeTrailSegment[] } {
  if (!breps.length) return { breps, trails: [] };
  let explicitOffsets: [number, number, number][] | undefined;
  const occOffsets = spec.occurrenceOffsets;
  if (occOffsets && Object.keys(occOffsets).length > 0) {
    explicitOffsets = breps.map((_, idx) => {
      const rawPrefix = prefixes[idx] ?? '';
      const occId = rawPrefix.endsWith('/') ? rawPrefix.slice(0, -1) : rawPrefix;
      const ov = (occId && Object.hasOwn(occOffsets, occId) ? occOffsets[occId] : undefined)
        ?? (Object.hasOwn(occOffsets, rawPrefix) ? occOffsets[rawPrefix] : undefined);
      return ov && isVec3(ov) ? [ov[0], ov[1], ov[2]] : [0, 0, 0];
    });
  }
  const exploded = explodeBrepsWithTrails(breps, {
    ...(spec.explodeFactor !== undefined ? { explodeFactor: spec.explodeFactor } : {}),
    ...(spec.center ? { center: spec.center } : {}),
    ...(explicitOffsets ? { offsets: explicitOffsets } : {}),
  });
  return {
    breps: exploded.breps,
    trails: includeTrails ? exploded.trails : [],
  };
}

export interface EvaluateViewWithStateOptions {
  readonly orientation?: Orientation;
  readonly tangentEdges?: boolean;
  readonly made?: boolean;
}

export type EvaluateViewWithStateResult =
  | { readonly ok: true; readonly projection: BrepProjection; readonly diagnostics: readonly DrawingViewStateDiagnostic[] }
  | { readonly ok: false; readonly error: string; readonly diagnostics: readonly DrawingViewStateDiagnostic[] };

/**
 * Evaluate and project a single drawing view (`viewId`) under an independent `DrawingViewState`
 * WITHOUT mutating `sourceDoc` (or its active configuration, active position, display state, or BOM).
 */
export function evaluateDrawingViewWithState(
  sourceDoc: StudioDoc,
  viewId: SheetViewId,
  viewState: DrawingViewState,
  options: EvaluateViewWithStateOptions = {},
): EvaluateViewWithStateResult {
  const diagnostics: DrawingViewStateDiagnostic[] = [];
  let workDoc: StudioDoc = sourceDoc;

  // 1. Independent configuration row binding (never mutates sourceDoc.designTable.activeConfigurationId)
  if (viewState.configRowId) {
    const table = workDoc.designTable
      ?? (workDoc.configurations && Object.keys(workDoc.configurations).length > 0
        ? migrateLegacyConfigurations(workDoc)
        : null);
    const row = findConfigurationRow(table, viewState.configRowId);
    if (!table || !row) {
      diagnostics.push({
        severity: 'warning',
        view: viewId,
        code: 'UNKNOWN_CONFIG_ROW',
        targetId: viewState.configRowId,
        message: `View "${viewId}" references unknown configuration row "${viewState.configRowId}"; using current document parameters.`,
      });
    } else {
      workDoc = applyConfigurationToDoc(workDoc, viewState.configRowId).doc;
    }
  }

  // Keep post-config doc before assembly position so overlays can resolve cleanly in the same config
  const configuredDoc = workDoc;

  // 2. Independent display state visibility filtering (strictly for this view; BOM stays canonical)
  const excludeBodyKeys = new Set<string>();
  const occHiddenMap = new Map<string, boolean>();
  if (viewState.displayStateId) {
    const resolvedDisplay = resolveEffectiveDisplayState(configuredDoc, { displayStateId: viewState.displayStateId });
    for (const d of resolvedDisplay.diagnostics) {
      diagnostics.push({ ...d, view: viewId });
    }
    for (const [bodyId, state] of Object.entries(resolvedDisplay.bodies)) {
      if (state.hidden) excludeBodyKeys.add(bodyId);
    }
    for (const [occId, state] of Object.entries(resolvedDisplay.occurrences)) {
      occHiddenMap.set(occId, state.hidden);
    }
  }

  const displayFilteredDoc: StudioDoc = occHiddenMap.size
    ? { ...configuredDoc, instances: applyOccurrenceVisibilityOverrides(configuredDoc.instances, occHiddenMap) }
    : configuredDoc;

  // 3. Independent baseline assembly position
  let basePositionedDoc = displayFilteredDoc;
  if (viewState.assemblyPositionId) {
    const pos = (sourceDoc.assemblyPositions ?? []).find(p => p.id === viewState.assemblyPositionId);
    if (!pos) {
      diagnostics.push({
        severity: 'warning',
        view: viewId,
        code: 'UNKNOWN_ASSEMBLY_POSITION',
        targetId: viewState.assemblyPositionId,
        message: `View "${viewId}" references unknown assembly position "${viewState.assemblyPositionId}"; using baseline pose.`,
      });
    } else {
      basePositionedDoc = applyAssemblyPositionToDoc(displayFilteredDoc, pos);
    }
  }

  // 4. Extract B-reps for baseline view
  const extracted = brepsFor(basePositionedDoc, {
    made: options.made,
    ...(excludeBodyKeys.size ? { excludeBodyKeys } : {}),
  });
  if ('error' in extracted) {
    return { ok: false, error: extracted.error, diagnostics };
  }

  // 5. Optional exploded view + 3D trails
  let viewBreps: readonly Brep[] = extracted.breps;
  let trails: readonly ExplodeTrailSegment[] = [];
  if (viewState.explodedViewId) {
    const expSpec = (sourceDoc.explodedViews ?? []).find(e => e.id === viewState.explodedViewId);
    if (!expSpec) {
      diagnostics.push({
        severity: 'warning',
        view: viewId,
        code: 'UNKNOWN_EXPLODED_VIEW',
        targetId: viewState.explodedViewId,
        message: `View "${viewId}" references unknown exploded view "${viewState.explodedViewId}"; projecting unexploded view.`,
      });
    } else {
      const showTrails = viewState.showExplodeTrails ?? expSpec.showTrails ?? false;
      const exploded = applyExplodedViewToBreps(extracted.breps, extracted.prefixes, expSpec, showTrails);
      viewBreps = exploded.breps;
      trails = exploded.trails;
    }
  }

  const cameraDef = allViewsFor(options.orientation)[viewId];
  let projection: BrepProjection;
  try {
    projection = projectBrepHiddenLines(viewBreps, cameraDef, {
      prefixes: extracted.prefixes,
      ...(options.tangentEdges ? { tangentEdges: true } : {}),
    });
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
      diagnostics,
    };
  }

  // 6. ISO 128 PHANTOM alternate-position overlays (strictly moved occurrences in identical view coordinate frame)
  for (const overlay of viewState.overlayPositions ?? []) {
    const overlayPos = (sourceDoc.assemblyPositions ?? []).find(p => p.id === overlay.assemblyPositionId);
    if (!overlayPos) {
      diagnostics.push({
        severity: 'warning',
        view: viewId,
        code: 'UNKNOWN_ASSEMBLY_POSITION',
        targetId: overlay.assemblyPositionId,
        message: `View "${viewId}" overlay references unknown assembly position "${overlay.assemblyPositionId}"; skipped.`,
      });
      continue;
    }
    const overlayDoc = applyAssemblyPositionToDoc(displayFilteredDoc, overlayPos);
    const movedIds = detectMovedOccurrenceIds(basePositionedDoc, overlayDoc);
    if (!movedIds.size) {
      const mateValuesOnly = overlayPos.mateValues && Object.keys(overlayPos.mateValues).length > 0
        && (!overlayPos.occurrences || Object.keys(overlayPos.occurrences).length === 0);
      diagnostics.push({
        severity: 'warning',
        view: viewId,
        code: 'EMPTY_OVERLAY_MOTION',
        targetId: overlay.assemblyPositionId,
        message: mateValuesOnly
          ? `Overlay position "${overlay.assemblyPositionId}" on view "${viewId}" specifies only mateValues without resolved occurrence poses; provide occurrences placement overrides for 2D projection.`
          : `Overlay position "${overlay.assemblyPositionId}" on view "${viewId}" did not move any occurrence relative to the baseline position.`,
      });
      continue;
    }
    // Project ONLY the moved occurrences (recursively hiding stationary siblings inside nested sub-assemblies)
    const movedTree = buildMovedOnlyInstances(basePositionedDoc.instances, overlayDoc.instances);
    const movedOnlyDoc: StudioDoc = {
      ...overlayDoc,
      instances: movedTree.instances,
    };
    const overlayBreps = brepsFor(movedOnlyDoc, {
      made: options.made,
      instancesOnly: true,
    });
    if ('error' in overlayBreps) {
      return {
        ok: false,
        error: `Overlay position "${overlayPos.id}" on view "${viewId}" failed to evaluate: ${overlayBreps.error}`,
        diagnostics,
      };
    }
    if (!overlayBreps.breps.length) continue;
    try {
      const overlayProj = projectBrepHiddenLines(overlayBreps.breps, cameraDef, {
        prefixes: overlayBreps.prefixes,
        ...(options.tangentEdges ? { tangentEdges: true } : {}),
      });
      projection = mergePhantomOverlayProjection(projection, overlayProj, overlayPos.id);
    } catch (cause) {
      return {
        ok: false,
        error: `Overlay position "${overlayPos.id}" on view "${viewId}" failed to project: ${cause instanceof Error ? cause.message : String(cause)}`,
        diagnostics,
      };
    }
  }

  // 7. Explode path trails in the identical 2D view frame
  if (trails.length > 0) {
    try {
      projection = appendExplodeTrailsToProjection(projection, trails, 'phantom');
    } catch (cause) {
      return {
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause),
        diagnostics,
      };
    }
  }

  return { ok: true, projection, diagnostics };
}

/** Resolve the effective `DrawingViewState` for a view on `settings` (merging sheet-level default if present). */
export function effectiveViewStateOf(
  settings: Pick<DrawingSettings, 'viewStates'>,
  viewId: SheetViewId,
): DrawingViewState | undefined {
  return settings.viewStates?.[viewId];
}

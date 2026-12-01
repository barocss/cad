import { useEffect, useMemo, useRef } from 'react';
import { drawingFixControlLoss } from '@barocss/cad-model/drawing/fixProtection';
import { applyFix, drawingIssues, fixRound, fixRoundsOutcome, fixRoundsStart, type DrawingIssue, type FixRoundStep, type FixRounds, type SheetInputs } from '@barocss/cad-model/drawing/issues';
import { placementOf } from '@barocss/cad-model/drawing/sheet';
import { setIssuesOn } from '@barocss/cad-model/drawing/sheetSet';
import { sheetOf } from '@barocss/cad-model/drawing/sheets';
import { acceptAll, toleranceSuggestions, type ToleranceSuggestion } from '@barocss/cad-model/drawing/tolerance';
import { annotatedDetailLetters, detailLetter, isDetailRef, sameSection, type DimView, type DrawingSection, type DrawingSettings } from '@barocss/cad-model/drawing/types';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { fastenerSizesOf } from '@barocss/cad-model/engine/fastenerSizeRows';
import type { EngineClient } from '../../engine/client';
import { today, type useDrawingSheet } from '../useDrawingSheet';
import { committedSheetSettings } from './commitSettings';
import { sameJsonValue, type Pending, type Tool } from './workspaceTypes';

type SheetPipeline = ReturnType<typeof useDrawingSheet>;

export interface UseDrawingIssuesControllerParams {
  engine: EngineClient;
  sheetPipeline: SheetPipeline;
  wholeSettings: DrawingSettings;
  settings: DrawingSettings;
  current: number;
  sheetTotal: number;
  lossByDimension: ReadonlyMap<string, string>;
  projectionActionOwner: object;
  liveProjectionAction: { current: object };
  onChange: (next: DrawingSettings) => boolean;
  onToast: (error: FriendlyError) => void;
  selectSheet: (next: number) => void;
  setTool: (tool: Tool) => void;
  setPending: (pending: Pending | null) => void;
  setMessage: (msg: string | null) => void;
  cancel: () => void;
  removeDetail: (id: string) => void;
  requestControlDeletion: (loss: string[], run: () => void) => void;
}

/**
 * Pure state & worker-offload hook for drawing issues, tolerance suggestions, single-issue fixes,
 * and multi-round 64-try auto-fix (`engine.drawingAutoFix` with graceful fallback, #915).
 */
export function useDrawingIssuesController({
  engine,
  sheetPipeline,
  wholeSettings,
  settings,
  current,
  sheetTotal,
  lossByDimension,
  projectionActionOwner,
  liveProjectionAction,
  onChange,
  onToast,
  selectSheet,
  setTool,
  setPending,
  setMessage,
  cancel,
  removeDetail,
  requestControlDeletion,
}: UseDrawingIssuesControllerParams) {
  const {
    source, scopeRead, scope, doc, model, currentModel, views, cutsMade, sectionList,
    error, busy, title, cuts, layout, elements, callout, locationOwner, fitMissOf,
    followedChanged, threads, bom, tableContentOf, weldJoints, bodyFaces, bodyMassSources, sheet,
  } = sheetPipeline;

  const issues = useMemo<DrawingIssue[]>(() => views && layout && sheet ? [
    ...drawingIssues({ views, layout, settings, sheet, callout, locationOwner, fitMiss: fitMissOf, followedChanged, elements, ...(cuts.length ? { sections: cuts } : {}) }),
    ...(sheetTotal > 1 ? setIssuesOn({ views, settings: wholeSettings, callout, locationOwner, fitMiss: fitMissOf, followedChanged, elements, meta: { title, date: today(), source, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, bodyMassSources, doc, ...(bom ? { bom } : {}) }, ...(cuts.length ? { sections: cuts } : {}) }, current) : []),
  ].map(issue => {
    const reason = issue.code === 'DIMENSION_LOST' && issue.dims?.length === 1 ? lossByDimension.get(issue.dims[0]) : undefined;
    return reason ? { ...issue, message: `Dimension ${issue.dims![0]} · ${reason}` } : issue;
  }) : [], [views, layout, settings, wholeSettings, current, sheet, sheetTotal, callout, locationOwner, fitMissOf, followedChanged, elements, cuts, lossByDimension, title, source, threads, tableContentOf, weldJoints, bodyFaces, bodyMassSources, doc, bom]);

  const suggestions = useMemo<ToleranceSuggestion[]>(
    () => (views && layout && sheet ? toleranceSuggestions({ views, layout, settings, sheet, callout, locationOwner, fastenerSizes: fastenerSizesOf(doc) }) : []),
    [views, layout, settings, sheet, callout, locationOwner, doc],
  );

  const acceptEvery = () => {
    if (!views) return;
    const r = acceptAll({ views, settings, fastenerSizes: fastenerSizesOf(doc), callout, locationOwner, fitMiss: fitMissOf, meta: { title, date: today(), source, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, bodyMassSources, ...(bom ? { bom } : {}) }, ...(cuts.length ? { sections: cuts } : {}) });
    if (!onChange(r.settings)) return;
    const est = r.accepted.filter(x => x.estimate).length;
    onToast({
      title: `${r.accepted.length} suggestion${r.accepted.length === 1 ? '' : 's'} accepted`,
      hint: est ? `${est} of them ${est === 1 ? 'is an estimate' : 'are estimates'}: check ${est === 1 ? 'it' : 'them'} against your process.` : 'Each from the studio’s data.',
      detail: r.accepted.map(x => `${x.message} — ${x.basis}`).join('\n'),
    });
  };

  const fixIssue = (issue: DrawingIssue) => {
    const fix = issue.fix;
    if (!views || !layout || !sheet || !fix || (scope.kind === 'assembly' && fix.kind === 'auto-dimension')) return;
    if (issue.code === 'DETAIL_EMPTY' && fix.kind === 'remove-detail') {
      const detail = settings.details?.find(d => d.id === fix.detail);
      const parentSheet = detail ? sheetOf(wholeSettings, detail.view) : current;
      const parent = detail && placementOf(layout, sheet, detail.view);
      if (busy || !detail || (parentSheet === current && (!parent || parent.hidden))) {
        setMessage('Show the current parent view before moving the detail.');
        return;
      }
      cancel();
      setTool('detail');
      setPending({ kind: 'detail-center', view: detail.view, moving: { detail, owner: wholeSettings, model: currentModel.current, parentSheet } });
      if (parentSheet !== current) selectSheet(parentSheet);
      return;
    }
    if (fix.kind === 'remove-detail') { removeDetail(fix.detail); return; }
    requestControlDeletion(drawingFixControlLoss(settings, fix), () => {
      onChange(applyFix({ views, layout, settings, sheet, callout, locationOwner, elements, ...(cuts.length ? { sections: cuts } : {}) }, fix));
    });
  };

  const fixing = useRef<{ state: FixRounds; want: DrawingSettings } | null>(null);
  const fixInputs = (): SheetInputs | null => views ? { views, settings, callout, locationOwner, elements, fitMiss: fitMissOf, meta: { title, date: today(), source, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, bodyMassSources, ...(bom ? { bom } : {}) }, ...(cuts.length ? { sections: cuts } : {}) } : null;
  const protectedDetails = () => {
    const annotated = annotatedDetailLetters(wholeSettings);
    return new Set((sheet?.detailsMissing ?? []).filter(detail => annotated.has(detail.id)).map(detail => detail.id));
  };
  const fixEveryRound = (state: FixRounds, inputs: SheetInputs) => {
    const protectedLetters = protectedDetails();
    const protectedView = (view: DimView | undefined) => !!view && isDetailRef(view) && protectedLetters.has(detailLetter(view));
    const protectedDimension = (id: string) => protectedView(wholeSettings.dimensions.find(dim => dim.id === id)?.view);
    return fixRound(state, inputs, fix => {
      switch (fix.kind) {
        case 'remove-detail': return !protectedLetters.has(fix.detail);
        case 'remove': return !protectedDimension(fix.dim);
        case 'remove-frame': {
          const frame = wholeSettings.frames?.find(frame => frame.id === fix.frame);
          return !frame || (frame.dim === undefined ? !protectedView(frame.view) : !protectedDimension(frame.dim));
        }
        case 'auto-dimension': return scope.kind !== 'assembly';
        default: return true;
      }
    });
  };

  const reportAutoFixOutcome = (appliedCount: number, left: readonly DrawingIssue[], retained: readonly string[]) => {
    const preservation = retained.length ? `Detail annotations preserved for ${retained.join(', ')}. ` : '';
    const remaining = left.length ? `${left.length} issue${left.length === 1 ? '' : 's'} left: ${left[0].message}` : 'The drawing has no issues.';
    onToast({
      title: `${appliedCount} fix${appliedCount === 1 ? '' : 'es'} applied`,
      hint: preservation + remaining,
      detail: left.slice(1).map(x => x.message).join('\n'),
    });
  };

  const fixStep = (step: FixRoundStep) => {
    if (step.next) {
      fixing.current = { state: step.state, want: scopeRead.scope ? committedSheetSettings(wholeSettings, current, step.next, scopeRead.scope) : step.next };
      if (!onChange(step.next)) fixing.current = null;
      return;
    }
    fixing.current = null;
    if (!sameJsonValue(step.settings, settings) && !onChange(step.settings)) return;
    reportAutoFixOutcome(step.applied.length, step.left, [...protectedDetails()]);
  };

  const fixEvery = () => {
    const inputs = fixInputs();
    if (!inputs) return;
    const retained = [...protectedDetails()];
    const owner = projectionActionOwner;
    // Offload heavy 64-try `fixRound` loop to the engine worker when available (#915).
    if (typeof engine.drawingAutoFix === 'function') {
      void engine.drawingAutoFix(model, {
        wholeSettings,
        sheetIndex: current,
        protectedDetails: retained,
        allowAutoDimension: scope.kind !== 'assembly',
      }).then(reply => {
        if (currentModel.current !== model || liveProjectionAction.current !== owner) return;
        if ('error' in reply) {
          if (reply.error === 'stopped') return;
          // Graceful fallback to local step when worker-side drawingInputs declines (e.g. custom local scope).
          const fallback = fixInputs();
          if (fallback) fixStep(fixEveryRound(fixRoundsStart(fallback), fallback));
          return;
        }
        const { settings: nextSettings, applied, left } = reply.autoFix;
        if (!sameJsonValue(nextSettings, settings) && !onChange(nextSettings)) return;
        reportAutoFixOutcome(applied.length, left, retained);
      });
      return;
    }
    fixStep(fixEveryRound(fixRoundsStart(inputs), inputs));
  };

  useEffect(() => {
    const f = fixing.current;
    if (!f) return;
    if (!sameJsonValue(settings, f.want)) { fixing.current = null; return; }
    if (error) { fixStep(fixRoundsOutcome(f.state)); return; }
    if (busy || !views || !layout || !sheet || !sectionList.every((x: DrawingSection) => cutsMade?.some((c: DrawingSection) => sameSection(c, x)))) return;
    const i = fixInputs();
    if (i) fixStep(fixEveryRound(f.state, i));
  }, [settings, busy, views, layout, sheet, cutsMade, error, locationOwner]);

  return {
    issues,
    suggestions,
    acceptEvery,
    fixIssue,
    fixEvery,
  };
}

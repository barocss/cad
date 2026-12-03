import { useMemo, useRef, useState } from 'react';
import type { DxfVersion, DxfWriteResult } from '@barocss/cad';
import { currentSheetDimensionsCsv } from '@barocss/cad-model/drawing/currentSheetDimensionsCsv';
import { MIN_HOLE_ON_PAPER_MM, autoLayout, frontByInformation } from '@barocss/cad-model/drawing/layout';
import { reorient, turnSections } from '@barocss/cad-model/drawing/reorient';
import { drawsMadeOnly } from '@barocss/cad-model/drawing/scope';
import { sheetSections } from '@barocss/cad-model/drawing/sheet';
import { buildSheets } from '@barocss/cad-model/drawing/sheetSet';
import { sheetName } from '@barocss/cad-model/drawing/sheets';
import type { DrawingSettings } from '@barocss/cad-model/drawing/types';
import { scaleLabel, type Orientation } from '@barocss/cad-model/drawing/views';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { sectionDxf, sheetDxf } from '@barocss/cad-model/io/dxf';
import { pdfMissing, sheetsPdf, type PdfTextMode } from '@barocss/cad-model/io/pdf';
import { sheetSvg } from '@barocss/cad-model/io/svg';
import type { EngineClient } from '../../engine/client';
import { downloadBytes } from '../files';
import { today, type useDrawingSheet } from '../useDrawingSheet';
import { occurrenceLossText, occurrenceLosses } from './occurrenceLoss';
import { SIDE_NAMES } from './sheetShared';

type SheetPipeline = ReturnType<typeof useDrawingSheet>;
type ExportFormat = 'SVG' | 'PDF' | 'DXF';

export interface UseDrawingExportsParams {
  engine: EngineClient;
  sheetPipeline: SheetPipeline;
  wholeSettings: DrawingSettings;
  settings: DrawingSettings;
  current: number;
  sheetTotal: number;
  drawingSetWantsBom: boolean;
  sourceCurrent: boolean;
  fileName: string;
  lostOccurrences: ReturnType<typeof occurrenceLosses>;
  dxfSection: string | null;
  projectionActionOwner: object;
  liveProjectionAction: { current: object };
  commitWhole: (next: DrawingSettings) => boolean;
  onChange: (next: DrawingSettings) => boolean;
  onToast: (error: FriendlyError) => void;
}

/** Pure export, auto-dimension, and reorientation hook slice extracted from `DrawingWorkspace.tsx` (#915). */
export function useDrawingExports({
  engine,
  sheetPipeline,
  wholeSettings,
  settings,
  current,
  sheetTotal,
  drawingSetWantsBom,
  sourceCurrent,
  fileName,
  lostOccurrences,
  dxfSection,
  projectionActionOwner,
  liveProjectionAction,
  commitWhole,
  onChange,
  onToast,
}: UseDrawingExportsParams) {
  const {
    source, scopeRead, scope, model, currentModel, views, projectionCurrent, busy,
    title, cuts, layout, elements, callout, calloutsFor, fitMissOf, threads,
    wantsBom, bom, tableContentOf, weldJoints, bodyFaces, bodyMassSources, sheet,
  } = sheetPipeline;

  const sheetSuffix = sheetTotal > 1 ? `-sheet-${current + 1}` : '';
  const exportableSheet = !wantsBom || bom ? sheet : null;
  const canExportPdf = !!sheet && (!drawingSetWantsBom || !!bom);
  const dimensionCsvReady = !!sheet && !!layout && !busy && projectionCurrent && sourceCurrent
    && !!scopeRead.scope && scope.kind === 'part' && scope.part === undefined && scope.body === undefined;
  const dimensionCsvOwner = useMemo(() => ({}), [projectionActionOwner, sheet, layout, dimensionCsvReady, fileName]);
  const liveDimensionCsvOwner = useRef(dimensionCsvOwner);
  liveDimensionCsvOwner.current = dimensionCsvOwner;

  const exportDimensionCsv = () => {
    const currentCsv = () => dimensionCsvReady && liveDimensionCsvOwner.current === dimensionCsvOwner
      && liveProjectionAction.current === projectionActionOwner && currentModel.current === model;
    if (!currentCsv() || !sheet) {
      onToast({ title: 'Dimension CSV not written', hint: 'Wait for the current base-part sheet to finish updating. Nothing was downloaded.', detail: '' });
      return;
    }
    try {
      const result = currentSheetDimensionsCsv({ resolved: sheet.dimensions, settings, wholeSettings, sheetNumber: current + 1 });
      if (!result.ok) {
        onToast({ title: 'Dimension CSV not written', hint: result.error, detail: 'Nothing was downloaded. Unsupported dimensions are not silently omitted.' });
        return;
      }
      const bytes = new TextEncoder().encode(result.csv);
      if (!currentCsv()) return;
      downloadBytes(bytes, `${fileName}-sheet-${current + 1}-dimensions.csv`, 'text/csv;charset=utf-8');
    } catch (error) {
      onToast({ title: 'Dimension CSV not written', hint: 'The current sheet could not be serialized. Nothing was downloaded.', detail: error instanceof Error ? error.message : String(error) });
    }
  };

  const [dxfVersion, setDxfVersion] = useState<DxfVersion>('AC1015');
  const [pdfTextMode, setPdfTextMode] = useState<PdfTextMode>('text');
  const [exportLoss, setExportLoss] = useState<{ format: ExportFormat; sheet: NonNullable<typeof sheet>; name: string; settings: DrawingSettings; version?: DxfVersion; messages: string[]; write: () => void } | null>(null);
  const exportConfirmation = sheet && exportLoss?.sheet === sheet && exportLoss.name === fileName && exportLoss.settings === wholeSettings && (exportLoss.version === undefined || exportLoss.version === dxfVersion) && !busy ? exportLoss : null;

  const confirmExport = (format: ExportFormat, messages: string[], write: () => void) => {
    if (!sheet) return;
    if (messages.length) setExportLoss({ format, sheet, name: fileName, settings: wholeSettings, ...(format === 'DXF' ? { version: dxfVersion } : {}), messages, write });
    else { setExportLoss(null); write(); }
  };

  const exportSvg = () => {
    if (!exportableSheet) return;
    try {
      const bytes = new TextEncoder().encode(sheetSvg(exportableSheet, title));
      confirmExport('SVG', lostOccurrences.map(occurrenceLossText), () =>
        downloadBytes(bytes, `${fileName}${sheetSuffix}.svg`, 'image/svg+xml'));
    } catch (error) {
      setExportLoss(null);
      onToast({ title: 'SVG not written', hint: 'Remove the unsupported character from the drawing text, then export again. Nothing was downloaded.', detail: error instanceof Error ? error.message : String(error) });
    }
  };

  const exportPdf = () => {
    if (!sheet || !canExportPdf) return;
    const all = sheetTotal > 1 && views ? buildSheets(views, wholeSettings, { title, date: today(), source, callout, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, bodyMassSources, ...(bom ? { bom } : {}) }, cuts).map(x => x.sheet) : [sheet];
    const missingFits = all.flatMap((page, index) => page.dimensions.flatMap(dimension => {
      if (!dimension.ok || dimension.kind !== 'diameter') return [];
      const reason = fitMissOf(dimension.dim.edge, 2 * dimension.radius);
      return reason ? [`${sheetName(wholeSettings, index)}: ${dimension.text}. ${reason}`] : [];
    }));
    if (missingFits.length) {
      onToast({ title: 'PDF not written', hint: 'Load fit rows for the listed dimensions, then export again.', detail: missingFits.join('\n') });
      return;
    }
    const losses = scope.kind === 'assembly' ? all.flatMap((page, index) => occurrenceLosses(page.dimensions, model.instances)
      .map(loss => `${sheetName(wholeSettings, index)} · ${occurrenceLossText(loss)}`)) : [];
    confirmExport('PDF', losses, () => {
      downloadBytes(sheetsPdf(all, title, { textMode: pdfTextMode }), `${fileName}.pdf`, 'application/pdf');
      const missing = [...new Set(all.flatMap(page => pdfMissing(page, { textMode: pdfTextMode })))];
      if (missing.length) {
        const replacement = pdfTextMode === 'outline' ? 'boxes' : 'question marks';
        onToast({ title: 'PDF written with substituted characters', hint: `The PDF shows ${missing.map(c => `“${c}”`).join(' ')} as ${replacement}. SVG keeps the original text.`, detail: '' });
      }
    });
  };

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const autoDimension = async () => {
    if (!views || !sourceCurrent || scope.kind === 'assembly') return;
    const owner = projectionActionOwner;
    let base = { views, settings, sections: cuts };
    const pick = frontByInformation(views, settings);
    if (pick) {
      const ts = turnSections(settings, pick.orientation), list = Array.isArray(ts) ? ts : [];
      const r = await engine.drawing(model, { tangentEdges: !!settings.tangent, ...(list.length ? { sections: list } : {}), ...(pick.orientation !== 'y-' ? { orientation: pick.orientation as 'x+' } : {}), made: drawsMadeOnly(settings), ...(scope.kind === 'part' && scope.body ? { body: scope.body } : {}) });
      if (currentModel.current !== model || liveProjectionAction.current !== owner) return;
      const turned = r.ok ? reorient(views, r.views, settings, pick.orientation, bodyMassSources) : null;
      if (r.ok && turned?.ok) base = { views: r.views, settings: turned.settings, sections: sheetSections(r.sections ?? []) };
    }
    let result: ReturnType<typeof autoLayout>;
    try {
      result = autoLayout({ views: base.views, settings: base.settings, elements, ...calloutsFor(base.views), fitMiss: fitMissOf, meta: { title, date: today(), source, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, ...(bom ? { bom } : {}) }, ...(base.sections.length ? { sections: base.sections } : {}) });
    } catch (error) {
      if (!isRefusal(error, 'VIEWS_DONT_FIT')) throw error;
      onToast({ title: 'Could not lay out the drawing', hint: error.message.replace(/^\[VIEWS_DONT_FIT\] /, ''), detail: '' });
      return;
    }
    const { settings: next, report } = result;
    if (!onChange(next)) return;
    const a = report.dimensions.added, n = a.overall + a.levels + a.holePositions + a.pitches + a.callouts + report.dimensions.keys;
    const side = base.views !== views && pick ? `, the front seen from ${SIDE_NAMES[pick.orientation]} (${pick.why})` : '';
    const where = `${report.sheet} at ${scaleLabel(report.scale)}${side}${report.dropped.length ? `, without the ${report.dropped.join(' and ')} view (it shows nothing the others do)` : ''}`;
    const notes = [...report.dimensions.skipped.map(x => `${x.what} (${x.view}): ${x.why}`), ...report.left.map(x => x.message), ...(report.readable ? [] : [`The smallest hole is under ${MIN_HOLE_ON_PAPER_MM} mm on paper at this scale: a larger sheet reads better.`])];
    onToast({ title: `${n} dimension${n === 1 ? '' : 's'} placed · ${where}`, hint: `${a.overall} overall, ${plural(a.levels, 'step')}, ${plural(a.holePositions + a.pitches, 'hole position')}, ${plural(a.callouts, 'callout')}${report.dimensions.kept ? `; ${report.dimensions.kept} of yours kept` : ''}${report.left.length ? `; ${plural(report.left.length, 'issue')} left` : ''}.`, detail: notes.join('\n') });
  };

  const turnTo = async (o: Orientation) => {
    if (!views || !sourceCurrent || o === (settings.orientation ?? 'y-')) return;
    const owner = projectionActionOwner;
    const r = await engine.drawing(model, { tangentEdges: !!settings.tangent, ...(o !== 'y-' ? { orientation: o as 'x+' } : {}), made: drawsMadeOnly(settings), ...(scope.kind === 'part' && scope.body ? { body: scope.body } : {}) });
    if (currentModel.current !== model || liveProjectionAction.current !== owner) return;
    if (!r.ok) { onToast({ title: 'Could not turn the drawing', hint: r.error, detail: '' }); return; }
    const t = reorient(views, r.views, wholeSettings, o, bodyMassSources);
    if (!t.ok) { onToast({ title: 'The drawing was not turned', hint: t.message, detail: t.code === 'ORIENTATION_REMAP_FAILED' ? t.failed.map(f => `${f.dim}: ${f.was} → ${f.now}`).join('\n') : '' }); return; }
    if (!commitWhole(t.settings)) return;
    if (t.moved.length) onToast({ title: `Front now seen from ${SIDE_NAMES[o]}`, hint: `Annotations moved with their axes: ${t.moved.map(m => `${m.from} → ${m.to}`).join(', ')}.`, detail: '' });
  };

  const dxfFailed = (e: unknown) => onToast({ title: 'Could not write the DXF', hint: 'Nothing was downloaded.', detail: e instanceof Error ? e.message : String(e) });
  const notifyR12Report = (report: DxfWriteResult['report']) => {
    if (!report.r12) return;
    const x = report.r12, n = x.ellipses + x.splines;
    onToast({ title: 'DXF R12 written', hint: `${n ? `${n} curve${n > 1 ? 's' : ''} as polylines within 0.001 mm; ` : ''}${x.hatches ? 'hatching as lines; ' : ''}no line weights or units in R12 (the drawing is in mm).`, detail: '' });
  };

  const exportDxf = () => {
    if (!exportableSheet || !layout) return;
    confirmExport('DXF', lostOccurrences.map(occurrenceLossText), () => {
      try {
        const r = sheetDxf(exportableSheet, layout, dxfVersion);
        downloadBytes(r.bytes, `${fileName}${sheetSuffix}.dxf`, 'image/vnd.dxf');
        notifyR12Report(r.report);
      } catch (e) { dxfFailed(e); }
    });
  };

  const dxfCut = cuts.find(c => c.id === dxfSection) ?? cuts[0];
  const exportSectionDxf = () => {
    if (!dxfCut) return;
    try {
      const r = sectionDxf(dxfCut, dxfVersion);
      downloadBytes(r.bytes, `${fileName}-section-${dxfCut.id}-${dxfCut.id}.dxf`, 'image/vnd.dxf');
      notifyR12Report(r.report);
    } catch (e) { dxfFailed(e); }
  };

  return {
    exportableSheet,
    canExportPdf,
    dimensionCsvReady,
    exportDimensionCsv,
    dxfVersion,
    setDxfVersion,
    pdfTextMode,
    setPdfTextMode,
    exportConfirmation,
    setExportLoss,
    exportSvg,
    exportPdf,
    exportDxf,
    dxfCut,
    exportSectionDxf,
    autoDimension,
    turnTo,
  };
}

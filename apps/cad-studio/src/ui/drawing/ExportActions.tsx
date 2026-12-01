// The drawing's EXPORT (O16: split from DrawingWorkspace, on shadcn's components): SVG, PDF, DXF (2000 or R12), a section's DXF alone.
import { useEffect, useRef } from 'react';
import type { DxfVersion } from '@barocss/cad';
import { allViewsFor, scaleLabel } from '@barocss/cad-model/drawing/views';
import { ALL_VIEW_IDS, type DrawingSettings } from '@barocss/cad-model/drawing/types';
import type { PdfTextMode } from '@barocss/cad-model/drawing';
import type { useDrawingSheet } from '../useDrawingSheet';
import { Icon } from '../atoms';
import { AuditDisclosure } from '../AuditDisclosure';
import { cadContractAttrs } from '../cadContract';
import { collectDrawingExportNotes } from './exportNotes';
import { CONTROL } from './sheetShared';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

type Sheet = ReturnType<typeof useDrawingSheet>;
export function ExportActions({ canExportDimensionCsv, exportDimensionCsv, canExportInspectionCsv, exportInspectionCsv, sheets = 1, sheet, canExportPdf, layout, views, cuts, settings, dxfVersion, setDxfVersion, pdfTextMode = 'text', setPdfTextMode, dxfCut, setDxfSection, exportSvg, exportPdf, exportDxf, exportSectionDxf, confirmation }: {
  /** 11 ④: how many sheets the drawing has (the PDF has them all; the SVG and the DXF are of the sheet shown). */ sheets?: number;
  canExportDimensionCsv: boolean; exportDimensionCsv(): void;
  canExportInspectionCsv: boolean; exportInspectionCsv(): void;
  sheet: Sheet['sheet']; canExportPdf: boolean; layout: Sheet['layout']; views: Sheet['views']; cuts: Sheet['cuts']; settings: DrawingSettings;
  dxfVersion: DxfVersion; setDxfVersion(v: DxfVersion): void; pdfTextMode?: PdfTextMode; setPdfTextMode?(m: PdfTextMode): void; dxfCut: Sheet['cuts'][number] | undefined; setDxfSection(id: string): void;
  confirmation: { format: string; messages: string[]; onCancel(): void; onConfirm(): void } | null;
  exportSvg(): void; exportPdf(): void; exportDxf(): void; exportSectionDxf(): void;
}) {
  const allViewDefs = allViewsFor();
  const { compatNotes, allNotes, compatIds } = collectDrawingExportNotes(sheet);
  const confirmPanel = useRef<HTMLDivElement>(null);
  const pendingFormat = confirmation?.format;
  useEffect(() => {
    if (pendingFormat) confirmPanel.current?.focus();
  }, [pendingFormat]);
  return <>
        <div className="card-title" style={{ marginTop: 8 }}>EXPORT</div>
        <div className="dw-actions">
          <Button variant="default" disabled={!sheet} onClick={exportSvg} aria-label="Export SVG"><Icon name="download" small /> SVG</Button>
          <Button variant="ghost" disabled={!canExportDimensionCsv} onClick={exportDimensionCsv} aria-label="Export dimension CSV" title="Current-sheet dimensions (mm)">Dimension CSV</Button>
          <Button variant="ghost" disabled={!canExportInspectionCsv} onClick={exportInspectionCsv} aria-label="Export inspection CSV" title="All-sheet numbered inspection items">Inspection CSV</Button>
          <Button variant="ghost" disabled={!canExportPdf} onClick={exportPdf} aria-label="Export PDF" title={sheets > 1 ? `All ${sheets} sheets, 1 page each` : undefined}>PDF</Button>
          {setPdfTextMode && <NativeSelect className={CONTROL} aria-label="PDF text mode" value={pdfTextMode} onChange={e => setPdfTextMode(e.target.value as PdfTextMode)} title="Selectable PDF fonts or outlined vector strokes">
            <option value="text">PDF: Text</option><option value="outline">PDF: Outline</option>
          </NativeSelect>}
          <Button variant="ghost" disabled={!sheet} onClick={exportDxf} aria-label="Export DXF" title="Sheet as DXF (1:1 mm, layered)">DXF</Button>
          <NativeSelect className={CONTROL} aria-label="DXF version" value={dxfVersion} onChange={e => setDxfVersion(e.target.value as DxfVersion)} title="DXF 2000 or R12">
            <option value="AC1015">2000</option><option value="AC1009">R12</option>
          </NativeSelect>
          {cuts.length > 1 && <NativeSelect className={CONTROL} aria-label="Section for DXF" value={dxfCut?.id} onChange={e => setDxfSection(e.target.value)} title="Section to export">{cuts.map(c => <option key={c.id} value={c.id}>{c.id}–{c.id}</option>)}</NativeSelect>}
          {dxfCut && <Button variant="ghost" onClick={exportSectionDxf} aria-label="Export section DXF" title={`Section ${dxfCut.id}–${dxfCut.id} DXF (1:1 mm)`}>{dxfCut.id}–{dxfCut.id} DXF</Button>}
        </div>
        {confirmation && <div ref={confirmPanel} tabIndex={-1} className="dw-export-confirm" role="group" aria-label="Confirm drawing export">
          <ul>{confirmation.messages.map((message, i) => <li key={i}>{message}</li>)}</ul>
          <div className="dw-actions">
            <Button variant="ghost" onClick={confirmation.onCancel}>Cancel</Button>
            <Button variant="default" onClick={confirmation.onConfirm}>Export {confirmation.format} without listed dimensions</Button>
          </div>
        </div>}
        {sheet && (
          <div className="empty" {...cadContractAttrs({ status: 'ready' })}>
            {scaleLabel(layout!.scale)} · {settings.sheet} · {ALL_VIEW_IDS.filter(id => !!views?.[id]).map(id => `${allViewDefs[id].label.toLowerCase()} ${views![id]!.edges.length}`).join(', ')} edges
          </div>
        )}
        <AuditDisclosure
          auditId="drawing-export-notes"
          kind="compat"
          compatIds={compatIds}
          count={compatNotes.length || undefined}
          ariaLabel="Export compatibility notes"
          summary={compatNotes.length > 0 ? 'DXF / CSV compatibility' : 'Export format notes'}
        >
          {allNotes.map(note => (
            <div key={note.id} className="cad-audit-item" role="note" aria-label={note.ariaLabel} data-cad-compat-id={note.id}>
              <strong>{note.label}:</strong>
              <span>{note.detail}</span>
            </div>
          ))}
        </AuditDisclosure>
  </>;
}

/**
 * `<DrawingSheet />` — Turnkey ISO/ANSI 2D engineering drawing sheet component
 * combining `@barocss/cad-projection` HLR views, title block, optional BOM table,
 * and 1-click SVG/PDF/DXF download controls (`#3362`). 100% SSR-safe.
 */
import * as React from 'react';
import type { Brep, CadPartSnapshot } from '@barocss/cad';
import type { ProjectionItem, SceneFillSelection, ViewId } from '@barocss/cad-projection';
import {
  formatScaleLabel,
  resolveSheetSizeMm,
  type DrawingBomRow,
  type DrawingDimension,
  type DrawingProjectionAngle,
  type DrawingTitleBlock,
  type SheetOrientation,
  type SheetSize,
} from '@barocss/cad-projection/pdf';
import {
  CadDrawing,
  type CadDrawingBreakViewSpec,
  type CadDrawingEdgeHit,
  type CadDrawingFaceHit,
  type CadDrawingItemHit,
} from './sdk-drawing.js';
import {
  useCadExport,
  type CadExportArtifact,
  type CadExportFormat,
} from './sdk-export.js';

export type DrawingSheetExportFormat = Extract<CadExportFormat, 'svg' | 'pdf' | 'dxf'>;

export interface DrawingSheetProps {
  readonly snapshot?: CadPartSnapshot | null;
  readonly brep?: Brep | null;
  readonly breps?: readonly Brep[];
  readonly items?: readonly ProjectionItem[];
  /** ISO or ANSI standard sheet size (or custom `{ widthMm, heightMm }`). Default: `'A3'`. */
  readonly sheet?: SheetSize;
  /** Sheet orientation. Default: `'landscape'`. */
  readonly orientation?: SheetOrientation;
  /** Orthographic projection convention (`'third-angle'` ANSI/US or `'first-angle'` ISO/EU). Default: `'third-angle'`. */
  readonly projectionAngle?: DrawingProjectionAngle;
  /** Render 4-view orthographic + isometric projection. Default: `true`. */
  readonly fourViews?: boolean;
  /** Single view when `fourViews` is `false`. Default: `'iso'`. */
  readonly view?: ViewId;
  /** Show dashed hidden edges. Default: `true`. */
  readonly hiddenLines?: boolean;
  /** Explicit scale or `'auto'`. Default: `'auto'`. */
  readonly scale?: number | 'auto';
  /** Engineering title block metadata. */
  readonly titleBlock?: DrawingTitleBlock;
  /** Optional dimensions passed to SVG/PDF/DXF exporters. */
  readonly dimensions?: readonly DrawingDimension[];
  /** Default dimension text height in sheet mm (clamped `[1, 50]`, default `3.5`) across SVG/PDF/DXF. */
  readonly dimensionTextHeightMm?: number;
  /** Optional Bill of Materials rows rendered on the sheet and exported to PDF/DXF. */
  readonly bom?: readonly DrawingBomRow[];
  /** Optional face fill selections passed to `<CadDrawing />`. */
  readonly fills?: readonly SceneFillSelection[];
  /** Optional ISO/ASME break view applied to `<CadDrawing />` and SVG/PDF/DXF exports. */
  readonly breakView?: CadDrawingBreakViewSpec;
  /** Emit semantic `data-*` SVG attributes for edge/face/item interaction. */
  readonly semanticMetadata?: boolean;
  /** Show 1-click SVG/PDF/DXF download toolbar. Default: `true`. */
  readonly showToolbar?: boolean;
  /** Formats offered in the toolbar. Default: `['svg', 'pdf', 'dxf']`. */
  readonly exportFormats?: readonly DrawingSheetExportFormat[];
  /** Base filename stem for exports. */
  readonly filename?: string;
  /** Container width. Default: `'100%'`. */
  readonly width?: number | string;
  readonly className?: string;
  readonly style?: React.CSSProperties;
  readonly fallback?: React.ReactNode;
  readonly onExport?: (artifact: CadExportArtifact) => void;
  readonly onError?: (error: Error) => void;
  readonly onEdgeClick?: (hit: CadDrawingEdgeHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onFaceClick?: (hit: CadDrawingFaceHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onItemClick?: (hit: CadDrawingItemHit, event: React.MouseEvent<HTMLDivElement>) => void;
}

const DEFAULT_EXPORT_FORMATS: readonly DrawingSheetExportFormat[] = /*#__PURE__*/ Object.freeze(['svg', 'pdf', 'dxf']);

const FORMAT_LABELS: Readonly<Record<DrawingSheetExportFormat, string>> = /*#__PURE__*/ Object.freeze({
  svg: 'SVG',
  pdf: 'PDF',
  dxf: 'DXF',
});

const SHEET_FRAME_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  display: 'flex',
  flexDirection: 'column',
  background: '#ffffff',
  color: '#0f172a',
  border: '2px solid #1e293b',
  borderRadius: 6,
  overflow: 'hidden',
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  boxSizing: 'border-box',
});

const TOOLBAR_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '8px 12px',
  borderBottom: '1px solid #cbd5e1',
  background: '#f8fafc',
  fontSize: 12,
});

const TOOLBAR_BUTTON_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  padding: '4px 10px',
  borderRadius: 4,
  border: '1px solid #94a3b8',
  background: '#ffffff',
  color: '#0f172a',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
});

const DRAWING_AREA_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  position: 'relative',
  padding: 12,
  background: '#ffffff',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 240,
});

const TITLE_BLOCK_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  display: 'grid',
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  borderTop: '2px solid #1e293b',
  background: '#f8fafc',
  fontSize: 11,
});

const TITLE_CELL_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  padding: '6px 10px',
  borderRight: '1px solid #cbd5e1',
  borderBottom: '1px solid #cbd5e1',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
});

const CELL_LABEL_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  fontSize: 9,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: '#64748b',
});

const CELL_VALUE_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  fontSize: 12,
  fontWeight: 600,
  color: '#0f172a',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

const BOM_TABLE_STYLE: React.CSSProperties = /*#__PURE__*/ Object.freeze({
  width: '100%',
  borderCollapse: 'collapse',
  borderTop: '1px solid #cbd5e1',
  fontSize: 11,
});

function sheetLabel(sheet: SheetSize): string {
  return typeof sheet === 'string' ? sheet : `${Math.round(sheet.widthMm)}×${Math.round(sheet.heightMm)} mm`;
}

/**
 * Turnkey ISO/ANSI 2D engineering drawing sheet with HLR views, title block,
 * optional BOM table, and 1-click SVG/PDF/DXF download controls.
 */
export const DrawingSheet: React.NamedExoticComponent<DrawingSheetProps> = /*#__PURE__*/ React.memo(function DrawingSheet({
  snapshot,
  brep,
  breps,
  items,
  sheet = 'A3',
  orientation = 'landscape',
  projectionAngle = 'third-angle',
  fourViews = true,
  view = 'iso',
  hiddenLines = true,
  scale = 'auto',
  titleBlock,
  dimensions,
  dimensionTextHeightMm,
  bom,
  fills,
  breakView,
  semanticMetadata,
  showToolbar = true,
  exportFormats = DEFAULT_EXPORT_FORMATS,
  filename,
  width = '100%',
  className,
  style,
  fallback,
  onExport,
  onError,
  onEdgeClick,
  onFaceClick,
  onItemClick,
}: DrawingSheetProps): React.ReactElement {
  const sheetDims = resolveSheetSizeMm(sheet, orientation);
  const svgWidth = 840;
  const svgHeight = Math.max(240, Math.round(svgWidth * (sheetDims.heightMm / Math.max(1, sheetDims.widthMm))));

  const exporter = useCadExport(
    { snapshot, brep, breps, items },
    {
      filename: filename ?? titleBlock?.partNumber ?? titleBlock?.title ?? 'drawing-sheet',
      view,
      fourViews,
      hiddenLines,
      sheet,
      orientation,
      projectionAngle,
      scale,
      titleBlock,
      dimensions,
      dimensionTextHeightMm,
      bom,
      breakView,
      onExport,
      onError,
    },
  );

  const scaleText = typeof scale === 'number' && Number.isFinite(scale) && scale > 0
    ? formatScaleLabel(scale)
    : 'AUTO';
  const resolvedTitle = titleBlock?.title ?? snapshot?.outputs[0]?.id ?? 'Untitled Part';
  const resolvedPartNo = titleBlock?.partNumber ?? 'DWG-001';
  const resolvedRevision = titleBlock?.revision ?? 'A';
  const resolvedMaterial = titleBlock?.material ?? '—';
  const resolvedAuthor = titleBlock?.author ?? '—';
  const resolvedUnits = titleBlock?.units ?? 'mm';
  const resolvedDate = titleBlock?.date ?? '—';
  const angleLabel = projectionAngle === 'first-angle' ? '1ST ANGLE (ISO)' : '3RD ANGLE (ANSI)';

  const handleDownload = React.useCallback(
    (fmt: DrawingSheetExportFormat): void => {
      try {
        exporter.download(fmt);
      } catch {
        /* Error already captured in exporter.error and forwarded to onError. */
      }
    },
    [exporter],
  );

  return (
    <section
      className={className}
      data-cad-drawing-sheet="root"
      data-sheet-size={sheetLabel(sheet)}
      data-sheet-orientation={orientation}
      data-projection-angle={projectionAngle}
      data-break-view={breakView ? (breakView.orientation ?? 'vertical') : undefined}
      aria-label={`Engineering Drawing Sheet — ${resolvedTitle}`}
      style={{
        ...SHEET_FRAME_STYLE,
        width,
        ...style,
      }}
    >
      {showToolbar && (
        <header style={TOOLBAR_STYLE} data-cad-drawing-sheet="toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 12, fontWeight: 700 }}>{resolvedTitle}</strong>
            <span style={{ color: '#64748b', fontSize: 11 }}>
              {sheetLabel(sheet)} · {orientation.toUpperCase()} · {angleLabel}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {exportFormats.map(fmt => (
              <button
                key={fmt}
                type="button"
                data-cad-sheet-export={fmt}
                disabled={exporter.busy}
                onClick={() => handleDownload(fmt)}
                style={TOOLBAR_BUTTON_STYLE}
              >
                Export {FORMAT_LABELS[fmt]}
              </button>
            ))}
          </div>
        </header>
      )}

      <div style={DRAWING_AREA_STYLE} data-cad-drawing-sheet="canvas">
        <CadDrawing
          snapshot={snapshot}
          brep={brep}
          breps={breps}
          items={items}
          fourViews={fourViews}
          view={view}
          hiddenLines={hiddenLines}
          width={svgWidth}
          height={svgHeight}
          fills={fills}
          breakView={breakView}
          dimensions={dimensions}
          dimensionTextHeightMm={dimensionTextHeightMm}
          semanticMetadata={semanticMetadata}
          title={resolvedTitle}
          fallback={fallback}
          onError={onError}
          onEdgeClick={onEdgeClick}
          onFaceClick={onFaceClick}
          onItemClick={onItemClick}
          style={{ width: '100%', height: 'auto' }}
        />
      </div>

      {bom && bom.length > 0 && (
        <table style={BOM_TABLE_STYLE} data-cad-drawing-sheet="bom" aria-label="Bill of Materials">
          <thead>
            <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
              <th style={{ padding: '4px 8px', borderBottom: '1px solid #cbd5e1' }}>ITEM</th>
              <th style={{ padding: '4px 8px', borderBottom: '1px solid #cbd5e1' }}>PART NO.</th>
              <th style={{ padding: '4px 8px', borderBottom: '1px solid #cbd5e1' }}>DESCRIPTION</th>
              <th style={{ padding: '4px 8px', borderBottom: '1px solid #cbd5e1' }}>MATERIAL</th>
              <th style={{ padding: '4px 8px', borderBottom: '1px solid #cbd5e1' }}>QTY</th>
            </tr>
          </thead>
          <tbody>
            {bom.map(row => (
              <tr key={`${row.item}-${row.partNumber}`}>
                <td style={{ padding: '4px 8px', borderBottom: '1px solid #e2e8f0' }}>{row.item}</td>
                <td style={{ padding: '4px 8px', borderBottom: '1px solid #e2e8f0' }}>{row.partNumber}</td>
                <td style={{ padding: '4px 8px', borderBottom: '1px solid #e2e8f0' }}>{row.description}</td>
                <td style={{ padding: '4px 8px', borderBottom: '1px solid #e2e8f0' }}>{row.material ?? '—'}</td>
                <td style={{ padding: '4px 8px', borderBottom: '1px solid #e2e8f0' }}>{row.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <footer style={TITLE_BLOCK_STYLE} data-cad-drawing-sheet="title-block">
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Title</span>
          <span style={CELL_VALUE_STYLE}>{resolvedTitle}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Part / Drawing No.</span>
          <span style={CELL_VALUE_STYLE}>{resolvedPartNo}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Rev / Scale</span>
          <span style={CELL_VALUE_STYLE}>{resolvedRevision} · {scaleText}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Sheet / Units</span>
          <span style={CELL_VALUE_STYLE}>{sheetLabel(sheet)} · {resolvedUnits}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Material</span>
          <span style={CELL_VALUE_STYLE}>{resolvedMaterial}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Drawn By</span>
          <span style={CELL_VALUE_STYLE}>{resolvedAuthor}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Date</span>
          <span style={CELL_VALUE_STYLE}>{resolvedDate}</span>
        </div>
        <div style={TITLE_CELL_STYLE}>
          <span style={CELL_LABEL_STYLE}>Projection</span>
          <span style={CELL_VALUE_STYLE}>{angleLabel}</span>
        </div>
      </footer>
    </section>
  );
});

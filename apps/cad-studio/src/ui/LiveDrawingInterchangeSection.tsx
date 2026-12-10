import { useMemo, useState } from 'react';
import type {
  DrawingProjectionStandard,
  DrawingSheetSizeId,
} from '@barocss/cad-interop/associative-drawing';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  DRAWING_SHEET_SIZE_OPTIONS,
  LIVE_DRAWING_DEFAULTS,
  PROJECTION_STANDARD_OPTIONS,
  evaluateLiveDocDrawingAndInterchange,
} from './liveDrawingInterchangePanelModel';
import { GlbExportSection } from './GlbExportSection';
import { IgesInterchangeSection } from './IgesInterchangeSection';
import { StepAp242PmiSection } from './StepAp242PmiSection';

export interface LiveDrawingInterchangeSectionProps {
  readonly doc: StudioDoc;
}

type LiveDrawingSubMode = 'sheet-4view' | 'ap242-pmi' | 'iges-matrix' | 'glb-20';

function triggerTextDownload(filename: string, text: string, mime: string) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LiveDrawingInterchangeSection({
  doc,
}: LiveDrawingInterchangeSectionProps) {
  const [subMode, setSubMode] = useState<LiveDrawingSubMode>('sheet-4view');
  const [sheetSize, setSheetSize] = useState<DrawingSheetSizeId>(
    LIVE_DRAWING_DEFAULTS.sheetSize,
  );
  const [projectionStandard, setProjectionStandard] =
    useState<DrawingProjectionStandard>(
      LIVE_DRAWING_DEFAULTS.projectionStandard,
    );
  const [showHiddenLines, setShowHiddenLines] = useState<boolean>(
    LIVE_DRAWING_DEFAULTS.showHiddenLines,
  );

  const evalRes = useMemo(() => {
    try {
      return evaluateLiveDocDrawingAndInterchange(doc, {
        sheetSize,
        projectionStandard,
        showHiddenLines,
      });
    } catch {
      return null;
    }
  }, [doc, sheetSize, projectionStandard, showHiddenLines]);

  const svgUri = useMemo(
    () =>
      evalRes
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evalRes.sheetSvg)}`
        : '',
    [evalRes],
  );

  const resolvedDims =
    evalRes?.sheet.dimensions.filter(d => d.status === 'resolved').length ?? 0;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-live-drawing-interchange-section="true"
    >
      <div className="grid grid-cols-4 gap-1">
        <Button
          type="button"
          size="xs"
          variant={subMode === 'sheet-4view' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('sheet-4view')}
          data-cad-tab="drawing-sub-sheet"
        >
          4-View
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'ap242-pmi' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('ap242-pmi')}
          data-cad-tab="drawing-sub-pmi"
        >
          AP242
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'iges-matrix' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('iges-matrix')}
          data-cad-tab="drawing-sub-iges"
        >
          IGES
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'glb-20' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('glb-20')}
          data-cad-tab="drawing-sub-glb"
        >
          GLB
        </Button>
      </div>
      {subMode === 'ap242-pmi' ? (
        <StepAp242PmiSection doc={doc} />
      ) : subMode === 'iges-matrix' ? (
        <IgesInterchangeSection />
      ) : subMode === 'glb-20' ? (
        <GlbExportSection doc={doc} />
      ) : (
        <>
          <InspectorSection
        title="Active-Model 4-View Sheet &amp; DXF"
        meta={
          evalRes && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {evalRes.sheet.sheet.id} · {evalRes.sheet.scaleLabel}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Sheet Format
            <NativeSelect
              aria-label="Live Drawing Sheet Size"
              value={sheetSize}
              onChange={e => setSheetSize(e.target.value as DrawingSheetSizeId)}
              className="h-6 w-full text-[11px]"
            >
              {DRAWING_SHEET_SIZE_OPTIONS.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Projection Standard
            <NativeSelect
              aria-label="Projection Standard"
              value={projectionStandard}
              onChange={e =>
                setProjectionStandard(
                  e.target.value as DrawingProjectionStandard,
                )
              }
              className="h-6 w-full text-[11px]"
            >
              {PROJECTION_STANDARD_OPTIONS.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={showHiddenLines ? 'secondary' : 'outline'}
              onClick={() => setShowHiddenLines(v => !v)}
            >
              {showHiddenLines ? 'Hidden: On' : 'Hidden: Off'}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!evalRes}
              onClick={() => {
                if (!evalRes) return;
                triggerTextDownload(
                  `studio-${sheetSize.toLowerCase()}.dxf`,
                  evalRes.dxfText,
                  'application/dxf',
                );
              }}
            >
              Export DXF
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!evalRes}
              onClick={() => {
                if (!evalRes) return;
                triggerTextDownload(
                  'studio-active.step',
                  evalRes.stepText,
                  'application/step',
                );
              }}
            >
              Export STEP
            </Button>
          </div>
        </div>

        {evalRes && (
          <>
            <div className="overflow-hidden rounded border border-[var(--line-soft)] bg-white p-1">
              <img
                src={svgUri}
                alt={`Live active model ${sheetSize} multi-view engineering drawing`}
                className="block h-auto w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Views / Dims"
                value={`${evalRes.sheet.views.length} views · ${resolvedDims}/${evalRes.sheet.dimensions.length} dims`}
                wide
              />
              <MetricCard
                label="DXF Entities"
                value={`${evalRes.dxfEntityCount} (${(evalRes.interchangeRows[1].bytes / 1024).toFixed(1)} KB)`}
              />
              <MetricCard
                label="Solve Time"
                value={`${evalRes.elapsedMs.toFixed(1)} ms`}
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>

      {evalRes && (
        <InspectorSection
          title="Multi-Format CAD Interchange Audit"
          meta={
            <Badge variant="secondary" className="font-mono text-[10px]">
              {evalRes.bodyCount} Body · {evalRes.faceCount} Faces
            </Badge>
          }
        >
          <MetricGrid>
            {evalRes.interchangeRows.map(row => (
              <MetricCard
                key={row.format}
                label={`${row.format} (${row.fidelity})`}
                value={`${(row.bytes / 1024).toFixed(1)} KB · ${row.detail}`}
                wide
              />
            ))}
          </MetricGrid>
        </InspectorSection>
      )}
        </>
      )}
    </div>
  );
}

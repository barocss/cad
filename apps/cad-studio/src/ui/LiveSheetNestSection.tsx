import { useMemo, useState } from 'react';
import type { CornerReliefStyle } from '@barocss/cad-sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  CORNER_RELIEF_STYLE_OPTIONS,
  LIVE_SHEET_NEST_DEFAULTS,
  SHEET_STOCK_PRESETS,
  evaluateLiveSheetNest,
  type SheetStockPresetId,
} from './liveSheetNestPanelModel';

function downloadDxfText(filename: string, text: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: 'application/dxf;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function LiveSheetNestSection() {
  const [stockId, setStockId] = useState<SheetStockPresetId>(
    LIVE_SHEET_NEST_DEFAULTS.stockId,
  );
  const [batchMultiplier, setBatchMultiplier] = useState<number>(
    LIVE_SHEET_NEST_DEFAULTS.batchMultiplier,
  );
  const [kerfMM, setKerfMM] = useState<number>(LIVE_SHEET_NEST_DEFAULTS.kerfMM);
  const [partGapMM, setPartGapMM] = useState<number>(
    LIVE_SHEET_NEST_DEFAULTS.partGapMM,
  );
  const [grainLocked, setGrainLocked] = useState<boolean>(
    LIVE_SHEET_NEST_DEFAULTS.grainLocked,
  );
  const [reliefStyle, setReliefStyle] = useState<CornerReliefStyle>(
    LIVE_SHEET_NEST_DEFAULTS.reliefStyle,
  );

  const res = useMemo(
    () =>
      evaluateLiveSheetNest({
        stockId,
        batchMultiplier,
        kerfMM,
        partGapMM,
        grainLocked,
        reliefStyle,
        thicknessMM: LIVE_SHEET_NEST_DEFAULTS.thicknessMM,
        bendRadiusMM: LIVE_SHEET_NEST_DEFAULTS.bendRadiusMM,
      }),
    [stockId, batchMultiplier, kerfMM, partGapMM, grainLocked, reliefStyle],
  );

  const svgUri = useMemo(
    () =>
      res.sheetSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.sheetSvg)}`
        : '',
    [res.sheetSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-live-sheet-nest-section="true">
      <InspectorSection
        title="2D Laser Sheet Nesting &amp; DXF"
        meta={
          <Badge variant="secondary" className="font-mono text-[10px]">
            {res.utilizationPct.toFixed(1)}% UTIL
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Stock Sheet Blank</span>
            <NativeSelect
              aria-label="Stock Sheet Blank Size"
              value={stockId}
              onChange={(e) => setStockId(e.target.value as SheetStockPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="sheet-nest-stock"
            >
              {SHEET_STOCK_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Kit Qty (×)</span>
              <Input
                type="number"
                min="1"
                max="8"
                step="1"
                value={batchMultiplier}
                onChange={(e) =>
                  setBatchMultiplier(
                    Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
                data-cad-field="sheet-nest-qty"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gap (mm)</span>
              <Input
                type="number"
                min="1"
                max="20"
                step="1"
                value={partGapMM}
                onChange={(e) =>
                  setPartGapMM(
                    Math.max(1, Math.min(20, Number(e.target.value) || 4)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Kerf (mm)</span>
              <Input
                type="number"
                min="0.05"
                max="2"
                step="0.05"
                value={kerfMM}
                onChange={(e) =>
                  setKerfMM(
                    Math.max(0.05, Math.min(2, Number(e.target.value) || 0.2)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Corner Relief</span>
              <NativeSelect
                aria-label="Corner Relief Style"
                value={reliefStyle}
                onChange={(e) =>
                  setReliefStyle(e.target.value as CornerReliefStyle)
                }
                className="h-6 text-[10.5px]"
              >
                {CORNER_RELIEF_STYLE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <div className="flex items-end">
              <Button
                type="button"
                size="xs"
                variant={grainLocked ? 'secondary' : 'outline'}
                onClick={() => setGrainLocked((v) => !v)}
                className="h-6 w-full"
              >
                Grain {grainLocked ? 'LOCK' : 'FREE'}
              </Button>
            </div>
          </div>

          {svgUri && (
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
              <img
                src={svgUri}
                alt={`Nested laser sheet ${res.utilizationPct.toFixed(1)}% utilization`}
                className="block h-auto w-full"
              />
            </div>
          )}

          <MetricGrid>
            <MetricCard
              label="Placed / Sheets"
              value={`${res.placedCount} pts · ${res.sheetCount} sh`}
            />
            <MetricCard
              label="Cut / Pierces"
              value={`${res.totalCutLengthM.toFixed(1)} m · ${res.totalPierces}p`}
            />
            <MetricCard
              label="Min Relief"
              value={`${res.reliefMinSizeMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Scrap Share"
              value={`${res.scrapPct.toFixed(1)}%`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid || !res.sheetDxf}
            onClick={() =>
              downloadDxfText(`nested-${stockId}.dxf`, res.sheetDxf)
            }
            className="w-full"
            data-cad-action="download-nested-dxf"
          >
            Export Nested Laser DXF (.dxf)
          </Button>

          {res.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {res.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

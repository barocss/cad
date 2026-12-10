import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  BREP_OVERHANG_DEFAULTS,
  BUILD_ORIENTATION_PRESETS,
  evaluateBrepOverhangForDoc,
  type BuildOrientationPresetId,
} from './brepOverhangPanelModel';

export interface BrepOverhangSectionProps {
  readonly doc: StudioDoc;
}

export function BrepOverhangSection({ doc }: BrepOverhangSectionProps) {
  const [orientationId, setOrientationId] = useState<BuildOrientationPresetId>(
    BREP_OVERHANG_DEFAULTS.orientationId,
  );
  const [critDeg, setCritDeg] = useState<number>(
    BREP_OVERHANG_DEFAULTS.criticalOverhangDeg,
  );
  const [supportFillPct, setSupportFillPct] = useState<number>(
    BREP_OVERHANG_DEFAULTS.supportFillPct,
  );
  const [stockMM, setStockMM] = useState<number>(
    BREP_OVERHANG_DEFAULTS.stockAllowanceMM,
  );

  const res = useMemo(
    () =>
      evaluateBrepOverhangForDoc(doc, {
        orientationId,
        criticalOverhangDeg: critDeg,
        supportFillPct,
        stockAllowanceMM: stockMM,
      }),
    [doc, orientationId, critDeg, supportFillPct, stockMM],
  );

  const svgUri = useMemo(
    () =>
      res.diagramSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.diagramSvg)}`
        : '',
    [res.diagramSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-brep-overhang-section="true">
      <InspectorSection
        title="Live B-Rep Profile &amp; AM Overhangs"
        meta={
          res.valid && res.overhang ? (
            <Badge
              variant={
                res.overhang.overhangAreaFraction <= 0.15
                  ? 'secondary'
                  : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              LIVE · {(res.overhang.overhangAreaFraction * 100).toFixed(1)}% OH
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Build Plate Orientation</span>
            <NativeSelect
              aria-label="Build Plate Orientation"
              value={orientationId}
              onChange={(e) =>
                setOrientationId(e.target.value as BuildOrientationPresetId)
              }
              className="h-7 text-[11px]"
            >
              {BUILD_ORIENTATION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crit (°)</span>
              <Input
                type="number"
                min="20"
                max="70"
                step="5"
                value={critDeg}
                onChange={(e) =>
                  setCritDeg(Math.max(20, Number(e.target.value) || 45))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Fill (%)</span>
              <Input
                type="number"
                min="5"
                max="50"
                step="5"
                value={supportFillPct}
                onChange={(e) =>
                  setSupportFillPct(Math.max(5, Number(e.target.value) || 15))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stock (mm)</span>
              <Input
                type="number"
                min="0"
                max="15"
                step="1"
                value={stockMM}
                onChange={(e) =>
                  setStockMM(Math.max(0, Number(e.target.value) || 2))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.profile && res.overhang ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Solid Volume"
                  value={`${(res.profile.volumeMM3 / 1000).toFixed(2)} cm³`}
                />
                <MetricCard
                  label="Buy-to-Fly"
                  value={`${res.profile.buyToFlyRatio.toFixed(2)}×`}
                />
                <MetricCard
                  label="Build Height"
                  value={`${res.overhang.buildHeightMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Overhang Area"
                  value={`${res.overhang.overhangAreaMM2.toFixed(0)} mm²`}
                />
                <MetricCard
                  label="Support Vol"
                  value={`${(res.overhang.estimatedSupportVolumeMM3 / 1000).toFixed(2)} cm³`}
                />
                <MetricCard
                  label="Mesh / Faces"
                  value={`${res.triangleCount} t · ${res.profile.faceCount} f`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Live B-Rep additive overhang and buy-to-fly diagnostic"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Active B-Rep overhang analysis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

import { useMemo, useState } from 'react';
import type { CornerReliefStyle } from '@barocss/cad-sheet';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  CONTOUR_PROFILE_PRESETS,
  CORNER_RELIEF_STYLE_OPTIONS,
  evaluateSheetReliefAndFlange,
  SHEET_RELIEF_FLANGE_DEFAULTS,
  type ContourProfilePresetId,
} from './sheetCornerReliefPanelModel';

export function SheetCornerReliefSection() {
  const [reliefStyle, setReliefStyle] = useState<CornerReliefStyle>(
    SHEET_RELIEF_FLANGE_DEFAULTS.reliefStyle,
  );
  const [profileId, setProfileId] = useState<ContourProfilePresetId>(
    SHEET_RELIEF_FLANGE_DEFAULTS.profileId,
  );
  const [thicknessMM, setThicknessMM] = useState(
    SHEET_RELIEF_FLANGE_DEFAULTS.thicknessMM,
  );
  const [bendRadiusMM, setBendRadiusMM] = useState(
    SHEET_RELIEF_FLANGE_DEFAULTS.bendRadiusMM,
  );

  const res = useMemo(
    () =>
      evaluateSheetReliefAndFlange({
        reliefStyle,
        profileId,
        thicknessMM,
        bendRadiusMM,
      }),
    [reliefStyle, profileId, thicknessMM, bendRadiusMM],
  );

  const svgUri = useMemo(
    () =>
      res.previewSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.previewSvg)}`
        : '',
    [res.previewSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-sheet-corner-relief-section="true">
      <InspectorSection
        title="Corner Relief &amp; Contour Flange Section"
        meta={
          res.valid &&
          res.contourSection && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.contourSection.bends.length} BENDS · {res.reliefLoopPointCount} PTS
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Relief Style</span>
              <NativeSelect
                aria-label="Corner Relief Style"
                value={reliefStyle}
                onChange={(e) =>
                  setReliefStyle(e.target.value as CornerReliefStyle)
                }
                className="h-7 text-[11px]"
              >
                {CORNER_RELIEF_STYLE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Contour Profile</span>
              <NativeSelect
                aria-label="Contour Flange Profile"
                value={profileId}
                onChange={(e) =>
                  setProfileId(e.target.value as ContourProfilePresetId)
                }
                className="h-7 text-[11px]"
              >
                {CONTOUR_PROFILE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thickness t (mm)</span>
              <Input
                type="number"
                min="0.5"
                max="6"
                step="0.5"
                value={thicknessMM}
                onChange={(e) =>
                  setThicknessMM(Math.max(0.5, Number(e.target.value) || 2.0))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bend R (mm)</span>
              <Input
                type="number"
                min="0.5"
                max="10"
                step="0.5"
                value={bendRadiusMM}
                onChange={(e) =>
                  setBendRadiusMM(Math.max(0.5, Number(e.target.value) || 2.5))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.singleRelief && res.contourSection ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Min Relief Size"
                  value={`${res.recommendedSizeMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="4× Cutout Area"
                  value={`${res.totalCutoutAreaMM2.toFixed(1)} mm²`}
                />
                <MetricCard
                  label="Contour Segs"
                  value={`${res.contourSection.segments.length} segs`}
                />
                <MetricCard
                  label="Cut Length"
                  value={`${res.singleRelief.cutLengthMM.toFixed(1)} mm`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Sheet metal corner relief blank and multi-bend contour flange section"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Sheet metal relief/contour evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

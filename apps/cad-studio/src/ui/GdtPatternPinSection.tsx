import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateGdtPinPanel,
  GDT_PIN_DEFAULTS,
  GDT_PIN_PRESETS,
  getGdtPinPreset,
  type GdtPinPresetId,
} from './gdtPatternPinPanelModel';

export function GdtPatternPinSection() {
  const [presetId, setPresetId] = useState<GdtPinPresetId>(
    GDT_PIN_DEFAULTS.presetId,
  );
  const [upperTolMM, setUpperTolMM] = useState<number>(
    GDT_PIN_DEFAULTS.upperToleranceMM,
  );
  const [driftScale, setDriftScale] = useState<number>(
    GDT_PIN_DEFAULTS.driftScale,
  );
  const [pinDiaMM, setPinDiaMM] = useState<number>(
    GDT_PIN_DEFAULTS.pinDiameterMM,
  );
  const [torqueNm, setTorqueNm] = useState<number>(GDT_PIN_DEFAULTS.torqueNm);

  const selectPreset = (id: GdtPinPresetId) => {
    const p = getGdtPinPreset(id);
    setPresetId(p.id);
    setUpperTolMM(p.upperToleranceMM);
    setDriftScale(1.0);
    setPinDiaMM(p.pinDiameterMM);
    setTorqueNm(p.torqueNm);
  };

  const res = useMemo(
    () =>
      evaluateGdtPinPanel({
        presetId,
        upperToleranceMM: upperTolMM,
        driftScale,
        pinDiameterMM: pinDiaMM,
        torqueNm,
      }),
    [presetId, upperTolMM, driftScale, pinDiaMM, torqueNm],
  );

  const svgUri = useMemo(
    () =>
      res.patternSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.patternSvg)}`
        : '',
    [res.patternSvg],
  );

  const passesAll =
    res.valid &&
    res.pattern !== null &&
    res.crossPin !== null &&
    res.pattern.overallPasses &&
    res.crossPin.governingSafetyFactor >= 1.25;

  return (
    <div className="flex flex-col gap-2.5" data-gdt-pattern-pin-section="true">
      <InspectorSection
        title="GD&amp;T Pattern (MMC) &amp; Cross-Pin"
        meta={
          res.valid && res.pattern ? (
            <Badge
              variant={passesAll ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {passesAll ? 'GD&T + PIN OK' : 'CHECK TOL/SF'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Pattern &amp; Pin Preset</span>
            <NativeSelect
              aria-label="GD&T Pattern and Cross-Pin Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as GdtPinPresetId)}
              className="h-7 text-[11px]"
            >
              {GDT_PIN_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pos Tol Ø (mm)</span>
              <Input
                type="number"
                min="0.02"
                step="0.05"
                value={upperTolMM}
                onChange={(e) =>
                  setUpperTolMM(Math.max(0.02, Number(e.target.value) || 0.2))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Drift Scale ×</span>
              <Input
                type="number"
                min="0.2"
                max="4"
                step="0.2"
                value={driftScale}
                onChange={(e) =>
                  setDriftScale(Math.max(0.2, Number(e.target.value) || 1))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pin Ø (mm)</span>
              <Input
                type="number"
                min="2"
                step="1"
                value={pinDiaMM}
                onChange={(e) =>
                  setPinDiaMM(Math.max(2, Number(e.target.value) || 8))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Torque (N·m)</span>
              <Input
                type="number"
                min="10"
                step="25"
                value={torqueNm}
                onChange={(e) =>
                  setTorqueNm(Math.max(10, Number(e.target.value) || 200))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.pattern && res.crossPin ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Virtual Cond."
                  value={`Ø${res.pattern.upperVirtualCondition.virtualConditionMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Worst Margin"
                  value={`${res.pattern.worstUpperMarginMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="PLTZF / FRTZF"
                  value={`${res.pattern.upperPltzfPasses ? 'PASS' : 'FAIL'} · ${res.pattern.lowerFrtzfPasses === false ? 'FAIL' : 'OK'}`}
                />
                <MetricCard
                  label="Pin Shear SF"
                  value={`${res.crossPin.governingSafetyFactor.toFixed(2)}×`}
                />
                <MetricCard
                  label="Breakaway T"
                  value={`${res.crossPin.breakawayShearTorqueNm.toFixed(0)} N·m`}
                />
                <MetricCard
                  label="Pin Mode"
                  value={res.crossPin.governingMode}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="ASME Y14.5 true position tolerance zones and cross-pin summary"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'GD&T / cross-pin evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

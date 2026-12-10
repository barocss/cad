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
  AISC_LTB_DEFAULTS,
  AISC_LTB_PRESETS,
  evaluateAiscLtbBlockPanel,
  getAiscLtbPreset,
  type AiscLtbPresetId,
} from './aiscLtbBlockShearPanelModel';

export function AiscLtbBlockShearSection() {
  const [presetId, setPresetId] = useState<AiscLtbPresetId>(
    AISC_LTB_DEFAULTS.presetId,
  );
  const [unbracedM, setUnbracedM] = useState<number>(
    AISC_LTB_DEFAULTS.unbracedLengthM,
  );
  const [cb, setCb] = useState<number>(AISC_LTB_DEFAULTS.momentGradientCb);
  const [muKNm, setMuKNm] = useState<number>(
    AISC_LTB_DEFAULTS.appliedMomentKNm,
  );
  const [demandKn, setDemandKn] = useState<number>(
    AISC_LTB_DEFAULTS.factoredDemandKn,
  );

  const selectPreset = (id: AiscLtbPresetId) => {
    const p = getAiscLtbPreset(id);
    setPresetId(p.id);
    setUnbracedM(p.unbracedLengthM);
    setCb(p.momentGradientCb);
    setMuKNm(p.appliedMomentKNm);
    setDemandKn(p.factoredDemandKn);
  };

  const res = useMemo(
    () =>
      evaluateAiscLtbBlockPanel({
        presetId,
        unbracedLengthM: unbracedM,
        momentGradientCb: cb,
        appliedMomentKNm: muKNm,
        factoredDemandKn: demandKn,
      }),
    [presetId, unbracedM, cb, muKNm, demandKn],
  );

  const svgUri = useMemo(
    () =>
      res.ltbCurveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.ltbCurveSvg)}`
        : '',
    [res.ltbCurveSvg],
  );

  const overallPass =
    res.valid &&
    res.ltb !== null &&
    res.blockShear !== null &&
    res.ltb.safetyFactor >= 1.11 &&
    res.blockShear.passes;

  return (
    <div className="flex flex-col gap-2.5" data-aisc-ltb-section="true">
      <InspectorSection
        title="AISC F2 LTB &amp; J4.3 Block Shear"
        meta={
          res.valid && res.ltb && res.blockShear ? (
            <Badge
              variant={overallPass ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {overallPass
                ? `SF ${res.ltb.safetyFactor.toFixed(2)}× · PASS`
                : 'CHECK CAP'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Wide-Flange &amp; Gusset Preset</span>
            <NativeSelect
              aria-label="AISC LTB and Block Shear Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as AiscLtbPresetId)}
              className="h-7 text-[11px]"
            >
              {AISC_LTB_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Unbraced Lb (m)</span>
              <Input
                type="number"
                min="0.5"
                step="0.4"
                value={unbracedM}
                onChange={(e) =>
                  setUnbracedM(Math.max(0.5, Number(e.target.value) || 3))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gradient C_b</span>
              <Input
                type="number"
                min="1"
                max="2.5"
                step="0.1"
                value={cb}
                onChange={(e) => setCb(Math.max(1, Number(e.target.value) || 1))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Moment Mu (kNm)</span>
              <Input
                type="number"
                min="10"
                step="25"
                value={muKNm}
                onChange={(e) =>
                  setMuKNm(Math.max(10, Number(e.target.value) || 200))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Block Pu (kN)</span>
              <Input
                type="number"
                min="10"
                step="25"
                value={demandKn}
                onChange={(e) =>
                  setDemandKn(Math.max(10, Number(e.target.value) || 300))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.ltb && res.blockShear ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Nominal Mn"
                  value={`${(res.ltb.nominalFlexuralStrengthMnNmm / 1e6).toFixed(0)} kN·m`}
                />
                <MetricCard
                  label="Lp / Lr"
                  value={`${(res.ltb.limitingLengthLpMM / 1000).toFixed(2)} / ${(res.ltb.limitingLengthLrMM / 1000).toFixed(2)} m`}
                />
                <MetricCard
                  label="LTB Zone"
                  value={res.ltb.ltbZone}
                />
                <MetricCard
                  label="Block φRn"
                  value={`${res.blockShear.designCapacityLrfdKn.toFixed(0)} kN`}
                />
                <MetricCard
                  label="Block Util"
                  value={`${((res.blockShear.utilizationRatio ?? 0) * 100).toFixed(0)}%`}
                />
                <MetricCard
                  label="Block Mode"
                  value={res.blockShear.governingMode}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="AISC F2 lateral torsional buckling moment capacity curve"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'AISC LTB / block shear analysis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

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
  BOLT_SPLINE_DEFAULTS,
  BOLT_SPLINE_PRESETS,
  evaluateBoltSplinePanel,
  getBoltSplinePreset,
  type BoltSplinePresetId,
} from './boltSplinePanelModel';

export function BoltGroupSplineSection() {
  const [presetId, setPresetId] = useState<BoltSplinePresetId>(
    BOLT_SPLINE_DEFAULTS.presetId,
  );
  const [shearLoadKN, setShearLoadKN] = useState<number>(
    BOLT_SPLINE_DEFAULTS.shearLoadKN,
  );
  const [eccMM, setEccMM] = useState<number>(
    BOLT_SPLINE_DEFAULTS.eccentricityMM,
  );
  const [splineTorqueNm, setSplineTorqueNm] = useState<number>(
    BOLT_SPLINE_DEFAULTS.splineTorqueNm,
  );
  const [splineLengthMM, setSplineLengthMM] = useState<number>(
    BOLT_SPLINE_DEFAULTS.splineLengthMM,
  );

  const selectPreset = (id: BoltSplinePresetId) => {
    const p = getBoltSplinePreset(id);
    setPresetId(p.id);
    setShearLoadKN(Math.abs(p.appliedForceY_N) / 1000);
    setEccMM(p.eccentricityX_MM);
    setSplineTorqueNm(p.splineTorqueNm);
    setSplineLengthMM(p.splineLengthMM);
  };

  const res = useMemo(
    () =>
      evaluateBoltSplinePanel({
        presetId,
        shearLoadKN,
        eccentricityMM: eccMM,
        splineTorqueNm,
        splineLengthMM,
      }),
    [presetId, shearLoadKN, eccMM, splineTorqueNm, splineLengthMM],
  );

  const svgUri = useMemo(
    () =>
      res.diagramSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.diagramSvg)}`
        : '',
    [res.diagramSvg],
  );

  const passesAll =
    res.valid &&
    res.boltGroup !== null &&
    res.spline !== null &&
    res.boltGroup.minShearYieldSafetyFactor >= 1.5 &&
    res.spline.governingSafetyFactor >= 1.5;

  return (
    <div className="flex flex-col gap-2.5" data-bolt-spline-section="true">
      <InspectorSection
        title="Eccentric Bolt Group &amp; DIN 5480 Spline"
        meta={
          res.valid && res.boltGroup && res.spline ? (
            <Badge
              variant={passesAll ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {passesAll
                ? `SF ${Math.min(res.boltGroup.minShearYieldSafetyFactor, res.spline.governingSafetyFactor).toFixed(2)}× · OK`
                : 'CHECK SF'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Bracket &amp; Spline Preset</span>
            <NativeSelect
              aria-label="Bolt Group and Spline Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as BoltSplinePresetId)
              }
              className="h-7 text-[11px]"
            >
              {BOLT_SPLINE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shear Load (kN)</span>
              <Input
                type="number"
                min="1"
                step="4"
                value={shearLoadKN}
                onChange={(e) => setShearLoadKN(Math.max(1, Number(e.target.value) || 20))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Eccentric e (mm)</span>
              <Input
                type="number"
                min="0"
                step="15"
                value={eccMM}
                onChange={(e) => setEccMM(Math.max(0, Number(e.target.value) || 120))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Spline T (N·m)</span>
              <Input
                type="number"
                min="10"
                step="50"
                value={splineTorqueNm}
                onChange={(e) => setSplineTorqueNm(Math.max(10, Number(e.target.value) || 500))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Spline L (mm)</span>
              <Input
                type="number"
                min="10"
                step="5"
                value={splineLengthMM}
                onChange={(e) => setSplineLengthMM(Math.max(10, Number(e.target.value) || 35))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.boltGroup && res.spline ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Critical Bolt"
                  value={`${res.boltGroup.criticalBoltId} · ${(res.boltGroup.maxResultantForceN / 1000).toFixed(1)} kN`}
                />
                <MetricCard
                  label="Bolt Shear SF"
                  value={`${res.boltGroup.minShearYieldSafetyFactor.toFixed(2)}× (${res.boltGroup.maxShearStressMPa.toFixed(0)} MPa)`}
                />
                <MetricCard
                  label="Spline Pitch Ø"
                  value={`${res.spline.pitchDiameterMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Spline SF"
                  value={`${res.spline.governingSafetyFactor.toFixed(2)}×`}
                />
                <MetricCard
                  label="Flank Bearing"
                  value={`${res.spline.flankBearingPressureMPa.toFixed(1)} MPa`}
                />
                <MetricCard
                  label="Gov. Mode"
                  value={res.spline.governingMode}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Eccentric bolt group shear vectors and DIN 5480 involute spline summary"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Bolt group / spline evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

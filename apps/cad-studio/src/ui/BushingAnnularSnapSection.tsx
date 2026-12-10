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
  BUSHING_ANNULAR_DEFAULTS,
  BUSHING_ANNULAR_PRESETS,
  evaluateBushingAnnularPanel,
  getBushingAnnularPreset,
  type BushingAnnularPresetId,
} from './bushingAnnularPanelModel';

export function BushingAnnularSnapSection() {
  const [presetId, setPresetId] = useState<BushingAnnularPresetId>(
    BUSHING_ANNULAR_DEFAULTS.presetId,
  );
  const [shoreA, setShoreA] = useState<number>(BUSHING_ANNULAR_DEFAULTS.shoreA);
  const [outerRadiusMm, setOuterRadiusMm] = useState<number>(
    BUSHING_ANNULAR_DEFAULTS.outerRadiusMm,
  );
  const [undercutMM, setUndercutMM] = useState<number>(
    BUSHING_ANNULAR_DEFAULTS.radialUndercutMM,
  );
  const [leadInDeg, setLeadInDeg] = useState<number>(
    BUSHING_ANNULAR_DEFAULTS.leadInAngleDeg,
  );

  const selectPreset = (id: BushingAnnularPresetId) => {
    const p = getBushingAnnularPreset(id);
    setPresetId(p.id);
    setShoreA(p.shoreA);
    setOuterRadiusMm(p.outerRadiusMm);
    setUndercutMM(p.radialUndercutMM);
    setLeadInDeg(p.leadInAngleDeg);
  };

  const res = useMemo(
    () =>
      evaluateBushingAnnularPanel({
        presetId,
        shoreA,
        outerRadiusMm,
        radialUndercutMM: undercutMM,
        leadInAngleDeg: leadInDeg,
      }),
    [presetId, shoreA, outerRadiusMm, undercutMM, leadInDeg],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-bushing-annular-section="true"
    >
      <InspectorSection
        title="Rubber Bushing &amp; Annular Snap-Fit"
        meta={
          res.valid && res.annularSnap ? (
            <Badge
              variant={
                res.annularSnap.passesStrainCheck ? 'secondary' : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              {res.annularSnap.passesStrainCheck
                ? `SNAP SF ${res.annularSnap.strainSafetyFactor.toFixed(2)}×`
                : 'OVERSTRAIN'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Bushing &amp; Snap Preset</span>
            <NativeSelect
              aria-label="Rubber Bushing and Annular Snap Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as BushingAnnularPresetId)
              }
              className="h-7 text-[11px]"
            >
              {BUSHING_ANNULAR_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shore A</span>
              <Input
                type="number"
                min="30"
                max="85"
                step="5"
                value={shoreA}
                onChange={(e) => setShoreA(Math.max(30, Number(e.target.value) || 60))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Outer r_o (mm)</span>
              <Input
                type="number"
                min="12"
                step="2"
                value={outerRadiusMm}
                onChange={(e) => setOuterRadiusMm(Math.max(12, Number(e.target.value) || 22))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Undercut y (mm)</span>
              <Input
                type="number"
                min="0.1"
                step="0.05"
                value={undercutMM}
                onChange={(e) => setUndercutMM(Math.max(0.1, Number(e.target.value) || 0.4))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Lead α (°)</span>
              <Input
                type="number"
                min="15"
                max="60"
                step="5"
                value={leadInDeg}
                onChange={(e) => setLeadInDeg(Math.max(15, Number(e.target.value) || 30))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.moduli && res.bushing && res.annularSnap ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Moduli E / G"
                  value={`${res.moduli.youngsModulusMpa.toFixed(1)} / ${res.moduli.shearModulusMpa.toFixed(2)} MPa`}
                />
                <MetricCard
                  label="Radial k_r"
                  value={`${res.bushing.radialStiffnessNPerMm.toFixed(0)} N/mm`}
                />
                <MetricCard
                  label="Axial k_a"
                  value={`${res.bushing.axialStiffnessNPerMm.toFixed(0)} N/mm`}
                />
                <MetricCard
                  label="Torsion k_θ"
                  value={`${res.bushing.torsionalStiffnessNmPerDeg.toFixed(2)} Nm/°`}
                />
                <MetricCard
                  label="Snap Insert"
                  value={`${res.annularSnap.matingInsertionForceN.toFixed(0)} N`}
                />
                <MetricCard
                  label="Snap Pull-Off"
                  value={
                    Number.isFinite(res.annularSnap.retentionPullOffForceN)
                      ? `${res.annularSnap.retentionPullOffForceN.toFixed(0)} N`
                      : 'PERM LOCK'
                  }
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Coaxial rubber bushing stiffness and annular snap-fit schematic"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Bushing / annular snap-fit evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

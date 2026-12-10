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
  evaluateThinWallTorsionPanel,
  getThinWallPreset,
  THIN_WALL_DEFAULTS,
  THIN_WALL_PRESETS,
  type ThinWallPresetId,
} from './thinWallTorsionPanelModel';

export function ThinWallTorsionSection() {
  const [presetId, setPresetId] = useState<ThinWallPresetId>(
    THIN_WALL_DEFAULTS.presetId,
  );
  const [torqueKNm, setTorqueKNm] = useState<number>(
    THIN_WALL_DEFAULTS.torqueKNm,
  );
  const [wallThickMM, setWallThickMM] = useState<number>(
    THIN_WALL_DEFAULTS.wallThicknessMM,
  );
  const [webHeightMM, setWebHeightMM] = useState<number>(
    THIN_WALL_DEFAULTS.webHeightMM,
  );
  const [lengthMM, setLengthMM] = useState<number>(THIN_WALL_DEFAULTS.lengthMM);

  const selectPreset = (id: ThinWallPresetId) => {
    const p = getThinWallPreset(id);
    setPresetId(p.id);
    setTorqueKNm(p.torqueKNm);
    setWallThickMM(p.wallThicknessMM);
    setWebHeightMM(p.webHeightMM);
    setLengthMM(p.lengthMM);
  };

  const res = useMemo(
    () =>
      evaluateThinWallTorsionPanel({
        presetId,
        torqueKNm,
        wallThicknessMM: wallThickMM,
        webHeightMM,
        lengthMM,
      }),
    [presetId, torqueKNm, wallThickMM, webHeightMM, lengthMM],
  );

  const svgUri = useMemo(
    () =>
      res.sectionSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.sectionSvg)}`
        : '',
    [res.sectionSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-thinwall-torsion-section="true">
      <InspectorSection
        title="Thin-Wall Shear Center &amp; Multi-Cell J"
        meta={
          res.valid && res.multiCell ? (
            <Badge
              variant={
                res.multiCell.shearSafetyFactor >= 1.5
                  ? 'secondary'
                  : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              SF {res.multiCell.shearSafetyFactor.toFixed(2)}× ·{' '}
              {(res.multiCell.totalTwistDeg ?? 0).toFixed(2)}°
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Thin-Walled Section Preset</span>
            <NativeSelect
              aria-label="Thin-Walled Section Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as ThinWallPresetId)
              }
              className="h-7 text-[11px]"
            >
              {THIN_WALL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Torque (kN·m)</span>
              <Input
                type="number"
                min="0.5"
                step="2"
                value={torqueKNm}
                onChange={(e) =>
                  setTorqueKNm(Math.max(0.5, Number(e.target.value) || 10))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Wall t (mm)</span>
              <Input
                type="number"
                min="0.8"
                step="0.5"
                value={wallThickMM}
                onChange={(e) =>
                  setWallThickMM(Math.max(0.8, Number(e.target.value) || 3))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Web h (mm)</span>
              <Input
                type="number"
                min="40"
                step="10"
                value={webHeightMM}
                onChange={(e) =>
                  setWebHeightMM(Math.max(40, Number(e.target.value) || 140))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Length (mm)</span>
              <Input
                type="number"
                min="200"
                step="200"
                value={lengthMM}
                onChange={(e) =>
                  setLengthMM(Math.max(200, Number(e.target.value) || 2000))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.openSection && res.multiCell ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Multi-Cell J_eff"
                  value={`${(res.multiCell.effectiveTorsionalConstantJMM4 / 1e6).toFixed(2)}e6 mm⁴`}
                />
                <MetricCard
                  label="Total Twist"
                  value={`${(res.multiCell.totalTwistDeg ?? 0).toFixed(2)}°`}
                />
                <MetricCard
                  label="Peak Shear τ"
                  value={`${res.multiCell.maxShearStressMPa.toFixed(1)} MPa`}
                />
                <MetricCard
                  label="Gov. Wall"
                  value={res.multiCell.governingWallId}
                />
                <MetricCard
                  label="Shear Center e"
                  value={`${res.openSection.shearCenterOffsetMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Open Section J"
                  value={`${(res.openSection.openTorsionalConstantJMM4 / 1e3).toFixed(1)}e3 mm⁴`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Multi-cell Bredt torsion shear flow and open section shear center schematic"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Thin-walled torsion analysis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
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
  CAM_FOLLOWER_OPTIONS,
  CAM_LAW_OPTIONS,
  CAM_PRESETS,
  buildDiscCamStudioDoc,
  evaluateCamKinematicsPanel,
  getCamPreset,
  type UsableCamLaw,
} from './camKinematicsPanelModel';

export interface CamKinematicsSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function CamKinematicsSection({ onCommit }: CamKinematicsSectionProps) {
  const init = CAM_PRESETS[0];
  const [presetId, setPresetId] = useState<string>(init.id);
  const [follower, setFollower] = useState<'roller' | 'flat'>(init.input.follower);
  const [law, setLaw] = useState<UsableCamLaw>(init.input.law);
  const [baseRadiusMM, setBaseRadiusMM] = useState<number>(init.input.baseRadiusMM);
  const [liftMM, setLiftMM] = useState<number>(init.input.liftMM);
  const [riseAngleDeg, setRiseAngleDeg] = useState<number>(init.input.riseAngleDeg);
  const [thicknessMM, setThicknessMM] = useState<number>(init.input.thicknessMM);

  const selectPreset = (id: string) => {
    const p = getCamPreset(id);
    setPresetId(p.id);
    setFollower(p.input.follower);
    setLaw(p.input.law);
    setBaseRadiusMM(p.input.baseRadiusMM);
    setLiftMM(p.input.liftMM);
    setRiseAngleDeg(p.input.riseAngleDeg);
    setThicknessMM(p.input.thicknessMM);
  };

  const camInput = useMemo(() => {
    const base = getCamPreset(presetId).input;
    return {
      ...base,
      follower,
      law,
      baseRadiusMM,
      liftMM,
      riseAngleDeg,
      returnAngleDeg: riseAngleDeg,
      thicknessMM,
    };
  }, [presetId, follower, law, baseRadiusMM, liftMM, riseAngleDeg, thicknessMM]);

  const evalRes = useMemo(() => {
    try {
      return evaluateCamKinematicsPanel(camInput);
    } catch {
      return null;
    }
  }, [camInput]);

  const svgUri = useMemo(
    () =>
      evalRes
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evalRes.motionSvg)}`
        : '',
    [evalRes],
  );

  return (
    <div className="flex flex-col gap-2.5" data-cam-kinematics-section="true">
      <InspectorSection
        title="Disc Cam Profile &amp; Kinematics (cam@0)"
        meta={
          evalRes && (
            <Badge
              variant={evalRes.pressureAngleSafe ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {evalRes.pressureAngleSafe
                ? `φ ${evalRes.report.pressureAngle.max.toFixed(1)}° · OK`
                : `φ ${evalRes.report.pressureAngle.max.toFixed(1)}° HIGH`}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Cam Program Preset
            <NativeSelect
              aria-label="Cam Program Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value)}
              className="h-6 w-full text-[11px]"
            >
              {CAM_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Motion Law
              <NativeSelect
                aria-label="Cam Motion Law"
                value={law}
                onChange={e => setLaw(e.target.value as UsableCamLaw)}
                className="h-6 w-full text-[11px]"
              >
                {CAM_LAW_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Follower
              <NativeSelect
                aria-label="Cam Follower Type"
                value={follower}
                onChange={e => setFollower(e.target.value as 'roller' | 'flat')}
                className="h-6 w-full text-[11px]"
              >
                {CAM_FOLLOWER_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Base R_b (mm)
              <Input
                type="number"
                min="18"
                max="100"
                step="2"
                value={baseRadiusMM}
                onChange={e => setBaseRadiusMM(Math.max(18, Number(e.target.value) || 34))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Lift h (mm)
              <Input
                type="number"
                min="2"
                max="50"
                step="2"
                value={liftMM}
                onChange={e => setLiftMM(Math.max(2, Number(e.target.value) || 18))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Rise β (°)
              <Input
                type="number"
                min="50"
                max="150"
                step="5"
                value={riseAngleDeg}
                onChange={e => setRiseAngleDeg(Math.max(50, Number(e.target.value) || 100))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Width t (mm)
              <Input
                type="number"
                min="4"
                max="50"
                step="2"
                value={thicknessMM}
                onChange={e => setThicknessMM(Math.max(4, Number(e.target.value) || 14))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes}
            onClick={() => onCommit(buildDiscCamStudioDoc(camInput), true)}
          >
            Build 3D Disc Cam in Viewport
          </Button>
        </div>

        {evalRes && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={svgUri}
                alt="Disc cam follower displacement and velocity diagram"
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Peak Vel / Accel"
                value={`${evalRes.peakVelocityMmPerRad.toFixed(1)} mm/r · ${evalRes.peakAccelMmPerRad2.toFixed(1)}`}
                wide
              />
              <MetricCard
                label="Max Pressure φ"
                value={`${evalRes.report.pressureAngle.max.toFixed(1)}° @ ${evalRes.report.pressureAngle.at.toFixed(0)}°`}
              />
              <MetricCard
                label="Min Curvature ρ"
                value={`${evalRes.report.curvature.leastProfileRadius.toFixed(1)} mm`}
              />
              <MetricCard
                label="Profile Fit Dev"
                value={`${(evalRes.report.profileDeviation * 1000).toFixed(2)} µm`}
              />
              <MetricCard
                label="NURBS Spans"
                value={`${evalRes.report.profilePieces} pcs`}
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>
    </div>
  );
}

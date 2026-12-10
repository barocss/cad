import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  SPACE_FRAME_MATERIAL_OPTIONS,
  SPACE_FRAME_PRESET_OPTIONS,
  SPACE_FRAME_PROFILE_OPTIONS,
  buildSpaceFrameWireframeSvg,
  evaluateSpaceFrameDsm,
  formatSpaceFrameSf,
  getSpaceFramePreset,
  type SpaceFrameMaterialId,
  type SpaceFramePresetId,
  type SpaceFrameProfileKind,
} from './spaceFrameDsmPanelModel';

export interface SpaceFrameDsmLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function SpaceFrameDsmLabPanel(_props: SpaceFrameDsmLabPanelProps) {
  const initialPreset = SPACE_FRAME_PRESET_OPTIONS[0];
  const [presetId, setPresetId] = useState<SpaceFramePresetId>(initialPreset.id);
  const [profileKind, setProfileKind] = useState<SpaceFrameProfileKind>(initialPreset.defaultProfile);
  const [sectionWidthMM, setSectionWidthMM] = useState<number>(initialPreset.defaultWidthMM);
  const [sectionHeightMM, setSectionHeightMM] = useState<number>(initialPreset.defaultDepthMM);
  const [wallThicknessMM, setWallThicknessMM] = useState<number>(initialPreset.defaultWallMM);
  const [materialId, setMaterialId] = useState<SpaceFrameMaterialId>('steel-a36');
  const [spanMM, setSpanMM] = useState<number>(initialPreset.defaultSpanMM);
  const [heightMM, setHeightMM] = useState<number>(initialPreset.defaultHeightMM);
  const [verticalLoadN, setVerticalLoadN] = useState<number>(initialPreset.defaultVerticalLoadN);
  const [lateralLoadN, setLateralLoadN] = useState<number>(initialPreset.defaultLateralLoadN);
  const [includeGravity, setIncludeGravity] = useState<boolean>(true);

  const applyPreset = (nextId: SpaceFramePresetId) => {
    const p = getSpaceFramePreset(nextId);
    setPresetId(p.id);
    setProfileKind(p.defaultProfile);
    setSectionWidthMM(p.defaultWidthMM);
    setSectionHeightMM(p.defaultDepthMM);
    setWallThicknessMM(p.defaultWallMM);
    setSpanMM(p.defaultSpanMM);
    setHeightMM(p.defaultHeightMM);
    setVerticalLoadN(p.defaultVerticalLoadN);
    setLateralLoadN(p.defaultLateralLoadN);
  };

  const activePreset = getSpaceFramePreset(presetId);

  const evalResult = useMemo(() => {
    try {
      return evaluateSpaceFrameDsm({
        presetId,
        profileKind,
        sectionWidthMM,
        sectionHeightMM,
        wallThicknessMM,
        materialId,
        spanMM,
        heightMM,
        verticalLoadN,
        lateralLoadN,
        includeGravity,
      });
    } catch {
      return null;
    }
  }, [
    presetId,
    profileKind,
    sectionWidthMM,
    sectionHeightMM,
    wallThicknessMM,
    materialId,
    spanMM,
    heightMM,
    verticalLoadN,
    lateralLoadN,
    includeGravity,
  ]);

  const wireframe = useMemo(() => {
    if (!evalResult) return null;
    return buildSpaceFrameWireframeSvg(
      evalResult.inputSpec,
      evalResult.solution,
      evalResult.material.yieldStrengthMPa ?? 250,
    );
  }, [evalResult]);

  return (
    <div className="flex flex-col gap-3" data-space-frame-dsm-lab="true">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="text-[11px] font-semibold tracking-wide text-[var(--ink)]">
            3D Space Frame (6-DOF DSM)
          </div>
          <div className="text-[10px] text-[var(--muted)]">{activePreset.subtitle}</div>
        </div>
        {evalResult && (
          <Badge
            variant={
              evalResult.status === 'pass'
                ? 'secondary'
                : evalResult.status === 'marginal'
                  ? 'warn'
                  : 'destructive'
            }
            data-space-frame-status={evalResult.status}
          >
            {evalResult.status === 'pass'
              ? 'FRAME PASS'
              : evalResult.status === 'marginal'
                ? 'MARGINAL SF'
                : 'OVERSTRESSED'}
          </Badge>
        )}
      </div>

      <InspectorSection title="Frame Topology & Cross-Section">
        <div className="grid grid-cols-1 gap-2">
          <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
            Structural Preset
            <NativeSelect
              aria-label="Structural Preset"
              value={presetId}
              onChange={e => applyPreset(e.target.value as SpaceFramePresetId)}
            >
              {SPACE_FRAME_PRESET_OPTIONS.map(opt => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Profile Section
              <NativeSelect
                aria-label="Profile Section"
                value={profileKind}
                onChange={e => setProfileKind(e.target.value as SpaceFrameProfileKind)}
              >
                {SPACE_FRAME_PROFILE_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Alloy Material
              <NativeSelect
                aria-label="Alloy Material"
                value={materialId}
                onChange={e => setMaterialId(e.target.value as SpaceFrameMaterialId)}
              >
                {SPACE_FRAME_MATERIAL_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              {profileKind === 'hollow-tube' ? 'OD (mm)' : 'Width (mm)'}
              <Input
                type="number"
                min={10}
                max={400}
                step={5}
                value={sectionWidthMM}
                onChange={e => setSectionWidthMM(Number(e.target.value) || 10)}
              />
            </label>
            {profileKind !== 'hollow-tube' && (
              <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
                Height (mm)
                <Input
                  type="number"
                  min={10}
                  max={400}
                  step={5}
                  value={sectionHeightMM}
                  onChange={e => setSectionHeightMM(Number(e.target.value) || 10)}
                />
              </label>
            )}
            {profileKind !== 'rectangle' && (
              <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
                Wall t (mm)
                <Input
                  type="number"
                  min={1}
                  max={40}
                  step={0.5}
                  value={wallThicknessMM}
                  onChange={e => setWallThicknessMM(Number(e.target.value) || 1)}
                />
              </label>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Span L (mm)
              <Input
                type="number"
                min={200}
                max={8000}
                step={100}
                value={spanMM}
                onChange={e => setSpanMM(Number(e.target.value) || 200)}
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Height H (mm)
              <Input
                type="number"
                min={150}
                max={5000}
                step={50}
                value={heightMM}
                onChange={e => setHeightMM(Number(e.target.value) || 150)}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Vertical Load (N)
              <Input
                type="number"
                min={0}
                max={500000}
                step={500}
                value={verticalLoadN}
                onChange={e => setVerticalLoadN(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-[var(--muted)]">
              Lateral Load (N)
              <Input
                type="number"
                min={-100000}
                max={100000}
                step={250}
                value={lateralLoadN}
                onChange={e => setLateralLoadN(Number(e.target.value) || 0)}
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[10px] text-[var(--muted)]">
              Self-Weight Gravity (-9.81 m/s² Z)
            </span>
            <Button
              type="button"
              size="xs"
              variant={includeGravity ? 'secondary' : 'outline'}
              onClick={() => setIncludeGravity(v => !v)}
            >
              {includeGravity ? 'Gravity ON' : 'Gravity OFF'}
            </Button>
          </div>
        </div>
      </InspectorSection>

      {evalResult && wireframe && (
        <>
          <InspectorSection title="Deformed Isometric Wireframe">
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
              <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
                <span>Undeformed (dashed) vs Deflected (Cobalt)</span>
                <span className="font-mono text-[var(--ink)]">
                  {wireframe.scaleFactor.toFixed(0)}× disp
                </span>
              </div>
              <svg
                viewBox={`0 0 ${wireframe.width} ${wireframe.height}`}
                className="h-[148px] w-full"
                role="img"
                aria-label="3D Space Frame deformed wireframe"
              >
                {wireframe.lines.map(l => (
                  <line
                    key={`undef-${l.id}`}
                    x1={l.x1}
                    y1={l.y1}
                    x2={l.x2}
                    y2={l.y2}
                    stroke="var(--muted)"
                    strokeOpacity={0.35}
                    strokeWidth={1.2}
                    strokeDasharray="3 3"
                  />
                ))}
                {wireframe.lines.map(l => {
                  const stroke =
                    l.stressRatio >= 1.0
                      ? '#ef4444'
                      : l.stressRatio >= 0.67
                        ? '#f59e0b'
                        : 'var(--accent)';
                  return (
                    <line
                      key={`def-${l.id}`}
                      x1={l.dx1}
                      y1={l.dy1}
                      x2={l.dx2}
                      y2={l.dy2}
                      stroke={stroke}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                    />
                  );
                })}
                {wireframe.supports.map(s => (
                  <polygon
                    key={`sup-${s.id}`}
                    points={`${s.x},${s.y} ${s.x - 4.5},${s.y + 7} ${s.x + 4.5},${s.y + 7}`}
                    fill="var(--ink)"
                    fillOpacity={0.7}
                  />
                ))}
              </svg>
            </div>
          </InspectorSection>

          <InspectorSection title="Direct Stiffness Results">
            <MetricGrid>
              <MetricCard
                label="Max Deflection"
                value={`${evalResult.solution.maxDisplacementMM.toFixed(3)} mm`}
              />
              <MetricCard
                label="Peak von Mises"
                value={`${evalResult.solution.maxVonMisesMPa.toFixed(1)} MPa`}
              />
              <MetricCard
                label="Yield Safety Factor"
                value={formatSpaceFrameSf(evalResult.solution.minYieldSafetyFactor)}
              />
              <MetricCard
                label="Euler Buckling SF"
                value={formatSpaceFrameSf(evalResult.solution.minBucklingSafetyFactor)}
              />
              <MetricCard
                label="Frame Mass"
                value={`${evalResult.solution.totalMassKg.toFixed(2)} kg`}
              />
              <MetricCard
                label="Strain Energy"
                value={`${evalResult.solution.strainEnergyJ.toFixed(2)} J`}
              />
            </MetricGrid>
          </InspectorSection>

          <InspectorSection title={`Member Forces & Buckling (${evalResult.solution.members.length})`}>
            <div className="flex flex-col gap-1.5">
              {evalResult.solution.members.slice(0, 6).map(m => {
                const axialLabel =
                  Math.abs(m.axialForceN) < 1
                    ? '0 N'
                    : m.axialForceN > 0
                      ? `+${(m.axialForceN / 1000).toFixed(2)} kN T`
                      : `${(m.axialForceN / 1000).toFixed(2)} kN C`;
                return (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                  >
                    <div className="flex flex-col">
                      <span className="font-mono font-semibold text-[var(--ink)]">{m.id}</span>
                      <span className="text-[var(--muted)]">
                        {axialLabel} · Buckling {formatSpaceFrameSf(m.bucklingSafetyFactor)}
                      </span>
                    </div>
                    <div className="flex flex-col items-end font-mono">
                      <span className="text-[var(--ink)]">{m.maxVonMisesMPa.toFixed(1)} MPa</span>
                      <span className="text-[var(--muted)]">
                        SF {formatSpaceFrameSf(m.yieldSafetyFactor)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </InspectorSection>
        </>
      )}
    </div>
  );
}

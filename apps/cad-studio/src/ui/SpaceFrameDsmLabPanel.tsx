import { useMemo, useState } from 'react';
import type { AwsWeldElectrodeId } from '@barocss/cad-cae/mechanical';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  WELD_ELECTRODE_OPTIONS,
  WELD_PATTERN_OPTIONS,
  buildWeldHotspotSvgModel,
  runAwsWeldGroupCalculation,
  type WeldPatternKind,
} from './awsWeldGroupPanelModel';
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

type FrameLabTab = 'space-frame' | 'aws-weld';

export function SpaceFrameDsmLabPanel(_props: SpaceFrameDsmLabPanelProps) {
  const [tab, setTab] = useState<FrameLabTab>('space-frame');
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

  // AWS D1.1 Fillet Weld Group inputs
  const [weldPattern, setWeldPattern] = useState<WeldPatternKind>('c-channel');
  const [weldElectrode, setWeldElectrode] = useState<AwsWeldElectrodeId>('E70XX');
  const [weldWidthMM, setWeldWidthMM] = useState<number>(80);
  const [weldHeightMM, setWeldHeightMM] = useState<number>(120);
  const [weldLegMM, setWeldLegMM] = useState<number>(8);
  const [weldLoadN, setWeldLoadN] = useState<number>(28_000);
  const [weldEccXMM, setWeldEccXMM] = useState<number>(180);
  const [weldArmZMM, setWeldArmZMM] = useState<number>(40);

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

  const weldResult = useMemo(() => {
    try {
      return runAwsWeldGroupCalculation({
        pattern: weldPattern,
        electrode: weldElectrode,
        widthMM: weldWidthMM,
        heightMM: weldHeightMM,
        legSizeMM: weldLegMM,
        shearLoadFyN: weldLoadN,
        eccentricityXMM: weldEccXMM,
        outOfPlaneArmZMM: weldArmZMM,
      });
    } catch {
      return null;
    }
  }, [
    weldPattern,
    weldElectrode,
    weldWidthMM,
    weldHeightMM,
    weldLegMM,
    weldLoadN,
    weldEccXMM,
    weldArmZMM,
  ]);

  const weldDiagram = useMemo(() => {
    if (!weldResult) return null;
    return buildWeldHotspotSvgModel(weldResult, weldEccXMM);
  }, [weldResult, weldEccXMM]);

  return (
    <div className="flex flex-col gap-3" data-space-frame-dsm-lab="true">
      <DockTabs>
        <DockTab
          active={tab === 'space-frame'}
          onClick={() => setTab('space-frame')}
          cadTabId="frame-dsm"
        >
          3D Space Frame
        </DockTab>
        <DockTab
          active={tab === 'aws-weld'}
          onClick={() => setTab('aws-weld')}
          cadTabId="frame-aws-weld"
        >
          AWS D1.1 Weld
        </DockTab>
      </DockTabs>

      {tab === 'space-frame' ? (
        <>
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

          <div className="grid grid-cols-1 gap-2">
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
        </>
      ) : (
        <div className="flex flex-col gap-2.5" data-aws-weld-group-panel="true">
          <InspectorSection title="AWS D1.1 Fillet Weld Group">
            <div className="grid grid-cols-1 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Weld Seam Pattern</span>
                <NativeSelect
                  value={weldPattern}
                  onChange={e => setWeldPattern(e.target.value as WeldPatternKind)}
                  className="h-7 text-[11px]"
                >
                  {WELD_PATTERN_OPTIONS.map(opt => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>AWS Electrode Grade</span>
                <NativeSelect
                  value={weldElectrode}
                  onChange={e => setWeldElectrode(e.target.value as AwsWeldElectrodeId)}
                  className="h-7 text-[11px]"
                >
                  {WELD_ELECTRODE_OPTIONS.map(opt => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Width b (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="10"
                  value={weldWidthMM}
                  onChange={e => setWeldWidthMM(Math.max(20, Number(e.target.value) || 60))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Height d (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="10"
                  value={weldHeightMM}
                  onChange={e => setWeldHeightMM(Math.max(20, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Leg h (mm)</span>
                <Input
                  type="number"
                  min="3"
                  max="25"
                  step="1"
                  value={weldLegMM}
                  onChange={e => setWeldLegMM(Math.max(3, Number(e.target.value) || 6))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load Fy (N)</span>
                <Input
                  type="number"
                  min="500"
                  step="2000"
                  value={weldLoadN}
                  onChange={e => setWeldLoadN(Math.max(500, Number(e.target.value) || 10_000))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ecc. e_x (mm)</span>
                <Input
                  type="number"
                  min="0"
                  step="20"
                  value={weldEccXMM}
                  onChange={e => setWeldEccXMM(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Arm e_z (mm)</span>
                <Input
                  type="number"
                  min="0"
                  step="10"
                  value={weldArmZMM}
                  onChange={e => setWeldArmZMM(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {weldResult && weldDiagram && (
            <>
              <InspectorSection title="Weld Group Hotspot Map">
                <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
                    <span>Seams (Cobalt) · Critical Hotspot (Red)</span>
                    <span className="font-mono text-[var(--ink)]">{weldResult.criticalSegmentId}</span>
                  </div>
                  <svg
                    viewBox={`0 0 ${weldDiagram.width} ${weldDiagram.height}`}
                    className="h-[128px] w-full"
                    role="img"
                    aria-label="AWS D1.1 fillet weld hotspot diagram"
                  >
                    <line
                      x1={weldDiagram.centroidX}
                      y1={weldDiagram.centroidY}
                      x2={weldDiagram.loadX}
                      y2={weldDiagram.loadY}
                      stroke="var(--muted)"
                      strokeDasharray="3 2"
                      strokeOpacity={0.5}
                      strokeWidth={1.1}
                    />
                    {weldDiagram.segments.map(s => (
                      <line
                        key={s.id}
                        x1={s.x1}
                        y1={s.y1}
                        x2={s.x2}
                        y2={s.y2}
                        stroke={s.critical ? '#ef4444' : 'var(--accent)'}
                        strokeWidth={s.critical ? 3.2 : 2.2}
                        strokeLinecap="round"
                      />
                    ))}
                    <circle cx={weldDiagram.centroidX} cy={weldDiagram.centroidY} r={3} fill="var(--ink)" fillOpacity={0.7} />
                    <circle cx={weldDiagram.hotX} cy={weldDiagram.hotY} r={4.2} fill="#ef4444" />
                    <circle cx={weldDiagram.loadX} cy={weldDiagram.loadY} r={3} fill="#34d399" />
                  </svg>
                </div>
              </InspectorSection>

              <InspectorSection
                title="Throat Stress &amp; Minimum Leg Size"
                meta={
                  <Badge
                    variant={weldResult.passesAwsCheck ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {weldResult.passesAwsCheck
                      ? `AWS PASS (${weldResult.awsSafetyFactor.toFixed(2)}×)`
                      : 'UNDERSIZED'}
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="Peak Throat τ"
                    value={`${weldResult.maxThroatStressMPa.toFixed(1)} MPa`}
                  />
                  <MetricCard
                    label="AWS Allow τ_all"
                    value={`${weldResult.awsAllowableShearMPa.toFixed(1)} MPa`}
                  />
                  <MetricCard
                    label="Min Required Leg h"
                    value={`${weldResult.requiredMinLegSizeMM.toFixed(2)} mm`}
                  />
                  <MetricCard
                    label="Effective Throat te"
                    value={`${weldResult.effectiveThroatMM.toFixed(2)} mm`}
                  />
                  <MetricCard
                    label="Peak Flow / Weld L"
                    value={`${weldResult.maxForceFlowNPerMM.toFixed(0)} N/mm · ${weldResult.section.totalWeldLengthMM.toFixed(0)} mm`}
                    wide
                  />
                </MetricGrid>
              </InspectorSection>
            </>
          )}
        </div>
      )}
    </div>
  );
}

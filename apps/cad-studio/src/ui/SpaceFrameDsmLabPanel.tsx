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
import {
  BASE_PLATE_PRESETS,
  COLUMN_BUCKLING_PRESETS,
  END_CONDITION_K_OPTIONS,
  runAiscBasePlateCalc,
  runEccentricColumnSecantCalc,
} from './spaceFrameBucklingAiscModel';
import { FrameSection3dSection } from './FrameSection3dSection';
import { FrameCatalogBracketSection } from './FrameCatalogBracketSection';

export interface SpaceFrameDsmLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type FrameLabTab = 'space-frame' | 'aws-weld' | 'buckling-aisc' | 'section-3d';

export function SpaceFrameDsmLabPanel({ onCommit }: SpaceFrameDsmLabPanelProps) {
  const [tab, setTab] = useState<FrameLabTab>('space-frame');
  const [secSubMode, setSecSubMode] = useState<'member-3d' | 'catalog-bracket'>('member-3d');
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

  // Eccentric Column Secant Buckling & AISC 360-22 Column Base-Plate inputs
  const initCol = COLUMN_BUCKLING_PRESETS[0];
  const [colPresetId, setColPresetId] = useState<string>(initCol.id);
  const [colOuterMM, setColOuterMM] = useState<number>(initCol.boxOuterMM);
  const [colWallMM, setColWallMM] = useState<number>(initCol.boxWallMM);
  const [colLenMM, setColLenMM] = useState<number>(initCol.lengthMM);
  const [colK, setColK] = useState<number>(initCol.endConditionK);
  const [colEccMM, setColEccMM] = useState<number>(initCol.eccentricityMM);
  const [colLoadKn, setColLoadKn] = useState<number>(initCol.axialLoadKn);
  const [colE, setColE] = useState<number>(initCol.elasticModulusMPa);
  const [colSy, setColSy] = useState<number>(initCol.yieldStrengthMPa);

  const initBp = BASE_PLATE_PRESETS[0];
  const [bpPresetId, setBpPresetId] = useState<string>(initBp.id);
  const [bpLoadKn, setBpLoadKn] = useState<number>(initBp.factoredAxialLoadKn);
  const [bpNMm, setBpNMm] = useState<number>(initBp.plateLengthNMm);
  const [bpBMm, setBpBMm] = useState<number>(initBp.plateWidthBMm);
  const [bpThickMm, setBpThickMm] = useState<number>(initBp.providedPlateThicknessMm);
  const [bpColD, setBpColD] = useState<number>(initBp.columnDepthMm);
  const [bpColBf, setBpColBf] = useState<number>(initBp.columnFlangeWidthMm);
  const [bpFy, setBpFy] = useState<number>(initBp.plateFyMpa);
  const [bpFc, setBpFc] = useState<number>(initBp.concreteFcMpa);
  const [bpPedFactor, setBpPedFactor] = useState<number>(initBp.pedestalAreaFactor);

  const applyColPreset = (id: string) => {
    setColPresetId(id);
    const p = COLUMN_BUCKLING_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setColOuterMM(p.boxOuterMM);
    setColWallMM(p.boxWallMM);
    setColLenMM(p.lengthMM);
    setColK(p.endConditionK);
    setColEccMM(p.eccentricityMM);
    setColLoadKn(p.axialLoadKn);
    setColE(p.elasticModulusMPa);
    setColSy(p.yieldStrengthMPa);
  };

  const applyBpPreset = (id: string) => {
    setBpPresetId(id);
    const p = BASE_PLATE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setBpLoadKn(p.factoredAxialLoadKn);
    setBpNMm(p.plateLengthNMm);
    setBpBMm(p.plateWidthBMm);
    setBpThickMm(p.providedPlateThicknessMm);
    setBpColD(p.columnDepthMm);
    setBpColBf(p.columnFlangeWidthMm);
    setBpFy(p.plateFyMpa);
    setBpFc(p.concreteFcMpa);
    setBpPedFactor(p.pedestalAreaFactor);
  };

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

  const colRes = useMemo(() => {
    try {
      return runEccentricColumnSecantCalc({
        boxOuterMM: colOuterMM,
        boxWallMM: colWallMM,
        lengthMM: colLenMM,
        endConditionK: colK,
        eccentricityMM: colEccMM,
        axialLoadKn: colLoadKn,
        elasticModulusMPa: colE,
        yieldStrengthMPa: colSy,
      });
    } catch {
      return null;
    }
  }, [colOuterMM, colWallMM, colLenMM, colK, colEccMM, colLoadKn, colE, colSy]);

  const bpRes = useMemo(() => {
    try {
      return runAiscBasePlateCalc({
        factoredAxialLoadKn: bpLoadKn,
        plateLengthNMm: bpNMm,
        plateWidthBMm: bpBMm,
        providedPlateThicknessMm: bpThickMm,
        columnDepthMm: bpColD,
        columnFlangeWidthMm: bpColBf,
        plateFyMpa: bpFy,
        concreteFcMpa: bpFc,
        pedestalAreaFactor: bpPedFactor,
      });
    } catch {
      return null;
    }
  }, [bpLoadKn, bpNMm, bpBMm, bpThickMm, bpColD, bpColBf, bpFy, bpFc, bpPedFactor]);

  return (
    <div className="flex flex-col gap-3" data-space-frame-dsm-lab="true">
      <DockTabs>
        <DockTab
          active={tab === 'space-frame'}
          onClick={() => setTab('space-frame')}
          cadTabId="frame-dsm"
        >
          Frame
        </DockTab>
        <DockTab
          active={tab === 'aws-weld'}
          onClick={() => setTab('aws-weld')}
          cadTabId="frame-aws-weld"
        >
          Weld
        </DockTab>
        <DockTab
          active={tab === 'buckling-aisc'}
          onClick={() => setTab('buckling-aisc')}
          cadTabId="frame-buckling-aisc"
        >
          Column
        </DockTab>
        <DockTab
          active={tab === 'section-3d'}
          onClick={() => setTab('section-3d')}
          cadTabId="frame-section-3d"
        >
          3D Sec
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
      ) : tab === 'aws-weld' ? (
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
      ) : tab === 'section-3d' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={secSubMode === 'member-3d' ? 'secondary' : 'outline'}
              onClick={() => setSecSubMode('member-3d')}
              data-cad-tab="frame-sub-member"
            >
              Member 3D
            </Button>
            <Button
              type="button"
              size="xs"
              variant={secSubMode === 'catalog-bracket' ? 'secondary' : 'outline'}
              onClick={() => setSecSubMode('catalog-bracket')}
              data-cad-tab="frame-sub-catalog-bracket"
            >
              Catalog &amp; Brkt
            </Button>
          </div>
          {secSubMode === 'catalog-bracket' ? (
            <FrameCatalogBracketSection />
          ) : (
            <FrameSection3dSection onCommit={onCommit} />
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-buckling-aisc-panel="true">
          <InspectorSection
            title="Eccentric Column Secant Buckling"
            meta={
              colRes ? (
                <Badge
                  variant={!colRes.isElasticallyBuckled && colRes.loadSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {colRes.isElasticallyBuckled ? 'BUCKLED' : `Load SF ${colRes.loadSafetyFactor.toFixed(2)}×`}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Column Preset
                <NativeSelect
                  aria-label="Column Buckling Preset"
                  value={colPresetId}
                  onChange={(e) => applyColPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {COLUMN_BUCKLING_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                End Restraint Factor K
                <NativeSelect
                  aria-label="Column End Restraint K"
                  value={colK.toFixed(1)}
                  onChange={(e) => setColK(Number(e.target.value) || 1.0)}
                  className="h-6 w-full text-[11px]"
                >
                  {END_CONDITION_K_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  HSS b (mm)
                  <Input
                    type="number"
                    min="20"
                    step="10"
                    value={colOuterMM}
                    onChange={(e) => setColOuterMM(Math.max(20, Number(e.target.value) || 100))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Wall t (mm)
                  <Input
                    type="number"
                    min="2"
                    step="1"
                    value={colWallMM}
                    onChange={(e) => setColWallMM(Math.max(2, Number(e.target.value) || 6))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Len L (mm)
                  <Input
                    type="number"
                    min="300"
                    step="200"
                    value={colLenMM}
                    onChange={(e) => setColLenMM(Math.max(300, Number(e.target.value) || 2500))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Load (kN)
                  <Input
                    type="number"
                    min="10"
                    step="20"
                    value={colLoadKn}
                    onChange={(e) => setColLoadKn(Math.max(10, Number(e.target.value) || 100))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Ecc e (mm)
                  <Input
                    type="number"
                    min="0"
                    step="2"
                    value={colEccMM}
                    onChange={(e) => setColEccMM(Math.max(0, Number(e.target.value) || 0))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {colRes && (
              <MetricGrid>
                <MetricCard
                  label="Euler P_cr / Allow P"
                  value={`${(colRes.eulerBucklingLoadN / 1000).toFixed(0)} / ${(colRes.maxAllowableEccentricLoadN / 1000).toFixed(0)} kN`}
                  wide
                />
                <MetricCard
                  label="P-Delta B1"
                  value={Number.isFinite(colRes.momentMagnificationB1) ? `${colRes.momentMagnificationB1.toFixed(2)}×` : '∞'}
                />
                <MetricCard
                  label="Mid Bowing δ"
                  value={Number.isFinite(colRes.maxLateralDeflectionMM) ? `${colRes.maxLateralDeflectionMM.toFixed(2)} mm` : '∞'}
                />
                <MetricCard
                  label="Peak σ / Slenderness"
                  value={`${Number.isFinite(colRes.maxCompressiveStressMPa) ? colRes.maxCompressiveStressMPa.toFixed(1) : '∞'} MPa · KL/r ${colRes.slendernessRatio.toFixed(0)}`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="AISC 360-22 Column Base Plate"
            meta={
              bpRes ? (
                <Badge
                  variant={bpRes.overallPass ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {bpRes.overallPass ? 'LRFD PASS' : 'CHECK PLATE'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Base-Plate Preset
                <NativeSelect
                  aria-label="AISC Base Plate Preset"
                  value={bpPresetId}
                  onChange={(e) => applyBpPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {BASE_PLATE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Pu (kN)
                  <Input
                    type="number"
                    min="50"
                    step="100"
                    value={bpLoadKn}
                    onChange={(e) => setBpLoadKn(Math.max(50, Number(e.target.value) || 1000))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Plate t (mm)
                  <Input
                    type="number"
                    min="6"
                    step="2"
                    value={bpThickMm}
                    onChange={(e) => setBpThickMm(Math.max(6, Number(e.target.value) || 25))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  f&apos;c (MPa)
                  <Input
                    type="number"
                    min="15"
                    step="3"
                    value={bpFc}
                    onChange={(e) => setBpFc(Math.max(15, Number(e.target.value) || 28))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {bpRes && (
              <MetricGrid>
                <MetricCard
                  label="Concrete φPp"
                  value={`${bpRes.concreteBearingDesignCapacityKn.toFixed(0)} kN`}
                />
                <MetricCard
                  label="Req. / Prov. t"
                  value={`${bpRes.requiredThicknessMm.toFixed(1)} / ${bpThickMm} mm`}
                />
                <MetricCard
                  label="Cantilever l / √(A2/A1)"
                  value={`${bpRes.governingCantileverMm.toFixed(1)} mm · ${bpRes.confinementFactor.toFixed(2)}×`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}

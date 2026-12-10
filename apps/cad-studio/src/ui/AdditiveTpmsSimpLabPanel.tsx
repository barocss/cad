import { useMemo, useState } from 'react';
import type { LpbfMetalAlloyId } from '@barocss/cad-cae/manufacturing';
import {
  ADDITIVE_LATTICE_PRESETS,
  buildAdditiveBracketStudioDoc,
  evaluateAdditiveTpmsLive,
  runAdditiveTpmsStressSuite,
  type AdditiveLatticePreset,
  type AdditiveTpmsStressReport,
} from '@barocss/cad-model/app';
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
  LPBF_ALLOY_OPTIONS,
  evaluateLiveDocBuildOrientations,
  getLpbfAlloyOption,
  runLpbfProcessAnalysis,
} from './additiveLpbfPanelModel';
import { DfmShouldCostSection } from './DfmShouldCostSection';
import { VoxelSdfSection } from './VoxelSdfSection';
import { BrepOverhangSection } from './BrepOverhangSection';

export interface AdditiveTpmsSimpLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type AdditiveLabTab = 'tpms-simp' | 'metal-lpbf' | 'voxel-sdf' | 'dfm-cost';

export function AdditiveTpmsSimpLabPanel({ doc, onCommit }: AdditiveTpmsSimpLabPanelProps) {
  const [tab, setTab] = useState<AdditiveLabTab>('tpms-simp');
  const [lpbfSubMode, setLpbfSubMode] = useState<'window' | 'brep-overhang'>('window');
  const [preset, setPreset] = useState<AdditiveLatticePreset>(ADDITIVE_LATTICE_PRESETS[0]);
  const [report, setReport] = useState<AdditiveTpmsStressReport | null>(null);

  // Metal LPBF DfAM state
  const initAlloy = LPBF_ALLOY_OPTIONS[0];
  const [alloy, setAlloy] = useState<LpbfMetalAlloyId>(initAlloy.id);
  const [laserPowerW, setLaserPowerW] = useState<number>(initAlloy.defaultPowerW);
  const [scanSpeedMMPerSec, setScanSpeedMMPerSec] = useState<number>(initAlloy.defaultScanMMPerSec);
  const [hatchSpacingMM, setHatchSpacingMM] = useState<number>(initAlloy.defaultHatchMM);
  const [layerThicknessMM, setLayerThicknessMM] = useState<number>(initAlloy.defaultLayerMM);
  const [preheatTempC, setPreheatTempC] = useState<number>(150);
  const [criticalAngleDeg, setCriticalAngleDeg] = useState<number>(45);

  const selectAlloy = (nextId: LpbfMetalAlloyId) => {
    const opt = getLpbfAlloyOption(nextId);
    setAlloy(opt.id);
    setLaserPowerW(opt.defaultPowerW);
    setScanSpeedMMPerSec(opt.defaultScanMMPerSec);
    setHatchSpacingMM(opt.defaultHatchMM);
    setLayerThicknessMM(opt.defaultLayerMM);
  };

  const live = useMemo(() => evaluateAdditiveTpmsLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.simp.svg)}`,
    [live.simp.svg],
  );

  const lpbfResult = useMemo(() => {
    try {
      return runLpbfProcessAnalysis({
        alloy,
        laserPowerW,
        scanSpeedMMPerSec,
        hatchSpacingMM,
        layerThicknessMM,
        preheatTempC,
      });
    } catch {
      return null;
    }
  }, [alloy, laserPowerW, scanSpeedMMPerSec, hatchSpacingMM, layerThicknessMM, preheatTempC]);

  const orientationAudit = useMemo(() => {
    if (tab !== 'metal-lpbf') return null;
    return evaluateLiveDocBuildOrientations(doc, criticalAngleDeg);
  }, [tab, doc, criticalAngleDeg]);

  const loadPreset = (next: AdditiveLatticePreset) => {
    setPreset(next);
    onCommit(buildAdditiveBracketStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildAdditiveBracketStudioDoc(preset), true);
    setReport(runAdditiveTpmsStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-additive-tpms-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'tpms-simp'}
          onClick={() => setTab('tpms-simp')}
          cadTabId="additive-tpms-simp"
        >
          TPMS
        </DockTab>
        <DockTab
          active={tab === 'metal-lpbf'}
          onClick={() => setTab('metal-lpbf')}
          cadTabId="additive-metal-lpbf"
        >
          LPBF
        </DockTab>
        <DockTab
          active={tab === 'voxel-sdf'}
          onClick={() => setTab('voxel-sdf')}
          cadTabId="additive-voxel-sdf"
        >
          Voxel
        </DockTab>
        <DockTab
          active={tab === 'dfm-cost'}
          onClick={() => setTab('dfm-cost')}
          cadTabId="additive-dfm-cost"
        >
          Cost
        </DockTab>
      </DockTabs>

      {tab === 'dfm-cost' ? (
        <DfmShouldCostSection doc={doc} />
      ) : tab === 'voxel-sdf' ? (
        <VoxelSdfSection doc={doc} onCommit={onCommit} />
      ) : tab === 'tpms-simp' ? (
        <div className="flex flex-col gap-2">
          <div className="block-title">ADDITIVE TPMS, SIMP &amp; 3MF</div>
          <div className="kv">
            <span>SIMP Topo Opt</span>
            <span className="mono">
              Mass −{live.simp.massReductionPct}% · C {live.simp.initialCompliance.toFixed(1)}→{live.simp.finalCompliance.toFixed(1)} (−{live.simp.stiffnessPerMassGainPct}%)
            </span>
          </div>
          <div className="kv">
            <span>TPMS Lattice</span>
            <span className="mono">
              {live.preset.tpmsKind} · {live.latticeTriangleCount.toLocaleString()} tris · ρ={live.latticeVolumeFraction}
            </span>
          </div>
          <div className="kv">
            <span>AM DFM &amp; 3MF</span>
            <span className="mono">
              {live.dfm.watertight ? 'WATERTIGHT (0 non-man)' : 'OPEN'} · {live.dfm.treeSupports.length} supports · {(live.threeMfBytes / 1024).toFixed(0)} KB 3MF
            </span>
          </div>

          <div className="mt-1 flex flex-wrap gap-1">
            {ADDITIVE_LATTICE_PRESETS.map(p => (
              <Button
                key={p.id}
                type="button"
                size="xs"
                variant={preset.id === p.id ? 'secondary' : 'outline'}
                onClick={() => loadPreset(p)}
              >
                {p.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run Additive TPMS &amp; SIMP Suite
            </Button>
          </div>

          <div className="mt-1 rounded border border-[var(--line-soft)] bg-[#0f172a] p-1">
            <img
              src={svgDataUri}
              alt={`SIMP topology optimization density map for ${preset.label}`}
              className="block h-auto w-full"
            />
          </div>

          {report && (
            <div className="kv mt-1" data-additive-tpms-lab-report="true">
              <span>Additive Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-additive-lpbf-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={lpbfSubMode === 'window' ? 'secondary' : 'outline'}
              onClick={() => setLpbfSubMode('window')}
              data-cad-tab="lpbf-sub-window"
            >
              LPBF Window
            </Button>
            <Button
              type="button"
              size="xs"
              variant={lpbfSubMode === 'brep-overhang' ? 'secondary' : 'outline'}
              onClick={() => setLpbfSubMode('brep-overhang')}
              data-cad-tab="lpbf-sub-brep-overhang"
            >
              B-Rep Overhang
            </Button>
          </div>
          {lpbfSubMode === 'brep-overhang' ? (
            <BrepOverhangSection doc={doc} />
          ) : (
          <>
          <InspectorSection title="LPBF Rosenthal Melt-Pool Window">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Metal Powder Alloy</span>
              <NativeSelect
                value={alloy}
                onChange={e => selectAlloy(e.target.value as LpbfMetalAlloyId)}
                className="h-7 text-[11px]"
              >
                {LPBF_ALLOY_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Laser Power (W)</span>
                <Input
                  type="number"
                  min="50"
                  max="1000"
                  step="15"
                  value={laserPowerW}
                  onChange={e => setLaserPowerW(Math.max(50, Number(e.target.value) || 250))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Scan Speed (mm/s)</span>
                <Input
                  type="number"
                  min="100"
                  max="3000"
                  step="50"
                  value={scanSpeedMMPerSec}
                  onChange={e => setScanSpeedMMPerSec(Math.max(100, Number(e.target.value) || 1000))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Hatch h (mm)</span>
                <Input
                  type="number"
                  min="0.04"
                  max="0.3"
                  step="0.01"
                  value={hatchSpacingMM}
                  onChange={e => setHatchSpacingMM(Math.max(0.04, Number(e.target.value) || 0.1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Layer t (mm)</span>
                <Input
                  type="number"
                  min="0.02"
                  max="0.1"
                  step="0.01"
                  value={layerThicknessMM}
                  onChange={e => setLayerThicknessMM(Math.max(0.02, Number(e.target.value) || 0.03))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Preheat (°C)</span>
                <Input
                  type="number"
                  min="25"
                  max="400"
                  step="25"
                  value={preheatTempC}
                  onChange={e => setPreheatTempC(Math.max(25, Number(e.target.value) || 150))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {lpbfResult && (
            <InspectorSection
              title="Rosenthal Melt-Pool &amp; Energy Density"
              meta={
                <Badge
                  variant={lpbfResult.withinRecommendedWindow ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {lpbfResult.defectRegime === 'optimal-conduction'
                    ? 'OPTIMAL WINDOW'
                    : lpbfResult.defectRegime === 'keyhole-risk'
                      ? 'KEYHOLE RISK'
                      : 'LACK OF FUSION'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Energy Density Ev"
                  value={`${lpbfResult.volumetricEnergyDensityJPerMM3.toFixed(1)} J/mm³`}
                />
                <MetricCard
                  label="Build Rate"
                  value={`${lpbfResult.buildRateCm3PerHour.toFixed(1)} cm³/h`}
                />
                <MetricCard
                  label="Melt Pool W × D"
                  value={`${lpbfResult.meltPoolWidthUM.toFixed(0)} × ${lpbfResult.meltPoolDepthUM.toFixed(0)} μm`}
                  wide
                />
                <MetricCard
                  label="LoF Index (≤1.0)"
                  value={lpbfResult.lackOfFusionIndex.toFixed(2)}
                />
                <MetricCard
                  label="Linear Ev (P/v)"
                  value={`${lpbfResult.linearEnergyDensityJPerMM.toFixed(2)} J/mm`}
                />
              </MetricGrid>
            </InspectorSection>
          )}

          <InspectorSection
            title="Live Viewport Build Orientation Ranker"
            meta={
              <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <span>Crit°</span>
                <Input
                  type="number"
                  min="20"
                  max="70"
                  step="5"
                  value={criticalAngleDeg}
                  onChange={e => setCriticalAngleDeg(Math.max(20, Math.min(70, Number(e.target.value) || 45)))}
                  className="h-5 w-12 px-1 font-mono text-[10px]"
                />
              </label>
            }
          >
            {orientationAudit ? (
              <div className="flex flex-col gap-1">
                <div className="text-[10px] text-muted-foreground">
                  Active solid ({orientationAudit.triangleCount.toLocaleString()} tris) · 6 principal orientations ranked by support volume, overhang area &amp; height:
                </div>
                {orientationAudit.rankings.slice(0, 4).map(r => (
                  <div
                    key={r.label}
                    className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                  >
                    <span className="font-mono font-semibold text-[var(--ink)]">
                      #{r.rank} {r.label}
                    </span>
                    <span className="font-mono text-[var(--muted)]">
                      Sup {r.supportVolumeCm3.toFixed(2)} cm³ · {r.overhangAreaPct.toFixed(0)}% OH · H {r.buildHeightMM.toFixed(0)} mm
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[10.5px] text-muted-foreground">
                Create or load a solid part in the viewport to rank build orientations.
              </div>
            )}
          </InspectorSection>
          </>
          )}
        </div>
      )}
    </div>
  );
}

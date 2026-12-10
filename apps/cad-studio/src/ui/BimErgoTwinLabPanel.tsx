import { useMemo, useState } from 'react';
import type { EvServiceBayBenchmarkResult, ManikinPercentile } from '@barocss/cad-cae';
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
  BIM_PROJECT_PRESETS,
  DIGITAL_TWIN_PRESETS,
  MANIKIN_PERCENTILE_OPTIONS,
  evaluateBimPanel,
  evaluateDigitalTwinPanel,
  evaluateErgonomicsPanel,
  getBimPreset,
  getDigitalTwinPreset,
  runEvServiceBayBenchmarkPanel,
  type BimPresetId,
  type DigitalTwinPresetId,
} from './bimErgoTwinPanelModel';
import { WebXrSpatialSection } from './WebXrSpatialSection';
import { ErgoIkVisionSection } from './ErgoIkVisionSection';

export interface BimErgoTwinLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type BimErgoTwinTab = 'bim-ifc' | 'ergonomics' | 'digital-twin' | 'webxr';

export function BimErgoTwinLabPanel(_props: BimErgoTwinLabPanelProps) {
  const [tab, setTab] = useState<BimErgoTwinTab>('bim-ifc');

  // BIM IFC 4.3 state
  const initBim = BIM_PROJECT_PRESETS[0];
  const [bimPresetId, setBimPresetId] = useState<BimPresetId>(initBim.id);
  const [bimZMinMm, setBimZMinMm] = useState<number>(initBim.defaultStoreyZMinMM);
  const [bimZMaxMm, setBimZMaxMm] = useState<number>(initBim.defaultStoreyZMaxMM);
  const [bimMinPenMm, setBimMinPenMm] = useState<number>(5);

  // Ergonomics Manikin state
  const [ergoSubMode, setErgoSubMode] = useState<'rula' | 'ik-tool'>('rula');
  const [ergoPct, setErgoPct] = useState<ManikinPercentile>('50th-male');
  const [ergoShoulderDeg, setErgoShoulderDeg] = useState<number>(38);
  const [ergoTrunkDeg, setErgoTrunkDeg] = useState<number>(15);
  const [ergoLoadKg, setErgoLoadKg] = useState<number>(2.5);
  const [evBench, setEvBench] = useState<EvServiceBayBenchmarkResult | null>(null);

  // Digital Twin IoT state
  const initTwin = DIGITAL_TWIN_PRESETS[0];
  const [twinPresetId, setTwinPresetId] = useState<DigitalTwinPresetId>(initTwin.id);
  const [twinLoadShiftPct, setTwinLoadShiftPct] = useState<number>(0);

  const selectBimPreset = (id: BimPresetId) => {
    const p = getBimPreset(id);
    setBimPresetId(p.id);
    setBimZMinMm(p.defaultStoreyZMinMM);
    setBimZMaxMm(p.defaultStoreyZMaxMM);
  };

  const bimRes = useMemo(() => {
    const preset = getBimPreset(bimPresetId);
    return evaluateBimPanel(
      preset,
      bimZMinMm,
      Math.max(bimZMinMm + 500, bimZMaxMm),
      Math.max(0.5, bimMinPenMm),
    );
  }, [bimPresetId, bimZMinMm, bimZMaxMm, bimMinPenMm]);

  const ergoRes = useMemo(
    () =>
      evaluateErgonomicsPanel(
        ergoPct,
        {
          trunkFlexionDeg: Math.max(0, Math.min(80, ergoTrunkDeg)),
          neckFlexionDeg: 12,
          shoulderFlexionDeg: Math.max(0, Math.min(150, ergoShoulderDeg)),
          shoulderAbductionDeg: 18,
          elbowFlexionDeg: 80,
          wristDeviationDeg: 8,
        },
        Math.max(0, ergoLoadKg),
        false,
      ),
    [ergoPct, ergoShoulderDeg, ergoTrunkDeg, ergoLoadKg],
  );

  const twinRes = useMemo(
    () => evaluateDigitalTwinPanel(getDigitalTwinPreset(twinPresetId), twinLoadShiftPct),
    [twinPresetId, twinLoadShiftPct],
  );

  return (
    <div className="flex flex-col gap-2.5" data-bim-ergo-twin-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'bim-ifc'} onClick={() => setTab('bim-ifc')} cadTabId="bet-bim">
          BIM
        </DockTab>
        <DockTab
          active={tab === 'ergonomics'}
          onClick={() => setTab('ergonomics')}
          cadTabId="bet-ergo"
        >
          Ergo
        </DockTab>
        <DockTab
          active={tab === 'digital-twin'}
          onClick={() => setTab('digital-twin')}
          cadTabId="bet-twin"
        >
          Twin
        </DockTab>
        <DockTab
          active={tab === 'webxr'}
          onClick={() => setTab('webxr')}
          cadTabId="bet-webxr"
        >
          WebXR
        </DockTab>
      </DockTabs>

      {tab === 'bim-ifc' ? (
        <div className="flex flex-col gap-2.5" data-bim-ifc43-panel="true">
          <InspectorSection
            title="BIM IFC 4.3 Storey Clip &amp; MEP Clash"
            meta={
              <Badge
                variant={bimRes.clashReport.clashCount === 0 ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                {bimRes.clashReport.clashCount} CLASH{bimRes.clashReport.clashCount === 1 ? '' : 'ES'}
              </Badge>
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Georeferenced BIM Model</span>
              <NativeSelect
                aria-label="BIM Project Preset"
                value={bimPresetId}
                onChange={e => selectBimPreset(e.target.value as BimPresetId)}
                className="h-7 text-[11px]"
              >
                {BIM_PROJECT_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Z Min (mm)</span>
                <Input
                  type="number"
                  step="500"
                  value={bimZMinMm}
                  onChange={e => setBimZMinMm(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Z Max (mm)</span>
                <Input
                  type="number"
                  step="500"
                  value={bimZMaxMm}
                  onChange={e => setBimZMaxMm(Number(e.target.value) || 4500)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tol (mm)</span>
                <Input
                  type="number"
                  min="1"
                  max="500"
                  step="5"
                  value={bimMinPenMm}
                  onChange={e => setBimMinPenMm(Number(e.target.value) || 5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          <MetricGrid>
            <MetricCard
              label="Storey Elements"
              value={`${bimRes.clippedElements.length} / ${getBimPreset(bimPresetId).elements.length}`}
            />
            <MetricCard
              label="Float32 ULP Err"
              value={`${bimRes.floatingOrigin.maxFloat32UlpsErrorMM.toFixed(4)} mm`}
            />
            <MetricCard
              label="Hard Clashes"
              value={
                bimRes.clashReport.clashes[0]
                  ? `${bimRes.clashReport.clashes[0].elementA} × ${bimRes.clashReport.clashes[0].elementB} (${bimRes.clashReport.clashes[0].penetrationMM.toFixed(0)} mm)`
                  : 'None in slice'
              }
              wide
            />
            <MetricCard
              label="IFC4X3 STEP Lines"
              value={`${bimRes.ifcSnippetLineCount} lines (IFC4X3_ADD2)`}
              wide
            />
          </MetricGrid>
        </div>
      ) : tab === 'ergonomics' ? (
        <div className="flex flex-col gap-2.5" data-ergonomics-manikin-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={ergoSubMode === 'rula' ? 'secondary' : 'outline'}
              onClick={() => setErgoSubMode('rula')}
              data-cad-tab="ergo-sub-rula"
            >
              RULA / REBA
            </Button>
            <Button
              type="button"
              size="xs"
              variant={ergoSubMode === 'ik-tool' ? 'secondary' : 'outline'}
              onClick={() => setErgoSubMode('ik-tool')}
              data-cad-tab="ergo-sub-ik-tool"
            >
              Arm IK &amp; Tool
            </Button>
          </div>
          {ergoSubMode === 'ik-tool' ? (
            <ErgoIkVisionSection />
          ) : (
          <>
          <InspectorSection
            title="Ergonomics Manikin &amp; RULA/REBA"
            meta={
              <Badge
                variant={ergoRes.rulaReba.rulaScore <= 4 ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                RULA {ergoRes.rulaReba.rulaScore} · REBA {ergoRes.rulaReba.rebaScore}
              </Badge>
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Manikin Anthropometry Percentile</span>
              <NativeSelect
                aria-label="Manikin Percentile"
                value={ergoPct}
                onChange={e => setErgoPct(e.target.value as ManikinPercentile)}
                className="h-7 text-[11px]"
              >
                {MANIKIN_PERCENTILE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Shoulder (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="150"
                  step="5"
                  value={ergoShoulderDeg}
                  onChange={e => setErgoShoulderDeg(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Trunk (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="75"
                  step="5"
                  value={ergoTrunkDeg}
                  onChange={e => setErgoTrunkDeg(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load (kg)</span>
                <Input
                  type="number"
                  min="0"
                  max="25"
                  step="0.5"
                  value={ergoLoadKg}
                  onChange={e => setErgoLoadKg(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-run-ev-ergo-bench="true"
              onClick={() => setEvBench(runEvServiceBayBenchmarkPanel())}
              className="w-full"
            >
              Run EV Service-Bay 3D Manikin Benchmark
            </Button>
          </InspectorSection>

          <MetricGrid>
            <MetricCard
              label="Stature / Eye (mm)"
              value={`${ergoRes.anthropometry.statureMM} / ${ergoRes.anthropometry.eyeHeightMM}`}
            />
            <MetricCard
              label="Arm Reach"
              value={`${ergoRes.anthropometry.armReachRadiusMM} mm`}
            />
            <MetricCard
              label="RULA Action"
              value={ergoRes.rulaReba.rulaActionLevel.replace(/-/g, ' ').toUpperCase()}
            />
            <MetricCard
              label="REBA Risk"
              value={ergoRes.rulaReba.rebaRiskLevel.replace(/-/g, ' ').toUpperCase()}
            />
            {evBench && (
              <>
                <MetricCard
                  label="EV Bay Accuracy"
                  value={`R ${evBench.reachAccuracyPct}% · Sw ${evBench.toolSwingAccuracyPct}% · Vis ${evBench.visionAccuracyPct}%`}
                  wide
                />
                <MetricCard
                  label="IK 1k-Frame Avg"
                  value={`${evBench.ikAvgSolveMs.toFixed(3)} ms (${evBench.meets60FpsIkBudget ? '60 FPS OK' : 'SLOW'})`}
                  wide
                />
              </>
            )}
          </MetricGrid>
          </>
          )}
        </div>
      ) : tab === 'webxr' ? (
        <WebXrSpatialSection />
      ) : (
        <div className="flex flex-col gap-2.5" data-digital-twin-iot-panel="true">
          <InspectorSection
            title="Digital Twin IoT Telemetry Overlay"
            meta={
              <Badge
                variant={twinRes.state.alertSensorIds.length === 0 ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                {twinRes.state.alertSensorIds.length === 0
                  ? 'ALL NOMINAL'
                  : `${twinRes.state.alertSensorIds.length} ALERT`}
              </Badge>
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Live Asset Telemetry Preset</span>
              <NativeSelect
                aria-label="Digital Twin Preset"
                value={twinPresetId}
                onChange={e => setTwinPresetId(e.target.value as DigitalTwinPresetId)}
                className="h-7 text-[11px]"
              >
                {DIGITAL_TWIN_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Simulated Load Shift (%)</span>
              <Input
                type="number"
                min="-30"
                max="60"
                step="5"
                value={twinLoadShiftPct}
                onChange={e => setTwinLoadShiftPct(Number(e.target.value) || 0)}
                className="h-7 font-mono text-[11px]"
              />
            </label>

            <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
              <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>WebGPU Uniform Buffer ({twinRes.state.gpuUniformData.length} float32)</span>
                <span className="font-mono text-[9.5px] text-[var(--accent)]">
                  {twinRes.state.sensorCount} B-Rep Anchors
                </span>
              </div>
              <svg
                viewBox="0 0 260 66"
                className="h-[64px] w-full"
                role="img"
                aria-label="Digital twin sensor heat bars"
              >
                {twinRes.rows.map((row, idx) => {
                  const y = 12 + idx * 14;
                  const barW = Math.max(4, Math.min(126, row.heat01 * 126));
                  return (
                    <g key={row.sensorId}>
                      <text x="4" y={y + 3.5} fill="currentColor" fillOpacity="0.72" fontSize="8">
                        {row.sensorId}
                      </text>
                      <rect
                        x="72"
                        y={y - 4}
                        width="126"
                        height="7"
                        rx="2"
                        fill="currentColor"
                        fillOpacity="0.08"
                      />
                      <rect
                        x="72"
                        y={y - 4}
                        width={barW}
                        height="7"
                        rx="2"
                        fill={row.isAlert ? '#ef4444' : 'var(--accent)'}
                      />
                      <text
                        x="204"
                        y={y + 3.5}
                        fill={row.isAlert ? '#f87171' : 'currentColor'}
                        fillOpacity="0.88"
                        fontSize="8"
                      >
                        {row.value} {row.unit}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </InspectorSection>
        </div>
      )}
    </div>
  );
}

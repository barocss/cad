import { useMemo, useState } from 'react';
import type { ClutchPressureModel, WormWheelBronzeKind } from '@barocss/cad-cae/mechanical';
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
  BRAKE_PRESETS,
  CLUTCH_MODEL_OPTIONS,
  CLUTCH_PRESETS,
  WORM_BRONZE_OPTIONS,
  WORM_GEAR_PRESETS,
  buildWormGearMeshStudioDoc,
  evaluateBandBrakePanel,
  evaluateClutchPanel,
  evaluateDrumBrakePanel,
  evaluateWormGearPanel,
  getBrakePreset,
  getClutchPreset,
  getWormGearPreset,
  type BrakePresetId,
  type ClutchPresetId,
  type WormGearPresetId,
} from './brakesClutchesPanelModel';
import { BevelInternalGearSection } from './BevelInternalGearSection';
import { CentrifugalClutchSection } from './CentrifugalClutchSection';

export interface BrakesClutchesLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type BrakesClutchesTab = 'clutch' | 'brake' | 'worm-gear' | 'bevel-ring';

export function BrakesClutchesLabPanel({ onCommit }: BrakesClutchesLabPanelProps) {
  const [tab, setTab] = useState<BrakesClutchesTab>('clutch');
  const [clutchSubMode, setClutchSubMode] = useState<'plate-cone' | 'centrifugal'>('plate-cone');

  // Friction Plate / Cone Clutch state
  const initClutch = CLUTCH_PRESETS[0];
  const [clutchPresetId, setClutchPresetId] = useState<ClutchPresetId>(initClutch.id);
  const [clutchModel, setClutchModel] = useState<ClutchPressureModel>(
    initClutch.input.model ?? 'uniform-wear',
  );
  const [clutchClampN, setClutchClampN] = useState<number>(initClutch.input.axialClampForceN ?? 6500);
  const [clutchMu, setClutchMu] = useState<number>(initClutch.input.frictionCoeff);
  const [clutchSurfaces, setClutchSurfaces] = useState<number>(
    initClutch.input.frictionSurfaceCount ?? 2,
  );
  const [clutchConeDeg, setClutchConeDeg] = useState<number>(
    initClutch.input.semiConeAngleDeg ?? 90,
  );

  // Band Brake / Capstan & Drum Brake state
  const initBrake = BRAKE_PRESETS[0];
  const [brakePresetId, setBrakePresetId] = useState<BrakePresetId>(initBrake.id);
  const [brakeWrapDeg, setBrakeWrapDeg] = useState<number>(initBrake.bandInput.wrapAngleDeg);
  const [brakeMu, setBrakeMu] = useState<number>(initBrake.bandInput.frictionCoeff);
  const [brakeTorqueNm, setBrakeTorqueNm] = useState<number>(
    initBrake.bandInput.targetTorqueNm ?? 900,
  );
  const [drumMaxPMpa, setDrumMaxPMpa] = useState<number>(initBrake.drumInput.maxLiningPressureMpa);

  // AGMA 6034 Worm Gear state
  const initWorm = WORM_GEAR_PRESETS[0];
  const [wormPresetId, setWormPresetId] = useState<WormGearPresetId>(initWorm.id);
  const [wormModMm, setWormModMm] = useState<number>(initWorm.spec.axialModuleMM);
  const [wormStarts, setWormStarts] = useState<number>(initWorm.spec.wormStarts);
  const [wormTeeth, setWormTeeth] = useState<number>(initWorm.spec.wheelTeeth);
  const [wormPowerKw, setWormPowerKw] = useState<number>(initWorm.spec.inputPowerKW);
  const [wormRpm, setWormRpm] = useState<number>(initWorm.spec.wormSpeedRPM);
  const [wormBronze, setWormBronze] = useState<WormWheelBronzeKind>(
    initWorm.spec.bronzeMaterial ?? 'chill-cast-bronze',
  );
  const [loadedWormMsg, setLoadedWormMsg] = useState<string | null>(null);

  const selectClutchPreset = (id: ClutchPresetId) => {
    const p = getClutchPreset(id);
    setClutchPresetId(p.id);
    setClutchModel(p.input.model ?? 'uniform-wear');
    setClutchClampN(p.input.axialClampForceN ?? 6500);
    setClutchMu(p.input.frictionCoeff);
    setClutchSurfaces(p.input.frictionSurfaceCount ?? 2);
    setClutchConeDeg(p.input.semiConeAngleDeg ?? 90);
  };

  const selectBrakePreset = (id: BrakePresetId) => {
    const p = getBrakePreset(id);
    setBrakePresetId(p.id);
    setBrakeWrapDeg(p.bandInput.wrapAngleDeg);
    setBrakeMu(p.mode === 'drum' ? p.drumInput.frictionCoeff : p.bandInput.frictionCoeff);
    setBrakeTorqueNm(p.bandInput.targetTorqueNm ?? 900);
    setDrumMaxPMpa(p.drumInput.maxLiningPressureMpa);
  };

  const selectWormPreset = (id: WormGearPresetId) => {
    const p = getWormGearPreset(id);
    setWormPresetId(p.id);
    setWormModMm(p.spec.axialModuleMM);
    setWormStarts(p.spec.wormStarts);
    setWormTeeth(p.spec.wheelTeeth);
    setWormPowerKw(p.spec.inputPowerKW);
    setWormRpm(p.spec.wormSpeedRPM);
    setWormBronze(p.spec.bronzeMaterial ?? 'chill-cast-bronze');
    setLoadedWormMsg(null);
  };

  const clutchRes = useMemo(() => {
    try {
      const base = getClutchPreset(clutchPresetId).input;
      return evaluateClutchPanel({
        ...base,
        model: clutchModel,
        axialClampForceN: Math.max(50, clutchClampN),
        frictionCoeff: Math.max(0.05, Math.min(0.8, clutchMu)),
        frictionSurfaceCount: Math.max(1, Math.round(clutchSurfaces)),
        semiConeAngleDeg: Math.max(8, Math.min(90, clutchConeDeg)),
      });
    } catch {
      return null;
    }
  }, [clutchPresetId, clutchModel, clutchClampN, clutchMu, clutchSurfaces, clutchConeDeg]);

  const activeBrakePreset = getBrakePreset(brakePresetId);

  const bandRes = useMemo(() => {
    if (activeBrakePreset.mode !== 'band') return null;
    try {
      const base = activeBrakePreset.bandInput;
      return evaluateBandBrakePanel({
        ...base,
        wrapAngleDeg: Math.max(60, Math.min(1440, brakeWrapDeg)),
        frictionCoeff: Math.max(0.05, Math.min(0.8, brakeMu)),
        ...(base.slackTensionN !== undefined
          ? { slackTensionN: base.slackTensionN }
          : { targetTorqueNm: Math.max(10, brakeTorqueNm) }),
      });
    } catch {
      return null;
    }
  }, [activeBrakePreset, brakeWrapDeg, brakeMu, brakeTorqueNm]);

  const drumRes = useMemo(() => {
    if (activeBrakePreset.mode !== 'drum') return null;
    try {
      return evaluateDrumBrakePanel({
        ...activeBrakePreset.drumInput,
        frictionCoeff: Math.max(0.05, Math.min(0.8, brakeMu)),
        maxLiningPressureMpa: Math.max(0.2, drumMaxPMpa),
      });
    } catch {
      return null;
    }
  }, [activeBrakePreset, brakeMu, drumMaxPMpa]);

  const wormSpec = useMemo(() => {
    const base = getWormGearPreset(wormPresetId).spec;
    return {
      ...base,
      axialModuleMM: Math.max(1.5, Math.min(10, wormModMm)),
      wormStarts: Math.max(1, Math.min(4, Math.round(wormStarts))),
      wheelTeeth: Math.max(16, Math.min(60, Math.round(wormTeeth))),
      inputPowerKW: Math.max(0.1, wormPowerKw),
      wormSpeedRPM: Math.max(60, wormRpm),
      bronzeMaterial: wormBronze,
    };
  }, [wormPresetId, wormModMm, wormStarts, wormTeeth, wormPowerKw, wormRpm, wormBronze]);

  const wormRes = useMemo(() => {
    try {
      return evaluateWormGearPanel(wormSpec);
    } catch {
      return null;
    }
  }, [wormSpec]);

  const loadWorm3D = () => {
    if (!wormRes) return;
    const nextDoc = buildWormGearMeshStudioDoc(wormSpec);
    if (onCommit(nextDoc, true)) {
      setLoadedWormMsg(
        `Loaded 3D ${wormSpec.wormStarts}:${wormSpec.wheelTeeth} worm mesh (C=${wormRes.centerDistanceMM.toFixed(1)} mm)`,
      );
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-brakes-clutches-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'clutch'} onClick={() => setTab('clutch')} cadTabId="bc-clutch">
          Clutch
        </DockTab>
        <DockTab active={tab === 'brake'} onClick={() => setTab('brake')} cadTabId="bc-brake">
          Brake
        </DockTab>
        <DockTab
          active={tab === 'worm-gear'}
          onClick={() => setTab('worm-gear')}
          cadTabId="bc-worm-gear"
        >
          Worm
        </DockTab>
        <DockTab
          active={tab === 'bevel-ring'}
          onClick={() => setTab('bevel-ring')}
          cadTabId="bc-bevel-ring"
        >
          Bevel
        </DockTab>
      </DockTabs>

      {tab === 'clutch' ? (
        <div className="flex flex-col gap-2.5" data-friction-clutch-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={clutchSubMode === 'plate-cone' ? 'secondary' : 'outline'}
              onClick={() => setClutchSubMode('plate-cone')}
              data-cad-tab="bc-sub-plate"
            >
              Plate/Cone
            </Button>
            <Button
              type="button"
              size="xs"
              variant={clutchSubMode === 'centrifugal' ? 'secondary' : 'outline'}
              onClick={() => setClutchSubMode('centrifugal')}
              data-cad-tab="bc-sub-centrifugal"
            >
              Centrif. &amp; ΔT
            </Button>
          </div>
          {clutchSubMode === 'centrifugal' ? (
            <CentrifugalClutchSection />
          ) : (
          <>
          <InspectorSection
            title="Multi-Plate &amp; Cone Friction Clutch"
            meta={
              clutchRes && (
                <Badge
                  variant={clutchRes.coneWedgingSelfLocking ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {clutchRes.coneWedgingSelfLocking
                    ? 'SELF-WEDGING'
                    : `${clutchRes.torqueCapacityNm.toFixed(0)} N·m`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Clutch Architecture Preset</span>
              <NativeSelect
                aria-label="Clutch Preset"
                value={clutchPresetId}
                onChange={e => selectClutchPreset(e.target.value as ClutchPresetId)}
                className="h-7 text-[11px]"
              >
                {CLUTCH_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Contact Pressure Model</span>
              <NativeSelect
                aria-label="Clutch Contact Model"
                value={clutchModel}
                onChange={e => setClutchModel(e.target.value as ClutchPressureModel)}
                className="h-7 text-[11px]"
              >
                {CLUTCH_MODEL_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Clamp Force F_a (N)</span>
                <Input
                  type="number"
                  min="100"
                  max="50000"
                  step="200"
                  value={clutchClampN}
                  onChange={e => setClutchClampN(Number(e.target.value) || 4000)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Friction μ</span>
                <Input
                  type="number"
                  min="0.05"
                  max="0.7"
                  step="0.02"
                  value={clutchMu}
                  onChange={e => setClutchMu(Number(e.target.value) || 0.35)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Active Faces N_f</span>
                <Input
                  type="number"
                  min="1"
                  max="20"
                  step="1"
                  value={clutchSurfaces}
                  onChange={e => setClutchSurfaces(Number(e.target.value) || 2)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cone α (°; 90=Flat)</span>
                <Input
                  type="number"
                  min="8"
                  max="90"
                  step="2"
                  value={clutchConeDeg}
                  onChange={e => setClutchConeDeg(Number(e.target.value) || 90)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {clutchRes && (
            <MetricGrid>
              <MetricCard
                label="Torque Cap"
                value={`${clutchRes.torqueCapacityNm.toFixed(1)} N·m`}
              />
              <MetricCard
                label="Peak Pressure"
                value={`${clutchRes.maxLiningPressureMpa.toFixed(2)} MPa`}
              />
              <MetricCard
                label="Engage Force"
                value={`${(clutchRes.axialEngagementForceN / 1000).toFixed(2)} kN`}
              />
              <MetricCard
                label="Eff Radius"
                value={`${(
                  (clutchRes.model === 'uniform-wear'
                    ? clutchRes.effectiveRadiusWearM
                    : clutchRes.effectiveRadiusPressureM) * 1000
                ).toFixed(1)} mm`}
              />
              <MetricCard
                label="Slip Energy"
                value={
                  clutchRes.slipEnergyJ != null
                    ? `${(clutchRes.slipEnergyJ / 1000).toFixed(2)} kJ`
                    : '—'
                }
              />
              <MetricCard
                label="Bulk ΔT"
                value={
                  clutchRes.bulkTempRiseC != null
                    ? `+${clutchRes.bulkTempRiseC.toFixed(1)} °C`
                    : '—'
                }
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      ) : tab === 'brake' ? (
        <div className="flex flex-col gap-2.5" data-band-drum-brake-panel="true">
          <InspectorSection
            title="Band Brake / Capstan &amp; Drum Brake"
            meta={
              bandRes ? (
                <Badge
                  variant={bandRes.selfLocking ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {bandRes.selfLocking ? 'SELF-LOCK' : `T₁/T₂ ${bandRes.tensionRatio.toFixed(2)}`}
                </Badge>
              ) : drumRes ? (
                <Badge
                  variant={drumRes.selfLocking ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {drumRes.selfLocking
                    ? 'SELF-LOCK'
                    : `${drumRes.totalBrakingTorqueNm.toFixed(0)} N·m`}
                </Badge>
              ) : null
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Brake / Capstan Preset</span>
              <NativeSelect
                aria-label="Brake Preset"
                value={brakePresetId}
                onChange={e => selectBrakePreset(e.target.value as BrakePresetId)}
                className="h-7 text-[11px]"
              >
                {BRAKE_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            {activeBrakePreset.mode === 'band' ? (
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Wrap θ (°)</span>
                  <Input
                    type="number"
                    min="60"
                    max="1440"
                    step="30"
                    value={brakeWrapDeg}
                    onChange={e => setBrakeWrapDeg(Number(e.target.value) || 270)}
                    className="h-7 font-mono text-[11px]"
                  />
                </label>

                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Friction μ</span>
                  <Input
                    type="number"
                    min="0.05"
                    max="0.7"
                    step="0.02"
                    value={brakeMu}
                    onChange={e => setBrakeMu(Number(e.target.value) || 0.3)}
                    className="h-7 font-mono text-[11px]"
                  />
                </label>

                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Target T (N·m)</span>
                  <Input
                    type="number"
                    min="50"
                    max="10000"
                    step="50"
                    value={brakeTorqueNm}
                    onChange={e => setBrakeTorqueNm(Number(e.target.value) || 900)}
                    disabled={activeBrakePreset.bandInput.slackTensionN !== undefined}
                    className="h-7 font-mono text-[11px]"
                  />
                </label>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Lining Friction μ</span>
                  <Input
                    type="number"
                    min="0.05"
                    max="0.7"
                    step="0.02"
                    value={brakeMu}
                    onChange={e => setBrakeMu(Number(e.target.value) || 0.35)}
                    className="h-7 font-mono text-[11px]"
                  />
                </label>

                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Max Pressure p_a (MPa)</span>
                  <Input
                    type="number"
                    min="0.2"
                    max="4.0"
                    step="0.1"
                    value={drumMaxPMpa}
                    onChange={e => setDrumMaxPMpa(Number(e.target.value) || 1.2)}
                    className="h-7 font-mono text-[11px]"
                  />
                </label>
              </div>
            )}
          </InspectorSection>

          {bandRes && (
            <MetricGrid>
              <MetricCard
                label="Brake Torque"
                value={`${bandRes.brakingTorqueNm.toFixed(0)} N·m`}
              />
              <MetricCard label="e^(μθ) Ratio" value={`${bandRes.tensionRatio.toFixed(2)}×`} />
              <MetricCard
                label="Tight T₁"
                value={`${(bandRes.tightTensionN / 1000).toFixed(2)} kN`}
              />
              <MetricCard
                label="Slack T₂"
                value={`${bandRes.slackTensionN.toFixed(0)} N`}
              />
              <MetricCard
                label="Max Pressure"
                value={`${bandRes.maxLiningPressureMpa.toFixed(2)} MPa`}
              />
              <MetricCard
                label="Stop Time"
                value={
                  bandRes.stoppingTimeS != null && Number.isFinite(bandRes.stoppingTimeS)
                    ? `${bandRes.stoppingTimeS.toFixed(2)} s`
                    : '—'
                }
              />
            </MetricGrid>
          )}

          {drumRes && (
            <MetricGrid>
              <MetricCard
                label="Total Torque"
                value={`${drumRes.totalBrakingTorqueNm.toFixed(0)} N·m`}
              />
              <MetricCard
                label="Lead / Trail"
                value={`${drumRes.leadingShoeTorqueNm.toFixed(0)} / ${drumRes.trailingShoeTorqueNm.toFixed(0)}`}
              />
              <MetricCard
                label="Actuate Force"
                value={`${(drumRes.leadingShoeActuationForceN / 1000).toFixed(2)} kN`}
              />
              <MetricCard
                label="Energize Mf/Mn"
                value={`${(drumRes.selfEnergizingRatio * 100).toFixed(1)}%`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'worm-gear' ? (
        <div className="flex flex-col gap-2.5" data-worm-gear-rating-panel="true">
          <InspectorSection
            title="AGMA 6034 Worm Gear &amp; 3D Mesh"
            meta={
              wormRes && (
                <Badge
                  variant={
                    wormRes.passesThermalLimit && wormRes.wearSafetyFactor >= 1
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {wormRes.isStaticallySelfLocking ? 'SELF-LOCK' : 'BACK-DRIVABLE'} · η{' '}
                  {(wormRes.forwardEfficiency * 100).toFixed(0)}%
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Worm Gearbox Preset</span>
              <NativeSelect
                aria-label="Worm Gear Preset"
                value={wormPresetId}
                onChange={e => selectWormPreset(e.target.value as WormGearPresetId)}
                className="h-7 text-[11px]"
              >
                {WORM_GEAR_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Worm Wheel Bronze Grade</span>
              <NativeSelect
                aria-label="Worm Bronze Grade"
                value={wormBronze}
                onChange={e => setWormBronze(e.target.value as WormWheelBronzeKind)}
                className="h-7 text-[11px]"
              >
                {WORM_BRONZE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Mod m_x (mm)</span>
                <Input
                  type="number"
                  min="1.5"
                  max="10"
                  step="0.5"
                  value={wormModMm}
                  onChange={e => setWormModMm(Number(e.target.value) || 3)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Starts z₁</span>
                <Input
                  type="number"
                  min="1"
                  max="4"
                  step="1"
                  value={wormStarts}
                  onChange={e => setWormStarts(Number(e.target.value) || 1)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Teeth z₂</span>
                <Input
                  type="number"
                  min="16"
                  max="60"
                  step="2"
                  value={wormTeeth}
                  onChange={e => setWormTeeth(Number(e.target.value) || 30)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Input Power (kW)</span>
                <Input
                  type="number"
                  min="0.1"
                  max="30"
                  step="0.2"
                  value={wormPowerKw}
                  onChange={e => setWormPowerKw(Number(e.target.value) || 1.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Worm Speed (RPM)</span>
                <Input
                  type="number"
                  min="60"
                  max="3600"
                  step="50"
                  value={wormRpm}
                  onChange={e => setWormRpm(Number(e.target.value) || 1450)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-load-worm-mesh-3d="true"
              onClick={loadWorm3D}
              className="w-full"
            >
              Load 3D Worm Gear Mesh in Viewport
            </Button>

            {loadedWormMsg && (
              <div className="text-[10.5px] text-[var(--accent)]" data-worm-mesh-loaded="true">
                {loadedWormMsg}
              </div>
            )}
          </InspectorSection>

          {wormRes && (
            <MetricGrid>
              <MetricCard label="Ratio / Lead" value={`${wormRes.gearRatio.toFixed(0)}:1 · ${wormRes.leadAngleDeg.toFixed(1)}°`} />
              <MetricCard label="Center Dist" value={`${wormRes.centerDistanceMM.toFixed(1)} mm`} />
              <MetricCard
                label="Output Torque"
                value={`${wormRes.outputWheelTorqueNm.toFixed(0)} N·m`}
              />
              <MetricCard
                label="Efficiency η"
                value={`${(wormRes.forwardEfficiency * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Wear SF"
                value={`${wormRes.wearSafetyFactor.toFixed(2)}`}
              />
              <MetricCard
                label="Oil Sump T"
                value={`${wormRes.steadyOilTempC.toFixed(0)} °C`}
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <BevelInternalGearSection onCommit={onCommit} />
      )}
    </div>
  );
}

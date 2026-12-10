import { useMemo, useState } from 'react';
import type { ContainmentShroudMaterial } from '@barocss/cad-cae/mechanical';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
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
  AMB_PRESETS,
  FACE_SEAL_PRESETS,
  MAG_COUPLING_PRESETS,
  PIEZO_PRESETS,
  SHROUD_MATERIAL_OPTIONS,
  evaluateAmbPanel,
  evaluateFaceSealPanel,
  evaluateMagCouplingPanel,
  evaluatePiezoPanel,
  getAmbPreset,
  getFaceSealPreset,
  getMagCouplingPreset,
  getPiezoPreset,
  type AmbPresetId,
  type FaceSealPresetId,
  type MagCouplingPresetId,
  type PiezoPresetId,
} from './magneticPiezoPanelModel';

export interface MagneticPiezoLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type MagPiezoTab = 'mag-coupling' | 'amb' | 'piezo' | 'face-seal';

export function MagneticPiezoLabPanel(_props: MagneticPiezoLabPanelProps) {
  const [tab, setTab] = useState<MagPiezoTab>('mag-coupling');

  // Magnetic Coupling state
  const initMag = MAG_COUPLING_PRESETS[0];
  const [magPresetId, setMagPresetId] = useState<MagCouplingPresetId>(initMag.id);
  const [magShroud, setMagShroud] = useState<ContainmentShroudMaterial>(
    initMag.input.shroudMaterial ?? 'hastelloy-c276',
  );
  const [magPoles, setMagPoles] = useState<number>(initMag.input.polePairs);
  const [magGapMm, setMagGapMm] = useState<number>(initMag.input.radialAirGapM * 1000);
  const [magRpm, setMagRpm] = useState<number>(initMag.input.speedRpm);
  const [magLoadNm, setMagLoadNm] = useState<number>(initMag.input.loadTorqueNm ?? 35);

  // Active Magnetic Bearing (AMB) state
  const initAmb = AMB_PRESETS[0];
  const [ambPresetId, setAmbPresetId] = useState<AmbPresetId>(initAmb.id);
  const [ambGapMm, setAmbGapMm] = useState<number>(initAmb.input.nominalAirgapMm);
  const [ambBiasA, setAmbBiasA] = useState<number>(initAmb.input.biasCurrentA);
  const [ambCtrlA, setAmbCtrlA] = useState<number>(initAmb.input.controlCurrentA ?? 1.5);
  const [ambDispUm, setAmbDispUm] = useState<number>((initAmb.input.rotorDisplacementMm ?? 0.04) * 1000);

  // Piezo Stack Actuator state
  const initPzt = PIEZO_PRESETS[0];
  const [pztPresetId, setPztPresetId] = useState<PiezoPresetId>(initPzt.id);
  const [pztLayers, setPztLayers] = useState<number>(initPzt.input.layerCount);
  const [pztVolts, setPztVolts] = useState<number>(initPzt.input.driveVoltageV);
  const [pztLoadK, setPztLoadK] = useState<number>(initPzt.input.externalSpringStiffnessNPerUm ?? 40);
  const [pztFreqHz, setPztFreqHz] = useState<number>(initPzt.input.driveFrequencyHz ?? 100);

  // Mechanical Face Seal state
  const initSeal = FACE_SEAL_PRESETS[0];
  const [sealPresetId, setSealPresetId] = useState<FaceSealPresetId>(initSeal.id);
  const [sealPMpa, setSealPMpa] = useState<number>(initSeal.input.sealedPressureMpa);
  const [sealRpm, setSealRpm] = useState<number>(initSeal.input.speedRpm);
  const [sealDbMm, setSealDbMm] = useState<number>(initSeal.input.balanceDiameterMm);
  const [sealFilmUm, setSealFilmUm] = useState<number>(initSeal.input.filmThicknessUm ?? 0.5);

  const selectMagPreset = (id: MagCouplingPresetId) => {
    const p = getMagCouplingPreset(id);
    setMagPresetId(p.id);
    setMagShroud(p.input.shroudMaterial ?? 'hastelloy-c276');
    setMagPoles(p.input.polePairs);
    setMagGapMm(p.input.radialAirGapM * 1000);
    setMagRpm(p.input.speedRpm);
    setMagLoadNm(p.input.loadTorqueNm ?? 35);
  };

  const selectAmbPreset = (id: AmbPresetId) => {
    const p = getAmbPreset(id);
    setAmbPresetId(p.id);
    setAmbGapMm(p.input.nominalAirgapMm);
    setAmbBiasA(p.input.biasCurrentA);
    setAmbCtrlA(p.input.controlCurrentA ?? 1.5);
    setAmbDispUm((p.input.rotorDisplacementMm ?? 0.04) * 1000);
  };

  const selectPztPreset = (id: PiezoPresetId) => {
    const p = getPiezoPreset(id);
    setPztPresetId(p.id);
    setPztLayers(p.input.layerCount);
    setPztVolts(p.input.driveVoltageV);
    setPztLoadK(p.input.externalSpringStiffnessNPerUm ?? 40);
    setPztFreqHz(p.input.driveFrequencyHz ?? 100);
  };

  const selectSealPreset = (id: FaceSealPresetId) => {
    const p = getFaceSealPreset(id);
    setSealPresetId(p.id);
    setSealPMpa(p.input.sealedPressureMpa);
    setSealRpm(p.input.speedRpm);
    setSealDbMm(p.input.balanceDiameterMm);
    setSealFilmUm(p.input.filmThicknessUm ?? 0.5);
  };

  const magRes = useMemo(() => {
    try {
      const base = getMagCouplingPreset(magPresetId).input;
      return evaluateMagCouplingPanel({
        ...base,
        shroudMaterial: magShroud,
        polePairs: Math.max(2, Math.round(magPoles)),
        radialAirGapM: Math.max(0.001, magGapMm / 1000),
        speedRpm: Math.max(0, magRpm),
        loadTorqueNm: Math.max(0.5, magLoadNm),
      });
    } catch {
      return null;
    }
  }, [magPresetId, magShroud, magPoles, magGapMm, magRpm, magLoadNm]);

  const ambRes = useMemo(() => {
    try {
      const base = getAmbPreset(ambPresetId).input;
      const g0 = Math.max(0.15, ambGapMm);
      const bias = Math.max(0.5, ambBiasA);
      const ctrl = Math.max(-bias * 0.95, Math.min(bias * 0.95, ambCtrlA));
      const disp = Math.max(-g0 * 0.7, Math.min(g0 * 0.7, ambDispUm / 1000));
      return evaluateAmbPanel({
        ...base,
        nominalAirgapMm: g0,
        biasCurrentA: bias,
        controlCurrentA: ctrl,
        rotorDisplacementMm: disp,
      });
    } catch {
      return null;
    }
  }, [ambPresetId, ambGapMm, ambBiasA, ambCtrlA, ambDispUm]);

  const pztRes = useMemo(() => {
    try {
      const base = getPiezoPreset(pztPresetId).input;
      return evaluatePiezoPanel({
        ...base,
        layerCount: Math.max(10, Math.round(pztLayers)),
        driveVoltageV: Math.max(5, pztVolts),
        externalSpringStiffnessNPerUm: Math.max(0, pztLoadK),
        driveFrequencyHz: Math.max(0, pztFreqHz),
      });
    } catch {
      return null;
    }
  }, [pztPresetId, pztLayers, pztVolts, pztLoadK, pztFreqHz]);

  const sealRes = useMemo(() => {
    try {
      const base = getFaceSealPreset(sealPresetId).input;
      const db = Math.max(base.faceInnerDiameterMm, Math.min(base.faceOuterDiameterMm - 1, sealDbMm));
      return evaluateFaceSealPanel({
        ...base,
        sealedPressureMpa: Math.max(0.05, sealPMpa),
        speedRpm: Math.max(0, sealRpm),
        balanceDiameterMm: db,
        filmThicknessUm: Math.max(0.15, sealFilmUm),
      });
    } catch {
      return null;
    }
  }, [sealPresetId, sealPMpa, sealRpm, sealDbMm, sealFilmUm]);

  return (
    <div className="flex flex-col gap-2.5" data-magnetic-piezo-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'mag-coupling'}
          onClick={() => setTab('mag-coupling')}
          cadTabId="mp-mag"
        >
          Mag Cplg
        </DockTab>
        <DockTab active={tab === 'amb'} onClick={() => setTab('amb')} cadTabId="mp-amb">
          AMB
        </DockTab>
        <DockTab active={tab === 'piezo'} onClick={() => setTab('piezo')} cadTabId="mp-piezo">
          Piezo
        </DockTab>
        <DockTab
          active={tab === 'face-seal'}
          onClick={() => setTab('face-seal')}
          cadTabId="mp-seal"
        >
          Face Seal
        </DockTab>
      </DockTabs>

      {tab === 'mag-coupling' ? (
        <div className="flex flex-col gap-2.5" data-magnetic-coupling-panel="true">
          <InspectorSection
            title="Synchronous Magnetic Coupling"
            meta={
              magRes && (
                <Badge
                  variant={magRes.synchronousSlipFree ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {magRes.synchronousSlipFree
                    ? `SYNC SF ${magRes.torqueSafetyFactor.toFixed(2)}`
                    : 'SLIP / PULL-OUT'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Magnetic Drive Preset</span>
              <NativeSelect
                aria-label="Magnetic Coupling Preset"
                value={magPresetId}
                onChange={e => selectMagPreset(e.target.value as MagCouplingPresetId)}
                className="h-7 text-[11px]"
              >
                {MAG_COUPLING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Containment Shroud Material</span>
              <NativeSelect
                aria-label="Shroud Material"
                value={magShroud}
                onChange={e => setMagShroud(e.target.value as ContainmentShroudMaterial)}
                className="h-7 text-[11px]"
              >
                {SHROUD_MATERIAL_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pole Pairs p</span>
                <Input
                  type="number"
                  min="2"
                  max="16"
                  step="1"
                  value={magPoles}
                  onChange={e => setMagPoles(Number(e.target.value) || 6)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Air Gap g (mm)</span>
                <Input
                  type="number"
                  min="1"
                  max="15"
                  step="0.5"
                  value={magGapMm}
                  onChange={e => setMagGapMm(Number(e.target.value) || 4)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Speed (RPM)</span>
                <Input
                  type="number"
                  min="0"
                  max="12000"
                  step="100"
                  value={magRpm}
                  onChange={e => setMagRpm(Number(e.target.value) || 1750)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load T (N·m)</span>
                <Input
                  type="number"
                  min="1"
                  max="500"
                  step="5"
                  value={magLoadNm}
                  onChange={e => setMagLoadNm(Number(e.target.value) || 35)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {magRes && (
            <MetricGrid>
              <MetricCard label="Pull-Out T" value={`${magRes.pullOutTorqueNm.toFixed(1)} N·m`} />
              <MetricCard label="Gap Flux B" value={`${magRes.alignedPeakGapFluxDensityT.toFixed(2)} T`} />
              <MetricCard label="Lag Angle" value={`${magRes.mechanicalLagAngleDeg.toFixed(2)}°`} />
              <MetricCard label="Eddy Loss" value={`${magRes.eddyCurrentPowerLossW.toFixed(0)} W`} />
              <MetricCard
                label="Shaft Power"
                value={`${magRes.transmittedShaftPowerKw.toFixed(2)} kW`}
              />
              <MetricCard
                label="Efficiency η"
                value={`${(magRes.couplingEfficiency * 100).toFixed(1)}%`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'amb' ? (
        <div className="flex flex-col gap-2.5" data-amb-bearing-panel="true">
          <InspectorSection
            title="Active Magnetic Bearing (8-Pole AMB)"
            meta={
              ambRes && (
                <Badge
                  variant={ambRes.withinLinearFluxRegion ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {ambRes.withinLinearFluxRegion
                    ? `B ${ambRes.peakAirgapFluxDensityT.toFixed(2)} T`
                    : 'CORE SATURATED'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>AMB Rotor System Preset</span>
              <NativeSelect
                aria-label="AMB Preset"
                value={ambPresetId}
                onChange={e => selectAmbPreset(e.target.value as AmbPresetId)}
                className="h-7 text-[11px]"
              >
                {AMB_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Airgap g₀ (mm)</span>
                <Input
                  type="number"
                  min="0.15"
                  max="2.0"
                  step="0.05"
                  value={ambGapMm}
                  onChange={e => setAmbGapMm(Number(e.target.value) || 0.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bias Current I₀ (A)</span>
                <Input
                  type="number"
                  min="0.5"
                  max="20"
                  step="0.5"
                  value={ambBiasA}
                  onChange={e => setAmbBiasA(Number(e.target.value) || 4.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Control i_c (A)</span>
                <Input
                  type="number"
                  min="-15"
                  max="15"
                  step="0.2"
                  value={ambCtrlA}
                  onChange={e => setAmbCtrlA(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rotor Offset x (µm)</span>
                <Input
                  type="number"
                  min="-300"
                  max="300"
                  step="10"
                  value={ambDispUm}
                  onChange={e => setAmbDispUm(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {ambRes && (
            <MetricGrid>
              <MetricCard label="Net Force" value={`${ambRes.netForceN.toFixed(1)} N`} />
              <MetricCard label="Sat Capacity" value={`${ambRes.saturationLoadCapacityN.toFixed(0)} N`} />
              <MetricCard label="Current k_i" value={`${ambRes.currentStiffnessNPerA.toFixed(1)} N/A`} />
              <MetricCard
                label="Neg Stiff |k_x|"
                value={`${ambRes.negativePositionStiffnessNPerMm.toFixed(0)} N/mm`}
              />
              <MetricCard
                label="Min Gain Kp"
                value={`${ambRes.minStabilizingGainAPerMm.toFixed(1)} A/mm`}
              />
              <MetricCard label="Coil I²R Loss" value={`${ambRes.copperLossW.toFixed(1)} W`} />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'piezo' ? (
        <div className="flex flex-col gap-2.5" data-piezo-stack-panel="true">
          <InspectorSection
            title="Multilayer PZT Ceramic Stack"
            meta={
              pztRes && (
                <Badge
                  variant={pztRes.withinFieldLimit ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {pztRes.withinFieldLimit
                    ? `E ${pztRes.electricFieldKVPerMm.toFixed(2)} kV/mm`
                    : 'OVER FIELD'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Piezo Stack Preset</span>
              <NativeSelect
                aria-label="Piezo Stack Preset"
                value={pztPresetId}
                onChange={e => selectPztPreset(e.target.value as PiezoPresetId)}
                className="h-7 text-[11px]"
              >
                {PIEZO_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Layers n</span>
                <Input
                  type="number"
                  min="10"
                  max="1000"
                  step="20"
                  value={pztLayers}
                  onChange={e => setPztLayers(Number(e.target.value) || 300)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Drive V (V)</span>
                <Input
                  type="number"
                  min="5"
                  max="300"
                  step="10"
                  value={pztVolts}
                  onChange={e => setPztVolts(Number(e.target.value) || 150)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load k_L (N/µm)</span>
                <Input
                  type="number"
                  min="0"
                  max="500"
                  step="5"
                  value={pztLoadK}
                  onChange={e => setPztLoadK(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Drive f (Hz)</span>
                <Input
                  type="number"
                  min="0"
                  max="5000"
                  step="50"
                  value={pztFreqHz}
                  onChange={e => setPztFreqHz(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {pztRes && (
            <MetricGrid>
              <MetricCard label="Free Stroke" value={`${pztRes.freeStrokeUm.toFixed(1)} µm`} />
              <MetricCard label="Blocked Force" value={`${pztRes.blockedForceN.toFixed(0)} N`} />
              <MetricCard
                label="Loaded dL / F"
                value={`${pztRes.loadedStrokeUm.toFixed(1)} µm · ${pztRes.loadedForceN.toFixed(0)} N`}
                wide
              />
              <MetricCard label="Resonance f_r" value={`${pztRes.loadedResonanceKHz.toFixed(2)} kHz`} />
              <MetricCard label="Capacitance" value={`${pztRes.capacitanceUf.toFixed(2)} µF`} />
              <MetricCard label="AC I_peak" value={`${pztRes.peakAcCurrentA.toFixed(2)} A`} />
              <MetricCard label="Dielec Heat" value={`${pztRes.dielectricHeatingW.toFixed(2)} W`} />
            </MetricGrid>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-face-seal-panel="true">
          <InspectorSection
            title="API 682 Mechanical Face Seal"
            meta={
              sealRes && (
                <Badge
                  variant={
                    sealRes.pvPass && !sealRes.faceOpeningRisk ? 'secondary' : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {sealRes.faceOpeningRisk
                    ? 'FACE OPEN'
                    : sealRes.pvPass
                      ? `B ${sealRes.balanceRatioB.toFixed(2)} · PV OK`
                      : 'OVER PV'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mechanical Seal Preset</span>
              <NativeSelect
                aria-label="Face Seal Preset"
                value={sealPresetId}
                onChange={e => selectSealPreset(e.target.value as FaceSealPresetId)}
                className="h-7 text-[11px]"
              >
                {FACE_SEAL_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Chamber P (MPa)</span>
                <Input
                  type="number"
                  min="0.1"
                  max="15"
                  step="0.2"
                  value={sealPMpa}
                  onChange={e => setSealPMpa(Number(e.target.value) || 2.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Speed (RPM)</span>
                <Input
                  type="number"
                  min="100"
                  max="12000"
                  step="100"
                  value={sealRpm}
                  onChange={e => setSealRpm(Number(e.target.value) || 2950)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Balance Ø D_b (mm)</span>
                <Input
                  type="number"
                  min="20"
                  max="150"
                  step="0.5"
                  value={sealDbMm}
                  onChange={e => setSealDbMm(Number(e.target.value) || 65.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Film Gap h (µm)</span>
                <Input
                  type="number"
                  min="0.15"
                  max="3.0"
                  step="0.05"
                  value={sealFilmUm}
                  onChange={e => setSealFilmUm(Number(e.target.value) || 0.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {sealRes && (
            <MetricGrid>
              <MetricCard label="Balance Ratio B" value={sealRes.balanceRatioB.toFixed(3)} />
              <MetricCard label="PV Value" value={`${sealRes.pvValueMpaMs.toFixed(2)} MPa·m/s`} />
              <MetricCard label="Slide Speed" value={`${sealRes.meanSlidingVelocityMs.toFixed(1)} m/s`} />
              <MetricCard label="Friction Heat" value={`${sealRes.frictionHeatW.toFixed(0)} W`} />
              <MetricCard
                label="Leakage"
                value={`${sealRes.laminarLeakageMlPerHour.toFixed(2)} mL/h`}
              />
              <MetricCard
                label="Plan 11 Flush"
                value={`${sealRes.recommendedFlushFlowLpm.toFixed(2)} L/m`}
              />
            </MetricGrid>
          )}
        </div>
      )}
    </div>
  );
}

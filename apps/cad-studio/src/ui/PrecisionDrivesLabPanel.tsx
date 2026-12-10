import { useMemo, useState } from 'react';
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
  CYCLOIDAL_PRESETS,
  HARMONIC_PRESETS,
  buildCycloidalDiscStudioDoc,
  evaluateCycloidalPanel,
  evaluateHarmonicPanel,
  getCycloidalPreset,
  getHarmonicPreset,
  type CycloidalPresetId,
  type HarmonicPresetId,
} from './precisionDrivesPanelModel';
import { RackPinionSection } from './RackPinionSection';
import { CamKinematicsSection } from './CamKinematicsSection';
import { BoltGroupSplineSection } from './BoltGroupSplineSection';
import { WormGearPairSection } from './WormGearPairSection';

export interface PrecisionDrivesLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type DrivesTab = 'cycloidal' | 'harmonic' | 'rack-pinion' | 'cam';

export function PrecisionDrivesLabPanel({ onCommit }: PrecisionDrivesLabPanelProps) {
  const [tab, setTab] = useState<DrivesTab>('cycloidal');
  const [cycSubMode, setCycSubMode] = useState<'cycloidal' | 'bolt-spline' | 'worm-pair'>('cycloidal');

  // Cycloidal Pin-Wheel Reducer state
  const initCyc = CYCLOIDAL_PRESETS[0];
  const [cycPresetId, setCycPresetId] = useState<CycloidalPresetId>(initCyc.id);
  const [lobeCount, setLobeCount] = useState<number>(initCyc.input.lobeCount);
  const [pinRadiusMm, setPinRadiusMm] = useState<number>(initCyc.input.pinCircleRadiusMm);
  const [eccentricityMm, setEccentricityMm] = useState<number>(initCyc.input.eccentricityMm);
  const [rollerRadiusMm, setRollerRadiusMm] = useState<number>(initCyc.input.pinRollerRadiusMm);
  const [discThickMm, setDiscThickMm] = useState<number>(initCyc.input.discThicknessMm);
  const [cycTorqueNm, setCycTorqueNm] = useState<number>(initCyc.input.outputTorqueNm);

  // Harmonic Strain-Wave Gear state
  const initHar = HARMONIC_PRESETS[0];
  const [harPresetId, setHarPresetId] = useState<HarmonicPresetId>(initHar.id);
  const [flexTeeth, setFlexTeeth] = useState<number>(initHar.input.flexsplineToothCount);
  const [moduleMm, setModuleMm] = useState<number>(initHar.input.moduleMm);
  const [wallThickMm, setWallThickMm] = useState<number>(initHar.input.flexsplineWallThicknessMm);
  const [harTorqueNm, setHarTorqueNm] = useState<number>(initHar.input.outputTorqueNm);
  const [harInputRpm, setHarInputRpm] = useState<number>(initHar.input.inputSpeedRpm);

  const selectCycPreset = (id: CycloidalPresetId) => {
    const p = getCycloidalPreset(id);
    setCycPresetId(p.id);
    setLobeCount(p.input.lobeCount);
    setPinRadiusMm(p.input.pinCircleRadiusMm);
    setEccentricityMm(p.input.eccentricityMm);
    setRollerRadiusMm(p.input.pinRollerRadiusMm);
    setDiscThickMm(p.input.discThicknessMm);
    setCycTorqueNm(p.input.outputTorqueNm);
  };

  const selectHarPreset = (id: HarmonicPresetId) => {
    const p = getHarmonicPreset(id);
    setHarPresetId(p.id);
    setFlexTeeth(p.input.flexsplineToothCount);
    setModuleMm(p.input.moduleMm);
    setWallThickMm(p.input.flexsplineWallThicknessMm);
    setHarTorqueNm(p.input.outputTorqueNm);
    setHarInputRpm(p.input.inputSpeedRpm);
  };

  const cycInput = useMemo(() => {
    const base = getCycloidalPreset(cycPresetId).input;
    return {
      ...base,
      lobeCount: Math.max(5, Math.min(39, Math.round(lobeCount))),
      pinCircleRadiusMm: Math.max(15, pinRadiusMm),
      eccentricityMm: Math.max(0.4, eccentricityMm),
      pinRollerRadiusMm: Math.max(1.5, rollerRadiusMm),
      discThicknessMm: Math.max(4, discThickMm),
      outputTorqueNm: Math.max(1, cycTorqueNm),
    };
  }, [cycPresetId, lobeCount, pinRadiusMm, eccentricityMm, rollerRadiusMm, discThickMm, cycTorqueNm]);

  const cycEval = useMemo(() => {
    try {
      return evaluateCycloidalPanel(cycInput);
    } catch {
      return null;
    }
  }, [cycInput]);

  const cycSvgUri = useMemo(
    () =>
      cycEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cycEval.profileSvg)}`
        : '',
    [cycEval],
  );

  const harEval = useMemo(() => {
    try {
      const base = getHarmonicPreset(harPresetId).input;
      return evaluateHarmonicPanel({
        ...base,
        flexsplineToothCount: Math.max(60, Math.round(flexTeeth / 2) * 2),
        moduleMm: Math.max(0.15, moduleMm),
        flexsplineWallThicknessMm: Math.max(0.25, wallThickMm),
        outputTorqueNm: Math.max(1, harTorqueNm),
        inputSpeedRpm: Math.max(10, harInputRpm),
      });
    } catch {
      return null;
    }
  }, [harPresetId, flexTeeth, moduleMm, wallThickMm, harTorqueNm, harInputRpm]);

  const load3dCycloidalDisc = () => {
    onCommit(buildCycloidalDiscStudioDoc(cycInput), true);
  };

  return (
    <div className="flex flex-col gap-2.5" data-precision-drives-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'cycloidal'}
          onClick={() => setTab('cycloidal')}
          cadTabId="drives-cycloidal"
        >
          Cycloid
        </DockTab>
        <DockTab
          active={tab === 'harmonic'}
          onClick={() => setTab('harmonic')}
          cadTabId="drives-harmonic"
        >
          Harmonic
        </DockTab>
        <DockTab
          active={tab === 'rack-pinion'}
          onClick={() => setTab('rack-pinion')}
          cadTabId="drives-rack-pinion"
        >
          Rack
        </DockTab>
        <DockTab
          active={tab === 'cam'}
          onClick={() => setTab('cam')}
          cadTabId="drives-cam"
        >
          Cam
        </DockTab>
      </DockTabs>

      {tab === 'cycloidal' ? (
        <div className="flex flex-col gap-2.5" data-cycloidal-drive-panel="true">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={cycSubMode === 'cycloidal' ? 'secondary' : 'outline'}
              onClick={() => setCycSubMode('cycloidal')}
              data-cad-tab="drives-sub-cycloid"
            >
              Cycloid
            </Button>
            <Button
              type="button"
              size="xs"
              variant={cycSubMode === 'bolt-spline' ? 'secondary' : 'outline'}
              onClick={() => setCycSubMode('bolt-spline')}
              data-cad-tab="drives-sub-bolt-spline"
            >
              Bolt/Spl
            </Button>
            <Button
              type="button"
              size="xs"
              variant={cycSubMode === 'worm-pair' ? 'secondary' : 'outline'}
              onClick={() => setCycSubMode('worm-pair')}
              data-cad-tab="drives-sub-worm-pair"
            >
              Worm
            </Button>
          </div>
          {cycSubMode === 'bolt-spline' ? (
            <BoltGroupSplineSection />
          ) : cycSubMode === 'worm-pair' ? (
            <WormGearPairSection />
          ) : (
          <InspectorSection
            title="Cycloidal Pin-Wheel Reducer"
            meta={
              cycEval && (
                <Badge
                  variant={cycEval.result.undercutFree ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {cycEval.result.undercutFree
                    ? `${cycEval.result.reductionRatio}:1 · OK`
                    : 'CUSP / UNDERCUT'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Reducer Preset</span>
              <NativeSelect
                aria-label="Cycloidal Reducer Preset"
                value={cycPresetId}
                onChange={e => selectCycPreset(e.target.value as CycloidalPresetId)}
                className="h-7 text-[11px]"
              >
                {CYCLOIDAL_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Lobes z₁</span>
                <Input
                  type="number"
                  min="5"
                  max="39"
                  step="1"
                  value={lobeCount}
                  onChange={e => setLobeCount(Math.max(5, Number(e.target.value) || 11))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Pin R_p</span>
                <Input
                  type="number"
                  min="15"
                  step="2"
                  value={pinRadiusMm}
                  onChange={e => setPinRadiusMm(Math.max(15, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Ecc e (mm)</span>
                <Input
                  type="number"
                  min="0.4"
                  step="0.2"
                  value={eccentricityMm}
                  onChange={e => setEccentricityMm(Math.max(0.4, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Pin r_r</span>
                <Input
                  type="number"
                  min="1.5"
                  step="0.5"
                  value={rollerRadiusMm}
                  onChange={e => setRollerRadiusMm(Math.max(1.5, Number(e.target.value) || 4))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Thick b</span>
                <Input
                  type="number"
                  min="4"
                  step="2"
                  value={discThickMm}
                  onChange={e => setDiscThickMm(Math.max(4, Number(e.target.value) || 14))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>T_out (Nm)</span>
                <Input
                  type="number"
                  min="1"
                  step="10"
                  value={cycTorqueNm}
                  onChange={e => setCycTorqueNm(Math.max(1, Number(e.target.value) || 80))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={load3dCycloidalDisc}
              className="w-full"
            >
              Load 3D {cycInput.lobeCount}-Lobe Cycloidal Disc in Viewport
            </Button>

            {cycEval && (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                  <img
                    src={cycSvgUri}
                    alt="Cycloidal disc epitrochoid profile and housing ring pins"
                    className="block w-full"
                  />
                </div>
                <MetricGrid>
                  <MetricCard
                    label="Peak Hertz σ_H"
                    value={`${cycEval.result.maxHertzContactStressMpa.toFixed(0)} MPa`}
                  />
                  <MetricCard
                    label="Max Pin Force"
                    value={`${cycEval.result.maxPinContactForceN.toFixed(0)} N`}
                  />
                  <MetricCard
                    label="Pressure Angle"
                    value={`${cycEval.result.maxPressureAngleDeg.toFixed(1)}°`}
                  />
                  <MetricCard
                    label="Active Pins"
                    value={`${cycEval.result.activePinCount} / ${cycEval.result.ringPinCount}`}
                  />
                  <MetricCard
                    label="Disc OD / Root"
                    value={`${(cycEval.result.discOuterRadiusMm * 2).toFixed(1)} / ${(cycEval.result.discRootRadiusMm * 2).toFixed(1)} mm`}
                    wide
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
          )}
        </div>
      ) : tab === 'harmonic' ? (
        <div className="flex flex-col gap-2.5" data-harmonic-drive-panel="true">
          <InspectorSection
            title="Harmonic Strain-Wave Gear (Flexspline)"
            meta={
              harEval && (
                <Badge
                  variant={harEval.fatigueSafe ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {harEval.fatigueSafe
                    ? `SF ${harEval.fatigueSafetyFactor.toFixed(2)}× · ${harEval.reductionRatioMagnitude}:1`
                    : 'FLEX FATIGUE'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Harmonic Drive Preset</span>
              <NativeSelect
                aria-label="Harmonic Drive Preset"
                value={harPresetId}
                onChange={e => selectHarPreset(e.target.value as HarmonicPresetId)}
                className="h-7 text-[11px]"
              >
                {HARMONIC_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flex Teeth z_f</span>
                <Input
                  type="number"
                  min="60"
                  step="20"
                  value={flexTeeth}
                  onChange={e => setFlexTeeth(Math.max(60, Number(e.target.value) || 160))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Module m (mm)</span>
                <Input
                  type="number"
                  min="0.15"
                  step="0.05"
                  value={moduleMm}
                  onChange={e => setModuleMm(Math.max(0.15, Number(e.target.value) || 0.35))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rim Wall t_f (mm)</span>
                <Input
                  type="number"
                  min="0.25"
                  step="0.1"
                  value={wallThickMm}
                  onChange={e => setWallThickMm(Math.max(0.25, Number(e.target.value) || 0.8))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>T_out (N·m)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={harTorqueNm}
                  onChange={e => setHarTorqueNm(Math.max(1, Number(e.target.value) || 45))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {harEval && (
              <MetricGrid>
                <MetricCard
                  label="Flexspline σ_vM"
                  value={`${harEval.equivalentVonMisesStressMpa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Windup (arcmin)"
                  value={`${harEval.torsionalWindupArcmin.toFixed(2)}'` }
                />
                <MetricCard
                  label="Hoop Bend / Shear"
                  value={`${harEval.alternatingHoopBendingStressMpa.toFixed(0)} / ${harEval.cupTorsionalShearStressMpa.toFixed(0)} MPa`}
                  wide
                />
                <MetricCard
                  label="Output RPM"
                  value={`${harEval.outputSpeedRpm.toFixed(1)} RPM`}
                />
                <MetricCard
                  label="Ratchet Margin"
                  value={harEval.ratchetingMargin !== null ? `${harEval.ratchetingMargin.toFixed(1)}×` : '—'}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'rack-pinion' ? (
        <RackPinionSection onCommit={onCommit} />
      ) : (
        <CamKinematicsSection onCommit={onCommit} />
      )}
    </div>
  );
}

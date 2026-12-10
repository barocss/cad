import { useMemo, useState } from 'react';
import type {
  AsmeGasketMaterialId,
  HydrostaticCompensatorType,
} from '@barocss/cad-cae/mechanical';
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
  ASME_GASKET_OPTIONS,
  ELASTOMER_PRESETS,
  FLANGE_GASKET_PRESETS,
  GAS_SPRING_PRESETS,
  HYDROSTATIC_COMP_OPTIONS,
  HYDROSTATIC_PRESETS,
  evaluateElastomerPanel,
  evaluateFlangeGasketPanel,
  evaluateGasSpringPanel,
  evaluateHydrostaticPanel,
  getElastomerPreset,
  getFlangeGasketPreset,
  getGasSpringPreset,
  getHydrostaticPreset,
  type ElastomerPresetId,
  type FlangeGasketPresetId,
  type GasSpringPresetId,
  type HydrostaticPresetId,
} from './mountsSealsPanelModel';
import { OringGlandSection } from './OringGlandSection';
import { StandoffCouplingSection } from './StandoffCouplingSection';
import { BushingAnnularSnapSection } from './BushingAnnularSnapSection';

export interface MountsSealsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type MountsSealsTab = 'elastomer' | 'flange' | 'hydrostatic' | 'gas-spring';
type ElastomerSubMode = 'elastomer-cae' | 'bushing-snap' | 'hardware-3d';
type FlangeSealSubMode = 'asme-flange' | 'oring-gland';

export function MountsSealsLabPanel({ onCommit }: MountsSealsLabPanelProps) {
  const [tab, setTab] = useState<MountsSealsTab>('elastomer');
  const [elastSubMode, setElastSubMode] = useState<ElastomerSubMode>('elastomer-cae');
  const [flangeSubMode, setFlangeSubMode] = useState<FlangeSealSubMode>('asme-flange');

  // Elastomer Mount state
  const initElast = ELASTOMER_PRESETS[0];
  const [elastPresetId, setElastPresetId] = useState<ElastomerPresetId>(initElast.id);
  const [elastShoreA, setElastShoreA] = useState<number>(initElast.input.shoreA ?? 55);
  const [elastThickMm, setElastThickMm] = useState<number>(initElast.input.layerThicknessMm);
  const [elastLayers, setElastLayers] = useState<number>(initElast.input.layerCount ?? 1);
  const [elastLoadN, setElastLoadN] = useState<number>(initElast.input.staticAxialLoadN ?? 2400);

  // ASME Flange Gasket state
  const initFlg = FLANGE_GASKET_PRESETS[0];
  const [flgPresetId, setFlgPresetId] = useState<FlangeGasketPresetId>(initFlg.id);
  const [flgGasket, setFlgGasket] = useState<AsmeGasketMaterialId>(
    typeof initFlg.spec.gasket === 'string' ? initFlg.spec.gasket : initFlg.spec.gasket.id,
  );
  const [flgPMpa, setFlgPMpa] = useState<number>(initFlg.spec.designPressureMPa);
  const [flgBolts, setFlgBolts] = useState<number>(initFlg.spec.boltCount);
  const [flgBoltDia, setFlgBoltDia] = useState<number>(initFlg.spec.boltNominalDiameterMM);

  // Hydrostatic Bearing state
  const initHyd = HYDROSTATIC_PRESETS[0];
  const [hydPresetId, setHydPresetId] = useState<HydrostaticPresetId>(initHyd.id);
  const [hydComp, setHydComp] = useState<HydrostaticCompensatorType>(
    initHyd.input.compensator ?? 'capillary',
  );
  const [hydFilmUm, setHydFilmUm] = useState<number>(Math.round(initHyd.input.filmThicknessM * 1e6));
  const [hydSupplyBar, setHydSupplyBar] = useState<number>(
    Math.round(initHyd.input.supplyPressurePa / 1e5),
  );
  const [hydRpm, setHydRpm] = useState<number>(initHyd.input.speedRpm ?? 120);

  // Gas Spring & ISO 6358 Pneumatic state
  const initGs = GAS_SPRING_PRESETS[0];
  const [gsPresetId, setGsPresetId] = useState<GasSpringPresetId>(initGs.id);
  const [gsChargeBar, setGsChargeBar] = useState<number>(initGs.gasSpring.chargePressureBarAbs);
  const [gsStrokeMm, setGsStrokeMm] = useState<number>(initGs.gasSpring.strokeMm);
  const [gsTempC, setGsTempC] = useState<number>(initGs.gasSpring.operatingTempC ?? 20);
  const [gsP1Bar, setGsP1Bar] = useState<number>(
    Number((initGs.valve.upstreamPressurePa / 1e5).toFixed(1)),
  );

  const selectElastPreset = (id: ElastomerPresetId) => {
    const p = getElastomerPreset(id);
    setElastPresetId(p.id);
    setElastShoreA(p.input.shoreA ?? 55);
    setElastThickMm(p.input.layerThicknessMm);
    setElastLayers(p.input.layerCount ?? 1);
    setElastLoadN(p.input.staticAxialLoadN ?? 2400);
  };

  const selectFlgPreset = (id: FlangeGasketPresetId) => {
    const p = getFlangeGasketPreset(id);
    setFlgPresetId(p.id);
    setFlgGasket(typeof p.spec.gasket === 'string' ? p.spec.gasket : p.spec.gasket.id);
    setFlgPMpa(p.spec.designPressureMPa);
    setFlgBolts(p.spec.boltCount);
    setFlgBoltDia(p.spec.boltNominalDiameterMM);
  };

  const selectHydPreset = (id: HydrostaticPresetId) => {
    const p = getHydrostaticPreset(id);
    setHydPresetId(p.id);
    setHydComp(p.input.compensator ?? 'capillary');
    setHydFilmUm(Math.round(p.input.filmThicknessM * 1e6));
    setHydSupplyBar(Math.round(p.input.supplyPressurePa / 1e5));
    setHydRpm(p.input.speedRpm ?? 120);
  };

  const selectGsPreset = (id: GasSpringPresetId) => {
    const p = getGasSpringPreset(id);
    setGsPresetId(p.id);
    setGsChargeBar(p.gasSpring.chargePressureBarAbs);
    setGsStrokeMm(p.gasSpring.strokeMm);
    setGsTempC(p.gasSpring.operatingTempC ?? 20);
    setGsP1Bar(Number((p.valve.upstreamPressurePa / 1e5).toFixed(1)));
  };

  const elastRes = useMemo(() => {
    try {
      const base = getElastomerPreset(elastPresetId).input;
      return evaluateElastomerPanel({
        ...base,
        shoreA: Math.min(85, Math.max(30, elastShoreA)),
        layerThicknessMm: Math.max(3, elastThickMm),
        layerCount: Math.max(1, Math.min(12, Math.round(elastLayers))),
        staticAxialLoadN: Math.max(50, elastLoadN),
      });
    } catch {
      return null;
    }
  }, [elastPresetId, elastShoreA, elastThickMm, elastLayers, elastLoadN]);

  const flgRes = useMemo(() => {
    try {
      const base = getFlangeGasketPreset(flgPresetId).spec;
      return evaluateFlangeGasketPanel({
        ...base,
        gasket: flgGasket,
        designPressureMPa: Math.max(0.1, flgPMpa),
        boltCount: Math.max(4, Math.round(flgBolts)),
        boltNominalDiameterMM: Math.max(8, flgBoltDia),
      });
    } catch {
      return null;
    }
  }, [flgPresetId, flgGasket, flgPMpa, flgBolts, flgBoltDia]);

  const hydRes = useMemo(() => {
    try {
      const base = getHydrostaticPreset(hydPresetId).input;
      return evaluateHydrostaticPanel({
        ...base,
        compensator: hydComp,
        filmThicknessM: Math.max(10, hydFilmUm) * 1e-6,
        supplyPressurePa: Math.max(5, hydSupplyBar) * 1e5,
        speedRpm: Math.max(0, hydRpm),
      });
    } catch {
      return null;
    }
  }, [hydPresetId, hydComp, hydFilmUm, hydSupplyBar, hydRpm]);

  const gsRes = useMemo(() => {
    try {
      const base = getGasSpringPreset(gsPresetId);
      const rodAreaMm2 = (Math.PI / 4) * base.gasSpring.rodDiameterMm ** 2;
      const maxSafeStroke = Math.floor((base.gasSpring.deadGasVolumeCm3 * 1000 * 0.72) / rodAreaMm2);
      const stroke = Math.max(20, Math.min(maxSafeStroke, gsStrokeMm));
      return evaluateGasSpringPanel(
        {
          ...base.gasSpring,
          chargePressureBarAbs: Math.max(5, gsChargeBar),
          strokeMm: stroke,
          operatingTempC: Math.min(100, Math.max(-40, gsTempC)),
        },
        {
          ...base.valve,
          upstreamPressurePa: Math.max(1.5, gsP1Bar) * 1e5,
        },
      );
    } catch {
      return null;
    }
  }, [gsPresetId, gsChargeBar, gsStrokeMm, gsTempC, gsP1Bar]);

  // Gas spring compression vs extension hysteresis curve SVG
  const gsSvg = useMemo(() => {
    if (!gsRes || gsRes.gasSpring.curve.length < 2) return null;
    const pts = gsRes.gasSpring.curve;
    const maxS = Math.max(pts[pts.length - 1].strokeMm, 1);
    const maxF = Math.max(...pts.map(p => p.compressionForceN), 10) * 1.08;
    const toX = (s: number) => 18 + (s / maxS) * 224;
    const toY = (f: number) => 78 - (f / maxF) * 66;
    const compLine = pts.map(p => `${toX(p.strokeMm).toFixed(1)},${toY(p.compressionForceN).toFixed(1)}`).join(' ');
    const extLine = pts.map(p => `${toX(p.strokeMm).toFixed(1)},${toY(p.extensionForceN).toFixed(1)}`).join(' ');
    return { compLine, extLine };
  }, [gsRes]);

  return (
    <div className="flex flex-col gap-2.5" data-mounts-seals-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'elastomer'}
          onClick={() => setTab('elastomer')}
          cadTabId="ms-elastomer"
        >
          Elastomer
        </DockTab>
        <DockTab active={tab === 'flange'} onClick={() => setTab('flange')} cadTabId="ms-flange">
          Flange
        </DockTab>
        <DockTab
          active={tab === 'hydrostatic'}
          onClick={() => setTab('hydrostatic')}
          cadTabId="ms-hydro"
        >
          Hydro
        </DockTab>
        <DockTab
          active={tab === 'gas-spring'}
          onClick={() => setTab('gas-spring')}
          cadTabId="ms-gas"
        >
          Gas Spr
        </DockTab>
      </DockTabs>

      {tab === 'elastomer' ? (
        <div className="flex flex-col gap-2.5" data-elastomer-mount-panel="true">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={elastSubMode === 'elastomer-cae' ? 'secondary' : 'outline'}
              onClick={() => setElastSubMode('elastomer-cae')}
              data-cad-tab="ms-sub-elastomer"
            >
              Pad CAE
            </Button>
            <Button
              type="button"
              size="xs"
              variant={elastSubMode === 'bushing-snap' ? 'secondary' : 'outline'}
              onClick={() => setElastSubMode('bushing-snap')}
              data-cad-tab="ms-sub-bushing-snap"
            >
              Bushing/Snap
            </Button>
            <Button
              type="button"
              size="xs"
              variant={elastSubMode === 'hardware-3d' ? 'secondary' : 'outline'}
              onClick={() => setElastSubMode('hardware-3d')}
              data-cad-tab="ms-sub-hardware"
            >
              Hardware
            </Button>
          </div>
          {elastSubMode === 'hardware-3d' ? (
            <StandoffCouplingSection onCommit={onCommit} />
          ) : elastSubMode === 'bushing-snap' ? (
            <BushingAnnularSnapSection />
          ) : (
            <>
              <InspectorSection
            title="Gent-Lindley Bonded Elastomer Mount"
            meta={
              elastRes && (
                <Badge
                  variant={elastRes.staticStrainSafe ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {elastRes.staticStrainSafe
                    ? `S=${elastRes.shapeFactorS.toFixed(2)} · OK`
                    : 'OVER STRAIN'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Vibration Isolator Preset</span>
              <NativeSelect
                aria-label="Elastomer Mount Preset"
                value={elastPresetId}
                onChange={e => selectElastPreset(e.target.value as ElastomerPresetId)}
                className="h-7 text-[11px]"
              >
                {ELASTOMER_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Durometer (Shore A)</span>
                <Input
                  type="number"
                  min="30"
                  max="85"
                  step="5"
                  value={elastShoreA}
                  onChange={e => setElastShoreA(Number(e.target.value) || 55)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Layer t (mm)</span>
                <Input
                  type="number"
                  min="3"
                  max="60"
                  step="2"
                  value={elastThickMm}
                  onChange={e => setElastThickMm(Number(e.target.value) || 20)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Shimmed Layers</span>
                <Input
                  type="number"
                  min="1"
                  max="12"
                  step="1"
                  value={elastLayers}
                  onChange={e => setElastLayers(Number(e.target.value) || 1)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Axial Load (N)</span>
                <Input
                  type="number"
                  min="100"
                  max="100000"
                  step="200"
                  value={elastLoadN}
                  onChange={e => setElastLoadN(Number(e.target.value) || 2400)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {elastRes && (
            <MetricGrid>
              <MetricCard
                label="Comp Stiff k_c"
                value={`${elastRes.compressionStiffnessNPerMm.toFixed(0)} N/mm`}
              />
              <MetricCard
                label="Shear Stiff k_s"
                value={`${elastRes.shearStiffnessNPerMm.toFixed(0)} N/mm`}
              />
              <MetricCard label="Ratio k_c/k_s" value={`${elastRes.compressionToShearRatio.toFixed(1)}×`} />
              <MetricCard
                label="Axial Nat f_n"
                value={
                  elastRes.axialNaturalFreqHz != null
                    ? `${elastRes.axialNaturalFreqHz.toFixed(1)} Hz`
                    : '—'
                }
              />
              <MetricCard
                label="Axial Defl"
                value={
                  elastRes.axialDeflectionMm != null
                    ? `${elastRes.axialDeflectionMm.toFixed(2)} mm`
                    : '—'
                }
              />
              <MetricCard
                label="Axial Strain"
                value={
                  elastRes.axialStrainPercent != null
                    ? `${elastRes.axialStrainPercent.toFixed(1)}%`
                    : '—'
                }
              />
            </MetricGrid>
          )}
            </>
          )}
        </div>
      ) : tab === 'flange' ? (
        <div className="flex flex-col gap-2.5" data-asme-flange-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={flangeSubMode === 'asme-flange' ? 'secondary' : 'outline'}
              onClick={() => setFlangeSubMode('asme-flange')}
            >
              ASME Flange
            </Button>
            <Button
              type="button"
              size="xs"
              variant={flangeSubMode === 'oring-gland' ? 'secondary' : 'outline'}
              onClick={() => setFlangeSubMode('oring-gland')}
            >
              AS568 O-Ring
            </Button>
          </div>
          {flangeSubMode === 'oring-gland' ? (
            <OringGlandSection onCommit={onCommit} />
          ) : (
          <>
          <InspectorSection
            title="ASME VIII App. 2 Bolted Flange"
            meta={
              flgRes && (
                <Badge
                  variant={
                    flgRes.passesBoltAreaCheck && flgRes.passesGasketCrushCheck
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {flgRes.passesBoltAreaCheck && flgRes.passesGasketCrushCheck
                    ? `UTIL ${(flgRes.boltAreaUtilization * 100).toFixed(0)}%`
                    : 'CHECK FAIL'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flange Class Preset</span>
              <NativeSelect
                aria-label="Flange Gasket Preset"
                value={flgPresetId}
                onChange={e => selectFlgPreset(e.target.value as FlangeGasketPresetId)}
                className="h-7 text-[11px]"
              >
                {FLANGE_GASKET_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>ASME Table 2-5.1 Gasket</span>
              <NativeSelect
                aria-label="ASME Gasket Material"
                value={flgGasket}
                onChange={e => setFlgGasket(e.target.value as AsmeGasketMaterialId)}
                className="h-7 text-[11px]"
              >
                {ASME_GASKET_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Press P (MPa)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="25"
                  step="0.5"
                  value={flgPMpa}
                  onChange={e => setFlgPMpa(Number(e.target.value) || 4)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stud Count</span>
                <Input
                  type="number"
                  min="4"
                  max="48"
                  step="4"
                  value={flgBolts}
                  onChange={e => setFlgBolts(Number(e.target.value) || 12)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bolt Ø (mm)</span>
                <Input
                  type="number"
                  min="10"
                  max="64"
                  step="2"
                  value={flgBoltDia}
                  onChange={e => setFlgBoltDia(Number(e.target.value) || 20)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {flgRes && (
            <MetricGrid>
              <MetricCard
                label="Oper Wm1"
                value={`${(flgRes.operatingBoltLoadWm1N / 1000).toFixed(0)} kN`}
              />
              <MetricCard
                label="Seat Wm2"
                value={`${(flgRes.seatingBoltLoadWm2N / 1000).toFixed(0)} kN`}
              />
              <MetricCard
                label="Bolt Area Util"
                value={`${(flgRes.boltAreaUtilization * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Crush SF"
                value={`${flgRes.gasketCrushSafetyFactor.toFixed(2)}`}
              />
              <MetricCard
                label="Stud Preload"
                value={`${(flgRes.targetPreloadPerBoltN / 1000).toFixed(1)} kN`}
              />
              <MetricCard
                label="Stud Torque"
                value={`${flgRes.targetTorquePerBoltNm.toFixed(0)} N·m`}
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      ) : tab === 'hydrostatic' ? (
        <div className="flex flex-col gap-2.5" data-hydrostatic-bearing-panel="true">
          <InspectorSection
            title="Hydrostatic Thrust Pad Bearing"
            meta={
              hydRes && (
                <Badge
                  variant={hydRes.optimalThermalBand ? 'secondary' : 'outline'}
                  className="font-mono text-[10px]"
                >
                  Hf/Hp {hydRes.powerRatioHfOverHp.toFixed(2)}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Hydrostatic Pad Preset</span>
              <NativeSelect
                aria-label="Hydrostatic Pad Preset"
                value={hydPresetId}
                onChange={e => selectHydPreset(e.target.value as HydrostaticPresetId)}
                className="h-7 text-[11px]"
              >
                {HYDROSTATIC_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flow Compensator Restrictor</span>
              <NativeSelect
                aria-label="Hydrostatic Compensator"
                value={hydComp}
                onChange={e => setHydComp(e.target.value as HydrostaticCompensatorType)}
                className="h-7 text-[11px]"
              >
                {HYDROSTATIC_COMP_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Film h (µm)</span>
                <Input
                  type="number"
                  min="10"
                  max="150"
                  step="5"
                  value={hydFilmUm}
                  onChange={e => setHydFilmUm(Number(e.target.value) || 40)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Supply (bar)</span>
                <Input
                  type="number"
                  min="5"
                  max="200"
                  step="5"
                  value={hydSupplyBar}
                  onChange={e => setHydSupplyBar(Number(e.target.value) || 40)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Speed (RPM)</span>
                <Input
                  type="number"
                  min="0"
                  max="5000"
                  step="50"
                  value={hydRpm}
                  onChange={e => setHydRpm(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {hydRes && (
            <MetricGrid>
              <MetricCard
                label="Load Cap"
                value={`${(hydRes.loadCapacityN / 1000).toFixed(1)} kN`}
              />
              <MetricCard
                label="Film Stiffness"
                value={`${hydRes.filmStiffnessNPerUm.toFixed(0)} N/µm`}
              />
              <MetricCard label="Oil Flow" value={`${hydRes.oilFlowRateLpm.toFixed(2)} L/m`} />
              <MetricCard label="Total Loss" value={`${hydRes.totalPowerLossW.toFixed(0)} W`} />
              <MetricCard label="Oil ΔT" value={`+${hydRes.oilTempRiseC.toFixed(2)} °C`} />
              <MetricCard
                label="Restrictor Ø"
                value={
                  hydRes.requiredCapillaryDiameterMm != null
                    ? `Cap ${hydRes.requiredCapillaryDiameterMm.toFixed(2)} mm`
                    : hydRes.requiredOrificeDiameterMm != null
                      ? `Orif ${hydRes.requiredOrificeDiameterMm.toFixed(2)} mm`
                      : 'Const-Q'
                }
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-gas-spring-panel="true">
          <InspectorSection
            title="N₂ Gas Spring &amp; ISO 6358 Flow"
            meta={
              gsRes && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  K={gsRes.gasSpring.progressionRatioK.toFixed(2)} ·{' '}
                  {gsRes.valve.regime.toUpperCase()}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gas Spring &amp; Valve Preset</span>
              <NativeSelect
                aria-label="Gas Spring Preset"
                value={gsPresetId}
                onChange={e => selectGsPreset(e.target.value as GasSpringPresetId)}
                className="h-7 text-[11px]"
              >
                {GAS_SPRING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Charge P₁ (bar)</span>
                <Input
                  type="number"
                  min="10"
                  max="200"
                  step="5"
                  value={gsChargeBar}
                  onChange={e => setGsChargeBar(Number(e.target.value) || 55)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stroke S (mm)</span>
                <Input
                  type="number"
                  min="20"
                  max="400"
                  step="10"
                  value={gsStrokeMm}
                  onChange={e => setGsStrokeMm(Number(e.target.value) || 160)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Oper Temp (°C)</span>
                <Input
                  type="number"
                  min="-30"
                  max="90"
                  step="5"
                  value={gsTempC}
                  onChange={e => setGsTempC(Number(e.target.value) || 20)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Valve P₁ (bar)</span>
                <Input
                  type="number"
                  min="1.5"
                  max="16"
                  step="0.5"
                  value={gsP1Bar}
                  onChange={e => setGsP1Bar(Number(e.target.value) || 6)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {gsSvg && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Force-Stroke Hysteresis (Comp vs Ext)</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    {gsRes?.gasSpring.storedEnergyJ.toFixed(1)} J
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 88"
                  className="h-[80px] w-full"
                  role="img"
                  aria-label="Gas spring force-stroke hysteresis curve"
                >
                  <line x1="18" y1="78" x2="244" y2="78" stroke="currentColor" strokeOpacity="0.25" />
                  <line x1="18" y1="10" x2="18" y2="78" stroke="currentColor" strokeOpacity="0.25" />
                  <polyline
                    points={gsSvg.compLine}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.8"
                  />
                  <polyline
                    points={gsSvg.extLine}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.5"
                    strokeDasharray="3 2"
                  />
                  <text x="20" y="86" fill="currentColor" fillOpacity="0.6" fontSize="8">
                    0 mm
                  </text>
                  <text
                    x="244"
                    y="86"
                    textAnchor="end"
                    fill="currentColor"
                    fillOpacity="0.6"
                    fontSize="8"
                  >
                    Full Stroke ({gsStrokeMm} mm)
                  </text>
                </svg>
              </div>
            )}
          </InspectorSection>

          {gsRes && (
            <MetricGrid>
              <MetricCard
                label="Ext Force F₁"
                value={`${gsRes.gasSpring.extendedForceF1N.toFixed(0)} N`}
              />
              <MetricCard
                label="Comp Force F₂"
                value={`${gsRes.gasSpring.compressedForceF2N.toFixed(0)} N`}
              />
              <MetricCard
                label="Progression K"
                value={`${gsRes.gasSpring.progressionRatioK.toFixed(2)}×`}
              />
              <MetricCard
                label="ISO 6358 Q"
                value={`${gsRes.valve.standardFlowSlpm.toFixed(0)} SLPM`}
              />
            </MetricGrid>
          )}
        </div>
      )}
    </div>
  );
}

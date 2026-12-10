import { useMemo, useState } from 'react';
import type { ColdFormedSteelGrade, CraneServiceClass } from '@barocss/cad-cae/structural';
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
  CFS_GRADE_OPTIONS,
  CFS_PRESETS,
  CRANE_GIRDER_PRESETS,
  CRANE_SERVICE_OPTIONS,
  PLATE_SHEAR_PRESETS,
  WEB_CRIPPLING_PRESETS,
  evaluateCfsPanel,
  evaluateCraneGirderPanel,
  evaluatePlateShearPanel,
  evaluateWebCripplingPanel,
  getCfsPreset,
  getCraneGirderPreset,
  getPlateShearPreset,
  getWebCripplingPreset,
  type CfsPresetId,
  type CraneGirderPresetId,
  type PlateShearPresetId,
  type WebCripplingPresetId,
} from './girdersCfsPanelModel';
import { ThinWallTorsionSection } from './ThinWallTorsionSection';

export interface GirdersCfsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type GirdersCfsTab = 'crane' | 'plate-shear' | 'web-crip' | 'cfs';

const WEB_LIMIT_LABELS = {
  web_local_yielding: 'LOCAL YIELD (§J10.2)',
  web_local_crippling: 'CRIPPLING (§J10.3)',
  web_compression_buckling: 'BUCKLING (§J10.5)',
} as const;

export function GirdersCfsLabPanel(_props: GirdersCfsLabPanelProps) {
  const [tab, setTab] = useState<GirdersCfsTab>('crane');
  const [cfsSubMode, setCfsSubMode] = useState<'cfs' | 'thinwall'>('cfs');

  // Crane Runway Girder state
  const initCrane = CRANE_GIRDER_PRESETS[0];
  const [cranePresetId, setCranePresetId] = useState<CraneGirderPresetId>(initCrane.id);
  const [craneClass, setCraneClass] = useState<CraneServiceClass>(
    initCrane.input.serviceClass ?? 'pendant-light',
  );
  const [craneSpanM, setCraneSpanM] = useState<number>(initCrane.input.spanM);
  const [craneWheelKn, setCraneWheelKn] = useState<number>(initCrane.input.maxStaticWheelLoadKN);
  const [craneSpacingM, setCraneSpacingM] = useState<number>(initCrane.input.wheelSpacingM);

  // Plate Girder Shear TFA state
  const initShear = PLATE_SHEAR_PRESETS[0];
  const [shearPresetId, setShearPresetId] = useState<PlateShearPresetId>(initShear.id);
  const [shearWebH, setShearWebH] = useState<number>(initShear.input.webDepthMm);
  const [shearWebTw, setShearWebTw] = useState<number>(initShear.input.webThicknessMm);
  const [shearSpacingA, setShearSpacingA] = useState<number>(initShear.input.stiffenerSpacingMm);
  const [shearVuKn, setShearVuKn] = useState<number>(initShear.input.appliedShearVuKn ?? 2100);

  // Web Crippling state
  const initCrip = WEB_CRIPPLING_PRESETS[0];
  const [cripPresetId, setCripPresetId] = useState<WebCripplingPresetId>(initCrip.id);
  const [cripLbMm, setCripLbMm] = useState<number>(initCrip.input.bearingLengthLbMm);
  const [cripXEndMm, setCripXEndMm] = useState<number>(initCrip.input.distanceFromMemberEndMm);
  const [cripRuKn, setCripRuKn] = useState<number>(initCrip.input.factoredLoadKn);
  const [cripTwMm, setCripTwMm] = useState<number>(initCrip.input.webThicknessMm);

  // AISI S100 Cold-Formed Steel C-Section state
  const initCfs = CFS_PRESETS[0];
  const [cfsPresetId, setCfsPresetId] = useState<CfsPresetId>(initCfs.id);
  const [cfsGrade, setCfsGrade] = useState<Exclude<ColdFormedSteelGrade, 'custom'>>(
    initCfs.input.grade && initCfs.input.grade !== 'custom' ? initCfs.input.grade : 'grade50',
  );
  const [cfsDepthMm, setCfsDepthMm] = useState<number>(initCfs.input.depthMm);
  const [cfsThickMm, setCfsThickMm] = useState<number>(initCfs.input.thicknessMm);
  const [cfsLipMm, setCfsLipMm] = useState<number>(initCfs.input.lipLengthMm);
  const [cfsMomentKnM, setCfsMomentKnM] = useState<number>(initCfs.input.appliedMomentKnM ?? 5.5);

  const selectCranePreset = (id: CraneGirderPresetId) => {
    const p = getCraneGirderPreset(id);
    setCranePresetId(p.id);
    setCraneClass(p.input.serviceClass ?? 'pendant-light');
    setCraneSpanM(p.input.spanM);
    setCraneWheelKn(p.input.maxStaticWheelLoadKN);
    setCraneSpacingM(p.input.wheelSpacingM);
  };

  const selectShearPreset = (id: PlateShearPresetId) => {
    const p = getPlateShearPreset(id);
    setShearPresetId(p.id);
    setShearWebH(p.input.webDepthMm);
    setShearWebTw(p.input.webThicknessMm);
    setShearSpacingA(p.input.stiffenerSpacingMm);
    setShearVuKn(p.input.appliedShearVuKn ?? 1500);
  };

  const selectCripPreset = (id: WebCripplingPresetId) => {
    const p = getWebCripplingPreset(id);
    setCripPresetId(p.id);
    setCripLbMm(p.input.bearingLengthLbMm);
    setCripXEndMm(p.input.distanceFromMemberEndMm);
    setCripRuKn(p.input.factoredLoadKn);
    setCripTwMm(p.input.webThicknessMm);
  };

  const selectCfsPreset = (id: CfsPresetId) => {
    const p = getCfsPreset(id);
    setCfsPresetId(p.id);
    setCfsGrade(p.input.grade && p.input.grade !== 'custom' ? p.input.grade : 'grade50');
    setCfsDepthMm(p.input.depthMm);
    setCfsThickMm(p.input.thicknessMm);
    setCfsLipMm(p.input.lipLengthMm);
    setCfsMomentKnM(p.input.appliedMomentKnM ?? 5.5);
  };

  const craneRes = useMemo(() => {
    try {
      const base = getCraneGirderPreset(cranePresetId).input;
      const span = Math.max(3, craneSpanM);
      return evaluateCraneGirderPanel({
        ...base,
        serviceClass: craneClass,
        spanM: span,
        maxStaticWheelLoadKN: Math.max(10, craneWheelKn),
        wheelSpacingM: Math.min(span * 0.8, Math.max(0.8, craneSpacingM)),
      });
    } catch {
      return null;
    }
  }, [cranePresetId, craneClass, craneSpanM, craneWheelKn, craneSpacingM]);

  const shearRes = useMemo(() => {
    try {
      const base = getPlateShearPreset(shearPresetId).input;
      return evaluatePlateShearPanel({
        ...base,
        webDepthMm: Math.max(200, shearWebH),
        webThicknessMm: Math.max(4, shearWebTw),
        stiffenerSpacingMm: Math.max(250, shearSpacingA),
        appliedShearVuKn: Math.max(10, shearVuKn),
      });
    } catch {
      return null;
    }
  }, [shearPresetId, shearWebH, shearWebTw, shearSpacingA, shearVuKn]);

  const cripRes = useMemo(() => {
    try {
      const base = getWebCripplingPreset(cripPresetId).input;
      return evaluateWebCripplingPanel({
        ...base,
        bearingLengthLbMm: Math.max(30, cripLbMm),
        distanceFromMemberEndMm: Math.max(0, cripXEndMm),
        factoredLoadKn: Math.max(10, cripRuKn),
        webThicknessMm: Math.max(4, cripTwMm),
      });
    } catch {
      return null;
    }
  }, [cripPresetId, cripLbMm, cripXEndMm, cripRuKn, cripTwMm]);

  const cfsRes = useMemo(() => {
    try {
      const base = getCfsPreset(cfsPresetId).input;
      return evaluateCfsPanel({
        ...base,
        grade: cfsGrade,
        depthMm: Math.max(60, cfsDepthMm),
        thicknessMm: Math.max(0.7, cfsThickMm),
        lipLengthMm: Math.max(0, cfsLipMm),
        appliedMomentKnM: Math.max(0.1, cfsMomentKnM),
      });
    } catch {
      return null;
    }
  }, [cfsPresetId, cfsGrade, cfsDepthMm, cfsThickMm, cfsLipMm, cfsMomentKnM]);

  return (
    <div className="flex flex-col gap-2.5" data-girders-cfs-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'crane'} onClick={() => setTab('crane')} cadTabId="gc-crane">
          Crane
        </DockTab>
        <DockTab
          active={tab === 'plate-shear'}
          onClick={() => setTab('plate-shear')}
          cadTabId="gc-shear"
        >
          Shear TFA
        </DockTab>
        <DockTab
          active={tab === 'web-crip'}
          onClick={() => setTab('web-crip')}
          cadTabId="gc-crip"
        >
          Web Crip
        </DockTab>
        <DockTab active={tab === 'cfs'} onClick={() => setTab('cfs')} cadTabId="gc-cfs">
          AISI CFS
        </DockTab>
      </DockTabs>

      {tab === 'crane' ? (
        <div className="flex flex-col gap-2.5" data-crane-girder-panel="true">
          <InspectorSection
            title="AISC DG7 Overhead Crane Runway"
            meta={
              craneRes && (
                <Badge
                  variant={craneRes.overallCompliant ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {craneRes.overallCompliant
                    ? `PASS · L/${Math.round(craneRes.verticalDeflectionSpanRatio)}`
                    : `CHECK FAIL`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crane Runway Preset</span>
              <NativeSelect
                aria-label="Crane Girder Preset"
                value={cranePresetId}
                onChange={e => selectCranePreset(e.target.value as CraneGirderPresetId)}
                className="h-7 text-[11px]"
              >
                {CRANE_GIRDER_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>CMAA Service Class</span>
              <NativeSelect
                aria-label="Crane Service Class"
                value={craneClass}
                onChange={e => setCraneClass(e.target.value as CraneServiceClass)}
                className="h-7 text-[11px]"
              >
                {CRANE_SERVICE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Span L (m)</span>
                <Input
                  type="number"
                  min="3"
                  max="24"
                  step="0.5"
                  value={craneSpanM}
                  onChange={e => setCraneSpanM(Number(e.target.value) || 9)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Wheel (kN)</span>
                <Input
                  type="number"
                  min="15"
                  max="800"
                  step="10"
                  value={craneWheelKn}
                  onChange={e => setCraneWheelKn(Number(e.target.value) || 85)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Wheel a (m)</span>
                <Input
                  type="number"
                  min="1"
                  max="10"
                  step="0.2"
                  value={craneSpacingM}
                  onChange={e => setCraneSpacingM(Number(e.target.value) || 3.2)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {craneRes && (
            <MetricGrid>
              <MetricCard label="Max M_x" value={`${craneRes.totalMomentXKNM.toFixed(0)} kN·m`} />
              <MetricCard label="Max Shear V" value={`${craneRes.maxSupportShearKN.toFixed(0)} kN`} />
              <MetricCard
                label="Biaxial Ratio"
                value={`${(craneRes.biaxialInteractionRatio * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Vert Defl"
                value={`${craneRes.verticalDeflectionMM.toFixed(1)} mm (L/${Math.round(craneRes.verticalDeflectionSpanRatio)})`}
              />
              <MetricCard
                label="Lat Defl"
                value={`${craneRes.horizontalDeflectionMM.toFixed(1)} mm (L/${Math.round(craneRes.horizontalDeflectionSpanRatio)})`}
              />
              <MetricCard
                label="Side / Brake"
                value={`${craneRes.lateralForcePerWheelKN.toFixed(1)} / ${craneRes.longitudinalTractiveForceKN.toFixed(1)} kN`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'plate-shear' ? (
        <div className="flex flex-col gap-2.5" data-plate-shear-panel="true">
          <InspectorSection
            title="AISC Ch. G Plate Girder Shear (TFA)"
            meta={
              shearRes && (
                <Badge
                  variant={shearRes.passesAllChecks ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {shearRes.passesAllChecks
                    ? `PASS ${(shearRes.shearUtilization * 100).toFixed(0)}%`
                    : `OVER ${(shearRes.shearUtilization * 100).toFixed(0)}%`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Plate Girder Panel Preset</span>
              <NativeSelect
                aria-label="Plate Shear Preset"
                value={shearPresetId}
                onChange={e => selectShearPreset(e.target.value as PlateShearPresetId)}
                className="h-7 text-[11px]"
              >
                {PLATE_SHEAR_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Web Depth h (mm)</span>
                <Input
                  type="number"
                  min="250"
                  max="3500"
                  step="50"
                  value={shearWebH}
                  onChange={e => setShearWebH(Number(e.target.value) || 1600)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Web t_w (mm)</span>
                <Input
                  type="number"
                  min="5"
                  max="40"
                  step="1"
                  value={shearWebTw}
                  onChange={e => setShearWebTw(Number(e.target.value) || 12)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stiffener a (mm)</span>
                <Input
                  type="number"
                  min="300"
                  max="6000"
                  step="100"
                  value={shearSpacingA}
                  onChange={e => setShearSpacingA(Number(e.target.value) || 2000)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Shear V_u (kN)</span>
                <Input
                  type="number"
                  min="50"
                  max="10000"
                  step="100"
                  value={shearVuKn}
                  onChange={e => setShearVuKn(Number(e.target.value) || 2000)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {shearRes && (
            <MetricGrid>
              <MetricCard label="Design φVn" value={`${shearRes.designShearPhiVnKn.toFixed(0)} kN`} />
              <MetricCard
                label="TFA Boost"
                value={`+${shearRes.tensionFieldContributionKn.toFixed(0)} kN`}
              />
              <MetricCard label="Web h/t_w" value={shearRes.webSlendernessHOverTw.toFixed(1)} />
              <MetricCard
                label="k_v / C_v2"
                value={`${shearRes.plateBucklingCoeffKv.toFixed(2)} / ${shearRes.shearBucklingCoeffCv2.toFixed(3)}`}
              />
              <MetricCard
                label="Min Stiff I_st"
                value={`${(shearRes.requiredStiffenerInertiaIstMinMm4 / 1e6).toFixed(2)}×10⁶ mm⁴`}
                wide
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'web-crip' ? (
        <div className="flex flex-col gap-2.5" data-web-crippling-panel="true">
          <InspectorSection
            title="AISC §J10 Web Yielding &amp; Crippling"
            meta={
              cripRes && (
                <Badge
                  variant={cripRes.stiffenerRequired ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {cripRes.stiffenerRequired
                    ? 'STIFFENER REQ'
                    : `UNREINF OK ${(cripRes.utilizationRatio * 100).toFixed(0)}%`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Concentrated Bearing Preset</span>
              <NativeSelect
                aria-label="Web Crippling Preset"
                value={cripPresetId}
                onChange={e => selectCripPreset(e.target.value as WebCripplingPresetId)}
                className="h-7 text-[11px]"
              >
                {WEB_CRIPPLING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bearing l_b (mm)</span>
                <Input
                  type="number"
                  min="30"
                  max="500"
                  step="10"
                  value={cripLbMm}
                  onChange={e => setCripLbMm(Number(e.target.value) || 150)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>End Dist x (mm)</span>
                <Input
                  type="number"
                  min="0"
                  max="2000"
                  step="50"
                  value={cripXEndMm}
                  onChange={e => setCripXEndMm(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load R_u (kN)</span>
                <Input
                  type="number"
                  min="20"
                  max="4000"
                  step="20"
                  value={cripRuKn}
                  onChange={e => setCripRuKn(Number(e.target.value) || 600)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Web t_w (mm)</span>
                <Input
                  type="number"
                  min="5"
                  max="35"
                  step="0.5"
                  value={cripTwMm}
                  onChange={e => setCripTwMm(Number(e.target.value) || 10)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cripRes && (
            <MetricGrid>
              <MetricCard label="Yield φRn" value={`${cripRes.phiRnWebYieldingKn.toFixed(0)} kN`} />
              <MetricCard label="Crip φRn" value={`${cripRes.phiRnWebCripplingKn.toFixed(0)} kN`} />
              <MetricCard
                label="Buckle φRn"
                value={
                  cripRes.phiRnWebBucklingKn != null
                    ? `${cripRes.phiRnWebBucklingKn.toFixed(0)} kN`
                    : 'N/A'
                }
              />
              <MetricCard
                label="Req Stiff A_pb"
                value={`${cripRes.requiredStiffenerBearingAreaMm2.toFixed(0)} mm²`}
              />
              <MetricCard
                label="Governing Limit"
                value={WEB_LIMIT_LABELS[cripRes.governingLimitState]}
                wide
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-cfs-csection-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={cfsSubMode === 'cfs' ? 'secondary' : 'outline'}
              onClick={() => setCfsSubMode('cfs')}
              data-cad-tab="gc-sub-cfs"
            >
              AISI CFS
            </Button>
            <Button
              type="button"
              size="xs"
              variant={cfsSubMode === 'thinwall' ? 'secondary' : 'outline'}
              onClick={() => setCfsSubMode('thinwall')}
              data-cad-tab="gc-sub-thinwall"
            >
              Thin-Wall J
            </Button>
          </div>
          {cfsSubMode === 'thinwall' ? (
            <ThinWallTorsionSection />
          ) : (
          <>
          <InspectorSection
            title="AISI S100 Cold-Formed C-Section"
            meta={
              cfsRes && (
                <Badge
                  variant={cfsRes.passesDesign ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {cfsRes.passesDesign
                    ? `PASS ${(cfsRes.combinedUtilization * 100).toFixed(0)}%`
                    : `OVER ${(cfsRes.combinedUtilization * 100).toFixed(0)}%`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Cold-Formed Stud / Purlin Preset</span>
              <NativeSelect
                aria-label="CFS Section Preset"
                value={cfsPresetId}
                onChange={e => selectCfsPreset(e.target.value as CfsPresetId)}
                className="h-7 text-[11px]"
              >
                {CFS_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>ASTM Sheet Steel Grade</span>
              <NativeSelect
                aria-label="CFS Steel Grade"
                value={cfsGrade}
                onChange={e => setCfsGrade(e.target.value as Exclude<ColdFormedSteelGrade, 'custom'>)}
                className="h-7 text-[11px]"
              >
                {CFS_GRADE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Depth D (mm)</span>
                <Input
                  type="number"
                  min="60"
                  max="400"
                  step="10"
                  value={cfsDepthMm}
                  onChange={e => setCfsDepthMm(Number(e.target.value) || 203)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bare t (mm)</span>
                <Input
                  type="number"
                  min="0.7"
                  max="4.0"
                  step="0.1"
                  value={cfsThickMm}
                  onChange={e => setCfsThickMm(Number(e.target.value) || 1.44)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Lip d (mm; 0=Track)</span>
                <Input
                  type="number"
                  min="0"
                  max="40"
                  step="2"
                  value={cfsLipMm}
                  onChange={e => setCfsLipMm(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Moment M_u (kN·m)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="60"
                  step="0.5"
                  value={cfsMomentKnM}
                  onChange={e => setCfsMomentKnM(Number(e.target.value) || 5.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cfsRes && (
            <MetricGrid>
              <MetricCard
                label="Design φMn"
                value={`${cfsRes.designMomentPhiMnKnM.toFixed(2)} kN·m`}
              />
              <MetricCard
                label="Stub φPn"
                value={`${cfsRes.stubColumnDesignPhiPnKn.toFixed(1)} kN`}
              />
              <MetricCard
                label="Eff / Gross A"
                value={`${cfsRes.effectiveAreaMm2.toFixed(0)} / ${cfsRes.grossAreaMm2.toFixed(0)} mm²`}
                wide
              />
              <MetricCard
                label="Flange ρ"
                value={`${(cfsRes.flangeEffective.reductionFactorRho * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Web ρ"
                value={`${(cfsRes.webEffective.reductionFactorRho * 100).toFixed(1)}%`}
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      )}
    </div>
  );
}

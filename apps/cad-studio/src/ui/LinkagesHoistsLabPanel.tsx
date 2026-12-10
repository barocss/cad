import { useMemo, useState } from 'react';
import type {
  CraneDutyGroup,
  PowerScrewThreadForm,
  WireRopeConstruction,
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
  CARDAN_PRESETS,
  CRANE_DUTY_OPTIONS,
  FOUR_BAR_PRESETS,
  FOUR_BAR_SAMPLE_ANGLES,
  HOIST_PRESETS,
  ROPE_CONSTRUCTION_OPTIONS,
  SCREW_FORM_OPTIONS,
  SCREW_GENEVA_PRESETS,
  buildGenevaWheelStudioDoc,
  evaluateCardanPanel,
  evaluateFourBarPanel,
  evaluateHoistPanel,
  evaluateScrewGenevaPanel,
  getCardanPreset,
  getFourBarPreset,
  getHoistPreset,
  getScrewGenevaPreset,
  type CardanPresetId,
  type FourBarPresetId,
  type HoistPresetId,
  type ScrewGenevaPresetId,
} from './linkagesHoistsPanelModel';
import { SliderCrankPlanetarySection } from './SliderCrankPlanetarySection';
import { RiggingHardwareSection } from './RiggingHardwareSection';

export interface LinkagesHoistsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type LinkagesHoistsTab = 'four-bar' | 'cardan' | 'screw-geneva' | 'hoist';

export function LinkagesHoistsLabPanel({ onCommit }: LinkagesHoistsLabPanelProps) {
  const [tab, setTab] = useState<LinkagesHoistsTab>('four-bar');
  const [fourSubMode, setFourSubMode] = useState<'four-bar' | 'crank-planet'>('four-bar');
  const [hoistSubMode, setHoistSubMode] = useState<'wire-rope' | 'rigging-3d'>('wire-rope');

  // Grashof 4-Bar Linkage state
  const initFour = FOUR_BAR_PRESETS[0];
  const [fourPresetId, setFourPresetId] = useState<FourBarPresetId>(initFour.id);
  const [l1Mm, setL1Mm] = useState<number>(initFour.spec.groundL1MM);
  const [l2Mm, setL2Mm] = useState<number>(initFour.spec.crankL2MM);
  const [l3Mm, setL3Mm] = useState<number>(initFour.spec.couplerL3MM);
  const [l4Mm, setL4Mm] = useState<number>(initFour.spec.rockerL4MM);
  const [crankAngleIdx, setCrankAngleIdx] = useState<number>(6); // 60 deg

  // Cardan U-Joint & Driveline state
  const initCardan = CARDAN_PRESETS[0];
  const [cardanPresetId, setCardanPresetId] = useState<CardanPresetId>(initCardan.id);
  const [cardanBeta1, setCardanBeta1] = useState<number>(initCardan.driveline.joint1AngleDeg);
  const [cardanBeta2, setCardanBeta2] = useState<number>(initCardan.driveline.joint2AngleDeg);
  const [cardanPhaseErr, setCardanPhaseErr] = useState<number>(
    initCardan.driveline.yokePhaseErrorDeg ?? 0,
  );
  const [cardanRpm, setCardanRpm] = useState<number>(initCardan.driveline.operatingRpm);

  // Power Screw & Geneva Drive state
  const initSg = SCREW_GENEVA_PRESETS[0];
  const [sgPresetId, setSgPresetId] = useState<ScrewGenevaPresetId>(initSg.id);
  const [screwForm, setScrewForm] = useState<PowerScrewThreadForm>(initSg.screw.threadForm);
  const [screwLoadKn, setScrewLoadKn] = useState<number>(initSg.screw.axialLoadN / 1000);
  const [genevaSlots, setGenevaSlots] = useState<number>(initSg.geneva.slotCount);
  const [genevaCrankMm, setGenevaCrankMm] = useState<number>(initSg.geneva.crankRadiusMm);
  const [loadedGenevaMsg, setLoadedGenevaMsg] = useState<string | null>(null);

  // ISO 4308 Wire-Rope Hoist state
  const initHoist = HOIST_PRESETS[0];
  const [hoistPresetId, setHoistPresetId] = useState<HoistPresetId>(initHoist.id);
  const [ropeConst, setRopeConst] = useState<WireRopeConstruction>(initHoist.input.construction);
  const [dutyGroup, setDutyGroup] = useState<CraneDutyGroup>(initHoist.input.dutyGroup ?? 'M5');
  const [ropeDiaMm, setRopeDiaMm] = useState<number>(initHoist.input.ropeDiameterMm);
  const [hoistLoadKg, setHoistLoadKg] = useState<number>(initHoist.input.loadMassKg);
  const [hoistParts, setHoistParts] = useState<number>(initHoist.input.partsOfLine ?? 4);

  const selectFourPreset = (id: FourBarPresetId) => {
    const p = getFourBarPreset(id);
    setFourPresetId(p.id);
    setL1Mm(p.spec.groundL1MM);
    setL2Mm(p.spec.crankL2MM);
    setL3Mm(p.spec.couplerL3MM);
    setL4Mm(p.spec.rockerL4MM);
  };

  const selectCardanPreset = (id: CardanPresetId) => {
    const p = getCardanPreset(id);
    setCardanPresetId(p.id);
    setCardanBeta1(p.driveline.joint1AngleDeg);
    setCardanBeta2(p.driveline.joint2AngleDeg);
    setCardanPhaseErr(p.driveline.yokePhaseErrorDeg ?? 0);
    setCardanRpm(p.driveline.operatingRpm);
  };

  const selectSgPreset = (id: ScrewGenevaPresetId) => {
    const p = getScrewGenevaPreset(id);
    setSgPresetId(p.id);
    setScrewForm(p.screw.threadForm);
    setScrewLoadKn(p.screw.axialLoadN / 1000);
    setGenevaSlots(p.geneva.slotCount);
    setGenevaCrankMm(p.geneva.crankRadiusMm);
    setLoadedGenevaMsg(null);
  };

  const selectHoistPreset = (id: HoistPresetId) => {
    const p = getHoistPreset(id);
    setHoistPresetId(p.id);
    setRopeConst(p.input.construction);
    setDutyGroup(p.input.dutyGroup ?? 'M5');
    setRopeDiaMm(p.input.ropeDiameterMm);
    setHoistLoadKg(p.input.loadMassKg);
    setHoistParts(p.input.partsOfLine ?? 4);
  };

  const fourRes = useMemo(() => {
    try {
      const base = getFourBarPreset(fourPresetId).spec;
      return evaluateFourBarPanel({
        ...base,
        groundL1MM: Math.max(10, l1Mm),
        crankL2MM: Math.max(5, l2Mm),
        couplerL3MM: Math.max(10, l3Mm),
        rockerL4MM: Math.max(10, l4Mm),
        crankAnglesDeg: FOUR_BAR_SAMPLE_ANGLES,
      });
    } catch {
      return null;
    }
  }, [fourPresetId, l1Mm, l2Mm, l3Mm, l4Mm]);

  const cardanRes = useMemo(() => {
    try {
      const base = getCardanPreset(cardanPresetId);
      const b1 = Math.max(0, Math.min(45, cardanBeta1));
      const b2 = Math.max(0, Math.min(45, cardanBeta2));
      const rpm = Math.max(60, cardanRpm);
      return evaluateCardanPanel(
        { ...base.single, jointAngleDeg: b1, inputSpeedRpm: rpm },
        {
          ...base.driveline,
          joint1AngleDeg: b1,
          joint2AngleDeg: b2,
          yokePhaseErrorDeg: Math.max(0, Math.min(90, cardanPhaseErr)),
          operatingRpm: rpm,
        },
      );
    } catch {
      return null;
    }
  }, [cardanPresetId, cardanBeta1, cardanBeta2, cardanPhaseErr, cardanRpm]);

  const activeSgInput = useMemo(() => {
    const base = getScrewGenevaPreset(sgPresetId);
    return {
      screw: {
        ...base.screw,
        threadForm: screwForm,
        axialLoadN: Math.max(500, screwLoadKn * 1000),
      },
      geneva: {
        ...base.geneva,
        slotCount: Math.max(4, Math.min(12, Math.round(genevaSlots))),
        crankRadiusMm: Math.max(15, Math.min(150, genevaCrankMm)),
      },
    };
  }, [sgPresetId, screwForm, screwLoadKn, genevaSlots, genevaCrankMm]);

  const sgRes = useMemo(() => {
    try {
      return evaluateScrewGenevaPanel(activeSgInput.screw, activeSgInput.geneva);
    } catch {
      return null;
    }
  }, [activeSgInput]);

  const hoistRes = useMemo(() => {
    try {
      const base = getHoistPreset(hoistPresetId).input;
      return evaluateHoistPanel({
        ...base,
        construction: ropeConst,
        dutyGroup,
        ropeDiameterMm: Math.max(6, ropeDiaMm),
        loadMassKg: Math.max(100, hoistLoadKg),
        partsOfLine: Math.max(1, Math.min(12, Math.round(hoistParts))),
      });
    } catch {
      return null;
    }
  }, [hoistPresetId, ropeConst, dutyGroup, ropeDiaMm, hoistLoadKg, hoistParts]);

  const loadGeneva3D = () => {
    if (!sgRes) return;
    const nextDoc = buildGenevaWheelStudioDoc(activeSgInput.geneva, sgRes.geneva);
    if (onCommit(nextDoc, true)) {
      setLoadedGenevaMsg(
        `Loaded 3D ${activeSgInput.geneva.slotCount}-slot Geneva wheel (C=${sgRes.geneva.centerDistanceMm.toFixed(1)} mm)`,
      );
    }
  };

  // Build 4-bar linkage mechanism & coupler curve SVG
  const fourSvg = useMemo(() => {
    if (!fourRes) return null;
    const valid = fourRes.poses.filter(p => p.assembled);
    if (valid.length === 0) return null;
    const activePose = fourRes.poses[crankAngleIdx % fourRes.poses.length]?.assembled
      ? fourRes.poses[crankAngleIdx % fourRes.poses.length]
      : valid[0];

    const allX = [0, l1Mm];
    const allY = [0, 0];
    for (const p of valid) {
      allX.push(p.jointA[0], p.jointB[0], p.couplerPointP[0]);
      allY.push(p.jointA[1], p.jointB[1], p.couplerPointP[1]);
    }
    const minX = Math.min(...allX);
    const maxX = Math.max(...allX);
    const minY = Math.min(...allY);
    const maxY = Math.max(...allY);
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min(220 / spanX, 82 / spanY);
    const ox = 20 + (220 - spanX * scale) * 0.5 - minX * scale;
    const oy = 90 - (82 - spanY * scale) * 0.5 + minY * scale;

    const sx = (x: number) => ox + x * scale;
    const sy = (y: number) => oy - y * scale;

    const couplerPath = valid
      .map(p => `${sx(p.couplerPointP[0]).toFixed(1)},${sy(p.couplerPointP[1]).toFixed(1)}`)
      .join(' ');

    return {
      couplerPath,
      o2: [sx(0), sy(0)] as const,
      o4: [sx(l1Mm), sy(0)] as const,
      a: [sx(activePose.jointA[0]), sy(activePose.jointA[1])] as const,
      b: [sx(activePose.jointB[0]), sy(activePose.jointB[1])] as const,
      p: [sx(activePose.couplerPointP[0]), sy(activePose.couplerPointP[1])] as const,
      theta2Deg: activePose.theta2Deg,
    };
  }, [fourRes, l1Mm, crankAngleIdx]);

  return (
    <div className="flex flex-col gap-2.5" data-linkages-hoists-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'four-bar'}
          onClick={() => setTab('four-bar')}
          cadTabId="lh-fourbar"
        >
          4-Bar
        </DockTab>
        <DockTab active={tab === 'cardan'} onClick={() => setTab('cardan')} cadTabId="lh-cardan">
          Cardan
        </DockTab>
        <DockTab
          active={tab === 'screw-geneva'}
          onClick={() => setTab('screw-geneva')}
          cadTabId="lh-geneva"
        >
          Geneva
        </DockTab>
        <DockTab active={tab === 'hoist'} onClick={() => setTab('hoist')} cadTabId="lh-hoist">
          Hoist
        </DockTab>
      </DockTabs>

      {tab === 'four-bar' ? (
        <div className="flex flex-col gap-2.5" data-four-bar-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={fourSubMode === 'four-bar' ? 'secondary' : 'outline'}
              onClick={() => setFourSubMode('four-bar')}
              data-cad-tab="lh-sub-fourbar"
            >
              4-Bar Curve
            </Button>
            <Button
              type="button"
              size="xs"
              variant={fourSubMode === 'crank-planet' ? 'secondary' : 'outline'}
              onClick={() => setFourSubMode('crank-planet')}
              data-cad-tab="lh-sub-crank-planet"
            >
              Crank &amp; Planet
            </Button>
          </div>
          {fourSubMode === 'crank-planet' ? (
            <SliderCrankPlanetarySection />
          ) : (
          <>
          <InspectorSection
            title="Grashof 4-Bar Linkage &amp; Coupler Curve"
            meta={
              fourRes && (
                <Badge
                  variant={fourRes.passesTransmissionGuideline40Deg ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {fourRes.grashof.kind.toUpperCase()}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Linkage Mechanism Preset</span>
              <NativeSelect
                aria-label="Four-Bar Preset"
                value={fourPresetId}
                onChange={e => selectFourPreset(e.target.value as FourBarPresetId)}
                className="h-7 text-[11px]"
              >
                {FOUR_BAR_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-4 gap-1">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>L1 (mm)</span>
                <Input
                  type="number"
                  min="15"
                  max="400"
                  step="5"
                  value={l1Mm}
                  onChange={e => setL1Mm(Number(e.target.value) || 100)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>L2 (mm)</span>
                <Input
                  type="number"
                  min="10"
                  max="300"
                  step="5"
                  value={l2Mm}
                  onChange={e => setL2Mm(Number(e.target.value) || 40)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>L3 (mm)</span>
                <Input
                  type="number"
                  min="15"
                  max="400"
                  step="5"
                  value={l3Mm}
                  onChange={e => setL3Mm(Number(e.target.value) || 110)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>L4 (mm)</span>
                <Input
                  type="number"
                  min="15"
                  max="400"
                  step="5"
                  value={l4Mm}
                  onChange={e => setL4Mm(Number(e.target.value) || 90)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {fourSvg && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Coupler Trajectory (θ₂ = {fourSvg.theta2Deg}°)</span>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setCrankAngleIdx(i => (i + 3) % FOUR_BAR_SAMPLE_ANGLES.length)}
                    >
                      Step +30°
                    </Button>
                  </div>
                </div>
                <svg
                  viewBox="0 0 260 100"
                  className="h-[92px] w-full"
                  role="img"
                  aria-label="Four-bar linkage coupler curve"
                >
                  <polyline
                    points={fourSvg.couplerPath}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                  />
                  {/* Ground L1 */}
                  <line
                    x1={fourSvg.o2[0]}
                    y1={fourSvg.o2[1]}
                    x2={fourSvg.o4[0]}
                    y2={fourSvg.o4[1]}
                    stroke="currentColor"
                    strokeOpacity="0.35"
                    strokeDasharray="4 2"
                  />
                  {/* Crank L2, Coupler L3, Rocker L4 */}
                  <line
                    x1={fourSvg.o2[0]}
                    y1={fourSvg.o2[1]}
                    x2={fourSvg.a[0]}
                    y2={fourSvg.a[1]}
                    stroke="var(--accent)"
                    strokeWidth="2.2"
                  />
                  <line
                    x1={fourSvg.a[0]}
                    y1={fourSvg.a[1]}
                    x2={fourSvg.b[0]}
                    y2={fourSvg.b[1]}
                    stroke="#e2e8f0"
                    strokeWidth="2"
                  />
                  <line
                    x1={fourSvg.o4[0]}
                    y1={fourSvg.o4[1]}
                    x2={fourSvg.b[0]}
                    y2={fourSvg.b[1]}
                    stroke="#94a3b8"
                    strokeWidth="2"
                  />
                  {/* Tracer point P */}
                  <line
                    x1={fourSvg.a[0]}
                    y1={fourSvg.a[1]}
                    x2={fourSvg.p[0]}
                    y2={fourSvg.p[1]}
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                  />
                  <circle cx={fourSvg.o2[0]} cy={fourSvg.o2[1]} r="3" fill="var(--accent)" />
                  <circle cx={fourSvg.o4[0]} cy={fourSvg.o4[1]} r="3" fill="#94a3b8" />
                  <circle cx={fourSvg.p[0]} cy={fourSvg.p[1]} r="3" fill="#38bdf8" />
                </svg>
              </div>
            )}
          </InspectorSection>

          {fourRes && (
            <MetricGrid>
              <MetricCard label="Min Trans μ" value={`${fourRes.minTransmissionAngleDeg.toFixed(1)}°`} />
              <MetricCard label="Max Trans μ" value={`${fourRes.maxTransmissionAngleDeg.toFixed(1)}°`} />
              <MetricCard label="Rocker Sweep" value={`${fourRes.rockerSweepDeg.toFixed(1)}°`} />
              <MetricCard
                label="360° Input"
                value={fourRes.grashof.inputFullRotation ? 'YES (Grashof)' : 'LIMITED'}
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      ) : tab === 'cardan' ? (
        <div className="flex flex-col gap-2.5" data-cardan-ujoint-panel="true">
          <InspectorSection
            title="Cardan U-Joint &amp; Driveline Whirl"
            meta={
              cardanRes && (
                <Badge
                  variant={
                    cardanRes.driveline.passesSaeTorsionalGuideline &&
                    cardanRes.driveline.safeWhirlMargin
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {cardanRes.driveline.constantVelocityAchieved
                    ? 'CV CANCELLED'
                    : `β_eq ${cardanRes.driveline.equivalentTorsionalAngleDeg.toFixed(1)}°`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Driveline Preset</span>
              <NativeSelect
                aria-label="Cardan Driveline Preset"
                value={cardanPresetId}
                onChange={e => selectCardanPreset(e.target.value as CardanPresetId)}
                className="h-7 text-[11px]"
              >
                {CARDAN_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Joint 1 β₁ (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="45"
                  step="1"
                  value={cardanBeta1}
                  onChange={e => setCardanBeta1(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Joint 2 β₂ (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="45"
                  step="1"
                  value={cardanBeta2}
                  onChange={e => setCardanBeta2(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Yoke Phase Err (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="90"
                  step="5"
                  value={cardanPhaseErr}
                  onChange={e => setCardanPhaseErr(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Shaft Speed (RPM)</span>
                <Input
                  type="number"
                  min="100"
                  max="9000"
                  step="200"
                  value={cardanRpm}
                  onChange={e => setCardanRpm(Number(e.target.value) || 3000)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cardanRes && (
            <MetricGrid>
              <MetricCard
                label="Speed Ripple"
                value={`±${(cardanRes.single.speedFluctuationPct * 0.5).toFixed(2)}%`}
              />
              <MetricCard
                label="Peak α_out"
                value={`${cardanRes.single.peakAngularAccelRadPerS2.toFixed(0)} rad/s²`}
              />
              <MetricCard
                label="Sec Couple"
                value={`${cardanRes.single.maxSecondaryBendingCoupleNm.toFixed(1)} N·m`}
              />
              <MetricCard
                label="Equiv β_eq"
                value={`${cardanRes.driveline.equivalentTorsionalAngleDeg.toFixed(2)}°`}
              />
              <MetricCard
                label="Crit Whirl"
                value={`${cardanRes.driveline.firstCriticalWhirlSpeedRpm.toFixed(0)} RPM`}
              />
              <MetricCard
                label="Whirl Margin"
                value={cardanRes.driveline.safeWhirlMargin ? 'SAFE' : 'NEAR CRIT'}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'screw-geneva' ? (
        <div className="flex flex-col gap-2.5" data-screw-geneva-panel="true">
          <InspectorSection
            title="Power Screw &amp; 3D Geneva Indexer"
            meta={
              sgRes && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {sgRes.screw.selfLockingThread ? 'SELF-LOCK' : 'BACK-DRIVE'} ·{' '}
                  {sgRes.geneva.indexAnglePerCycleDeg.toFixed(0)}°/IDX
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Screw &amp; Indexer Preset</span>
              <NativeSelect
                aria-label="Screw Geneva Preset"
                value={sgPresetId}
                onChange={e => selectSgPreset(e.target.value as ScrewGenevaPresetId)}
                className="h-7 text-[11px]"
              >
                {SCREW_GENEVA_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Power Screw Thread Form</span>
              <NativeSelect
                aria-label="Power Screw Thread Form"
                value={screwForm}
                onChange={e => setScrewForm(e.target.value as PowerScrewThreadForm)}
                className="h-7 text-[11px]"
              >
                {SCREW_FORM_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load F (kN)</span>
                <Input
                  type="number"
                  min="1"
                  max="200"
                  step="5"
                  value={screwLoadKn}
                  onChange={e => setScrewLoadKn(Number(e.target.value) || 25)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Geneva Slots</span>
                <Input
                  type="number"
                  min="4"
                  max="12"
                  step="1"
                  value={genevaSlots}
                  onChange={e => setGenevaSlots(Number(e.target.value) || 6)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Crank r_c (mm)</span>
                <Input
                  type="number"
                  min="15"
                  max="150"
                  step="5"
                  value={genevaCrankMm}
                  onChange={e => setGenevaCrankMm(Number(e.target.value) || 45)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-load-geneva-3d="true"
              onClick={loadGeneva3D}
              className="w-full"
            >
              Load 3D Geneva Wheel in Viewport
            </Button>

            {loadedGenevaMsg && (
              <div className="text-[10.5px] text-[var(--accent)]" data-geneva-loaded="true">
                {loadedGenevaMsg}
              </div>
            )}
          </InspectorSection>

          {sgRes && (
            <MetricGrid>
              <MetricCard
                label="Raise Torque"
                value={`${sgRes.screw.totalRaisingTorqueNm.toFixed(1)} N·m`}
              />
              <MetricCard
                label="Screw Eff η"
                value={`${(sgRes.screw.overallEfficiency * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Root Stress"
                value={`${sgRes.screw.rootVonMisesStressMpa.toFixed(0)} MPa`}
              />
              <MetricCard
                label="Geneva Dist C"
                value={`${sgRes.geneva.centerDistanceMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Dwell / Move"
                value={`${(sgRes.geneva.dwellFraction * 100).toFixed(0)}% / ${(sgRes.geneva.motionFraction * 100).toFixed(0)}%`}
              />
              <MetricCard
                label="Index Peak T"
                value={`${sgRes.geneva.peakIndexingTorqueNm.toFixed(2)} N·m`}
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-wire-rope-hoist-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={hoistSubMode === 'wire-rope' ? 'secondary' : 'outline'}
              onClick={() => setHoistSubMode('wire-rope')}
              data-cad-tab="lh-sub-wire-rope"
            >
              Wire Rope
            </Button>
            <Button
              type="button"
              size="xs"
              variant={hoistSubMode === 'rigging-3d' ? 'secondary' : 'outline'}
              onClick={() => setHoistSubMode('rigging-3d')}
              data-cad-tab="lh-sub-rigging-3d"
            >
              3D Rigging
            </Button>
          </div>
          {hoistSubMode === 'rigging-3d' ? (
            <RiggingHardwareSection />
          ) : (
          <>
          <InspectorSection
            title="ISO 4308 Wire-Rope Hoist &amp; Sheave"
            meta={
              hoistRes && (
                <Badge
                  variant={hoistRes.overallPass ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {hoistRes.overallPass
                    ? `PASS · Zp ${hoistRes.staticSafetyFactor.toFixed(1)}`
                    : `FAIL · Zp ${hoistRes.staticSafetyFactor.toFixed(1)}`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crane Hoist Preset</span>
              <NativeSelect
                aria-label="Wire-Rope Hoist Preset"
                value={hoistPresetId}
                onChange={e => selectHoistPreset(e.target.value as HoistPresetId)}
                className="h-7 text-[11px]"
              >
                {HOIST_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rope Construction</span>
                <NativeSelect
                  aria-label="Rope Construction"
                  value={ropeConst}
                  onChange={e => setRopeConst(e.target.value as WireRopeConstruction)}
                  className="h-7 text-[11px]"
                >
                  {ROPE_CONSTRUCTION_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>ISO 4308 Duty</span>
                <NativeSelect
                  aria-label="Crane Duty Group"
                  value={dutyGroup}
                  onChange={e => setDutyGroup(e.target.value as CraneDutyGroup)}
                  className="h-7 text-[11px]"
                >
                  {CRANE_DUTY_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rope Ø (mm)</span>
                <Input
                  type="number"
                  min="6"
                  max="50"
                  step="2"
                  value={ropeDiaMm}
                  onChange={e => setRopeDiaMm(Number(e.target.value) || 14)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load (kg)</span>
                <Input
                  type="number"
                  min="200"
                  max="50000"
                  step="500"
                  value={hoistLoadKg}
                  onChange={e => setHoistLoadKg(Number(e.target.value) || 5000)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Parts of Line</span>
                <Input
                  type="number"
                  min="1"
                  max="12"
                  step="1"
                  value={hoistParts}
                  onChange={e => setHoistParts(Number(e.target.value) || 4)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {hoistRes && (
            <MetricGrid>
              <MetricCard
                label="Lead Tension"
                value={`${(hoistRes.leadLineTensionN / 1000).toFixed(1)} kN`}
              />
              <MetricCard
                label="Static / Req"
                value={`${hoistRes.staticSafetyFactor.toFixed(1)} / ${hoistRes.requiredStaticSafetyFactor.toFixed(1)}`}
              />
              <MetricCard label="Sheave D/d" value={`${hoistRes.sheaveDoverD.toFixed(1)}`} />
              <MetricCard label="Fatigue SF" value={`${hoistRes.fatigueAdjustedSafetyFactor.toFixed(2)}`} />
              <MetricCard label="Drum Torque" value={`${hoistRes.drumTorqueNm.toFixed(0)} N·m`} />
              <MetricCard label="Hoist Power" value={`${hoistRes.hoistPowerKw.toFixed(1)} kW`} />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      )}
    </div>
  );
}

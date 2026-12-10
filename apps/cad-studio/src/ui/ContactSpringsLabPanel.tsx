import { useMemo, useState } from 'react';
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
import type { HertzianContactGeometryKind } from '@barocss/cad-cae';
import {
  BELLEVILLE_PRESETS,
  HERTZ_GEOMETRY_OPTIONS,
  HERTZ_PRESETS,
  TORSION_PRESETS,
  evaluateBellevillePanel,
  evaluateHertzPanel,
  evaluateTorsionPanel,
  getBellevillePreset,
  getHertzPreset,
  getTorsionPreset,
  type BellevillePresetId,
  type HertzPresetId,
  type TorsionPresetId,
} from './contactSpringsPanelModel';
import { HelicalSpring3dSection } from './HelicalSpring3dSection';

export interface ContactSpringsLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type ContactSpringsTab = 'hertz' | 'belleville' | 'torsion' | 'helical';

export function ContactSpringsLabPanel({ onCommit }: ContactSpringsLabPanelProps) {
  const [tab, setTab] = useState<ContactSpringsTab>('hertz');

  // Hertz contact state
  const initHertz = HERTZ_PRESETS[0];
  const [hertzPresetId, setHertzPresetId] = useState<HertzPresetId>(initHertz.id);
  const [geometry, setGeometry] = useState<HertzianContactGeometryKind>(initHertz.spec.geometry);
  const [normalLoadN, setNormalLoadN] = useState<number>(initHertz.spec.normalLoadN);
  const [radius1MM, setRadius1MM] = useState<number>(initHertz.spec.radius1MM);
  const [radius2MM, setRadius2MM] = useState<number>(initHertz.spec.radius2MM ?? 30);
  const [contactLengthMM, setContactLengthMM] = useState<number>(initHertz.spec.contactLengthMM ?? 14);

  // Belleville disc spring stack state
  const initBell = BELLEVILLE_PRESETS[0];
  const [bellPresetId, setBellPresetId] = useState<BellevillePresetId>(initBell.id);
  const [bellDe, setBellDe] = useState<number>(initBell.spec.outerDiameterMM);
  const [bellDi, setBellDi] = useState<number>(initBell.spec.innerDiameterMM);
  const [bellT, setBellT] = useState<number>(initBell.spec.thicknessMM);
  const [bellH0, setBellH0] = useState<number>(initBell.spec.coneHeightMM);
  const [bellParallel, setBellParallel] = useState<number>(initBell.spec.parallelCount ?? 1);
  const [bellSeries, setBellSeries] = useState<number>(initBell.spec.seriesCount ?? 1);
  const [bellDefl, setBellDefl] = useState<number>(initBell.spec.stackDeflectionMM ?? 2.0);

  // Torsion spring state
  const initTor = TORSION_PRESETS[0];
  const [torPresetId, setTorPresetId] = useState<TorsionPresetId>(initTor.id);
  const [torWireD, setTorWireD] = useState<number>(initTor.spec.wireDiameterMM);
  const [torMeanD, setTorMeanD] = useState<number>(initTor.spec.meanCoilDiameterMM);
  const [torCoils, setTorCoils] = useState<number>(initTor.spec.activeCoilsNb);
  const [torAngleDeg, setTorAngleDeg] = useState<number>(initTor.spec.deflectionAngleDeg ?? 60);

  const selectHertzPreset = (nextId: HertzPresetId) => {
    const p = getHertzPreset(nextId);
    setHertzPresetId(p.id);
    setGeometry(p.spec.geometry);
    setNormalLoadN(p.spec.normalLoadN);
    setRadius1MM(p.spec.radius1MM);
    setRadius2MM(p.spec.radius2MM ?? 30);
    setContactLengthMM(p.spec.contactLengthMM ?? 14);
  };

  const selectBellPreset = (nextId: BellevillePresetId) => {
    const p = getBellevillePreset(nextId);
    setBellPresetId(p.id);
    setBellDe(p.spec.outerDiameterMM);
    setBellDi(p.spec.innerDiameterMM);
    setBellT(p.spec.thicknessMM);
    setBellH0(p.spec.coneHeightMM);
    setBellParallel(p.spec.parallelCount ?? 1);
    setBellSeries(p.spec.seriesCount ?? 1);
    setBellDefl(p.spec.stackDeflectionMM ?? 2.0);
  };

  const selectTorPreset = (nextId: TorsionPresetId) => {
    const p = getTorsionPreset(nextId);
    setTorPresetId(p.id);
    setTorWireD(p.spec.wireDiameterMM);
    setTorMeanD(p.spec.meanCoilDiameterMM);
    setTorCoils(p.spec.activeCoilsNb);
    setTorAngleDeg(p.spec.deflectionAngleDeg ?? 60);
  };

  const hertzEval = useMemo(() => {
    try {
      const base = getHertzPreset(hertzPresetId).spec;
      return evaluateHertzPanel({
        ...base,
        geometry,
        normalLoadN: Math.max(1, normalLoadN),
        radius1MM: Math.max(0.5, radius1MM),
        radius2MM: Math.max(0.5, radius2MM),
        contactLengthMM: Math.max(1, contactLengthMM),
      });
    } catch {
      return null;
    }
  }, [hertzPresetId, geometry, normalLoadN, radius1MM, radius2MM, contactLengthMM]);

  const bellEval = useMemo(() => {
    try {
      const base = getBellevillePreset(bellPresetId).spec;
      return evaluateBellevillePanel({
        ...base,
        outerDiameterMM: Math.max(bellDi + 1, bellDe),
        innerDiameterMM: Math.max(1, bellDi),
        thicknessMM: Math.max(0.1, bellT),
        coneHeightMM: Math.max(0.05, bellH0),
        parallelCount: Math.max(1, Math.round(bellParallel)),
        seriesCount: Math.max(1, Math.round(bellSeries)),
        stackDeflectionMM: Math.max(0.05, bellDefl),
      });
    } catch {
      return null;
    }
  }, [bellPresetId, bellDe, bellDi, bellT, bellH0, bellParallel, bellSeries, bellDefl]);

  const bellCurveUri = useMemo(
    () =>
      bellEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(bellEval.curveSvg)}`
        : '',
    [bellEval],
  );

  const torEval = useMemo(() => {
    try {
      const base = getTorsionPreset(torPresetId).spec;
      return evaluateTorsionPanel({
        ...base,
        wireDiameterMM: Math.max(0.2, torWireD),
        meanCoilDiameterMM: Math.max(torWireD + 1, torMeanD),
        activeCoilsNb: Math.max(1, torCoils),
        deflectionAngleDeg: Math.max(1, torAngleDeg),
      });
    } catch {
      return null;
    }
  }, [torPresetId, torWireD, torMeanD, torCoils, torAngleDeg]);

  const needsR2 =
    geometry === 'sphere-on-sphere' ||
    geometry === 'parallel-cylinders' ||
    geometry === 'crossed-cylinders';
  const needsLen = geometry === 'cylinder-on-plane' || geometry === 'parallel-cylinders';

  return (
    <div className="flex flex-col gap-2.5" data-contact-springs-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'hertz'} onClick={() => setTab('hertz')} cadTabId="cs-hertz">
          Hertz
        </DockTab>
        <DockTab
          active={tab === 'belleville'}
          onClick={() => setTab('belleville')}
          cadTabId="cs-belleville"
        >
          Disc
        </DockTab>
        <DockTab active={tab === 'torsion'} onClick={() => setTab('torsion')} cadTabId="cs-torsion">
          Torsion
        </DockTab>
        <DockTab active={tab === 'helical'} onClick={() => setTab('helical')} cadTabId="cs-helical">
          Helical
        </DockTab>
      </DockTabs>

      {tab === 'hertz' ? (
        <div className="flex flex-col gap-2.5" data-hertz-contact-panel="true">
          <InspectorSection
            title="Hertzian 3D Elastic Contact"
            meta={
              hertzEval && (
                <Badge
                  variant={
                    hertzEval.yieldSafetyFactor >= 1.5
                      ? 'secondary'
                      : hertzEval.yieldSafetyFactor >= 1.0
                        ? 'warn'
                        : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  SF {hertzEval.yieldSafetyFactor.toFixed(2)}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Contact Preset</span>
              <NativeSelect
                value={hertzPresetId}
                onChange={e => selectHertzPreset(e.target.value as HertzPresetId)}
                className="h-7 text-[11px]"
              >
                {HERTZ_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Contact Geometry</span>
              <NativeSelect
                value={geometry}
                onChange={e => setGeometry(e.target.value as HertzianContactGeometryKind)}
                className="h-7 text-[11px]"
              >
                {HERTZ_GEOMETRY_OPTIONS.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Normal Load F (N)</span>
                <Input
                  type="number"
                  min="1"
                  step="100"
                  value={normalLoadN}
                  onChange={e => setNormalLoadN(Math.max(1, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Radius R₁ (mm)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="1"
                  value={radius1MM}
                  onChange={e => setRadius1MM(Math.max(0.5, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              {needsR2 && (
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Radius R₂ (mm)</span>
                  <Input
                    type="number"
                    min="0.5"
                    step="2"
                    value={radius2MM}
                    onChange={e => setRadius2MM(Math.max(0.5, Number(e.target.value) || 20))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              )}
              {needsLen && (
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Line Length (mm)</span>
                  <Input
                    type="number"
                    min="1"
                    step="2"
                    value={contactLengthMM}
                    onChange={e => setContactLengthMM(Math.max(1, Number(e.target.value) || 10))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              )}
            </div>

            {hertzEval && (
              <MetricGrid>
                <MetricCard
                  label="Peak Pressure p₀"
                  value={`${hertzEval.maxContactPressureMPa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Subsurface τ_max"
                  value={`${hertzEval.maxSubsurfaceShearMPa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Subsurface σ_vM"
                  value={`${hertzEval.maxSubsurfaceVonMisesMPa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Depth z(τ_max)"
                  value={`${hertzEval.maxShearDepthMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Patch a × b (mm)"
                  value={`${hertzEval.contactSemiMajorMM.toFixed(2)} × ${hertzEval.contactSemiMinorMM.toFixed(2)}`}
                />
                <MetricCard
                  label="Approach δ"
                  value={`${(hertzEval.elasticApproachMM * 1000).toFixed(1)} µm`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'belleville' ? (
        <div className="flex flex-col gap-2.5" data-belleville-spring-panel="true">
          <InspectorSection
            title="DIN 2092 Belleville Disc Spring Stack"
            meta={
              bellEval && (
                <Badge
                  variant={bellEval.result.stressSafetyFactor >= 1.1 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {bellEval.regimeBadge} · SF {bellEval.result.stressSafetyFactor.toFixed(2)}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Disc Stack Preset</span>
              <NativeSelect
                value={bellPresetId}
                onChange={e => selectBellPreset(e.target.value as BellevillePresetId)}
                className="h-7 text-[11px]"
              >
                {BELLEVILLE_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Outer De (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="1"
                  value={bellDe}
                  onChange={e => setBellDe(Math.max(5, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bore Di (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="0.5"
                  value={bellDi}
                  onChange={e => setBellDi(Math.max(2, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thickness t (mm)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.1"
                  value={bellT}
                  onChange={e => setBellT(Math.max(0.1, Number(e.target.value) || 1.5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cone h₀ (mm)</span>
                <Input
                  type="number"
                  min="0.05"
                  step="0.1"
                  value={bellH0}
                  onChange={e => setBellH0(Math.max(0.05, Number(e.target.value) || 1.0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Parallel</span>
                <Input
                  type="number"
                  min="1"
                  max="10"
                  step="1"
                  value={bellParallel}
                  onChange={e => setBellParallel(Math.max(1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Series</span>
                <Input
                  type="number"
                  min="1"
                  max="20"
                  step="1"
                  value={bellSeries}
                  onChange={e => setBellSeries(Math.max(1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Defl (mm)</span>
                <Input
                  type="number"
                  min="0.05"
                  step="0.2"
                  value={bellDefl}
                  onChange={e => setBellDefl(Math.max(0.05, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {bellEval && (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                  <img
                    src={bellCurveUri}
                    alt="DIN 2092 Belleville disc spring nonlinear force-deflection curve"
                    className="block w-full"
                  />
                </div>
                <MetricGrid>
                  <MetricCard
                    label="Ideal Force"
                    value={`${bellEval.result.idealForceN.toFixed(0)} N`}
                  />
                  <MetricCard
                    label="Load / Unload (N)"
                    value={`${bellEval.result.loadingForceWithFrictionN.toFixed(0)} / ${bellEval.result.unloadingForceWithFrictionN.toFixed(0)}`}
                  />
                  <MetricCard
                    label="Tangent Rate"
                    value={`${bellEval.result.instantaneousRateNPerMM.toFixed(0)} N/mm`}
                  />
                  <MetricCard
                    label="Peak Rim σ"
                    value={`${bellEval.result.stressesMPa.maxAbsStressMPa.toFixed(0)} MPa`}
                  />
                  <MetricCard
                    label="h₀ / t Ratio"
                    value={bellEval.result.coneToThicknessRatio.toFixed(2)}
                  />
                  <MetricCard
                    label="Stack H₀ / Flat"
                    value={`${bellEval.result.stackFreeHeightMM.toFixed(1)} / ${bellEval.result.stackFlatHeightMM.toFixed(1)} mm`}
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'torsion' ? (
        <div className="flex flex-col gap-2.5" data-torsion-spring-panel="true">
          <InspectorSection
            title="Helical Torsion Spring (Shigley Ch. 10)"
            meta={
              torEval && (
                <Badge
                  variant={
                    torEval.yieldSafetyFactor >= 1.2 && torEval.clearsArbor
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {torEval.clearsArbor
                    ? `SF ${torEval.yieldSafetyFactor.toFixed(2)}`
                    : 'ARBOR BIND'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Torsion Spring Preset</span>
              <NativeSelect
                value={torPresetId}
                onChange={e => selectTorPreset(e.target.value as TorsionPresetId)}
                className="h-7 text-[11px]"
              >
                {TORSION_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Wire Ø d (mm)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.2"
                  value={torWireD}
                  onChange={e => setTorWireD(Math.max(0.2, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Mean Ø D (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="1"
                  value={torMeanD}
                  onChange={e => setTorMeanD(Math.max(2, Number(e.target.value) || 14))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Active Coils N_b</span>
                <Input
                  type="number"
                  min="1"
                  step="0.5"
                  value={torCoils}
                  onChange={e => setTorCoils(Math.max(1, Number(e.target.value) || 5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Wind-Up Angle (°)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={torAngleDeg}
                  onChange={e => setTorAngleDeg(Math.max(1, Number(e.target.value) || 45))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {torEval && (
              <MetricGrid>
                <MetricCard
                  label="Operating Torque"
                  value={`${torEval.torqueNmm.toFixed(0)} N·mm`}
                />
                <MetricCard
                  label="Angular Rate"
                  value={`${torEval.angularRateNmmPerDeg.toFixed(2)} N·mm/°`}
                />
                <MetricCard
                  label="Peak Bending σ_i"
                  value={`${torEval.maxBendingStressMPa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Index C / Wahl K_i"
                  value={`${torEval.springIndexC.toFixed(1)} · ${torEval.wahlBendingFactorKi.toFixed(2)}`}
                />
                <MetricCard
                  label="Wound ID"
                  value={`${torEval.woundInnerDiameterMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Arbor Clearance"
                  value={
                    torEval.arborClearanceMM !== undefined
                      ? `${torEval.arborClearanceMM.toFixed(2)} mm`
                      : 'N/A'
                  }
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : (
        <HelicalSpring3dSection onCommit={onCommit} />
      )}
    </div>
  );
}

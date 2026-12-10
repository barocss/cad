import { useMemo, useState } from 'react';
import type { FiveAxisRtcpDialect } from '@barocss/cad-cae';
import type {
  LaserCuttingMaterial,
  MachiningMaterialId,
  TurningWorkpieceMaterialId,
} from '@barocss/cad-cae/manufacturing';
import type { BodyResult } from '@barocss/cad-model/engine';
import { evaluateStudioWorkholdingAndCam } from '../viewport/manufactureLiveEngine';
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
  CUTTING_MATERIAL_OPTIONS,
  DEFAULT_CUTTING_PHYSICS_INPUT,
  END_MILL_DIAMETER_PRESETS,
  runMillingCuttingPhysics,
  type CuttingPhysicsInput,
} from './manufactureCuttingPhysicsModel';
import {
  LASER_MATERIAL_OPTIONS,
  LASER_SOURCE_PRESETS,
  TURNING_MATERIAL_OPTIONS,
  runLaserOpticsCalc,
  runTurningOperationCalc,
} from './manufactureTurningLaserModel';

export interface ManufactureCamAdvancedPanelProps {
  bodies: readonly BodyResult[];
}

type CamAdvancedTab = 'cutting-physics' | 'lathe-laser' | 'fixture-5axis';

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ManufactureCamAdvancedPanel({ bodies }: ManufactureCamAdvancedPanelProps) {
  const [tab, setTab] = useState<CamAdvancedTab>('cutting-physics');
  const [dialect, setDialect] = useState<FiveAxisRtcpDialect>('fanuc-g43.4');
  const [cutInput, setCutInput] = useState<CuttingPhysicsInput>(DEFAULT_CUTTING_PHYSICS_INPUT);

  // CNC Turning inputs
  const [turnMaterial, setTurnMaterial] = useState<TurningWorkpieceMaterialId>('aisi-1045-steel');
  const [turnDiaMM, setTurnDiaMM] = useState<number>(50);
  const [turnLenMM, setTurnLenMM] = useState<number>(120);
  const [turnVc, setTurnVc] = useState<number>(180);
  const [turnFeed, setTurnFeed] = useState<number>(0.22);
  const [turnAp, setTurnAp] = useState<number>(1.5);
  const [turnNoseR, setTurnNoseR] = useState<number>(0.8);

  // ISO 11146 Laser Cutting Optics inputs
  const [laserSourceId, setLaserSourceId] = useState<string>(LASER_SOURCE_PRESETS[0].id);
  const [laserMaterial, setLaserMaterial] = useState<LaserCuttingMaterial>('mild-steel');
  const [laserPowerW, setLaserPowerW] = useState<number>(3000);
  const [laserThickMM, setLaserThickMM] = useState<number>(4.0);
  const [laserFocalMM, setLaserFocalMM] = useState<number>(125);
  const [laserBeamMM, setLaserBeamMM] = useState<number>(20);

  const report = useMemo(
    () => evaluateStudioWorkholdingAndCam(bodies, dialect),
    [bodies, dialect],
  );

  const physics = useMemo(() => {
    try {
      return runMillingCuttingPhysics(cutInput);
    } catch {
      return null;
    }
  }, [cutInput]);

  const turningResult = useMemo(() => {
    try {
      return runTurningOperationCalc({
        material: turnMaterial,
        workpieceDiameterMM: turnDiaMM,
        cutLengthMM: turnLenMM,
        cuttingSpeedMPerMin: turnVc,
        feedPerRevMM: turnFeed,
        depthOfCutMM: turnAp,
        toolNoseRadiusMM: turnNoseR,
      });
    } catch {
      return null;
    }
  }, [turnMaterial, turnDiaMM, turnLenMM, turnVc, turnFeed, turnAp, turnNoseR]);

  const laserResult = useMemo(() => {
    try {
      return runLaserOpticsCalc({
        sourceId: laserSourceId,
        material: laserMaterial,
        laserPowerW,
        plateThicknessMM: laserThickMM,
        focalLengthMM: laserFocalMM,
        collimatedBeamMM: laserBeamMM,
      });
    } catch {
      return null;
    }
  }, [laserSourceId, laserMaterial, laserPowerW, laserThickMM, laserFocalMM, laserBeamMM]);

  if (!report) return null;

  const updateCut = (patch: Partial<CuttingPhysicsInput>) => {
    setCutInput((prev) => ({ ...prev, ...patch }));
  };

  return (
    <div className="mt-2.5 flex flex-col gap-2.5" data-mfg-cam-advanced="true">
      <DockTabs>
        <DockTab
          active={tab === 'cutting-physics'}
          onClick={() => setTab('cutting-physics')}
          cadTabId="cam-cutting-physics"
        >
          Milling
        </DockTab>
        <DockTab
          active={tab === 'lathe-laser'}
          onClick={() => setTab('lathe-laser')}
          cadTabId="cam-lathe-laser"
        >
          Lathe &amp; Laser
        </DockTab>
        <DockTab
          active={tab === 'fixture-5axis'}
          onClick={() => setTab('fixture-5axis')}
          cadTabId="cam-fixture-5axis"
        >
          5-Axis · CMM
        </DockTab>
      </DockTabs>

      {tab === 'cutting-physics' ? (
        <div className="flex flex-col gap-2.5" data-mfg-cutting-physics="true">
          <InspectorSection title="Kienzle Tool &amp; Cut Parameters">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Workpiece Material</span>
              <NativeSelect
                value={cutInput.material}
                onChange={(e) => updateCut({ material: e.target.value as MachiningMaterialId })}
                className="h-7 text-[11px]"
                data-cad-field="cam-cut-material"
              >
                {CUTTING_MATERIAL_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="flex flex-wrap items-center gap-1">
              {END_MILL_DIAMETER_PRESETS.map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="xs"
                  variant={cutInput.toolDiameterMM === d ? 'secondary' : 'outline'}
                  onClick={() =>
                    updateCut({
                      toolDiameterMM: d,
                      radialEngagementMM: Math.min(cutInput.radialEngagementMM, d),
                    })
                  }
                >
                  Ø{d}
                </Button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>RPM</span>
                <Input
                  type="number"
                  min="500"
                  step="500"
                  value={cutInput.spindleRpm}
                  onChange={(e) => updateCut({ spindleRpm: Math.max(200, Number(e.target.value) || 1000) })}
                  className="h-6 px-1.5 font-mono text-[11px]"
                  data-cad-field="cam-cut-rpm"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>ap (mm)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.5"
                  value={cutInput.axialDepthMM}
                  onChange={(e) => updateCut({ axialDepthMM: Math.max(0.2, Number(e.target.value) || 1) })}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>ae (mm)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.5"
                  value={cutInput.radialEngagementMM}
                  onChange={(e) =>
                    updateCut({
                      radialEngagementMM: Math.min(
                        cutInput.toolDiameterMM,
                        Math.max(0.2, Number(e.target.value) || 1),
                      ),
                    })
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>fz (mm)</span>
                <Input
                  type="number"
                  min="0.005"
                  step="0.01"
                  value={cutInput.feedPerToothMM}
                  onChange={(e) =>
                    updateCut({ feedPerToothMM: Math.max(0.005, Number(e.target.value) || 0.05) })
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flutes z</span>
                <Input
                  type="number"
                  min="1"
                  max="8"
                  step="1"
                  value={cutInput.fluteCount}
                  onChange={(e) => updateCut({ fluteCount: Math.max(1, Number(e.target.value) || 3) })}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stickout</span>
                <Input
                  type="number"
                  min="10"
                  step="5"
                  value={cutInput.toolOverhangMM}
                  onChange={(e) => updateCut({ toolOverhangMM: Math.max(10, Number(e.target.value) || 30) })}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {physics && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => updateCut({ spindleRpm: Math.round(physics.economicOptimalRpm) })}
                data-cad-action="cam-apply-optimal-rpm"
              >
                Apply Gilbert Optimal RPM ({Math.round(physics.economicOptimalRpm).toLocaleString()} rpm)
              </Button>
            )}
          </InspectorSection>

          {physics && (
            <InspectorSection
              title="Forces, Deflection &amp; Tool Life"
              meta={
                <Badge
                  variant={physics.withinMachineAndToleranceLimits ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {physics.withinMachineAndToleranceLimits ? 'SAFE CUT' : 'LIMIT EXCEEDED'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="MRR"
                  value={`${physics.materialRemovalRateCm3PerMin.toFixed(1)} cm³/min`}
                />
                <MetricCard
                  label="Spindle Power"
                  value={`${physics.motorSpindlePowerKW.toFixed(2)} kW`}
                />
                <MetricCard
                  label="Peak Lateral Force"
                  value={`${physics.peakResultantLateralForceN.toFixed(0)} N`}
                />
                <MetricCard
                  label="Tool Deflection"
                  value={`${physics.toolDeflectionMicrons.toFixed(1)} μm`}
                />
                <MetricCard
                  label="Taylor Tool Life"
                  value={`${physics.taylorToolLifeMin.toFixed(0)} min`}
                />
                <MetricCard
                  label="Surface Ra"
                  value={`${physics.theoreticalRoughnessRaMicrons.toFixed(2)} μm`}
                />
                <MetricCard
                  label="Feed / Speed"
                  value={`${Math.round(physics.feedRateMMPerMin)} mm/min · Vc ${physics.cuttingSpeedMPerMin.toFixed(0)} m/min`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : tab === 'lathe-laser' ? (
        <div className="flex flex-col gap-2.5" data-mfg-lathe-laser="true">
          <InspectorSection
            title="CNC Lathe Turning &amp; Gilbert Economics"
            meta={
              turningResult && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  Ra {turningResult.theoreticalRoughnessRaUM.toFixed(2)} μm
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Workpiece Alloy</span>
              <NativeSelect
                value={turnMaterial}
                onChange={(e) => setTurnMaterial(e.target.value as TurningWorkpieceMaterialId)}
                className="h-7 text-[11px]"
              >
                {TURNING_MATERIAL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Dia D (mm)</span>
                <Input
                  type="number"
                  min="6"
                  step="5"
                  value={turnDiaMM}
                  onChange={(e) => setTurnDiaMM(Math.max(6, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Len L (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="10"
                  value={turnLenMM}
                  onChange={(e) => setTurnLenMM(Math.max(5, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Vc (m/min)</span>
                <Input
                  type="number"
                  min="20"
                  step="15"
                  value={turnVc}
                  onChange={(e) => setTurnVc(Math.max(20, Number(e.target.value) || 150))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Feed f</span>
                <Input
                  type="number"
                  min="0.04"
                  step="0.04"
                  value={turnFeed}
                  onChange={(e) => setTurnFeed(Math.max(0.04, Number(e.target.value) || 0.2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Depth ap</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.25"
                  value={turnAp}
                  onChange={(e) => setTurnAp(Math.max(0.2, Number(e.target.value) || 1.5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nose r (mm)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.2"
                  value={turnNoseR}
                  onChange={(e) => setTurnNoseR(Math.max(0.2, Number(e.target.value) || 0.8))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {turningResult && (
              <>
                {turningResult.minCostCuttingSpeedMPerMin != null && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setTurnVc(Math.round(turningResult.minCostCuttingSpeedMPerMin!))}
                  >
                    Apply Min-Cost Vc ({Math.round(turningResult.minCostCuttingSpeedMPerMin)} m/min)
                  </Button>
                )}
                <MetricGrid>
                  <MetricCard
                    label="Tangential Fc"
                    value={`${Math.round(turningResult.tangentialForceFcN)} N`}
                  />
                  <MetricCard
                    label="Motor Power"
                    value={`${turningResult.requiredMotorPowerKW.toFixed(2)} kW`}
                  />
                  <MetricCard
                    label="Tool Life / Parts"
                    value={`${turningResult.taylorToolLifeMin.toFixed(1)} min · ${Math.floor(turningResult.partsPerCuttingEdge)} pcs`}
                    wide
                  />
                  <MetricCard
                    label="Spindle / MRR"
                    value={`${Math.round(turningResult.spindleRPM)} rpm · ${turningResult.mrrCm3PerMin.toFixed(1)} cm³/m`}
                    wide
                  />
                  {turningResult.costPerPart != null && (
                    <MetricCard
                      label="Est. Cost / Part"
                      value={`$${turningResult.costPerPart.toFixed(2)}`}
                      wide
                    />
                  )}
                </MetricGrid>
              </>
            )}
          </InspectorSection>

          <InspectorSection
            title="ISO 11146 Laser Cutting Optics"
            meta={
              laserResult && (
                <Badge
                  variant={laserResult.depthOfFocusCoversPlate ? 'secondary' : 'warn'}
                  className="font-mono text-[10px]"
                >
                  {laserResult.depthOfFocusCoversPlate ? 'DOF OK' : 'THICK PLATE'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Laser Source</span>
              <NativeSelect
                value={laserSourceId}
                onChange={(e) => setLaserSourceId(e.target.value)}
                className="h-7 text-[11px]"
              >
                {LASER_SOURCE_PRESETS.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Sheet Material</span>
              <NativeSelect
                value={laserMaterial}
                onChange={(e) => setLaserMaterial(e.target.value as LaserCuttingMaterial)}
                className="h-7 text-[11px]"
              >
                {LASER_MATERIAL_OPTIONS.map((opt) => (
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
                  min="100"
                  step="500"
                  value={laserPowerW}
                  onChange={(e) => setLaserPowerW(Math.max(100, Number(e.target.value) || 2000))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thickness t (mm)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="1"
                  value={laserThickMM}
                  onChange={(e) => setLaserThickMM(Math.max(0.5, Number(e.target.value) || 3))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Focal Len f (mm)</span>
                <Input
                  type="number"
                  min="50"
                  step="25"
                  value={laserFocalMM}
                  onChange={(e) => setLaserFocalMM(Math.max(50, Number(e.target.value) || 125))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Beam Ø Dc (mm)</span>
                <Input
                  type="number"
                  min="6"
                  step="2"
                  value={laserBeamMM}
                  onChange={(e) => setLaserBeamMM(Math.max(6, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {laserResult && (
              <MetricGrid>
                <MetricCard
                  label="Est. Cut Speed"
                  value={`${laserResult.estimatedCutSpeedMPerMin.toFixed(1)} m/min`}
                />
                <MetricCard
                  label="Focus Spot d0"
                  value={`${laserResult.focusedSpotDiameterUm.toFixed(1)} μm`}
                />
                <MetricCard
                  label="Depth of Focus / Kerf"
                  value={`${laserResult.depthOfFocusMM.toFixed(2)} mm · ${laserResult.effectiveKerfWidthMM.toFixed(3)} mm`}
                  wide
                />
                <MetricCard
                  label="Peak Irradiance"
                  value={`${(laserResult.peakIrradianceWPerCm2 / 1e6).toFixed(1)} MW/cm²`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : (
        <InspectorSection title="Workholding · 5-Axis RTCP · CMM">
          <MetricGrid>
            <MetricCard
              label="3-2-1 Fixture"
              value={report.formClosure.deterministic6Dof ? '6-DOF LOCKED' : 'UNDER-CONSTR.'}
            />
            <MetricCard
              label="Clamp Deflection"
              value={`${report.workholding.maxClampingDeflectionMM.toFixed(4)} mm`}
            />
            <MetricCard
              label="5-Axis Swarf"
              value={`${report.fiveAxis.waypoints.length} pts · ${report.fiveAxis.collisionFree ? 'CLEAR' : 'CHECK'}`}
              wide
            />
            <MetricCard
              label="CMM DMIS / FAI"
              value={`${report.cmmFeatureCount} feats · ${report.cmm.allPassed ? 'AS9102 PASS' : 'CHECK'}`}
              wide
            />
          </MetricGrid>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>5-Axis RTCP Dialect</span>
            <NativeSelect
              aria-label="5-axis RTCP post dialect"
              value={dialect}
              onChange={(e) => setDialect(e.target.value as FiveAxisRtcpDialect)}
              className="h-7 text-[11px]"
            >
              <option value="fanuc-g43.4">Fanuc G43.4 (TCPM)</option>
              <option value="siemens-traori">Siemens 840D TRAORI</option>
            </NativeSelect>
          </label>

          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-mfg-download-5axis="true"
              onClick={() =>
                downloadText(
                  dialect === 'fanuc-g43.4' ? 'part-5axis-fanuc.nc' : 'part-5axis-siemens.mpf',
                  report.rtcpProgram,
                )
              }
            >
              Export 5-Axis NC
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-mfg-download-dmis="true"
              onClick={() => downloadText('part-inspection.dmi', report.cmm.dmisProgram)}
            >
              Export CMM DMIS
            </Button>
          </div>
        </InspectorSection>
      )}
    </div>
  );
}

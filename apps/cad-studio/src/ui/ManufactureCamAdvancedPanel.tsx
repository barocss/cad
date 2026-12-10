import { useMemo, useState } from 'react';
import type { FiveAxisRtcpDialect } from '@barocss/cad-cae';
import type { MachiningMaterialId } from '@barocss/cad-cae/manufacturing';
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

export interface ManufactureCamAdvancedPanelProps {
  bodies: readonly BodyResult[];
}

type CamAdvancedTab = 'cutting-physics' | 'fixture-5axis';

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
          Cutting Physics
        </DockTab>
        <DockTab
          active={tab === 'fixture-5axis'}
          onClick={() => setTab('fixture-5axis')}
          cadTabId="cam-fixture-5axis"
        >
          Fixture · 5-Axis · CMM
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

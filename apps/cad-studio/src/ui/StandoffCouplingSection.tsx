import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { HexStandoffStyle } from '@barocss/cad-parts/hardware';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  COUPLING_PRESETS,
  STANDOFF_PRESETS,
  STANDOFF_STYLE_OPTIONS,
  buildCouplingStudioDoc,
  buildStandoffStudioDoc,
  evaluateCouplingPanel,
  evaluateStandoffPanel,
  getCouplingPreset,
  getStandoffPreset,
  type CouplingInput,
  type CouplingPresetId,
  type Hardware3dMode,
  type StandoffInput,
  type StandoffPresetId,
} from './standoffCouplingPanelModel';

export interface StandoffCouplingSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function StandoffCouplingSection({ onCommit }: StandoffCouplingSectionProps) {
  const [mode, setMode] = useState<Hardware3dMode>('standoff');

  const initStandoff = STANDOFF_PRESETS[0];
  const [standoffPresetId, setStandoffPresetId] = useState<StandoffPresetId>(initStandoff.id);
  const [standoff, setStandoff] = useState<StandoffInput>(initStandoff.input);

  const initCoupling = COUPLING_PRESETS[0];
  const [couplingPresetId, setCouplingPresetId] = useState<CouplingPresetId>(initCoupling.id);
  const [coupling, setCoupling] = useState<CouplingInput>(initCoupling.input);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const standoffEval = useMemo(() => evaluateStandoffPanel(standoff), [standoff]);
  const couplingEval = useMemo(() => evaluateCouplingPanel(coupling), [coupling]);

  const selectStandoffPreset = (nextId: StandoffPresetId) => {
    const p = getStandoffPreset(nextId);
    setStandoffPresetId(p.id);
    setStandoff(p.input);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const selectCouplingPreset = (nextId: CouplingPresetId) => {
    const p = getCouplingPreset(nextId);
    setCouplingPresetId(p.id);
    setCoupling(p.input);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleBuild = () => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built =
        mode === 'standoff'
          ? buildStandoffStudioDoc(standoff)
          : buildCouplingStudioDoc(coupling);
      onCommit(built.doc, true);
      setStatusMsg(
        `Built ${built.label} (${built.faceCount} faces · ${built.volumeMM3.toFixed(0)} mm³).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-standoff-coupling-panel="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'standoff' ? 'secondary' : 'outline'}
          onClick={() => {
            setMode('standoff');
            setStatusMsg(null);
            setErrorMsg(null);
          }}
          data-cad-tab="hw-standoff"
        >
          Hex Standoff
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'coupling' ? 'secondary' : 'outline'}
          onClick={() => {
            setMode('coupling');
            setStatusMsg(null);
            setErrorMsg(null);
          }}
          data-cad-tab="hw-coupling"
        >
          Rigid Coupling
        </Button>
      </div>

      {mode === 'standoff' ? (
        <InspectorSection
          title="PCB Hex Standoff Spacer (DIN/ISO)"
          meta={
            <Badge
              variant={standoffEval.valid ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {standoffEval.valid ? `H ${standoffEval.totalHeightMM.toFixed(1)} mm` : 'WALL LOW'}
            </Badge>
          }
        >
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Standoff Preset</span>
            <NativeSelect
              value={standoffPresetId}
              onChange={(e) => selectStandoffPreset(e.target.value as StandoffPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="standoff-preset"
            >
              {STANDOFF_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Standoff Style</span>
            <NativeSelect
              value={standoff.style}
              onChange={(e) =>
                setStandoff((prev) => ({ ...prev, style: e.target.value as HexStandoffStyle }))
              }
              className="h-7 text-[11px]"
            >
              {STANDOFF_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Hex AF (mm)</span>
              <Input
                type="number"
                min="4"
                step="0.5"
                value={standoff.acrossFlatsMM}
                onChange={(e) =>
                  setStandoff((prev) => ({
                    ...prev,
                    acrossFlatsMM: Math.max(4, Number(e.target.value) || 5.5),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Body H (mm)</span>
              <Input
                type="number"
                min="4"
                step="1"
                value={standoff.bodyHeightMM}
                onChange={(e) =>
                  setStandoff((prev) => ({
                    ...prev,
                    bodyHeightMM: Math.max(4, Number(e.target.value) || 12),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bore Ø (mm)</span>
              <Input
                type="number"
                min="1.5"
                step="0.2"
                value={standoff.boreDiameterMM}
                onChange={(e) =>
                  setStandoff((prev) => ({
                    ...prev,
                    boreDiameterMM: Math.max(1.5, Number(e.target.value) || 2.5),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <MetricGrid>
            <MetricCard
              label="Across Corners"
              value={`${standoffEval.acrossCornersMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="Min Hex Wall"
              value={`${standoffEval.minWallMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="Total Height"
              value={`${standoffEval.totalHeightMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Est. Volume"
              value={`${standoffEval.approxVolumeMM3.toFixed(0)} mm³`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!standoffEval.valid}
            onClick={handleBuild}
            className="w-full"
            data-cad-action="build-3d-hex-standoff"
          >
            Build 3D Hex Standoff in Viewport
          </Button>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="Rigid Shaft Coupling Sleeve (coupling@0)"
          meta={
            <Badge
              variant={couplingEval.valid ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {couplingEval.valid ? `Wall ${couplingEval.minWallMM.toFixed(1)} mm` : 'INVALID'}
            </Badge>
          }
        >
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Coupling Preset</span>
            <NativeSelect
              value={couplingPresetId}
              onChange={(e) => selectCouplingPreset(e.target.value as CouplingPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="coupling-preset"
            >
              {COUPLING_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Outer Ø (mm)</span>
              <Input
                type="number"
                min="12"
                step="2"
                value={coupling.outsideDiaMM}
                onChange={(e) =>
                  setCoupling((prev) => ({
                    ...prev,
                    outsideDiaMM: Math.max(12, Number(e.target.value) || 25),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Length L (mm)</span>
              <Input
                type="number"
                min="12"
                step="2"
                value={coupling.lengthMM}
                onChange={(e) =>
                  setCoupling((prev) => ({
                    ...prev,
                    lengthMM: Math.max(12, Number(e.target.value) || 35),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bore 1 Ø (mm)</span>
              <Input
                type="number"
                min="3"
                step="1"
                value={coupling.bore1MM}
                onChange={(e) =>
                  setCoupling((prev) => ({
                    ...prev,
                    bore1MM: Math.max(3, Number(e.target.value) || 10),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bore 2 Ø (mm)</span>
              <Input
                type="number"
                min="3"
                step="1"
                value={coupling.bore2MM}
                onChange={(e) =>
                  setCoupling((prev) => ({
                    ...prev,
                    bore2MM: Math.max(3, Number(e.target.value) || 12),
                  }))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <MetricGrid>
            <MetricCard
              label="Bore Pair"
              value={`Ø${coupling.bore1MM} / Ø${coupling.bore2MM} mm`}
            />
            <MetricCard
              label="Min Sleeve Wall"
              value={`${couplingEval.minWallMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="Outer Envelope"
              value={`Ø${couplingEval.outsideDiaMM} × ${couplingEval.lengthMM} mm`}
            />
            <MetricCard
              label="Est. Volume"
              value={`${(couplingEval.approxVolumeMM3 / 1000).toFixed(1)} cm³`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!couplingEval.valid}
            onClick={handleBuild}
            className="w-full"
            data-cad-action="build-3d-rigid-coupling"
          >
            Build 3D Rigid Coupling in Viewport
          </Button>
        </InspectorSection>
      )}

      {statusMsg && (
        <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
        >
          {errorMsg}
        </div>
      )}
    </div>
  );
}

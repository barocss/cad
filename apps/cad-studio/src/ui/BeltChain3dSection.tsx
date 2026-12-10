import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  DRIVE_3D_PRESETS,
  buildDrive3dStudioDoc,
  evaluateDrive3dPanel,
  getDrive3dPreset,
  type Drive3dInput,
  type Drive3dPresetId,
} from './beltChain3dPanelModel';

export interface BeltChain3dSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function BeltChain3dSection({ onCommit }: BeltChain3dSectionProps) {
  const initPreset = DRIVE_3D_PRESETS[0];
  const [presetId, setPresetId] = useState<Drive3dPresetId>(initPreset.id);
  const [input, setInput] = useState<Drive3dInput>(initPreset.input);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const evalRes = useMemo(() => evaluateDrive3dPanel(input), [input]);

  const selectPreset = (nextId: Drive3dPresetId) => {
    const p = getDrive3dPreset(nextId);
    setPresetId(p.id);
    setInput(p.input);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const patch = (delta: Partial<Drive3dInput>) => {
    setInput((prev) => ({ ...prev, ...delta }));
    setErrorMsg(null);
  };

  const handleBuild3d = () => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built = buildDrive3dStudioDoc(input);
      onCommit(built.doc, true);
      setStatusMsg(
        `Built ${built.bodyCount}-body 3D drive assembly (${built.totalFaces} faces · ${(built.totalVolumeMM3 / 1000).toFixed(1)} cm³).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const countLabel = input.kind === 'v-belt' ? 'Datum Ø (mm)' : 'Teeth Z';

  return (
    <div className="flex flex-col gap-2.5" data-belt-chain-3d-panel="true">
      <InspectorSection
        title="3D Belt &amp; Chain Drive (pulley@0 + belt@0)"
        meta={
          <Badge variant={evalRes.valid ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
            {evalRes.valid ? `${evalRes.speedRatio.toFixed(2)}:1` : 'OVERLAP'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>3D Drive Preset</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as Drive3dPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="drive-3d-preset"
          >
            {DRIVE_3D_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Driver {countLabel}</span>
            <Input
              type="number"
              min={input.kind === 'v-belt' ? 40 : 10}
              step={input.kind === 'v-belt' ? 4 : 1}
              value={input.driverCount}
              onChange={(e) =>
                patch({ driverCount: Math.max(input.kind === 'v-belt' ? 40 : 10, Number(e.target.value) || 20) })
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Driven {countLabel}</span>
            <Input
              type="number"
              min={input.kind === 'v-belt' ? 40 : 10}
              step={input.kind === 'v-belt' ? 4 : 1}
              value={input.drivenCount}
              onChange={(e) =>
                patch({ drivenCount: Math.max(input.kind === 'v-belt' ? 40 : 10, Number(e.target.value) || 40) })
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Center C (mm)</span>
            <Input
              type="number"
              min="40"
              step="10"
              value={input.centerDistanceMM}
              onChange={(e) => patch({ centerDistanceMM: Math.max(40, Number(e.target.value) || 120) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Bore Ø (mm)</span>
            <Input
              type="number"
              min="6"
              step="2"
              value={input.boreMM}
              onChange={(e) => patch({ boreMM: Math.max(6, Number(e.target.value) || 10) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          {input.kind === 'v-belt' ? (
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>V-Grooves</span>
              <Input
                type="number"
                min="1"
                max="4"
                step="1"
                value={input.vGrooves}
                onChange={(e) => patch({ vGrooves: Math.max(1, Math.min(4, Number(e.target.value) || 1)) })}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          ) : (
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Face Width (mm)</span>
              <Input
                type="number"
                min="4"
                step="1"
                value={input.faceWidthMM}
                onChange={(e) => patch({ faceWidthMM: Math.max(4, Number(e.target.value) || 12) })}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          )}
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>Open Belt / Chain Envelope</span>
            <span className="font-mono text-[var(--ink)]">
              L {evalRes.beltLengthMM.toFixed(1)} mm · θ₁ {evalRes.wrapDriverDeg.toFixed(0)}°
            </span>
          </div>
          <svg
            viewBox={`0 0 ${evalRes.diagram.width} ${evalRes.diagram.height}`}
            className="h-[100px] w-full"
            role="img"
            aria-label="Open belt and pulley drive wrap schematic"
          >
            <line
              x1={evalRes.diagram.cx1}
              y1={evalRes.diagram.cy}
              x2={evalRes.diagram.cx2}
              y2={evalRes.diagram.cy}
              stroke="var(--muted)"
              strokeDasharray="3 3"
              strokeWidth={0.8}
              opacity={0.5}
            />
            <line
              x1={evalRes.diagram.topLine[0]}
              y1={evalRes.diagram.topLine[1]}
              x2={evalRes.diagram.topLine[2]}
              y2={evalRes.diagram.topLine[3]}
              stroke="var(--accent)"
              strokeWidth={2}
            />
            <line
              x1={evalRes.diagram.botLine[0]}
              y1={evalRes.diagram.botLine[1]}
              x2={evalRes.diagram.botLine[2]}
              y2={evalRes.diagram.botLine[3]}
              stroke="var(--accent)"
              strokeWidth={2}
            />
            <circle
              cx={evalRes.diagram.cx1}
              cy={evalRes.diagram.cy}
              r={evalRes.diagram.r1}
              fill="var(--muted)"
              fillOpacity={0.22}
              stroke="var(--ink)"
              strokeOpacity={0.7}
              strokeWidth={1.2}
            />
            <circle
              cx={evalRes.diagram.cx2}
              cy={evalRes.diagram.cy}
              r={evalRes.diagram.r2}
              fill="var(--muted)"
              fillOpacity={0.22}
              stroke="var(--ink)"
              strokeOpacity={0.7}
              strokeWidth={1.2}
            />
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Pitch Ø1 / Ø2 (mm)"
            value={`${evalRes.driverPitchDiaMM.toFixed(1)} / ${evalRes.drivenPitchDiaMM.toFixed(1)}`}
          />
          <MetricCard
            label="Wrap θ₁ / θ₂"
            value={`${evalRes.wrapDriverDeg.toFixed(0)}° / ${evalRes.wrapDrivenDeg.toFixed(0)}°`}
          />
          <MetricCard
            label="Pitch Length L"
            value={`${evalRes.beltLengthMM.toFixed(1)} mm`}
          />
          <MetricCard
            label={evalRes.chainLinksCount !== null ? 'Even Chain Links' : 'Span Angle β'}
            value={
              evalRes.chainLinksCount !== null
                ? `${evalRes.chainLinksCount} links`
                : `${evalRes.spanAngleDeg.toFixed(1)}°`
            }
          />
        </MetricGrid>

        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!evalRes.valid}
          onClick={handleBuild3d}
          className="w-full"
          data-cad-action="build-3d-belt-chain-drive"
        >
          Build 3D 3-Body Drive in Viewport
        </Button>

        {evalRes.error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {evalRes.error}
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
        {statusMsg && (
          <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
            {statusMsg}
          </div>
        )}
      </InspectorSection>
    </div>
  );
}

import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  KEYSEAT_END_OPTIONS,
  SHAFT_3D_PRESETS,
  buildShaft3dStudioDoc,
  evaluateShaft3dPanel,
  getShaft3dPreset,
  type KeyseatEndStyle,
  type Shaft3dInput,
  type Shaft3dPresetId,
} from './steppedShaft3dPanelModel';

export interface SteppedShaft3dSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function SteppedShaft3dSection({ onCommit }: SteppedShaft3dSectionProps) {
  const initPreset = SHAFT_3D_PRESETS[0];
  const [presetId, setPresetId] = useState<Shaft3dPresetId>(initPreset.id);
  const [input, setInput] = useState<Shaft3dInput>(initPreset.input);
  const [buildStatus, setBuildStatus] = useState<string | null>(null);
  const [buildError, setBuildError] = useState<string | null>(null);

  const evalResult = useMemo(() => evaluateShaft3dPanel(input), [input]);

  const selectPreset = (nextId: Shaft3dPresetId) => {
    const p = getShaft3dPreset(nextId);
    setPresetId(p.id);
    setInput(p.input);
    setBuildStatus(null);
    setBuildError(null);
  };

  const patch = (delta: Partial<Shaft3dInput>) => {
    setInput((prev) => ({ ...prev, ...delta }));
    setBuildError(null);
  };

  const handleBuild3d = () => {
    setBuildStatus(null);
    setBuildError(null);
    try {
      const built = buildShaft3dStudioDoc(input);
      onCommit(built.doc, true);
      setBuildStatus(
        `Built 3D stepped shaft (L=${built.totalLengthMM.toFixed(0)} mm · ${built.faceCount} faces · ${(built.volumeMM3 / 1000).toFixed(1)} cm³).`,
      );
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-stepped-shaft-3d-panel="true">
      <InspectorSection
        title="3D Stepped Shaft (shaft@0)"
        meta={
          <Badge variant={evalResult.valid ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
            {evalResult.valid ? `L ${evalResult.totalLengthMM.toFixed(0)} mm` : 'INVALID'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Shaft 3D Preset</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as Shaft3dPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="shaft-3d-preset"
          >
            {SHAFT_3D_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Drive Ø (mm)</span>
            <Input
              type="number"
              min="8"
              step="2"
              value={input.driveDiaMM}
              onChange={(e) => patch({ driveDiaMM: Math.max(8, Number(e.target.value) || 20) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mid Ø (mm)</span>
            <Input
              type="number"
              min="12"
              step="2"
              value={input.centerDiaMM}
              onChange={(e) => patch({ centerDiaMM: Math.max(12, Number(e.target.value) || 32) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Tail Ø (mm)</span>
            <Input
              type="number"
              min="8"
              step="2"
              value={input.tailDiaMM}
              onChange={(e) => patch({ tailDiaMM: Math.max(8, Number(e.target.value) || 20) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>L₁ Drive</span>
            <Input
              type="number"
              min="12"
              step="2"
              value={input.driveLenMM}
              onChange={(e) => patch({ driveLenMM: Math.max(12, Number(e.target.value) || 34) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>L₂ Mid</span>
            <Input
              type="number"
              min="14"
              step="2"
              value={input.centerLenMM}
              onChange={(e) => patch({ centerLenMM: Math.max(14, Number(e.target.value) || 42) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>L₃ Tail</span>
            <Input
              type="number"
              min="12"
              step="2"
              value={input.tailLenMM}
              onChange={(e) => patch({ tailLenMM: Math.max(12, Number(e.target.value) || 28) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Keyseat End Style</span>
            <NativeSelect
              value={input.keyEnds}
              onChange={(e) => patch({ keyEnds: e.target.value as KeyseatEndStyle })}
              className="h-7 text-[11px]"
            >
              {KEYSEAT_END_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Shoulder Fillet (mm)</span>
            <Input
              type="number"
              min="0"
              step="0.5"
              value={input.shoulderFilletMM}
              onChange={(e) => patch({ shoulderFilletMM: Math.max(0, Number(e.target.value) || 0) })}
              className="h-7 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={input.includeKeyseat ? 'secondary' : 'outline'}
            onClick={() => patch({ includeKeyseat: !input.includeKeyseat })}
          >
            Keyseat {input.includeKeyseat ? 'ON' : 'OFF'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={input.includeGroove ? 'secondary' : 'outline'}
            onClick={() => patch({ includeGroove: !input.includeGroove })}
          >
            Circlip Groove {input.includeGroove ? 'ON' : 'OFF'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={input.includeCrossHole ? 'secondary' : 'outline'}
            onClick={() => patch({ includeCrossHole: !input.includeCrossHole })}
          >
            Pin Hole {input.includeCrossHole ? 'ON' : 'OFF'}
          </Button>
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>Longitudinal Section (Keyseat · Groove · Pin)</span>
            <span className="font-mono text-[var(--ink)]">
              Ø{evalResult.maxDiameterMM.toFixed(0)} × {evalResult.totalLengthMM.toFixed(0)} mm
            </span>
          </div>
          <svg
            viewBox={`0 0 ${evalResult.diagram.width} ${evalResult.diagram.height}`}
            className="h-[100px] w-full"
            role="img"
            aria-label="Stepped shaft longitudinal feature schematic"
          >
            <line
              x1={8}
              y1={evalResult.diagram.centerY}
              x2={evalResult.diagram.width - 8}
              y2={evalResult.diagram.centerY}
              stroke="var(--muted)"
              strokeDasharray="4 3"
              strokeWidth={0.8}
              opacity={0.5}
            />
            {evalResult.diagram.stepRects.map((r, i) => (
              <rect
                key={i}
                x={r.x}
                y={r.y}
                width={r.w}
                height={r.h}
                fill="var(--muted)"
                fillOpacity={0.22}
                stroke="var(--ink)"
                strokeOpacity={0.55}
                strokeWidth={1}
              />
            ))}
            {evalResult.diagram.keyseatRect && (
              <rect
                x={evalResult.diagram.keyseatRect.x}
                y={evalResult.diagram.keyseatRect.y}
                width={evalResult.diagram.keyseatRect.w}
                height={evalResult.diagram.keyseatRect.h}
                rx={input.keyEnds === 'end-mill' ? 2 : 0}
                fill="var(--accent)"
                fillOpacity={0.65}
              />
            )}
            {evalResult.diagram.grooveRects.map((g, i) => (
              <rect
                key={i}
                x={g.x}
                y={g.y}
                width={g.w}
                height={g.h}
                fill="var(--panel-2)"
                stroke="var(--accent)"
                strokeWidth={1.1}
              />
            ))}
            {evalResult.diagram.holeCircle && (
              <circle
                cx={evalResult.diagram.holeCircle.cx}
                cy={evalResult.diagram.holeCircle.cy}
                r={evalResult.diagram.holeCircle.r}
                fill="var(--panel-2)"
                stroke="var(--accent)"
                strokeWidth={1.3}
              />
            )}
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Keyseats / Grooves"
            value={`${evalResult.report?.keyseats.length ?? 0} key · ${evalResult.report?.grooves.length ?? 0} grv`}
          />
          <MetricCard
            label="Holes / Shoulders"
            value={`${evalResult.report?.holes.length ?? 0} hole · ${evalResult.report?.shoulders.length ?? 0} shld`}
          />
          <MetricCard
            label="Est. Steel Mass"
            value={`${evalResult.approxMassG.toFixed(0)} g`}
          />
          <MetricCard
            label="Keyway Floor R"
            value={
              evalResult.report?.keyseats[0]
                ? `${evalResult.report.keyseats[0].floorRadius.toFixed(2)} mm`
                : 'None'
            }
          />
        </MetricGrid>

        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!evalResult.valid}
          onClick={handleBuild3d}
          className="w-full"
          data-cad-action="build-3d-stepped-shaft"
        >
          Build 3D Stepped Shaft in Viewport
        </Button>

        {evalResult.error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {evalResult.error}
          </div>
        )}
        {buildError && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {buildError}
          </div>
        )}
        {buildStatus && (
          <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
            {buildStatus}
          </div>
        )}
      </InspectorSection>
    </div>
  );
}

import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  CONNECTOR_PRESETS,
  buildConnectorCutoutStudioDoc,
  evaluateConnectorCutoutPanel,
  getConnectorPreset,
  type ConnectorCutoutInput,
  type ConnectorPresetId,
} from './connectorCutoutPanelModel';

export interface ConnectorCutoutSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function ConnectorCutoutSection({ onCommit }: ConnectorCutoutSectionProps) {
  const initPreset = CONNECTOR_PRESETS[0];
  const [input, setInput] = useState<ConnectorCutoutInput>(initPreset.input);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const evalRes = useMemo(() => evaluateConnectorCutoutPanel(input), [input]);

  const selectPreset = (nextId: ConnectorPresetId) => {
    const p = getConnectorPreset(nextId);
    setInput(p.input);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const patch = (delta: Partial<ConnectorCutoutInput>) => {
    setInput((prev) => ({ ...prev, ...delta }));
    setErrorMsg(null);
  };

  const handleBuild = () => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built = buildConnectorCutoutStudioDoc(input);
      onCommit(built.doc, true);
      setStatusMsg(
        `Built ${built.bodyCount}-body I/O panel + mating plug (${built.totalFaces} faces · 0 overlap).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  // Schematic geometry (224x104)
  const scale = Math.min(180 / Math.max(10, input.panelWidthMM), 78 / Math.max(10, input.panelHeightMM));
  const pw = input.panelWidthMM * scale;
  const ph = input.panelHeightMM * scale;
  const px = (224 - pw) / 2;
  const py = (104 - ph) / 2;
  const ow = Math.min(pw - 4, input.openingWidthMM * scale);
  const oh = Math.min(ph - 4, (evalRes.shape === 'round' ? input.openingWidthMM : input.openingHeightMM) * scale);
  const kw = Math.min(pw - 2, evalRes.keepOutWidthMM * scale);
  const kh = Math.min(ph - 2, evalRes.keepOutHeightMM * scale);
  const rx = evalRes.shape === 'round' ? ow / 2 : evalRes.shape === 'stadium' ? oh / 2 : 3;

  return (
    <div className="flex flex-col gap-2.5" data-connector-cutout-panel="true">
      <InspectorSection
        title="Panel I/O Connector Cutout &amp; Plug"
        meta={
          <Badge variant={evalRes.valid ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
            {evalRes.valid ? evalRes.shape.toUpperCase() : 'FIT ERR'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Connector Standard Preset</span>
          <NativeSelect
            value={input.presetId}
            onChange={(e) => selectPreset(e.target.value as ConnectorPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="connector-preset"
          >
            {CONNECTOR_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>{evalRes.shape === 'round' ? 'Cut Ø (mm)' : 'Cut W (mm)'}</span>
            <Input
              type="number"
              min="3"
              step="0.5"
              value={input.openingWidthMM}
              onChange={(e) => {
                const v = Math.max(3, Number(e.target.value) || 8);
                patch(evalRes.shape === 'round' ? { openingWidthMM: v, openingHeightMM: v } : { openingWidthMM: v });
              }}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Cut H (mm)</span>
            <Input
              type="number"
              min="2"
              step="0.5"
              disabled={evalRes.shape === 'round'}
              value={evalRes.shape === 'round' ? input.openingWidthMM : input.openingHeightMM}
              onChange={(e) => patch({ openingHeightMM: Math.max(2, Number(e.target.value) || 2.5) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Depth (mm)</span>
            <Input
              type="number"
              min="1.5"
              step="0.5"
              value={input.openingDepthMM}
              onChange={(e) => patch({ openingDepthMM: Math.max(1.5, Number(e.target.value) || 6) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Side Gap (mm)</span>
            <Input
              type="number"
              min="0.02"
              step="0.02"
              value={input.clearancePerSideMM}
              onChange={(e) => patch({ clearancePerSideMM: Math.max(0.02, Number(e.target.value) || 0.08) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Keep-Out Margin</span>
            <Input
              type="number"
              min="0.5"
              step="0.5"
              value={input.keepOutMarginMM}
              onChange={(e) => patch({ keepOutMarginMM: Math.max(0.5, Number(e.target.value) || 1.5) })}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>Panel Face Cutout &amp; Keep-Out Zone</span>
            <span className="font-mono text-[var(--ink)]">
              KO {evalRes.keepOutWidthMM.toFixed(1)}×{evalRes.keepOutHeightMM.toFixed(1)} mm
            </span>
          </div>
          <svg
            viewBox="0 0 224 104"
            className="h-[96px] w-full"
            role="img"
            aria-label="Panel connector opening and keep-out envelope schematic"
          >
            <rect
              x={px}
              y={py}
              width={pw}
              height={ph}
              fill="var(--muted)"
              fillOpacity={0.14}
              stroke="var(--ink)"
              strokeOpacity={0.55}
              strokeWidth={1}
            />
            <rect
              x={112 - kw / 2}
              y={52 - kh / 2}
              width={kw}
              height={kh}
              rx={rx + 2}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={1.1}
              strokeDasharray="3.5 2.5"
            />
            <rect
              x={112 - ow / 2}
              y={52 - oh / 2}
              width={ow}
              height={oh}
              rx={rx}
              fill="var(--accent)"
              fillOpacity={0.35}
              stroke="var(--accent)"
              strokeWidth={1.5}
            />
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Cutout Area"
            value={`${evalRes.openingAreaMM2.toFixed(1)} mm²`}
          />
          <MetricCard
            label="Plug Section"
            value={`${evalRes.plugAreaMM2.toFixed(1)} mm²`}
          />
          <MetricCard
            label="Keep-Out Zone"
            value={`${evalRes.keepOutWidthMM.toFixed(1)}×${evalRes.keepOutHeightMM.toFixed(1)}`}
          />
          <MetricCard
            label="Keep-Out Depth"
            value={`${evalRes.keepOutDepthMM.toFixed(1)} mm`}
          />
        </MetricGrid>

        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!evalRes.valid}
          onClick={handleBuild}
          className="w-full"
          data-cad-action="build-3d-connector-assembly"
        >
          Build 3D Panel Cutout + Plug Assembly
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

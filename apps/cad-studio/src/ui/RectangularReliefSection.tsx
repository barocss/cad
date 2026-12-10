import { useEffect, useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  RELIEF_MODE_OPTIONS,
  RELIEF_PRESETS,
  applyRectangularReliefToDoc,
  buildRectangularReliefDemoDoc,
  buildReliefPlanDiagram,
  getReliefPreset,
  inspectActiveReliefTarget,
  type RectangularReliefApplyResult,
  type RectangularReliefMode,
  type RectangularReliefPresetId,
} from './rectangularReliefPanelModel';

export interface RectangularReliefSectionProps {
  readonly doc: StudioDoc;
  readonly outputKey: string;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function RectangularReliefSection({
  doc,
  outputKey,
  onCommit,
}: RectangularReliefSectionProps) {
  const initPreset = RELIEF_PRESETS[0];
  const [presetId, setPresetId] = useState<RectangularReliefPresetId>(initPreset.id);
  const [mode, setMode] = useState<RectangularReliefMode>(initPreset.mode);
  const [minX, setMinX] = useState<number>(initPreset.minX);
  const [minY, setMinY] = useState<number>(initPreset.minY);
  const [maxX, setMaxX] = useState<number>(initPreset.maxX);
  const [maxY, setMaxY] = useState<number>(initPreset.maxY);
  const [depth, setDepth] = useState<number>(initPreset.depth);
  const [lastResult, setLastResult] = useState<RectangularReliefApplyResult | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const targetSummary = useMemo(
    () => inspectActiveReliefTarget(doc, outputKey),
    [doc, outputKey],
  );

  useEffect(() => {
    setErrorMsg(null);
  }, [doc, outputKey]);

  const diagram = useMemo(
    () => buildReliefPlanDiagram(targetSummary?.bounds ?? null, minX, minY, maxX, maxY),
    [targetSummary, minX, minY, maxX, maxY],
  );

  const estimatedDeltaMM3 =
    diagram.footprintWidthMM * diagram.footprintHeightMM * Math.max(0, depth) * (mode === 'emboss' ? 1 : -1);

  const selectPreset = (nextId: RectangularReliefPresetId) => {
    const p = getReliefPreset(nextId);
    setPresetId(p.id);
    setMode(p.mode);
    setMinX(p.minX);
    setMinY(p.minY);
    setMaxX(p.maxX);
    setMaxY(p.maxY);
    setDepth(p.depth);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const fitToActiveBody = () => {
    if (!targetSummary) return;
    setMinX(targetSummary.suggestedMinX);
    setMinY(targetSummary.suggestedMinY);
    setMaxX(targetSummary.suggestedMaxX);
    setMaxY(targetSummary.suggestedMaxY);
    setDepth(targetSummary.suggestedDepth);
    setErrorMsg(null);
    setStatusMsg(`Fitted footprint inside active body (${targetSummary.outputKey}).`);
  };

  const handleApplyToActive = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = applyRectangularReliefToDoc(doc, {
        outputKey,
        minX,
        minY,
        maxX,
        maxY,
        depth,
        mode,
      });
      onCommit(res.doc, false);
      setLastResult(res);
      setStatusMsg(
        `Applied ${mode === 'emboss' ? '+Z emboss' : '−Z engrave'} (${diagram.footprintWidthMM.toFixed(1)}×${diagram.footprintHeightMM.toFixed(1)}×${depth} mm) to active body.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBuildDemoSlab = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const p = getReliefPreset(presetId);
      const res = buildRectangularReliefDemoDoc(presetId, {
        minX,
        minY,
        maxX,
        maxY,
        depth,
        mode,
      });
      onCommit(res.doc, true);
      setLastResult(res);
      setStatusMsg(
        `Built 3D ${p.slabW}×${p.slabD}×${p.slabH} mm slab with ${mode} relief (${res.faceCount} faces).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-rectangular-relief-panel="true">
      <InspectorSection
        title="Rectangular Emboss / Engrave"
        meta={
          <Badge variant={diagram.insideBounds ? 'secondary' : 'warn'} className="font-mono text-[10px]">
            {diagram.insideBounds ? (mode === 'emboss' ? '+Z BOSS' : '−Z POCKET') : 'CHECK XY'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Relief Preset</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as RectangularReliefPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="relief-preset"
          >
            {RELIEF_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Relief Mode</span>
            <NativeSelect
              value={mode}
              onChange={(e) => setMode(e.target.value as RectangularReliefMode)}
              className="h-7 text-[11px]"
              data-cad-field="relief-mode"
            >
              {RELIEF_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Depth (mm)</span>
            <Input
              type="number"
              min="0.2"
              step="0.5"
              value={depth}
              onChange={(e) => setDepth(Math.max(0.2, Number(e.target.value) || 2))}
              className="h-7 px-1.5 font-mono text-[11px]"
              data-cad-field="relief-depth"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Min X (mm)</span>
            <Input
              type="number"
              step="1"
              value={minX}
              onChange={(e) => setMinX(Number(e.target.value) || 0)}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Max X (mm)</span>
            <Input
              type="number"
              step="1"
              value={maxX}
              onChange={(e) => setMaxX(Number(e.target.value) || 20)}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Min Y (mm)</span>
            <Input
              type="number"
              step="1"
              value={minY}
              onChange={(e) => setMinY(Number(e.target.value) || 0)}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Max Y (mm)</span>
            <Input
              type="number"
              step="1"
              value={maxY}
              onChange={(e) => setMaxY(Number(e.target.value) || 15)}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>Top-Face XY Footprint Plan</span>
            <span className="font-mono text-[var(--ink)]">
              {diagram.footprintWidthMM.toFixed(1)}×{diagram.footprintHeightMM.toFixed(1)} mm
            </span>
          </div>
          <svg
            viewBox={`0 0 ${diagram.width} ${diagram.height}`}
            className="h-[104px] w-full"
            role="img"
            aria-label="Top-face rectangular relief footprint diagram"
          >
            <rect
              x={diagram.slabRect.x}
              y={diagram.slabRect.y}
              width={diagram.slabRect.w}
              height={diagram.slabRect.h}
              fill="var(--muted)"
              fillOpacity={0.14}
              stroke="var(--muted)"
              strokeWidth={1}
            />
            <rect
              x={diagram.reliefRect.x}
              y={diagram.reliefRect.y}
              width={diagram.reliefRect.w}
              height={diagram.reliefRect.h}
              fill="var(--accent)"
              fillOpacity={mode === 'emboss' ? 0.34 : 0.14}
              stroke="var(--accent)"
              strokeWidth={1.5}
              strokeDasharray={mode === 'engrave' ? '4 2.5' : undefined}
            />
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Footprint"
            value={`${diagram.footprintWidthMM.toFixed(1)} × ${diagram.footprintHeightMM.toFixed(1)} mm`}
          />
          <MetricCard
            label="Est. Δ Volume"
            value={`${estimatedDeltaMM3 >= 0 ? '+' : ''}${estimatedDeltaMM3.toFixed(0)} mm³`}
          />
          {lastResult && (
            <>
              <MetricCard
                label="Result Volume"
                value={`${lastResult.volumeMM3.toFixed(0)} mm³`}
              />
              <MetricCard
                label="Top Z / Faces"
                value={`${lastResult.bounds.maxZ.toFixed(1)} mm · ${lastResult.faceCount}f`}
              />
            </>
          )}
        </MetricGrid>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={handleBuildDemoSlab}
            data-cad-action="build-rectangular-relief-demo"
          >
            Build 3D Relief Slab
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!targetSummary}
            onClick={handleApplyToActive}
            data-cad-action="apply-rectangular-relief-active"
          >
            Apply to Active Body
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!targetSummary}
            onClick={fitToActiveBody}
          >
            Fit XY
          </Button>
        </div>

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
      </InspectorSection>
    </div>
  );
}

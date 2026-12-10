import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  KICAD_BOARD_PRESETS,
  buildKicadBoardStudioDoc,
  evaluateKicadPcbSource,
  getKicadBoardPreset,
  type KicadBoardPresetId,
} from './kicadPcbPanelModel';

export interface KicadPcbSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function KicadPcbSection({ onCommit }: KicadPcbSectionProps) {
  const initPreset = KICAD_BOARD_PRESETS[0];
  const [presetId, setPresetId] = useState<KicadBoardPresetId>(initPreset.id);
  const [sourceText, setSourceText] = useState<string>(initPreset.source);
  const [showEditor, setShowEditor] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const evalRes = useMemo(() => evaluateKicadPcbSource(sourceText), [sourceText]);

  const selectPreset = (nextId: KicadBoardPresetId) => {
    const p = getKicadBoardPreset(nextId);
    setPresetId(p.id);
    setSourceText(p.source);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleLoad3d = () => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built = buildKicadBoardStudioDoc(evalRes);
      onCommit(built.doc, true);
      setStatusMsg(
        `Loaded 3D PCB "${built.boardName}" (${built.faceCount} faces · ${(built.volumeMM3 / 1000).toFixed(2)} cm³).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-kicad-pcb-panel="true">
      <InspectorSection
        title="KiCad .kicad_pcb Importer &amp; 3D Board"
        meta={
          <Badge
            variant={evalRes.valid && evalRes.boardBrepValid ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {evalRes.valid ? `${evalRes.copperLayers}L · REV ${evalRes.revision}` : 'PARSE ERR'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>KiCad Board Preset</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as KicadBoardPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="kicad-board-preset"
          >
            {KICAD_BOARD_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>2D PCB · Copper · Drills</span>
            <span className="whitespace-nowrap font-mono text-[var(--ink)]">
              {evalRes.widthMM.toFixed(0)}×{evalRes.heightMM.toFixed(0)}×{evalRes.thicknessMM.toFixed(1)} mm
            </span>
          </div>
          <svg
            viewBox={`0 0 ${evalRes.diagram.width} ${evalRes.diagram.height}`}
            className="h-[108px] w-full"
            role="img"
            aria-label="KiCad PCB copper traces, components, and drill holes layout"
          >
            <rect
              x={evalRes.diagram.boardRect.x}
              y={evalRes.diagram.boardRect.y}
              width={evalRes.diagram.boardRect.w}
              height={evalRes.diagram.boardRect.h}
              rx={3}
              fill="var(--muted)"
              fillOpacity={0.16}
              stroke="var(--ink)"
              strokeOpacity={0.65}
              strokeWidth={1.1}
            />
            {evalRes.diagram.components.map((c, i) => (
              <rect
                key={`c-${i}`}
                x={c.x}
                y={c.y}
                width={c.w}
                height={c.h}
                fill="var(--muted)"
                fillOpacity={0.28}
                stroke="var(--muted)"
                strokeWidth={0.8}
              />
            ))}
            {evalRes.diagram.tracks.map((t, i) => (
              <line
                key={`t-${i}`}
                x1={t.x1}
                y1={t.y1}
                x2={t.x2}
                y2={t.y2}
                stroke="var(--accent)"
                strokeWidth={1.6}
                strokeLinecap="round"
              />
            ))}
            {evalRes.diagram.vias.map((v, i) => (
              <circle
                key={`v-${i}`}
                cx={v.cx}
                cy={v.cy}
                r={v.r}
                fill="var(--accent)"
              />
            ))}
            {evalRes.diagram.holes.map((h, i) => (
              <circle
                key={`h-${i}`}
                cx={h.cx}
                cy={h.cy}
                r={h.r}
                fill="var(--panel-2)"
                stroke="var(--ink)"
                strokeWidth={1}
              />
            ))}
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Board Size (mm)"
            value={`${evalRes.widthMM.toFixed(0)}×${evalRes.heightMM.toFixed(0)}×${evalRes.thicknessMM.toFixed(1)}`}
          />
          <MetricCard
            label="Traces / Vias"
            value={`${evalRes.trackCount} trk · ${evalRes.viaCount} via`}
          />
          <MetricCard
            label="Drills / Parts"
            value={`${evalRes.holeCount}d · ${evalRes.componentCount} cmp`}
          />
          <MetricCard
            label="GLB Payload"
            value={`${(evalRes.glbBytes / 1024).toFixed(1)} KB`}
          />
        </MetricGrid>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes.valid}
            onClick={handleLoad3d}
            data-cad-action="load-3d-kicad-pcb"
          >
            Load 3D PCB Solid in Viewport
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => setShowEditor((v) => !v)}
          >
            {showEditor ? 'Hide S-Expr' : 'Edit .kicad_pcb'}
          </Button>
        </div>

        {showEditor && (
          <textarea
            aria-label="KiCad PCB S-expression source"
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            rows={5}
            className="w-full rounded-md border border-border/60 bg-[var(--studio-field)] p-1.5 font-mono text-[10px] text-foreground focus:outline-none"
          />
        )}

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

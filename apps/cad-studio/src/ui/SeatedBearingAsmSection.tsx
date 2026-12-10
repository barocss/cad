import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  SEATED_BEARING_PRESETS,
  SHAFT_FIT_CLASS_OPTIONS,
  buildSeatedBearingAsmDoc,
  evaluateSeatedBearingAsm,
  getSeatedBearingPreset,
  type SeatedBearingAsmInput,
  type SeatedBearingPresetId,
  type ShaftSeatFitClass,
} from './seatedBearingAsmPanelModel';

export interface SeatedBearingAsmSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function SeatedBearingAsmSection({ onCommit }: SeatedBearingAsmSectionProps) {
  const initPreset = SEATED_BEARING_PRESETS[0];
  const [input, setInput] = useState<SeatedBearingAsmInput>({
    presetId: initPreset.id,
    shaftFitClass: 'k5',
    shoulderDiaMM: initPreset.shoulderDiaMM,
    shoulderFilletMM: initPreset.shoulderFilletMM,
    includeKey: true,
    includeRing: true,
  });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const evalRes = useMemo(() => evaluateSeatedBearingAsm(input), [input]);

  const selectPreset = (nextId: SeatedBearingPresetId) => {
    const p = getSeatedBearingPreset(nextId);
    setInput((prev) => ({
      ...prev,
      presetId: p.id,
      shoulderDiaMM: p.shoulderDiaMM,
      shoulderFilletMM: p.shoulderFilletMM,
    }));
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleBuild = () => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built = buildSeatedBearingAsmDoc(input);
      onCommit(built.doc, true);
      setStatusMsg(
        `Built ${built.summary} (${built.totalFaces} faces · ${(built.totalVolumeMM3 / 1000).toFixed(1)} cm³).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-seated-bearing-asm-panel="true">
      <InspectorSection
        title="3D Seated Bearing + Shaft + Hardware"
        meta={
          <Badge variant={evalRes.valid ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
            {evalRes.valid ? `${evalRes.bodyCountPlanned} SOLIDS` : 'ABUTMENT ERR'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>ISO Bearing Series</span>
          <NativeSelect
            value={input.presetId}
            onChange={(e) => selectPreset(e.target.value as SeatedBearingPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="seated-bearing-preset"
          >
            {SEATED_BEARING_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Shaft Seat ISO 286 Fit</span>
          <NativeSelect
            value={input.shaftFitClass}
            onChange={(e) =>
              setInput((prev) => ({
                ...prev,
                shaftFitClass: e.target.value as ShaftSeatFitClass,
              }))
            }
            className="h-7 text-[11px]"
          >
            {SHAFT_FIT_CLASS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Shoulder Ø da (mm)</span>
            <Input
              type="number"
              step="0.5"
              value={input.shoulderDiaMM}
              onChange={(e) =>
                setInput((prev) => ({
                  ...prev,
                  shoulderDiaMM: Math.max(10, Number(e.target.value) || 26),
                }))
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Fillet r (mm)</span>
            <Input
              type="number"
              min="0"
              step="0.2"
              value={input.shoulderFilletMM}
              onChange={(e) =>
                setInput((prev) => ({
                  ...prev,
                  shoulderFilletMM: Math.max(0, Number(e.target.value) || 0),
                }))
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={input.includeKey ? 'secondary' : 'outline'}
            onClick={() => setInput((prev) => ({ ...prev, includeKey: !prev.includeKey }))}
          >
            Parallel Key {input.includeKey ? 'ON' : 'OFF'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={input.includeRing ? 'secondary' : 'outline'}
            onClick={() => setInput((prev) => ({ ...prev, includeRing: !prev.includeRing }))}
          >
            Circlip Ring {input.includeRing ? 'ON' : 'OFF'}
          </Button>
        </div>

        <MetricGrid>
          <MetricCard
            label="Envelope d×D×B"
            value={`${evalRes.boreMM}×${evalRes.outsideMM}×${evalRes.widthMM} mm`}
          />
          <MetricCard
            label="Abutment da"
            value={`${evalRes.daMinMM.toFixed(1)}–${evalRes.daMaxMM.toFixed(1)} mm`}
          />
          <MetricCard
            label="Max Fillet ra"
            value={`≤ ${evalRes.raMaxMM.toFixed(1)} mm`}
          />
          <MetricCard
            label="Seat Interf."
            value={`${evalRes.fitMinInterferenceUm} to +${evalRes.fitMaxInterferenceUm} µm`}
          />
        </MetricGrid>

        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!evalRes.valid}
          onClick={handleBuild}
          className="w-full"
          data-cad-action="build-3d-seated-bearing-asm"
        >
          Build {evalRes.bodyCountPlanned}-Body Shaft &amp; Bearing Assembly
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

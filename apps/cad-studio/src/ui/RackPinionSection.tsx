import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  RACK_PINION_PRESETS,
  buildRackPinionStudioDoc,
  evaluateRackPinionPanel,
  getRackPinionPreset,
  type RackPinionPresetId,
} from './rackPinionPanelModel';

export interface RackPinionSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function RackPinionSection({ onCommit }: RackPinionSectionProps) {
  const init = RACK_PINION_PRESETS[0];
  const [presetId, setPresetId] = useState<RackPinionPresetId>(init.id);
  const [moduleMM, setModuleMM] = useState<number>(init.input.moduleMM);
  const [pinionTeeth, setPinionTeeth] = useState<number>(init.input.pinionTeeth);
  const [rackTeeth, setRackTeeth] = useState<number>(init.input.rackTeeth);
  const [faceWidthMM, setFaceWidthMM] = useState<number>(init.input.faceWidthMM);
  const [rackHeightMM, setRackHeightMM] = useState<number>(init.input.rackHeightMM);
  const [pinionBoreMM, setPinionBoreMM] = useState<number>(init.input.pinionBoreMM);

  const selectPreset = (id: RackPinionPresetId) => {
    const p = getRackPinionPreset(id);
    setPresetId(p.id);
    setModuleMM(p.input.moduleMM);
    setPinionTeeth(p.input.pinionTeeth);
    setRackTeeth(p.input.rackTeeth);
    setFaceWidthMM(p.input.faceWidthMM);
    setRackHeightMM(p.input.rackHeightMM);
    setPinionBoreMM(p.input.pinionBoreMM);
  };

  const specInput = useMemo(() => {
    const base = getRackPinionPreset(presetId).input;
    return {
      ...base,
      moduleMM: Math.max(0.5, Math.min(10, moduleMM)),
      pinionTeeth: Math.max(12, Math.min(100, Math.round(pinionTeeth))),
      rackTeeth: Math.max(4, Math.min(40, Math.round(rackTeeth))),
      faceWidthMM: Math.max(4, Math.min(80, faceWidthMM)),
      rackHeightMM: Math.max(Math.ceil(2.35 * moduleMM), rackHeightMM),
      pinionBoreMM: Math.max(2, pinionBoreMM),
    };
  }, [presetId, moduleMM, pinionTeeth, rackTeeth, faceWidthMM, rackHeightMM, pinionBoreMM]);

  const evalRes = useMemo(() => {
    try {
      return evaluateRackPinionPanel(specInput);
    } catch {
      return null;
    }
  }, [specInput]);

  return (
    <div className="flex flex-col gap-2.5" data-rack-pinion-section="true">
      <InspectorSection
        title="Involute Spur Rack &amp; Pinion (spur-rack@1)"
        meta={
          evalRes && (
            <Badge
              variant={evalRes.meshValid ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {evalRes.meshValid
                ? `ε_α ${evalRes.pairCheck.usableContactRatio.toFixed(2)} · OK`
                : 'INTERFERENCE'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Rack &amp; Pinion Preset
            <NativeSelect
              aria-label="Rack and Pinion Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value as RackPinionPresetId)}
              className="h-6 w-full text-[11px]"
            >
              {RACK_PINION_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Module m
              <Input
                type="number"
                min="0.5"
                max="10"
                step="0.5"
                value={moduleMM}
                onChange={e => setModuleMM(Math.max(0.5, Number(e.target.value) || 2))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Pinion z
              <Input
                type="number"
                min="12"
                max="80"
                step="1"
                value={pinionTeeth}
                onChange={e => setPinionTeeth(Math.max(12, Number(e.target.value) || 20))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Rack Teeth
              <Input
                type="number"
                min="4"
                max="40"
                step="1"
                value={rackTeeth}
                onChange={e => setRackTeeth(Math.max(4, Number(e.target.value) || 14))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Face b (mm)
              <Input
                type="number"
                min="4"
                step="2"
                value={faceWidthMM}
                onChange={e => setFaceWidthMM(Math.max(4, Number(e.target.value) || 16))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Rack H (mm)
              <Input
                type="number"
                min="6"
                step="2"
                value={rackHeightMM}
                onChange={e => setRackHeightMM(Math.max(6, Number(e.target.value) || 14))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Bore Ø (mm)
              <Input
                type="number"
                min="2"
                step="2"
                value={pinionBoreMM}
                onChange={e => setPinionBoreMM(Math.max(2, Number(e.target.value) || 12))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes}
            onClick={() => onCommit(buildRackPinionStudioDoc(specInput), true)}
          >
            Build 3D Meshing Rack + Pinion
          </Button>
        </div>

        {evalRes && (
          <MetricGrid>
            <MetricCard
              label="Travel / Rev"
              value={`${evalRes.travelPerRevMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Pinion Pitch Ø"
              value={`${evalRes.pinionPitchDiameterMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Rack Length / Pitch"
              value={`${evalRes.rackReport.length.toFixed(1)} / ${evalRes.rackReport.pitch.toFixed(2)} mm`}
              wide
            />
            <MetricCard
              label="Contact Ratio ε_α"
              value={`${evalRes.pairCheck.usableContactRatio.toFixed(2)} (ideal ${evalRes.pairCheck.idealContactRatio.toFixed(2)})`}
              wide
            />
            <MetricCard
              label="Backlash"
              value={`${(evalRes.pairCheck.backlash * 1000).toFixed(0)} µm`}
            />
            <MetricCard
              label="Root Fillet ρ"
              value={`${evalRes.rootFilletRadiusMM.toFixed(2)} mm`}
            />
          </MetricGrid>
        )}
      </InspectorSection>
    </div>
  );
}

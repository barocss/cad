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
  HELICAL_ENDS_OPTIONS,
  HELICAL_SPRING_3D_PRESETS,
  buildHelicalSpringStudioDoc,
  evaluateHelicalSpring3dPanel,
  getHelicalSpring3dPreset,
  type HelicalSpringEndsKind,
} from './helicalSpring3dPanelModel';

export interface HelicalSpring3dSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function HelicalSpring3dSection({
  onCommit,
}: HelicalSpring3dSectionProps) {
  const init = HELICAL_SPRING_3D_PRESETS[0];
  const [presetId, setPresetId] = useState<string>(init.id);
  const [wireMM, setWireMM] = useState<number>(init.input.wireDiameterMM);
  const [meanDiaMM, setMeanDiaMM] = useState<number>(init.input.meanDiameterMM);
  const [activeCoils, setActiveCoils] = useState<number>(init.input.activeCoils);
  const [pitchMM, setPitchMM] = useState<number>(init.input.pitchMM);
  const [ends, setEnds] = useState<HelicalSpringEndsKind>(init.input.ends);
  const [loadN, setLoadN] = useState<number>(init.input.loadN);

  const selectPreset = (id: string) => {
    const p = getHelicalSpring3dPreset(id);
    setPresetId(p.id);
    setWireMM(p.input.wireDiameterMM);
    setMeanDiaMM(p.input.meanDiameterMM);
    setActiveCoils(p.input.activeCoils);
    setPitchMM(p.input.pitchMM);
    setEnds(p.input.ends);
    setLoadN(p.input.loadN);
  };

  const activeInput = useMemo(() => {
    const base = getHelicalSpring3dPreset(presetId).input;
    return {
      ...base,
      wireDiameterMM: wireMM,
      meanDiameterMM: meanDiaMM,
      activeCoils,
      pitchMM,
      ends,
      loadN,
    };
  }, [presetId, wireMM, meanDiaMM, activeCoils, pitchMM, ends, loadN]);

  const evalRes = useMemo(() => {
    try {
      return evaluateHelicalSpring3dPanel(activeInput);
    } catch {
      return null;
    }
  }, [activeInput]);

  const dim = evalRes?.dimensions;

  return (
    <div className="flex flex-col gap-2.5" data-helical-spring-3d-section="true">
      <InspectorSection
        title="3D Helical Compression Spring (spring@0)"
        meta={
          evalRes && dim && (
            <Badge
              variant={evalRes.stressSafe ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {evalRes.stressSafe
                ? `k ${(dim.rate ?? 0).toFixed(1)} N/mm`
                : 'OVERSTRESS'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Helical Spring Preset
            <NativeSelect
              aria-label="3D Helical Spring Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value)}
              className="h-6 w-full text-[11px]"
            >
              {HELICAL_SPRING_3D_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            End Condition
            <NativeSelect
              aria-label="Spring End Condition"
              value={ends}
              onChange={e => setEnds(e.target.value as HelicalSpringEndsKind)}
              className="h-6 w-full text-[11px]"
            >
              {HELICAL_ENDS_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Wire d (mm)
              <Input
                type="number"
                min="0.5"
                max="12"
                step="0.2"
                value={wireMM}
                onChange={e => setWireMM(Math.max(0.5, Number(e.target.value) || 2.5))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Mean D (mm)
              <Input
                type="number"
                min="4"
                max="120"
                step="1"
                value={meanDiaMM}
                onChange={e => setMeanDiaMM(Math.max(4, Number(e.target.value) || 18))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Coils N_a
              <Input
                type="number"
                min="2"
                max="20"
                step="1"
                value={activeCoils}
                onChange={e => setActiveCoils(Math.max(2, Number(e.target.value) || 6))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Pitch p (mm)
              <Input
                type="number"
                min="2"
                max="50"
                step="0.5"
                value={pitchMM}
                onChange={e => setPitchMM(Math.max(2, Number(e.target.value) || 7))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="col-span-2 flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Axial Load F (N)
              <Input
                type="number"
                min="0"
                step="20"
                value={loadN}
                onChange={e => setLoadN(Math.max(0, Number(e.target.value) || 180))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes}
            onClick={() => onCommit(buildHelicalSpringStudioDoc(activeInput), true)}
          >
            Build 3D Helical Spring in Viewport
          </Button>
        </div>

        {dim && (
          <MetricGrid>
            <MetricCard
              label="Free / Solid L (mm)"
              value={`${dim.freeLength.toFixed(1)} / ${dim.solidHeight.toFixed(1)}`}
              wide
            />
            <MetricCard
              label="Wahl Shear τ"
              value={`${(dim.load?.shearStress ?? 0).toFixed(0)} MPa`}
            />
            <MetricCard
              label="Index C / K_W"
              value={`${dim.springIndex.toFixed(1)} · ${dim.wahlFactor.toFixed(2)}`}
            />
            <MetricCard
              label="OD / ID (mm)"
              value={`${dim.outerDiameter.toFixed(1)} / ${dim.innerDiameter.toFixed(1)}`}
            />
            <MetricCard
              label="Deflection δ"
              value={`${(dim.load?.deflection ?? 0).toFixed(1)} mm`}
            />
          </MetricGrid>
        )}
      </InspectorSection>
    </div>
  );
}

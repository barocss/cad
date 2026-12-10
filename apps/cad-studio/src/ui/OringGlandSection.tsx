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
  ORING_GLAND_KIND_OPTIONS,
  ORING_GLAND_PRESETS,
  buildOringGlandStudioDoc,
  evaluateOringGlandPanel,
  getOringGlandPreset,
  type OringGlandKind,
} from './oringGlandPanelModel';

export interface OringGlandSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function OringGlandSection({ onCommit }: OringGlandSectionProps) {
  const init = ORING_GLAND_PRESETS[0];
  const [presetId, setPresetId] = useState<string>(init.id);
  const [kind, setKind] = useState<OringGlandKind>(init.input.kind);
  const [grooveDiaMM, setGrooveDiaMM] = useState<number>(init.input.grooveDiameterMM);
  const [grooveWidthMM, setGrooveWidthMM] = useState<number>(init.input.grooveWidthMM);
  const [sealDiaMM, setSealDiaMM] = useState<number>(init.input.sealDiameterMM);
  const [faceDepthMM, setFaceDepthMM] = useState<number>(init.input.faceDepthMM);

  const selectPreset = (id: string) => {
    const p = getOringGlandPreset(id);
    setPresetId(p.id);
    setKind(p.input.kind);
    setGrooveDiaMM(p.input.grooveDiameterMM);
    setGrooveWidthMM(p.input.grooveWidthMM);
    setSealDiaMM(p.input.sealDiameterMM);
    setFaceDepthMM(p.input.faceDepthMM);
  };

  const activeInput = useMemo(() => {
    const base = getOringGlandPreset(presetId).input;
    return {
      ...base,
      kind,
      grooveDiameterMM: Math.max(6, grooveDiaMM),
      grooveWidthMM: Math.max(1.5, grooveWidthMM),
      sealDiameterMM: Math.max(6, sealDiaMM),
      faceDepthMM: Math.max(0.8, faceDepthMM),
    };
  }, [presetId, kind, grooveDiaMM, grooveWidthMM, sealDiaMM, faceDepthMM]);

  const evalRes = useMemo(() => {
    try {
      return evaluateOringGlandPanel(activeInput);
    } catch {
      return null;
    }
  }, [activeInput]);

  const svgUri = useMemo(
    () =>
      evalRes
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evalRes.crossSectionSvg)}`
        : '',
    [evalRes],
  );

  return (
    <div className="flex flex-col gap-2.5" data-oring-gland-section="true">
      <InspectorSection
        title="AS568 O-Ring Gland &amp; Seal"
        meta={
          evalRes && (
            <Badge
              variant={evalRes.passesAllGuidance ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {evalRes.passesAllGuidance
                ? `SQ ${evalRes.report.squeezeStretchedPercent.toFixed(0)}% · OK`
                : `${evalRes.report.warnings.length} WARN`}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            AS568 Seal Preset
            <NativeSelect
              aria-label="AS568 O-Ring Seal Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value)}
              className="h-6 w-full text-[11px]"
            >
              {ORING_GLAND_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Gland Type
            <NativeSelect
              aria-label="O-Ring Gland Type"
              value={kind}
              onChange={e => setKind(e.target.value as OringGlandKind)}
              className="h-6 w-full text-[11px]"
            >
              {ORING_GLAND_KIND_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Groove Ø (mm)
              <Input
                type="number"
                min="6"
                step="0.2"
                value={grooveDiaMM}
                onChange={e => setGrooveDiaMM(Math.max(6, Number(e.target.value) || 26))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Width w (mm)
              <Input
                type="number"
                min="1.5"
                step="0.1"
                value={grooveWidthMM}
                onChange={e => setGrooveWidthMM(Math.max(1.5, Number(e.target.value) || 4.5))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            {kind === 'face' ? (
              <label className="col-span-2 flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Face Groove Depth h (mm)
                <Input
                  type="number"
                  min="0.8"
                  step="0.05"
                  value={faceDepthMM}
                  onChange={e => setFaceDepthMM(Math.max(0.8, Number(e.target.value) || 2.65))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            ) : (
              <label className="col-span-2 flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                {kind === 'piston' ? 'Mating Bore Ø (mm)' : 'Mating Rod Ø (mm)'}
                <Input
                  type="number"
                  min="6"
                  step="0.2"
                  value={sealDiaMM}
                  onChange={e => setSealDiaMM(Math.max(6, Number(e.target.value) || 32))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            )}
          </div>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes}
            onClick={() => {
              if (!evalRes) return;
              onCommit(buildOringGlandStudioDoc(activeInput, evalRes.report), true);
            }}
          >
            Build 3D Gland + Torus O-Ring
          </Button>
        </div>

        {evalRes && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={svgUri}
                alt="AS568 O-ring gland cross-section squeeze and fill diagram"
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Squeeze (Stretched)"
                value={`${evalRes.report.squeezeStretchedPercent.toFixed(1)}%`}
              />
              <MetricCard
                label="Groove Fill"
                value={`${evalRes.report.fillStretchedPercent.toFixed(1)}%`}
              />
              <MetricCard
                label="Ring Stretch"
                value={`${evalRes.report.stretchPercent.toFixed(1)}%`}
              />
              <MetricCard
                label="Gland Depth h"
                value={`${evalRes.report.depth.toFixed(2)} mm`}
              />
              <MetricCard
                label="CS Nominal → Stretched"
                value={`${evalRes.report.crossSection.toFixed(2)} → ${evalRes.report.stretchedCrossSection.toFixed(2)} mm`}
                wide
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>
    </div>
  );
}

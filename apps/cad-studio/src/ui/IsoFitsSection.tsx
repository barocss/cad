import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  ISO_FIT_PRESETS,
  ISO_HOLE_CLASS_OPTIONS,
  ISO_SHAFT_CLASS_OPTIONS,
  evaluateIso286Fit,
  getIsoFitPreset,
  type IsoHoleClass,
  type IsoShaftClass,
} from './isoFitsPanelModel';

export function IsoFitsSection() {
  const init = ISO_FIT_PRESETS[0];
  const [presetId, setPresetId] = useState<string>(init.id);
  const [holeClass, setHoleClass] = useState<IsoHoleClass>(init.holeClass);
  const [shaftClass, setShaftClass] = useState<IsoShaftClass>(init.shaftClass);
  const [nominalMM, setNominalMM] = useState<number>(init.nominalMM);

  const selectPreset = (id: string) => {
    const p = getIsoFitPreset(id);
    setPresetId(p.id);
    setHoleClass(p.holeClass);
    setShaftClass(p.shaftClass);
    setNominalMM(p.nominalMM);
  };

  const fitEval = useMemo(() => {
    try {
      return evaluateIso286Fit(holeClass, shaftClass, nominalMM);
    } catch {
      return null;
    }
  }, [holeClass, shaftClass, nominalMM]);

  const svgUri = useMemo(
    () =>
      fitEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fitEval.zoneDiagramSvg)}`
        : '',
    [fitEval],
  );

  const badgeVariant =
    fitEval?.limits.kind === 'interference'
      ? 'destructive'
      : 'secondary';

  return (
    <div className="flex flex-col gap-2.5" data-iso-fits-section="true">
      <InspectorSection
        title="ISO 286-2 Limits &amp; Fits"
        meta={
          fitEval && (
            <Badge variant={badgeVariant} className="font-mono text-[10px]">
              {fitEval.limits.kind.toUpperCase()}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Preferred Fit Preset
            <NativeSelect
              aria-label="ISO 286 Preferred Fit Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value)}
              className="h-6 w-full text-[11px]"
            >
              {ISO_FIT_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Nominal Ø (mm)
              <Input
                type="number"
                min="3.5"
                max="250"
                step="1"
                value={nominalMM}
                onChange={e => setNominalMM(Math.max(3.5, Math.min(250, Number(e.target.value) || 25)))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Hole Class
              <NativeSelect
                aria-label="ISO 286 Hole Class"
                value={holeClass}
                onChange={e => setHoleClass(e.target.value as IsoHoleClass)}
                className="h-6 w-full text-[11px]"
              >
                {ISO_HOLE_CLASS_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.value}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Shaft Class
              <NativeSelect
                aria-label="ISO 286 Shaft Class"
                value={shaftClass}
                onChange={e => setShaftClass(e.target.value as IsoShaftClass)}
                className="h-6 w-full text-[11px]"
              >
                {ISO_SHAFT_CLASS_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.value}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>
        </div>

        {fitEval && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={svgUri}
                alt={`ISO 286 tolerance zone diagram for ${holeClass}/${shaftClass}`}
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label={`Hole ${holeClass} Limits (mm)`}
                value={`${fitEval.limits.hole.min.toFixed(3)} – ${fitEval.limits.hole.max.toFixed(3)}`}
                wide
              />
              <MetricCard
                label={`Shaft ${shaftClass} Limits (mm)`}
                value={`${fitEval.limits.shaft.min.toFixed(3)} – ${fitEval.limits.shaft.max.toFixed(3)}`}
                wide
              />
              <MetricCard
                label="Min / Max Clr (µm)"
                value={`${fitEval.minClearanceUm.toFixed(0)} / ${fitEval.maxClearanceUm.toFixed(0)}`}
                wide
              />
              <MetricCard
                label="Hole IT Band"
                value={`${fitEval.holeItUm.toFixed(0)} µm`}
              />
              <MetricCard
                label="Shaft IT Band"
                value={`${fitEval.shaftItUm.toFixed(0)} µm`}
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>
    </div>
  );
}

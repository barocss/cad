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
  evaluateWebXrSpatial,
  WEBXR_SCALE_PRESETS,
  WEBXR_SPATIAL_DEFAULTS,
} from './webXrSpatialPanelModel';

export function WebXrSpatialSection() {
  const [scalePresetId, setScalePresetId] = useState(
    WEBXR_SPATIAL_DEFAULTS.scalePresetId,
  );
  const [leftXM, setLeftXM] = useState(WEBXR_SPATIAL_DEFAULTS.leftXM);
  const [leftYM, setLeftYM] = useState(WEBXR_SPATIAL_DEFAULTS.leftYM);
  const [rightXM, setRightXM] = useState(WEBXR_SPATIAL_DEFAULTS.rightXM);
  const [rightYM, setRightYM] = useState(WEBXR_SPATIAL_DEFAULTS.rightYM);

  const res = useMemo(
    () =>
      evaluateWebXrSpatial({
        scalePresetId,
        leftXM,
        leftYM,
        rightXM,
        rightYM,
        heightZM: WEBXR_SPATIAL_DEFAULTS.heightZM,
      }),
    [scalePresetId, leftXM, leftYM, rightXM, rightYM],
  );

  const svgUri = useMemo(
    () =>
      res.spatialSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.spatialSvg)}`
        : '',
    [res.spatialSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-webxr-spatial-section="true">
      <InspectorSection
        title="WebXR Dual-Hand Section &amp; Metrology"
        meta={
          <Badge variant="secondary" className="font-mono text-[10px]">
            {res.measurement.distanceMM.toFixed(1)} mm
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>XR World Scale</span>
            <NativeSelect
              aria-label="XR World Scale"
              value={scalePresetId}
              onChange={(e) =>
                setScalePresetId(
                  e.target.value as typeof WEBXR_SPATIAL_DEFAULTS.scalePresetId,
                )
              }
              className="h-7 text-[11px]"
            >
              {WEBXR_SCALE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Left X (m)</span>
              <Input
                type="number"
                step="0.05"
                value={leftXM}
                onChange={(e) => setLeftXM(Number(e.target.value) || -0.22)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Right X (m)</span>
              <Input
                type="number"
                step="0.05"
                value={rightXM}
                onChange={(e) => setRightXM(Number(e.target.value) || 0.26)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Left Y (m)</span>
              <Input
                type="number"
                step="0.05"
                value={leftYM}
                onChange={(e) => setLeftYM(Number(e.target.value) || 0.05)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Right Y (m)</span>
              <Input
                type="number"
                step="0.05"
                value={rightYM}
                onChange={(e) => setRightYM(Number(e.target.value) || 0.14)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <MetricGrid>
            <MetricCard
              label="Pinch Span"
              value={`${res.measurement.distanceMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Plane Offset"
              value={`${res.sectionPlane.offsetMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="ΔX / ΔY"
              value={`${res.measurement.deltaMM[0].toFixed(0)} / ${res.measurement.deltaMM[1].toFixed(0)} mm`}
            />
            <MetricCard
              label="Normal n_z"
              value={res.sectionPlane.normal[2].toFixed(3)}
            />
          </MetricGrid>

          {svgUri && (
            <img
              src={svgUri}
              alt="WebXR dual-hand spatial section plane and pinch measurement diagram"
              className="w-full rounded border border-border/60 bg-[#0f172a]"
            />
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

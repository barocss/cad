import { useMemo, useState } from 'react';
import type { ManikinPercentile } from '@barocss/cad-cae';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import { MANIKIN_PERCENTILE_OPTIONS } from './bimErgoTwinPanelModel';
import {
  ERGO_IK_VISION_DEFAULTS,
  ERGO_SERVICE_PRESETS,
  ERGO_TOOL_OPTIONS,
  evaluateErgoIkVisionPanel,
  type ErgoServicePresetId,
  type ErgoToolKind,
} from './ergoIkVisionPanelModel';

export function ErgoIkVisionSection() {
  const [presetId, setPresetId] = useState<ErgoServicePresetId>(
    ERGO_IK_VISION_DEFAULTS.presetId,
  );
  const [percentile, setPercentile] = useState<ManikinPercentile>(
    ERGO_IK_VISION_DEFAULTS.percentile,
  );
  const [toolKind, setToolKind] = useState<ErgoToolKind>(
    ERGO_IK_VISION_DEFAULTS.toolKind,
  );
  const [handleLengthMM, setHandleLengthMM] = useState<number>(
    ERGO_IK_VISION_DEFAULTS.handleLengthMM,
  );
  const [targetDepthOffsetMM, setTargetDepthOffsetMM] = useState<number>(
    ERGO_IK_VISION_DEFAULTS.targetDepthOffsetMM,
  );

  const res = useMemo(
    () =>
      evaluateErgoIkVisionPanel({
        presetId,
        percentile,
        toolKind,
        handleLengthMM,
        targetDepthOffsetMM,
      }),
    [presetId, percentile, toolKind, handleLengthMM, targetDepthOffsetMM],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  const allPass =
    res.valid &&
    Boolean(res.armIk?.reachable) &&
    Boolean(res.toolSwing?.swingClearanceOk) &&
    Boolean(res.vision?.visible);

  return (
    <div className="flex flex-col gap-2" data-ergo-ik-vision-section="true">
      <InspectorSection
        title="Manikin Arm IK, Tool Swing &amp; Vision"
        meta={
          <Badge
            variant={allPass ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {allPass ? 'SERVICE OK' : 'CHECK ACCESS'}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Service Target Bay
            <NativeSelect
              aria-label="Ergonomics Service Target"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value as ErgoServicePresetId)}
              className="h-6 w-full text-[11px]"
            >
              {ERGO_SERVICE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Manikin
              <NativeSelect
                aria-label="IK Manikin Percentile"
                value={percentile}
                onChange={(e) => setPercentile(e.target.value as ManikinPercentile)}
                className="h-6 w-full text-[11px]"
              >
                {MANIKIN_PERCENTILE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Service Tool
              <NativeSelect
                aria-label="Service Tool Type"
                value={toolKind}
                onChange={(e) => setToolKind(e.target.value as ErgoToolKind)}
                className="h-6 w-full text-[11px]"
              >
                {ERGO_TOOL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Wrench L (mm)
              <Input
                type="number"
                min="80"
                max="350"
                step="10"
                value={handleLengthMM}
                onChange={(e) => setHandleLengthMM(Number(e.target.value) || 160)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Depth ΔY (mm)
              <Input
                type="number"
                min="-150"
                max="200"
                step="20"
                value={targetDepthOffsetMM}
                onChange={(e) => setTargetDepthOffsetMM(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.armIk && res.toolSwing && res.vision && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="Manikin 3D arm IK skeleton and polar tool swing clearance"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Arm Reach"
                  value={res.armIk.reachable ? 'REACHABLE' : 'OUT RANGE'}
                />
                <MetricCard
                  label="Free Swing"
                  value={`${res.toolSwing.maxContiguousFreeSwingDeg}°`}
                />
                <MetricCard
                  label="Vision LOS"
                  value={
                    res.vision.status === 'clear-binocular'
                      ? 'BINOCULAR'
                      : res.vision.visible
                        ? 'MONOCULAR'
                        : 'OCCLUDED'
                  }
                />
                <MetricCard
                  label="IK Elbow"
                  value={`${res.armIk.anglesDeg.elbowFlexionDeg.toFixed(0)}°`}
                />
                <MetricCard
                  label="Hand Access"
                  value={
                    res.serviceability?.handAccessClearanceOk ? 'CLEAR' : 'TIGHT'
                  }
                />
                <MetricCard
                  label="Min Clear"
                  value={`${res.toolSwing.minClearanceInFreeArcMM.toFixed(1)} mm`}
                />
              </MetricGrid>
            </>
          ) : (
            <p className="text-[11px] text-destructive">{res.error}</p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

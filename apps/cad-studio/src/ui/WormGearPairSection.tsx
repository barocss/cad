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
  evaluateWormGearPairPanel,
  WORM_GEAR_PAIR_DEFAULTS,
  WORM_PAIR_MODE_OPTIONS,
  type WormPairMode,
} from './wormGearPairPanelModel';

export function WormGearPairSection() {
  const [mode, setMode] = useState<WormPairMode>(WORM_GEAR_PAIR_DEFAULTS.mode);
  const [axialModuleMM, setAxialModuleMM] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.axialModuleMM,
  );
  const [wormStarts, setWormStarts] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.wormStarts,
  );
  const [wormDiameterMM, setWormDiameterMM] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.wormDiameterMM,
  );
  const [wheelTeeth, setWheelTeeth] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.wheelTeeth,
  );
  const [faceWidthMM, setFaceWidthMM] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.faceWidthMM,
  );
  const [backlashMM, setBacklashMM] = useState<number>(
    WORM_GEAR_PAIR_DEFAULTS.backlashMM,
  );

  const res = useMemo(
    () =>
      evaluateWormGearPairPanel({
        mode,
        axialModuleMM,
        wormStarts,
        wormDiameterMM,
        wheelTeeth,
        faceWidthMM,
        backlashMM,
      }),
    [mode, axialModuleMM, wormStarts, wormDiameterMM, wheelTeeth, faceWidthMM, backlashMM],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-worm-gear-pair-section="true">
      <InspectorSection
        title="Throated &amp; Cylindrical Worm Pair"
        meta={
          res.valid ? (
            <Badge
              variant={res.interference ? 'destructive' : 'secondary'}
              className="font-mono text-[10px]"
            >
              {res.interference ? 'INTERFERE' : `${res.ratio.toFixed(0)}:1 OK`}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Worm Pair Architecture
            <NativeSelect
              aria-label="Worm Pair Mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as WormPairMode)}
              className="h-6 w-full text-[11px]"
            >
              {WORM_PAIR_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Mod m_x
              <Input
                type="number"
                min="1"
                max="8"
                step="0.5"
                value={axialModuleMM}
                onChange={(e) => setAxialModuleMM(Number(e.target.value) || 2)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Starts z1
              <Input
                type="number"
                min="1"
                max="4"
                step="1"
                value={wormStarts}
                onChange={(e) => setWormStarts(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Teeth z2
              <Input
                type="number"
                min="18"
                max="90"
                step="2"
                value={wheelTeeth}
                onChange={(e) => setWheelTeeth(Number(e.target.value) || 30)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Worm d1
              <Input
                type="number"
                min="12"
                max="120"
                step="2"
                value={wormDiameterMM}
                onChange={(e) => setWormDiameterMM(Number(e.target.value) || 20)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Face b
              <Input
                type="number"
                min="4"
                max="30"
                step="1"
                value={faceWidthMM}
                onChange={(e) => setFaceWidthMM(Number(e.target.value) || 12)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Backlash
              <Input
                type="number"
                min="0"
                max="0.5"
                step="0.02"
                value={backlashMM}
                onChange={(e) => setBacklashMM(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="Worm gear pair geometry and multi-plane clearance check"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Center a"
                  value={`${res.centerDistanceMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Lead γ"
                  value={`${res.leadAngleDeg.toFixed(2)}°`}
                />
                <MetricCard
                  label="Min Clear"
                  value={`${(res.minClearanceMM * 1000).toFixed(0)} µm`}
                />
                <MetricCard
                  label="Self-Lock"
                  value={res.leadAngleDeg < 5.5 ? 'LIKELY' : 'BACKDRIV'}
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

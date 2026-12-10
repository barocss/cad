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
  BEVEL_PAIR_PRESETS,
  INTERNAL_RING_PRESETS,
  buildBevelPairStudioDoc,
  buildInternalRingStudioDoc,
  evaluateBevelPairPanel,
  evaluateInternalRingPanel,
  getBevelPairPreset,
  getInternalRingPreset,
  type GearPairMode,
} from './bevelInternalGearPanelModel';

export interface BevelInternalGearSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function BevelInternalGearSection({
  onCommit,
}: BevelInternalGearSectionProps) {
  const [mode, setMode] = useState<GearPairMode>('bevel');

  // Bevel state
  const initBevel = BEVEL_PAIR_PRESETS[0];
  const [bevelPresetId, setBevelPresetId] = useState<string>(initBevel.id);
  const [bevelMod, setBevelMod] = useState<number>(initBevel.input.moduleMM);
  const [bevelZ1, setBevelZ1] = useState<number>(initBevel.input.pinionTeeth);
  const [bevelZ2, setBevelZ2] = useState<number>(initBevel.input.gearTeeth);
  const [bevelFace, setBevelFace] = useState<number>(initBevel.input.faceWidthMM);

  // Internal ring state
  const initRing = INTERNAL_RING_PRESETS[0];
  const [ringPresetId, setRingPresetId] = useState<string>(initRing.id);
  const [ringMod, setRingMod] = useState<number>(initRing.input.moduleMM);
  const [ringZ1, setRingZ1] = useState<number>(initRing.input.pinionTeeth);
  const [ringZ2, setRingZ2] = useState<number>(initRing.input.ringTeeth);
  const [ringFace, setRingFace] = useState<number>(initRing.input.faceWidthMM);

  const selectBevelPreset = (id: string) => {
    const p = getBevelPairPreset(id);
    setBevelPresetId(p.id);
    setBevelMod(p.input.moduleMM);
    setBevelZ1(p.input.pinionTeeth);
    setBevelZ2(p.input.gearTeeth);
    setBevelFace(p.input.faceWidthMM);
  };

  const selectRingPreset = (id: string) => {
    const p = getInternalRingPreset(id);
    setRingPresetId(p.id);
    setRingMod(p.input.moduleMM);
    setRingZ1(p.input.pinionTeeth);
    setRingZ2(p.input.ringTeeth);
    setRingFace(p.input.faceWidthMM);
  };

  const bevelInput = useMemo(() => {
    const base = getBevelPairPreset(bevelPresetId).input;
    return {
      ...base,
      moduleMM: bevelMod,
      pinionTeeth: bevelZ1,
      gearTeeth: bevelZ2,
      faceWidthMM: bevelFace,
    };
  }, [bevelPresetId, bevelMod, bevelZ1, bevelZ2, bevelFace]);

  const bevelEval = useMemo(() => {
    if (mode !== 'bevel') return null;
    try {
      return evaluateBevelPairPanel(bevelInput);
    } catch {
      return null;
    }
  }, [mode, bevelInput]);

  const ringInput = useMemo(() => {
    const base = getInternalRingPreset(ringPresetId).input;
    return {
      ...base,
      moduleMM: ringMod,
      pinionTeeth: ringZ1,
      ringTeeth: ringZ2,
      faceWidthMM: ringFace,
    };
  }, [ringPresetId, ringMod, ringZ1, ringZ2, ringFace]);

  const ringEval = useMemo(() => {
    if (mode !== 'internal-ring') return null;
    try {
      return evaluateInternalRingPanel(ringInput);
    } catch {
      return null;
    }
  }, [mode, ringInput]);

  return (
    <div className="flex flex-col gap-2.5" data-bevel-internal-gear-section="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'bevel' ? 'secondary' : 'outline'}
          onClick={() => setMode('bevel')}
        >
          90° Bevel Pair
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'internal-ring' ? 'secondary' : 'outline'}
          onClick={() => setMode('internal-ring')}
        >
          Internal Ring
        </Button>
      </div>

      {mode === 'bevel' ? (
        <InspectorSection
          title="Spherical-Involute Bevel Pair (bevel-gear@0)"
          meta={
            bevelEval && (
              <Badge
                variant={bevelEval.valid ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                {bevelEval.valid
                  ? `${bevelEval.check.speedRatio.toFixed(2)}:1 · OK`
                  : 'MESH CHECK'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Bevel Pair Preset
              <NativeSelect
                aria-label="Bevel Gear Pair Preset"
                value={bevelPresetId}
                onChange={e => selectBevelPreset(e.target.value)}
                className="h-6 w-full text-[11px]"
              >
                {BEVEL_PAIR_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Module m (mm)
                <Input
                  type="number"
                  min="0.8"
                  max="8"
                  step="0.5"
                  value={bevelMod}
                  onChange={e => setBevelMod(Math.max(0.8, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Face b (mm)
                <Input
                  type="number"
                  min="3"
                  max="30"
                  step="1"
                  value={bevelFace}
                  onChange={e => setBevelFace(Math.max(3, Number(e.target.value) || 8))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Pinion z₁
                <Input
                  type="number"
                  min="12"
                  max="50"
                  step="1"
                  value={bevelZ1}
                  onChange={e => setBevelZ1(Math.max(12, Number(e.target.value) || 16))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Gear z₂
                <Input
                  type="number"
                  min="12"
                  max="60"
                  step="1"
                  value={bevelZ2}
                  onChange={e => setBevelZ2(Math.max(12, Number(e.target.value) || 32))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!bevelEval}
              onClick={() => onCommit(buildBevelPairStudioDoc(bevelInput), true)}
            >
              Build 3D Meshing Bevel Pair
            </Button>
          </div>

          {bevelEval && (
            <MetricGrid>
              <MetricCard
                label="Pitch Cones δ₁ / δ₂"
                value={`${bevelEval.check.pitchAngles[0].toFixed(1)}° / ${bevelEval.check.pitchAngles[1].toFixed(1)}°`}
                wide
              />
              <MetricCard
                label="Cone Dist R_e"
                value={`${bevelEval.check.coneDistance.toFixed(1)} mm`}
              />
              <MetricCard
                label="Contact Ratio"
                value={`${bevelEval.check.usableContactRatio.toFixed(2)}`}
              />
              <MetricCard
                label="Face / Cone (b/R_e)"
                value={`${(bevelEval.faceToConeRatio * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Backlash"
                value={`${(bevelEval.check.backlash * 1000).toFixed(0)} µm`}
              />
            </MetricGrid>
          )}
        </InspectorSection>
      ) : (
        <InspectorSection
          title="Internal Ring Gear &amp; Pinion"
          meta={
            ringEval && (
              <Badge
                variant={ringEval.valid ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                {ringEval.valid
                  ? `C ${ringEval.centerDistanceMM.toFixed(1)} mm · OK`
                  : 'INTERFERENCE'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Internal Ring Preset
              <NativeSelect
                aria-label="Internal Ring Gear Preset"
                value={ringPresetId}
                onChange={e => selectRingPreset(e.target.value)}
                className="h-6 w-full text-[11px]"
              >
                {INTERNAL_RING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Module m (mm)
                <Input
                  type="number"
                  min="0.8"
                  max="8"
                  step="0.5"
                  value={ringMod}
                  onChange={e => setRingMod(Math.max(0.8, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Face b (mm)
                <Input
                  type="number"
                  min="4"
                  max="60"
                  step="2"
                  value={ringFace}
                  onChange={e => setRingFace(Math.max(4, Number(e.target.value) || 14))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Pinion z₁
                <Input
                  type="number"
                  min="12"
                  max="40"
                  step="1"
                  value={ringZ1}
                  onChange={e => setRingZ1(Math.max(12, Number(e.target.value) || 18))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Ring z₂
                <Input
                  type="number"
                  min="28"
                  max="120"
                  step="2"
                  value={ringZ2}
                  onChange={e => setRingZ2(Math.max(28, Number(e.target.value) || 54))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!ringEval}
              onClick={() => onCommit(buildInternalRingStudioDoc(ringInput), true)}
            >
              Build 3D Ring + Pinion
            </Button>
          </div>

          {ringEval && (
            <MetricGrid>
              <MetricCard
                label="Center Dist / Rim Ø"
                value={`${ringEval.centerDistanceMM.toFixed(1)} / ${ringEval.rimDiameterMM.toFixed(0)} mm`}
                wide
              />
              <MetricCard
                label="Contact Ratio ε_α"
                value={`${ringEval.check.usableContactRatio.toFixed(2)}`}
              />
              <MetricCard
                label="Speed Ratio"
                value={`${(1 / ringEval.check.speedRatio).toFixed(2)}:1`}
              />
              <MetricCard
                label="Ring Tip / Root Ø"
                value={`${ringEval.ringTipDiameterMM.toFixed(1)} / ${ringEval.ringRootDiameterMM.toFixed(1)} mm`}
                wide
              />
            </MetricGrid>
          )}
        </InspectorSection>
      )}
    </div>
  );
}

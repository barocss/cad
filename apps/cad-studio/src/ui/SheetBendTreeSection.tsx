import { useMemo, useState } from 'react';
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
  evaluateSheetBendTree,
  SHEET_BEND_TREE_DEFAULTS,
  SHEET_BEND_TREE_PRESETS,
  type SheetBendPresetId,
} from './sheetBendTreePanelModel';

export function SheetBendTreeSection() {
  const [presetId, setPresetId] = useState<SheetBendPresetId>(
    SHEET_BEND_TREE_DEFAULTS.presetId,
  );
  const [kFactor, setKFactor] = useState(SHEET_BEND_TREE_DEFAULTS.kFactor);
  const [probeTarget, setProbeTarget] = useState<'flange' | 'bend'>(
    SHEET_BEND_TREE_DEFAULTS.probeTarget,
  );
  const [flatCutRadiusMM, setFlatCutRadiusMM] = useState(
    SHEET_BEND_TREE_DEFAULTS.flatCutRadiusMM,
  );

  const selectPreset = (id: SheetBendPresetId) => {
    setPresetId(id);
    const p = SHEET_BEND_TREE_PRESETS.find((x) => x.id === id);
    if (p) setKFactor(p.kFactor);
  };

  const res = useMemo(
    () =>
      evaluateSheetBendTree({
        presetId,
        kFactor,
        probeTarget,
        flatCutRadiusMM,
      }),
    [presetId, kFactor, probeTarget, flatCutRadiusMM],
  );

  const svgUri = useMemo(
    () =>
      res.diagramSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.diagramSvg)}`
        : '',
    [res.diagramSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-sheet-bend-tree-section="true">
      <InspectorSection
        title="Simultaneous Flat↔Folded Bend Tree"
        meta={
          res.valid && (
            <Badge
              variant={res.flatCutValid ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.flatCutValid ? 'REFOLD OK' : 'CHECK'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Sheet Bracket Preset</span>
            <NativeSelect
              aria-label="Sheet Bend Tree Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as SheetBendPresetId)}
              className="h-7 text-[11px]"
            >
              {SHEET_BEND_TREE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>K-Factor</span>
              <Input
                type="number"
                min="0.2"
                max="0.65"
                step="0.02"
                value={kFactor}
                onChange={(e) =>
                  setKFactor(
                    Math.max(0.2, Math.min(0.65, Number(e.target.value) || 0.4)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flat Cut R (mm)</span>
              <Input
                type="number"
                min="1.5"
                max="8"
                step="0.5"
                value={flatCutRadiusMM}
                onChange={(e) =>
                  setFlatCutRadiusMM(
                    Math.max(1.5, Math.min(8, Number(e.target.value) || 4.5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={probeTarget === 'bend' ? 'secondary' : 'outline'}
              onClick={() => setProbeTarget('bend')}
            >
              Probe: Bend Arc
            </Button>
            <Button
              type="button"
              size="xs"
              variant={probeTarget === 'flange' ? 'secondary' : 'outline'}
              onClick={() => setProbeTarget('flange')}
            >
              Probe: 90° Flange
            </Button>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Bend Tree"
                  value={`${res.planeNodeCount} pl · ${res.bendNodeCount} bd`}
                />
                <MetricCard
                  label="Round-Trip Err"
                  value={`${res.roundTripErrMM.toExponential(1)} mm`}
                />
                <MetricCard
                  label="Mapped 3D Pt"
                  value={`(${res.probe3D[0].toFixed(1)}, ${res.probe3D[1].toFixed(1)}, ${res.probe3D[2].toFixed(1)})`}
                  wide
                />
                <MetricCard
                  label="Flat Blank"
                  value={`${res.flatSizeMM[0].toFixed(1)}×${res.flatSizeMM[1].toFixed(1)} mm`}
                />
                <MetricCard
                  label="Cut Hole Area"
                  value={`${res.refoldedHoleAreaMM2.toFixed(1)} mm²`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Simultaneous flat-to-folded sheet bend tree and refolded cut diagram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Sheet bend tree evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

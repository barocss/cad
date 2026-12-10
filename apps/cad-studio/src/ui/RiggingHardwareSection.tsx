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
  evaluateRiggingHardwarePanel,
  RIGGING_HARDWARE_DEFAULTS,
  RIGGING_PART_OPTIONS,
  type RiggingPartKind,
} from './riggingHardwarePanelModel';

export function RiggingHardwareSection() {
  const [kind, setKind] = useState<RiggingPartKind>(
    RIGGING_HARDWARE_DEFAULTS.kind,
  );
  const [primarySizeMM, setPrimarySizeMM] = useState<number>(
    RIGGING_HARDWARE_DEFAULTS.primarySizeMM,
  );
  const [boreDiaMM, setBoreDiaMM] = useState<number>(
    RIGGING_HARDWARE_DEFAULTS.boreDiameterMM,
  );
  const [thickMM, setThickMM] = useState<number>(
    RIGGING_HARDWARE_DEFAULTS.thicknessOrShankMM,
  );
  const [angleDeg, setAngleDeg] = useState<number>(
    RIGGING_HARDWARE_DEFAULTS.bellcrankAngleDeg,
  );

  const res = useMemo(
    () =>
      evaluateRiggingHardwarePanel({
        kind,
        primarySizeMM,
        boreDiameterMM: boreDiaMM,
        thicknessOrShankMM: thickMM,
        bellcrankAngleDeg: angleDeg,
      }),
    [kind, primarySizeMM, boreDiaMM, thickMM, angleDeg],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-rigging-hardware-section="true">
      <InspectorSection
        title="3D Bellcrank, Clevis &amp; Eye-Bolt"
        meta={
          res.valid ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.faceCount} FACES · {res.massSteelG.toFixed(0)} g
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Linkage / Rigging Part</span>
            <NativeSelect
              aria-label="Rigging Hardware Part Type"
              value={kind}
              onChange={(e) => setKind(e.target.value as RiggingPartKind)}
              className="h-7 text-[11px]"
            >
              {RIGGING_PART_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Size L (mm)</span>
              <Input
                type="number"
                min="28"
                max="120"
                step="4"
                value={primarySizeMM}
                onChange={(e) =>
                  setPrimarySizeMM(Math.max(28, Number(e.target.value) || 56))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bore / Pin Ø</span>
              <Input
                type="number"
                min="4"
                max="22"
                step="2"
                value={boreDiaMM}
                onChange={(e) =>
                  setBoreDiaMM(Math.max(4, Number(e.target.value) || 10))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thick / Ring</span>
              <Input
                type="number"
                min="6"
                max="24"
                step="2"
                value={thickMM}
                onChange={(e) =>
                  setThickMM(Math.max(6, Number(e.target.value) || 10))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Arm Angle (°)</span>
              <Input
                type="number"
                min="60"
                max="180"
                step="15"
                value={angleDeg}
                onChange={(e) =>
                  setAngleDeg(Math.max(60, Number(e.target.value) || 90))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Solid Volume"
                  value={`${res.volumeCm3.toFixed(1)} cm³`}
                />
                <MetricCard
                  label="Steel Mass"
                  value={`${res.massSteelG.toFixed(0)} g`}
                />
                <MetricCard
                  label="Surface Area"
                  value={`${res.surfaceAreaCm2.toFixed(1)} cm²`}
                />
                <MetricCard
                  label="B-Rep Faces"
                  value={`${res.faceCount} faces`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Parametric 3D bellcrank, clevis fork, or eye-bolt B-Rep schematic"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Parametric rigging B-Rep synthesis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

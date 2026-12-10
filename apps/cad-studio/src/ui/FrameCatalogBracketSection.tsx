import { useMemo, useState } from 'react';
import type { FrameCornerBracketGussetStyle } from '@barocss/cad-frames';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  BRACKET_GUSSET_OPTIONS,
  CATALOG_SIZE_OPTIONS,
  evaluateFrameCatalogBracket,
  FRAME_CATALOG_BRACKET_DEFAULTS,
} from './frameCatalogBracketPanelModel';

export function FrameCatalogBracketSection() {
  const [sectionSize, setSectionSize] = useState<string>(
    FRAME_CATALOG_BRACKET_DEFAULTS.sectionSize,
  );
  const [gussetStyle, setGussetStyle] =
    useState<FrameCornerBracketGussetStyle>(
      FRAME_CATALOG_BRACKET_DEFAULTS.gussetStyle,
    );
  const [legLengthMM, setLegLengthMM] = useState<number>(
    FRAME_CATALOG_BRACKET_DEFAULTS.legLengthMM,
  );
  const [wallThickMM, setWallThickMM] = useState<number>(
    FRAME_CATALOG_BRACKET_DEFAULTS.wallThicknessMM,
  );
  const [boltDiaMM, setBoltDiaMM] = useState<number>(
    FRAME_CATALOG_BRACKET_DEFAULTS.boltDiameterMM,
  );

  const res = useMemo(
    () =>
      evaluateFrameCatalogBracket({
        sectionSize,
        gussetStyle,
        legLengthMM,
        wallThicknessMM: wallThickMM,
        boltDiameterMM: boltDiaMM,
      }),
    [sectionSize, gussetStyle, legLengthMM, wallThickMM, boltDiaMM],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-frame-catalog-bracket-section="true"
    >
      <InspectorSection
        title="Section Catalog &amp; 3D Corner Bracket"
        meta={
          res.valid ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.bracketFaceCount} FACES · {res.unitMassKgPerM.toFixed(1)} kg/m
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tube Catalog</span>
              <NativeSelect
                aria-label="Structural Tube Catalog Size"
                value={sectionSize}
                onChange={(e) => setSectionSize(e.target.value)}
                className="h-7 text-[11px]"
              >
                {CATALOG_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gusset Style</span>
              <NativeSelect
                aria-label="Corner Bracket Gusset Style"
                value={gussetStyle}
                onChange={(e) =>
                  setGussetStyle(
                    e.target.value as FrameCornerBracketGussetStyle,
                  )
                }
                className="h-7 text-[11px]"
              >
                {BRACKET_GUSSET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Leg (mm)</span>
              <Input
                type="number"
                min="36"
                max="160"
                step="8"
                value={legLengthMM}
                onChange={(e) =>
                  setLegLengthMM(Math.max(36, Number(e.target.value) || 64))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Wall (mm)</span>
              <Input
                type="number"
                min="3"
                max="16"
                step="1"
                value={wallThickMM}
                onChange={(e) =>
                  setWallThickMM(Math.max(3, Number(e.target.value) || 6))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bolt Ø</span>
              <Input
                type="number"
                min="4"
                max="16"
                step="2"
                value={boltDiaMM}
                onChange={(e) =>
                  setBoltDiaMM(Math.max(4, Number(e.target.value) || 8))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Section Area"
                  value={`${res.sectionAreaMM2.toFixed(0)} mm²`}
                />
                <MetricCard
                  label="Perimeter"
                  value={`${res.outerPerimeterMM.toFixed(0)} mm`}
                />
                <MetricCard
                  label="Unit Mass"
                  value={`${res.unitMassKgPerM.toFixed(2)} kg/m`}
                />
                <MetricCard
                  label="Bracket Vol"
                  value={`${res.bracketVolumeCm3.toFixed(1)} cm³`}
                />
                <MetricCard
                  label="B-Rep Faces"
                  value={`${res.bracketFaceCount} faces`}
                />
                <MetricCard
                  label="Gusset"
                  value={gussetStyle}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Structural tube cross-section and gusseted corner bracket schematic"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Section lookup / corner bracket synthesis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

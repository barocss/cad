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
  ECAD_NAILBOARD_DEFAULTS,
  evaluateEcadNailboard,
  NAILBOARD_PRESETS,
  type NailboardPresetId,
} from './ecadClearanceNailboardPanelModel';
import { HarnessRouteDiffSection } from './HarnessRouteDiffSection';

function downloadSvg(filename: string, svg: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function EcadClearanceNailboardSection() {
  const [boardView, setBoardView] = useState<'nailboard' | 'route-diff'>('nailboard');
  const [presetId, setPresetId] = useState<NailboardPresetId>(
    ECAD_NAILBOARD_DEFAULTS.presetId,
  );
  const [lidHeightMM, setLidHeightMM] = useState(
    ECAD_NAILBOARD_DEFAULTS.lidHeightMM,
  );
  const [minClearanceMM, setMinClearanceMM] = useState(
    ECAD_NAILBOARD_DEFAULTS.minClearanceMM,
  );
  const [thermalVias, setThermalVias] = useState(
    ECAD_NAILBOARD_DEFAULTS.thermalVias,
  );
  const [ambientTempC, setAmbientTempC] = useState(
    ECAD_NAILBOARD_DEFAULTS.ambientTempC,
  );

  const res = useMemo(
    () =>
      evaluateEcadNailboard({
        presetId,
        lidHeightMM,
        minClearanceMM,
        thermalVias,
        ambientTempC,
      }),
    [presetId, lidHeightMM, minClearanceMM, thermalVias, ambientTempC],
  );

  const svgUri = useMemo(
    () =>
      res.nailboardSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.nailboardSvg)}`
        : '',
    [res.nailboardSvg],
  );

  const allOk =
    res.valid &&
    res.allClear &&
    (res.thermal?.pass ?? false) &&
    (res.harness?.allValid ?? false);

  return (
    <div className="flex flex-col gap-2.5" data-ecad-nailboard-section="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={boardView === 'nailboard' ? 'secondary' : 'outline'}
          onClick={() => setBoardView('nailboard')}
          data-cad-tab="ecad-board-nailboard"
        >
          Nailboard
        </Button>
        <Button
          type="button"
          size="xs"
          variant={boardView === 'route-diff' ? 'secondary' : 'outline'}
          onClick={() => setBoardView('route-diff')}
          data-cad-tab="ecad-board-route-diff"
        >
          Route &amp; Diff
        </Button>
      </div>
      {boardView === 'route-diff' ? (
        <HarnessRouteDiffSection />
      ) : (
      <InspectorSection
        title="PCB Clearance, Via Path &amp; Nailboard"
        meta={
          res.valid && (
            <Badge
              variant={allOk ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {allOk ? 'ECAD OK' : 'CHECK'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Harness &amp; Enclosure Preset</span>
            <NativeSelect
              aria-label="Harness Nailboard Preset"
              value={presetId}
              onChange={(e) =>
                setPresetId(e.target.value as NailboardPresetId)
              }
              className="h-7 text-[11px]"
            >
              {NAILBOARD_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Lid Z (mm)</span>
              <Input
                type="number"
                min="6"
                max="30"
                step="0.5"
                value={lidHeightMM}
                onChange={(e) =>
                  setLidHeightMM(
                    Math.max(6, Math.min(30, Number(e.target.value) || 11.5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Min Clr (mm)</span>
              <Input
                type="number"
                min="0.2"
                max="8"
                step="0.5"
                value={minClearanceMM}
                onChange={(e) =>
                  setMinClearanceMM(
                    Math.max(0.2, Math.min(8, Number(e.target.value) || 1.5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thermal Vias</span>
              <Input
                type="number"
                min="1"
                max="64"
                step="2"
                value={thermalVias}
                onChange={(e) =>
                  setThermalVias(
                    Math.max(1, Math.min(64, Number(e.target.value) || 12)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tamb (°C)</span>
              <Input
                type="number"
                min="-10"
                max="85"
                step="5"
                value={ambientTempC}
                onChange={(e) =>
                  setAmbientTempC(
                    Math.max(-10, Math.min(85, Number(e.target.value) || 35)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.harness && res.thermal ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Lid Clearance"
                  value={`${(res.clearance[0]?.clearanceMM ?? 0).toFixed(2)} mm`}
                />
                <MetricCard
                  label="IC Tj / Rth"
                  value={`${res.thermal.estimatedTempC.toFixed(0)}°C · ${res.thermal.rThermalCPerW.toFixed(1)}`}
                />
                <MetricCard
                  label="Wire Cut BOM"
                  value={`${res.harness.totalCutLengthMM.toFixed(0)} mm`}
                />
                <MetricCard
                  label="Branches"
                  value={`${res.harness.branches.length} · ${res.harness.bendRadiusViolations} err`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Multi-branch 3D wire harness manufacturing nailboard SVG"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() =>
                  downloadSvg(
                    `${res.harness!.harnessId.toLowerCase()}-nailboard.svg`,
                    res.nailboardSvg,
                  )
                }
                className="w-full"
              >
                Export Harness Nailboard (.svg)
              </Button>
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'ECAD nailboard evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
      )}
    </div>
  );
}

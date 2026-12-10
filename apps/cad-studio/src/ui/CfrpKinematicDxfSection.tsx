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
  CFRP_KINEMATIC_DEFAULTS,
  CFRP_LAYUP_PRESETS,
  evaluateCfrpKinematicDxfPanel,
  type CfrpLayupPresetId,
} from './cfrpKinematicDxfPanelModel';

function downloadDxf(filename: string, text: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: 'application/dxf;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function CfrpKinematicDxfSection() {
  const [layupId, setLayupId] = useState<CfrpLayupPresetId>(
    CFRP_KINEMATIC_DEFAULTS.layupId,
  );
  const [domeHeightMM, setDomeHeightMM] = useState<number>(
    CFRP_KINEMATIC_DEFAULTS.domeHeightMM,
  );
  const [rosetteAngleDeg, setRosetteAngleDeg] = useState<number>(
    CFRP_KINEMATIC_DEFAULTS.rosetteAngleDeg,
  );
  const [lockAngleDeg, setLockAngleDeg] = useState<number>(
    CFRP_KINEMATIC_DEFAULTS.lockAngleDeg,
  );
  const [dartReliefEnabled, setDartReliefEnabled] = useState<boolean>(
    CFRP_KINEMATIC_DEFAULTS.dartReliefEnabled,
  );

  const res = useMemo(
    () =>
      evaluateCfrpKinematicDxfPanel({
        layupId,
        domeHeightMM,
        rosetteAngleDeg,
        lockAngleDeg,
        dartReliefEnabled,
      }),
    [layupId, domeHeightMM, rosetteAngleDeg, lockAngleDeg, dartReliefEnabled],
  );

  const svgUri = useMemo(
    () =>
      res.heatmapSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.heatmapSvg)}`
        : '',
    [res.heatmapSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-cfrp-kinematic-dxf-section="true">
      <InspectorSection
        title="Kinematic Draping &amp; CNC Ply DXF"
        meta={
          res.drape ? (
            <Badge
              variant={res.drape.drapingFeasible ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.drape.drapingFeasible ? 'DRAPE OK' : `${res.drape.wrinkledCellCount} WRINKLE`}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            CFRP Layup Schedule
            <NativeSelect
              aria-label="CFRP Layup Schedule"
              value={layupId}
              onChange={(e) => setLayupId(e.target.value as CfrpLayupPresetId)}
              className="h-6 w-full text-[11px]"
            >
              {CFRP_LAYUP_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Dome (mm)
              <Input
                type="number"
                min="40"
                max="180"
                step="10"
                value={domeHeightMM}
                onChange={(e) => setDomeHeightMM(Number(e.target.value) || 100)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Rosette (°)
              <Input
                type="number"
                min="-90"
                max="90"
                step="15"
                value={rosetteAngleDeg}
                onChange={(e) => setRosetteAngleDeg(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Lock (°)
              <Input
                type="number"
                min="15"
                max="55"
                step="5"
                value={lockAngleDeg}
                onChange={(e) => setLockAngleDeg(Number(e.target.value) || 35)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={dartReliefEnabled ? 'secondary' : 'outline'}
              onClick={() => setDartReliefEnabled((v) => !v)}
            >
              Dart Relief: {dartReliefEnabled ? 'ON' : 'OFF'}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!res.dxf}
              onClick={() =>
                res.dxf && downloadDxf(`cfrp-${layupId}-plies.dxf`, res.dxf.dxfText)
              }
            >
              Export Ply DXF
            </Button>
          </div>

          {res.valid && res.clt && res.drape && res.dxf && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="CFRP kinematic draping shear heatmap and 2D flat pattern"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Eff Ex"
                  value={`${(res.clt.effectiveExMPa / 1000).toFixed(1)} GPa`}
                />
                <MetricCard
                  label="Max Shear"
                  value={`${res.drape.maxShearAngleDeg.toFixed(1)}°`}
                />
                <MetricCard
                  label="Area Err"
                  value={`${res.drape.areaConservationErrorPct.toFixed(2)}%`}
                />
                <MetricCard
                  label="DXF Cut L"
                  value={`${(res.dxf.totalCutPerimeterMM / 1000).toFixed(2)} m`}
                />
                <MetricCard
                  label="Dart Cuts"
                  value={`${res.drape.dartProposals.length} cuts`}
                />
                <MetricCard
                  label="Ramp Valid"
                  value={
                    res.zones.every((z) => z.dropOffValid) ? '≥1:20 OK' : 'CHECK'
                  }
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

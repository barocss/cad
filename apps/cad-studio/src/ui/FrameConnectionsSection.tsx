import { useMemo, useState } from 'react';
import type {
  FrameBasePlateBoltPattern,
  FrameClampStyle,
  FrameLugStyle,
} from '@barocss/cad-frames';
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
  BASE_PLATE_PATTERN_OPTIONS,
  CLAMP_STYLE_OPTIONS,
  FRAME_CONNECTION_DEFAULTS,
  FRAME_CONNECTION_PRESETS,
  LUG_STYLE_OPTIONS,
  buildFrameConnectionStudioDoc,
  evaluateFrameConnection,
  getFrameConnectionPreset,
  type FrameConnectionKind,
} from './frameConnectionsPanelModel';

export interface FrameConnectionsSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function FrameConnectionsSection({
  onCommit,
}: FrameConnectionsSectionProps) {
  const [kind, setKind] = useState<FrameConnectionKind>(
    FRAME_CONNECTION_DEFAULTS.kind,
  );
  const [widthMM, setWidthMM] = useState<number>(
    FRAME_CONNECTION_DEFAULTS.widthMM,
  );
  const [lengthMM, setLengthMM] = useState<number>(
    FRAME_CONNECTION_DEFAULTS.lengthMM,
  );
  const [thicknessMM, setThicknessMM] = useState<number>(
    FRAME_CONNECTION_DEFAULTS.thicknessMM,
  );
  const [holeDiaMM, setHoleDiaMM] = useState<number>(
    FRAME_CONNECTION_DEFAULTS.holeDiaMM,
  );
  const [boltPattern, setBoltPattern] = useState<FrameBasePlateBoltPattern>(
    FRAME_CONNECTION_DEFAULTS.boltPattern,
  );
  const [lugStyle, setLugStyle] = useState<FrameLugStyle>(
    FRAME_CONNECTION_DEFAULTS.lugStyle,
  );
  const [clampStyle, setClampStyle] = useState<FrameClampStyle>(
    FRAME_CONNECTION_DEFAULTS.clampStyle,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const selectKind = (nextKind: FrameConnectionKind) => {
    const p = getFrameConnectionPreset(nextKind);
    setKind(nextKind);
    setWidthMM(p.defaultWidthMM);
    setLengthMM(p.defaultLengthMM);
    setThicknessMM(p.defaultThickMM);
    setHoleDiaMM(p.defaultHoleDiaMM);
    setStatusMsg(null);
  };

  const res = useMemo(
    () =>
      evaluateFrameConnection({
        kind,
        widthMM,
        lengthMM,
        thicknessMM,
        holeDiaMM,
        boltPattern,
        lugStyle,
        clampStyle,
      }),
    [kind, widthMM, lengthMM, thicknessMM, holeDiaMM, boltPattern, lugStyle, clampStyle],
  );

  const handleBuild = () => {
    try {
      const nextDoc = buildFrameConnectionStudioDoc(res);
      onCommit(nextDoc, true);
      setStatusMsg(
        `Built ${res.bodyName} (${res.solidCount} solid${res.solidCount === 1 ? '' : 's'} · ${res.totalFaces} faces · ${res.steelMassG.toFixed(0)} g).`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const wLabel = kind === 'tube-clamp' ? 'Tube Ø (mm)' : 'Width (mm)';
  const lLabel =
    kind === 'lifting-lug'
      ? 'Height (mm)'
      : kind === 'tube-clamp'
        ? 'Band W (mm)'
        : 'Length (mm)';
  const dLabel = kind === 'lifting-lug' ? 'Pin Ø (mm)' : 'Bolt Ø (mm)';

  const svgSpanX = Math.max(widthMM, lengthMM, 40) * 1.45;
  const svgSpanY = Math.max(widthMM, lengthMM, 40) * 0.72;
  const mapX = (x: number) => 110 + (x / svgSpanX) * 180;
  const mapY = (y: number) => 46 - (y / svgSpanY) * 68;
  const pxPerMM = 180 / svgSpanX;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-frame-connections-section="true"
    >
      <InspectorSection
        title="Structural Connections 3D Hardware"
        meta={
          <Badge
            variant={res.valid ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {res.valid ? `${res.steelMassG.toFixed(0)} g` : 'CHECK'}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Connection Hardware Type</span>
            <NativeSelect
              aria-label="Structural Connection Type"
              value={kind}
              onChange={(e) =>
                selectKind(e.target.value as FrameConnectionKind)
              }
              className="h-7 text-[11px]"
              data-cad-field="frame-connection-kind"
            >
              {FRAME_CONNECTION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          {kind === 'base-plate' && (
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Anchor Bolt Pattern</span>
              <NativeSelect
                aria-label="Base Plate Bolt Pattern"
                value={boltPattern}
                onChange={(e) =>
                  setBoltPattern(e.target.value as FrameBasePlateBoltPattern)
                }
                className="h-7 text-[11px]"
              >
                {BASE_PLATE_PATTERN_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}

          {kind === 'lifting-lug' && (
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Lug Configuration</span>
              <NativeSelect
                aria-label="Lifting Lug Style"
                value={lugStyle}
                onChange={(e) => setLugStyle(e.target.value as FrameLugStyle)}
                className="h-7 text-[11px]"
              >
                {LUG_STYLE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}

          {kind === 'tube-clamp' && (
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Clamp Style</span>
              <NativeSelect
                aria-label="Tube Clamp Style"
                value={clampStyle}
                onChange={(e) =>
                  setClampStyle(e.target.value as FrameClampStyle)
                }
                className="h-7 text-[11px]"
              >
                {CLAMP_STYLE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>{wLabel}</span>
              <Input
                type="number"
                min="16"
                step="4"
                value={widthMM}
                onChange={(e) =>
                  setWidthMM(Math.max(16, Number(e.target.value) || 40))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>{lLabel}</span>
              <Input
                type="number"
                min="16"
                step="4"
                value={lengthMM}
                onChange={(e) =>
                  setLengthMM(Math.max(16, Number(e.target.value) || 40))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thick t (mm)</span>
              <Input
                type="number"
                min="2"
                step="1"
                value={thicknessMM}
                onChange={(e) =>
                  setThicknessMM(Math.max(2, Number(e.target.value) || 8))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>{dLabel}</span>
              <Input
                type="number"
                min="4"
                step="1"
                value={holeDiaMM}
                onChange={(e) =>
                  setHoleDiaMM(Math.max(4, Number(e.target.value) || 10))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>Bolt / Pin Footprint</span>
              <span className="font-mono text-foreground">
                {res.boltCount}× Ø{holeDiaMM} mm
              </span>
            </div>
            <svg
              viewBox="0 0 220 92"
              className="h-[88px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="Structural frame connection bolt hole plan schematic"
            >
              <rect
                x={mapX(-(kind === 'splice-plate' ? lengthMM : widthMM) / 2)}
                y={mapY((kind === 'splice-plate' ? widthMM : lengthMM) / 2)}
                width={
                  (kind === 'splice-plate' ? lengthMM : widthMM) * pxPerMM
                }
                height={
                  Math.min(
                    76,
                    (kind === 'splice-plate' ? widthMM : lengthMM) *
                      (68 / svgSpanY),
                  )
                }
                rx={4}
                fill="var(--accent)"
                fillOpacity={0.22}
                stroke="var(--accent)"
                strokeWidth={1.3}
              />
              {res.boltCentersXY.map(([bx, by], i) => (
                <circle
                  key={`${bx}-${by}-${i}`}
                  cx={mapX(bx)}
                  cy={mapY(by)}
                  r={Math.max(2.5, (holeDiaMM / 2) * pxPerMM)}
                  fill="#0f172a"
                  stroke="#38bdf8"
                  strokeWidth={1.3}
                />
              ))}
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Solids / Faces"
              value={`${res.solidCount}s · ${res.totalFaces}f`}
            />
            <MetricCard
              label="Steel Mass"
              value={`${res.steelMassG.toFixed(0)} g`}
            />
            <MetricCard
              label="Volume"
              value={`${res.volumeCM3.toFixed(1)} cm³`}
            />
            <MetricCard
              label="Bolt / Pin Holes"
              value={`${res.boltCount}× Ø${holeDiaMM}`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid}
            onClick={handleBuild}
            className="w-full"
            data-cad-action="build-frame-connection-3d"
          >
            Build 3D Connection in Viewport
          </Button>

          {statusMsg && (
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10.5px] text-foreground">
              {statusMsg}
            </div>
          )}

          {res.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {res.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}

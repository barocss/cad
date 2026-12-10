import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  FRAME_ALLOY_OPTIONS,
  FRAME_PROFILE_PRESETS,
  buildFrameMemberStudioDoc,
  evaluateFrameProfilePanel,
  getFrameProfilePreset,
  type FrameAlloyId,
  type FrameProfilePresetId,
} from './frameSection3dPanelModel';
import { FrameConnectionsSection } from './FrameConnectionsSection';

export interface FrameSection3dSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type Frame3dSubMode = 'profile' | 'connections';

export function FrameSection3dSection({ onCommit }: FrameSection3dSectionProps) {
  const [subMode, setSubMode] = useState<Frame3dSubMode>('profile');
  const init = FRAME_PROFILE_PRESETS[0];
  const [presetId, setPresetId] = useState<FrameProfilePresetId>(init.id);
  const [alloyId, setAlloyId] = useState<FrameAlloyId>(init.defaultAlloy);
  const [lengthMM, setLengthMM] = useState<number>(init.defaultLengthMM);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectPreset = (nextId: FrameProfilePresetId) => {
    const p = getFrameProfilePreset(nextId);
    setPresetId(p.id);
    setAlloyId(p.defaultAlloy);
    setLengthMM(p.defaultLengthMM);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const evalRes = useMemo(
    () => evaluateFrameProfilePanel(presetId, alloyId, lengthMM),
    [presetId, alloyId, lengthMM],
  );

  const handleBuild = (portalMode: boolean) => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const built = buildFrameMemberStudioDoc(presetId, lengthMM, portalMode);
      onCommit(built.doc, true);
      setStatusMsg(
        `Built ${built.label} (${built.bodyCount} ${built.bodyCount === 1 ? 'solid' : 'solids'} · ${built.totalFaces} faces).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-frame-section-3d-panel="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={subMode === 'profile' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('profile')}
          data-cad-tab="frame-3d-profile"
        >
          3D Profiles
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'connections' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('connections')}
          data-cad-tab="frame-3d-connections"
        >
          Connections
        </Button>
      </div>
      {subMode === 'connections' ? (
        <FrameConnectionsSection onCommit={onCommit} />
      ) : (
      <InspectorSection
        title="Structural Section &amp; 3D Frame Builder"
        meta={
          <Badge variant={evalRes.valid ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
            {evalRes.valid ? `${evalRes.areaMM2.toFixed(0)} mm²` : 'ERR'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Standard Structural Profile</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as FrameProfilePresetId)}
            className="h-7 text-[11px]"
            data-cad-field="frame-section-preset"
          >
            {FRAME_PROFILE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Material Alloy</span>
            <NativeSelect
              value={alloyId}
              onChange={(e) => setAlloyId(e.target.value as FrameAlloyId)}
              className="h-7 text-[11px]"
            >
              {FRAME_ALLOY_OPTIONS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Member Length (mm)</span>
            <Input
              type="number"
              min="40"
              step="20"
              value={lengthMM}
              onChange={(e) => setLengthMM(Math.max(40, Number(e.target.value) || 240))}
              className="h-7 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>True Cross-Section Profile</span>
            <span className="whitespace-nowrap font-mono text-[var(--ink)]">
              {evalRes.widthMM.toFixed(1)}×{evalRes.heightMM.toFixed(1)} mm
            </span>
          </div>
          <svg
            viewBox="0 0 220 112"
            className="h-[104px] w-full"
            role="img"
            aria-label="Structural frame cross-section geometry"
          >
            {evalRes.svgLoops.map((lp, idx) => (
              <path
                key={idx}
                d={lp.d}
                fill={lp.isHole ? 'var(--panel-2)' : 'var(--accent)'}
                fillOpacity={lp.isHole ? 1 : 0.34}
                stroke="var(--accent)"
                strokeWidth={1.3}
              />
            ))}
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Section Area"
            value={`${evalRes.areaMM2.toFixed(1)} mm²`}
          />
          <MetricCard
            label="Linear Mass"
            value={`${evalRes.linearMassKgPerM.toFixed(2)} kg/m`}
          />
          <MetricCard
            label="Bounding Box"
            value={`${evalRes.widthMM.toFixed(0)} × ${evalRes.heightMM.toFixed(0)} mm`}
          />
          <MetricCard
            label="Member Mass"
            value={`${(evalRes.totalMassKg * 1000).toFixed(0)} g`}
          />
        </MetricGrid>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!evalRes.valid}
            onClick={() => handleBuild(false)}
            data-cad-action="build-3d-frame-beam"
          >
            Build 3D Beam
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!evalRes.valid}
            onClick={() => handleBuild(true)}
            data-cad-action="build-3d-frame-portal"
          >
            3-Bar Portal
          </Button>
        </div>

        {evalRes.error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {evalRes.error}
          </div>
        )}
        {errorMsg && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
            {statusMsg}
          </div>
        )}
      </InspectorSection>
      )}
    </div>
  );
}

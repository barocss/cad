import { useMemo, useState } from 'react';
import type { BeltDriveKind, TaperedBearingArrangement } from '@barocss/cad-cae/mechanical';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import { BeltChain3dSection } from './BeltChain3dSection';
import {
  BELT_KIND_OPTIONS,
  BELT_POWER_PRESETS,
  TAPERED_ARRANGEMENT_OPTIONS,
  TAPERED_BEARING_PRESETS,
  evaluateBeltBallscrewPanel,
  evaluateTaperedBearingPanel,
  getBeltPreset,
  getTaperedPreset,
  type BeltPresetId,
  type TaperedPresetId,
} from './taperedBeltPanelModel';

export interface TaperedBeltSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type TaperedBeltMode = 'cae' | 'drive-3d';

export function TaperedBeltSection({ onCommit }: TaperedBeltSectionProps) {
  const [subMode, setSubMode] = useState<TaperedBeltMode>('cae');
  // Paired Tapered Roller Bearing state
  const initTap = TAPERED_BEARING_PRESETS[0];
  const [tapPresetId, setTapPresetId] = useState<TaperedPresetId>(initTap.id);
  const [tapArr, setTapArr] = useState<TaperedBearingArrangement>(initTap.input.arrangement);
  const [tapKaN, setTapKaN] = useState<number>(initTap.input.externalAxialLoadN);
  const [tapRpm, setTapRpm] = useState<number>(initTap.input.speedRpm);
  const [tapSpacingMm, setTapSpacingMm] = useState<number>(initTap.input.centerSpacingMM);

  // V-Belt & Ballscrew state
  const initBelt = BELT_POWER_PRESETS[0];
  const [beltPresetId, setBeltPresetId] = useState<BeltPresetId>(initBelt.id);
  const [beltKind, setBeltKind] = useState<BeltDriveKind>(initBelt.belt.beltKind);
  const [beltPowerKw, setBeltPowerKw] = useState<number>(
    (initBelt.belt.transmittedPowerW ?? 15000) / 1000,
  );
  const [beltCount, setBeltCount] = useState<number>(initBelt.belt.beltCount ?? 3);
  const [screwSpanMm, setScrewSpanMm] = useState<number>(
    initBelt.ballscrew.unsupportedLengthMM ?? 900,
  );

  const selectTapPreset = (id: TaperedPresetId) => {
    const p = getTaperedPreset(id);
    setTapPresetId(p.id);
    setTapArr(p.input.arrangement);
    setTapKaN(p.input.externalAxialLoadN);
    setTapRpm(p.input.speedRpm);
    setTapSpacingMm(p.input.centerSpacingMM);
  };

  const selectBeltPreset = (id: BeltPresetId) => {
    const p = getBeltPreset(id);
    setBeltPresetId(p.id);
    setBeltKind(p.belt.beltKind);
    setBeltPowerKw((p.belt.transmittedPowerW ?? 4000) / 1000);
    setBeltCount(p.belt.beltCount ?? 1);
    setScrewSpanMm(p.ballscrew.unsupportedLengthMM ?? 650);
  };

  const tapRes = useMemo(() => {
    try {
      const base = getTaperedPreset(tapPresetId).input;
      return evaluateTaperedBearingPanel({
        ...base,
        arrangement: tapArr,
        externalAxialLoadN: tapKaN,
        speedRpm: Math.max(10, tapRpm),
        centerSpacingMM: Math.max(30, tapSpacingMm),
      });
    } catch {
      return null;
    }
  }, [tapPresetId, tapArr, tapKaN, tapRpm, tapSpacingMm]);

  const beltRes = useMemo(() => {
    try {
      const base = getBeltPreset(beltPresetId);
      return evaluateBeltBallscrewPanel(
        {
          ...base.belt,
          beltKind,
          transmittedPowerW: Math.max(100, beltPowerKw * 1000),
          beltCount: Math.max(1, Math.min(12, Math.round(beltCount))),
        },
        {
          ...base.ballscrew,
          unsupportedLengthMM: Math.max(100, screwSpanMm),
        },
      );
    } catch {
      return null;
    }
  }, [beltPresetId, beltKind, beltPowerKw, beltCount, screwSpanMm]);

  return (
    <div className="flex flex-col gap-2.5" data-tapered-belt-section="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={subMode === 'cae' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('cae')}
          data-cad-tab="tapered-belt-cae"
        >
          Taper &amp; Belt CAE
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'drive-3d' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('drive-3d')}
          data-cad-tab="tapered-belt-3d"
        >
          3D Belt / Chain
        </Button>
      </div>
      {subMode === 'drive-3d' ? (
        <BeltChain3dSection onCommit={onCommit} />
      ) : (
        <>
          <InspectorSection
        title="Paired Tapered Roller Bearings (ISO 281)"
        meta={
          tapRes && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              GOV {tapRes.governingBearing} · S₀ {tapRes.minStaticSafetyFactor.toFixed(1)}×
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Paired Tapered Shaft Preset</span>
          <NativeSelect
            aria-label="Tapered Bearing Preset"
            value={tapPresetId}
            onChange={e => selectTapPreset(e.target.value as TaperedPresetId)}
            className="h-7 text-[11px]"
          >
            {TAPERED_BEARING_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Mounting Arrangement</span>
          <NativeSelect
            aria-label="Tapered Arrangement"
            value={tapArr}
            onChange={e => setTapArr(e.target.value as TaperedBearingArrangement)}
            className="h-7 text-[11px]"
          >
            {TAPERED_ARRANGEMENT_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Thrust K_a (N)</span>
            <Input
              type="number"
              min="-50000"
              max="50000"
              step="500"
              value={tapKaN}
              onChange={e => setTapKaN(Number(e.target.value) || 0)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Speed (RPM)</span>
            <Input
              type="number"
              min="50"
              max="10000"
              step="100"
              value={tapRpm}
              onChange={e => setTapRpm(Number(e.target.value) || 1500)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Span (mm)</span>
            <Input
              type="number"
              min="30"
              max="600"
              step="10"
              value={tapSpacingMm}
              onChange={e => setTapSpacingMm(Number(e.target.value) || 120)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {tapRes && (
          <MetricGrid>
            <MetricCard
              label="System L10h"
              value={`${Math.round(tapRes.systemL10hHours).toLocaleString()} h`}
            />
            <MetricCard
              label="Spread Eff"
              value={`${tapRes.effectiveLoadCenterSpreadMM.toFixed(0)} mm`}
            />
            <MetricCard
              label="P_A / P_B"
              value={`${(tapRes.bearingA.equivalentDynamicLoadN / 1000).toFixed(1)} / ${(tapRes.bearingB.equivalentDynamicLoadN / 1000).toFixed(1)} kN`}
              wide
            />
          </MetricGrid>
        )}
      </InspectorSection>

      <InspectorSection
        title="Belt Drive &amp; Ballscrew Buckling"
        meta={
          beltRes && (
            <Badge
              variant={
                beltRes.belt.slipSafetyFactor >= 1 && beltRes.ballscrew.bucklingSafetyFactor >= 1.5
                  ? 'secondary'
                  : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              SLIP SF {beltRes.belt.slipSafetyFactor.toFixed(2)}×
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Belt &amp; Screw Transmission Preset</span>
          <NativeSelect
            aria-label="Belt Power Preset"
            value={beltPresetId}
            onChange={e => selectBeltPreset(e.target.value as BeltPresetId)}
            className="h-7 text-[11px]"
          >
            {BELT_POWER_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Belt Profile</span>
          <NativeSelect
            aria-label="Belt Kind"
            value={beltKind}
            onChange={e => setBeltKind(e.target.value as BeltDriveKind)}
            className="h-7 text-[11px]"
          >
            {BELT_KIND_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Power (kW)</span>
            <Input
              type="number"
              min="0.5"
              max="200"
              step="1"
              value={beltPowerKw}
              onChange={e => setBeltPowerKw(Number(e.target.value) || 15)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Belts N</span>
            <Input
              type="number"
              min="1"
              max="12"
              step="1"
              value={beltCount}
              onChange={e => setBeltCount(Number(e.target.value) || 3)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Screw L (mm)</span>
            <Input
              type="number"
              min="150"
              max="3000"
              step="50"
              value={screwSpanMm}
              onChange={e => setScrewSpanMm(Number(e.target.value) || 900)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {beltRes && (
          <MetricGrid>
            <MetricCard
              label="Belt Pitch L"
              value={`${beltRes.belt.beltLengthMM.toFixed(0)} mm`}
            />
            <MetricCard
              label="Belt Speed"
              value={`${beltRes.belt.beltSpeedMPerS.toFixed(1)} m/s`}
            />
            <MetricCard
              label="Hub Pull"
              value={`${(beltRes.belt.shaftHubLoadN / 1000).toFixed(2)} kN`}
            />
            <MetricCard
              label="Screw η / SF_b"
              value={`${(beltRes.ballscrew.overallEfficiency * 100).toFixed(0)}% · ${beltRes.ballscrew.bucklingSafetyFactor.toFixed(1)}×`}
            />
          </MetricGrid>
        )}
      </InspectorSection>
        </>
      )}
    </div>
  );
}

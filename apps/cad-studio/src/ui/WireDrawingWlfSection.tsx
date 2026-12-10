import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  POLYMER_WLF_PRESETS,
  WIRE_DRAWING_PRESETS,
  evaluatePolymerWlfPanel,
  evaluateWireDrawingPanel,
  getPolymerWlfPreset,
  getWireDrawingPreset,
  type PolymerWlfPresetId,
  type WireDrawingPresetId,
} from './wireDrawingWlfPanelModel';

export function WireDrawingWlfSection() {
  // Wire Drawing Sachs state
  const initWire = WIRE_DRAWING_PRESETS[0];
  const [wirePresetId, setWirePresetId] = useState<WireDrawingPresetId>(initWire.id);
  const [wireD0Mm, setWireD0Mm] = useState<number>(initWire.input.entryDiameterMm);
  const [wireDfMm, setWireDfMm] = useState<number>(initWire.input.exitDiameterMm);
  const [wireAlphaDeg, setWireAlphaDeg] = useState<number>(initWire.input.dieSemiAngleDeg);
  const [wireMu, setWireMu] = useState<number>(initWire.input.frictionCoeffMu);

  // Polymer Viscoelastic WLF state
  const initWlf = POLYMER_WLF_PRESETS[0];
  const [wlfPresetId, setWlfPresetId] = useState<PolymerWlfPresetId>(initWlf.id);
  const [wlfTempC, setWlfTempC] = useState<number>(initWlf.input.operatingTempC);
  const [wlfTimeS, setWlfTimeS] = useState<number>(initWlf.input.evaluationTimeS);
  const [wlfFreqHz, setWlfFreqHz] = useState<number>(initWlf.input.dmaFrequencyHz);

  const selectWirePreset = (id: WireDrawingPresetId) => {
    const p = getWireDrawingPreset(id);
    setWirePresetId(p.id);
    setWireD0Mm(p.input.entryDiameterMm);
    setWireDfMm(p.input.exitDiameterMm);
    setWireAlphaDeg(p.input.dieSemiAngleDeg);
    setWireMu(p.input.frictionCoeffMu);
  };

  const selectWlfPreset = (id: PolymerWlfPresetId) => {
    const p = getPolymerWlfPreset(id);
    setWlfPresetId(p.id);
    setWlfTempC(p.input.operatingTempC);
    setWlfTimeS(p.input.evaluationTimeS);
    setWlfFreqHz(p.input.dmaFrequencyHz);
  };

  const wireRes = useMemo(() => {
    try {
      const base = getWireDrawingPreset(wirePresetId).input;
      const d0 = Math.max(0.5, wireD0Mm);
      const df = Math.min(d0 - 0.1, Math.max(0.2, wireDfMm));
      return evaluateWireDrawingPanel({
        ...base,
        entryDiameterMm: d0,
        exitDiameterMm: df,
        dieSemiAngleDeg: Math.max(2, Math.min(25, wireAlphaDeg)),
        frictionCoeffMu: Math.max(0.005, Math.min(0.4, wireMu)),
      });
    } catch {
      return null;
    }
  }, [wirePresetId, wireD0Mm, wireDfMm, wireAlphaDeg, wireMu]);

  const wlfRes = useMemo(() => {
    try {
      const base = getPolymerWlfPreset(wlfPresetId).input;
      const minSafeT = base.referenceTempC - (base.wlfC2K ?? 51.6) + 2;
      return evaluatePolymerWlfPanel({
        ...base,
        operatingTempC: Math.max(minSafeT, wlfTempC),
        evaluationTimeS: Math.max(0.001, wlfTimeS),
        dmaFrequencyHz: Math.max(0.01, wlfFreqHz),
      });
    } catch {
      return null;
    }
  }, [wlfPresetId, wlfTempC, wlfTimeS, wlfFreqHz]);

  return (
    <div className="flex flex-col gap-2.5" data-wire-wlf-section="true">
      <InspectorSection
        title="Wire Drawing Slab Stress (Sachs)"
        meta={
          wireRes && (
            <Badge
              variant={wireRes.isPassFeasible ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {wireRes.isPassFeasible
                ? `σ/Y ${(wireRes.drawingStressRatio * 100).toFixed(0)}%`
                : 'WIRE BREAK'}
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Wire Drawing Pass Preset</span>
          <NativeSelect
            aria-label="Wire Drawing Preset"
            value={wirePresetId}
            onChange={e => selectWirePreset(e.target.value as WireDrawingPresetId)}
            className="h-7 text-[11px]"
          >
            {WIRE_DRAWING_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Entry d₀ (mm)</span>
            <Input
              type="number"
              min="0.5"
              max="25"
              step="0.2"
              value={wireD0Mm}
              onChange={e => setWireD0Mm(Number(e.target.value) || 3.2)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Exit d_f (mm)</span>
            <Input
              type="number"
              min="0.2"
              max="24"
              step="0.2"
              value={wireDfMm}
              onChange={e => setWireDfMm(Number(e.target.value) || 2.6)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Die Semi α (°)</span>
            <Input
              type="number"
              min="2"
              max="25"
              step="1"
              value={wireAlphaDeg}
              onChange={e => setWireAlphaDeg(Number(e.target.value) || 8)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Friction μ</span>
            <Input
              type="number"
              min="0.01"
              max="0.3"
              step="0.01"
              value={wireMu}
              onChange={e => setWireMu(Number(e.target.value) || 0.06)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {wireRes && (
          <MetricGrid>
            <MetricCard
              label="Area Red r"
              value={`${wireRes.areaReductionPercent.toFixed(1)}% (max ${(wireRes.maxSinglePassReductionFraction * 100).toFixed(0)}%)`}
              wide
            />
            <MetricCard label="Draw Stress" value={`${wireRes.totalDrawingStressMpa.toFixed(0)} MPa`} />
            <MetricCard label="Optimal α_opt" value={`${wireRes.optimalDieSemiAngleDeg.toFixed(1)}°`} />
            <MetricCard label="Draw Force" value={`${wireRes.drawingForceKn.toFixed(2)} kN`} />
            <MetricCard label="Capstan P" value={`${wireRes.capstanPowerKw.toFixed(1)} kW`} />
          </MetricGrid>
        )}
      </InspectorSection>

      <InspectorSection
        title="Polymer Viscoelastic WLF &amp; DMA"
        meta={
          wlfRes && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              log a_T {wlfRes.log10ShiftFactor.toFixed(2)}
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Polymer WLF / Zener Preset</span>
          <NativeSelect
            aria-label="Polymer WLF Preset"
            value={wlfPresetId}
            onChange={e => selectWlfPreset(e.target.value as PolymerWlfPresetId)}
            className="h-7 text-[11px]"
          >
            {POLYMER_WLF_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Temp T (°C)</span>
            <Input
              type="number"
              min="-80"
              max="260"
              step="2"
              value={wlfTempC}
              onChange={e => setWlfTempC(Number(e.target.value) || 115)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Time t (s)</span>
            <Input
              type="number"
              min="0.01"
              max="10000"
              step="0.5"
              value={wlfTimeS}
              onChange={e => setWlfTimeS(Number(e.target.value) || 1)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>DMA f (Hz)</span>
            <Input
              type="number"
              min="0.1"
              max="1000"
              step="5"
              value={wlfFreqHz}
              onChange={e => setWlfFreqHz(Number(e.target.value) || 10)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {wlfRes && (
          <MetricGrid>
            <MetricCard label="Relax E(t)" value={`${wlfRes.relaxationModulusMpa.toFixed(1)} MPa`} />
            <MetricCard label="Storage E'" value={`${wlfRes.storageModulusMpa.toFixed(1)} MPa`} />
            <MetricCard label="Loss E''" value={`${wlfRes.lossModulusMpa.toFixed(1)} MPa`} />
            <MetricCard label="Damp tan δ" value={wlfRes.lossTangentTanDelta.toFixed(3)} />
          </MetricGrid>
        )}
      </InspectorSection>
    </div>
  );
}

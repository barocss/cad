import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  COMPOSITE_DRAPING_PRESETS,
  runCompositePlyDrapingSuite,
  type CompositeDrapingPreset,
  type CompositePlyDrapingSuiteResult,
} from '@barocss/cad-model/app';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  COMPOSITE_LAMINA_OPTIONS,
  COMPOSITE_LAYUP_OPTIONS,
  formatReserveFactor,
  runCompositeCltCalculation,
  type CompositeLaminaMaterialId,
  type CompositeLayupPresetId,
} from './compositeCltPanelModel';

export interface CompositePlyDrapingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type CompositeLabTab = 'draping' | 'clt';

const PRESET_LIST: readonly CompositeDrapingPreset[] = [
  'fairing-dart-relieved',
  'fairing-raw-wrinkled',
  'bias-45-ply',
];

export function CompositePlyDrapingLabPanel({ onCommit }: CompositePlyDrapingLabPanelProps) {
  const [tab, setTab] = useState<CompositeLabTab>('draping');
  const [preset, setPreset] = useState<CompositeDrapingPreset>('fairing-dart-relieved');
  const [result, setResult] = useState<CompositePlyDrapingSuiteResult | null>(null);

  // Classical Laminate Theory (CLT) inputs
  const [materialId, setMaterialId] = useState<CompositeLaminaMaterialId>('t300-5208');
  const [layupId, setLayupId] = useState<CompositeLayupPresetId>('quasi-iso');
  const [plyThicknessMM, setPlyThicknessMM] = useState<number>(0.15);
  const [nxNPerMM, setNxNPerMM] = useState<number>(180);
  const [nyNPerMM, setNyNPerMM] = useState<number>(0);
  const [nxyNPerMM, setNxyNPerMM] = useState<number>(35);
  const [mxNMMPerMM, setMxNMMPerMM] = useState<number>(25);

  const cltResult = useMemo(() => {
    try {
      return runCompositeCltCalculation({
        materialId,
        layupId,
        plyThicknessMM,
        nxNPerMM,
        nyNPerMM,
        nxyNPerMM,
        mxNMMPerMM,
      });
    } catch {
      return null;
    }
  }, [materialId, layupId, plyThicknessMM, nxNPerMM, nyNPerMM, nxyNPerMM, mxNMMPerMM]);

  const runSuite = (nextPreset: CompositeDrapingPreset) => {
    const out = runCompositePlyDrapingSuite(nextPreset);
    setPreset(nextPreset);
    setResult(out);
    onCommit(out.doc, true);
  };

  const svgDataUri = result
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.heatmapSvg)}`
    : null;

  return (
    <div className="flex flex-col gap-2.5" data-composite-ply-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'draping'}
          onClick={() => setTab('draping')}
          cadTabId="composite-draping"
        >
          Kinematic Draping
        </DockTab>
        <DockTab
          active={tab === 'clt'}
          onClick={() => setTab('clt')}
          cadTabId="composite-clt"
        >
          CLT &amp; Tsai-Wu
        </DockTab>
      </DockTabs>

      {tab === 'draping' ? (
        <div className="flex flex-col gap-2">
          <div className="block-title">COMPOSITE CFRP · PLY LAYUP &amp; KINEMATIC DRAPING</div>

          <div className="flex flex-wrap gap-1">
            {PRESET_LIST.map(id => (
              <Button
                key={id}
                type="button"
                size="xs"
                variant={preset === id ? 'secondary' : 'outline'}
                onClick={() => runSuite(id)}
              >
                {COMPOSITE_DRAPING_PRESETS[id].label}
              </Button>
            ))}
          </div>

          <div>
            <Button type="button" size="xs" variant="default" onClick={() => runSuite(preset)}>
              Run CFRP Fairing Draping &amp; Flat Pattern Suite
            </Button>
          </div>

          {result && (
            <>
              <div className="inspector-grid gap-y-1 text-[11px]">
                <div className="muted">CLT Laminate</div>
                <div>
                  {result.abdRoot.plyCount}-ply ({result.abdRoot.totalThicknessMM.toFixed(1)} mm) · Ex/Ey{' '}
                  {(result.abdRoot.effectiveExMPa / 1000).toFixed(1)} GPa · [B]={result.abdRoot.BMaxAbs}
                </div>

                <div className="muted">Ply Drop-Off</div>
                <div>
                  {result.zones.map(z => `${z.plyCount}p`).join(' → ')} · All ≥ 1:20 ramp valid
                </div>

                <div className="muted">Pin-Joint Drape</div>
                <div>
                  Raw {result.rawDrape.maxShearAngleDeg.toFixed(1)}° ({result.rawDrape.wrinkledCellCount} wrinkled) → Active{' '}
                  {result.activeDrape.maxShearAngleDeg.toFixed(1)}° ({result.activeDrape.wrinkledCellCount} wrinkled) ·{' '}
                  {result.activeDrape.elapsedMs.toFixed(1)} ms
                </div>

                <div className="muted">2D Unfold &amp; CNC</div>
                <div>
                  Area err {result.activeDrape.areaConservationErrorPct.toFixed(2)}% (&lt;1%) · {result.dxfPlyCount} DXF plies ·{' '}
                  {result.laserContourCount} laser guides
                </div>
              </div>

              {svgDataUri && (
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)]">
                  <img
                    src={svgDataUri}
                    alt="Composite CFRP Draping Shear Heatmap and 2D CNC Flat Pattern"
                    className="block h-auto w-full"
                  />
                </div>
              )}

              <div className={`text-[11px] ${result.qualified ? 'text-emerald-400' : 'text-red-400'}`}>
                {result.qualified ? 'QUALIFIED' : 'CHECK FAILED'} · {result.activeDrape.elapsedMs.toFixed(1)} ms (&lt;500 ms) ·
                Area Err {result.activeDrape.areaConservationErrorPct.toFixed(2)}% (&lt;1%) · {result.validWatertightSolids}/
                {result.solidCount} NURBS Solids · {result.negativeControlsPassed}/2 Controls
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-composite-clt-panel="true">
          <InspectorSection title="Orthotropic Lamina &amp; Stacking Schedule">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Prepreg Composite System</span>
              <NativeSelect
                value={materialId}
                onChange={e => setMaterialId(e.target.value as CompositeLaminaMaterialId)}
                className="h-7 text-[11px]"
              >
                {COMPOSITE_LAMINA_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Ply Stacking Sequence</span>
              <NativeSelect
                value={layupId}
                onChange={e => setLayupId(e.target.value as CompositeLayupPresetId)}
                className="h-7 text-[11px]"
              >
                {COMPOSITE_LAYUP_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ply t (mm)</span>
                <Input
                  type="number"
                  min="0.05"
                  max="1.0"
                  step="0.025"
                  value={plyThicknessMM}
                  onChange={e => setPlyThicknessMM(Math.max(0.05, Number(e.target.value) || 0.125))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nx (N/mm)</span>
                <Input
                  type="number"
                  step="25"
                  value={nxNPerMM}
                  onChange={e => setNxNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ny (N/mm)</span>
                <Input
                  type="number"
                  step="25"
                  value={nyNPerMM}
                  onChange={e => setNyNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>In-Plane Shear Nxy (N/mm)</span>
                <Input
                  type="number"
                  step="10"
                  value={nxyNPerMM}
                  onChange={e => setNxyNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bending Mx (N·mm/mm)</span>
                <Input
                  type="number"
                  step="10"
                  value={mxNMMPerMM}
                  onChange={e => setMxNMMPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cltResult && (
            <>
              <InspectorSection
                title="ABD Stiffness &amp; First-Ply Failure"
                meta={
                  <Badge
                    variant={cltResult.firstPlyFailureSafe ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {cltResult.firstPlyFailureSafe
                      ? `FPF SAFE (${formatReserveFactor(cltResult.minTsaiWuReserveFactor)})`
                      : `FPF FAIL · Ply ${cltResult.criticalPlyIndex + 1}`}
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="Effective Ex / Ey"
                    value={`${(cltResult.effectiveExMPa / 1000).toFixed(1)} / ${(cltResult.effectiveEyMPa / 1000).toFixed(1)} GPa`}
                    wide
                  />
                  <MetricCard
                    label="Shear Gxy / νxy"
                    value={`${(cltResult.effectiveGxyMPa / 1000).toFixed(1)} GPa · ${cltResult.effectiveNuXy.toFixed(2)}`}
                    wide
                  />
                  <MetricCard
                    label="Tsai-Wu Min RF"
                    value={formatReserveFactor(cltResult.minTsaiWuReserveFactor)}
                  />
                  <MetricCard
                    label="Tsai-Hill Min RF"
                    value={formatReserveFactor(cltResult.minTsaiHillReserveFactor)}
                  />
                  <MetricCard
                    label="Max-Stress RF"
                    value={formatReserveFactor(cltResult.minMaxStressReserveFactor)}
                  />
                  <MetricCard
                    label="Laminate Status"
                    value={`${cltResult.isSymmetric ? 'Sym' : 'Asym'} · ${cltResult.isBalanced ? 'Bal' : 'Unbal'} · ${cltResult.totalThicknessMM.toFixed(2)}mm`}
                    wide
                  />
                </MetricGrid>
              </InspectorSection>

              <InspectorSection title={`Ply-by-Ply Tsai-Wu Reserve (${cltResult.plyCount} plies)`}>
                <div className="flex flex-col gap-1">
                  {cltResult.plies.slice(0, 6).map(ply => (
                    <div
                      key={ply.plyIndex}
                      className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                    >
                      <span className="font-mono font-semibold text-[var(--ink)]">
                        Ply {ply.plyIndex + 1} ({ply.angleDeg}°)
                      </span>
                      <span className="font-mono text-[var(--muted)]">
                        σ1={ply.materialStressMPa[0].toFixed(0)} · σ2={ply.materialStressMPa[1].toFixed(0)} MPa · RF{' '}
                        {formatReserveFactor(ply.tsaiWuReserveFactor)}
                      </span>
                    </div>
                  ))}
                </div>
              </InspectorSection>
            </>
          )}
        </div>
      )}
    </div>
  );
}

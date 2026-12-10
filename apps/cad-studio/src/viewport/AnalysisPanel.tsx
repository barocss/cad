import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { SurfaceAnalysisAxis, SurfaceAnalysisCurvatureMetric, SurfaceAnalysisPullAxis } from '@barocss/gpu/viewer';
import type { SurfaceAnalysisSettings } from './analysis';
import type { MapKind } from './scalarMaps';
import type { GpuDfmSummary } from './useGpuMaps';

interface ClassACheckSnapshot {
  readonly beforeG1Deg: number;
  readonly afterG1Deg: number;
  readonly afterG2Err: number;
  readonly combPeakK: number;
  readonly combPoints: string;
}

export type SurfaceAnalysis = 'zebra' | 'draft' | 'curvature' | 'overhang';
export type AnalysisMap = MapKind | 'parting' | 'halves';

const ZEBRA_AXES: readonly [SurfaceAnalysisAxis, string][] = [['horizontal', 'Horiz'], ['vertical', 'Vert'], ['diagonal', 'Diag']];
const PULL_AXES: readonly [SurfaceAnalysisPullAxis, string][] = [['z', '+Z'], ['-z', '-Z'], ['y', '+Y'], ['-y', '-Y'], ['x', '+X'], ['-x', '-X']];
const CURVATURE_METRICS: readonly [SurfaceAnalysisCurvatureMetric, string][] = [
  ['mean', 'Mean H'],
  ['gaussian', 'Gauss K'],
  ['max', 'Max κ₁'],
  ['min', 'Min κ₂'],
];

async function runQuickClassACheck(): Promise<ClassACheckSnapshot> {
  const { matchClassABoundary, buildCurvatureComb } = await import('@barocss/gpu');
  const makePatch = (xOffset: number, crown: number): import('@barocss/gpu').ClassABezierPatch => {
    const controlPoints: [number, number, number][] = [];
    for (let i = 0; i < 4; i++) {
      const u = i / 3;
      for (let j = 0; j < 4; j++) {
        const v = j / 3;
        const x = xOffset + u * 60;
        const y = v * 60;
        const z = crown * Math.sin(Math.PI * (x / 120)) * (1 - 0.18 * (v - 0.5) * (v - 0.5));
        controlPoints.push([x, y, z]);
      }
    }
    return { id: xOffset === 0 ? 'master' : 'slave', controlPoints };
  };
  const master = makePatch(0, 14);
  const slave = makePatch(60, 19);
  const matched = matchClassABoundary(master, slave, { order: 'G2' });
  const comb = buildCurvatureComb(matched.matchedSlave, 'u', 0.5, 25, 220);
  const maxK = Math.max(1e-6, comb.maxAbsCurvature);
  const combPoints = comb.teeth
    .map((t, idx) => {
      const px = 4 + (idx / Math.max(1, comb.teeth.length - 1)) * 152;
      const py = 28 - Math.min(24, (Math.abs(t.curvature) / maxK) * 22);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(' ');
  return {
    beforeG1Deg: Number(matched.before.maxTangentErrorDeg.toFixed(2)),
    afterG1Deg: Number(matched.after.maxTangentErrorDeg.toFixed(3)),
    afterG2Err: Number(matched.after.maxCurvatureError.toFixed(4)),
    combPeakK: Number(comb.maxAbsCurvature.toFixed(4)),
    combPoints,
  };
}

/**
 * The Analysis preview's settings (G12e): the surface analysis and the analysis map, the same choices the view bar's
 * Analyse and Maps buttons step through. Overhang needs a printing process, draft and the mould's line and halves a pull;
 * the maps are drawn with WebGPU (`mapsReason` otherwise). Both off leaves the Analysis preview.
 */
export function AnalysisPanel({ analysis, onAnalysis, settings, onSettings, map, onMap, printing, pull, mapsReason, dfmSummary }: {
  analysis: SurfaceAnalysis | null; onAnalysis(value: SurfaceAnalysis | null): void;
  settings?: SurfaceAnalysisSettings; onSettings?(patch: Partial<SurfaceAnalysisSettings>): void;
  map: AnalysisMap | null; onMap(value: AnalysisMap | null): void;
  printing: boolean; pull: boolean; mapsReason?: string;
  dfmSummary?: GpuDfmSummary | null;
}) {
  const [classA, setClassA] = useState<ClassACheckSnapshot | null>(null);
  const [classABusy, setClassABusy] = useState(false);
  const surfaces: [SurfaceAnalysis, string][] = [
    ['zebra', 'Zebra'],
    ['draft', 'Draft'],
    ['curvature', 'Curvature'],
    ...(printing ? [['overhang', 'Overhang'] as [SurfaceAnalysis, string]] : []),
  ];
  const maps: [AnalysisMap, string][] = [['thickness', 'Thickness'], ...(pull ? [['draft', 'Draft'] as [AnalysisMap, string]] : []), ['access', 'Access'],
    ...(pull ? [['parting', 'Parting'], ['halves', 'Halves']] as [AnalysisMap, string][] : [])];
  const triggerClassA = () => {
    setClassABusy(true);
    void runQuickClassACheck()
      .then(res => setClassA(res))
      .finally(() => setClassABusy(false));
  };
  return <div className="card" aria-label="Analysis" style={{ padding: '6px 10px', maxWidth: 420 }}>
    <div className="analysis-row"><span className="muted">Surface</span>
      <ToggleGroup type="single" value={analysis ?? ''} onValueChange={v => onAnalysis((v || null) as SurfaceAnalysis | null)} aria-label="Surface analysis kind">
        {surfaces.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Surface: ' + label}>{label}</ToggleGroupItem>)}
      </ToggleGroup></div>
    {analysis === 'zebra' && settings && onSettings && <>
      <div className="analysis-row"><span className="muted">Axis</span>
        <ToggleGroup type="single" value={settings.zebraAxis} onValueChange={v => { if (v) onSettings({ zebraAxis: v as SurfaceAnalysisAxis }); }} aria-label="Zebra stripe axis">
          {ZEBRA_AXES.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Zebra axis: ' + label}>{label}</ToggleGroupItem>)}
        </ToggleGroup></div>
      <label className="analysis-row"><span className="muted">Stripes</span>
        <input type="range" min={2} max={36} step={1} value={settings.zebraStripes} aria-label="Zebra stripe count"
          onChange={e => onSettings({ zebraStripes: Number(e.target.value) })} />
        <span className="mono">{settings.zebraStripes}</span></label>
    </>}
    {analysis === 'draft' && settings && onSettings && <>
      <div className="analysis-row"><span className="muted">Pull</span>
        <ToggleGroup type="single" value={settings.draftPullAxis} onValueChange={v => { if (v) onSettings({ draftPullAxis: v as SurfaceAnalysisPullAxis }); }} aria-label="Draft pull axis">
          {PULL_AXES.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Pull axis: ' + label}>{label}</ToggleGroupItem>)}
        </ToggleGroup></div>
      <label className="analysis-row"><span className="muted">Angle</span>
        <input type="range" min={0} max={15} step={0.5} value={settings.draftAngle} aria-label="Draft angle degrees"
          onChange={e => onSettings({ draftAngle: Number(e.target.value) })} />
        <span className="mono">{settings.draftAngle.toFixed(1)}°</span></label>
    </>}
    {analysis === 'curvature' && settings && onSettings && <>
      <div className="analysis-row"><span className="muted">Metric</span>
        <ToggleGroup type="single" value={settings.curvatureMetric} onValueChange={v => { if (v) onSettings({ curvatureMetric: v as SurfaceAnalysisCurvatureMetric }); }} aria-label="Curvature metric">
          {CURVATURE_METRICS.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Curvature metric: ' + label}>{label}</ToggleGroupItem>)}
        </ToggleGroup></div>
      <label className="analysis-row"><span className="muted">Scale</span>
        <input type="range" min={0.2} max={5} step={0.1} value={settings.curvatureScale} aria-label="Curvature scale"
          onChange={e => onSettings({ curvatureScale: Number(e.target.value) })} />
        <span className="mono">{settings.curvatureScale.toFixed(1)}x</span></label>
    </>}
    {(analysis === 'zebra' || analysis === 'curvature') && (
      <div className="analysis-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="muted">Class-A</span>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          aria-label="Run Class-A G2 continuity and comb check"
          disabled={classABusy}
          style={{ whiteSpace: 'nowrap' }}
          onClick={triggerClassA}
        >
          {classABusy ? 'Checking…' : classA ? 'Re-check G2 & Comb' : 'Check G2 & Comb'}
        </Button>
        {classA && (
          <div style={{ width: '100%', fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="mono">
              G1 {classA.beforeG1Deg}° → {classA.afterG1Deg}° · Δκ {classA.afterG2Err}
            </span>
            <svg width="160" height="32" viewBox="0 0 160 32" aria-label="Class-A curvature comb sparkline" style={{ flexShrink: 0 }}>
              <line x1="4" y1="28" x2="156" y2="28" stroke="rgba(148,163,184,0.45)" strokeWidth="1" />
              <polyline fill="none" stroke="#38bdf8" strokeWidth="1.5" points={classA.combPoints} />
            </svg>
          </div>
        )}
      </div>
    )}
    <div className="analysis-row"><span className="muted">Map</span>
      <ToggleGroup type="single" value={map ?? ''} disabled={!!mapsReason} onValueChange={v => onMap((v || null) as AnalysisMap | null)} aria-label="Analysis map kind">
        {maps.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Map: ' + label}>{label}</ToggleGroupItem>)}
      </ToggleGroup></div>
    {dfmSummary && dfmSummary.state === 'ready' && (
      <div className="analysis-row" style={{ fontSize: 11 }} data-gpu-dfm-summary="true">
        <span className="muted">DFM ({dfmSummary.backend.toUpperCase()})</span>
        <span className="mono">
          Min {dfmSummary.minWallMM} mm · Thin {dfmSummary.thinTriangleCount} · Undercuts {dfmSummary.undercutCount} · {dfmSummary.totalMs} ms
        </span>
      </div>
    )}
    {mapsReason && <div className="muted">{mapsReason}</div>}
  </div>;
}

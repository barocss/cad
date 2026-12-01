import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { SurfaceAnalysisAxis, SurfaceAnalysisPullAxis } from '@barocss/gpu/viewer';
import type { SurfaceAnalysisSettings } from './analysis';
import type { MapKind } from './scalarMaps';

export type SurfaceAnalysis = 'zebra' | 'draft' | 'curvature' | 'overhang';
export type AnalysisMap = MapKind | 'parting' | 'halves';

const ZEBRA_AXES: [SurfaceAnalysisAxis, string][] = [['horizontal', 'Horiz'], ['vertical', 'Vert'], ['diagonal', 'Diag']];
const PULL_AXES: [SurfaceAnalysisPullAxis, string][] = [['z', '+Z'], ['-z', '-Z'], ['y', '+Y'], ['-y', '-Y'], ['x', '+X'], ['-x', '-X']];

/**
 * The Analysis preview's settings (G12e): the surface analysis and the analysis map, the same choices the view bar's
 * Analyse and Maps buttons step through. Overhang needs a printing process, draft and the mould's line and halves a pull;
 * the maps are drawn with WebGPU (`mapsReason` otherwise). Both off leaves the Analysis preview.
 */
export function AnalysisPanel({ analysis, onAnalysis, settings, onSettings, map, onMap, printing, pull, mapsReason }: {
  analysis: SurfaceAnalysis | null; onAnalysis(value: SurfaceAnalysis | null): void;
  settings?: SurfaceAnalysisSettings; onSettings?(patch: Partial<SurfaceAnalysisSettings>): void;
  map: AnalysisMap | null; onMap(value: AnalysisMap | null): void;
  printing: boolean; pull: boolean; mapsReason?: string;
}) {
  const surfaces: [SurfaceAnalysis, string][] = [
    ['zebra', 'Zebra'],
    ['draft', 'Draft'],
    ['curvature', 'Curvature'],
    ...(printing ? [['overhang', 'Overhang'] as [SurfaceAnalysis, string]] : []),
  ];
  const maps: [AnalysisMap, string][] = [['thickness', 'Thickness'], ...(pull ? [['draft', 'Draft'] as [AnalysisMap, string]] : []), ['access', 'Access'],
    ...(pull ? [['parting', 'Parting'], ['halves', 'Halves']] as [AnalysisMap, string][] : [])];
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
    {analysis === 'curvature' && settings && onSettings && (
      <label className="analysis-row"><span className="muted">Scale</span>
        <input type="range" min={0.2} max={5} step={0.1} value={settings.curvatureScale} aria-label="Curvature scale"
          onChange={e => onSettings({ curvatureScale: Number(e.target.value) })} />
        <span className="mono">{settings.curvatureScale.toFixed(1)}x</span></label>
    )}
    <div className="analysis-row"><span className="muted">Map</span>
      <ToggleGroup type="single" value={map ?? ''} disabled={!!mapsReason} onValueChange={v => onMap((v || null) as AnalysisMap | null)} aria-label="Analysis map kind">
        {maps.map(([id, label]) => <ToggleGroupItem key={id} value={id} aria-label={'Map: ' + label}>{label}</ToggleGroupItem>)}
      </ToggleGroup></div>
    {mapsReason && <div className="muted">{mapsReason}</div>}
  </div>;
}

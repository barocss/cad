import { PrintLayerHeight } from './PrintLayerHeight';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { PrintOptions, PrintState } from './usePrintLayers';
import type { PrintPreviewPatch } from './printSettings';

const directions: { label: string; value: Vec3 }[] = [
  { label: '+Z', value: [0, 0, 1] }, { label: '+X', value: [1, 0, 0] }, { label: '+Y', value: [0, 1, 0] },
  { label: '−Z', value: [0, 0, -1] }, { label: '−X', value: [-1, 0, 0] }, { label: '−Y', value: [0, -1, 0] },
];
export interface PrintFaceEntryView {
  readonly bodyKey: string;
  readonly bodyName: string;
  readonly face: string;
  readonly normal: readonly [number, number, number];
  readonly seated?: boolean;
  readonly faceBedZ?: number;
  readonly obstructedBy?: readonly string[];
}

export interface PrintFaceControls {
  readonly activeFaces: readonly PrintFaceEntryView[];
  readonly placementStatus?: 'none' | 'seated' | 'obstructed' | 'conflict' | 'invalid';
  readonly placementMessage?: string;
  readonly canApplySelection: boolean;
  readonly selectedFaceLabel?: string;
  onApplySelection(): void;
  onReset(bodyKey?: string): void;
}

export function PrintPanel({ options, onOptions, onDirection, state, reason, warnings = [], scopeHint, resetKey, printFace }: {
  options: PrintOptions; resetKey?: unknown;
  onOptions(value: PrintPreviewPatch): void; onDirection(value: Vec3 | undefined): void; state: PrintState; reason?: string; warnings?: readonly string[]; scopeHint?: string;
  printFace?: PrintFaceControls;
}) {
  const d = !reason && state.stage === 'ready' ? state.display : null, max = Math.max(0, (state.count ?? d?.summary.count ?? 1) - 1), shown = Math.min(options.layer, max);
  const direction = options.direction ? directions.findIndex(x => x.value.every((v, i) => v === options.direction![i])) : -1;
  const estimatedHeight = +(d?.summary.layerHeight.value ?? 0.2).toFixed(4);
  return <div className="card" aria-label="Print layers" style={{ padding: '6px 10px', maxWidth: 420 }}>
    <div role="status">{reason ?? state.error ?? (state.stage !== 'ready' ? 'Pending · current source layers are not ready' : `bed Z ${d!.layer.z.toFixed(3)} mm · ${d!.layer.contours.length} closed contours`)}{!reason && state.stage === 'ready' && warnings.length > 0 && <span className="warn" aria-label="Print contour warning"> {warnings.join(' ')}</span>}{scopeHint && <span aria-label="Print source scope"> {scopeHint}</span>}</div>
    <label>Direction <select aria-label="Print direction" value={!options.direction ? 'default' : direction >= 0 ? String(direction) : 'custom'} onChange={e => onDirection(e.target.value === 'default' ? undefined : directions[Number(e.target.value)].value)}>
      <option value="default">Default +Z</option>{directions.map((x, i) => <option key={x.label} value={i}>{x.label}</option>)}{direction < 0 && options.direction && <option value="custom" disabled>Given [{options.direction.join(', ')}]</option>}
    </select></label>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <label><input type="checkbox" aria-label="Set layer height" checked={options.layerHeight !== undefined} onChange={e => onOptions({ layerHeight: e.target.checked ? estimatedHeight : undefined })} /> Set height</label>
      {options.layerHeight !== undefined
        ? <PrintLayerHeight value={options.layerHeight} resetKey={resetKey} onCommit={layerHeight => onOptions({ layerHeight })} />
        : <span className="muted" aria-label="Auto print layer height">auto {estimatedHeight} mm</span>}
    </div>
    <div><label>Layer <input aria-label="Print layer" type="range" min={0} max={max} step={1} value={shown} disabled={!state.count || !!reason} onChange={e => onOptions({ layer: e.target.valueAsNumber })} /></label> {d && <span aria-label="Selected print layer">{d.layer.k + 1} of {d.summary.count}</span>}</div>
    {printFace && (
      <div className="print-face-controls" aria-label="Print Face" style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0', borderTop: '1px solid var(--border, rgba(255,255,255,0.08))' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <span>Print Face (Z=0)</span>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              className="ghost small"
              aria-label="Set Print Face"
              disabled={!printFace.canApplySelection}
              title={printFace.canApplySelection ? 'Orient selected planar face onto the Z=0 build plate (Ctrl+B)' : 'Pick a planar face on a body first (Ctrl+B)'}
              onClick={printFace.onApplySelection}
            >
              {printFace.selectedFaceLabel ? `Use ${printFace.selectedFaceLabel}` : 'Use selected face'}
            </button>
            {printFace.activeFaces.length > 0 && (
              <button
                type="button"
                className="ghost small"
                aria-label="Reset Print Face"
                onClick={() => printFace.onReset()}
              >
                Reset
              </button>
            )}
          </div>
        </div>
        {printFace.activeFaces.length > 0 ? (
          <>
            <div className="muted" aria-label="Active Print Faces" style={{ fontSize: 12 }}>
              {printFace.activeFaces.map(f => {
                if (printFace.placementStatus === 'conflict') {
                  return `${f.bodyName}: ${f.face} (conflict — cannot orient together)`;
                }
                if (f.seated === false) {
                  const blocker = f.obstructedBy?.length
                    ? `obstructed by ${f.obstructedBy.join(', ')}`
                    : `+${Math.round((f.faceBedZ ?? 0) * 1000) / 1000} mm above Z=0`;
                  return `${f.bodyName}: ${f.face} → group orientation only (${blocker})`;
                }
                return `${f.bodyName}: ${f.face} → bed Z=0`;
              }).join(' · ')}
            </div>
            {printFace.placementStatus && printFace.placementStatus !== 'none' && printFace.placementStatus !== 'seated' && printFace.placementMessage ? (
              <div
                className="alert warn"
                role="alert"
                aria-label="Print Face Placement Warning"
                style={{ fontSize: 12, marginTop: 4 }}
              >
                {printFace.placementMessage}
              </div>
            ) : null}
          </>
        ) : (
          <div className="muted" style={{ fontSize: 12 }}>Select a planar face and press Ctrl+B to rest flat on Z=0.</div>
        )}
      </div>
    )}
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <label><input type="checkbox" aria-label="Printed up to layer" checked={options.printed} onChange={e => onOptions({ printed: e.target.checked })} /> Printed up to layer</label>
      <label><input type="checkbox" aria-label="Print supports" checked={options.supports} onChange={e => onOptions({ supports: e.target.checked })} /> Supports</label>
    </div>
    {d && <div>Top {d.top.toFixed(3)} mm · {d.summary.supportColumns.length} support columns · {d.summary.supportVolume.toFixed(3)} mm³
      <details><summary>Model → bed (mm)</summary><code>{[0, 1, 2, 3].map(row => [0, 1, 2, 3].map(col => d.summary.modelToBed[col * 4 + row].toFixed(3)).join(' ')).join('\n')}</code></details>
    </div>}
    {/* (G12c / #63: state the layer position, auto height, and production limit once; keep non-redundant caveats in Details.) */}
    {d && <div className="legend-chips"><span className="legend-chip"><i style={{ background: '#3cc8e0' }} />contours</span><span className="legend-chip"><i style={{ background: '#f0a030' }} />overhang</span><span className="legend-chip"><i style={{ background: '#4caf7d' }} />support</span></div>}
    <div role="note"><span className="nfp-chip">NOT FOR PRODUCTION</span> Display mesh estimate</div>
    <details className="panel-details"><summary>Details</summary>Preview caps select bodies, not original faces. Layer settings are included when you save the document.</details>
  </div>;
}

import { useState } from 'react';
import {
  MATERIALS_DATA,
  processProfile,
  type CustomPrinterInput,
  type PrintBedPlacementAssessment,
  type PrinterProfile,
  type ThreeMfObjectsMode,
} from '@barocss/cad-model/mfg';
import { PrintLayerHeight } from './PrintLayerHeight';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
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
  readonly placementStatus?: 'none' | 'seated' | 'obstructed' | 'conflict' | 'invalid' | 'pending';
  readonly placementMessage?: string;
  readonly canApplySelection: boolean;
  readonly selectedFaceLabel?: string;
  onApplySelection(): void;
  onReset(bodyKey?: string): void;
}

export interface PrintPrinterControls {
  readonly process?: string;
  readonly printerId?: string;
  readonly printers: readonly PrinterProfile[];
  readonly objectsMode: ThreeMfObjectsMode;
  onSelectPrinter(printerId: string | null): void;
  onAddPrinter(input: CustomPrinterInput): PrinterProfile;
  onObjectsMode(mode: ThreeMfObjectsMode): void;
}

const ADDITIVE_PROCESSES = MATERIALS_DATA.profiles.filter(p => p.additive);

function formatDimsMm(bounds: readonly [number, number, number]): string {
  return `${bounds.map(v => +(Math.round(v * 100) / 100)).join(' × ')} mm`;
}

function placementStatusBadge(placement: PrintBedPlacementAssessment): { text: string; tone: 'partial' | 'warn' | 'muted' } {
  if (placement.validity === 'pending') return { text: 'Pending', tone: 'muted' };
  if (placement.facePlacement?.status === 'conflict') return { text: 'Face conflict', tone: 'warn' };
  if (placement.facePlacement?.status === 'invalid') return { text: 'Face missing', tone: 'warn' };
  if (placement.bedFitStatus === 'exceeds') return { text: 'Exceeds bed', tone: 'warn' };
  if (placement.bedFitStatus === 'fits') {
    return placement.facePlacement?.status === 'obstructed'
      ? { text: 'Fits · face obstructed', tone: 'warn' }
      : { text: 'Current · Fits', tone: 'partial' };
  }
  if (placement.bedFitStatus === 'no-geometry') return { text: 'No solid body', tone: 'muted' };
  return { text: 'No printer', tone: 'muted' };
}

export function PrintPanel({ options, onOptions, onDirection, state, reason, warnings = [], scopeHint, resetKey, printFace, placement, printerControls }: {
  options: PrintOptions; resetKey?: unknown;
  onOptions(value: PrintPreviewPatch): void; onDirection(value: Vec3 | undefined): void; state: PrintState; reason?: string; warnings?: readonly string[]; scopeHint?: string;
  printFace?: PrintFaceControls;
  placement?: PrintBedPlacementAssessment;
  printerControls?: PrintPrinterControls;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newProcess, setNewProcess] = useState(() =>
    printerControls?.process && processProfile(printerControls.process)?.additive ? printerControls.process : 'fdm',
  );
  const [newX, setNewX] = useState('180');
  const [newY, setNewY] = useState('180');
  const [newZ, setNewZ] = useState('180');
  const [newLayer, setNewLayer] = useState('0.2');
  const [addError, setAddError] = useState<string | null>(null);

  const d = !reason && state.stage === 'ready' ? state.display : null, max = Math.max(0, (state.count ?? d?.summary.count ?? 1) - 1), shown = Math.min(options.layer, max);
  const direction = options.direction ? directions.findIndex(x => x.value.every((v, i) => v === options.direction![i])) : -1;
  const estimatedHeight = +(d?.summary.layerHeight.value ?? 0.2).toFixed(4);
  const statusBadge = placement ? placementStatusBadge(placement) : null;
  const unknownSelectedPrinter = printerControls?.printerId && !printerControls.printers.some(p => p.id === printerControls.printerId);

  const handleSaveCustomPrinter = () => {
    if (!printerControls) return;
    const x = Number(newX), y = Number(newY), z = Number(newZ);
    const layer = newLayer.trim() ? Number(newLayer) : undefined;
    try {
      printerControls.onAddPrinter({
        label: newName,
        process: newProcess,
        buildVolume: [x, y, z],
        ...(layer !== undefined ? { layerHeight: layer } : {}),
      });
      setAddError(null);
      setNewName('');
      setAddOpen(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    }
  };

  return <div className="card" aria-label="Print layers" style={{ padding: '6px 10px', maxWidth: 420 }}>
    <div role="status">{reason ?? state.error ?? (state.stage !== 'ready' ? 'Pending · current source layers are not ready' : `bed Z ${d!.layer.z.toFixed(3)} mm · ${d!.layer.contours.length} closed contours`)}{!reason && state.stage === 'ready' && warnings.length > 0 && <span className="warn" aria-label="Print contour warning"> {warnings.join(' ')}</span>}{scopeHint && <span aria-label="Print source scope"> {scopeHint}</span>}</div>
    {(printerControls || placement) && (
      <section className="print-placement-box" aria-label="Printer and bed placement">
        <div className="print-placement-header">
          <span style={{ fontSize: 12, fontWeight: 600 }}>Printer &amp; Bed Placement</span>
          {statusBadge && (
            <span className={`mass-badge ${statusBadge.tone}`} aria-label="Print placement status">
              {statusBadge.text}
            </span>
          )}
        </div>
        {printerControls && (
          <>
            <div className="print-printer-row">
              <label>
                <span>Printer</span>
                <NativeSelect
                  className="min-w-0 flex-1"
                  aria-label="Printer"
                  value={printerControls.printerId ?? ''}
                  onChange={e => printerControls.onSelectPrinter(e.target.value || null)}
                >
                  <option value="">Not chosen</option>
                  {unknownSelectedPrinter && (
                    <option value={printerControls.printerId} disabled>
                      Unavailable ({printerControls.printerId})
                    </option>
                  )}
                  {printerControls.printers.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.label} ({p.buildVolume.join('×')}){p.source === 'user' ? ' · Custom' : ''}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label="Add printer"
                onClick={() => {
                  setAddError(null);
                  if (!addOpen && printerControls.process && processProfile(printerControls.process)?.additive) {
                    setNewProcess(printerControls.process);
                  }
                  setAddOpen(open => !open);
                }}
              >
                {addOpen ? 'Close' : '+ Add printer'}
              </Button>
            </div>
            {addOpen && (
              <div className="print-printer-form" aria-label="New custom printer">
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <label style={{ flex: '1 1 120px', fontSize: 11, minWidth: 0 }}>
                    Name
                    <input
                      type="text"
                      aria-label="Printer name"
                      placeholder="Custom 180"
                      value={newName}
                      onChange={e => setNewName(e.target.value)}
                    />
                  </label>
                  <label style={{ flex: '0 0 92px', fontSize: 11 }}>
                    Process
                    <NativeSelect
                      aria-label="Printer process"
                      value={newProcess}
                      onChange={e => setNewProcess(e.target.value)}
                    >
                      {ADDITIVE_PROCESSES.map(p => (
                        <option key={p.id} value={p.id}>{p.id.toUpperCase()}</option>
                      ))}
                    </NativeSelect>
                  </label>
                </div>
                <div className="print-printer-grid">
                  <label>
                    X (mm)
                    <input type="number" step="1" min="1" aria-label="Build width X" value={newX} onChange={e => setNewX(e.target.value)} />
                  </label>
                  <label>
                    Y (mm)
                    <input type="number" step="1" min="1" aria-label="Build depth Y" value={newY} onChange={e => setNewY(e.target.value)} />
                  </label>
                  <label>
                    Z (mm)
                    <input type="number" step="1" min="1" aria-label="Build height Z" value={newZ} onChange={e => setNewZ(e.target.value)} />
                  </label>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                    Layer (mm)
                    <input type="number" step="0.01" min="0.01" style={{ width: 64 }} aria-label="Custom printer layer height" value={newLayer} onChange={e => setNewLayer(e.target.value)} />
                  </label>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    <Button type="button" size="xs" variant="secondary" aria-label="Save printer" onClick={handleSaveCustomPrinter}>
                      Save printer
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={() => { setAddError(null); setAddOpen(false); }}>
                      Cancel
                    </Button>
                  </div>
                </div>
                {addError && (
                  <div className="warn" role="alert" aria-label="Custom printer error" style={{ fontSize: 11 }}>
                    {addError}
                  </div>
                )}
              </div>
            )}
            <div className="print-printer-row">
              <label>
                <span>Grouping</span>
                <NativeSelect
                  className="min-w-0 flex-1"
                  aria-label="Placement grouping"
                  value={printerControls.objectsMode}
                  onChange={e => printerControls.onObjectsMode(e.target.value as ThreeMfObjectsMode)}
                >
                  <option value="body">Per body</option>
                  <option value="component">Component group</option>
                </NativeSelect>
              </label>
            </div>
          </>
        )}
        {placement && (
          <>
            <div
              className={`print-bed-verdict ${placement.bedFitStatus === 'exceeds' ? 'warn' : placement.bedFitStatus === 'fits' ? 'ok' : 'muted'}`}
              aria-label="Print bed fit result"
            >
              {placement.bedFitMessage}
            </div>
            <div className="muted" aria-label="Print part scope" style={{ fontSize: 11 }}>
              {placement.scopeSummary}
            </div>
            {placement.validity === 'valid' && placement.scopeBodies.length > 0 && (
              <ul className="print-scope-list" aria-label="Print checked bodies">
                {placement.scopeBodies.map(body => (
                  <li
                    key={body.key}
                    className={`print-scope-item${body.status !== 'included' ? ' excluded' : ''}`}
                  >
                    <span>
                      <strong>{body.name}</strong>
                      {body.hasPrintFace && body.printFaceName ? ` · Print Face ${body.printFaceName}` : ''}
                    </span>
                    <span className={body.fitsBed === false ? 'warn' : 'muted'}>
                      {body.status === 'hidden-excluded'
                        ? 'hidden (excluded)'
                        : body.status === 'bought-excluded'
                          ? 'bought (excluded)'
                          : body.status === 'empty-mesh'
                            ? 'empty mesh'
                            : `${body.boundsMm ? formatDimsMm(body.boundsMm) : 'included'}${body.fitsBed === true ? ' · Fits' : body.fitsBed === false ? ` · Exceeds (+${+(Math.round((body.maxExcessMm ?? 0) * 100) / 100)} mm)` : ''}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    )}
    <div className="print-layer-row">
      <label className="print-direction-field">
        <span>Direction</span>
        <NativeSelect className="min-w-0 flex-1" aria-label="Print direction" value={!options.direction ? 'default' : direction >= 0 ? String(direction) : 'custom'} onChange={e => onDirection(e.target.value === 'default' ? undefined : directions[Number(e.target.value)].value)}>
          <option value="default">Default +Z</option>{directions.map((x, i) => <option key={x.label} value={i}>{x.label}</option>)}{direction < 0 && options.direction && <option value="custom" disabled>Given [{options.direction.join(', ')}]</option>}
        </NativeSelect>
      </label>
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
      <label><input type="checkbox" aria-label="Set layer height" checked={options.layerHeight !== undefined} onChange={e => onOptions({ layerHeight: e.target.checked ? estimatedHeight : undefined })} /> Set height</label>
      {options.layerHeight !== undefined
        ? <PrintLayerHeight value={options.layerHeight} resetKey={resetKey} onCommit={layerHeight => onOptions({ layerHeight })} />
        : <span className="muted" aria-label="Auto print layer height">auto {estimatedHeight} mm</span>}
    </div>
    <div className="print-layer-row">
      <label className="print-slider-field">
        <span>Layer</span>
        <input aria-label="Print layer" type="range" min={0} max={max} step={1} value={shown} disabled={!state.count || !!reason} onChange={e => onOptions({ layer: e.target.valueAsNumber })} />
      </label>
      {d && <span className="print-layer-count mono" aria-label="Selected print layer">{d.layer.k + 1} of {d.summary.count}</span>}
    </div>
    {printFace && (
      <div className="print-face-controls" aria-label="Print Face" style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 0 6px', borderTop: '1px solid var(--line-soft)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <span>Print Face (Z=0)</span>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label="Set Print Face"
              disabled={!printFace.canApplySelection}
              title={printFace.canApplySelection ? 'Orient selected planar face onto the Z=0 build plate (Ctrl+B)' : 'Pick a planar face on a body first (Ctrl+B)'}
              onClick={printFace.onApplySelection}
            >
              {printFace.selectedFaceLabel ? `Use ${printFace.selectedFaceLabel}` : 'Use selected face'}
            </Button>
            {printFace.activeFaces.length > 0 && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label="Reset Print Face"
                onClick={() => printFace.onReset()}
              >
                Reset
              </Button>
            )}
          </div>
        </div>
        {printFace.activeFaces.length > 0 ? (
          <>
            <div className="muted" aria-label="Active Print Faces" style={{ fontSize: 12 }}>
              {printFace.activeFaces.map(f => {
                if (printFace.placementStatus === 'pending') {
                  return `${f.bodyName}: ${f.face} (pending recalculation)`;
                }
                if (printFace.placementStatus === 'conflict') {
                  return `${f.bodyName}: ${f.face} (conflict — cannot orient together)`;
                }
                if (printFace.placementStatus === 'invalid') {
                  return `${f.bodyName}: ${f.face} (invalid — face unavailable)`;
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
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--line-soft)' }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><input type="checkbox" aria-label="Printed up to layer" checked={options.printed} onChange={e => onOptions({ printed: e.target.checked })} /> Printed up to layer</label>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><input type="checkbox" aria-label="Print supports" checked={options.supports} onChange={e => onOptions({ supports: e.target.checked })} /> Supports</label>
    </div>
    {d && <div className="mt-1.5 text-[11.5px] leading-[1.45]">Top <span className="whitespace-nowrap">{d.top.toFixed(3)} mm</span> · <span className="whitespace-nowrap">{d.summary.supportColumns.length} support columns</span> · <span className="whitespace-nowrap">{d.summary.supportVolume.toFixed(3)} mm³</span>
      <details style={{ marginTop: 4 }}><summary>Model → bed (mm)</summary><code>{[0, 1, 2, 3].map(row => [0, 1, 2, 3].map(col => d.summary.modelToBed[col * 4 + row].toFixed(3)).join(' ')).join('\n')}</code></details>
    </div>}
    {/* (G12c / #63: state the layer position, auto height, and production limit once; keep non-redundant caveats in Details.) */}
    {d && <div className="legend-chips" style={{ marginTop: 6 }}><span className="legend-chip"><i style={{ background: '#38bdf8' }} />contours</span><span className="legend-chip"><i style={{ background: '#f59e0b' }} />overhang</span><span className="legend-chip"><i style={{ background: '#34d399' }} />support</span></div>}
    <div role="note" style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11 }}><span className="nfp-chip">NOT FOR PRODUCTION</span> <span className="muted">Display mesh estimate</span></div>
    <details className="panel-details"><summary>Details</summary>Preview caps select bodies, not original faces. Layer settings are included when you save the document.</details>
  </div>;
}

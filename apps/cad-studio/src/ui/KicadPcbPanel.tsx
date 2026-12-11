import { useRef, useState, type ChangeEvent } from 'react';
import type { KicadDrillSelectionOptions } from '@barocss/cad-interop/kicad-pcb';
import {
  reloadKicadPcbDocumentAsync,
  reloadKicadPcbInstance,
  setKicadPcbLayerVisibility,
  setKicadPcbXRay,
  updateKicadPcbDrills,
} from '@barocss/cad-model/assembly';
import type { KicadPcbDocState, StudioDoc } from '@barocss/cad-model/doc';
import type { StudioNotice } from '../app/studioNotice';

import { Button } from '@/components/ui/button';
interface Props {
  doc: StudioDoc;
  selectedInstanceIds?: readonly string[];
  onVisualChange(next: StudioDoc): void;
  onModelCommit(next: StudioDoc): void;
  onNotice(notice: StudioNotice): void;
}

function rgbCss(rgb: readonly [number, number, number]): string {
  return `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
}

/**
 * Inspector card for linked KiCad PCB documents & placed PCB sub-assemblies:
 * layer stackup visibility, Inner Copper X-Ray, selective drills, and linked `.kicad_pcb` reload.
 */
export function KicadPcbPanel({ doc, selectedInstanceIds, onVisualChange, onModelCommit, onNotice }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [reloadSummary, setReloadSummary] = useState<string | null>(null);

  const selectedPcbInst = (doc.instances ?? []).find(
    inst => inst.doc.pcb && (!selectedInstanceIds?.length || selectedInstanceIds.includes(inst.id)),
  );
  const targetInst = !doc.pcb ? selectedPcbInst : undefined;
  const pcb: KicadPcbDocState | undefined = doc.pcb ?? targetInst?.doc.pcb;
  if (!pcb) return null;

  const targetDoc = targetInst ? targetInst.doc : doc;
  const castCount = pcb.holes.filter(h => h.castellated).length;
  const activeHoleCount = pcb.holes.filter(h => h.selected).length;
  const sizeX = Math.round((pcb.boardBoundsMM.max[0] - pcb.boardBoundsMM.min[0]) * 10) / 10;
  const sizeY = Math.round((pcb.boardBoundsMM.max[1] - pcb.boardBoundsMM.min[1]) * 10) / 10;

  const applyTargetUpdate = (nextTarget: StudioDoc, structural: boolean) => {
    if (targetInst) {
      const nextInstances = (doc.instances ?? []).map(i =>
        i.id === targetInst.id ? { ...i, doc: nextTarget } : i,
      );
      const nextOuter: StudioDoc = { ...doc, instances: nextInstances };
      if (structural) onModelCommit(nextOuter);
      else onVisualChange(nextOuter);
    } else {
      if (structural) onModelCommit(nextTarget);
      else onVisualChange(nextTarget);
    }
  };

  const handleToggleLayer = (layerName: string, visible: boolean) => {
    applyTargetUpdate(setKicadPcbLayerVisibility(targetDoc, layerName, visible), false);
  };

  const handleToggleXRay = () => {
    applyTargetUpdate(setKicadPcbXRay(targetDoc, !pcb.xRaySubstrate), false);
  };

  const handleToggleDrill = (patch: Partial<KicadDrillSelectionOptions>) => {
    try {
      const nextDrills: KicadDrillSelectionOptions = { ...pcb.drills, ...patch };
      const report = updateKicadPcbDrills(targetDoc, nextDrills);
      applyTargetUpdate(report.doc, true);
      onNotice({
        title: 'PCB drills updated',
        hint: `${report.doc.pcb?.holes.filter(h => h.selected).length ?? 0} active holes/cutouts in board solid.`,
        detail: '',
      });
    } catch (err) {
      onNotice({
        title: 'Could not update PCB drills',
        hint: err instanceof Error ? err.message : String(err),
        detail: '',
      });
    }
  };

  const handleReloadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const updatedSource = await file.text();
      if (targetInst) {
        const report = reloadKicadPcbInstance(doc, targetInst.id, updatedSource, { fileName: file.name });
        onModelCommit(report.assemblyDoc);
        const msg = `${file.name}: +${report.holes.added.length} / ~${report.holes.moved.length} moved holes, ${report.preservedReferences.length} refs preserved`;
        setReloadSummary(msg);
        onNotice({ title: 'Linked KiCad PCB reloaded', hint: msg, detail: '' });
      } else {
        const report = await reloadKicadPcbDocumentAsync(doc, updatedSource, { fileName: file.name });
        onModelCommit(report.doc);
        const revMsg = report.revisionTo && report.revisionTo !== report.revisionFrom
          ? `Rev ${report.revisionFrom ?? '?'} → ${report.revisionTo} · `
          : '';
        const msg = `${revMsg}+${report.holes.added.length} / ~${report.holes.moved.length} moved holes · ${report.preservedReferences.length} refs preserved`;
        setReloadSummary(msg);
        onNotice({ title: `Reloaded ${file.name}`, hint: msg, detail: '' });
      }
    } catch (err) {
      onNotice({
        title: 'PCB linked reload failed',
        hint: err instanceof Error ? err.message : String(err),
        detail: '',
      });
    } finally {
      setBusy(false);
    }
  };

  const copperLayers = pcb.layers.filter(l => l.kind === 'copper');
  const otherLayers = pcb.layers.filter(l => l.kind !== 'copper');

  return (
    <section className="card" data-testid="kicad-pcb-panel" style={{ display: 'grid', gap: 8 }}>
      <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>KiCad PCB · {pcb.titleBlock.title || pcb.fileName}</span>
        {pcb.titleBlock.revision && (
          <span className="pill" data-testid="pcb-revision-badge">REV {pcb.titleBlock.revision}</span>
        )}
      </div>

      <div className="kv"><span>Board</span><b>{sizeX} × {sizeY} × {pcb.thicknessMM} mm</b></div>
      <div className="kv"><span>Drills / Cutouts</span><b>{activeHoleCount} active · {castCount} castellated</b></div>
      <div className="kv"><span>Components</span><b>{pcb.components.length} placed</b></div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={pcb.xRaySubstrate ? 'primary small' : 'ghost small'}
          data-testid="pcb-xray-toggle"
          onClick={handleToggleXRay}
        >
          {pcb.xRaySubstrate ? 'X-Ray Inner Cu: On' : 'X-Ray Inner Cu'}
        </button>
        <Button
          type="button"
          variant="outline" size="xs"
          data-testid="pcb-reload-button"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          {busy ? 'Reloading…' : 'Reload .kicad_pcb…'}
        </Button>
        <input
          ref={fileInput}
          data-testid="pcb-reload-input"
          type="file"
          accept=".kicad_pcb"
          hidden
          onChange={e => { void handleReloadFile(e); }}
        />
      </div>

      {reloadSummary && (
        <div className="muted" data-testid="pcb-reload-summary" style={{ fontSize: 11 }}>
          {reloadSummary}
        </div>
      )}

      <div style={{ display: 'grid', gap: 4 }}>
        <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>Copper Stackup Layers</div>
        {copperLayers.map(layer => (
          <label
            key={layer.name}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12, cursor: 'pointer' }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                data-testid={`pcb-layer-${layer.name}`}
                checked={layer.visible}
                onChange={e => handleToggleLayer(layer.name, e.target.checked)}
              />
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  backgroundColor: rgbCss(layer.color),
                  border: '1px solid rgba(255,255,255,0.28)',
                  display: 'inline-block',
                }}
              />
              <span>{layer.name}</span>
            </span>
            <span className="muted" style={{ fontSize: 11 }}>z {layer.zMM.toFixed(2)}mm</span>
          </label>
        ))}

        {otherLayers.length > 0 && (
          <>
            <div className="muted" style={{ fontSize: 11, fontWeight: 600, marginTop: 4 }}>Technical & Outline Layers</div>
            {otherLayers.map(layer => (
              <label
                key={layer.name}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12, cursor: 'pointer' }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    data-testid={`pcb-layer-${layer.name}`}
                    checked={layer.visible}
                    onChange={e => handleToggleLayer(layer.name, e.target.checked)}
                  />
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 2,
                      backgroundColor: rgbCss(layer.color),
                      border: '1px solid rgba(255,255,255,0.28)',
                      display: 'inline-block',
                    }}
                  />
                  <span>{layer.name}</span>
                </span>
                <span className="muted" style={{ fontSize: 11 }}>{layer.kind}</span>
              </label>
            ))}
          </>
        )}
      </div>

      <div style={{ display: 'grid', gap: 4 }}>
        <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>Selectable 3D Drills</div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="pcb-drill-thru"
            checked={pcb.drills.includeThruHoles !== false}
            onChange={e => handleToggleDrill({ includeThruHoles: e.target.checked })}
          />
          <span>Plated Thru-Hole Pads</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="pcb-drill-npth"
            checked={pcb.drills.includeNpThruHoles !== false}
            onChange={e => handleToggleDrill({ includeNpThruHoles: e.target.checked })}
          />
          <span>Mounting Holes (NPTH)</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="pcb-drill-cast"
            checked={pcb.drills.includeCastellations !== false}
            onChange={e => handleToggleDrill({ includeCastellations: e.target.checked })}
          />
          <span>Castellated Edge Half-Holes</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="pcb-drill-vias"
            checked={pcb.drills.includeVias === true}
            onChange={e => handleToggleDrill({ includeVias: e.target.checked })}
          />
          <span>Stitching Vias</span>
        </label>
      </div>
    </section>
  );
}

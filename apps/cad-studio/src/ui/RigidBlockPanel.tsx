import { useMemo, useState } from 'react';
import { computeRigidBlockDof, evaluateRigidSketchBlock } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  applyRigidBlockTransform,
  listDocRigidBlocks,
  previewRigidBlockTransform,
  ungroupSketchRigidBlock,
  type SketchRigidBlockPreviewResult,
} from '@barocss/cad-model/sketch';
import { buildRigidBlockDemoDoc } from '../app/kernelLabDemos';

import { Button } from '@/components/ui/button';
export interface RigidBlockPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

export function RigidBlockPanel({ doc, onCommit }: RigidBlockPanelProps) {
  const blocks = useMemo(() => listDocRigidBlocks(doc), [doc]);
  const [deltaX, setDeltaX] = useState('7');
  const [deltaY, setDeltaY] = useState('3');
  const [deltaRot, setDeltaRot] = useState('90');
  const [preview, setPreview] = useState<{ readonly blockId: string; readonly result: SketchRigidBlockPreviewResult } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  if (blocks.length === 0) {
    return (
      <div className="part-summary" data-testid="rigid-block-panel">
        <div className="card-title"><span>RIGID SKETCH BLOCKS</span></div>
        <div className="muted small">Load the 3-hole bolt-triad plate fixture to preview and apply rigid-body sketch block transforms.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildRigidBlockDemoDoc())}>
            Load Rigid Block demo
          </Button>
        </div>
      </div>
    );
  }

  const parseReq = () => ({
    deltaX: Number(deltaX),
    deltaY: Number(deltaY),
    deltaRotationDeg: Number(deltaRot),
  });

  return (
    <div className="part-summary" data-testid="rigid-block-panel">
      <div className="card-title">
        <span>RIGID SKETCH BLOCKS · {blocks.length}</span>
      </div>
      {blocks.map(({ sketchNodeIndex, record }) => {
        const block = record.block;
        const evaluated = evaluateRigidSketchBlock(block);
        const dof = computeRigidBlockDof(block);
        const activePreview = preview?.blockId === block.blockId ? preview.result : null;

        return (
          <div key={`${sketchNodeIndex}:${block.blockId}`} style={{ display: 'grid', gap: 6, marginTop: 4 }}>
            <div className="kv">
              <span>Block <b>{block.blockId}</b></span>
              <span>{evaluated.worldEntities.length} holes · <b>{dof.remainingDof} DOF</b> ({dof.translationDof}T + {dof.rotationDof}R)</span>
            </div>
            <div style={{ fontSize: 11, opacity: 0.85, display: 'grid', gap: 2 }}>
              {evaluated.worldEntities.map(e => (
                <div key={e.id} className="kv">
                  <span>{e.id} (Ø{((e.radiusMM ?? 0) * 2).toFixed(1)})</span>
                  <b>({e.x.toFixed(1)}, {e.y.toFixed(1)}) mm</b>
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
              <label style={{ fontSize: 11 }}>
                ΔX (mm)
                <input
                  aria-label="Rigid block delta X"
                  type="number"
                  step="1"
                  value={deltaX}
                  onChange={ev => { setDeltaX(ev.target.value); setPreview(null); setStatus(null); }}
                  style={{ width: '100%' }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                ΔY (mm)
                <input
                  aria-label="Rigid block delta Y"
                  type="number"
                  step="1"
                  value={deltaY}
                  onChange={ev => { setDeltaY(ev.target.value); setPreview(null); setStatus(null); }}
                  style={{ width: '100%' }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Δθ (°)
                <input
                  aria-label="Rigid block delta rotation"
                  type="number"
                  step="15"
                  value={deltaRot}
                  onChange={ev => { setDeltaRot(ev.target.value); setPreview(null); setStatus(null); }}
                  style={{ width: '100%' }}
                />
              </label>
            </div>

            {activePreview && activePreview.ok && (
              <div style={{ fontSize: 11, padding: '6px 8px', borderRadius: 6, background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.35)' }}>
                <div><b>Preview (det = +1, area {activePreview.evaluated.signedDoubleAreaMM2.toFixed(1)} mm²)</b></div>
                {activePreview.centersAfter.map(c => (
                  <div key={c.id}>{c.id} → ({c.center[0].toFixed(1)}, {c.center[1].toFixed(1)}) mm</div>
                ))}
              </div>
            )}

            {activePreview && !activePreview.ok && (
              <div role="alert" style={{ fontSize: 11, padding: '6px 8px', borderRadius: 6, background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)' }}>
                <b>[{activePreview.code}]</b> {activePreview.reason}
              </div>
            )}

            {status && (
              <div style={{ fontSize: 11, opacity: 0.85 }}>{status}</div>
            )}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button
                type="button"
                variant="outline" size="xs"
                onClick={() => {
                  const res = previewRigidBlockTransform(doc, sketchNodeIndex, block.blockId, parseReq());
                  setPreview({ blockId: block.blockId, result: res });
                  setStatus(res.ok ? 'Preview ready (document unchanged).' : null);
                }}
              >
                Preview
              </Button>
              {activePreview && (
                <Button
                  type="button"
                  variant="outline" size="xs"
                  onClick={() => { setPreview(null); setStatus('Preview cancelled (document unchanged).'); }}
                >
                  Cancel
                </Button>
              )}
              <Button
                type="button"
                variant="outline" size="xs"
                onClick={() => {
                  const res = applyRigidBlockTransform(doc, sketchNodeIndex, block.blockId, parseReq());
                  if (!res.ok) {
                    setPreview({ blockId: block.blockId, result: res });
                    return;
                  }
                  setPreview(null);
                  setStatus(`Applied (${res.centersAfter.map(c => `${c.id}(${c.center[0].toFixed(1)},${c.center[1].toFixed(1)})`).join(', ')})`);
                  onCommit(res.previewDoc);
                }}
              >
                Apply
              </Button>
              <Button
                type="button"
                variant="outline" size="xs"
                onClick={() => {
                  const res = ungroupSketchRigidBlock(doc, sketchNodeIndex, block.blockId);
                  if (!res.ok) {
                    setStatus(`[${res.code}] ${res.reason}`);
                    return;
                  }
                  setPreview(null);
                  setStatus(`Ungrouped (${res.restoredConstraintIds.length} constraints restored).`);
                  onCommit(res.doc);
                }}
              >
                Ungroup
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

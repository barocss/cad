import { useMemo, useState } from 'react';
import type { TwoPlateBatchFastenerPreview } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  applyDocBatchFasteners,
  countDocFastenerBom,
  hasDocBatchFastenerScope,
  previewDocBatchFasteners,
} from '@barocss/cad-model/assembly';
import { buildBatchFastenerDemoDoc } from '../app/kernelLabDemos';

import { Button } from '@/components/ui/button';
export interface BatchFastenerPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

export function BatchFastenerPanel({ doc, onCommit }: BatchFastenerPanelProps) {
  const inScope = useMemo(() => hasDocBatchFastenerScope(doc), [doc]);
  const [preview, setPreview] = useState<TwoPlateBatchFastenerPreview | null>(null);
  const [approvedIds, setApprovedIds] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const bom = useMemo(() => countDocFastenerBom(doc), [doc]);

  if (!inScope) {
    return (
      <div className="part-summary" data-testid="batch-fastener-panel">
        <div className="card-title"><span>BATCH FASTENER POPULATE</span></div>
        <div className="muted small">Load the 5-hole two-plate assembly fixture to preview coaxial hole matching, occupied/misaligned triage, and batch BOM updates.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildBatchFastenerDemoDoc())}>
            Load Batch Fastener demo
          </Button>
        </div>
      </div>
    );
  }

  const totalFasteners = Object.values(bom).reduce((s, n) => s + n, 0);

  const openPreview = () => {
    const p = previewDocBatchFasteners(doc);
    setPreview(p);
    setApprovedIds(p ? p.rows.filter(r => r.selectedByDefault).map(r => r.rowId) : []);
    setStatusMsg(p ? `Preview ready: ${p.readyCount} ready, ${p.occupiedCount} occupied, ${p.misalignedCount} misaligned, ${p.unsupportedSpecCount} unsupported.` : null);
  };

  const toggleRow = (rowId: string) => {
    setApprovedIds(prev => (prev.includes(rowId) ? prev.filter(id => id !== rowId) : [...prev, rowId]));
  };

  return (
    <div className="part-summary" data-testid="batch-fastener-panel">
      <div className="card-title">
        <span>BATCH FASTENER PREVIEW</span>
      </div>
      <div className="kv">
        <span>Fastener BOM total</span>
        <b>{totalFasteners} pcs</b>
      </div>
      {Object.entries(bom).map(([spec, qty]) => (
        <div key={spec} className="kv" style={{ fontSize: 11, opacity: 0.85 }}>
          <span>{spec}</span>
          <b>×{qty}</b>
        </div>
      ))}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
        <Button type="button" variant="outline" size="xs" onClick={openPreview}>
          Preview Fasteners
        </Button>
        {preview && (
          <>
            <Button
              type="button"
              variant="outline" size="xs"
              onClick={() => { setPreview(null); setApprovedIds([]); setStatusMsg('Preview cancelled (document unchanged).'); }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline" size="xs"
              disabled={approvedIds.length === 0}
              onClick={() => {
                const applied = applyDocBatchFasteners(doc, preview, approvedIds);
                if (!applied.ok) {
                  setStatusMsg(`[${applied.code}] ${applied.reason}`);
                  return;
                }
                setPreview(null);
                setApprovedIds([]);
                setStatusMsg(`Placed ${applied.placedCount} fastener(s) in 1 commit (1 Undo removes all).`);
                onCommit(applied.doc);
              }}
            >
              Apply Approved ({approvedIds.length})
            </Button>
          </>
        )}
      </div>

      {preview && (
        <div style={{ display: 'grid', gap: 4, marginTop: 6, fontSize: 11 }}>
          {preview.rows.map(row => {
            const isReady = row.status === 'ready';
            const checked = approvedIds.includes(row.rowId);
            const badgeColor = isReady ? '#22c55e' : row.status === 'occupied' ? '#38bdf8' : '#f59e0b';
            return (
              <div
                key={row.rowId}
                style={{
                  padding: '5px 6px',
                  borderRadius: 6,
                  border: '1px solid rgba(148,163,184,0.22)',
                  display: 'grid',
                  gap: 2,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <input
                      type="checkbox"
                      disabled={!isReady}
                      checked={isReady && checked}
                      aria-label={`Approve ${row.holeAId}`}
                      onChange={() => toggleRow(row.rowId)}
                    />
                    <b>{row.holeAId}{row.holeBId ? ` ↔ ${row.holeBId}` : ''}</b>
                  </label>
                  <span style={{ color: badgeColor, fontWeight: 600, textTransform: 'uppercase' }}>{row.status}</span>
                </div>
                <div style={{ opacity: 0.85 }}>
                  {row.recommendedSpec ? `${row.recommendedSpec} · ` : ''}{row.reason}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {statusMsg && <div style={{ fontSize: 11, marginTop: 4, opacity: 0.85 }}>{statusMsg}</div>}
    </div>
  );
}

import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  adoptStepNamedUcsIntoDoc,
  makeStepNamedUcsFixtureDoc,
  runStepNamedUcsExchangeCheck,
  stepNamedUcsDocRevision,
  type StepNamedUcsRoundTripResult,
} from '@barocss/cad-model/assembly';

import { Button } from '@/components/ui/button';
interface StepNamedUcsPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive STEP Named Coordinate Systems (UCS) Selective Export, Independent Readback &
 * Additive Adoption Panel (#205). Default selection is OFF; never mutates the document until
 * the user explicitly clicks Adopt.
 */
export function StepNamedUcsPanel({ doc, onCommit }: StepNamedUcsPanelProps) {
  const datums = useMemo(() => doc.references?.datums ?? [], [doc.references]);
  const planeDatums = useMemo(() => datums.filter(d => d.kind === 'plane'), [datums]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]); // Default OFF per #205!
  const [result, setResult] = useState<{ rev: string; data: StepNamedUcsRoundTripResult } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  if (doc.parameters.stepNamedUcsDemo !== 1 || planeDatums.length === 0) {
    return (
      <div className="part-summary" data-step-named-ucs-panel="true">
        <div className="card-title"><span>STEP NAMED UCS</span></div>
        <div className="muted small">Load the STEP Named Coordinate Systems fixture to test selective export, readback, and additive datum adoption.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(makeStepNamedUcsFixtureDoc())}>
            Load STEP Named UCS demo
          </Button>
        </div>
      </div>
    );
  }

  const currentRev = stepNamedUcsDocRevision(doc);
  const isStale = result !== null && result.rev !== currentRev;

  const toggleId = (id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleExportCheck = () => {
    try {
      const data = runStepNamedUcsExchangeCheck(doc, selectedIds, { name: 'box-named-ucs' });
      setResult({ rev: currentRev, data });
      setStatus(
        selectedIds.length === 0
          ? `Default-OFF STEP check: 0 UCS exported, ${data.exported.omittedRootDatums?.length ?? 0} omitted.`
          : `Exported & read back ${data.readback.coordinateSystems.length} named UCS (${data.exported.omittedRootDatums?.length ?? 0} omitted).`,
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAdopt = () => {
    if (!result) return;
    const res = adoptStepNamedUcsIntoDoc(doc, result.rev, result.data.exported.text);
    if (!res.ok) {
      setStatus(res.reason);
      return;
    }
    onCommit(res.doc);
    setStatus(`Adopted ${res.adopted.length} named UCS frame(s) additively (1 Undo reverts).`);
  };

  return (
    <div className="part-summary" data-step-named-ucs-panel="true">
      <div className="card-title">
        <span>STEP NAMED UCS</span>
      </div>
      <div className="kv">Root Plane Datums <b>{planeDatums.length}</b></div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
        {planeDatums.map(d => (
          <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
            <input
              type="checkbox"
              aria-label={`Include UCS ${d.id} ${d.name}`}
              checked={selectedIds.includes(d.id)}
              onChange={() => toggleId(d.id)}
            />
            <span><b>{d.id}</b> · {d.name}</span>
            <span className="muted" style={{ marginLeft: 'auto' }}>[{d.origin.join(', ')}]</span>
          </label>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <Button type="button" variant="outline" size="xs" onClick={handleExportCheck}>
          {selectedIds.length === 0 ? 'Check STEP (Off)' : `Export & Readback (${selectedIds.length})`}
        </Button>
        {result && result.data.readback.coordinateSystems.length > 0 && (
          <Button type="button" variant="outline" size="xs" onClick={handleAdopt}>
            Adopt Readback ({result.data.readback.coordinateSystems.length})
          </Button>
        )}
        {(selectedIds.length > 0 || result) && (
          <Button
            type="button"
            variant="outline" size="xs"
            onClick={() => { setSelectedIds([]); setResult(null); setStatus('Reset selection (document unchanged).'); }}
          >
            Cancel
          </Button>
        )}
      </div>

      {result && (
        <div style={{ marginTop: 6, borderTop: '1px solid var(--line-soft)', paddingTop: 6 }}>
          <div className="kv">Readback Volume <b>{`${result.data.solidVolumeMM3.toFixed(1)} mm³`}</b></div>
          <div className="kv">Strict B-Rep <b>{result.data.strictBrepValid ? 'VALID' : 'INVALID'}</b></div>
          <div className="kv">Readback UCS <b>{`${result.data.readback.coordinateSystems.length} valid / ${result.data.readback.invalid.length} invalid`}</b></div>
          <div className="kv">Omitted Datums <b>{result.data.exported.omittedRootDatums?.length ?? 0}</b></div>
          {result.data.sampleWorldPointMM && (
            <div className="kv">F_SETUP [2,3,5] <b>{`[${result.data.sampleWorldPointMM.map(v => Math.round(v * 1000) / 1000).join(', ')}] mm`}</b></div>
          )}
          {isStale && <div className="muted" style={{ color: '#e0a030' }}>Stale readback — re-run Export &amp; Readback.</div>}
        </div>
      )}
      {status && <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>{status}</div>}
    </div>
  );
}

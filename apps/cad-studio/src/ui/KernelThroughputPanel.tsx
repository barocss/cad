import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildThroughputDemoDoc,
  qualifyStudioThroughputDoc,
  readThroughputDemoConfig,
  runStudioThroughputFullSuite,
  type StudioThroughputFullSuiteResult,
  type StudioThroughputScene,
} from '@barocss/cad-model/app';

import { Button } from '@/components/ui/button';
interface KernelThroughputPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Kernel Throughput & Large-Model Scaling Benchmark Panel (#18).
 * Shown when `doc.parameters.throughputDemo === 1`; displays live high-face-count
 * viewport metrics, 100-face Boolean timing, 500/2000-hole scaling up to 4,006 faces,
 * Boolean-chain log-log slope, and recorded Increment 3 A/B verdict.
 */
export function KernelThroughputPanel({ doc, onCommit }: KernelThroughputPanelProps) {
  const config = useMemo(() => readThroughputDemoConfig(doc), [doc]);
  const readout = useMemo(() => (config ? qualifyStudioThroughputDoc(doc) : null), [config, doc]);
  const [full, setFull] = useState<StudioThroughputFullSuiteResult | null>(null);

  if (!config || !readout) {
    return (
      <div className="part-summary" data-kernel-throughput-panel="true">
        <div className="card-title"><span>KERNEL THROUGHPUT</span></div>
        <div className="muted small">Load the Kernel Throughput benchmark fixture to measure high-feature evaluation speed and hole-plate scaling.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildThroughputDemoDoc())}>
            Load Kernel Throughput demo
          </Button>
        </div>
      </div>
    );
  }

  const apply = (scene: StudioThroughputScene) => {
    setFull(null);
    onCommit(buildThroughputDemoDoc({ scene }));
  };

  const p2000 = full?.report.holePlateRows[full.report.holePlateRows.length - 1];

  return (
    <div className="part-summary" data-kernel-throughput-panel="true">
      <div className="card-title">
        <span>KERNEL THROUGHPUT</span>
      </div>

      <div className="kv">Scene <b>{readout.label}</b></div>
      <div className="kv">Status <b>{readout.qualified ? 'QUALIFIED' : 'CHECK'}</b></div>
      <div className="kv">3D Solid <b>{`${readout.strictValid ? 'VALID' : 'ERR'} · ${readout.faceCount} faces · ${readout.edgeCount} edges`}</b></div>
      <div className="kv">Studio Eval <b>{`${readout.evalMs.toFixed(1)} ms · Vol ${readout.volumeMM3.toFixed(1)} mm³`}</b></div>
      <div className="kv">102×102 Boolean <b>{`${readout.quick100FaceBoolMs.toFixed(1)} ms (≤100 ms: ${readout.quick100FaceBoolPassed ? 'PASS' : 'FAIL'})`}</b></div>
      <div className="kv">500-Hole / Chain <b>{`${readout.quick500HoleFaces} faces in ${readout.quick500HoleMs.toFixed(0)} ms · slope ${readout.quickChainSlope.toFixed(2)}`}</b></div>
      <div className="kv">Inc-3 Closest-Pt <b>{readout.increment3Verdict}</b></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'hole-plate-64' ? ' active' : '')}
          onClick={() => apply('hole-plate-64')}
        >
          64-Hole Plate
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'fillet-housing-12' ? ' active' : '')}
          onClick={() => apply('fillet-housing-12')}
        >
          Fillet Housing
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'ellipse-manifold-48' ? ' active' : '')}
          onClick={() => apply('ellipse-manifold-48')}
        >
          D366 Ellipse 48
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <Button
          type="button"
          variant="outline" size="xs"
          onClick={() => setFull(runStudioThroughputFullSuite(doc))}
        >
          Run Full 2000-Hole Suite
        </Button>
      </div>

      {full && p2000 && (
        <div className="kv" style={{ marginTop: 6 }} data-throughput-full-suite="true">
          Full Suite{' '}
          <b>
            {`2000-hole: ${p2000.faces} faces in ${p2000.ms.toFixed(0)} ms · 100f Bool: ${full.report.hundredFaceBoolean.ms.toFixed(1)} ms · Chain slope: ${full.report.booleanChainSlope.toFixed(2)} · 12-fillet: ${full.report.boxFillet12.ms.toFixed(0)} ms · Doc intact: ${full.docIntact ? 'YES' : 'NO'}`}
          </b>
        </div>
      )}
    </div>
  );
}

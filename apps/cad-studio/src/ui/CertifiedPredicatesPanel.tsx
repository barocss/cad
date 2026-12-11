import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildCertifiedPredDemoDoc,
  qualifyStudioCertifiedPredDoc,
  readCertifiedPredDemoConfig,
  runStudioCertifiedPredPolicyAudit,
  type StudioCertifiedPredConfig,
  type StudioCertifiedPredPolicyProbeResult,
} from '@barocss/cad-model/app';

import { Button } from '@/components/ui/button';
interface CertifiedPredicatesPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Certified Predicates & Tolerance Policy Panel (#8).
 * Shown when `doc.parameters.certPredDemo === 1`; displays live Shewchuk two-sum/two-product
 * linear/curved predicate certification, 1e-15..1e-6 near-tangent gap sweeps, the 15-entry
 * tolerance multiplier inventory, and explicit Refuse vs Grow+Record policy controls.
 */
export function CertifiedPredicatesPanel({ doc, onCommit }: CertifiedPredicatesPanelProps) {
  const config = useMemo(() => readCertifiedPredDemoConfig(doc), [doc]);
  const readout = useMemo(() => (config ? qualifyStudioCertifiedPredDoc(doc) : null), [config, doc]);
  const [audit, setAudit] = useState<StudioCertifiedPredPolicyProbeResult | null>(null);

  if (!config || !readout) {
    return (
      <div className="part-summary" data-certified-predicates-panel="true">
        <div className="card-title"><span>CERTIFIED PREDICATES</span></div>
        <div className="muted small">Load the Certified Predicates fixture to inspect exact geometric predicates and tolerance policy probes.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildCertifiedPredDemoDoc())}>
            Load Certified Predicates demo
          </Button>
        </div>
      </div>
    );
  }

  const apply = (patch: Partial<StudioCertifiedPredConfig>) => {
    setAudit(null);
    onCommit(buildCertifiedPredDemoDoc({ ...config, ...patch }));
  };

  return (
    <div className="part-summary" data-certified-predicates-panel="true">
      <div className="card-title">
        <span>CERTIFIED PREDICATES</span>
      </div>

      <div className="kv">Scene <b>{readout.label}</b></div>
      <div className="kv">Status <b>{readout.qualified ? 'CERTIFIED' : 'CHECK'}</b></div>
      <div className="kv">3D Solid <b>{`${readout.strictValid ? 'VALID' : 'ERR'} · ${readout.faceCount} faces · ${readout.measuredVolumeMM3.toFixed(1)} mm³`}</b></div>
      <div className="kv">Linear Suite <b>{readout.linearSweepSummary}</b></div>
      <div className="kv">Curved Sweep <b>{readout.curvedSweepSummary}</b></div>
      <div className="kv">Active Gap ({readout.gapMM.toExponential(0)}) <b>{readout.activeGapStatus}</b></div>
      <div className="kv">Policy Mode <b>{`${readout.policyMode} · Ledger ${readout.ledgerCount} rec · ${readout.multiplierInventoryCount} mults`}</b></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'twin-bore-block' ? ' active' : '')}
          onClick={() => apply({ scene: 'twin-bore-block' })}
        >
          Twin-Bore Block
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'shewchuk-flange' ? ' active' : '')}
          onClick={() => apply({ scene: 'shewchuk-flange' })}
        >
          Shewchuk Flange
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'tolerance-triple-bracket' ? ' active' : '')}
          onClick={() => apply({ scene: 'tolerance-triple-bracket' })}
        >
          D237 Bracket
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <button
          type="button"
          className={'ghost small' + (config.gapMM === -4e-15 ? ' active' : '')}
          onClick={() => apply({ gapMM: -4e-15 })}
        >
          Gap −4e−15
        </button>
        <button
          type="button"
          className={'ghost small' + (config.gapMM === 0 ? ' active' : '')}
          onClick={() => apply({ gapMM: 0 })}
        >
          Tangent 0
        </button>
        <button
          type="button"
          className={'ghost small' + (config.gapMM === 4e-15 ? ' active' : '')}
          onClick={() => apply({ gapMM: 4e-15 })}
        >
          Gap +4e−15
        </button>
        <button
          type="button"
          className={'ghost small' + (config.policyMode === 'refuse' ? ' active' : '')}
          onClick={() => apply({ policyMode: config.policyMode === 'refuse' ? 'grow-tolerance' : 'refuse' })}
        >
          {config.policyMode === 'refuse' ? 'Policy: Refuse' : 'Policy: Grow+Rec'}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <Button
          type="button"
          variant="outline" size="xs"
          onClick={() => setAudit(runStudioCertifiedPredPolicyAudit(doc))}
        >
          Test Refuse &amp; Ledger Audit
        </Button>
      </div>

      {audit && (
        <div className="kv" style={{ marginTop: 6 }} data-certified-pred-audit="true">
          Audit{' '}
          <b>
            {`Refuse: ${audit.refuseBlocked ? audit.refuseCode : 'MISS'} · Grow: ${audit.growDividedRegions} regs (${audit.growRecordedCount} rec) · B-Rep gate: ${audit.brepReasonEnforced ? 'YES' : 'NO'} · Doc intact: ${audit.docIntact ? 'YES' : 'NO'}`}
          </b>
        </div>
      )}
    </div>
  );
}

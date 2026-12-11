import { useMemo, useState } from 'react';
import {
  extractSleeveFitCoupons,
  evaluatePhysicalFitStatus,
  proposeApplyFitDiameter,
  recordPhysicalFitTest,
  type FitCouponPrintContext,
  type PhysicalFitOutcome,
  type PhysicalFitTestRecord,
} from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  applyFitDiameterProposalToDoc,
  extractDocSleeveMating,
} from '@barocss/cad-model/mfg';
import { buildFitCouponDemoDoc } from '../app/kernelLabDemos';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
export interface FitCouponPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

export function FitCouponPanel({ doc, onCommit }: FitCouponPanelProps) {
  const mating = useMemo(() => extractDocSleeveMating(doc), [doc]);
  const extracted = useMemo(() => (mating ? extractSleeveFitCoupons(mating, [0.10, 0.20, 0.30]) : null), [mating]);
  const [printer, setPrinter] = useState('Bambu X1C');
  const [profile, setProfile] = useState('0.20mm Standard');
  const [material, setMaterial] = useState('PETG');
  const [orientationZ, setOrientationZ] = useState('upright');
  const [record, setRecord] = useState<PhysicalFitTestRecord | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!mating || !extracted) {
    return (
      <div className="part-summary" data-testid="fit-coupon-panel">
        <div className="card-title"><span>FIT COUPON CALIBRATION</span></div>
        <div className="muted small">Load the revolved sleeve housing fixture to extract standalone tolerance test coupons and calibrate bore fit.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildFitCouponDemoDoc())}>
            Load Fit Coupon demo
          </Button>
        </div>
      </div>
    );
  }

  const printContext: FitCouponPrintContext = {
    printer,
    profile,
    material,
    orientation: orientationZ === 'upright' ? [0, 0, 1] : [1, 0, 0],
  };

  const fitStatus = evaluatePhysicalFitStatus(record, mating, printContext);
  const proposal = record ? proposeApplyFitDiameter(record, mating, printContext) : null;

  return (
    <div className="part-summary" data-testid="fit-coupon-panel">
      <div className="card-title">
        <span>PHYSICAL FIT-TEST COUPONS</span>
      </div>
      <div className="kv">
        <span>Measured ref</span>
        <b>Ø{mating.measuredReferenceDiameterMM.toFixed(2)} mm</b>
      </div>
      <div className="kv">
        <span>Current bore</span>
        <b>Ø{mating.nominalBoreDiameterMM.toFixed(2)} mm</b>
      </div>
      <div className="kv">
        <span>Engagement / Wall</span>
        <b>{mating.engagementDepthMM.toFixed(1)} mm / {mating.wallThicknessMM.toFixed(1)} mm</b>
      </div>

      {!extracted.ok ? (
        <div role="alert" style={{ fontSize: 11, padding: '6px 8px', marginTop: 4, borderRadius: 6, background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)' }}>
          <b>[{extracted.code}]</b> {extracted.reason}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 11 }}>
            <label>
              Printer
              <input aria-label="Coupon printer" value={printer} onChange={e => { setPrinter(e.target.value); setConfirmed(false); }} style={{ width: '100%' }} />
            </label>
            <label>
              Profile
              <input aria-label="Coupon profile" value={profile} onChange={e => { setProfile(e.target.value); setConfirmed(false); }} style={{ width: '100%' }} />
            </label>
            <label>
              Material
              <input aria-label="Coupon material" value={material} onChange={e => { setMaterial(e.target.value); setConfirmed(false); }} style={{ width: '100%' }} />
            </label>
            <label>
              Orientation
              <NativeSelect aria-label="Coupon orientation" value={orientationZ} onChange={e => { setOrientationZ(e.target.value); setConfirmed(false); }} style={{ width: '100%' }}>
                <option value="upright">Z-up [0,0,1]</option>
                <option value="side">X-side [1,0,0]</option>
              </NativeSelect>
            </label>
          </div>

          <div style={{ fontSize: 11, padding: '4px 6px', borderRadius: 4, background: fitStatus.physicallyTested ? (fitStatus.isStale ? 'rgba(245,158,11,0.16)' : 'rgba(34,197,94,0.14)') : 'rgba(148,163,184,0.12)' }}>
            {!fitStatus.physicallyTested
              ? 'Status: Not physically tested (digital check is not physical proof).'
              : fitStatus.isStale
                ? `Status: STALE — ${fitStatus.staleReasons[0]}`
                : `Status: Physically tested (${record!.variantLabel} → ${record!.outcome.toUpperCase()})`}
          </div>

          {extracted.variants.map(variant => (
            <div key={variant.couponId} style={{ fontSize: 11, padding: '5px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.22)', display: 'grid', gap: 4 }}>
              <div className="kv">
                <b>{variant.label}</b>
                <span>{(variant.expectedVolumeMM3 / 1000).toFixed(2)} cm³</span>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                {(['tight', 'fit', 'loose'] as const satisfies readonly PhysicalFitOutcome[]).map(outcome => (
                  <Button
                    key={outcome}
                    type="button"
                    variant="outline" size="xs"
                    aria-label={`Record ${variant.boreDiameterMM.toFixed(2)} ${outcome}`}
                    onClick={() => {
                      const next = recordPhysicalFitTest({
                        recordId: `rec-${variant.couponId}-${outcome}`,
                        variant,
                        outcome,
                        printContext,
                      });
                      setRecord(next);
                      setConfirmed(false);
                      setStatusMsg(`Recorded physical outcome "${outcome}" for ${variant.label}.`);
                    }}
                  >
                    {outcome}
                  </Button>
                ))}
              </div>
            </div>
          ))}

          {proposal && (
            <div style={{ fontSize: 11, padding: '6px 8px', borderRadius: 6, background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.35)', display: 'grid', gap: 4 }}>
              <div><b>Source Feature Proposal</b>: Ø{proposal.currentDiameterMM.toFixed(2)} → <b>Ø{proposal.proposedDiameterMM.toFixed(2)} mm</b></div>
              <div>Clearance: +{proposal.diametralClearanceMM.toFixed(2)} mm diametral (+{proposal.radialClearanceMM.toFixed(2)} mm radial)</div>
              {!proposal.canApply && (
                <div style={{ color: '#f59e0b' }}>{proposal.staleReasons.join(' ')}</div>
              )}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!proposal.canApply}
                  onChange={e => setConfirmed(e.target.checked)}
                />
                Confirm applying Ø{proposal.proposedDiameterMM.toFixed(2)} mm to sleeve bore
              </label>
              <Button
                type="button"
                variant="outline" size="xs"
                disabled={!proposal.canApply || !confirmed}
                onClick={() => {
                  const applied = applyFitDiameterProposalToDoc(doc, proposal, confirmed);
                  if (!applied.ok) {
                    setStatusMsg(`[${applied.code}] ${applied.reason}`);
                    return;
                  }
                  setStatusMsg(`Applied Ø${applied.appliedDiameterMM.toFixed(2)} mm (was Ø${applied.previousDiameterMM.toFixed(2)} mm; 1 Undo restores).`);
                  setConfirmed(false);
                  onCommit(applied.doc);
                }}
              >
                Apply Confirmed Diameter
              </Button>
            </div>
          )}

          {statusMsg && <div style={{ fontSize: 11, opacity: 0.85 }}>{statusMsg}</div>}
        </div>
      )}
    </div>
  );
}

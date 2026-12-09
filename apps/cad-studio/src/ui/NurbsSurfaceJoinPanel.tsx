import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildNurbsSewDemoDoc,
  qualifyStudioNurbsSewDoc,
  readNurbsSewDemoPreset,
  runStudioNurbsSewRefusalAudit,
  type StudioNurbsSewRefusalAudit,
} from '@barocss/cad-model/app';

interface NurbsSurfaceJoinPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Native NURBS Construction & Surface-Joining Qualification Panel (#838).
 * Shown when `doc.parameters.nurbsJoinDemo === 1`; displays real trimmed-wall Sew solid metrics
 * (native `brepSurfaceArea`, analytic volume, paired opposite-sense coedges, wall radius oracle),
 * SURF-03/04/07/09 kernel audit results, and non-mutating Sew & seam-coverage refusal probes.
 */
export function NurbsSurfaceJoinPanel({ doc, onCommit }: NurbsSurfaceJoinPanelProps) {
  const preset = useMemo(() => readNurbsSewDemoPreset(doc), [doc]);
  const readout = useMemo(() => (preset ? qualifyStudioNurbsSewDoc(doc) : null), [doc, preset]);
  const [refusalAudit, setRefusalAudit] = useState<StudioNurbsSewRefusalAudit | null>(null);

  if (!preset || !readout) {
    return (
      <div className="part-summary" data-nurbs-join-panel="true">
        <div className="card-title"><span>NURBS &amp; SURFACE JOIN</span></div>
        <div className="muted small">Load the trimmed-wall NURBS Sew qualification fixture to inspect analytic volume, coedge pairing, and seam-coverage audits.</div>
        <div style={{ marginTop: 6 }}>
          <button type="button" className="ghost small" onClick={() => onCommit(buildNurbsSewDemoDoc())}>
            Load NURBS Join demo
          </button>
        </div>
      </div>
    );
  }

  const { kernelReport } = readout;
  const ac = kernelReport.auditControls;

  const selectPreset = (nextPreset: 'quarter-r5-h8' | 'quarter-r8-h12', tol = preset.toleranceMM) => {
    setRefusalAudit(null);
    onCommit(buildNurbsSewDemoDoc(nextPreset, tol));
  };

  return (
    <div className="part-summary" data-nurbs-join-panel="true">
      <div className="card-title">
        <span>NURBS &amp; SURFACE JOIN</span>
      </div>

      <div className="kv">
        Sew Solid <b>{`R=${preset.radiusMM} mm · H=${preset.heightMM} mm · ${readout.faceCount} faces`}</b>
      </div>
      <div className="kv">
        Status <b>{readout.qualified ? 'QUALIFIED' : 'CHECK'}</b>
      </div>
      <div className="kv">
        Strict B-Rep / Coedges <b>{`${readout.strictValid && readout.isClosedSolid ? 'Closed Solid' : 'Open'} · ${readout.pairedOppositeCoedges ? 'Paired Opposite' : 'Check'}`}</b>
      </div>
      <div className="kv">
        Volume (Analytic) <b>{`${readout.measuredVolumeMM3.toFixed(2)} / ${readout.expectedVolumeMM3.toFixed(2)} mm³`}</b>
      </div>
      <div className="kv">
        Native B-Rep Area <b>{`${readout.measuredNativeAreaMM2.toFixed(2)} / ${readout.expectedAreaMM2.toFixed(2)} mm²`}</b>
      </div>
      <div className="kv">
        Wall Radius Err <b>{`${readout.maxWallRadiusErrorMM.toExponential(1)} mm`}</b>
      </div>
      <div className="kv">
        SURF-03/04/07 Oracles <b>{`${kernelReport.constructions.filter(c => c.passed).length}/${kernelReport.constructions.length} PASS`}</b>
      </div>
      <div className="kv">
        Multi-Patch G0 / G1 <b>{`${kernelReport.nativePatchSeam.maxG0GapMM.toExponential(1)} mm · ${kernelReport.nativePatchSeam.maxG1AngleDeg.toExponential(1)}°`}</b>
      </div>
      <div className="kv">
        Audit Controls <b>{`Overhang ${ac.prefixOverhangRefusal.unmatchedEndpointOverhangMM.toFixed(1)}mm (${ac.prefixOverhangRefusal.refusalCode}) · 2×N ${ac.scaledNormal12DegFailure.maxG1AngleDeg.toFixed(1)}° FAIL`}</b>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        <button
          type="button"
          className={'ghost small' + (preset.preset === 'quarter-r5-h8' ? ' active' : '')}
          onClick={() => selectPreset('quarter-r5-h8')}
        >
          Quarter R5×H8
        </button>
        <button
          type="button"
          className={'ghost small' + (preset.preset === 'quarter-r8-h12' ? ' active' : '')}
          onClick={() => selectPreset('quarter-r8-h12')}
        >
          Quarter R8×H12
        </button>
        <button
          type="button"
          className="ghost small"
          onClick={() => selectPreset(preset.preset, preset.toleranceMM === 0.00001 ? 0.0001 : 0.00001)}
        >
          {`Tol ${preset.toleranceMM} mm`}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <button
          type="button"
          className="ghost small"
          onClick={() => { void runStudioNurbsSewRefusalAudit(doc).then(setRefusalAudit); }}
        >
          Run 4 Sew Refusal Probes
        </button>
      </div>

      {refusalAudit && (
        <div
          style={{ marginTop: 6, padding: '4px 6px', borderRadius: 4, background: 'rgba(56,189,248,0.12)', fontSize: 11 }}
          data-nurbs-refusal-audit="true"
        >
          {refusalAudit.summary}
        </div>
      )}
    </div>
  );
}

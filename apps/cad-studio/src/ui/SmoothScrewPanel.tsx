import { useMemo } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildVariablePitchScrewDoc,
  qualifyDocSmoothScrew,
  readDocSmoothScrewConfig,
  type SmoothScrewProfileKind,
  type StudioSmoothScrewConfig,
} from '@barocss/cad-model/app';

interface SmoothScrewPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Smooth Screw Pitch-Law & Signed-Section Qualification Panel (#790).
 * Shown when `doc.parameters.smoothScrewDemo === 1`; lets users inspect the exact analytic
 * pitch-law integral, independent Cavalieri volume oracle, interior rigid-transform accuracy,
 * and switch between variable-pitch ramps, 1/1.25/2 turns, hand reversal, and section families.
 */
export function SmoothScrewPanel({ doc, onCommit }: SmoothScrewPanelProps) {
  const config = useMemo(() => readDocSmoothScrewConfig(doc), [doc]);
  const report = useMemo(() => (config ? qualifyDocSmoothScrew(doc) : null), [config, doc]);

  if (!config || !report) {
    return (
      <div className="part-summary" data-smooth-screw-panel="true">
        <div className="card-title"><span>SMOOTH SCREW QUALIFICATION</span></div>
        <div className="muted small">Load the variable-pitch Smooth Screw fixture to inspect analytic pitch-law integrals and Cavalieri volume oracles.</div>
        <div style={{ marginTop: 6 }}>
          <button
            type="button"
            className="ghost small"
            onClick={() => onCommit(buildVariablePitchScrewDoc({
              profileKind: 'asymmetric-pentagon',
              turns: 2,
              startPitchMM: 12,
              endPitchMM: 28,
              startAngleDeg: 0,
              advanceSign: 1,
              tilted: false,
            }))}
          >
            Load Smooth Screw demo
          </button>
        </div>
      </div>
    );
  }

  const update = (patch: Partial<StudioSmoothScrewConfig>) => {
    onCommit(buildVariablePitchScrewDoc({ ...config, ...patch }));
  };

  const hand = config.turns >= 0 ? 'RH (+)' : 'LH (−)';
  const absTurns = Math.abs(config.turns);

  return (
    <div className="part-summary" data-smooth-screw-panel="true">
      <div className="card-title">
        <span>SMOOTH SCREW</span>
      </div>
      <div className="kv">Section <b>{config.profileKind}</b></div>
      <div className="kv">Turns &amp; Hand <b>{`${absTurns} turns · ${hand}`}</b></div>
      <div className="kv">Pitch Law <b>{`${config.startPitchMM} → ${config.endPitchMM} mm/turn`}</b></div>
      <div className="kv">Exact z(0.5) / z(1.0) <b>{`${report.halfwayHeightMM.toFixed(2)} / ${report.totalHeightMM.toFixed(2)} mm`}</b></div>
      <div className="kv">Cavalieri Volume <b>{`${report.measuredVolumeMM3.toFixed(1)} mm³ (err ${(report.volumeRelErr * 100).toFixed(4)}%)`}</b></div>
      <div className="kv">Max Axial / 3D Err <b>{`${report.maxInteriorAxialErrorMM.toExponential(1)} / ${report.maxInteriorPositionErrorMM.toFixed(4)} mm`}</b></div>
      <div className="kv">Strict B-Rep <b>{report.strictBrepValid && report.qualified ? 'QUALIFIED' : 'CHECK'}</b></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {(['asymmetric-pentagon', 'circular-coil', 'line-arc-segment'] as readonly SmoothScrewProfileKind[]).map(kind => (
          <button
            key={kind}
            type="button"
            className={'ghost small' + (config.profileKind === kind ? ' active' : '')}
            onClick={() => update({ profileKind: kind })}
          >
            {kind === 'asymmetric-pentagon' ? 'Asym Pentagon' : kind === 'circular-coil' ? 'Circular Coil' : 'Line-Arc'}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <button type="button" className="ghost small" onClick={() => update({ startPitchMM: 12, endPitchMM: 28 })}>Ramp 12→28</button>
        <button type="button" className="ghost small" onClick={() => update({ startPitchMM: 28, endPitchMM: 12 })}>Reverse 28→12</button>
        <button type="button" className="ghost small" onClick={() => update({ startPitchMM: 20, endPitchMM: 20 })}>Const 20</button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <button type="button" className="ghost small" onClick={() => update({ turns: Math.sign(config.turns) * 1.25 })}>1.25 Turns</button>
        <button type="button" className="ghost small" onClick={() => update({ turns: Math.sign(config.turns) * 2 })}>2 Turns</button>
        <button type="button" className="ghost small" onClick={() => update({ turns: -config.turns })}>Flip Hand</button>
        <button type="button" className="ghost small" onClick={() => update({ tilted: !config.tilted })}>
          {config.tilted ? 'Vertical Axis' : 'Tilt Axis'}
        </button>
      </div>
    </div>
  );
}

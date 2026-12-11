import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildNonManifoldDemoDoc,
  qualifyStudioNonManifoldDoc,
  readNonManifoldDemoConfig,
  runStudioNonManifoldAudit,
  type StudioNonManifoldAuditResult,
  type StudioNonManifoldConfig,
} from '@barocss/cad-model/app';

import { Button } from '@/components/ui/button';
interface NonManifoldBooleanPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Non-Manifold & Multi-Result Boolean Outputs Panel (#9).
 * Shown when `doc.parameters.nonManifoldDemo === 1`; lets users switch between edge-touching
 * blocks, general-body bridge recovery, and vertex-touching diagonal blocks, compare `split` vs
 * `keep` (`kind: 'general'`) vs `refuse`, inspect STEP multi-lump export loss notes, and run
 * the live non-mutating kernel audit.
 */
export function NonManifoldBooleanPanel({ doc, onCommit }: NonManifoldBooleanPanelProps) {
  const config = useMemo(() => readNonManifoldDemoConfig(doc), [doc]);
  const readout = useMemo(() => (config ? qualifyStudioNonManifoldDoc(doc) : null), [config, doc]);
  const [audit, setAudit] = useState<StudioNonManifoldAuditResult | null>(null);

  if (!config || !readout) {
    return (
      <div className="part-summary" data-non-manifold-boolean-panel="true">
        <div className="card-title"><span>NON-MANIFOLD BOOLEAN</span></div>
        <div className="muted small">Load the Non-Manifold Boolean qualification fixture to inspect cellular/sheet-solid splitting and non-manifold audits.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildNonManifoldDemoDoc())}>
            Load Non-Manifold demo
          </Button>
        </div>
      </div>
    );
  }

  const apply = (patch: Partial<StudioNonManifoldConfig>) => {
    setAudit(null);
    onCommit(buildNonManifoldDemoDoc({ ...config, ...patch }));
  };

  return (
    <div className="part-summary" data-non-manifold-panel="true">
      <div className="card-title">
        <span>NON-MANIFOLD BOOLEAN</span>
      </div>

      <div className="kv">Scene <b>{readout.label}</b></div>
      <div className="kv">Status <b>{readout.qualified ? 'QUALIFIED' : 'CHECK'}</b></div>
      <div className="kv">Viewport <b>{`${readout.viewportBodyCount} body(s) · ${readout.viewportVolumeMM3.toFixed(1)} mm³`}</b></div>
      <div className="kv">Mode <b>{readout.kernelModeSummary}</b></div>
      <div className="kv">Keep Topology <b>{`${readout.keepBodyKind} · maxEdgeUses=${readout.keepEdgeUses} · multiDiscV=${readout.keepMultiDiscVertices}`}</b></div>
      <div className="kv">Split / Bridge <b>{`${readout.splitBodyCount} solids (${readout.splitStrictValid ? 'STRICT OK' : 'ERR'}) · Bridge: ${readout.bridgeRecoveredSolid ? 'MANIFOLD' : 'ERR'}`}</b></div>
      <div className="kv">STEP Export <b>{`${readout.stepLumpCount} MANIFOLD_SOLID_BREP · Loss note: ${readout.stepHasLossNote ? 'YES' : 'NO'}`}</b></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'edge-touch-blocks' ? ' active' : '')}
          onClick={() => apply({ scene: 'edge-touch-blocks' })}
        >
          Edge-Touch Blocks
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'edge-touch-bridged' ? ' active' : '')}
          onClick={() => apply({ scene: 'edge-touch-bridged' })}
        >
          + Bridge Recovery
        </button>
        <button
          type="button"
          className={'ghost small' + (config.scene === 'vertex-touch-blocks' ? ' active' : '')}
          onClick={() => apply({ scene: 'vertex-touch-blocks' })}
        >
          Vertex-Touch
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <button
          type="button"
          className={'ghost small' + (config.mode === 'keep' ? ' active' : '')}
          onClick={() => apply({ mode: 'keep' })}
        >
          Mode: keep
        </button>
        <button
          type="button"
          className={'ghost small' + (config.mode === 'split' ? ' active' : '')}
          onClick={() => apply({ mode: 'split' })}
        >
          Mode: split
        </button>
        <button
          type="button"
          className={'ghost small' + (config.mode === 'refuse' ? ' active' : '')}
          onClick={() => apply({ mode: 'refuse' })}
        >
          Mode: refuse
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        <Button
          type="button"
          variant="outline" size="xs"
          onClick={() => setAudit(runStudioNonManifoldAudit(doc))}
        >
          Run General/STEP Audit
        </Button>
      </div>

      {audit && (
        <div className="kv" style={{ marginTop: 6 }} data-non-manifold-audit="true">
          Audit{' '}
          <b>
            {`split=${audit.edgeSplitBodies} · 4-use=${audit.edgeKeepEdgeUses} · 2-disc=${audit.vertexKeepDiscs} · bridge=${audit.bridgeRecoveredVolMM3.toFixed(1)} · B∪B=${audit.selfUnionVolMM3.toFixed(1)} · STEP=${audit.stepLumps} (${audit.stepLossNote ? 'note' : 'no-note'}) · Doc intact: ${audit.docIntact ? 'YES' : 'NO'}`}
          </b>
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  buildWebMcpFixtureDoc,
  type WebMcpFixtureKind,
} from '@barocss/cad-model/app';
import {
  WEBMCP_QUALIFIED_PROFILES,
  checkDirectApplyProtection,
  inspectWebMcpDocState,
  runInteractiveDirectApply,
  runWebMcpPolicyParitySuite,
  type WebMcpPolicyParityReport,
} from '@barocss/cad-model/chat';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface WebMcpPolicyPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function WebMcpPolicyPanel({ doc, onCommit }: WebMcpPolicyPanelProps) {
  const [autonomyLevel, setAutonomyLevel] = useState<1 | 2>(2);
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState<string>('');
  const [matrixReport, setMatrixReport] = useState<WebMcpPolicyParityReport | null>(null);

  const liveInfo = useMemo(() => {
    const inspected = inspectWebMcpDocState(doc);
    const protection = checkDirectApplyProtection(doc, autonomyLevel);
    const lastHistory = doc.history?.at(-1);
    const directEntries = (doc.history ?? []).filter(h => h.kind === 'direct_apply');
    const isEmpty = doc.nodes.length === 0 && inspected.bodyCount === 0;
    const hasPlateHeight = typeof doc.parameters?.plateHeight === 'number';
    const isStandaloneExtrude = doc.nodes.length === 2 && doc.nodes[1]?.kind === 'extrude' && inspected.bodyCount === 1;
    return {
      volume: inspected.volume,
      faces: inspected.faces,
      bodyCount: inspected.bodyCount,
      firstBodyKey: inspected.firstBodyKey,
      rev: inspected.revision,
      protection,
      lastHistory,
      directCount: directEntries.length,
      isEmpty,
      hasPlateHeight,
      isStandaloneExtrude,
      currentPlateHeight: hasPlateHeight ? Number(doc.parameters.plateHeight) : undefined,
      currentExtrudeHeight: isStandaloneExtrude && 'height' in doc.nodes[1] && typeof doc.nodes[1].height === 'number' ? doc.nodes[1].height : undefined,
    };
  }, [doc, autonomyLevel]);

  const loadFixture = (kind: WebMcpFixtureKind, label: string) => {
    const next = buildWebMcpFixtureDoc(kind);
    onCommit(next, true);
    setLastAction(`Loaded ${label}`);
  };

  const triggerDirectApply = async (
    action: 'first-box' | 'first-cylinder' | 'edit-extrude' | 'edit-parameter',
    target: string,
    values: { width: number; depth: number; height: number } | { radius: number; height: number } | { height: number } | { value: number },
    label: string,
  ) => {
    setBusy(true);
    try {
      const outcome = await runInteractiveDirectApply(doc, autonomyLevel, action, target, values);
      if (outcome.ok) {
        onCommit(outcome.doc);
        const vol = outcome.bodies[0]?.volume ?? 0;
        setLastAction(`APPLIED (${outcome.historyId}): ${label} · Vol ${vol.toFixed(1)} mm³ · 0 open proposals`);
      } else {
        setLastAction(`REFUSED [${outcome.code}]: ${outcome.message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const runFullMatrix = async () => {
    setBusy(true);
    try {
      const report = await runWebMcpPolicyParitySuite();
      setMatrixReport(report);
      setLastAction(`Matrix ${report.qualified ? 'QUALIFIED' : 'FAILED'}: ${report.summary}`);
    } finally {
      setBusy(false);
    }
  };

  const nextParamHeight = liveInfo.currentPlateHeight === 15 ? 10 : 15;
  const nextExtrudeHeight = liveInfo.currentExtrudeHeight === 15 ? 10 : 15;

  return (
    <div className="block" data-webmcp-policy-panel="true">
      <div className="block-title">WEBMCP L2 POLICY · #796</div>
      <div className="kv"><span>Policy Gate</span><span className="mono">{liveInfo.protection.ok ? `ELIGIBLE (L${autonomyLevel} Direct-Apply)` : `REFUSE (${liveInfo.protection.code})`}</span></div>
      <div className="kv"><span>Revision</span><span className="mono">{liveInfo.rev} · {liveInfo.faces} faces</span></div>
      <div className="kv"><span>Solid Volume</span><span className="mono">{liveInfo.volume.toFixed(1)} mm³ · {liveInfo.bodyCount} body</span></div>
      <div className="kv"><span>Direct History</span><span className="mono">{liveInfo.directCount} direct_apply · {(doc.proposals?.length ?? 0)} open proposals</span></div>
      <div className="kv"><span>Qualified Profiles</span><span className="mono">{WEBMCP_QUALIFIED_PROFILES.map(p => p.id.replace('browser-', '')).join(' · ')}</span></div>
      {liveInfo.lastHistory?.kind === 'direct_apply' && (
        <div className="kv" data-webmcp-last-history="true">
          <span>Audit Record</span>
          <span className="mono">{liveInfo.lastHistory.id} · {liveInfo.lastHistory.by.agent} · {liveInfo.lastHistory.direct_apply?.grantId}</span>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <Button type="button" size="xs" variant={autonomyLevel === 2 ? 'default' : 'outline'} onClick={() => setAutonomyLevel(2)}>
          L2 Smart Copilot
        </Button>
        <Button type="button" size="xs" variant={autonomyLevel === 1 ? 'default' : 'outline'} onClick={() => setAutonomyLevel(1)}>
          L1 Review All
        </Button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadFixture('parametric-bracket', 'Parametric 5-Hole Bracket')}>
          Param Bracket
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadFixture('standalone-extrude', 'Standalone Extrude 80×50×10')}>
          Extrude 10 mm
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadFixture('empty-part', 'Empty Part')}>
          Empty Part
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadFixture('protected-assembly', 'Protected Assembly')}>
          Protected Asm
        </Button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {liveInfo.hasPlateHeight && (
          <>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => void triggerDirectApply('edit-parameter', 'plateHeight', { value: nextParamHeight }, `plateHeight → ${nextParamHeight} mm`)}
            >
              Direct Param → {nextParamHeight} mm
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void triggerDirectApply('edit-parameter', 'plateHeight', { value: 4 }, 'plateHeight → 4 mm (Hard Req Breach)')}
            >
              Test Hard-Risk 4 mm
            </Button>
          </>
        )}
        {liveInfo.isStandaloneExtrude && liveInfo.firstBodyKey && (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() => void triggerDirectApply('edit-extrude', liveInfo.firstBodyKey!, { height: nextExtrudeHeight }, `Extrude → ${nextExtrudeHeight} mm`)}
          >
            Direct Extrude → {nextExtrudeHeight} mm
          </Button>
        )}
        {liveInfo.isEmpty && (
          <>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => void triggerDirectApply('first-box', 'empty-part', { width: 80, depth: 50, height: 10 }, 'First Box 80×50×10')}
            >
              Direct First Box
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void triggerDirectApply('first-cylinder', 'empty-part', { radius: 5, height: 12 }, 'First Cylinder R5×12')}
            >
              Direct Cylinder
            </Button>
          </>
        )}
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void runFullMatrix()}>
          Run Full L2 Parity & Security Matrix
        </Button>
      </div>

      {lastAction && (
        <div className="kv" style={{ marginTop: 6 }} data-webmcp-last-action="true">
          <span>Result</span>
          <span className="mono">{lastAction}</span>
        </div>
      )}

      {matrixReport && (
        <div className="kv" style={{ marginTop: 4 }} data-webmcp-matrix-report="true">
          <span>Parity Matrix</span>
          <span className="mono">
            {matrixReport.qualified ? 'QUALIFIED' : 'FAILED'} · {matrixReport.summary}
          </span>
        </div>
      )}
    </div>
  );
}

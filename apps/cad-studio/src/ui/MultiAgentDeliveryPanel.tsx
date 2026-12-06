import { useMemo, useState } from 'react';
import {
  buildMultiAgentAssemblyFixtureDoc,
  buildMultiAgentConflictFixtureDoc,
} from '@barocss/cad-model/app';
import {
  MULTI_AGENT_DELIVERY_PROFILES,
  applyPostOpenRiserEdit,
  exportAndVerifyAssemblyExchange,
  inspectMultiAgentDocState,
  runInteractivePairApproval,
  runMultiAgentDeliveryQualificationSuite,
  type AssemblyDrawingExchangeReceipt,
  type MultiAgentDeliveryQualificationReport,
} from '@barocss/cad-model/chat';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface MultiAgentDeliveryPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function MultiAgentDeliveryPanel({ doc, onCommit }: MultiAgentDeliveryPanelProps) {
  const [busy, setBusy] = useState(false);
  const [statusLine, setStatusLine] = useState<string>('');
  const [exchange, setExchange] = useState<AssemblyDrawingExchangeReceipt | null>(null);
  const [suiteReport, setSuiteReport] = useState<MultiAgentDeliveryQualificationReport | null>(null);

  const info = useMemo(() => inspectMultiAgentDocState(doc), [doc]);
  const isFixtureAssembly = info.parts.some(p => p.id === 'p1') && info.parts.some(p => p.id === 'p2');
  const riserPart = info.parts.find(p => p.id === 'p1');
  const gaugePart = info.parts.find(p => p.id === 'p2');

  const handleLoadFixture = () => {
    const next = buildMultiAgentAssemblyFixtureDoc(5, 3, 45);
    onCommit(next, true);
    setExchange(null);
    setStatusLine('Loaded baseline 2-part assembly: Riser 5 mm (1960 mm³) + Gauge 3 mm (288 mm³)');
  };

  const handleLoadConflict = () => {
    const next = buildMultiAgentConflictFixtureDoc();
    onCommit(next, true);
    setExchange(null);
    setStatusLine('Loaded PARTS_MEET conflict fixture (p1 + p2 non-interference control)');
  };

  const handleApproveBoth = async () => {
    setBusy(true);
    try {
      const res = await runInteractivePairApproval(doc);
      if (res.ok && res.doc) {
        onCommit(res.doc);
        if (res.exchange) setExchange(res.exchange);
      }
      setStatusLine(res.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePostOpenEdit = async () => {
    setBusy(true);
    try {
      const res = await applyPostOpenRiserEdit(doc, 8);
      onCommit(res.doc);
      const ex = exportAndVerifyAssemblyExchange(res.doc);
      setExchange(ex);
      setStatusLine(
        `Post-open edit Riser → 8 mm (${res.riserVolumeMm3.toFixed(0)} mm³) · Gauge ${res.gaugeVolumeMm3.toFixed(0)} mm³ · Original 6 mm req: ${res.riserReqStatus.toUpperCase()}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExportExchange = () => {
    setBusy(true);
    try {
      const ex = exportAndVerifyAssemblyExchange(doc);
      setExchange(ex);
      setStatusLine(
        `Exchange verified: SVG ${ex.frontViewEdgeCount} front edges (${ex.svgLength} B) · STEP AP214 ${ex.stepOccurrenceCount} solids (${ex.stepTotalVolumeMm3.toFixed(1)} mm³)`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRunSuite = async () => {
    setBusy(true);
    try {
      const report = await runMultiAgentDeliveryQualificationSuite();
      setSuiteReport(report);
      setExchange(report.exchange);
      setStatusLine(`Suite ${report.qualified ? 'QUALIFIED' : 'FAILED'}: ${report.summary}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="block" data-multi-agent-delivery-panel="true">
      <div className="block-title">MULTI-AGENT DELIVERY · #793</div>
      <div className="kv"><span>Assembly Rev</span><span className="mono">{info.revision} · {info.partCount} parts</span></div>
      <div className="kv">
        <span>Occurrences</span>
        <span className="mono">
          {riserPart ? `p1 ${riserPart.heightMm}mm (${riserPart.volumeMm3.toFixed(0)} mm³)` : '—'}
          {gaugePart ? ` · p2 ${gaugePart.heightMm}mm (${gaugePart.volumeMm3.toFixed(0)} mm³)` : ''}
        </span>
      </div>
      <div className="kv"><span>Total Volume</span><span className="mono">{info.totalVolumeMm3.toFixed(1)} mm³ · {info.acceptCount} approval</span></div>
      <div className="kv"><span>Profiles / Cost</span><span className="mono">{MULTI_AGENT_DELIVERY_PROFILES.length} profiles · 2 local workers · $0</span></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={handleLoadFixture}>
          Baseline 5/3 mm
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={handleLoadConflict}>
          Conflict Fixture
        </Button>
        {isFixtureAssembly && (
          <>
            <Button type="button" size="xs" variant="default" disabled={busy} onClick={() => void handleApproveBoth()}>
              Approve Both (6 / 4 mm)
            </Button>
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void handlePostOpenEdit()}>
              Post-Open Riser → 8 mm
            </Button>
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={handleExportExchange}>
              Verify SVG + STEP AP214
            </Button>
          </>
        )}
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void handleRunSuite()}>
          Run Full #793 Delivery Suite
        </Button>
      </div>

      {exchange && (
        <div className="kv" style={{ marginTop: 6 }} data-multi-agent-exchange="true">
          <span>SVG / STEP</span>
          <span className="mono">
            SVG {exchange.frontViewEdgeCount} front edges · STEP AP214 {exchange.stepOccurrenceCount} occ · {exchange.stepTotalVolumeMm3.toFixed(0)} mm³
          </span>
        </div>
      )}

      {statusLine && (
        <div className="kv" style={{ marginTop: 4 }} data-multi-agent-status="true">
          <span>Status</span>
          <span className="mono">{statusLine}</span>
        </div>
      )}

      {suiteReport && (
        <div className="kv" style={{ marginTop: 4 }} data-multi-agent-suite="true">
          <span>Qualification</span>
          <span className="mono">
            {suiteReport.qualified ? 'QUALIFIED' : 'FAILED'} · {suiteReport.summary} · CAD={suiteReport.dependencies.cadFeatureDependencies.length} / Agent={suiteReport.dependencies.agentWorkDependencies.length}
          </span>
        </div>
      )}
    </div>
  );
}

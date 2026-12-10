import { useState, type ChangeEvent } from 'react';
import {
  diagnoseAndHealStepSource,
  runIndustrialStepStressSuite,
  type IndustrialStepStressSuiteResult,
  type StepSourceDiagnosticsReport,
} from '@barocss/cad-interop/step-healing';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface StepHealingDiagnosticsPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function StepHealingDiagnosticsPanel(_props: StepHealingDiagnosticsPanelProps) {
  const [suite, setSuite] = useState<IndustrialStepStressSuiteResult | null>(() => runIndustrialStepStressSuite());
  const [uploadedReport, setUploadedReport] = useState<{ fileName: string; report: StepSourceDiagnosticsReport } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleStepFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const report = diagnoseAndHealStepSource(text, { sewToleranceMM: 0.1 });
      setUploadedReport({ fileName: file.name, report });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="block" data-step-healing-panel="true">
      <div className="block-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span>STEP STRESS &amp; AUTO-HEAL</span>
        {suite && (
          <span
            className="mono"
            style={{
              fontSize: 10,
              padding: '2px 7px',
              borderRadius: 99,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              background: suite.allPassed ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.2)',
              color: suite.allPassed ? '#4ade80' : '#f87171',
            }}
          >
            {suite.allPassed ? '5/5 PASS' : 'CHECK'}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <Button
          type="button"
          size="xs"
          variant="default"
          data-step-stress-rerun="true"
          onClick={() => setSuite(runIndustrialStepStressSuite())}
        >
          Run 5-Scenario Stress Suite
        </Button>
        <Button type="button" size="xs" variant="outline" asChild>
          <label style={{ cursor: 'pointer' }}>
            Audit &amp; Heal .STEP File…
            <input type="file" accept=".step,.stp" hidden aria-label="Upload STEP file for diagnostics and auto-heal" onChange={e => { void handleStepFile(e); }} />
          </label>
        </Button>
      </div>

      {error && <div role="alert" className="diag" style={{ marginTop: 6 }}>{error}</div>}

      {suite && (
        <div style={{ marginTop: 8 }} data-step-stress-results="true">
          <div className="kv">
            <span>Assembly Scale</span>
            <span className="mono" style={{ whiteSpace: 'nowrap' }}>{suite.assemblyOccurrencesVerified} occ · {suite.totalElapsedMs} ms</span>
          </div>
          {suite.scenarios.map(sc => (
            <div
              key={sc.id}
              style={{
                marginTop: 5,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'rgba(255,255,255,0.025)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11 }}>
                <span style={{ fontWeight: 600, minWidth: 0 }}>{sc.label}</span>
                <span className="mono" style={{ color: sc.passed ? '#4ade80' : '#f87171', whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {sc.passed ? 'PASS' : 'FAIL'} · {sc.elapsedMs}ms
                </span>
              </div>
              <div className="muted mono" style={{ fontSize: 10, marginTop: 2 }}>
                {sc.metricSummary}
              </div>
            </div>
          ))}
        </div>
      )}

      {uploadedReport && (
        <div style={{ marginTop: 8 }} data-step-upload-report="true">
          <div className="block-title">UPLOADED STEP: {uploadedReport.fileName}</div>
          <div className="kv">
            <span>Structure</span>
            <span className="mono">
              {uploadedReport.report.isAssembly ? 'Assembly' : 'Part'} · {uploadedReport.report.occurrenceCount} occ · {uploadedReport.report.detectedUnits.toUpperCase()}
            </span>
          </div>
          <div className="kv">
            <span>Watertight Recovery</span>
            <span className="mono">
              {uploadedReport.report.beforeWatertightCount} → {uploadedReport.report.afterWatertightCount} / {uploadedReport.report.totalBodiesAudited} (Health {uploadedReport.report.overallHealthBefore} → {uploadedReport.report.overallHealthAfter})
            </span>
          </div>
          {uploadedReport.report.actionsApplied.length > 0 && (
            <div style={{ marginTop: 4, fontSize: 10, color: '#93c5fd' }} className="mono">
              {uploadedReport.report.actionsApplied.map((act, idx) => (
                <div key={idx}>✓ {act}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  buildGearboxEndPlateFixtureDoc,
  buildParallelGripperFixtureDoc,
  buildRoverChassisFixtureDoc,
} from '@barocss/cad-model/app';
import {
  inspectAgentBenchmarkDoc,
  runAgentBenchmarkQualificationSuite,
  type AgentBenchmarkSuiteReport,
} from '@barocss/cad-model/chat';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface AgentBenchmarkPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function AgentBenchmarkPanel({ doc, onCommit }: AgentBenchmarkPanelProps) {
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<{
    scene: string;
    revision: string;
    parts: number;
    interference: string;
    keyMetric: string;
  } | null>(null);
  const [report, setReport] = useState<AgentBenchmarkSuiteReport | null>(null);

  useEffect(() => {
    let alive = true;
    void inspectAgentBenchmarkDoc(doc).then(res => {
      if (alive) setInfo(res);
    });
    return () => { alive = false; };
  }, [doc]);

  const loadScene = (next: StudioDoc) => {
    onCommit(next, true);
  };

  const runSuite = async () => {
    setBusy(true);
    try {
      const res = await runAgentBenchmarkQualificationSuite();
      setReport(res);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="block" data-agent-benchmark-panel="true">
      <div className="block-title">AGENT BENCHMARK</div>
      <div className="kv"><span>Scenario</span><span className="mono">{info?.scene ?? 'Evaluating…'}</span></div>
      <div className="kv"><span>Model Rev</span><span className="mono">{info ? `${info.revision} · ${info.parts} parts` : '—'}</span></div>
      <div className="kv"><span>Clearance</span><span className="mono">{info?.interference ?? '—'}</span></div>
      <div className="kv"><span>Telemetry</span><span className="mono">{info?.keyMetric ?? '—'}</span></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <Button type="button" size="xs" variant="default" disabled={busy} onClick={() => loadScene(buildRoverChassisFixtureDoc(180))}>
          Rover X=180 mm
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadScene(buildRoverChassisFixtureDoc(165))}>
          Rover X=165 Collision
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadScene(buildParallelGripperFixtureDoc(50, 50))}>
          Gripper 50/50
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadScene(buildGearboxEndPlateFixtureDoc(45))}>
          End-Plate 45°
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void runSuite()}>
          Run Benchmark Suite
        </Button>
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 6 }} data-agent-benchmark-report="true">
          <span>Scorecard</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}

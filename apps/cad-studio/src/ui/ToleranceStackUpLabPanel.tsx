import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  TOLERANCE_SCENARIOS,
  buildShaftBearingStackStudioDoc,
  evaluateToleranceScenarioLive,
  runToleranceStackUpStressSuite,
  type ToleranceScenarioSpec,
  type ToleranceStackUpStressReport,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface ToleranceStackUpLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function ToleranceStackUpLabPanel({ onCommit }: ToleranceStackUpLabPanelProps) {
  const [scenario, setScenario] = useState<ToleranceScenarioSpec>(TOLERANCE_SCENARIOS[1]);
  const [audit, setAudit] = useState<ToleranceStackUpStressReport | null>(null);

  const live = useMemo(() => evaluateToleranceScenarioLive(scenario), [scenario]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.histogramSvg)}`,
    [live.histogramSvg],
  );
  const mc = live.stackResult.monteCarlo;
  const cpk = live.stackResult.rss.capability.cpk ?? 0;

  const selectScenario = (next: ToleranceScenarioSpec) => {
    setScenario(next);
    onCommit(buildShaftBearingStackStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runToleranceStackUpStressSuite();
    setAudit(res);
    onCommit(buildShaftBearingStackStudioDoc(scenario), true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        3D TOLERANCE STACK-UP &amp; MONTE CARLO
      </div>

      <div className="kv">
        <span className="k">Critical Gap</span>
        <span className="v">
          {live.stackResult.nominal.toFixed(3)} mm · WC [{live.stackResult.worstCase.min.toFixed(3)}, {live.stackResult.worstCase.max.toFixed(3)}]
        </span>
      </div>
      <div className="kv">
        <span className="k">100k Monte Carlo</span>
        <span className="v">
          {live.monteCarloMs} ms · Cpk {cpk.toFixed(2)} · Yield {((mc?.empiricalYieldRate ?? 0) * 100).toFixed(3)}% (err {live.rssErrorPct}%)
        </span>
      </div>
      <div className="kv">
        <span className="k">Top Driver</span>
        <span className="v">
          {live.stackResult.contributors[0]?.name} ({live.stackResult.contributors[0]?.percentContribution.toFixed(1)}%) · Cost {live.allocation.costChangePct}%
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {TOLERANCE_SCENARIOS.map(s => (
          <Button
            key={s.id}
            type="button"
            size="xs"
            variant={scenario.id === s.id ? 'secondary' : 'outline'}
            onClick={() => selectScenario(s)}
          >
            {s.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run 100k Monte Carlo Suite
        </Button>
      </div>

      <div
        style={{
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
          borderRadius: 6,
          overflow: 'hidden',
          background: '#0f172a',
        }}
      >
        <img
          src={svgUri}
          alt={`Monte Carlo tolerance histogram and Pareto chart for ${scenario.label}`}
          style={{ width: '100%', display: 'block' }}
        />
      </div>

      {audit && (
        <div className="kv">
          <span className="k">Tolerance Audit</span>
          <span className="v">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}

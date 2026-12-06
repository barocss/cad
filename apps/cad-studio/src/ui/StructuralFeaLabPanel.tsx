import { useMemo, useState } from 'react';
import {
  STRUCTURAL_FEA_SCENARIOS,
  buildStructuralFeaStudioDoc,
  evaluateStructuralFeaLive,
  runStructuralFeaStressSuite,
  type StructuralFeaScenarioSpec,
  type StructuralFeaStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface StructuralFeaLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function StructuralFeaLabPanel({ onCommit }: StructuralFeaLabPanelProps) {
  const [scenario, setScenario] = useState<StructuralFeaScenarioSpec>(STRUCTURAL_FEA_SCENARIOS[0]);
  const [report, setReport] = useState<StructuralFeaStressReport | null>(null);

  const live = useMemo(() => evaluateStructuralFeaLive(scenario), [scenario]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.heatmapSvg)}`,
    [live.heatmapSvg],
  );

  const loadScenario = (next: StructuralFeaScenarioSpec) => {
    setScenario(next);
    onCommit(buildStructuralFeaStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildStructuralFeaStudioDoc(scenario), true);
    setReport(runStructuralFeaStressSuite());
  };

  return (
    <div className="block" data-structural-fea-lab-panel="true">
      <div className="block-title">MATRIX-FREE STRUCTURAL FEA</div>
      <div className="kv">
        <span>Mesh &amp; Solver</span>
        <span className="mono">
          {live.elementCount} SRI H8 · {live.dofCount.toLocaleString()} DOF · {live.iterations} it ({live.solveTimeMs} ms)
        </span>
      </div>
      <div className="kv">
        <span>Stress &amp; Safety</span>
        <span className="mono">
          Max {live.maxVonMisesMPa} MPa · Min SF {live.minSafetyFactor} · δ {live.maxDisplacementMM} mm
        </span>
      </div>
      <div className="kv">
        <span>Equilibrium</span>
        <span className="mono">
          {live.converged ? 'CONVERGED' : 'DIVERGED'} · |ΣF| err {live.reactionBalanceErrN} N
          {live.analyticalErrorPct !== null ? ` · beam err ${live.analyticalErrorPct}%` : ''}
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {STRUCTURAL_FEA_SCENARIOS.map(sc => (
          <Button
            key={sc.id}
            type="button"
            size="xs"
            variant={scenario.id === sc.id ? 'secondary' : 'outline'}
            onClick={() => loadScenario(sc)}
          >
            {sc.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run Structural FEA Suite
        </Button>
      </div>

      <div
        style={{
          marginTop: 8,
          background: '#0f172a',
          borderRadius: 4,
          padding: 4,
          border: '1px solid rgba(255,255,255,0.16)',
        }}
      >
        <img
          src={svgDataUri}
          alt={`Von Mises stress and safety factor heatmap for ${scenario.label}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-structural-fea-lab-report="true">
          <span>FEA Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}

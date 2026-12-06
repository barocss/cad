import { useMemo, useState } from 'react';
import {
  ECAD_MCAD_SCENARIOS,
  buildEcadMcadStudioDoc,
  evaluateEcadMcadLive,
  runEcadMcadHarnessStressSuite,
  type EcadMcadHarnessStressReport,
  type EcadScenarioSpec,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface EcadMcadHarnessLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function EcadMcadHarnessLabPanel({ onCommit }: EcadMcadHarnessLabPanelProps) {
  const [scenario, setScenario] = useState<EcadScenarioSpec>(ECAD_MCAD_SCENARIOS[0]);
  const [report, setReport] = useState<EcadMcadHarnessStressReport | null>(null);

  const live = useMemo(() => evaluateEcadMcadLive(scenario), [scenario]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.nailboardSvg)}`,
    [live.nailboardSvg],
  );

  const loadScenario = (next: EcadScenarioSpec) => {
    setScenario(next);
    onCommit(buildEcadMcadStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildEcadMcadStudioDoc(scenario), true);
    setReport(runEcadMcadHarnessStressSuite());
  };

  return (
    <div className="block" data-ecad-harness-lab-panel="true">
      <div className="block-title">ECAD–MCAD &amp; WIRE HARNESS</div>
      <div className="kv">
        <span>Clearance</span>
        <span className="mono">
          {live.violatingRefDes.length === 0 ? 'PASS (0 clashes)' : `CLASH: ${live.violatingRefDes.join(', ')}`} · IDX {live.idxSync.changes.length} diffs
        </span>
      </div>
      <div className="kv">
        <span>Thermal Path</span>
        <span className="mono">
          Q1_FET {live.thermalMosfet.estimatedTempC}°C (Rth {live.thermalMosfet.rThermalCPerW} C/W · +{live.thermalMosfet.marginC}°C)
        </span>
      </div>
      <div className="kv">
        <span>3-Branch Loom</span>
        <span className="mono">
          {live.harness.totalExactLengthMM} mm (cut {live.harness.totalCutLengthMM} mm) · err {live.harness.maxLengthErrorMM} mm · {live.harness.bendRadiusViolations} viol
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {ECAD_MCAD_SCENARIOS.map(sc => (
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
          Run ECAD &amp; Harness Suite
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
          alt={`2D harness nailboard drawing for ${scenario.label}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-ecad-harness-lab-report="true">
          <span>ECAD Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}

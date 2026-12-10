import { useMemo, useState } from 'react';
import {
  buildFemCantileverStudioDoc,
  inspectFemCantileverStudioDoc,
  runFemCantileverQualification,
  solveFemCantileverProfile,
  type FemDisplayScaleMode,
} from '@barocss/cad-model/app';
import type {
  FemCantileverElementFormulation,
  FemCantileverSolveResult,
  FemCantileverValidationReport,
  FemGridKey,
} from '@barocss/cad-cae';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { FemPatchTheorySection } from './FemPatchTheorySection';

export interface FemSolidValidationPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const FORMULATION_LABELS: Readonly<Record<FemCantileverElementFormulation, string>> = {
  'hex8-qm6': 'H8-QM6 (Locking-Free)',
  'hex8-q1': 'H8-Q1 (Standard)',
  tet4: 'Tet4 (CST)',
};

export function FemSolidValidationPanel({ doc, onCommit }: FemSolidValidationPanelProps) {
  const [subMode, setSubMode] = useState<'bench' | 'patch'>('bench');
  const [formulation, setFormulation] = useState<FemCantileverElementFormulation>('hex8-qm6');
  const [grid, setGrid] = useState<FemGridKey>('32x4x8');
  const [displayScale, setDisplayScale] = useState<FemDisplayScaleMode>('true-1x');
  const [activeRun, setActiveRun] = useState<FemCantileverSolveResult | null>(null);
  const [report, setReport] = useState<FemCantileverValidationReport | null>(null);

  const live = useMemo(() => inspectFemCantileverStudioDoc(doc), [doc]);

  const loadCantilever = (scale: FemDisplayScaleMode, tipMM?: number) => {
    setDisplayScale(scale);
    onCommit(buildFemCantileverStudioDoc({ displayScale: scale, tipDisplacementMM: tipMM }), true);
  };

  const runSingleSolve = (nextFormulation: FemCantileverElementFormulation, nextGrid: FemGridKey) => {
    setFormulation(nextFormulation);
    setGrid(nextGrid);
    const res = solveFemCantileverProfile(nextFormulation, nextGrid);
    setActiveRun(res);
    if (live.hasCantileverBeam) {
      onCommit(buildFemCantileverStudioDoc({ displayScale, tipDisplacementMM: res.tipDisplacementY_MM }), false);
    }
  };

  const runFullSuite = () => {
    const full = runFemCantileverQualification();
    setReport(full);
    const matched = full.runs.find(r => r.formulation === formulation && r.grid === grid) ?? full.runs[full.runs.length - 1];
    if (matched) setActiveRun(matched);
    onCommit(
      buildFemCantileverStudioDoc({
        displayScale,
        tipDisplacementMM: matched?.tipDisplacementY_MM ?? -1.5858,
      }),
      true,
    );
  };

  return (
    <div className="block" data-fem-validation-panel="true">
      <div className="mb-2 grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={subMode === 'bench' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('bench')}
          data-cad-tab="fem-sub-bench"
        >
          Benchmark
        </Button>
        <Button
          type="button"
          size="xs"
          variant={subMode === 'patch' ? 'secondary' : 'outline'}
          onClick={() => setSubMode('patch')}
          data-cad-tab="fem-sub-patch"
        >
          Patch &amp; Theory
        </Button>
      </div>
      {subMode === 'patch' ? (
        <FemPatchTheorySection />
      ) : (
      <>
      <div className="block-title">FINITE-ELEMENT SOLID VALIDATION</div>
      <div className="kv">
        <span>B-Rep vs FEA Vol</span>
        <span className="mono">
          {live.hasCantileverBeam
            ? `${live.nativeBeamVolumeMM3.toFixed(0)} mm³ (drift ${(live.volumeParityRelError * 100).toFixed(4)}%)`
            : 'Load cantilever fixture'}
        </span>
      </div>
      <div className="kv">
        <span>Display Scale</span>
        <span className="mono">{live.displayScaleLabel}</span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <Button type="button" size="xs" variant="outline" onClick={() => loadCantilever(displayScale, activeRun?.tipDisplacementY_MM)}>
          Load Cantilever (200×20×10)
        </Button>
        <Button
          type="button"
          size="xs"
          variant={displayScale === 'true-1x' ? 'secondary' : 'outline'}
          onClick={() => loadCantilever('true-1x', activeRun?.tipDisplacementY_MM)}
        >
          1× True Scale
        </Button>
        <Button
          type="button"
          size="xs"
          variant={displayScale === 'exaggerated-10x' ? 'secondary' : 'outline'}
          onClick={() => loadCantilever('exaggerated-10x', activeRun?.tipDisplacementY_MM)}
        >
          10× Visual Only
        </Button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {(['hex8-qm6', 'hex8-q1', 'tet4'] as const).map(f => (
          <Button
            key={f}
            type="button"
            size="xs"
            variant={formulation === f ? 'secondary' : 'outline'}
            onClick={() => runSingleSolve(f, grid)}
          >
            {FORMULATION_LABELS[f]}
          </Button>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {(['8x1x2', '16x2x4', '32x4x8'] as const).map(g => (
          <Button
            key={g}
            type="button"
            size="xs"
            variant={grid === g ? 'secondary' : 'outline'}
            onClick={() => runSingleSolve(formulation, g)}
          >
            {g}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runFullSuite}>
          Run Full FEM Validation
        </Button>
      </div>

      {activeRun && (
        <div style={{ marginTop: 8 }} data-fem-active-run="true">
          <div className="kv">
            <span>Tip Deflection</span>
            <span className="mono">
              {activeRun.tipDisplacementY_MM.toFixed(4)} mm (EB -1.6000 · err {(activeRun.tipErrorVsEBRatio * 100).toFixed(2)}%)
            </span>
          </div>
          <div className="kv">
            <span>Equilibrium</span>
            <span className="mono">
              res {activeRun.equilibriumResidual.toExponential(1)} · Ry +{activeRun.clampReactionForceN[1].toFixed(4)} N
            </span>
          </div>
          <div className="kv">
            <span>Midspan Stress</span>
            <span className="mono">
              {activeRun.midspanTopFibreStressPa.toFixed(1)} Pa (ref 300 Pa) · {activeRun.solveTimeMs} ms
            </span>
          </div>
        </div>
      )}

      {report && (
        <div className="kv" style={{ marginTop: 6 }} data-fem-validation-report="true">
          <span>Validation</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
      </>
      )}
    </div>
  );
}

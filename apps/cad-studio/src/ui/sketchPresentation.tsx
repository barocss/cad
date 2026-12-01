import type { EditRefusalClassification, SketchPick, SolveDiagnostics } from '@barocss/cad-model/sketch';

/** Hide only the duplicate action for two actual points; circle/edge dimension choices stay unchanged. */
export function duplicatePointDistance(picked: readonly SketchPick[], dimension: string | null | undefined): boolean {
  return !!dimension && picked.length === 2 && picked.every(pick => pick.kind === 'point') && picked[0].i !== picked[1].i;
}
export const MAKE_CURVES_HELP = 'Each shape of the sketch as a curve in space (for lofts, sweeps and ruled surfaces); matching ellipses become exact ellipse curves. The sketch is kept.';

export interface SolverRefusalDiagnostic {
  classification: EditRefusalClassification;
  reason: string;
  conflictIds?: readonly string[];
  redundantRows?: number;
}

const fmtResidual = (v: number) => (v === 0 ? '0' : v < 1e-3 ? v.toExponential(1) : String(Math.round(v * 1e6) / 1e6));
const fmtTol = (v: number) => v.toExponential(0).replace('e-0', 'e-');

const refusalBadgeLabel = (kind: EditRefusalClassification): string =>
  kind === 'redundant' ? 'Redundant (consistent)'
    : kind === 'inconsistent' ? 'Inconsistent (conflict)'
      : kind === 'unsolved' ? 'Unsolved (nonconvergence)'
        : 'Invalid input';

export function SketchRefusalDiagnostic({ refusal }: { refusal: SolverRefusalDiagnostic | null | undefined }) {
  if (!refusal) return null;
  const detail = refusal.conflictIds?.length
    ? `IDs: ${refusal.conflictIds.join(', ')}`
    : refusal.redundantRows
      ? `+${refusal.redundantRows} redundant eq`
      : null;
  return <div className="kv sk-refusal-diagnostic" role="status" aria-label="Solver refusal classification" data-refusal-kind={refusal.classification}>
    Classification<b>{refusalBadgeLabel(refusal.classification)}{detail ? ` · ${detail}` : ''}</b>
  </div>;
}

export function SketchSolverDiagnostics({
  rank,
  dof,
  rows,
  diagnostics,
}: {
  rank: number;
  dof: number;
  rows?: number;
  diagnostics?: SolveDiagnostics;
}) {
  const redundant = diagnostics?.redundantRows ?? (rows !== undefined ? Math.max(0, rows - rank) : 0);
  const stateLabel = redundant > 0
    ? `Redundant (+${redundant} eq)`
    : dof === 0
      ? 'Fully defined'
      : `Under-defined (${dof} DOF)`;
  return <details className="sk-solver-diagnostics" onKeyDown={event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  }}>
    <summary>Solver diagnostics</summary>
    <div className="kv solver">Solver<b>rank {rank} · {dof} DOF</b></div>
    {diagnostics && <>
      <div className="kv" data-solver-field="status">Status<b>{stateLabel}</b></div>
      <div className="kv" data-solver-field="system">System<b>{rows ?? rank + redundant} eq · {diagnostics.unknowns} vars · {diagnostics.profile}</b></div>
      <div className="kv" data-solver-field="residuals">Max residual<b>{fmtResidual(diagnostics.maxLinearResidualMM)} mm · {fmtResidual(diagnostics.maxAngularResidualRad)} rad</b></div>
      <div className="kv" data-solver-field="tolerances">Tolerances<b>lin {fmtTol(diagnostics.tolerances.linear)} mm · ang {fmtTol(diagnostics.tolerances.angular)} rad · rank {fmtTol(diagnostics.tolerances.rankRelative)}</b></div>
      <div className="kv" data-solver-field="iterations">Iterations<b>{diagnostics.iterations} iter · {diagnostics.evaluations} eval</b></div>
    </>}
  </details>;
}

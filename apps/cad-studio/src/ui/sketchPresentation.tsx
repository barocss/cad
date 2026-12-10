import type {
  EditRefusalClassification,
  GcsSketchDiagnostics,
  GcsVertexFreedom,
  SketchPick,
  SolveDiagnostics,
} from '@barocss/cad-model/sketch';

/** Hide only the duplicate action for two actual points; circle/edge dimension choices stay unchanged. */
export function duplicatePointDistance(picked: readonly SketchPick[], dimension: string | null | undefined): boolean {
  return !!dimension && picked.length === 2 && picked.every(pick => pick.kind === 'point') && picked[0].i !== picked[1].i;
}
export const MAKE_CURVES_HELP = 'Each shape of the sketch as a curve in space (for lofts, sweeps and ruled surfaces); matching ellipses become exact ellipse curves. The sketch is kept.';

/** Outlines above this segment count (e.g. exploded text glyphs, sampled curves) hide per-segment floating chips and collapse their point table. */
export const DENSE_OUTLINE_SEGMENT_LIMIT = 24;

export function isDenseSketchOutline(pointCount: number): boolean {
  return pointCount > DENSE_OUTLINE_SEGMENT_LIMIT;
}

const BOUNDED_NONCONVERGENCE_RE = /^(.*?)\bXY numerical sketch:\s*Bounded local solve did not meet fixed residual tolerances;\s*this is not an inconsistency proof\.?\s*$/i;

/** Translate raw numerical-solver nonconvergence jargon into clear CAD guidance while keeping technical detail expandable. */
export function formatSketchRefusalMessage(raw: string): { summary: string; detail?: string } {
  const trimmed = raw.trim();
  const match = BOUNDED_NONCONVERGENCE_RE.exec(trimmed);
  if (!match) return { summary: trimmed };
  const prefix = match[1].trim().replace(/:\s*$/, '');
  const summary = prefix
    ? `${prefix} conflicts with existing constraints or dimensions.`
    : 'Cannot apply — conflicts with existing constraints or dimensions.';
  return { summary, detail: trimmed };
}

export const SKETCH_MODIFY_TOOL_HINTS: Readonly<Record<string, string>> = {
  trim: 'Click a segment to trim, or drag across up to 3 lines.',
  extend: 'Click near an open end to extend it to the next edge.',
  split: 'Click a line, arc, or circle to split it in two.',
};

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

/** Human-readable nullspace free-motion summary for an under-constrained sketch vertex. */
export function formatVertexFreedomLabel(v: GcsVertexFreedom): string {
  const name = `P${v.pointIndex + 1}`;
  if (v.freeDof === 2) return `${name} (2D free)`;
  if (v.freeDof === 1 && v.freeDirections.length > 0) {
    const [dx, dy] = v.freeDirections[0];
    if (Math.abs(dy) < 0.15) return `${name} (↔X)`;
    if (Math.abs(dx) < 0.15) return `${name} (↕Y)`;
    const deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
    return `${name} (${deg}°)`;
  }
  return `${name} (locked)`;
}

export function SketchSolverDiagnostics({
  rank,
  dof,
  rows,
  diagnostics,
  gcsDiagnostics,
}: {
  rank: number;
  dof: number;
  rows?: number;
  diagnostics?: SolveDiagnostics;
  gcsDiagnostics?: GcsSketchDiagnostics | null;
}) {
  const redundant = diagnostics?.redundantRows ?? (rows !== undefined ? Math.max(0, rows - rank) : 0);
  const stateLabel = redundant > 0
    ? `Redundant (+${redundant} eq)`
    : dof === 0
      ? 'Fully defined'
      : `Under-defined (${dof} DOF)`;
  const freeVertices = gcsDiagnostics
    ? gcsDiagnostics.vertexFreedoms.filter(v => v.status === 'under-constrained')
    : [];
  const freeVertexSummary = freeVertices.length > 0
    ? `${freeVertices.slice(0, 4).map(formatVertexFreedomLabel).join(', ')}${freeVertices.length > 4 ? ` +${freeVertices.length - 4}` : ''}`
    : 'All vertices locked';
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
    {gcsDiagnostics && <>
      <div className="kv" data-solver-field="gcs-nullspace">Nullspace DoF<b>{freeVertexSummary}</b></div>
      {gcsDiagnostics.minimalConflictingIds.length > 0 && (
        <div className="kv" data-solver-field="gcs-conflict-iis">
          Conflict IIS<b>{gcsDiagnostics.minimalConflictingIds.join(', ')}</b>
        </div>
      )}
      {gcsDiagnostics.singleRemovalFixes.length > 0 && (
        <div className="kv" data-solver-field="gcs-conflict-fixes">
          1-drop fixes<b>{gcsDiagnostics.singleRemovalFixes.join(', ')}</b>
        </div>
      )}
    </>}
  </details>;
}

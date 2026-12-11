import { useRef } from 'react';
import type { PcbRevisionBoardDiff, PcbRevisionDiffReport, PcbRevisionResolution } from '@barocss/cad-model/assembly';
import { fmt } from '@barocss/cad-model/doc';
import type { PcbRevisionCandidate } from '../app/controllers/usePcbRevisionController';

import { Button } from '@/components/ui/button';
interface Props {
  readonly candidate: PcbRevisionCandidate | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly resolution: PcbRevisionResolution;
  readonly diff: PcbRevisionDiffReport | null;
  readonly placedBusy: boolean;
  readonly onLoadManifest?: (file: File | null) => void;
  readonly onClear: () => void;
  readonly onSelectTarget?: (targetInstanceId: string) => void;
  readonly onConfirmOriginOffset?: (offsetMM: readonly [number, number, number]) => void;
  readonly onSetComponentIdentity?: (occurrencePath: string, refdes: string) => void;
  readonly onClearResolution?: () => void;
  readonly onApply?: () => void;
}

const r2 = (v: number) => fmt(Math.round(v * 100) / 100);
const r2Signed = (v: number) => `${v >= 0 ? '+' : ''}${r2(v)}`;

const REV_PILL_COMPARING = { text: 'COMPARING…', color: 'var(--muted)' } as const;
const REV_PILL_READY = { text: 'READY', color: 'var(--muted)' } as const;
const REV_PILL_BLOCKED = { text: 'AMBIGUOUS · 차단됨', color: '#f87171' } as const;
const REV_PILL_NO_CHANGES = { text: 'NO CHANGES', color: 'var(--muted)' } as const;
const REV_PILL_DIFF_READY = { text: 'DIFF READY', color: '#38bdf8' } as const;

function revStatusPill(
  busy: boolean,
  diff: PcbRevisionDiffReport | null,
): { readonly text: string; readonly color: string } {
  if (busy) return REV_PILL_COMPARING;
  if (!diff) return REV_PILL_READY;
  if (diff.blocked) return REV_PILL_BLOCKED;
  if (diff.status === 'no_changes') return REV_PILL_NO_CHANGES;
  return REV_PILL_DIFF_READY;
}

function BoardOutlineOverlay({ board }: { board: PcbRevisionBoardDiff }) {
  const { outlineOverlay, revABoundsMM: a, revBBoundsMM: b } = board;
  if (!outlineOverlay || !a || !b) return null;
  const x = Math.min(a.min[0], b.min[0]), y = Math.max(a.max[1], b.max[1]);
  const width = Math.max(a.max[0], b.max[0]) - x, height = y - Math.min(a.min[1], b.min[1]);
  const pad = Math.max(width, height) * 0.06;
  const from = '#fbbf24', to = '#38bdf8';
  return (
    <figure style={{ margin: 0 }} data-testid="pcb-rev-outline-overlay">
      <svg role="img" aria-label="Board outlines in aligned XY coordinates" width="100%" height="150"
        viewBox={`${x - pad} ${-y - pad} ${width + 2 * pad} ${height + 2 * pad}`}>
        <g transform="scale(1,-1)" fill="none" strokeWidth={2} strokeLinejoin="round">
          <polygon points={outlineOverlay.revB.join(' ')} stroke={to} vectorEffect="non-scaling-stroke" />
          <polygon points={outlineOverlay.revA.join(' ')} stroke={from} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
      <figcaption className="small">
        <span style={{ color: from }}>A · dashed</span>{' / '}<span style={{ color: to }}>B · solid</span>
      </figcaption>
    </figure>
  );
}

/** Stage 3 KiCad STEP board revision diff preview, ambiguity guard & non-destructive replace panel. */
export function PcbRevisionDiffSection({
  candidate,
  busy,
  error,
  resolution,
  diff,
  placedBusy,
  onClear,
  onLoadManifest,
  onSelectTarget,
  onConfirmOriginOffset,
  onSetComponentIdentity,
  onClearResolution,
  onApply,
}: Props) {
  const manifestInput = useRef<HTMLInputElement>(null);
  if (!candidate && !diff && !busy && !error) return null;

  const pill = revStatusPill(busy, diff);
  const changedHoles = diff?.holes.filter(h => h.kind !== 'unchanged') ?? [];
  const unchangedHoles = diff?.holes.filter(h => h.kind === 'unchanged') ?? [];
  const changedComps = diff?.components.filter(c => c.kind !== 'unchanged') ?? [];
  const unchangedComps = diff?.components.filter(c => c.kind === 'unchanged') ?? [];
  const hasResolutionOverrides = Boolean(
    resolution.targetInstanceId
    || resolution.originAlignmentOffsetMM
    || (resolution.componentIdentityMap && Object.keys(resolution.componentIdentityMap).length > 0),
  );

  return (
    <div
      data-testid="pcb-revision-section"
      style={{
        display: 'grid',
        gap: 6,
        marginTop: 4,
        paddingTop: 6,
        borderTop: '1px solid var(--border)',
      }}
    >
      <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span>BOARD REVISION (A → B)</span>
        <span
          className="pill"
          data-testid="pcb-rev-status"
          style={{ whiteSpace: 'nowrap', color: pill.color }}
        >
          {pill.text}
        </span>
      </div>

      {(candidate || diff) && (
        <div className="muted small" data-testid="pcb-rev-meta">
          {candidate ? <b>{candidate.fileName}</b> : null}
          {diff ? ` · Rev ${diff.revisionFrom} → ${diff.revisionTo}` : null}
          {diff?.targetInstanceId ? ` · Target: ${diff.targetInstanceId}` : null}
        </div>
      )}

      {candidate && onLoadManifest && (
        <div className="small">
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => manifestInput.current?.click()}>
            {candidate.candidateManifest ? 'Replace candidate manifest…' : 'Load candidate manifest…'}
          </Button>
          <input ref={manifestInput} hidden type="file" accept=".json,application/json"
            aria-label={`Load Rev ${candidate.revisionLabel} population manifest`} data-testid="pcb-rev-manifest-input"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onLoadManifest(file);
            }} />
          <div data-testid="pcb-rev-population">
            Rev {candidate.revisionLabel} · {candidate.candidateManifest?.specimen.id ?? 'Component completeness unknown'}
            {(candidate.candidateManifest || error) && (
              <Button type="button" variant="outline" size="xs" onClick={() => onLoadManifest(null)}>Clear</Button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="warn small" data-testid="pcb-rev-error" role="alert">
          {error}
        </div>
      )}

      {diff?.blocked && (
        <div
          data-testid="pcb-rev-ambiguity-alert"
          role="alert"
          style={{
            display: 'grid',
            gap: 6,
            padding: '6px 8px',
            borderRadius: 4,
            border: '1px solid rgba(248, 113, 113, 0.55)',
            background: 'rgba(248, 113, 113, 0.08)',
          }}
        >
          <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#f87171' }}>
            Ambiguous board/component identity detected — auto-apply is refused until resolved.
          </div>
          {diff.ambiguities.map((amb, idx) => (
            <div key={`${amb.code}-${idx}`} data-testid={`pcb-rev-ambiguity-${amb.code}`} style={{ display: 'grid', gap: 4 }}>
              <div style={{ fontSize: '0.75rem' }}>
                <b>[{amb.code}]</b> {amb.message}
              </div>
              {amb.detail && <div className="muted small">{amb.detail}</div>}

              {amb.code === 'target_pcb_ambiguous' && amb.candidateIds && onSelectTarget && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {amb.candidateIds.map(id => (
                    <Button
                      key={id}
                      type="button"
                      variant="outline" size="xs"
                      data-testid={`pcb-rev-select-target-${id}`}
                      onClick={() => onSelectTarget(id)}
                    >
                      Target {id}
                    </Button>
                  ))}
                </div>
              )}

              {amb.code === 'board_origin_mismatch' && amb.canResolveWithOriginOffset && amb.suggestedOffsetMM && onConfirmOriginOffset && (
                <div>
                  <Button
                    type="button"
                    variant="outline" size="xs"
                    data-testid="pcb-rev-confirm-origin-offset"
                    onClick={() => onConfirmOriginOffset(amb.suggestedOffsetMM!)}
                  >
                    Align origin [{r2Signed(amb.suggestedOffsetMM[0])}, {r2Signed(amb.suggestedOffsetMM[1])}, {r2Signed(amb.suggestedOffsetMM[2])} mm]
                  </Button>
                </div>
              )}

              {amb.canResolveWithComponentMap && amb.occurrencePaths && onSetComponentIdentity && (
                <div style={{ display: 'grid', gap: 3 }}>
                  {amb.occurrencePaths.map((path, pathIdx) => (
                    <label
                      key={path}
                      style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.72rem' }}
                    >
                      <span className="muted" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={path}>
                        {path}
                      </span>
                      <input
                        type="text"
                        placeholder="Refdes (e.g. U2)"
                        aria-label={`Assign refdes for ${path}`}
                        data-testid={`pcb-rev-map-input-${amb.code}-${pathIdx}`}
                        value={resolution.componentIdentityMap?.[path] ?? ''}
                        onChange={e => onSetComponentIdentity(path, e.target.value)}
                        style={{ width: 92 }}
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {hasResolutionOverrides && onClearResolution && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            type="button"
            variant="outline" size="xs"
            data-testid="pcb-rev-clear-resolution"
            onClick={onClearResolution}
          >
            Reset resolution
          </Button>
        </div>
      )}

      {diff && !diff.blocked && (
        <div style={{ display: 'grid', gap: 6 }} data-testid="pcb-rev-diff-summary">
          {diff.board && (
            <div className="muted small" data-testid="pcb-rev-origin-status">
              {diff.board.originAligned
                ? `Origin aligned (±${r2(diff.board.originTolMM)} mm)`
                : 'Origin aligned by explicit offset'}
              {diff.board.outlineChanged ? ' · Outline changed' : ' · Outline unchanged'}
              {resolution.originAlignmentOffsetMM
                ? ` · Offset [${resolution.originAlignmentOffsetMM.map(r2Signed).join(', ')}] mm`
                : ''}
            </div>
          )}

          {diff.board?.outlineOverlay && <BoardOutlineOverlay board={diff.board} />}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 4,
              fontSize: '0.74rem',
            }}
            data-testid="pcb-rev-counts"
          >
            <div>Holes moved: <b>{diff.summary.holesMoved}</b></div>
            <div>Connectors moved: <b>{diff.summary.connectorsMoved}</b></div>
            <div>Height changed: <b>{diff.summary.componentsHeightChanged}</b></div>
            <div>Unchanged: <b>{diff.summary.holesUnchanged + diff.summary.componentsUnchanged}</b></div>
          </div>

          {changedHoles.length > 0 && (
            <div style={{ display: 'grid', gap: 3 }} data-testid="pcb-rev-changed-holes">
              {changedHoles.map(h => (
                <div
                  key={h.id}
                  data-testid={`pcb-rev-hole-${h.id}`}
                  style={{ display: 'grid', gap: 1, fontSize: '0.75rem' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <b>{h.id} · MOVED HOLE</b>
                    <span style={{ color: '#f59e0b' }}>
                      {h.offsetMM !== undefined ? `Δ ${r2(h.offsetMM)} mm` : h.kind}
                    </span>
                  </div>
                  <div className="muted small">{h.reason}</div>
                </div>
              ))}
            </div>
          )}

          {changedComps.length > 0 && (
            <div style={{ display: 'grid', gap: 3 }} data-testid="pcb-rev-changed-comps">
              {changedComps.map(c => {
                const badge = c.isConnector
                  ? (c.kind === 'height_changed' ? 'CONNECTOR · HEIGHT' : 'CONNECTOR · MOVED')
                  : (c.kind === 'height_changed' ? 'COMPONENT · HEIGHT' : 'COMPONENT · MOVED');
                const delta = c.kind === 'height_changed'
                  ? `Z ${r2Signed(c.heightDeltaMM ?? 0)} mm`
                  : c.moveDistanceMM !== undefined
                    ? `Δ ${r2(c.moveDistanceMM)} mm`
                    : c.kind;
                return (
                  <div
                    key={c.refdes}
                    data-testid={`pcb-rev-comp-${c.refdes}`}
                    style={{ display: 'grid', gap: 1, fontSize: '0.75rem' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                      <b>{c.refdes} · {badge}</b>
                      <span style={{ color: c.isConnector ? '#38bdf8' : '#e879f9' }}>{delta}</span>
                    </div>
                    <div className="muted small">{c.reason}</div>
                  </div>
                );
              })}
            </div>
          )}

          {(unchangedHoles.length > 0 || unchangedComps.length > 0) && (
            <div className="muted small" data-testid="pcb-rev-unchanged">
              Unchanged:{' '}
              {[
                unchangedHoles.length ? `Holes (${unchangedHoles.map(h => h.id).join(', ')})` : '',
                unchangedComps.length ? `Parts (${unchangedComps.map(c => c.refdes).join(', ')})` : '',
              ].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
        {onApply && (
          <Button
            type="button"
            variant="default" size="sm" className="primary"
            data-testid="pcb-rev-apply"
            disabled={placedBusy || busy || Boolean(error) || !diff || diff.blocked || !diff.canApply}
            onClick={onApply}
          >
            Replace board
          </Button>
        )}
        <Button
          type="button"
          variant="outline" size="xs"
          data-testid="pcb-rev-cancel"
          disabled={busy}
          onClick={onClear}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

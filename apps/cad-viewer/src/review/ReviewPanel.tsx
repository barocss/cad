import { memo, useCallback, useMemo, useState } from 'react';
import {
  CadDrawing,
  type CadDrawingEdgeHit,
  type CadDrawingFaceHit,
  type CadDrawingItemHit,
} from '@barocss/cad-react/sdk';
import { Button } from '../components/ui/button';
import type { DrawingEntitySelection } from '../DrawingPreviewPanel';
import {
  buildStudioHandoffPayload,
  DEFAULT_STUDIO_URL,
  encodeStudioReviewFile,
  type ParameterPreviewResult,
  type ProposalGeometryDelta,
  type StudioHandoffPayload,
  type StudioProposalItem,
  type StudioRequirementItem,
  type StudioRequirementsSummary,
  type StudioReviewDocument,
} from './studioReview';

export type ReviewTab = 'proposals' | 'evidence' | 'parameters';

export interface ReviewPanelProps {
  readonly review: StudioReviewDocument;
  readonly selectedProposalId: string | null;
  readonly previewMode: 'before' | 'after';
  readonly proposalDelta: ProposalGeometryDelta | null;
  readonly proposalLoading?: boolean;
  readonly parameterOverrides: Readonly<Record<string, number>>;
  readonly parameterPreview: ParameterPreviewResult | null;
  readonly parameterLoading?: boolean;
  readonly studioBaseUrl?: string;
  readonly initialTab?: ReviewTab;
  readonly onSelectProposal?: (proposalId: string) => void;
  readonly onPreviewModeChange?: (mode: 'before' | 'after') => void;
  readonly onParameterChange?: (name: string, value: number) => void;
  readonly onResetParameters?: () => void;
  readonly onDrawingEntitySelect?: (selection: DrawingEntitySelection | null) => void;
  readonly onOpenInStudio?: (payload: StudioHandoffPayload) => void;
  readonly onDownloadBcad?: (bytes: Uint8Array, fileName: string) => void;
}

function formatSigned(value: number | null | undefined, unit = '', digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  const rounded = Number(value.toFixed(digits));
  return `${sign}${rounded}${unit ? ` ${unit}` : ''}`;
}

function formatNumber(value: number | null | undefined, unit = '', digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return `${rounded}${unit ? ` ${unit}` : ''}`;
}

function formatTimestamp(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export const ReviewPanel = memo(function ReviewPanel({
  review,
  selectedProposalId,
  previewMode,
  proposalDelta,
  proposalLoading = false,
  parameterOverrides,
  parameterPreview,
  parameterLoading = false,
  studioBaseUrl = DEFAULT_STUDIO_URL,
  initialTab = 'proposals',
  onSelectProposal,
  onPreviewModeChange,
  onParameterChange,
  onResetParameters,
  onDrawingEntitySelect,
  onOpenInStudio,
  onDownloadBcad,
}: ReviewPanelProps) {
  const [activeTab, setActiveTab] = useState<ReviewTab>(initialTab);
  const [show2DDiff, setShow2DDiff] = useState(true);
  const [diffHit, setDiffHit] = useState<DrawingEntitySelection | null>(null);

  const selectedProposal: StudioProposalItem | null = useMemo(
    () => review.proposals.find(p => p.id === selectedProposalId) ?? review.proposals[0] ?? null,
    [review.proposals, selectedProposalId],
  );

  const activeOverridesCount = Object.keys(parameterOverrides).length;

  const activeRequirements: readonly StudioRequirementItem[] = useMemo(() => {
    if (activeOverridesCount > 0 && parameterPreview) {
      return parameterPreview.requirements;
    }
    if (previewMode === 'after' && proposalDelta?.afterRequirements.length) {
      return proposalDelta.afterRequirements;
    }
    return review.requirements;
  }, [activeOverridesCount, parameterPreview, previewMode, proposalDelta, review.requirements]);

  const activeReqSummary: StudioRequirementsSummary = useMemo(() => {
    if (activeOverridesCount > 0 && parameterPreview) {
      return parameterPreview.requirementsSummary;
    }
    if (previewMode === 'after' && proposalDelta?.afterRequirementsSummary) {
      return proposalDelta.afterRequirementsSummary;
    }
    return review.requirementsSummary;
  }, [activeOverridesCount, parameterPreview, previewMode, proposalDelta, review.requirementsSummary]);

  const handoffPayload = useMemo(
    () =>
      buildStudioHandoffPayload({
        review,
        selectedProposalId: selectedProposal?.id ?? null,
        previewMode,
        parameterOverrides,
        studioBaseUrl,
      }),
    [review, selectedProposal, previewMode, parameterOverrides, studioBaseUrl],
  );

  const handleOpenInStudio = useCallback(() => {
    if (onOpenInStudio) {
      onOpenInStudio(handoffPayload);
      return;
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(handoffPayload.url, '_blank', 'noopener,noreferrer');
    }
  }, [handoffPayload, onOpenInStudio]);

  const handleDownloadBcad = useCallback(() => {
    const sourceDoc = activeOverridesCount > 0 && parameterPreview
      ? parameterPreview.doc
      : previewMode === 'after' && proposalDelta?.afterDoc
        ? proposalDelta.afterDoc
        : review.doc;
    const bytes = encodeStudioReviewFile(sourceDoc);
    if (onDownloadBcad) {
      onDownloadBcad(bytes, handoffPayload.fileName);
      return;
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = handoffPayload.fileName;
    link.click();
    URL.revokeObjectURL(url);
  }, [activeOverridesCount, parameterPreview, previewMode, proposalDelta, review.doc, onDownloadBcad, handoffPayload.fileName]);

  const handleDiffEdgeClick = useCallback((hit: CadDrawingEdgeHit) => {
    const sel: DrawingEntitySelection = {
      item: hit.item ?? null,
      face: hit.faces[0] ?? null,
      edge: hit.edge || null,
      ...(hit.edgeKind !== undefined ? { edgeKind: hit.edgeKind } : {}),
      ...(hit.visible !== undefined ? { visible: hit.visible } : {}),
      ...(hit.view !== undefined ? { view: hit.view } : {}),
      source: 'edge',
    };
    setDiffHit(sel);
    onDrawingEntitySelect?.(sel);
  }, [onDrawingEntitySelect]);

  const handleDiffFaceClick = useCallback((hit: CadDrawingFaceHit) => {
    if (hit.source !== 'fill') return;
    const sel: DrawingEntitySelection = {
      item: hit.item ?? null,
      face: hit.face || null,
      edge: null,
      ...(hit.view !== undefined ? { view: hit.view } : {}),
      source: 'face',
    };
    setDiffHit(sel);
    onDrawingEntitySelect?.(sel);
  }, [onDrawingEntitySelect]);

  const handleDiffItemClick = useCallback((hit: CadDrawingItemHit) => {
    if (hit.kind !== 'fill' || hit.faces.length > 0) return;
    const sel: DrawingEntitySelection = {
      item: hit.item || null,
      face: null,
      edge: null,
      ...(hit.view !== undefined ? { view: hit.view } : {}),
      source: 'item',
    };
    setDiffHit(sel);
    onDrawingEntitySelect?.(sel);
  }, [onDrawingEntitySelect]);

  const openCount = review.proposals.filter(p => p.status === 'open').length;
  const activeDiffItems = previewMode === 'after' && proposalDelta?.afterEvaluation
    ? proposalDelta.afterEvaluation.projectionItems
    : review.evaluation.projectionItems;

  return (
    <div className="review-panel" data-review-panel="active">
      <section className="inspector-section review-header-section" aria-label="Review provenance and Studio handoff">
        <div className="section-heading">
          <h3>BaroCSS Review</h3>
          <span className="review-digest-pill" title={`Document SHA-256: ${review.metadata.documentDigest}`}>
            {review.metadata.documentDigest.slice(0, 10)}
          </span>
        </div>
        <div className="review-meta-grid">
          <span>{review.metadata.featureCount} features</span>
          <span>{review.metadata.bodyCount} {review.metadata.bodyCount === 1 ? 'body' : 'bodies'}</span>
          <span>{review.metadata.units}</span>
          <span>schema v{review.metadata.schema}</span>
        </div>
        <div className="review-handoff-actions">
          <Button
            id="review-open-in-studio"
            className="button-primary flex-1"
            variant="default"
            size="sm"
            onClick={handleOpenInStudio}
            title={handoffPayload.url}
          >
            Open in Studio
          </Button>
          <Button
            id="review-download-bcad"
            variant="outline"
            size="sm"
            onClick={handleDownloadBcad}
            title={`Download ${handoffPayload.fileName}`}
          >
            .bcad
          </Button>
        </div>
      </section>

      <div className="review-tabs" role="tablist" aria-label="Review inspection tabs">
        <button
          id="review-tab-proposals"
          type="button"
          role="tab"
          aria-selected={activeTab === 'proposals'}
          className={`review-tab${activeTab === 'proposals' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('proposals')}
        >
          <span>Proposals</span>
          <span className="review-tab-count">{openCount > 0 ? `${openCount} open` : review.proposals.length}</span>
        </button>
        <button
          id="review-tab-evidence"
          type="button"
          role="tab"
          aria-selected={activeTab === 'evidence'}
          className={`review-tab${activeTab === 'evidence' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('evidence')}
        >
          <span>Evidence</span>
          <span className="review-tab-count">
            {activeReqSummary.pass}/{activeReqSummary.total}
          </span>
        </button>
        <button
          id="review-tab-parameters"
          type="button"
          role="tab"
          aria-selected={activeTab === 'parameters'}
          className={`review-tab${activeTab === 'parameters' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('parameters')}
        >
          <span>Quick-Fit</span>
          <span className="review-tab-count">
            {activeOverridesCount > 0 ? `${activeOverridesCount}*` : review.parameters.length}
          </span>
        </button>
      </div>

      {activeTab === 'proposals' && (
        <section className="inspector-section review-tab-panel" role="tabpanel" aria-labelledby="review-tab-proposals">
          {review.proposals.length === 0 ? (
            <p className="context-note">No proposals recorded in this Studio document.</p>
          ) : (
            <>
              <div className="proposal-list" role="list" aria-label="Proposals">
                {review.proposals.map(proposal => {
                  const isSelected = selectedProposal?.id === proposal.id;
                  return (
                    <button
                      key={proposal.id}
                      type="button"
                      role="listitem"
                      className={`proposal-card${isSelected ? ' is-selected' : ''}`}
                      data-proposal-id={proposal.id}
                      data-proposal-status={proposal.status}
                      aria-pressed={isSelected}
                      onClick={() => onSelectProposal?.(proposal.id)}
                    >
                      <div className="proposal-card-top">
                        <span className="proposal-id">{proposal.id}</span>
                        <span className={`review-badge status-${proposal.status}`}>{proposal.status}</span>
                        <span className={`review-badge risk-${proposal.risk.level}`}>{proposal.risk.level} risk</span>
                        {proposal.stale && <span className="review-badge badge-warn">stale</span>}
                      </div>
                      <strong className="proposal-title">{proposal.title}</strong>
                      <p className="proposal-summary">{proposal.summary}</p>
                      <div className="proposal-meta">
                        <span>{proposal.by.agent}{proposal.by.model ? ` (${proposal.by.model})` : ''}</span>
                        <span>{formatTimestamp(proposal.at)}</span>
                      </div>
                      {proposal.checks && (
                        <div className="proposal-checks-row">
                          <span>Pass {proposal.checks.before.pass}→{proposal.checks.after.pass}</span>
                          <span>Fail {proposal.checks.before.fail}→{proposal.checks.after.fail}</span>
                          {proposal.checks.newly_failing.length > 0 && (
                            <span className="delta-neg">+{proposal.checks.newly_failing.length} fail</span>
                          )}
                          {proposal.checks.newly_passing.length > 0 && (
                            <span className="delta-pos">+{proposal.checks.newly_passing.length} pass</span>
                          )}
                        </div>
                      )}
                      {proposal.decided && (
                        <div className="proposal-decided">
                          <span>Decided by <strong>{proposal.decided.by}</strong></span>
                          {proposal.decided.note && <p>{proposal.decided.note}</p>}
                          {proposal.decided.leftOut.length > 0 && (
                            <div className="left-out-tags">
                              <span>Left out:</span>
                              {proposal.decided.leftOut.map(item => (
                                <span key={item} className="review-badge badge-muted">{item}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedProposal && (
                <div className="proposal-inspector" data-selected-proposal={selectedProposal.id}>
                  <div className="section-heading">
                    <h4>{selectedProposal.id} Diff Inspector</h4>
                    <div className="preview-toggle-group" role="group" aria-label="Before and After preview mode">
                      <button
                        id="proposal-preview-before"
                        type="button"
                        className={`preview-toggle-btn${previewMode === 'before' ? ' is-active' : ''}`}
                        aria-pressed={previewMode === 'before'}
                        onClick={() => onPreviewModeChange?.('before')}
                      >
                        Before
                      </button>
                      <button
                        id="proposal-preview-after"
                        type="button"
                        className={`preview-toggle-btn${previewMode === 'after' ? ' is-active' : ''}`}
                        aria-pressed={previewMode === 'after'}
                        disabled={selectedProposal.status !== 'open' || Boolean(proposalDelta?.replayError)}
                        onClick={() => onPreviewModeChange?.('after')}
                      >
                        After
                      </button>
                    </div>
                  </div>

                  {selectedProposal.plan && (
                    <p className="proposal-plan">{selectedProposal.plan}</p>
                  )}

                  {proposalLoading && <p className="context-note">Computing Before / After geometry diff…</p>}

                  {proposalDelta?.replayError && (
                    <p className="context-note review-note-warn" role="status">{proposalDelta.replayError}</p>
                  )}

                  {proposalDelta && !proposalDelta.replayError && (
                    <dl className="delta-metrics" data-proposal-delta="ready">
                      <dt>Volume</dt>
                      <dd>
                        {formatNumber(proposalDelta.volumeBeforeMM3, 'mm³', 1)} → {formatNumber(proposalDelta.volumeAfterMM3, 'mm³', 1)}
                        {' '}
                        <span className={proposalDelta.volumeDeltaMM3 && proposalDelta.volumeDeltaMM3 !== 0 ? 'delta-accent' : ''}>
                          ({formatSigned(proposalDelta.volumeDeltaMM3, 'mm³', 1)}
                          {proposalDelta.volumeDeltaPercent !== null ? `, ${formatSigned(proposalDelta.volumeDeltaPercent, '%', 1)}` : ''})
                        </span>
                      </dd>
                      <dt>Mass (Al)</dt>
                      <dd>
                        {formatNumber(proposalDelta.massBeforeG, 'g', 2)} → {formatNumber(proposalDelta.massAfterG, 'g', 2)}
                        {' '}({formatSigned(proposalDelta.massDeltaG, 'g', 2)})
                      </dd>
                      {proposalDelta.bboxSizeDelta && (
                        <>
                          <dt>BBox Δ</dt>
                          <dd>
                            ΔX {formatSigned(proposalDelta.bboxSizeDelta[0], 'mm', 2)} · ΔY {formatSigned(proposalDelta.bboxSizeDelta[1], 'mm', 2)} · ΔZ {formatSigned(proposalDelta.bboxSizeDelta[2], 'mm', 2)}
                          </dd>
                        </>
                      )}
                      {proposalDelta.featureDiff?.summaryLine && (
                        <>
                          <dt>Tree diff</dt>
                          <dd>{proposalDelta.featureDiff.summaryLine}</dd>
                        </>
                      )}
                    </dl>
                  )}

                  {selectedProposal.ops.length > 0 && (
                    <div className="proposal-ops">
                      <span className="field-label">Operations ({selectedProposal.ops.length})</span>
                      <ul>
                        {selectedProposal.ops.map(op => (
                          <li key={op.index}>
                            <code>{op.label}</code>
                            {op.detail && <span> — {op.detail}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeDiffItems.length > 0 && (
                    <div className="proposal-2d-diff">
                      <div className="section-heading">
                        <span className="field-label">2D Projection ({previewMode === 'after' ? 'After' : 'Before'})</span>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setShow2DDiff(v => !v)}
                        >
                          {show2DDiff ? 'Hide' : 'Show'}
                        </button>
                      </div>
                      {show2DDiff && (
                        <div className="drawing-preview-frame" data-interactive-drawing="true" data-proposal-2d={previewMode}>
                          <CadDrawing
                            items={activeDiffItems}
                            view="iso"
                            hiddenLines={true}
                            semanticMetadata={true}
                            width={300}
                            height={210}
                            padding={16}
                            title={`${selectedProposal.id} ${previewMode} 2D preview`}
                            onEdgeClick={handleDiffEdgeClick}
                            onFaceClick={handleDiffFaceClick}
                            onItemClick={handleDiffItemClick}
                          />
                        </div>
                      )}
                      {diffHit && (
                        <div className="drawing-hit-hover" data-diff-drawing-hit="selected">
                          Picked: <strong>{diffHit.item ?? diffHit.face ?? diffHit.edge}</strong>
                          {diffHit.face ? ` · face ${diffHit.face}` : ''}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}

      {activeTab === 'evidence' && (
        <section className="inspector-section review-tab-panel" role="tabpanel" aria-labelledby="review-tab-evidence">
          <div className="evidence-summary-bar" data-evidence-summary="true">
            <span className="evidence-stat stat-pass">Pass {activeReqSummary.pass}</span>
            <span className="evidence-stat stat-fail">Fail {activeReqSummary.fail}</span>
            <span className="evidence-stat stat-unknown">Unknown {activeReqSummary.unknown}</span>
            {activeReqSummary.hardFailing > 0 && (
              <span className="evidence-stat stat-hard-fail">Hard fail {activeReqSummary.hardFailing}</span>
            )}
          </div>
          <p className="evidence-provenance">
            Evidence rev <code>{activeReqSummary.evidenceRevision.slice(0, 14)}</code>
            {activeOverridesCount > 0 && ' · Quick-Fit preview'}
            {activeOverridesCount === 0 && previewMode === 'after' && proposalDelta?.afterDoc && ` · ${selectedProposal?.id} After`}
          </p>

          <div className="evidence-block">
            <h4>Requirements ({activeRequirements.length})</h4>
            {activeRequirements.length === 0 ? (
              <p className="context-note">No executable requirements attached to this document.</p>
            ) : (
              <div className="requirement-list" role="list">
                {activeRequirements.map(req => (
                  <div
                    key={req.id}
                    role="listitem"
                    className={`requirement-card status-${req.status}`}
                    data-requirement-id={req.id}
                    data-requirement-status={req.status}
                  >
                    <div className="requirement-top">
                      <span className="requirement-id">{req.id}</span>
                      <span className={`review-badge ${req.hard ? 'badge-hard' : 'badge-soft'}`}>
                        {req.hard ? 'Hard' : 'Soft'}
                      </span>
                      {req.basis && <span className="review-badge badge-muted">{req.basis}</span>}
                      <span className={`review-badge status-${req.status}`}>{req.status}</span>
                    </div>
                    <p className="requirement-source">“{req.source}”</p>
                    <dl className="requirement-metrics">
                      <dt>Check</dt>
                      <dd><code>{req.queryFn}</code> ({req.expected})</dd>
                      <dt>Measured</dt>
                      <dd>{req.measured !== undefined ? String(req.measured) : '—'}{req.delta !== undefined ? ` (Δ ${req.delta})` : ''}</dd>
                      {req.why && (
                        <>
                          <dt>Reason</dt>
                          <dd>{req.why}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                ))}
              </div>
            )}
          </div>

          {review.savedApprovalEvidence && (
            <div className="evidence-block saved-approval-card" data-saved-approval="true">
              <h4>Saved Approval Evidence</h4>
              <dl className="requirement-metrics">
                <dt>Proposal</dt>
                <dd>{review.savedApprovalEvidence.proposal || '—'} ({review.savedApprovalEvidence.part})</dd>
                {(review.savedApprovalEvidence.fromVersion || review.savedApprovalEvidence.toVersion) && (
                  <>
                    <dt>Versions</dt>
                    <dd>{review.savedApprovalEvidence.fromVersion ?? '—'} → {review.savedApprovalEvidence.toVersion ?? '—'}</dd>
                  </>
                )}
                <dt>Recoveries</dt>
                <dd>
                  {review.savedApprovalEvidence.recoveriesCount}
                  {review.savedApprovalEvidence.recoveredIds.length > 0
                    ? ` (${review.savedApprovalEvidence.recoveredIds.join(', ')})`
                    : ''}
                </dd>
                <dt>Changed</dt>
                <dd>{review.savedApprovalEvidence.changedCount}</dd>
                {review.savedApprovalEvidence.followUpStatus && (
                  <>
                    <dt>Follow-up</dt>
                    <dd>{review.savedApprovalEvidence.followUpStatus}</dd>
                  </>
                )}
              </dl>
            </div>
          )}

          <div className="evidence-block">
            <h4>Decision & Approval History ({review.history.length})</h4>
            {review.history.length === 0 ? (
              <p className="context-note">No design history recorded in this document.</p>
            ) : (
              <ol className="history-timeline">
                {review.history.map(entry => (
                  <li key={entry.id} className={`history-entry kind-${entry.kind}`} data-history-id={entry.id}>
                    <div className="history-top">
                      <span className={`review-badge history-kind-${entry.kind}`}>{entry.kind}</span>
                      {entry.proposal && <span className="proposal-id">{entry.proposal}</span>}
                      <span className="history-time">{formatTimestamp(entry.at)}</span>
                    </div>
                    {entry.summary && <p className="history-summary">{entry.summary}</p>}
                    <div className="history-provenance">
                      <span>{entry.by.agent}{entry.by.model ? ` · ${entry.by.model}` : ''}</span>
                      {entry.modelHash && <code>#{entry.modelHash.slice(0, 10)}</code>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      )}

      {activeTab === 'parameters' && (
        <section className="inspector-section review-tab-panel" role="tabpanel" aria-labelledby="review-tab-parameters">
          <div className="section-heading">
            <h4>Quick-Fit Parameter Preview</h4>
            <Button
              id="review-reset-parameters"
              variant="ghost"
              size="sm"
              className="text-button h-auto"
              disabled={activeOverridesCount === 0}
              onClick={() => onResetParameters?.()}
            >
              Reset to baseline
            </Button>
          </div>
          <p className="context-note">
            Read-only configurator: preview live geometry & spec impacts without modifying the saved file.
          </p>

          {review.parameters.length === 0 ? (
            <p className="context-note">This document defines no numeric parameters.</p>
          ) : (
            <div className="parameter-controls">
              {review.parameters.map(param => {
                const current = parameterOverrides[param.name] ?? param.baselineValue;
                const modified = current !== param.baselineValue;
                return (
                  <div
                    key={param.name}
                    className={`parameter-row${modified ? ' is-modified' : ''}`}
                    data-parameter-name={param.name}
                  >
                    <div className="parameter-header">
                      <label htmlFor={`param-input-${param.name}`}>{param.name}</label>
                      <span className="parameter-baseline">
                        base {param.baselineValue} mm
                        {modified ? ` (${formatSigned(current - param.baselineValue, 'mm', 2)})` : ''}
                      </span>
                    </div>
                    <div className="parameter-inputs">
                      <input
                        id={`param-slider-${param.name}`}
                        type="range"
                        aria-label={`${param.name} slider`}
                        min={param.min}
                        max={param.max}
                        step={param.step}
                        value={current}
                        onChange={event => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next)) onParameterChange?.(param.name, next);
                        }}
                      />
                      <input
                        id={`param-input-${param.name}`}
                        type="number"
                        aria-label={`${param.name} value`}
                        min={param.min}
                        max={param.max}
                        step={param.step}
                        value={current}
                        onChange={event => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next)) onParameterChange?.(param.name, next);
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {parameterLoading && <p className="context-note">Re-evaluating preview geometry…</p>}

          {activeOverridesCount > 0 && parameterPreview && (
            <dl className="delta-metrics" data-parameter-delta="ready">
              <dt>Volume Δ</dt>
              <dd>
                {formatSigned(parameterPreview.volumeDeltaMM3, 'mm³', 1)}
                {parameterPreview.volumeDeltaPercent !== null
                  ? ` (${formatSigned(parameterPreview.volumeDeltaPercent, '%', 1)})`
                  : ''}
              </dd>
              <dt>Mass Δ</dt>
              <dd>{formatSigned(parameterPreview.massDeltaG, 'g', 2)}</dd>
              {parameterPreview.bboxSizeDelta && (
                <>
                  <dt>BBox Δ</dt>
                  <dd>
                    ΔX {formatSigned(parameterPreview.bboxSizeDelta[0], 'mm', 2)} · ΔY {formatSigned(parameterPreview.bboxSizeDelta[1], 'mm', 2)} · ΔZ {formatSigned(parameterPreview.bboxSizeDelta[2], 'mm', 2)}
                  </dd>
                </>
              )}
              <dt>Specs</dt>
              <dd>
                {parameterPreview.requirementsSummary.pass} pass · {parameterPreview.requirementsSummary.fail} fail
              </dd>
            </dl>
          )}
        </section>
      )}
    </div>
  );
});

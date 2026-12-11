import { useMemo, useRef, type ChangeEvent } from 'react';
import {
  checkPcbEnclosureFit,
  hasImportedStepAssembly,
  parsePcbEnclosureFitSpec,
  parsePcbStepManifest,
  verifyPcbStepAssemblyForManifest,
  type PcbComponentVerificationStatus,
  type PcbEnclosureFitReport,
  type PcbEnclosureFitSpec,
  type PcbFitCheckStatus,
  type PcbFitValidityStatus,
  type PcbRevisionDiffReport,
  type PcbRevisionResolution,
  type PcbStepBoundsMM,
  type PcbStepManifest,
  type PcbStepVerificationReport,
} from '@barocss/cad-model/assembly';
import { fmt, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { PcbRevisionCandidate } from '../app/controllers/usePcbRevisionController';
import type { StudioNotice } from '../app/studioNotice';
import { PcbRevisionDiffSection } from './PcbRevisionDiffSection';

import { Button } from '@/components/ui/button';
interface Props {
  doc: StudioDoc;
  rootBodies: readonly BodyResult[];
  instanceBodies: ReadonlyMap<string, { readonly bodies: readonly BodyResult[] }>;
  placedBusy?: boolean;
  manifest: PcbStepManifest | null;
  onManifestChange(next: PcbStepManifest | null): void;
  fitSpec?: PcbEnclosureFitSpec | null;
  onFitSpecChange?(next: PcbEnclosureFitSpec | null): void;
  fitReport?: PcbEnclosureFitReport | null;
  fitValidity?: PcbFitValidityStatus | null;
  onRerunFitCheck?: () => void;
  fitOverlayEnabled?: boolean;
  onFitOverlayToggle?(enabled: boolean): void;
  revisionCandidate?: PcbRevisionCandidate | null;
  revisionBusy?: boolean;
  revisionError?: string | null;
  revisionResolution?: PcbRevisionResolution;
  revisionDiff?: PcbRevisionDiffReport | null;
  onLoadRevisionManifest?: (file: File | null) => void;
  onLoadRevisionFile?: (file: File) => void | Promise<void>;
  onClearRevision?: () => void;
  onSelectRevisionTarget?: (targetInstanceId: string) => void;
  onConfirmRevisionOriginOffset?: (offsetMM: readonly [number, number, number]) => void;
  onSetRevisionComponentIdentity?: (occurrencePath: string, refdes: string) => void;
  onClearRevisionResolution?: () => void;
  onApplyRevision?: () => void;
  onSelectInstance?(id: string): void;
  onNotice(notice: StudioNotice): void;
}

const r2 = (v: number) => fmt(Math.round(v * 100) / 100);
const r2Signed = (v: number) => `${v >= 0 ? '+' : ''}${r2(v)}`;
const formatBounds = (b: PcbStepBoundsMM) =>
  `X ${r2(b.min[0])}..${r2(b.max[0])} · Y ${r2(b.min[1])}..${r2(b.max[1])} · Z ${r2(b.min[2])}..${r2(b.max[2])} mm`;

function fitStatusColor(status: PcbFitCheckStatus): string {
  switch (status) {
    case 'pass': return 'var(--accent, #5fa8ff)';
    case 'fail': return 'var(--warn, #f08a3c)';
    case 'untested': return 'var(--muted, #8e9299)';
  }
}

function fitStatusWord(status: PcbFitCheckStatus): string {
  switch (status) {
    case 'pass': return 'PASS';
    case 'fail': return 'FAIL';
    case 'untested': return 'UNTESTED · 미검사';
  }
}

function componentStatusLabel(status: PcbComponentVerificationStatus): string {
  switch (status) {
    case 'matched': return 'Matched';
    case 'mismatch': return 'Mismatch';
    case 'missing_step_model': return 'Missing STEP model';
    case 'dnp_omitted': return 'DNP (unpopulated)';
    case 'dnp_unexpectedly_present': return 'DNP present';
  }
}

function componentStatusColor(status: PcbComponentVerificationStatus): string {
  switch (status) {
    case 'matched': return 'var(--accent, #5fa8ff)';
    case 'dnp_omitted': return 'var(--muted, #8e9299)';
    case 'missing_step_model':
    case 'mismatch':
    case 'dnp_unexpectedly_present':
      return 'var(--warn, #f08a3c)';
  }
}

/**
 * Inspector card for STEP assembly / KiCad reference PCB verification (#757)
 * and read-only PCB–Enclosure mechanical fit inspection (#758).
 */
export function StepAssemblyCheckPanel({
  doc,
  rootBodies,
  instanceBodies,
  placedBusy = false,
  manifest,
  onManifestChange,
  fitSpec = null,
  onFitSpecChange,
  fitReport: externalFitReport = null,
  fitValidity = null,
  onRerunFitCheck,
  fitOverlayEnabled = true,
  onFitOverlayToggle,
  revisionCandidate = null,
  revisionBusy = false,
  revisionError = null,
  revisionResolution = {},
  revisionDiff = null,
  onLoadRevisionFile,
  onLoadRevisionManifest,
  onClearRevision,
  onSelectRevisionTarget,
  onConfirmRevisionOriginOffset,
  onSetRevisionComponentIdentity,
  onClearRevisionResolution,
  onApplyRevision,
  onSelectInstance,
  onNotice,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const fitFileInput = useRef<HTMLInputElement>(null);
  const revFileInput = useRef<HTMLInputElement>(null);
  const visible = hasImportedStepAssembly(doc)
    || manifest !== null
    || fitSpec !== null
    || revisionCandidate !== null
    || revisionDiff !== null
    || revisionBusy
    || revisionError !== null;
  const isFitStale = Boolean(fitValidity?.stale);

  const flatBodies = useMemo(() => {
    const map = new Map<string, readonly BodyResult[]>();
    for (const [id, entry] of instanceBodies) map.set(id, entry.bodies);
    return map;
  }, [instanceBodies]);

  const report: PcbStepVerificationReport | null = useMemo(() => {
    if (!visible) return null;
    return verifyPcbStepAssemblyForManifest(doc, { rootBodies, instanceBodies: flatBodies }, manifest);
  }, [visible, doc, rootBodies, flatBodies, manifest]);

  const fitReport: PcbEnclosureFitReport | null = useMemo(() => {
    if (isFitStale) return null;
    if (externalFitReport) return externalFitReport;
    if (!fitSpec || placedBusy) return null;
    return checkPcbEnclosureFit(doc, { rootBodies, instanceBodies: flatBodies }, fitSpec, manifest);
  }, [isFitStale, externalFitReport, fitSpec, placedBusy, doc, rootBodies, flatBodies, manifest]);

  if (!visible || !report) return null;

  const handleLoadManifest = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parsePcbStepManifest(text);
      onManifestChange(parsed);
      onNotice({
        title: 'PCB STEP manifest loaded',
        hint: `${parsed.specimen.name} · ${parsed.board.mountingHoles.length} mounting holes · ${parsed.components.length} components`,
        detail: '',
      });
    } catch (err) {
      onNotice({
        title: 'Could not read PCB STEP manifest',
        hint: err instanceof Error ? err.message : String(err),
        detail: '',
      });
    }
  };

  const handleLoadFitSpec = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onFitSpecChange) return;
    try {
      const text = await file.text();
      const parsed = parsePcbEnclosureFitSpec(text);
      onFitSpecChange(parsed);
      onNotice({
        title: 'Enclosure fit spec loaded',
        hint: `${parsed.specimen.name} · ${parsed.mountingHoles.length} mounting holes · ${parsed.connectorPorts.length} port check(s)`,
        detail: '',
      });
    } catch (err) {
      onNotice({
        title: 'Could not read enclosure fit spec',
        hint: err instanceof Error ? err.message : String(err),
        detail: '',
      });
    }
  };

  const pillText = placedBusy
    ? 'CHECKING…'
    : report.completenessStatus === 'verified'
      ? 'VERIFIED'
      : report.completenessStatus === 'incomplete'
        ? (report.summary.missingStepModels > 0
            ? `INCOMPLETE · ${report.summary.missingStepModels} MISSING MODEL`
            : 'INCOMPLETE')
        : 'UNKNOWN · 미확인';

  return (
    <section
      className="card"
      data-testid="step-assembly-check-panel"
      aria-label="STEP assembly verification"
      style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0, gap: 8 }}
    >
      <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span>STEP ASSEMBLY CHECK</span>
        <span
          className="pill"
          data-testid="pcb-step-status"
          style={{
            whiteSpace: 'nowrap',
            ...(report.completenessStatus === 'verified' ? { color: 'var(--accent, #5fa8ff)' } : {}),
            ...(report.completenessStatus === 'incomplete' ? { color: 'var(--warn, #f08a3c)' } : {}),
          }}
        >
          {pillText}
        </span>
      </div>

      <div className="kv"><span>Units</span><b>{report.units}{report.unitsOk ? '' : ' (mismatch)'}</b></div>
      <div className="kv"><span>Instances</span><b>{report.occurrenceCount}</b></div>
      {report.assemblyBoundsMM && (
        <div className="kv"><span>World bounds</span><b>{formatBounds(report.assemblyBoundsMM)}</b></div>
      )}
      {report.totalVolumeMM3 !== null && (
        <div className="kv"><span>Total volume</span><b>{r2(report.totalVolumeMM3)} mm³</b></div>
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button
          type="button"
          variant="outline" size="xs"
          data-testid="pcb-step-load-manifest"
          onClick={() => fileInput.current?.click()}
        >
          {manifest ? 'Replace manifest…' : 'Load manifest…'}
        </Button>
        {manifest && (
          <Button
            type="button"
            variant="outline" size="xs"
            data-testid="pcb-step-clear-manifest"
            onClick={() => onManifestChange(null)}
          >
            Clear manifest
          </Button>
        )}
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          aria-label="Load PCB STEP manifest"
          data-testid="pcb-step-manifest-input"
          hidden
          onChange={e => { void handleLoadManifest(e); }}
        />
        {onFitSpecChange && (
          <>
            <Button
              type="button"
              variant="outline" size="xs"
              data-testid="pcb-fit-load-spec"
              onClick={() => fitFileInput.current?.click()}
            >
              {fitSpec ? 'Replace fit spec…' : 'Load fit spec…'}
            </Button>
            {fitSpec && (
              <Button
                type="button"
                variant="outline" size="xs"
                data-testid="pcb-fit-clear-spec"
                onClick={() => onFitSpecChange(null)}
              >
                Clear fit spec
              </Button>
            )}
            <input
              ref={fitFileInput}
              type="file"
              accept=".json,application/json"
              aria-label="Load PCB enclosure fit spec"
              data-testid="pcb-fit-spec-input"
              hidden
              onChange={e => { void handleLoadFitSpec(e); }}
            />
          </>
        )}
        {onLoadRevisionFile && (
          <>
            <Button
              type="button"
              variant="outline" size="xs"
              data-testid="pcb-rev-load"
              disabled={revisionBusy}
              onClick={() => revFileInput.current?.click()}
            >
              {revisionBusy ? 'Comparing…' : revisionCandidate ? 'Load other rev…' : 'Compare revision…'}
            </Button>
            <input
              ref={revFileInput}
              type="file"
              accept=".step,.stp,.bcad"
              aria-label="Load PCB revision B file"
              data-testid="pcb-rev-file-input"
              hidden
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void onLoadRevisionFile(file);
              }}
            />
          </>
        )}
      </div>

      {onClearRevision && (
        <PcbRevisionDiffSection
          candidate={revisionCandidate}
          busy={revisionBusy}
          error={revisionError}
          resolution={revisionResolution}
          diff={revisionDiff}
          placedBusy={placedBusy}
          onLoadManifest={onLoadRevisionManifest}
          onClear={onClearRevision}
          onSelectTarget={onSelectRevisionTarget}
          onConfirmOriginOffset={onConfirmRevisionOriginOffset}
          onSetComponentIdentity={onSetRevisionComponentIdentity}
          onClearResolution={onClearRevisionResolution}
          onApply={onApplyRevision}
        />
      )}

      {!report.manifestApplied && (
        <div className="muted small" data-testid="pcb-step-unknown-note" role="status">
          Unrepresented / DNP component status is <b>Unknown (미확인)</b>: STEP does not record omitted DNP parts or missing component 3D models. Load a manifest to verify board holes and components.
        </div>
      )}

      {!report.manifestApplied && report.occurrences.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4 }} data-testid="pcb-step-occurrence-list">
          <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>Identified Occurrences</div>
          {report.occurrences.map(occ => (
            <button
              key={occ.path}
              type="button"
              className="ol"
              style={{ textAlign: 'left', display: 'grid', gap: 2, height: 'auto', minHeight: 26, padding: '4px 6px' }}
              onClick={() => onSelectInstance?.(occ.path)}
            >
              <span><b>{occ.name}</b>{occ.partSource && occ.partSource !== occ.name ? ` · ${occ.partSource}` : ''}</span>
              {occ.worldBoundsMM && (
                <span className="muted small">{formatBounds(occ.worldBoundsMM)}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {report.manifestApplied && report.specimen && report.boardCheck && (
        <>
          <div className="muted small" data-testid="pcb-step-export-pin">
            {report.specimen.kicadVersion ?? 'KiCad STEP'} · variant: {report.specimen.exportSettings.variant} · origin: {report.specimen.exportSettings.origin} · DNP: {report.specimen.exportSettings.dnpFilter} · subst: {report.specimen.exportSettings.substModels}
          </div>

          <div className="kv">
            <span>Board</span>
            <b style={{ color: report.boardCheck.ok ? 'var(--accent, #5fa8ff)' : 'var(--warn, #f08a3c)' }}>
              {report.boardCheck.identifiedName ?? 'Missing'}
              {report.boardCheck.actualSizeMM ? ` · ${report.boardCheck.actualSizeMM.map(r2).join(' × ')} mm` : ''}
            </b>
          </div>

          <div className="kv">
            <span>Mounting holes</span>
            <b style={{ color: report.summary.holesMatched === report.summary.holesExpected ? 'var(--accent, #5fa8ff)' : 'var(--warn, #f08a3c)' }}>
              {report.summary.holesMatched}/{report.summary.holesExpected} verified
            </b>
          </div>

          <div className="kv">
            <span>Axis / side flip</span>
            <b style={{ color: report.boardCheck.flipDiagnostics.anyFlipDetected ? 'var(--warn, #f08a3c)' : 'var(--accent, #5fa8ff)' }}>
              {report.boardCheck.flipDiagnostics.anyFlipDetected
                ? [
                    report.boardCheck.flipDiagnostics.xFlipDetected && 'X-flip',
                    report.boardCheck.flipDiagnostics.yFlipDetected && 'Y-flip',
                    report.boardCheck.flipDiagnostics.rot180Detected && '180°-rot',
                    report.boardCheck.flipDiagnostics.zFlipDetected && 'Z-flip',
                  ].filter(Boolean).join(', ')
                : 'None detected'}
            </b>
          </div>

          {report.boardCheck.issues.map((issue, idx) => (
            <div key={idx} className="hint" style={{ color: 'var(--warn, #f08a3c)' }} role="alert">{issue}</div>
          ))}

          {report.sharedDefinitionGroups && report.sharedDefinitionGroups.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2 }} data-testid="pcb-step-shared-defs">
              <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>Shared Definitions</div>
              {report.sharedDefinitionGroups.map(g => (
                <div key={g.productId} className="kv small">
                  <span>{g.productId} ({g.refdesList.join(', ')})</span>
                  <b style={{ color: g.definitionSharedInDoc && g.distinctWorldBoundsVerified ? 'var(--accent, #5fa8ff)' : 'var(--warn, #f08a3c)' }}>
                    {g.definitionSharedInDoc ? 'Shared' : 'Cloned'} · {g.distinctWorldBoundsVerified ? 'Poses OK' : 'Pose mismatch'}
                  </b>
                </div>
              ))}
            </div>
          )}

          {report.components && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4 }} data-testid="pcb-step-component-list">
              <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
                Components ({report.summary.matched}/{report.summary.populatedExpected} populated · {report.summary.dnpOmitted} DNP · {report.summary.missingStepModels} missing STEP)
              </div>
              {report.components.map(c => (
                <div
                  key={c.refdes}
                  data-testid={`pcb-comp-${c.refdes}`}
                  style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border, rgba(128,128,128,0.22))' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    {c.occurrencePath && onSelectInstance ? (
                      <button
                        type="button"
                        className="ol"
                        style={{ padding: 0, width: 'auto', height: 'auto', textAlign: 'left', flex: '1 1 auto', minWidth: 0 }}
                        onClick={() => onSelectInstance(c.occurrencePath!)}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <b>{c.refdes}</b>{c.role ? ` · ${c.role}` : ''}
                        </span>
                      </button>
                    ) : (
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <b>{c.refdes}</b>{c.role ? ` · ${c.role}` : ''}
                      </span>
                    )}
                    <span style={{ color: componentStatusColor(c.status), fontSize: 11, fontWeight: 600, flexShrink: 0, whiteSpace: 'nowrap' }}>
                      {componentStatusLabel(c.status)}
                    </span>
                  </div>
                  {c.actualWorldBoundsMM ? (
                    <div className="muted small">{formatBounds(c.actualWorldBoundsMM)}</div>
                  ) : (
                    <div className="muted small">{c.reason}</div>
                  )}
                  {c.issues.length > 0 && c.actualWorldBoundsMM && (
                    <div className="small" style={{ color: 'var(--warn, #f08a3c)' }}>{c.issues.join('; ')}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {fitSpec && (fitReport || isFitStale) && (
        <div
          data-testid="pcb-enclosure-fit-section"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr)',
            gap: 6,
            paddingTop: 8,
            marginTop: 4,
            borderTop: '1px solid var(--border, rgba(128,128,128,0.25))',
          }}
        >
          <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span>ENCLOSURE FIT CHECK</span>
            <span
              className="pill"
              data-testid="pcb-fit-status"
              style={{
                whiteSpace: 'nowrap',
                color: isFitStale ? '#f59e0b' : fitReport ? fitStatusColor(fitReport.fitStatus) : 'var(--muted)',
              }}
            >
              {placedBusy ? 'CHECKING…' : isFitStale ? 'STALE · 미재검사' : fitReport!.fitLabel}
            </span>
          </div>
          {fitReport && (
            <div className="muted small" data-testid="pcb-fit-population">
              {fitReport.populationRevision ? `Rev ${fitReport.populationRevision} · ` : ''}
              {fitReport.populationManifestId ? `Population manifest: ${fitReport.populationManifestId}` : 'Component completeness unknown'}
              {fitReport.missingManifestComponents.length > 0 && ` · Missing: ${fitReport.missingManifestComponents.join(', ')}`}
            </div>
          )}
          {isFitStale ? (
            <div
              data-testid="pcb-fit-stale-banner"
              role="alert"
              style={{
                display: 'grid',
                gap: 6,
                padding: '6px 8px',
                borderRadius: 4,
                border: '1px solid rgba(245, 158, 11, 0.55)',
                background: 'rgba(245, 158, 11, 0.10)',
              }}
            >
              <div style={{ fontSize: '0.76rem', color: '#f59e0b', fontWeight: 600 }}>
                Prior enclosure fit result invalidated ({fitValidity?.stale && fitValidity.previousFitLabel ? `previously ${fitValidity.previousFitLabel}` : 'board updated'}).
              </div>
              <div className="muted small">
                {fitValidity?.stale ? fitValidity.reason : 'Re-run Stage 2 fit inspection to inspect the updated board.'}
              </div>
              {onRerunFitCheck && (
                <div>
                  <Button
                    type="button"
                    variant="default" size="sm" className="primary"
                    data-testid="pcb-fit-rerun"
                    disabled={placedBusy}
                    onClick={onRerunFitCheck}
                  >
                    {placedBusy ? 'Evaluating board…' : 'Re-run fit check'}
                  </Button>
                </div>
              )}
            </div>
          ) : fitReport ? (
            <>

          <div className="muted small" data-testid="pcb-fit-scope-audit">
            Read-only · {fitReport.scopeAudit.rootBodyCount} base + {fitReport.scopeAudit.placedInstanceCount} placed ({fitReport.scopeAudit.resolvedOccurrenceCount} occurrences) · existing Interference covers base only
          </div>

          {onFitOverlayToggle && (
            <label className="kv small">
              <span>3D fit overlay</span>
              <input
                type="checkbox"
                data-testid="pcb-fit-overlay-toggle"
                checked={fitOverlayEnabled}
                onChange={e => onFitOverlayToggle(e.target.checked)}
              />
            </label>
          )}

          <div className="kv" data-testid="pcb-fit-datum">
            <span>Datum seating</span>
            <b style={{ color: fitStatusColor(fitReport.datumCheck.status) }}>
              {fitReport.datumCheck.seatingGapMM !== undefined
                ? `Z ${r2(fitReport.datumCheck.boardBottomZMM!)} mm (${r2Signed(fitReport.datumCheck.seatingGapMM)} mm)`
                : fitStatusWord(fitReport.datumCheck.status)}
            </b>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 3 }}>
            <div className="kv">
              <span>Mounting holes</span>
              <b style={{ color: fitStatusColor(fitReport.summary.holesFail > 0 ? 'fail' : fitReport.summary.holesUntested > 0 ? 'untested' : 'pass') }}>
                {fitReport.summary.holesPass}/{fitReport.summary.holesExpected} aligned
              </b>
            </div>
            {fitReport.mountingHoles.map(h => (
              <div
                key={h.id}
                data-testid={`pcb-fit-hole-${h.id}`}
                style={{ display: 'grid', gap: 1, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border, rgba(128,128,128,0.22))' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="small"><b>{h.id}</b> · Ø{r2(h.pcbDiameterMM ?? h.expectedBoardDiameterMM)} mm</span>
                  <span style={{ color: fitStatusColor(h.status), fontSize: 11, fontWeight: 600 }}>
                    Alignment · {fitStatusWord(h.status)}
                  </span>
                </div>
                <div className="muted small">
                  {h.pcbCenterMM
                    ? `PCB (${r2(h.pcbCenterMM[0])}, ${r2(h.pcbCenterMM[1])}) vs Datum (${r2(h.enclosureDatumCenterMM[0])}, ${r2(h.enclosureDatumCenterMM[1])}) · Δ ${r2(h.centerOffsetMM ?? 0)} mm`
                    : h.reason}
                </div>
                {h.pcbCenterMM && h.status === 'fail' && <div className="small">{h.reason}</div>}
                <div className="small" style={{ color: h.passage.status === 'not-requested' ? 'var(--muted)' : fitStatusColor(h.passage.status) }}>
                  Passage · {h.passage.status === 'not-requested' ? 'Not requested'
                    : h.passage.status === 'untested' ? `UNTESTED · ${h.passage.reason}`
                    : `${h.passage.status === 'fail' ? 'BLOCKED' : 'PASS'} · ${Number(h.passage.overlapVolumeMM3.toPrecision(7))} mm³`}
                </div>
              </div>
            ))}
          </div>

          <div
            data-testid="pcb-fit-lid-clearance"
            style={{ display: 'grid', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border, rgba(128,128,128,0.22))' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span className="small"><b>Lid clearance</b>{fitReport.lidClearance.tallestRefdes ? ` · ${fitReport.lidClearance.tallestRefdes}` : ''}</span>
              <span style={{ color: fitStatusColor(fitReport.lidClearance.status), fontSize: 11, fontWeight: 600 }}>
                {fitReport.lidClearance.clearanceMM !== undefined
                  ? `${r2Signed(fitReport.lidClearance.clearanceMM)} mm · ${fitStatusWord(fitReport.lidClearance.status)}`
                  : fitStatusWord(fitReport.lidClearance.status)}
              </span>
            </div>
            <div className="muted small">{fitReport.lidClearance.reason}</div>
          </div>

          {fitReport.connectorPorts.map(port => (
            <div key={port.id} style={{ display: 'grid', gap: 4 }}>
              <div
                data-testid={`pcb-fit-port-${port.id}`}
                style={{ display: 'grid', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border, rgba(128,128,128,0.22))' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="small"><b>{port.connectorRefdes}</b> · Panel opening</span>
                  <span style={{ color: fitStatusColor(port.status), fontSize: 11, fontWeight: 600 }}>
                    {port.occluded ? 'OCCLUDED · FAIL' : fitStatusWord(port.status)}
                  </span>
                </div>
                <div className="muted small">
                  {port.actualOpeningSizeUVMM && port.actualOpeningCenterUVMM
                    ? `Open ${r2(port.actualOpeningSizeUVMM[0])}×${r2(port.actualOpeningSizeUVMM[1])} mm at (${r2(port.actualOpeningCenterUVMM[0])}, ${r2(port.actualOpeningCenterUVMM[1])}) · wall ${r2(port.wallSpanMM[0])}..${r2(port.wallSpanMM[1])} mm`
                    : port.reason}
                </div>
                {port.status !== 'pass' && port.actualOpeningSizeUVMM && (
                  <div className="small" style={{ color: fitStatusColor(port.status) }}>{port.reason}</div>
                )}
              </div>

              <div
                data-testid={`pcb-fit-plug-${port.id}`}
                style={{ display: 'grid', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border, rgba(128,128,128,0.22))' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="small"><b>Cable plug</b> · {port.cablePlug.evaluated ? `${r2(port.cablePlug.noseLengthMM ?? 0)} mm nose` : 'Envelope'}</span>
                  <span style={{ color: fitStatusColor(port.cablePlug.status), fontSize: 11, fontWeight: 600 }}>
                    {fitStatusWord(port.cablePlug.status)}
                  </span>
                </div>
                <div className="muted small">{port.cablePlug.reason}</div>
              </div>
            </div>
          ))}

          {(fitReport.untestedReasons.length > 0 || fitReport.summary.clashes > 0 || fitReport.summary.touching > 0) && (
            <div style={{ display: 'grid', gap: 2 }} data-testid="pcb-fit-summary-notes">
              <div className="kv small">
                <span>Assembly pairs</span>
                <b>
                  {fitReport.summary.clashes} clash · {fitReport.summary.touching} touching · {fitReport.summary.untestedPairs} untested
                </b>
              </div>
              {fitReport.assemblyPairs.filter(pair => pair.status === 'overlap').map(pair => (
                <div key={JSON.stringify([pair.aPath, pair.bPath])} className="small" data-testid="pcb-fit-clash-pair">
                  <b>{pair.aName} ↔ {pair.bName}</b> · {pair.reason}
                </div>
              ))}
              {fitReport.untestedReasons.map((msg, idx) => (
                <div key={idx} className="muted small" data-testid="pcb-fit-untested-reason">{msg}</div>
              ))}
            </div>
          )}
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}

import { useMemo, useRef, type ChangeEvent } from 'react';
import {
  hasImportedStepAssembly,
  parsePcbStepManifest,
  verifyPcbStepAssembly,
  type PcbComponentVerificationStatus,
  type PcbStepBoundsMM,
  type PcbStepManifest,
  type PcbStepVerificationReport,
} from '@barocss/cad-model/assembly';
import { fmt, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { StudioNotice } from '../app/studioNotice';

interface Props {
  doc: StudioDoc;
  rootBodies: readonly BodyResult[];
  instanceBodies: ReadonlyMap<string, { readonly bodies: readonly BodyResult[] }>;
  placedBusy?: boolean;
  manifest: PcbStepManifest | null;
  onManifestChange(next: PcbStepManifest | null): void;
  onSelectInstance?(id: string): void;
  onNotice(notice: StudioNotice): void;
}

const r2 = (v: number) => fmt(Math.round(v * 100) / 100);
const formatBounds = (b: PcbStepBoundsMM) =>
  `X ${r2(b.min[0])}..${r2(b.max[0])} · Y ${r2(b.min[1])}..${r2(b.max[1])} · Z ${r2(b.min[2])}..${r2(b.max[2])} mm`;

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
 * Inspector card for STEP assembly / KiCad reference PCB verification:
 * reports units, world bounds, mounting holes, axis/side flips, shared definitions,
 * and distinguishes intentionally DNP parts from populated parts missing a STEP model.
 * Without a manifest, reports completeness as Unknown (미확인) rather than inferring completeness from STEP alone.
 */
export function StepAssemblyCheckPanel({
  doc,
  rootBodies,
  instanceBodies,
  placedBusy = false,
  manifest,
  onManifestChange,
  onSelectInstance,
  onNotice,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const visible = hasImportedStepAssembly(doc) || manifest !== null;

  const report: PcbStepVerificationReport | null = useMemo(() => {
    if (!visible) return null;
    const flatBodies = new Map<string, readonly BodyResult[]>();
    for (const [id, entry] of instanceBodies) flatBodies.set(id, entry.bodies);
    return verifyPcbStepAssembly(doc, { rootBodies, instanceBodies: flatBodies }, manifest);
  }, [visible, doc, rootBodies, instanceBodies, manifest]);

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
        <button
          type="button"
          className="ghost small"
          data-testid="pcb-step-load-manifest"
          onClick={() => fileInput.current?.click()}
        >
          {manifest ? 'Replace manifest…' : 'Load manifest…'}
        </button>
        {manifest && (
          <button
            type="button"
            className="ghost small"
            data-testid="pcb-step-clear-manifest"
            onClick={() => onManifestChange(null)}
          >
            Clear manifest
          </button>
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
      </div>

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
    </section>
  );
}

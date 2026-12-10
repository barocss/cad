import { useState } from 'react';
import type { useNamedInspection } from '../state/useNamedInspection';
import { InfoTip } from './InfoTip';

export function NamedInspectionViews({ inspection, selectedKeys }: {
  inspection: ReturnType<typeof useNamedInspection>; selectedKeys: readonly string[];
}) {
  const [name, setName] = useState(''), [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; draft: string; scope: object; reason: string | undefined } | null>(null);
  // Draft authority stays separate from row labels/IDs so resets or Open never leak stale edits.
  const edit = editing && editing.scope === inspection.renameScope && editing.reason === inspection.reason
    && !inspection.reason && inspection.rows.some(row => row.id === editing.id) ? editing : null;
  if (editing && !edit) setEditing(null);
  const cancelRename = () => { setEditing(null); setProblem(null); };
  const saveRename = () => {
    if (!edit || edit.scope !== inspection.renameScope || edit.reason !== inspection.reason) return;
    // Use this render's guarded callback only within the captured scope.
    // A delayed old-render handler still fails the hook's live current() check.
    if (inspection.rename(edit.id, edit.draft)) { setEditing(null); setProblem(null); }
    else setProblem('View not renamed. Its source is no longer available; cancel and try again.');
  };
  const capture = (keys?: readonly string[]) => {
    if (inspection.capture(name, keys)) { setName(''); setProblem(null); }
    else setProblem('View not captured. Enter a name and use current, design-visible bodies in ordinary Model view.');
  };
  return <aside className="inspection-views-panel" aria-label="Named inspection views">
    <div className="display-section-head">
      <span className="display-section-title">Inspection Views</span>
      <span className="inspection-views-meta">
        <span className="display-section-badge">{inspection.rows.length}/2</span>
        <InfoTip
          title="Inspection Views"
          desc="Save up to two camera and body-visibility snapshots with this model. Design visibility, Render camera, and exports stay unchanged."
          auditId="inspection-views-help"
        />
      </span>
    </div>
    <div className="inspection-views-input-row">
      <input
        className="inspection-views-input"
        aria-label="Inspection view name"
        placeholder="Snapshot name…"
        value={name}
        maxLength={80}
        onChange={e => { setName(e.target.value); setProblem(null); }}
      />
    </div>
    <div className="inspection-views-actions">
      <button type="button" className="display-action-btn" aria-label="Capture all visible bodies" disabled={!inspection.canCapture || !name.trim()} onClick={() => capture()}>Capture all</button>
      <button type="button" className="display-action-btn" aria-label="Capture selected bodies" disabled={!inspection.canCapture || !name.trim() || !selectedKeys.length} onClick={() => capture(selectedKeys)}>Selected</button>
      <button type="button" className="display-action-btn" aria-label="Restore inspection view" disabled={!inspection.canRestore} onClick={() => { if (!inspection.restore()) setProblem('The previous inspection view is no longer available.'); else setProblem(null); }}>Restore</button>
    </div>
    {inspection.rows.map(row => <div key={row.id} className="inspection-views-row">
      {edit?.id === row.id ? <>
        <input className="inspection-views-input" aria-label={`Rename inspection view ${row.name}`} value={edit.draft} maxLength={80} autoFocus
          onChange={e => { setEditing({ ...edit, draft: e.target.value }); setProblem(null); }}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); cancelRename(); } }} />
        <button type="button" className="display-chip-btn" aria-label={`Save inspection view name ${row.name}`} disabled={!edit.draft.trim() || !!inspection.reason} onClick={saveRename}>Save</button>
        <button type="button" className="display-chip-btn" aria-label={`Cancel renaming inspection view ${row.name}`} onClick={cancelRename}>Cancel</button>
      </> : <>
        <span className="inspection-views-name">{row.name}{row.active ? ' · active' : row.stale ? ' · stale' : ''}</span>
        <span className="inspection-views-row-btns">
          <button type="button" className="display-chip-btn" aria-label={`Apply inspection view ${row.name}`} title={row.staleReason} disabled={!!inspection.reason || row.stale}
            onClick={() => { if (!inspection.apply(row.id)) setProblem(row.staleReason ?? 'View not applied. Its source or camera is no longer available.'); else setProblem(null); }}>Apply</button>
          <button type="button" className="display-chip-btn" aria-label={`Update inspection view ${row.name}`} title="Replace this snapshot with the current camera and visible bodies; Apply is separate" disabled={!!inspection.reason}
            onClick={() => { if (!inspection.update(row.id)) setProblem('View not updated. Its source or current camera is no longer available.'); else setProblem(null); }}>Update</button>
          <button type="button" className="display-chip-btn" aria-label={`Rename inspection view ${row.name}`} disabled={!!inspection.reason}
            onClick={() => { setEditing({ id: row.id, draft: row.name, scope: inspection.renameScope, reason: inspection.reason }); setProblem(null); }}>Rename</button>
          <button type="button" className="display-chip-btn" aria-label={`Delete inspection view ${row.name}`} disabled={!!inspection.reason} onClick={() => { inspection.remove(row.id); setProblem(null); }}>Delete</button>
        </span>
      </>}
      {row.staleReason && <span role="status" className="warn small" style={{ flexBasis: '100%' }}>{row.staleReason}</span>}
    </div>)}
    {inspection.reason && <p role="status" className="muted small">{inspection.reason}</p>}
    {problem && <p role="status" className="warn small">{problem}</p>}
  </aside>;
}

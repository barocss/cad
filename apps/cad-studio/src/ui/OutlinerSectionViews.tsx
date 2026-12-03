import { useState } from 'react';
import { MAX_SECTION_NAME_LENGTH } from '@barocss/cad-model/doc';
import { formatSectionViewSummary } from '../app/namedSectionViews';
import type { NamedSectionViewsController } from '../state/useNamedSectionViews';
import { Icon } from './atoms';

/** The section views' inline-editor state, owned by the tree so an editing row survives virtualization. */
export function useSectionViewsUi(sectionViews?: NamedSectionViewsController) {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const submitNew = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    if (sectionViews?.save(trimmed)) {
      setNewName('');
      setAdding(false);
    }
  };

  const submitRename = (id: string) => {
    if (sectionViews?.rename(id, editDraft)) {
      setEditingId(null);
      setEditDraft('');
    }
  };

  return { adding, setAdding, newName, setNewName, editingId, setEditingId, editDraft, setEditDraft, submitNew, submitRename };
}

export type SectionViewsUi = ReturnType<typeof useSectionViewsUi>;
interface SectionRowProps { sectionViews: NamedSectionViewsController; locked: boolean; ui: SectionViewsUi }

/** "Section Views" header with its add button. */
export function SectionViewsHead({ sectionViews, locked, ui: { adding, setAdding } }: SectionRowProps) {
  return (
  <div className="ol-head">
    <span>Section Views <span className="muted">{sectionViews.views.length}</span></span>
    {sectionViews.canCreate && !locked && (
      <button
        type="button"
        className="ol-caret"
        aria-label="Add named section view"
        title="Save named section view"
        onClick={() => setAdding(v => !v)}
      >
        <Icon name={adding ? 'close' : 'add'} small />
      </button>
    )}
  </div>
  );
}

/** The new-section-view name input row. */
export function SectionViewAddRow({ sectionViews, locked, ui: { newName, setNewName, setAdding, submitNew } }: SectionRowProps) {
  return (
  <div className="ol-row" style={{ paddingInline: 4, gap: 4 }}>
    <input
      aria-label="New outliner section view name"
      placeholder={sectionViews.hasLiveSection ? 'Save current section…' : 'New Y-cut section…'}
      value={newName}
      maxLength={MAX_SECTION_NAME_LENGTH}
      autoFocus
      className="min-w-0 flex-1 rounded border border-[var(--line)] bg-[var(--bg)] px-1.5 py-0.5 text-xs"
      onChange={e => setNewName(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submitNew(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAdding(false); setNewName(''); }
      }}
    />
    <button
      type="button"
      className="ol-caret"
      aria-label="Save outliner section view"
      disabled={!newName.trim() || locked}
      onClick={submitNew}
    >
      <Icon name="check" small />
    </button>
  </div>
  );
}

/** One named section view row. */
export function SectionViewRow({ sectionViews, locked, ui: { editingId, setEditingId, editDraft, setEditDraft, submitRename }, view }: SectionRowProps & { view: NamedSectionViewsController['views'][number] }) {
  const isEditing = editingId === view.id;
  const summary = formatSectionViewSummary(view);
  return (
    <div className={'ol-row' + (view.active ? ' sel' : '')} data-section-view={view.id}>
      <button
        type="button"
        className="ol-caret"
        role="switch"
        aria-checked={!!view.active}
        aria-label={`Toggle section view ${view.name}`}
        title={view.active ? 'Hide section view' : 'Show section view'}
        disabled={locked || !!sectionViews.disabledReason}
        onClick={() => sectionViews.toggle(view.id)}
      >
        <Icon name={view.active ? 'visibility' : 'visibility_off'} small />
      </button>
      {isEditing ? (
        <input
          aria-label={`Edit section view name ${view.name}`}
          value={editDraft}
          maxLength={MAX_SECTION_NAME_LENGTH}
          autoFocus
          className="min-w-0 flex-1 rounded border border-[var(--line)] bg-[var(--bg)] px-1 text-xs"
          onChange={e => setEditDraft(e.target.value)}
          onBlur={() => submitRename(view.id)}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submitRename(view.id); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditingId(null); }
          }}
        />
      ) : (
        <button
          type="button"
          className={'ol section-view' + (view.active ? ' sel' : '')}
          disabled={locked || !!sectionViews.disabledReason}
          aria-label={`Activate section view ${view.name}`}
          title={`${view.name} · ${summary}`}
          onClick={() => sectionViews.activate(view.id)}
          onDoubleClick={() => { if (!locked) { setEditingId(view.id); setEditDraft(view.name); } }}
        >
          <Icon name="cad-split" small />
          <span className="truncate">{view.name}</span>
          <span className="muted ml-auto shrink-0 text-[11px]">{summary}</span>
        </button>
      )}
      <button
        type="button"
        className="ol-caret"
        aria-label={`Rename section view ${view.name}`}
        title="Rename section view"
        disabled={locked || !!sectionViews.disabledReason}
        onClick={() => { setEditingId(view.id); setEditDraft(view.name); }}
      >
        <Icon name="edit" small />
      </button>
      <button
        type="button"
        className="ol-caret"
        aria-label={`Delete section view ${view.name}`}
        title="Delete section view"
        disabled={locked || !!sectionViews.disabledReason}
        onClick={() => sectionViews.remove(view.id)}
      >
        <Icon name="close" small />
      </button>
    </div>
  );
}

export function OutlinerSectionViews({
  sectionViews,
  locked,
}: {
  sectionViews: NamedSectionViewsController;
  locked: boolean;
}) {
  const ui = useSectionViewsUi(sectionViews);
  return (
    <>
      <SectionViewsHead sectionViews={sectionViews} locked={locked} ui={ui} />
      {ui.adding && <SectionViewAddRow sectionViews={sectionViews} locked={locked} ui={ui} />}
      {sectionViews.views.map(view => <SectionViewRow key={view.id} view={view} sectionViews={sectionViews} locked={locked} ui={ui} />)}
    </>
  );
}

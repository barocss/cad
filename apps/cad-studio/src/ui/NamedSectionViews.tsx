import { useState } from 'react';
import { MAX_SECTION_NAME_LENGTH, type SectionView } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatSectionViewSummary, savedPlaneToRuntime } from '../app/namedSectionViews';
import type { NamedSectionViewsController } from '../state/useNamedSectionViews';
import { planeAxis } from '../viewport/sectionView';
import { Icon } from './atoms';

const AXES = ['x', 'y', 'z'] as const;

function SectionViewEditorRow({
  view,
  sectionViews,
  onDone,
}: {
  view: SectionView;
  sectionViews: NamedSectionViewsController;
  onDone(): void;
}) {
  const [nameDraft, setNameDraft] = useState(view.name);
  const firstPlane = savedPlaneToRuntime(view.planes[0]);
  const axisInfo = planeAxis(firstPlane);
  const initialPos = axisInfo ? axisInfo.at : firstPlane.offset;
  const [offsetDraft, setOffsetDraft] = useState(String(Math.round(initialPos * 1000) / 1000));

  const commitOffset = (raw: string) => {
    setOffsetDraft(raw);
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      sectionViews.editPlane(view.id, { at: parsed });
    }
  };

  return (
    <div className="mt-1.5 flex flex-col gap-1.5 rounded border border-[var(--line)] bg-[var(--bg)] p-2" data-section-editor={view.id}>
      <div className="flex items-center gap-1">
        <Input
          aria-label={`Edit name of section ${view.name}`}
          className="h-[26px]! flex-1 px-1.5! text-xs!"
          value={nameDraft}
          maxLength={MAX_SECTION_NAME_LENGTH}
          onChange={e => setNameDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (sectionViews.editPlane(view.id, { name: nameDraft })) onDone();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onDone();
            }
          }}
        />
        <Button
          size="xs"
          variant="ghost"
          type="button"
          aria-label={`Save edits for ${view.name}`}
          disabled={!nameDraft.trim()}
          onClick={() => {
            if (sectionViews.editPlane(view.id, { name: nameDraft })) onDone();
          }}
        >
          Save
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {AXES.map(axis => {
          const on = axisInfo ? 'xyz'[axisInfo.k] === axis : false;
          return (
            <Button
              key={axis}
              size="xs"
              variant={on ? 'default' : 'ghost'}
              type="button"
              aria-label={`Set ${view.name} axis ${axis.toUpperCase()}`}
              onClick={() => {
                sectionViews.editPlane(view.id, { axis });
              }}
            >
              {axis.toUpperCase()}
            </Button>
          );
        })}
        <Input
          aria-label={`Offset mm for ${view.name}`}
          type="number"
          step="any"
          className="h-[24px]! w-20 px-1.5! text-xs! [font-family:var(--mono)]"
          value={offsetDraft}
          onChange={e => commitOffset(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              commitOffset(e.currentTarget.value);
            }
          }}
        />
        <span className="muted text-[11px]">mm</span>
        <Button
          size="xs"
          variant="ghost"
          type="button"
          aria-label={`Flip ${view.name}`}
          title="Flip kept side"
          onClick={() => sectionViews.editPlane(view.id, { flip: true })}
        >
          <Icon name="swap_horiz" small />
        </Button>
        <Button
          size="xs"
          variant={view.showHatch ? 'default' : 'ghost'}
          type="button"
          aria-label={`Hatch ${view.name}`}
          aria-pressed={!!view.showHatch}
          title="Toggle section hatch"
          onClick={() => sectionViews.editPlane(view.id, { showHatch: !view.showHatch })}
        >
          <Icon name="texture" small />
        </Button>
      </div>
      {sectionViews.hasLiveSection && (
        <Button
          size="xs"
          variant="ghost"
          type="button"
          aria-label={`Update ${view.name} from current section`}
          onClick={() => sectionViews.updateFromCurrent(view.id)}
        >
          <Icon name="refresh" small />
          <span>Update from live section</span>
        </Button>
      )}
    </div>
  );
}

export function NamedSectionViews({
  sectionViews,
}: {
  sectionViews: NamedSectionViewsController;
}) {
  const [name, setName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const handleSave = (axis?: 'x' | 'y' | 'z') => {
    const label = name.trim() || (axis ? `Section ${axis.toUpperCase()}` : '');
    if (!label) {
      setProblem('Enter a section view name first.');
      return;
    }
    if (sectionViews.save(label, { axis, activate: true })) {
      setName('');
      setProblem(null);
    } else {
      setProblem('Could not save section view.');
    }
  };

  return (
    <aside className="card props" aria-label="Named section views">
      <div className="card-title flex items-center justify-between gap-2">
        <span>SECTION VIEWS {sectionViews.views.length > 0 ? `· ${sectionViews.views.length}` : ''}</span>
        {sectionViews.activeIds.length > 0 && (
          <Button
            size="xs"
            variant="ghost"
            type="button"
            aria-label="Clear active section views"
            onClick={() => {
              sectionViews.deactivateAll();
              setProblem(null);
            }}
          >
            Clear
          </Button>
        )}
      </div>

      <div className="flex items-center gap-1">
        <Input
          aria-label="Named section view name"
          placeholder="Section view name…"
          className="h-[26px]! flex-1 px-1.5! text-xs!"
          value={name}
          maxLength={MAX_SECTION_NAME_LENGTH}
          disabled={!sectionViews.canCreate}
          onChange={e => {
            setName(e.target.value);
            setProblem(null);
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              handleSave();
            }
          }}
        />
        <Button
          size="xs"
          variant="default"
          type="button"
          aria-label={sectionViews.hasLiveSection ? 'Save active section view' : 'Create section view'}
          disabled={!sectionViews.canCreate || !name.trim()}
          onClick={() => handleSave()}
        >
          {sectionViews.hasLiveSection ? 'Save cut' : 'Add'}
        </Button>
      </div>

      {sectionViews.views.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1" role="list" aria-label="Saved section views">
          {sectionViews.views.map(view => {
            const summary = formatSectionViewSummary(view);
            const isEditing = editingId === view.id;
            return (
              <div key={view.id} role="listitem" className="rounded border border-[var(--line)]/60 px-1.5 py-1">
                <div className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={!!view.active}
                    disabled={!!sectionViews.disabledReason}
                    aria-label={`Toggle inspector section view ${view.name}`}
                    onChange={() => {
                      sectionViews.toggle(view.id);
                      setProblem(null);
                    }}
                  />
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-1 rounded border-0 bg-transparent px-1 py-0.5 text-left text-xs text-[var(--text)] hover:bg-[var(--bg)]/50"
                    disabled={!!sectionViews.disabledReason}
                    aria-label={`Activate inspector section view ${view.name}`}
                    onClick={() => {
                      sectionViews.activate(view.id);
                      setProblem(null);
                    }}
                  >
                    <span className={'truncate ' + (view.active ? 'font-semibold text-[var(--accent)]' : '')}>
                      {view.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--text-2)] [font-family:var(--mono)]">{summary}</span>
                  </button>
                  <Button
                    size="xs"
                    variant={isEditing ? 'default' : 'ghost'}
                    type="button"
                    aria-label={`Edit section view ${view.name}`}
                    title="Edit plane or rename"
                    disabled={!!sectionViews.disabledReason}
                    onClick={() => setEditingId(isEditing ? null : view.id)}
                  >
                    <Icon name="edit" small />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    type="button"
                    aria-label={`Delete inspector section view ${view.name}`}
                    title="Remove section view"
                    disabled={!!sectionViews.disabledReason}
                    onClick={() => {
                      if (isEditing) setEditingId(null);
                      sectionViews.remove(view.id);
                      setProblem(null);
                    }}
                  >
                    <Icon name="close" small />
                  </Button>
                </div>
                {isEditing && (
                  <SectionViewEditorRow
                    key={view.id}
                    view={view}
                    sectionViews={sectionViews}
                    onDone={() => setEditingId(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {sectionViews.disabledReason && <p className="muted small">{sectionViews.disabledReason}</p>}
      {problem && <p role="status" className="warn small">{problem}</p>}
    </aside>
  );
}

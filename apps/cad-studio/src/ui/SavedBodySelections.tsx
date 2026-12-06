// #1638: Saved named body selections UI inside ModelBrowser.
import { useState } from 'react';
import {
  MAX_NAMED_SELECTIONS,
  MAX_NAMED_SELECTION_NAME_LENGTH,
  withNamedSelections,
  type NamedBodySelection,
} from '@barocss/cad-model/engine';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import {
  allocateNamedSelectionId,
  formatNamedSelectionFeedback,
  resolveNamedBodySelection,
} from '../app/namedBodySelections';

export function SavedBodySelections({
  doc,
  bodies,
  selectedBodyIndices,
  owner,
  blocked,
  onSelect,
  onCommit,
}: {
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  selectedBodyIndices: readonly number[];
  owner: object;
  blocked: string | null;
  onSelect(indices: number[], owner: object): boolean;
  onCommit(next: StudioDoc, capture?: boolean): boolean;
}) {
  const [name, setName] = useState('');
  const [feedback, setFeedback] = useState('');
  const saved = doc.namedSelections ?? [];
  const selectedKeys = selectedBodyIndices
    .map(idx => bodies[idx]?.key)
    .filter((key): key is string => typeof key === 'string' && !key.includes('/'));
  const uniqueSelectedKeys = [...new Set(selectedKeys)];
  const canSave = !blocked && uniqueSelectedKeys.length > 0 && name.trim().length > 0 && saved.length < MAX_NAMED_SELECTIONS;

  const handleSave = () => {
    const trimmed = name.trim();
    if (!canSave || !trimmed) return;
    const entry: NamedBodySelection = {
      id: allocateNamedSelectionId(saved),
      name: trimmed,
      bodyKeys: uniqueSelectedKeys,
    };
    const nextDoc = withNamedSelections(doc, [...saved, entry]);
    if (onCommit(nextDoc, true)) {
      setName('');
      setFeedback(`Saved "${trimmed}" (${uniqueSelectedKeys.length} bod${uniqueSelectedKeys.length === 1 ? 'y' : 'ies'}).`);
    }
  };

  const handleRecall = (entry: NamedBodySelection) => {
    if (blocked) return;
    const res = resolveNamedBodySelection(entry, doc, bodies);
    if (res.resolvedIndices.length > 0) {
      const ok = onSelect(res.resolvedIndices, owner);
      if (!ok) {
        setFeedback('The model or context changed. Try again after evaluation completes.');
        return;
      }
    }
    setFeedback(formatNamedSelectionFeedback(entry.name, res));
  };

  const handleDelete = (id: string, entryName: string) => {
    if (blocked) return;
    const nextDoc = withNamedSelections(doc, saved.filter(s => s.id !== id));
    if (onCommit(nextDoc, true)) {
      setFeedback(`Removed saved selection "${entryName}".`);
    }
  };

  return (
    <details
      className="small"
      onPointerDown={event => { if (blocked) event.preventDefault(); }}
      onKeyDown={event => event.stopPropagation()}
      onKeyUp={event => event.stopPropagation()}
    >
      <summary>Saved body selections ({saved.length})</summary>
      <label className="field">
        <span>Selection name</span>
        <input
          aria-label="Saved selection name"
          disabled={!!blocked}
          maxLength={MAX_NAMED_SELECTION_NAME_LENGTH}
          placeholder="e.g. Mounting brackets"
          value={name}
          onChange={event => { setName(event.target.value); setFeedback(''); }}
        />
      </label>
      <button type="button" disabled={!canSave} onClick={handleSave}>
        Save current ({uniqueSelectedKeys.length})
      </button>
      {saved.length === 0 ? (
        <p className="muted">Select one or more top-level bodies to save a reusable selection in .bcad.</p>
      ) : (
        <ul aria-label="Saved body selections list">
          {saved.map(entry => {
            const res = resolveNamedBodySelection(entry, doc, bodies);
            return (
              <li key={entry.id}>
                <span>
                  {entry.name} ({res.resolvedKeys.length}/{entry.bodyKeys.length}
                  {res.hiddenKeys.length ? ` · ${res.hiddenKeys.length} hidden` : ''}
                  {res.missingKeys.length ? ` · ${res.missingKeys.length} missing` : ''})
                </span>{' '}
                <button type="button" disabled={!!blocked} onClick={() => handleRecall(entry)}>
                  Select
                </button>{' '}
                <button type="button" disabled={!!blocked} onClick={() => handleDelete(entry.id, entry.name)}>
                  Delete
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {feedback && <p role="status" aria-label="Saved selection status">{feedback}</p>}
    </details>
  );
}

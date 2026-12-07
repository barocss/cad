import { describeChange } from '@barocss/cad-model/app/bodies';
import { resolveNames, type NameSelection } from '@barocss/cad-model/chat/names';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { ChatPanelProps } from '../ui/ChatPanel';
import type { StudioNotice } from './studioNotice';

const DEFAULT_DOCUMENT_NAMES = new Set(['', 'Bracket-01', 'Untitled']);
const MAX_AUTO_DOCUMENT_TITLE = 36;

/**
 * Derives a clean document title from an AI-authored `brief.purpose` when the
 * user is still on a default starter filename (`Bracket-01` or `Untitled`).
 * Never overwrites a user-chosen filename.
 */
export function deriveDocumentTitleFromBrief(currentFileName: string, nextDoc: StudioDoc): string | null {
  if (!DEFAULT_DOCUMENT_NAMES.has(currentFileName.trim())) return null;
  const raw = nextDoc.brief?.purpose?.value;
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replace(/^["'`“‘]+|["'`”’]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  let candidate = normalized;
  if (candidate.length > MAX_AUTO_DOCUMENT_TITLE) {
    const clause = candidate.split(/\s*(?:—|–|\s-\s|·|,|;|\()\s*/)[0]?.trim() ?? '';
    if (clause.length >= 6) candidate = clause;
  }
  if (candidate.length > MAX_AUTO_DOCUMENT_TITLE) {
    const cut = candidate.slice(0, MAX_AUTO_DOCUMENT_TITLE).trimEnd();
    const lastSpace = cut.lastIndexOf(' ');
    candidate = (lastSpace >= 12 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:—–\-/]+$/, '').trim();
  }
  if (!candidate || candidate === currentFileName.trim()) return null;
  return candidate;
}

interface StudioChatTurnOptions {
  doc: StudioDoc;
  bodies: BodyResult[];
  fileName?: string;
  setFileName?(name: string): void;
  commit(next: StudioDoc, capture?: boolean, whole?: boolean): boolean;
  rememberSelection(selection: NameSelection | null): void;
  select(selection: Selection): void;
  undo(): void;
  notice(notice: StudioNotice | null): void;
}

export function createStudioChatTurnActions({ doc, bodies, fileName, setFileName, commit, rememberSelection, select, undo, notice }: StudioChatTurnOptions):
  Pick<ChatPanelProps, 'onCommit' | 'onSelect'> {
  const undoAction = { label: 'Undo', run: () => { undo(); notice(null); } };
  const maybeUpdateTitle = (next: StudioDoc) => {
    if (fileName === undefined || !setFileName) return;
    const autoTitle = deriveDocumentTitleFromBrief(fileName, next);
    if (autoTitle) setFileName(autoTitle);
  };
  return {
    onCommit(next, selected, merged) {
      if (merged) {
        const why = merged.deferred[0]?.reason;
        if (!merged.applied.length && !merged.proposal) {
          if (why) notice({ title: 'Chat turn left the document unchanged', hint: why, detail: '' });
          return;
        }
        if (!commit(next, true, true)) return;
        maybeUpdateTitle(next);
        rememberSelection(selected ?? null);
        const count = merged.applied.length + merged.deferred.length;
        notice({
          title: 'Chat turn merged with your edits',
          hint: `${merged.applied.length} of ${count} change${count > 1 ? 's' : ''} applied${merged.proposal ? `. Review ${merged.proposal}` : ''}.${why ? ` ${why}` : ''}`,
          detail: '', action: undoAction,
        });
        return;
      }

      const direct = JSON.stringify(next.nodes) !== JSON.stringify(doc.nodes) || JSON.stringify(next.parameters) !== JSON.stringify(doc.parameters);
      const what = direct ? describeChange(doc, next) : '';
      if (!commit(next)) return;
      maybeUpdateTitle(next);
      rememberSelection(selected ?? null);
      if (direct) notice({ title: 'Applied by the agent', hint: `${what[0]?.toUpperCase() ?? ''}${what.slice(1)}.`, detail: '', action: undoAction });
    },
    onSelect(selection) {
      select(resolveNames(bodies, selection).selection);
    },
  };
}

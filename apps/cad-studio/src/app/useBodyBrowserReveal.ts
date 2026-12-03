import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { revealBodyRow, revealInteractionProblem, ownsBodyReveal, withRevealAncestors, registerBrowserRow, type BodyRevealRequest, type BodyRevealTarget } from './bodyBrowserReveal';

const EMPTY_PATHS: ReadonlySet<string> = new Set();
/** Renders a virtualized tree may take to mount a scrolled-to row (scroll → window → mount). */
const MAX_REVEAL_SCROLL_ATTEMPTS = 3;

/** The virtualized Model tree's handle (ui/modelTree/ModelTree.tsx): brings an unmounted row into the window by key. */
export interface RevealTreeHandle { scrollToKey(key: string): boolean }

/** A one-shot request. No timer, automatic selection tracking or model write. */
export function useBodyBrowserReveal(owner: object, target: BodyRevealTarget, open: boolean, setOpen: (value: boolean) => void, current: () => boolean, treeGeneration: number) {
  const [tree, setTree] = useState<{ generation: number; open: ReadonlySet<string> }>(() => ({ generation: treeGeneration, open: new Set() }));
  const openPaths = tree.generation === treeGeneration ? tree.open : EMPTY_PATHS;
  const togglePath = useCallback((path: string) => setTree(previous => {
    const next = new Set(previous.generation === treeGeneration ? previous.open : EMPTY_PATHS);
    if (!next.delete(path)) next.add(path);
    return { generation: treeGeneration, open: next };
  }), [treeGeneration]);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const treeHandle = useRef<RevealTreeHandle | null>(null);
  const registerTree = useCallback((handle: RevealTreeHandle | null) => { treeHandle.current = handle; }, []);
  const [request, setRequest] = useState<(BodyRevealRequest & { attempt?: number }) | null>(null);
  const [feedback, setFeedback] = useState<{ owner: object; text: string } | null>(null);
  const ticket = useRef(0);
  // React 19 cleanup retains the exact mounted node, not just its reusable path.
  const register = useCallback((key: string, row: HTMLButtonElement | null) => registerBrowserRow(rows.current, key, row), []);
  const registerBody = useCallback((key: string, row: HTMLButtonElement | null) => register(`body:${key}`, row), [register]);
  const registerInstance = useCallback((path: string, row: HTMLButtonElement | null) => register(`instance:${path}`, row), [register]);
  useLayoutEffect(() => {
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { ticket.current++; setRequest(null); setFeedback(null); } };
    window.addEventListener('keydown', cancel, true);
    return () => { window.removeEventListener('keydown', cancel, true); ticket.current++; };
  }, []);
  useLayoutEffect(() => {
    if (!request) return;
    if (!ownsBodyReveal(request, owner, target.key, ticket.current, open) || !current()) { setRequest(null); return; }
    const problem = revealInteractionProblem(document);
    if (problem) { setRequest(null); setFeedback({ owner, text: problem }); return; }
    const row = rows.current.get(request.key);
    // A virtualized row outside the window is not mounted: scroll the tree to it, then retry after that render.
    const attempt = request.attempt ?? 0;
    if (!row && attempt < MAX_REVEAL_SCROLL_ATTEMPTS && treeHandle.current?.scrollToKey(request.key)) {
      setRequest({ ...request, attempt: attempt + 1 });
      return;
    }
    setRequest(null);
    if (!row || !revealBodyRow(row)) setFeedback({ owner, text: 'The selected row is not available. Select the current body or part and try again.' });
  }, [request, owner, target.key, open, current]);
  const openAncestors = useCallback((path: string) => {
    const parts = path.split('/').filter(Boolean);
    const ancestors = parts.slice(0, -1).map((_, idx) => parts.slice(0, idx + 1).join('/'));
    if (ancestors.length) {
      setTree(previous => ({
        generation: treeGeneration,
        open: withRevealAncestors(previous.generation === treeGeneration ? previous.open : EMPTY_PATHS, ancestors),
      }));
    }
    setOpen(true);
  }, [treeGeneration, setOpen]);
  return {
    register: registerBody, registerInstance, registerTree, openPaths, togglePath, openAncestors,
    feedback: feedback?.owner === owner ? feedback.text : null,
    // Prevent an input's blur handler from committing before the refusal is read.
    pointerDown(event: PointerEvent<HTMLButtonElement>) { event.preventDefault(); },
    reveal() {
      const reason = revealInteractionProblem(document) ?? target.reason ?? (!current() ? 'The document or selection changed. Select the current body or part again.' : null);
      setFeedback(reason ? { owner, text: reason } : null);
      if (reason || target.key === undefined) { setRequest(null); return; }
      setTree(previous => ({ generation: treeGeneration, open: withRevealAncestors(previous.generation === treeGeneration ? previous.open : EMPTY_PATHS, target.ancestors ?? []) }));
      setRequest({ owner, key: target.key, ticket: ++ticket.current });
      setOpen(true);
    },
  };
}

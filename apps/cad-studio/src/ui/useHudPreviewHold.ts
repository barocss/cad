import { useEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import type { Active } from '../app/commandState';
import { HUD_BUSY_HOLD_MS, holdHudPreview, type HudPreview, type HudPreviewHold } from '../app/hudPreviewHold';

// Whether a pointer button is held down outside the HUD (a viewport drag). Tracked from module load, not from the
// HUD's mount: dragging an idle handle opens the HUD after its pointerdown.
let heldOutsideHud = false;
const listeners = new Set<() => void>();
const setHeld = (next: boolean) => { if (next === heldOutsideHud) return; heldOutsideHud = next; for (const l of listeners) l(); };
if (typeof window !== 'undefined') {
  const up = () => setHeld(false);
  window.addEventListener('pointerdown', event => setHeld(!(event.target instanceof Element && event.target.closest('.hud'))), true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('blur', up);
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const pointerHeldOutsideHud = () => heldOutsideHud;
const notHeld = () => false;

/** True while a pointer button is held down outside the HUD, false once it is released. */
function usePointerHeldOutsideHud(): boolean {
  return useSyncExternalStore(subscribe, pointerHeldOutsideHud, notHeld);
}

/** The preview state the HUD presents for `active` (see holdHudPreview): steady through a handle drag's per-move busy blips. */
export function useHudPreviewHold(active: Active | null): HudPreview | undefined {
  const holding = usePointerHeldOutsideHud();
  const hold = useRef<HudPreviewHold | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const state = active ? holdHudPreview(hold.current, active.cmd, active.ctx, active.preview, holding, performance.now()) : null;
  hold.current = state;
  const waiting = state && state.busySince !== null && state.shown !== 'busy' ? state.busySince : null;
  useEffect(() => {
    if (waiting === null) return;
    // (Still unanswered after the hold: show "evaluating…".)
    const id = window.setTimeout(refresh, Math.max(0, HUD_BUSY_HOLD_MS - (performance.now() - waiting)) + 1);
    return () => window.clearTimeout(id);
  }, [waiting]);
  return state?.shown;
}

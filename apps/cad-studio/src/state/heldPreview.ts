import { HUD_BUSY_HOLD_MS, holdHudPreview, type HudPreview, type HudPreviewHold } from '../app/hudPreviewHold';
import type { Active } from '../app/commandState';
import { createValueStore, type ValueStore } from './valueStore';

// Whether a pointer button is held down outside the HUD (a viewport drag). Tracked from module load, not from a
// component's mount: dragging an idle handle opens the HUD after its pointerdown.
let heldOutsideHud = false;
const pointerListeners = new Set<() => void>();
const setHeld = (next: boolean) => { if (next === heldOutsideHud) return; heldOutsideHud = next; for (const l of pointerListeners) l(); };
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const up = () => setHeld(false);
  window.addEventListener('pointerdown', event => setHeld(!(event.target instanceof Element && event.target.closest('.hud'))), true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('blur', up);
}
/** True while a pointer button is held down outside the HUD, false once it is released. */
export const pointerHeldOutsideHud = () => heldOutsideHud;

const stores = new WeakMap<ValueStore<Active | null>, ValueStore<HudPreviewHold | null>>();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * The one presented preview state of the running command (see holdHudPreview), shared by everything that shows it —
 * the HUD's badge, notice and Apply look and the viewport's refusal callout — so they agree and none of them flips on a
 * handle drag's per-move busy. One store per command store; it re-reads on each command change, pointer press /
 * release and when a held busy runs out. Display only: guards keep reading `active.preview`.
 */
export function heldPreviewOf(activeStore: ValueStore<Active | null>): ValueStore<HudPreviewHold | null> {
  const known = stores.get(activeStore);
  if (known) return known;
  const held = createValueStore<HudPreviewHold | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    const a = activeStore.get();
    const next = a ? holdHudPreview(held.get(), a.cmd, a.ctx, a.preview, heldOutsideHud, now()) : null;
    held.set(next);
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    // (Still unanswered after the hold: show "evaluating…".)
    if (next && next.busySince !== null && next.shown !== 'busy')
      timer = setTimeout(() => { timer = undefined; sync(); }, Math.max(0, HUD_BUSY_HOLD_MS - (now() - next.busySince)) + 1);
  };
  sync();
  activeStore.subscribe(sync);
  if (typeof window !== 'undefined') pointerListeners.add(sync);
  stores.set(activeStore, held);
  return held;
}

/** The preview `active` presents through `hold`: the held state when it belongs to this command, else the real one. */
export function presentedPreview(active: Active, hold: HudPreviewHold | null): HudPreview {
  return hold && hold.cmd === active.cmd && hold.ctx === active.ctx ? hold.shown : active.preview;
}

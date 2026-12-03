import type { Active } from './commandState';

export type HudPreview = Active['preview'];

/** How long a preview may stay unanswered during a held viewport drag before the HUD shows "evaluating…". */
export const HUD_BUSY_HOLD_MS = 250;

/** What the HUD shows for a running command's preview, and since when the real preview has been waiting. */
export interface HudPreviewHold { cmd: unknown; ctx: unknown; shown: HudPreview; busySince: number | null }

/**
 * The preview state the HUD presents. While a viewport handle is dragged every pointer move publishes new values and
 * marks the preview 'busy' until the worker answers a frame later, so presenting the raw state flips the badge, the
 * Apply button and any refusal notice on every move (the HUD visibly flickers). During a held drag (`holding`) a
 * short-lived 'busy' keeps showing the last answered state; it is shown once it lasts `delay` ms, and never held for
 * typed input, a new command or once the pointer is released. Only presentation: Apply's guard still reads the real state.
 */
export function holdHudPreview(prev: HudPreviewHold | null, cmd: unknown, ctx: unknown, preview: HudPreview, holding: boolean, now: number, delay = HUD_BUSY_HOLD_MS): HudPreviewHold {
  if (preview !== 'busy') return prev && prev.cmd === cmd && prev.ctx === ctx && prev.shown === preview && prev.busySince === null ? prev : { cmd, ctx, shown: preview, busySince: null };
  const same = !!prev && prev.cmd === cmd && prev.ctx === ctx;
  const busySince = same && prev.busySince !== null ? prev.busySince : now;
  const shown: HudPreview = holding && same && now - busySince < delay ? prev.shown : 'busy';
  return same && prev.shown === shown && prev.busySince === busySince ? prev : { cmd, ctx, shown, busySince };
}

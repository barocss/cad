import { useEffect, useRef } from 'react';

export type StudioPopoverId = 'display' | 'select' | 'variants' | 'checks' | 'mcp-live' | 'templates' | 'export' | 'nav' | 'tools';

export const STUDIO_CLOSE_POPOVERS_EVENT = 'studio:close-popovers';

export interface StudioClosePopoversDetail {
  readonly except: StudioPopoverId | null;
}

/** Broadcasts a close signal to all other open Studio popovers so overlays never collide. */
export function announcePopoverOpen(except: StudioPopoverId): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<StudioClosePopoversDetail>(STUDIO_CLOSE_POPOVERS_EVENT, {
      detail: { except },
    }),
  );
}

/**
 * Pure helper deciding whether a popover should dismiss when another popover announces open.
 */
export function shouldDismissPopover(
  owner: StudioPopoverId,
  except: StudioPopoverId | null,
): boolean {
  return except !== owner;
}

/**
 * Enforces single-popover exclusivity and universal Escape-to-close across floating Studio menus.
 */
export function useExclusivePopover(
  id: StudioPopoverId,
  open: boolean,
  close: () => void,
): void {
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open) return;
    announcePopoverOpen(id);
    const onCloseOthers = (event: Event) => {
      const detail = (event as CustomEvent<StudioClosePopoversDetail>).detail;
      if (shouldDismissPopover(id, detail?.except ?? null)) {
        closeRef.current();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeRef.current();
      }
    };
    window.addEventListener(STUDIO_CLOSE_POPOVERS_EVENT, onCloseOthers);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener(STUDIO_CLOSE_POPOVERS_EVENT, onCloseOthers);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [id, open]);
}

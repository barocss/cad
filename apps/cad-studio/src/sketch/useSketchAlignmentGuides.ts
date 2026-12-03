import { useState } from 'react';

export const SKETCH_ALIGNMENT_GUIDES_KEY = 'studio.sketch-alignment-guides';

/** Live H/V sketch alignment guides default to ON unless explicitly stored as `'off'`. */
export const parseSketchAlignmentGuides = (value: string | null): boolean => value !== 'off';

export function readSketchAlignmentGuides(storage: () => Pick<Storage, 'getItem'>): {
  enabled: boolean;
  persistent: boolean;
} {
  try {
    return {
      enabled: parseSketchAlignmentGuides(storage().getItem(SKETCH_ALIGNMENT_GUIDES_KEY)),
      persistent: true,
    };
  } catch {
    return { enabled: true, persistent: false };
  }
}

export function writeSketchAlignmentGuides(
  storage: () => Pick<Storage, 'setItem'>,
  enabled: boolean,
): boolean {
  try {
    storage().setItem(SKETCH_ALIGNMENT_GUIDES_KEY, enabled ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

const browserStorage = () => window.localStorage;

/**
 * Browser preference controlling live horizontal/vertical sketch alignment guides
 * (`sketchAlignmentGuides`, default `true`). Never serialized into documents or undo history.
 */
export function useSketchAlignmentGuides() {
  const [state, setState] = useState(() => readSketchAlignmentGuides(browserStorage));
  return {
    ...state,
    set(enabled: boolean) {
      setState({ enabled, persistent: writeSketchAlignmentGuides(browserStorage, enabled) });
    },
  };
}

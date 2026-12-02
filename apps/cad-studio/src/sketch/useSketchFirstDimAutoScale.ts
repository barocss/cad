import { useState } from 'react';

export const SKETCH_FIRST_DIM_AUTOSCALE_KEY = 'studio.sketch-first-dim-autoscale';

export const parseSketchFirstDimAutoScale = (value: string | null): boolean => value !== 'off';

export function readSketchFirstDimAutoScale(storage: () => Pick<Storage, 'getItem'>): {
  enabled: boolean;
  persistent: boolean;
} {
  try {
    return {
      enabled: parseSketchFirstDimAutoScale(storage().getItem(SKETCH_FIRST_DIM_AUTOSCALE_KEY)),
      persistent: true,
    };
  } catch {
    return { enabled: true, persistent: false };
  }
}

export function writeSketchFirstDimAutoScale(
  storage: () => Pick<Storage, 'setItem'>,
  enabled: boolean,
): boolean {
  try {
    storage().setItem(SKETCH_FIRST_DIM_AUTOSCALE_KEY, enabled ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

const browserStorage = () => window.localStorage;

/**
 * Browser preference controlling proportional auto-scaling when applying a sketch's
 * first driving dimensional constraint (`autoScaleSketchOnFirstDimension`, default `true`).
 */
export function useSketchFirstDimAutoScale() {
  const [state, setState] = useState(() => readSketchFirstDimAutoScale(browserStorage));
  return {
    ...state,
    set(enabled: boolean) {
      setState({ enabled, persistent: writeSketchFirstDimAutoScale(browserStorage, enabled) });
    },
  };
}

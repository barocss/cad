import { useState } from 'react';

export const QUICK_MEASUREMENT_KEY = 'studio.quick-measurement';

/** Quick measurement defaults to ON unless explicitly stored as `'off'`. */
export const parseQuickMeasurement = (value: string | null): boolean => value !== 'off';

export function readQuickMeasurementPreference(
  storage: () => Pick<Storage, 'getItem'>,
): { enabled: boolean; persistent: boolean } {
  try {
    return {
      enabled: parseQuickMeasurement(storage().getItem(QUICK_MEASUREMENT_KEY)),
      persistent: true,
    };
  } catch {
    return { enabled: true, persistent: false };
  }
}

export function writeQuickMeasurementPreference(
  storage: () => Pick<Storage, 'setItem'>,
  enabled: boolean,
): boolean {
  try {
    storage().setItem(QUICK_MEASUREMENT_KEY, enabled ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

const browserStorage = () => window.localStorage;

/** Origin-local viewport status preference (default ON), never serialized in the model or undo history. */
export function useQuickMeasurementPreference() {
  const [state, setState] = useState(() => readQuickMeasurementPreference(browserStorage));
  return {
    ...state,
    set(enabled: boolean) {
      setState({
        enabled,
        persistent: writeQuickMeasurementPreference(browserStorage, enabled),
      });
    },
  };
}

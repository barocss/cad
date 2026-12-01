import { useCallback, useRef, useState } from 'react';
import type { BodyResult, Vec3 } from '@barocss/cad-model/engine';
import {
  applyContactStopToMove,
  sanitizeClearanceMm,
  type ContactStopFeedback,
  type ContactStopSettings,
} from './gizmoContactStop';

export interface ContactStopController {
  readonly enabled: boolean;
  readonly clearanceMm: number;
  readonly settings: ContactStopSettings;
  readonly feedback: ContactStopFeedback | null;
  setEnabled(enabled: boolean): void;
  toggle(): void;
  setClearanceMm(value: number): void;
  clearFeedback(): void;
  resolveMove(input: {
    moving: BodyResult | readonly BodyResult[];
    obstacles: readonly BodyResult[];
    startOffset: Vec3;
    targetOffset: Vec3;
  }): Vec3;
}

/**
 * Independent controller for Collision-Aware Contact Stop during gizmo drags (#1186).
 * Uses refs alongside state so live pointer drag handlers always observe the latest
 * toggle and clearance margin without tearing down an active gizmo session.
 */
export function useContactStopController(): ContactStopController {
  const [enabled, setEnabledState] = useState(false);
  const [clearanceMm, setClearanceState] = useState(0);
  const [feedback, setFeedback] = useState<ContactStopFeedback | null>(null);

  const settingsRef = useRef<ContactStopSettings>({ enabled: false, clearanceMm: 0 });
  settingsRef.current = { enabled, clearanceMm };

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    settingsRef.current = { ...settingsRef.current, enabled: next };
    if (!next) setFeedback(null);
  }, []);

  const toggle = useCallback(() => {
    setEnabledState(current => {
      const next = !current;
      settingsRef.current = { ...settingsRef.current, enabled: next };
      if (!next) setFeedback(null);
      return next;
    });
  }, []);

  const setClearanceMm = useCallback((raw: number) => {
    const next = sanitizeClearanceMm(raw);
    setClearanceState(next);
    settingsRef.current = { ...settingsRef.current, clearanceMm: next };
  }, []);

  const clearFeedback = useCallback(() => {
    setFeedback(current => (current ? null : current));
  }, []);

  const resolveMove = useCallback((input: {
    moving: BodyResult | readonly BodyResult[];
    obstacles: readonly BodyResult[];
    startOffset: Vec3;
    targetOffset: Vec3;
  }): Vec3 => {
    const settings = settingsRef.current;
    if (!settings.enabled) {
      setFeedback(current => (current ? null : current));
      return input.targetOffset;
    }
    const result = applyContactStopToMove({ ...input, settings });
    setFeedback(result.feedback);
    return result.move;
  }, []);

  return {
    enabled,
    clearanceMm,
    settings: { enabled, clearanceMm },
    feedback,
    setEnabled,
    toggle,
    setClearanceMm,
    clearFeedback,
    resolveMove,
  };
}

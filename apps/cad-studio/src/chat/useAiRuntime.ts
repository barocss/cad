// Shared React hook for 3-mode AI runtime negotiation & persistence (#929).
// Used by both `App` (QuickstartOverlay) and `ChatPanel` / `useStudioChat` so runtime switches stay in sync.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { chatStatus, type ChatStatus } from './client';
import {
  negotiateAiRuntime,
  readAiRuntimeSettings,
  readDefaultTrialUrl,
  readTrialUsedTurns,
  recordTrialTurnUsed,
  writeAiRuntimeSettings,
  type ResolvedAiRuntime,
  type StoredAiRuntimeSettings,
} from './aiRuntime';

export interface AiRuntimeController {
  settings: StoredAiRuntimeSettings;
  localStatus: ChatStatus | null;
  probingLocal: boolean;
  resolved: ResolvedAiRuntime;
  updateSettings(next: StoredAiRuntimeSettings | ((prev: StoredAiRuntimeSettings) => StoredAiRuntimeSettings)): void;
  refreshLocalStatus(): Promise<ChatStatus>;
  markTrialTurnUsed(): void;
}

export function useAiRuntime(disabled = false): AiRuntimeController {
  const [settings, setSettingsState] = useState<StoredAiRuntimeSettings>(() => readAiRuntimeSettings());
  const [localStatus, setLocalStatus] = useState<ChatStatus | null>(null);
  const [probingLocal, setProbingLocal] = useState(!disabled);
  const [trialUsedTurns, setTrialUsedTurns] = useState<number>(() => readTrialUsedTurns());

  const refreshLocalStatus = useCallback(async () => {
    setProbingLocal(true);
    try {
      const next = await chatStatus();
      setLocalStatus(next);
      return next;
    } finally {
      setProbingLocal(false);
    }
  }, []);

  useEffect(() => {
    if (disabled) return;
    let live = true;
    chatStatus().then(next => {
      if (!live) return;
      setLocalStatus(next);
      setProbingLocal(false);
    });
    return () => { live = false; };
  }, [disabled]);

  const updateSettings = useCallback((next: StoredAiRuntimeSettings | ((prev: StoredAiRuntimeSettings) => StoredAiRuntimeSettings)) => {
    setSettingsState(prev => {
      const resolvedNext = typeof next === 'function' ? next(prev) : next;
      writeAiRuntimeSettings(resolvedNext);
      return resolvedNext;
    });
  }, []);

  const markTrialTurnUsed = useCallback(() => {
    setTrialUsedTurns(recordTrialTurnUsed());
  }, []);

  const resolved = useMemo(() => negotiateAiRuntime({
    settings,
    localStatus,
    defaultTrialUrl: readDefaultTrialUrl(),
    trialUsedTurns,
  }), [settings, localStatus, trialUsedTurns]);

  return {
    settings,
    localStatus,
    probingLocal,
    resolved,
    updateSettings,
    refreshLocalStatus,
    markTrialTurnUsed,
  };
}

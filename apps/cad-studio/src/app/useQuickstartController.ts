// Cohesive Quickstart state + AI runtime readiness hook (#929), keeping App.tsx surgical.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { chatStatus, type ChatStatus } from '../chat/client';
import {
  readRuntimePreference,
  resolveAiRuntime,
  subscribeRuntimePreference,
  type AiRuntimePreference,
} from '../chat/runtimeConfig';
import {
  isQuickstartDismissedOnStartup,
  type QuickstartCardSpec,
} from './quickstartPresets';

export interface QuickstartControllerOptions {
  doc: StudioDoc;
  dirty: boolean;
  blockedByMode: boolean;
  onLoadPreset(doc: StudioDoc, fileName: string): void;
  onOpenChat(): void;
  onSendPrompt(prompt: string): void;
  onOpenFile(file: File): void;
  onImportImage(file: File): void;
  onBlankSketch(): void;
}

export function useQuickstartController({
  doc,
  dirty,
  blockedByMode,
  onLoadPreset,
  onOpenChat,
  onSendPrompt,
  onOpenFile,
  onImportImage,
  onBlankSketch,
}: QuickstartControllerOptions) {
  const initialDocRef = useRef<StudioDoc>(doc);
  const [open, setOpen] = useState<boolean>(() => !isQuickstartDismissedOnStartup());
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [runtimePref, setRuntimePref] = useState<AiRuntimePreference>(() => readRuntimePreference());

  useEffect(() => {
    let live = true;
    void chatStatus().then(next => { if (live) setStatus(next); });
    return () => { live = false; };
  }, []);

  useEffect(() => subscribeRuntimePreference(() => setRuntimePref(readRuntimePreference())), []);

  // Auto-dismiss on first edit, document replacement, or workspace mode switch.
  useEffect(() => {
    if (!open) return;
    if (dirty || blockedByMode || doc !== initialDocRef.current) {
      setOpen(false);
    }
  }, [open, dirty, blockedByMode, doc]);

  const resolved = useMemo(() => resolveAiRuntime(runtimePref, status), [runtimePref, status]);

  const dismiss = useCallback(() => setOpen(false), []);
  const reopen = useCallback(() => {
    initialDocRef.current = doc;
    setOpen(true);
  }, [doc]);

  const selectCard = useCallback((card: QuickstartCardSpec) => {
    setOpen(false);
    if (card.kind === 'prompt-or-template') {
      if (resolved.canSend && card.aiPrompt) {
        onOpenChat();
        onSendPrompt(card.aiPrompt);
        return;
      }
      if (card.buildDoc) {
        onLoadPreset(card.buildDoc(), card.fileName ?? card.title);
      }
      return;
    }
    if (card.kind === 'template' && card.buildDoc) {
      onLoadPreset(card.buildDoc(), card.fileName ?? card.title);
      return;
    }
    if (card.kind === 'sketch') {
      onBlankSketch();
    }
  }, [resolved.canSend, onOpenChat, onSendPrompt, onLoadPreset, onBlankSketch]);

  const submitPrompt = useCallback((prompt: string) => {
    setOpen(false);
    onOpenChat();
    onSendPrompt(prompt);
  }, [onOpenChat, onSendPrompt]);

  const importFile = useCallback((file: File) => {
    setOpen(false);
    if (file.type.startsWith('image/')) {
      onImportImage(file);
      return;
    }
    onOpenFile(file);
  }, [onImportImage, onOpenFile]);

  const openRuntimeSetup = useCallback(() => {
    setOpen(false);
    onOpenChat();
  }, [onOpenChat]);

  return {
    open: open && !blockedByMode,
    aiReady: resolved.canSend,
    runtimeLabel: resolved.canSend ? resolved.badgeLabel : 'AI setup',
    dismiss,
    reopen,
    selectCard,
    submitPrompt,
    importFile,
    openRuntimeSetup,
  };
}

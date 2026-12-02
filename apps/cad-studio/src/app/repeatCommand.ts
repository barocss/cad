import { useCallback, useEffect, useState } from 'react';
import type { Command } from '@barocss/cad-model/app/commands';
import { DRAFT_EDIT } from '@barocss/cad-model/app/draftEdit';
import { EXTRUDE_END_FACE_EDIT } from '@barocss/cad-model/app/extrudeEndFacePick';
import { OFFSET_FACE_EDIT } from '@barocss/cad-model/app/offsetFaceEdit';
import { REVOLVE_AXIS_EDIT } from '@barocss/cad-model/app/revolveAxisEdit';
import type { SketchTool } from '@barocss/cad-model/sketch/types';
import { SHARED_HOLE_LAYOUT_EDIT } from './sharedHoleLayout';

export const REPEAT_LAST_COMMAND_ID = 'repeat-last-command';
export const REPEAT_SHORTCUT_KEY = 'studio.repeat-command-shortcut';
export const DEFAULT_REPEAT_SHORTCUT = 'Shift+R';

export interface RepeatableModelCommand {
  readonly kind: 'command';
  readonly commandId: string;
  readonly label: string;
  readonly icon: string;
}

export type RepeatableSketchAction =
  | { readonly kind: 'sketch-tool'; readonly tool: SketchTool; readonly label: string; readonly icon: string }
  | { readonly kind: 'sketch-construct'; readonly label: string; readonly icon: string };

export type RepeatableTarget = RepeatableModelCommand | RepeatableSketchAction;

export interface RepeatFeedback {
  readonly id: number;
  readonly label: string;
  readonly shortcut: string;
  readonly empty?: boolean;
}

export interface ParsedShortcut {
  readonly key: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

const NON_REPEATABLE_MODEL_IDS = new Set<string>([
  REPEAT_LAST_COMMAND_ID,
  'edit',
  'replace-face-edit',
  EXTRUDE_END_FACE_EDIT,
  REVOLVE_AXIS_EDIT,
  OFFSET_FACE_EDIT,
  DRAFT_EDIT,
  SHARED_HOLE_LAYOUT_EDIT,
  'show-hidden-under-cursor',
  'peek-hidden-under-cursor',
  'isolate-selection',
]);

const MODIFIER_ONLY_KEYS = new Set(['shift', 'control', 'ctrl', 'alt', 'option', 'meta', 'cmd', 'command', 'os']);
const DISALLOWED_UNMODIFIED_KEYS = new Set(['escape', 'esc', 'enter', 'return', 'tab', 'backspace', 'delete', ' ', 'space']);

/** Returns true when a Studio modeling/inspection command should be tracked for Repeat Last Command. */
export function isTrackableModelCommandId(commandId: string): boolean {
  return Boolean(commandId) && !NON_REPEATABLE_MODEL_IDS.has(commandId);
}

/** Returns true when a Sketch tool should be tracked for Repeat Last Command (excludes passive Select). */
export function isTrackableSketchTool(tool: SketchTool): boolean {
  return tool !== 'select';
}

function isFunctionKeyName(key: string): boolean {
  return /^f([1-9]|1[0-2])$/i.test(key);
}

function normalizeMainKeyToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (MODIFIER_ONLY_KEYS.has(lower)) return null;
  if (lower.length === 1 && /^[a-z0-9]$/i.test(lower)) return lower.toUpperCase();
  if (isFunctionKeyName(lower)) return lower.toUpperCase();
  if (/^[a-z0-9\-_[\];',./\\=`]+$/i.test(trimmed)) return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
  return null;
}

/** Parses a shortcut string such as `Shift+R`, `Alt+R`, `Ctrl+Shift+R`, or `F4`. */
export function parseShortcutBinding(spec: string): ParsedShortcut | null {
  if (typeof spec !== 'string') return null;
  const parts = spec.split('+').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  let shift = false;
  let ctrl = false;
  let alt = false;
  let meta = false;
  let mainKey: string | null = null;
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i].toLowerCase();
    const isLast = i === parts.length - 1;
    if (!isLast) {
      if (token === 'shift' || token === '⇧') { shift = true; continue; }
      if (token === 'ctrl' || token === 'control' || token === '⌃') { ctrl = true; continue; }
      if (token === 'alt' || token === 'option' || token === '⌥') { alt = true; continue; }
      if (token === 'meta' || token === 'cmd' || token === 'command' || token === '⌘') { meta = true; continue; }
      return null;
    }
    mainKey = normalizeMainKeyToken(parts[i]);
  }
  if (!mainKey) return null;
  const hasModifier = shift || ctrl || alt || meta;
  if (!hasModifier && !isFunctionKeyName(mainKey)) return null;
  if (!hasModifier && DISALLOWED_UNMODIFIED_KEYS.has(mainKey.toLowerCase())) return null;
  return { key: mainKey, shift, ctrl, alt, meta };
}

/** Formats a parsed or raw shortcut string in canonical `Shift+R` form. */
export function formatShortcutBinding(spec: string): string {
  const parsed = parseShortcutBinding(spec);
  if (!parsed) return DEFAULT_REPEAT_SHORTCUT;
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');
  parts.push(parsed.key);
  return parts.join('+');
}

/** Formats a shortcut concisely for Kbd pills (e.g. `⇧R`, `⌥R`, `F4`). */
export function formatShortcutKbd(spec: string): string {
  const parsed = parseShortcutBinding(spec);
  if (!parsed) return '⇧R';
  let prefix = '';
  if (parsed.ctrl) prefix += '⌃';
  if (parsed.alt) prefix += '⌥';
  if (parsed.shift) prefix += '⇧';
  if (parsed.meta) prefix += '⌘';
  return `${prefix}${parsed.key}`;
}

/** Checks whether a keyboard event matches the configured repeat shortcut. */
export function matchesShortcutEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
  spec: string,
): boolean {
  const parsed = parseShortcutBinding(spec);
  if (!parsed) return false;
  if (
    Boolean(event.shiftKey) !== parsed.shift
    || Boolean(event.ctrlKey) !== parsed.ctrl
    || Boolean(event.altKey) !== parsed.alt
    || Boolean(event.metaKey) !== parsed.meta
  ) {
    return false;
  }
  const target = parsed.key.toLowerCase();
  if (event.key.toLowerCase() === target) return true;
  if (/^[a-z]$/.test(target) && event.code === `Key${target.toUpperCase()}`) return true;
  if (/^[0-9]$/.test(target) && event.code === `Digit${target}`) return true;
  return false;
}

/** Captures a valid shortcut string from a live keydown event during shortcut rebinding. */
export function captureShortcutFromKeyEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
): string | null {
  const lower = event.key.toLowerCase();
  if (MODIFIER_ONLY_KEYS.has(lower) || lower === 'escape') return null;

  let keyToken: string | null = null;
  if (event.code && /^Key([A-Z])$/.test(event.code)) {
    keyToken = event.code.slice(3);
  } else if (event.code && /^Digit([0-9])$/.test(event.code)) {
    keyToken = event.code.slice(5);
  } else {
    keyToken = normalizeMainKeyToken(event.key);
  }
  if (!keyToken) return null;

  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  parts.push(keyToken);
  const candidate = parts.join('+');
  return parseShortcutBinding(candidate) ? formatShortcutBinding(candidate) : null;
}

export function sanitizeRepeatShortcut(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_REPEAT_SHORTCUT;
  return parseShortcutBinding(raw) ? formatShortcutBinding(raw) : DEFAULT_REPEAT_SHORTCUT;
}

export function readRepeatShortcut(storage?: Pick<Storage, 'getItem'> | null): string {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = target?.getItem(REPEAT_SHORTCUT_KEY);
    return sanitizeRepeatShortcut(raw);
  } catch {
    return DEFAULT_REPEAT_SHORTCUT;
  }
}

export function writeRepeatShortcut(shortcut: string, storage?: Pick<Storage, 'setItem'> | null): boolean {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    target?.setItem(REPEAT_SHORTCUT_KEY, sanitizeRepeatShortcut(shortcut));
    return true;
  } catch {
    return false;
  }
}

export interface RepeatShortcutPreferenceState {
  readonly shortcut: string;
  readonly persistent: boolean;
  setShortcut: (next: string) => void;
  resetShortcut: () => void;
}

export function useRepeatShortcutPreference(): RepeatShortcutPreferenceState {
  const [shortcut, setShortcutState] = useState<string>(() => readRepeatShortcut());
  const [persistent, setPersistent] = useState(true);

  const setShortcut = useCallback((next: string) => {
    const clean = sanitizeRepeatShortcut(next);
    setShortcutState(clean);
    setPersistent(writeRepeatShortcut(clean));
  }, []);

  const resetShortcut = useCallback(() => {
    setShortcut(DEFAULT_REPEAT_SHORTCUT);
  }, [setShortcut]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === REPEAT_SHORTCUT_KEY) setShortcutState(readRepeatShortcut());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return { shortcut, persistent, setShortcut, resetShortcut };
}

/** Builds the dynamic Command Palette entry that surfaces and executes Repeat Last Command. */
export function createRepeatLastCommandEntry(lastTarget: RepeatableTarget | null, shortcut: string): Command {
  const formatted = formatShortcutBinding(shortcut);
  return {
    id: REPEAT_LAST_COMMAND_ID,
    label: lastTarget ? `Repeat: ${lastTarget.label}` : 'Repeat last command',
    icon: lastTarget?.icon ?? 'restart_alt',
    shortcut: formatShortcutKbd(formatted),
    group: 'modify',
    keywords: lastTarget
      ? `repeat last command again previous ${lastTarget.label} ${formatted}`
      : `repeat last command again previous ${formatted}`,
    hint: lastTarget
      ? `Re-invoke ${lastTarget.label} (${formatted})`
      : `Re-invoke the last modeling or sketch command (${formatted})`,
    available: () => (lastTarget ? { ok: true } : { ok: false, reason: 'Run a modeling or sketch command first.' }),
  };
}

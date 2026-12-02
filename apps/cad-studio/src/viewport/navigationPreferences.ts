import { useCallback, useEffect, useState } from 'react';

export const NAVIGATION_PREFERENCES_KEY = 'studio.navigation-preferences';

export type NavigationPresetId =
  | 'default'
  | 'fusion'
  | 'solidworks'
  | 'blender'
  | 'creo'
  | 'nx'
  | 'alias'
  | 'maya';

export type NavigationAction = 'orbit' | 'pan' | 'zoom' | 'nothing';
export type MouseButtonName = 'left' | 'middle' | 'right';
export type OrbitAroundMode = 'view-center' | 'cursor-point' | 'origin';

export interface ViewAngleLock {
  yaw: boolean;
  pitch: boolean;
  roll: boolean;
}

export interface ButtonMappingRule {
  button: MouseButtonName;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  action: NavigationAction;
}

export interface NavigationPreferences {
  preset: NavigationPresetId;
  /** Per-(button, modifier) overrides applied on top of the active preset. */
  overrides: ButtonMappingRule[];
  /** Quaternion trackball orbit smoothly past poles without gimbal lock. */
  freeOrbit: boolean;
  /** Anchor point used when orbiting the viewport camera. */
  orbitAround: OrbitAroundMode;
  /** Axes locked during interactive orbit gestures. */
  viewAngleLock: ViewAngleLock;
  /** Hold Space + Left-drag to Pan when not typing into an input field. */
  spaceToPan: boolean;
}

export interface NavigationPresetDefinition {
  id: NavigationPresetId;
  label: string;
  summary: string;
  bindings: readonly ButtonMappingRule[];
}

export const NAVIGATION_PRESETS: readonly NavigationPresetDefinition[] = [
  {
    id: 'default',
    label: 'Default',
    summary: 'Right drag orbit · Middle or Shift+Right pan · Alt+Left orbit',
    bindings: [
      { button: 'right', action: 'orbit' },
      { button: 'left', alt: true, action: 'orbit' },
      { button: 'middle', action: 'pan' },
      { button: 'right', shift: true, action: 'pan' },
    ],
  },
  {
    id: 'fusion',
    label: 'Fusion',
    summary: 'Middle pan · Shift+Middle orbit · Ctrl+Middle zoom',
    bindings: [
      { button: 'middle', action: 'pan' },
      { button: 'middle', shift: true, action: 'orbit' },
      { button: 'middle', ctrl: true, action: 'zoom' },
      { button: 'left', shift: true, alt: true, action: 'orbit' },
    ],
  },
  {
    id: 'solidworks',
    label: 'SolidWorks',
    summary: 'Middle orbit · Ctrl+Middle pan · Shift+Middle zoom',
    bindings: [
      { button: 'middle', action: 'orbit' },
      { button: 'middle', ctrl: true, action: 'pan' },
      { button: 'middle', shift: true, action: 'zoom' },
    ],
  },
  {
    id: 'blender',
    label: 'Blender',
    summary: 'Middle orbit · Shift+Middle pan · Ctrl+Middle zoom',
    bindings: [
      { button: 'middle', action: 'orbit' },
      { button: 'middle', shift: true, action: 'pan' },
      { button: 'middle', ctrl: true, action: 'zoom' },
      { button: 'left', alt: true, action: 'orbit' },
    ],
  },
  {
    id: 'creo',
    label: 'Creo',
    summary: 'Middle orbit · Shift+Middle pan · Ctrl+Middle zoom',
    bindings: [
      { button: 'middle', action: 'orbit' },
      { button: 'middle', shift: true, action: 'pan' },
      { button: 'middle', ctrl: true, action: 'zoom' },
    ],
  },
  {
    id: 'nx',
    label: 'NX',
    summary: 'Middle orbit · Shift/Alt+Middle pan · Ctrl+Middle zoom',
    bindings: [
      { button: 'middle', action: 'orbit' },
      { button: 'middle', shift: true, action: 'pan' },
      { button: 'middle', alt: true, action: 'pan' },
      { button: 'middle', ctrl: true, action: 'zoom' },
    ],
  },
  {
    id: 'alias',
    label: 'Alias',
    summary: 'Shift+Alt+Left orbit · Shift+Alt+Middle pan · Shift+Alt+Right zoom',
    bindings: [
      { button: 'left', shift: true, alt: true, action: 'orbit' },
      { button: 'middle', shift: true, alt: true, action: 'pan' },
      { button: 'right', shift: true, alt: true, action: 'zoom' },
      { button: 'left', alt: true, action: 'orbit' },
      { button: 'middle', alt: true, action: 'pan' },
      { button: 'right', alt: true, action: 'zoom' },
    ],
  },
  {
    id: 'maya',
    label: 'Maya',
    summary: 'Alt+Left orbit · Alt+Middle pan · Alt+Right zoom',
    bindings: [
      { button: 'left', alt: true, action: 'orbit' },
      { button: 'middle', alt: true, action: 'pan' },
      { button: 'right', alt: true, action: 'zoom' },
    ],
  },
];

const PRESET_MAP = new Map<NavigationPresetId, NavigationPresetDefinition>(
  NAVIGATION_PRESETS.map(p => [p.id, p]),
);

export const DEFAULT_VIEW_ANGLE_LOCK: ViewAngleLock = {
  yaw: false,
  pitch: false,
  roll: false,
};

export const DEFAULT_NAVIGATION_PREFERENCES: NavigationPreferences = {
  preset: 'default',
  overrides: [],
  freeOrbit: false,
  orbitAround: 'view-center',
  viewAngleLock: { ...DEFAULT_VIEW_ANGLE_LOCK },
  spaceToPan: true,
};

export interface PointerGestureInput {
  button: number | MouseButtonName;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  spaceHeld?: boolean;
}

export function mouseButtonName(button: number | MouseButtonName): MouseButtonName | null {
  if (button === 'left' || button === 'middle' || button === 'right') return button;
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return null;
}

export function normalizeButtonRule(rule: ButtonMappingRule): ButtonMappingRule {
  return {
    button: rule.button,
    shift: Boolean(rule.shift),
    ctrl: Boolean(rule.ctrl),
    alt: Boolean(rule.alt),
    action: rule.action,
  };
}

export function buttonRuleKey(rule: Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>): string {
  return `${rule.button}:${rule.shift ? 1 : 0}:${rule.ctrl ? 1 : 0}:${rule.alt ? 1 : 0}`;
}

export function formatButtonRuleCombo(rule: Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>): string {
  const parts: string[] = [];
  if (rule.ctrl) parts.push('Ctrl');
  if (rule.alt) parts.push('Alt');
  if (rule.shift) parts.push('Shift');
  const buttonLabel = rule.button === 'left' ? 'Left drag' : rule.button === 'middle' ? 'Middle drag' : 'Right drag';
  parts.push(buttonLabel);
  return parts.join('+');
}

export function presetDefinitionOf(id: NavigationPresetId): NavigationPresetDefinition {
  return PRESET_MAP.get(id) ?? NAVIGATION_PRESETS[0];
}

export function resolveEffectiveBindings(prefs: Pick<NavigationPreferences, 'preset' | 'overrides'>): ButtonMappingRule[] {
  const preset = presetDefinitionOf(prefs.preset);
  const byKey = new Map<string, ButtonMappingRule>();
  for (const rule of preset.bindings) {
    const norm = normalizeButtonRule(rule);
    byKey.set(buttonRuleKey(norm), norm);
  }
  for (const override of prefs.overrides) {
    const norm = normalizeButtonRule(override);
    byKey.set(buttonRuleKey(norm), norm);
  }
  return [...byKey.values()];
}

export function withButtonOverride(
  prefs: NavigationPreferences,
  rule: ButtonMappingRule,
): NavigationPreferences {
  const norm = normalizeButtonRule(rule);
  const key = buttonRuleKey(norm);
  const preset = presetDefinitionOf(prefs.preset);
  const presetMatch = preset.bindings.find(b => buttonRuleKey(normalizeButtonRule(b)) === key);
  const rest = prefs.overrides.filter(o => buttonRuleKey(normalizeButtonRule(o)) !== key);
  // Omit redundant override if it already matches the active preset's action (or unmapped 'nothing').
  const matchesPreset = presetMatch ? presetMatch.action === norm.action : norm.action === 'nothing';
  return {
    ...prefs,
    overrides: matchesPreset ? rest : [...rest, norm],
  };
}

export function withoutButtonOverride(
  prefs: NavigationPreferences,
  rule: Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>,
): NavigationPreferences {
  const key = buttonRuleKey(rule);
  return {
    ...prefs,
    overrides: prefs.overrides.filter(o => buttonRuleKey(normalizeButtonRule(o)) !== key),
  };
}

/**
 * Resolves a mouse/trackpad drag gesture to a navigation action.
 * Space-hold + Left-drag takes precedence whenever `spaceToPan` is enabled.
 * Exact (button, shift, ctrl, alt) overrides take precedence over preset rules.
 */
export function resolvePointerNavigationAction(
  prefs: NavigationPreferences,
  input: PointerGestureInput,
): NavigationAction {
  const button = mouseButtonName(input.button);
  if (!button) return 'nothing';
  if (input.spaceHeld && prefs.spaceToPan && button === 'left') return 'pan';

  const comboKey = buttonRuleKey({
    button,
    shift: Boolean(input.shiftKey),
    ctrl: Boolean(input.ctrlKey),
    alt: Boolean(input.altKey),
  });

  for (const override of prefs.overrides) {
    if (buttonRuleKey(normalizeButtonRule(override)) === comboKey) return override.action;
  }
  const preset = presetDefinitionOf(prefs.preset);
  for (const binding of preset.bindings) {
    if (buttonRuleKey(normalizeButtonRule(binding)) === comboKey) return binding.action;
  }
  return 'nothing';
}

function isPresetId(value: unknown): value is NavigationPresetId {
  return typeof value === 'string' && PRESET_MAP.has(value as NavigationPresetId);
}

function isNavigationAction(value: unknown): value is NavigationAction {
  return value === 'orbit' || value === 'pan' || value === 'zoom' || value === 'nothing';
}

function isOrbitAroundMode(value: unknown): value is OrbitAroundMode {
  return value === 'view-center' || value === 'cursor-point' || value === 'origin';
}

export function sanitizeNavigationPreferences(raw: unknown): NavigationPreferences {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_NAVIGATION_PREFERENCES,
      overrides: [],
      viewAngleLock: { ...DEFAULT_VIEW_ANGLE_LOCK },
    };
  }
  const obj = raw as Record<string, unknown>;
  const preset: NavigationPresetId = isPresetId(obj.preset) ? obj.preset : 'default';
  const overrides: ButtonMappingRule[] = [];
  if (Array.isArray(obj.overrides)) {
    const seen = new Set<string>();
    for (const item of obj.overrides) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const button = mouseButtonName(entry.button as MouseButtonName);
      if (!button || !isNavigationAction(entry.action)) continue;
      const norm = normalizeButtonRule({
        button,
        shift: Boolean(entry.shift),
        ctrl: Boolean(entry.ctrl),
        alt: Boolean(entry.alt),
        action: entry.action,
      });
      const key = buttonRuleKey(norm);
      if (seen.has(key)) continue;
      seen.add(key);
      overrides.push(norm);
    }
  }
  const lockObj = obj.viewAngleLock && typeof obj.viewAngleLock === 'object'
    ? obj.viewAngleLock as Record<string, unknown>
    : {};
  return {
    preset,
    overrides,
    freeOrbit: Boolean(obj.freeOrbit),
    orbitAround: isOrbitAroundMode(obj.orbitAround) ? obj.orbitAround : 'view-center',
    viewAngleLock: {
      yaw: Boolean(lockObj.yaw),
      pitch: Boolean(lockObj.pitch),
      roll: Boolean(lockObj.roll),
    },
    spaceToPan: obj.spaceToPan === undefined ? true : Boolean(obj.spaceToPan),
  };
}

export function readNavigationPreferences(storage?: Pick<Storage, 'getItem'> | null): NavigationPreferences {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = target?.getItem(NAVIGATION_PREFERENCES_KEY);
    if (!raw) return sanitizeNavigationPreferences(null);
    return sanitizeNavigationPreferences(JSON.parse(raw));
  } catch {
    return sanitizeNavigationPreferences(null);
  }
}

export function writeNavigationPreferences(
  prefs: NavigationPreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    target?.setItem(NAVIGATION_PREFERENCES_KEY, JSON.stringify(sanitizeNavigationPreferences(prefs)));
    return true;
  } catch {
    return false;
  }
}

export interface NavigationPreferencesState {
  preferences: NavigationPreferences;
  persistent: boolean;
  setPreferences: (next: NavigationPreferences | ((prev: NavigationPreferences) => NavigationPreferences)) => void;
  setPreset: (preset: NavigationPresetId) => void;
  setFreeOrbit: (freeOrbit: boolean) => void;
  setOrbitAround: (mode: OrbitAroundMode) => void;
  setViewAngleLock: (axis: keyof ViewAngleLock, locked: boolean) => void;
  setSpaceToPan: (spaceToPan: boolean) => void;
  setButtonOverride: (rule: ButtonMappingRule) => void;
  clearButtonOverride: (rule: Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>) => void;
  resetOverrides: () => void;
}

export function useNavigationPreferences(): NavigationPreferencesState {
  const [preferences, setState] = useState<NavigationPreferences>(() => readNavigationPreferences());
  const [persistent, setPersistent] = useState(true);

  const commit = useCallback((next: NavigationPreferences) => {
    const clean = sanitizeNavigationPreferences(next);
    setState(clean);
    setPersistent(writeNavigationPreferences(clean));
  }, []);

  const setPreferences = useCallback(
    (next: NavigationPreferences | ((prev: NavigationPreferences) => NavigationPreferences)) => {
      setState(prev => {
        const raw = typeof next === 'function' ? next(prev) : next;
        const clean = sanitizeNavigationPreferences(raw);
        setPersistent(writeNavigationPreferences(clean));
        return clean;
      });
    },
    [],
  );

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === NAVIGATION_PREFERENCES_KEY) setState(readNavigationPreferences());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setPreset = useCallback((preset: NavigationPresetId) => {
    setPreferences(prev => ({ ...prev, preset }));
  }, [setPreferences]);

  const setFreeOrbit = useCallback((freeOrbit: boolean) => {
    setPreferences(prev => ({ ...prev, freeOrbit }));
  }, [setPreferences]);

  const setOrbitAround = useCallback((orbitAround: OrbitAroundMode) => {
    setPreferences(prev => ({ ...prev, orbitAround }));
  }, [setPreferences]);

  const setViewAngleLock = useCallback((axis: keyof ViewAngleLock, locked: boolean) => {
    setPreferences(prev => ({
      ...prev,
      viewAngleLock: { ...prev.viewAngleLock, [axis]: locked },
    }));
  }, [setPreferences]);

  const setSpaceToPan = useCallback((spaceToPan: boolean) => {
    setPreferences(prev => ({ ...prev, spaceToPan }));
  }, [setPreferences]);

  const setButtonOverride = useCallback((rule: ButtonMappingRule) => {
    setPreferences(prev => withButtonOverride(prev, rule));
  }, [setPreferences]);

  const clearButtonOverride = useCallback((rule: Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>) => {
    setPreferences(prev => withoutButtonOverride(prev, rule));
  }, [setPreferences]);

  const resetOverrides = useCallback(() => {
    commit({ ...preferences, overrides: [] });
  }, [commit, preferences]);

  return {
    preferences,
    persistent,
    setPreferences,
    setPreset,
    setFreeOrbit,
    setOrbitAround,
    setViewAngleLock,
    setSpaceToPan,
    setButtonOverride,
    clearButtonOverride,
    resetOverrides,
  };
}

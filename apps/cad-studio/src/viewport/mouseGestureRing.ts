import { useCallback, useEffect, useState } from 'react';
import {
  mouseButtonName,
  resolvePointerNavigationAction,
  type NavigationPreferences,
  type PointerGestureInput,
} from './navigationPreferences';

export const MOUSE_GESTURE_PREFERENCES_KEY = 'studio.mouse-gesture-preferences';

export const GESTURE_OPEN_THRESHOLD_PX = 10;
export const GESTURE_DEADZONE_RADIUS_PX = 24;
export const GESTURE_RING_INNER_RADIUS_PX = 28;
export const GESTURE_RING_OUTER_RADIUS_PX = 112;
export const GESTURE_RING_LABEL_RADIUS_PX = 74;

export type GestureSectorCount = 4 | 8;
export type GestureContextMode = 'model' | 'sketch';
export type GestureTriggerMode = 'auto' | 'right-drag' | 'alt-right-drag' | 'shift-right-drag';

export type ModelGestureActionId =
  | 'sketch'
  | 'extrude'
  | 'fillet'
  | 'chamfer'
  | 'hole'
  | 'shell'
  | 'measure'
  | 'view-iso'
  | 'view-fit'
  | 'view-top'
  | 'view-front'
  | 'view-right'
  | 'revolve'
  | 'box'
  | 'cylinder'
  | 'loft'
  | 'pipe'
  | 'thin-extrude'
  | 'offset-face'
  | 'mirror'
  | 'linear-pattern'
  | 'circular-pattern'
  | 'union'
  | 'difference'
  | 'intersect'
  | 'split'
  | 'draft'
  | 'duplicate'
  | 'interference'
  | 'repeat-last-command';

export type SketchGestureActionId =
  | 'sketch-line'
  | 'sketch-rectangle'
  | 'sketch-circle'
  | 'sketch-arc'
  | 'sketch-carc'
  | 'sketch-slot'
  | 'sketch-ellipse'
  | 'sketch-spline'
  | 'sketch-bezier'
  | 'sketch-dimension'
  | 'sketch-trim'
  | 'sketch-extend'
  | 'sketch-split'
  | 'sketch-select'
  | 'sketch-construction'
  | 'sketch-fit'
  | 'sketch-finish'
  | 'extrude';

export type GestureActionId = ModelGestureActionId | SketchGestureActionId;

export interface GestureCommandDescriptor {
  readonly id: GestureActionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: string;
  readonly category: string;
  readonly contexts: readonly GestureContextMode[];
}

export const GESTURE_COMMAND_CATALOG: readonly GestureCommandDescriptor[] = [
  // 3D Modeling & View commands
  { id: 'sketch', label: 'Sketch', shortLabel: 'Sketch', icon: 'cad-sketch', category: 'Create', contexts: ['model'] },
  { id: 'extrude', label: 'Extrude', shortLabel: 'Extrude', icon: 'cad-extrude', category: 'Create', contexts: ['model', 'sketch'] },
  { id: 'revolve', label: 'Revolve', shortLabel: 'Revolve', icon: 'cad-revolve', category: 'Create', contexts: ['model'] },
  { id: 'hole', label: 'Hole', shortLabel: 'Hole', icon: 'cad-hole', category: 'Create', contexts: ['model'] },
  { id: 'box', label: 'Box', shortLabel: 'Box', icon: 'cad-box', category: 'Create', contexts: ['model'] },
  { id: 'cylinder', label: 'Cylinder', shortLabel: 'Cylinder', icon: 'cad-cylinder', category: 'Create', contexts: ['model'] },
  { id: 'loft', label: 'Loft', shortLabel: 'Loft', icon: 'cad-loft', category: 'Create', contexts: ['model'] },
  { id: 'pipe', label: 'Pipe', shortLabel: 'Pipe', icon: 'cad-sweep', category: 'Create', contexts: ['model'] },
  { id: 'thin-extrude', label: 'Thin Extrude', shortLabel: 'Thin Ext', icon: 'cad-thin-extrude', category: 'Create', contexts: ['model'] },
  { id: 'fillet', label: 'Fillet', shortLabel: 'Fillet', icon: 'cad-fillet', category: 'Modify', contexts: ['model'] },
  { id: 'chamfer', label: 'Chamfer', shortLabel: 'Chamfer', icon: 'cad-chamfer', category: 'Modify', contexts: ['model'] },
  { id: 'shell', label: 'Shell', shortLabel: 'Shell', icon: 'cad-shell', category: 'Modify', contexts: ['model'] },
  { id: 'offset-face', label: 'Offset Face', shortLabel: 'Offset', icon: 'cad-offset-face', category: 'Modify', contexts: ['model'] },
  { id: 'draft', label: 'Draft', shortLabel: 'Draft', icon: 'cad-draft', category: 'Modify', contexts: ['model'] },
  { id: 'split', label: 'Split', shortLabel: 'Split', icon: 'cad-split', category: 'Modify', contexts: ['model'] },
  { id: 'mirror', label: 'Mirror', shortLabel: 'Mirror', icon: 'cad-mirror', category: 'Pattern', contexts: ['model'] },
  { id: 'duplicate', label: 'Duplicate', shortLabel: 'Duplicate', icon: 'cad-duplicate', category: 'Pattern', contexts: ['model'] },
  { id: 'linear-pattern', label: 'Linear Pattern', shortLabel: 'Linear', icon: 'cad-pattern-linear', category: 'Pattern', contexts: ['model'] },
  { id: 'circular-pattern', label: 'Circular Pattern', shortLabel: 'Circular', icon: 'cad-pattern-circular', category: 'Pattern', contexts: ['model'] },
  { id: 'union', label: 'Union', shortLabel: 'Union', icon: 'cad-union', category: 'Combine', contexts: ['model'] },
  { id: 'difference', label: 'Subtract', shortLabel: 'Subtract', icon: 'cad-subtract', category: 'Combine', contexts: ['model'] },
  { id: 'intersect', label: 'Intersect', shortLabel: 'Intersect', icon: 'cad-intersect', category: 'Combine', contexts: ['model'] },
  { id: 'measure', label: 'Measure', shortLabel: 'Measure', icon: 'cad-measure', category: 'Inspect', contexts: ['model'] },
  { id: 'interference', label: 'Interference', shortLabel: 'Clash', icon: 'cad-interference', category: 'Inspect', contexts: ['model'] },
  { id: 'view-iso', label: 'Isometric View', shortLabel: 'Iso', icon: 'view_in_ar', category: 'View', contexts: ['model'] },
  { id: 'view-fit', label: 'Fit All', shortLabel: 'Fit', icon: 'fit_screen', category: 'View', contexts: ['model'] },
  { id: 'view-top', label: 'Top View', shortLabel: 'Top', icon: 'crop_square', category: 'View', contexts: ['model'] },
  { id: 'view-front', label: 'Front View', shortLabel: 'Front', icon: 'crop_square', category: 'View', contexts: ['model'] },
  { id: 'view-right', label: 'Right View', shortLabel: 'Right', icon: 'crop_square', category: 'View', contexts: ['model'] },
  { id: 'repeat-last-command', label: 'Repeat Last Command', shortLabel: 'Repeat', icon: 'restart_alt', category: 'General', contexts: ['model'] },

  // Sketch-context commands
  { id: 'sketch-line', label: 'Line', shortLabel: 'Line', icon: 'cad-sk-line', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-rectangle', label: 'Rectangle', shortLabel: 'Rect', icon: 'cad-sk-rect', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-circle', label: 'Circle', shortLabel: 'Circle', icon: 'cad-sk-circle', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-arc', label: 'Arc', shortLabel: 'Arc', icon: 'cad-sk-arc', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-carc', label: 'Centre Arc', shortLabel: 'C-Arc', icon: 'cad-sk-carc', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-slot', label: 'Slot', shortLabel: 'Slot', icon: 'cad-sk-slot', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-ellipse', label: 'Ellipse', shortLabel: 'Ellipse', icon: 'cad-sk-ellipse', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-spline', label: 'Spline', shortLabel: 'Spline', icon: 'cad-sk-spline', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-bezier', label: 'Bézier', shortLabel: 'Bézier', icon: 'cad-sk-bezier', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-dimension', label: 'Dimension', shortLabel: 'Dim', icon: 'cad-sk-dim', category: 'Constrain', contexts: ['sketch'] },
  { id: 'sketch-trim', label: 'Trim', shortLabel: 'Trim', icon: 'cad-sk-trim', category: 'Modify', contexts: ['sketch'] },
  { id: 'sketch-extend', label: 'Extend', shortLabel: 'Extend', icon: 'cad-sk-extend', category: 'Modify', contexts: ['sketch'] },
  { id: 'sketch-split', label: 'Split', shortLabel: 'Split', icon: 'cad-sk-split', category: 'Modify', contexts: ['sketch'] },
  { id: 'sketch-select', label: 'Select', shortLabel: 'Select', icon: 'cad-sk-select', category: 'Select', contexts: ['sketch'] },
  { id: 'sketch-construction', label: 'Toggle Construction', shortLabel: 'Constr', icon: 'cad-sk-construction', category: 'Draw', contexts: ['sketch'] },
  { id: 'sketch-fit', label: 'Fit Sketch', shortLabel: 'Fit', icon: 'fit_screen', category: 'View', contexts: ['sketch'] },
  { id: 'sketch-finish', label: 'Finish Sketch', shortLabel: 'Finish', icon: 'check', category: 'Session', contexts: ['sketch'] },
];

const CATALOG_MAP = new Map<GestureActionId, GestureCommandDescriptor>(
  GESTURE_COMMAND_CATALOG.map(entry => [entry.id, entry]),
);

export const DEFAULT_MODEL_GESTURE_SLOTS_8: readonly ModelGestureActionId[] = [
  'sketch',
  'extrude',
  'fillet',
  'chamfer',
  'hole',
  'shell',
  'measure',
  'view-iso',
];

export const DEFAULT_MODEL_GESTURE_SLOTS_4: readonly ModelGestureActionId[] = [
  'sketch',
  'extrude',
  'fillet',
  'measure',
];

export const DEFAULT_SKETCH_GESTURE_SLOTS_8: readonly SketchGestureActionId[] = [
  'sketch-line',
  'sketch-rectangle',
  'sketch-circle',
  'sketch-arc',
  'sketch-dimension',
  'sketch-trim',
  'sketch-select',
  'sketch-finish',
];

export const DEFAULT_SKETCH_GESTURE_SLOTS_4: readonly SketchGestureActionId[] = [
  'sketch-line',
  'sketch-rectangle',
  'sketch-circle',
  'sketch-dimension',
];

export interface MouseGesturePreferences {
  readonly enabled: boolean;
  readonly sectorCount: GestureSectorCount;
  readonly trigger: GestureTriggerMode;
  readonly modelSlots4: readonly ModelGestureActionId[];
  readonly modelSlots8: readonly ModelGestureActionId[];
  readonly sketchSlots4: readonly SketchGestureActionId[];
  readonly sketchSlots8: readonly SketchGestureActionId[];
}

export const DEFAULT_MOUSE_GESTURE_PREFERENCES: MouseGesturePreferences = {
  enabled: true,
  sectorCount: 8,
  trigger: 'auto',
  modelSlots4: [...DEFAULT_MODEL_GESTURE_SLOTS_4],
  modelSlots8: [...DEFAULT_MODEL_GESTURE_SLOTS_8],
  sketchSlots4: [...DEFAULT_SKETCH_GESTURE_SLOTS_4],
  sketchSlots8: [...DEFAULT_SKETCH_GESTURE_SLOTS_8],
};

export interface GestureSectorDirection {
  readonly index: number;
  readonly compass: string;
  readonly label: string;
}

const DIRECTIONS_8: readonly GestureSectorDirection[] = [
  { index: 0, compass: 'N', label: 'Top (12h)' },
  { index: 1, compass: 'NE', label: 'Top-Right' },
  { index: 2, compass: 'E', label: 'Right (3h)' },
  { index: 3, compass: 'SE', label: 'Bottom-Right' },
  { index: 4, compass: 'S', label: 'Bottom (6h)' },
  { index: 5, compass: 'SW', label: 'Bottom-Left' },
  { index: 6, compass: 'W', label: 'Left (9h)' },
  { index: 7, compass: 'NW', label: 'Top-Left' },
];

const DIRECTIONS_4: readonly GestureSectorDirection[] = [
  { index: 0, compass: 'N', label: 'Top (12h)' },
  { index: 1, compass: 'E', label: 'Right (3h)' },
  { index: 2, compass: 'S', label: 'Bottom (6h)' },
  { index: 3, compass: 'W', label: 'Left (9h)' },
];

export function gestureSectorDirections(sectorCount: GestureSectorCount): readonly GestureSectorDirection[] {
  return sectorCount === 4 ? DIRECTIONS_4 : DIRECTIONS_8;
}

export function gestureCommandDescriptorOf(id: GestureActionId): GestureCommandDescriptor | undefined {
  return CATALOG_MAP.get(id);
}

export function gestureCatalogForContext(context: GestureContextMode): GestureCommandDescriptor[] {
  return GESTURE_COMMAND_CATALOG.filter(entry => entry.contexts.includes(context));
}

export function activeGestureSlots(
  prefs: MouseGesturePreferences,
  context: GestureContextMode,
): readonly GestureActionId[] {
  if (context === 'sketch') {
    return prefs.sectorCount === 4 ? prefs.sketchSlots4 : prefs.sketchSlots8;
  }
  return prefs.sectorCount === 4 ? prefs.modelSlots4 : prefs.modelSlots8;
}

/** Returns true when pointer movement has passed the activation threshold to show the ring. */
export function shouldOpenGestureRing(
  dx: number,
  dy: number,
  openThreshold = GESTURE_OPEN_THRESHOLD_PX,
): boolean {
  return Math.hypot(dx, dy) >= openThreshold;
}

/**
 * Computes the highlighted sector index (`0..sectorCount-1` clockwise starting at North/12 o'clock)
 * or `null` when pointer distance from center is inside the deadzone radius.
 */
export function computeGestureSectorIndex(
  dx: number,
  dy: number,
  sectorCount: GestureSectorCount,
  deadzoneRadius = GESTURE_DEADZONE_RADIUS_PX,
): number | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.hypot(dx, dy) < deadzoneRadius) return null;
  const angleDeg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const step = 360 / sectorCount;
  return Math.floor(((angleDeg + step / 2) % 360) / step) % sectorCount;
}

/** Returns clockwise angular bounds (0° = North / 12 o'clock) for a radial sector. */
export function sectorAngleBounds(
  index: number,
  sectorCount: GestureSectorCount,
): { centerDeg: number; startDeg: number; endDeg: number } {
  const step = 360 / sectorCount;
  const centerDeg = index * step;
  return { centerDeg, startDeg: centerDeg - step / 2, endDeg: centerDeg + step / 2 };
}

/** Returns center offset `[x, y]` relative to ring origin for placing a sector icon/label. */
export function sectorCenterPoint(
  index: number,
  sectorCount: GestureSectorCount,
  radius: number,
): { x: number; y: number } {
  const rad = (index * (360 / sectorCount) * Math.PI) / 180;
  return { x: Math.sin(rad) * radius, y: -Math.cos(rad) * radius };
}

/** Builds an SVG path string for one annular sector wedge (0° = North, clockwise). */
export function describeAnnularWedgePath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number,
): string {
  const toPoint = (deg: number, r: number) => {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)] as const;
  };
  const [ox0, oy0] = toPoint(startDeg, outerRadius);
  const [ox1, oy1] = toPoint(endDeg, outerRadius);
  const [ix1, iy1] = toPoint(endDeg, innerRadius);
  const [ix0, iy0] = toPoint(startDeg, innerRadius);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return [
    `M ${ox0.toFixed(2)} ${oy0.toFixed(2)}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix0.toFixed(2)} ${iy0.toFixed(2)}`,
    'Z',
  ].join(' ');
}

export interface GestureTriggerGuard {
  readonly placing?: boolean;
  readonly cage?: boolean;
  readonly focusPick?: boolean;
  readonly disabled?: boolean;
}

/**
 * Determines whether a right-button pointerdown should arm the Mouse Gesture Ring without
 * breaking any active #1340 CAD navigation preset or custom button mapping.
 */
export function canTriggerMouseGestureRing(
  gesturePrefs: MouseGesturePreferences,
  navPrefs: NavigationPreferences,
  input: PointerGestureInput,
  guard: GestureTriggerGuard = {},
): boolean {
  if (!gesturePrefs.enabled || guard.disabled || guard.placing || guard.cage || guard.focusPick) {
    return false;
  }
  const button = mouseButtonName(input.button);
  if (button !== 'right' || input.spaceHeld) return false;

  const shift = Boolean(input.shiftKey);
  const ctrl = Boolean(input.ctrlKey);
  const alt = Boolean(input.altKey);
  const navAction = resolvePointerNavigationAction(navPrefs, {
    button,
    shiftKey: shift,
    ctrlKey: ctrl,
    altKey: alt,
    spaceHeld: false,
  });

  switch (gesturePrefs.trigger) {
    case 'auto':
      if (!shift && !ctrl && !alt) return navAction === 'nothing';
      if (!shift && !ctrl && alt) return navAction === 'nothing';
      return false;
    case 'right-drag':
      return !shift && !ctrl && !alt;
    case 'alt-right-drag':
      return !shift && !ctrl && alt && navAction === 'nothing';
    case 'shift-right-drag':
      return shift && !ctrl && !alt && navAction === 'nothing';
    default:
      return false;
  }
}

export interface GestureTriggerSummary {
  readonly activeLabel: string;
  readonly usesPlainRightDrag: boolean;
  readonly rightDragBoundByNav: boolean;
  readonly conflictNote: string | null;
}

/** Summarizes how the Gesture Ring currently activates under the active CAD Navigation Preset. */
export function describeActiveGestureTrigger(
  gesturePrefs: MouseGesturePreferences,
  navPrefs: NavigationPreferences,
): GestureTriggerSummary {
  const plainRightNav = resolvePointerNavigationAction(navPrefs, { button: 'right' });
  const altRightNav = resolvePointerNavigationAction(navPrefs, { button: 'right', altKey: true });
  const shiftRightNav = resolvePointerNavigationAction(navPrefs, { button: 'right', shiftKey: true });

  if (!gesturePrefs.enabled) {
    return {
      activeLabel: 'Disabled',
      usesPlainRightDrag: false,
      rightDragBoundByNav: plainRightNav !== 'nothing',
      conflictNote: null,
    };
  }

  if (gesturePrefs.trigger === 'right-drag') {
    return {
      activeLabel: 'Right-drag',
      usesPlainRightDrag: true,
      rightDragBoundByNav: plainRightNav !== 'nothing',
      conflictNote: plainRightNav !== 'nothing'
        ? `Overrides ${plainRightNav} on plain Right-drag while Gesture Ring is active.`
        : null,
    };
  }

  if (gesturePrefs.trigger === 'alt-right-drag') {
    return {
      activeLabel: altRightNav === 'nothing' ? 'Alt + Right-drag' : 'Blocked by Alt+Right navigation',
      usesPlainRightDrag: false,
      rightDragBoundByNav: plainRightNav !== 'nothing',
      conflictNote: altRightNav !== 'nothing'
        ? `Active preset binds Alt+Right-drag to ${altRightNav}. Switch trigger or navigation preset.`
        : null,
    };
  }

  if (gesturePrefs.trigger === 'shift-right-drag') {
    return {
      activeLabel: shiftRightNav === 'nothing' ? 'Shift + Right-drag' : 'Blocked by Shift+Right navigation',
      usesPlainRightDrag: false,
      rightDragBoundByNav: plainRightNav !== 'nothing',
      conflictNote: shiftRightNav !== 'nothing'
        ? `Active preset binds Shift+Right-drag to ${shiftRightNav}. Switch trigger or navigation preset.`
        : null,
    };
  }

  // 'auto' preset-aware mode
  if (plainRightNav === 'nothing') {
    return {
      activeLabel: 'Right-drag',
      usesPlainRightDrag: true,
      rightDragBoundByNav: false,
      conflictNote: null,
    };
  }
  if (altRightNav === 'nothing') {
    return {
      activeLabel: 'Alt + Right-drag',
      usesPlainRightDrag: false,
      rightDragBoundByNav: true,
      conflictNote: `Plain Right-drag stays ${plainRightNav} under this navigation preset; use Alt + Right-drag for Gesture Ring or unbind Right-drag ${plainRightNav}.`,
    };
  }
  return {
    activeLabel: 'Unavailable (both Right and Alt+Right bound)',
    usesPlainRightDrag: false,
    rightDragBoundByNav: true,
    conflictNote: 'Current navigation bindings occupy both Right-drag and Alt+Right-drag.',
  };
}

function isValidSlotForContext(value: unknown, context: GestureContextMode): value is GestureActionId {
  if (typeof value !== 'string') return false;
  const desc = CATALOG_MAP.get(value as GestureActionId);
  return Boolean(desc && desc.contexts.includes(context));
}

function sanitizeSlots<T extends GestureActionId>(
  raw: unknown,
  fallback: readonly T[],
  context: GestureContextMode,
): T[] {
  if (!Array.isArray(raw)) return [...fallback];
  return fallback.map((defaultId, idx) =>
    isValidSlotForContext(raw[idx], context) ? (raw[idx] as T) : defaultId,
  );
}

function isGestureTriggerMode(value: unknown): value is GestureTriggerMode {
  return value === 'auto' || value === 'right-drag' || value === 'alt-right-drag' || value === 'shift-right-drag';
}

export function sanitizeMouseGesturePreferences(raw: unknown): MouseGesturePreferences {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_MOUSE_GESTURE_PREFERENCES,
      modelSlots4: [...DEFAULT_MODEL_GESTURE_SLOTS_4],
      modelSlots8: [...DEFAULT_MODEL_GESTURE_SLOTS_8],
      sketchSlots4: [...DEFAULT_SKETCH_GESTURE_SLOTS_4],
      sketchSlots8: [...DEFAULT_SKETCH_GESTURE_SLOTS_8],
    };
  }
  const obj = raw as Record<string, unknown>;
  const sectorCount: GestureSectorCount = obj.sectorCount === 4 ? 4 : 8;
  return {
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    sectorCount,
    trigger: isGestureTriggerMode(obj.trigger) ? obj.trigger : 'auto',
    modelSlots4: sanitizeSlots(obj.modelSlots4, DEFAULT_MODEL_GESTURE_SLOTS_4, 'model'),
    modelSlots8: sanitizeSlots(obj.modelSlots8, DEFAULT_MODEL_GESTURE_SLOTS_8, 'model'),
    sketchSlots4: sanitizeSlots(obj.sketchSlots4, DEFAULT_SKETCH_GESTURE_SLOTS_4, 'sketch'),
    sketchSlots8: sanitizeSlots(obj.sketchSlots8, DEFAULT_SKETCH_GESTURE_SLOTS_8, 'sketch'),
  };
}

export function readMouseGesturePreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): MouseGesturePreferences {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = target?.getItem(MOUSE_GESTURE_PREFERENCES_KEY);
    if (!raw) return sanitizeMouseGesturePreferences(null);
    return sanitizeMouseGesturePreferences(JSON.parse(raw));
  } catch {
    return sanitizeMouseGesturePreferences(null);
  }
}

export function writeMouseGesturePreferences(
  prefs: MouseGesturePreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    target?.setItem(MOUSE_GESTURE_PREFERENCES_KEY, JSON.stringify(sanitizeMouseGesturePreferences(prefs)));
    return true;
  } catch {
    return false;
  }
}

export function withGestureSlotBinding(
  prefs: MouseGesturePreferences,
  context: GestureContextMode,
  sectorIndex: number,
  actionId: GestureActionId,
): MouseGesturePreferences {
  if (!isValidSlotForContext(actionId, context)) return prefs;
  if (sectorIndex < 0 || sectorIndex >= prefs.sectorCount) return prefs;
  if (context === 'model') {
    if (prefs.sectorCount === 4) {
      const next = [...prefs.modelSlots4];
      next[sectorIndex] = actionId as ModelGestureActionId;
      return { ...prefs, modelSlots4: next };
    }
    const next = [...prefs.modelSlots8];
    next[sectorIndex] = actionId as ModelGestureActionId;
    return { ...prefs, modelSlots8: next };
  }
  if (prefs.sectorCount === 4) {
    const next = [...prefs.sketchSlots4];
    next[sectorIndex] = actionId as SketchGestureActionId;
    return { ...prefs, sketchSlots4: next };
  }
  const next = [...prefs.sketchSlots8];
  next[sectorIndex] = actionId as SketchGestureActionId;
  return { ...prefs, sketchSlots8: next };
}

export interface MouseGesturePreferencesState {
  readonly preferences: MouseGesturePreferences;
  readonly persistent: boolean;
  setPreferences: (next: MouseGesturePreferences | ((prev: MouseGesturePreferences) => MouseGesturePreferences)) => void;
  setEnabled: (enabled: boolean) => void;
  setSectorCount: (sectorCount: GestureSectorCount) => void;
  setTrigger: (trigger: GestureTriggerMode) => void;
  setSlot: (context: GestureContextMode, sectorIndex: number, actionId: GestureActionId) => void;
  resetDefaults: () => void;
}

export function useMouseGesturePreferences(): MouseGesturePreferencesState {
  const [preferences, setState] = useState<MouseGesturePreferences>(() => readMouseGesturePreferences());
  const [persistent, setPersistent] = useState(true);

  const setPreferences = useCallback(
    (next: MouseGesturePreferences | ((prev: MouseGesturePreferences) => MouseGesturePreferences)) => {
      setState(prev => {
        const raw = typeof next === 'function' ? next(prev) : next;
        const clean = sanitizeMouseGesturePreferences(raw);
        setPersistent(writeMouseGesturePreferences(clean));
        return clean;
      });
    },
    [],
  );

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === MOUSE_GESTURE_PREFERENCES_KEY) setState(readMouseGesturePreferences());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    setPreferences(prev => ({ ...prev, enabled }));
  }, [setPreferences]);

  const setSectorCount = useCallback((sectorCount: GestureSectorCount) => {
    setPreferences(prev => ({ ...prev, sectorCount }));
  }, [setPreferences]);

  const setTrigger = useCallback((trigger: GestureTriggerMode) => {
    setPreferences(prev => ({ ...prev, trigger }));
  }, [setPreferences]);

  const setSlot = useCallback((context: GestureContextMode, sectorIndex: number, actionId: GestureActionId) => {
    setPreferences(prev => withGestureSlotBinding(prev, context, sectorIndex, actionId));
  }, [setPreferences]);

  const resetDefaults = useCallback(() => {
    setPreferences(sanitizeMouseGesturePreferences(null));
  }, [setPreferences]);

  return {
    preferences,
    persistent,
    setPreferences,
    setEnabled,
    setSectorCount,
    setTrigger,
    setSlot,
    resetDefaults,
  };
}

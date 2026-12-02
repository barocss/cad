import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { commands } from '@barocss/cad-model/app/commands';
import { DRAFT_EDIT } from '@barocss/cad-model/app/draftEdit';
import { EXTRUDE_END_FACE_EDIT } from '@barocss/cad-model/app/extrudeEndFacePick';
import { OFFSET_FACE_EDIT } from '@barocss/cad-model/app/offsetFaceEdit';
import { REVOLVE_AXIS_EDIT } from '@barocss/cad-model/app/revolveAxisEdit';
import { SHARED_HOLE_LAYOUT_EDIT } from '../src/app/sharedHoleLayout.ts';
import {
  DEFAULT_REPEAT_SHORTCUT,
  REPEAT_SHORTCUT_KEY,
  captureShortcutFromKeyEvent,
  createRepeatLastCommandEntry,
  formatShortcutBinding,
  formatShortcutKbd,
  isTrackableModelCommandId,
  isTrackableSketchTool,
  matchesShortcutEvent,
  parseShortcutBinding,
  readRepeatShortcut,
  sanitizeRepeatShortcut,
  writeRepeatShortcut,
  type RepeatShortcutPreferenceState,
} from '../src/app/repeatCommand.ts';
import { dispatchKey, type KeyboardBindings } from '../src/app/useStudioKeyboard.ts';
import {
  DEFAULT_MOUSE_GESTURE_PREFERENCES,
  GESTURE_DEADZONE_RADIUS_PX,
  GESTURE_OPEN_THRESHOLD_PX,
  MOUSE_GESTURE_PREFERENCES_KEY,
  activeGestureSlots,
  canTriggerMouseGestureRing,
  computeGestureSectorIndex,
  describeActiveGestureTrigger,
  describeAnnularWedgePath,
  readMouseGesturePreferences,
  sanitizeMouseGesturePreferences,
  shouldOpenGestureRing,
  withGestureSlotBinding,
  writeMouseGesturePreferences,
  type MouseGesturePreferences,
  type MouseGesturePreferencesState,
} from '../src/viewport/mouseGestureRing.ts';
import {
  DEFAULT_NAVIGATION_PREFERENCES,
  withButtonOverride,
  type NavigationPreferences,
  type NavigationPreferencesState,
} from '../src/viewport/navigationPreferences.ts';
import { MouseGestureRingOverlay } from '../src/viewport/MouseGestureRingOverlay.tsx';
import { MouseGesturePreferencesPanel } from '../src/ui/MouseGesturePreferencesPanel.tsx';
import { ViewportStatusBar } from '../src/ui/ViewportStatusBar.tsx';
import { buildShortcutHelpEntries } from '../src/ui/ShortcutHelp.tsx';

function mockKeyboardBindings(overrides?: Partial<KeyboardBindings>): {
  bindings: KeyboardBindings;
  repeatRuns: () => number;
  switchedTools: () => string[];
} {
  let repeatCount = 0;
  const tools: string[] = [];
  const doc = emptyDoc();
  const bindings: KeyboardBindings = {
    dialog: {
      blocked: false,
      paletteOpen: false,
      openPalette: () => {},
      closePalette: () => {},
      openHelp: () => {},
      dismissInspection: () => false,
    },
    model: {
      doc,
      evaluated: doc,
      bodiesFor: doc,
      bodies: [],
      marker: null,
      clipboard: { current: null },
      chatSelection: { current: null },
      selection: { faces: [], edges: [], bodies: [] },
      directSelection: [],
      canChange: () => true,
      commit: () => true,
      commitDirect: () => {},
      deleteSelection: () => {},
      clearSelection: () => {},
      fit: () => {},
      notice: () => {},
    },
    drawing: false,
    save: () => {},
    replayHistory: () => {},
    command: { active: null, start: () => {}, apply: () => {}, cancel: () => {}, repeat: () => {} },
    repeatCommand: {
      shortcut: DEFAULT_REPEAT_SHORTCUT,
      run: () => { repeatCount++; },
    },
    sketch: {
      current: null,
      update: () => {},
      switchTool: tool => { tools.push(tool); },
      finish: () => {},
      cancelAction: () => false,
      applyAction: () => false,
    },
    measurement: { active: false, canFocus: false, focus: () => {}, clear: () => {} },
    escape: {
      hasDirectCandidate: () => false,
      discardDirectCandidate: () => {},
      invalidateProjection: () => {},
      cancelSectionFacePick: () => false,
    },
    ...overrides,
  };
  return {
    bindings,
    repeatRuns: () => repeatCount,
    switchedTools: () => tools,
  };
}

function fakeKeyEvent(init: {
  key: string;
  code?: string;
  target?: unknown;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
}): { event: KeyboardEvent; prevented: () => boolean } {
  let prevented = false;
  const event = {
    key: init.key,
    code: init.code ?? (init.key.length === 1 && /[a-z]/i.test(init.key) ? `Key${init.key.toUpperCase()}` : init.key),
    target: init.target ?? null,
    ctrlKey: Boolean(init.ctrlKey),
    metaKey: Boolean(init.metaKey),
    altKey: Boolean(init.altKey),
    shiftKey: Boolean(init.shiftKey),
    repeat: Boolean(init.repeat),
    preventDefault: () => { prevented = true; },
  } as unknown as KeyboardEvent;
  return { event, prevented: () => prevented };
}

test('Repeat Last Command tracks modeling/sketch/inspection commands and excludes transient/edit aliases', () => {
  for (const id of ['box', 'cylinder', 'extrude', 'fillet', 'chamfer', 'hole', 'shell', 'sketch', 'measure', 'interference', 'union', 'mirror']) {
    assert.equal(isTrackableModelCommandId(id), true, `${id} should be trackable`);
  }
  for (const id of ['repeat-last-command', 'edit', 'replace-face-edit', EXTRUDE_END_FACE_EDIT, REVOLVE_AXIS_EDIT, OFFSET_FACE_EDIT, DRAFT_EDIT, SHARED_HOLE_LAYOUT_EDIT, 'show-hidden-under-cursor', 'peek-hidden-under-cursor', 'isolate-selection']) {
    assert.equal(isTrackableModelCommandId(id), false, `${id} should be excluded`);
  }

  for (const tool of ['rectangle', 'circle', 'polygon', 'arc', 'dimension', 'trim', 'extend', 'split'] as const) {
    assert.equal(isTrackableSketchTool(tool), true, `sketch tool ${tool} should be trackable`);
  }
  assert.equal(isTrackableSketchTool('select'), false);
});

test('Shift+R repeats last command in Model & Sketch modes, respects text inputs, and defers to Place on Face', () => {
  // 1. Triggers in 3D mode when idle.
  const sim = mockKeyboardBindings();
  const hit = fakeKeyEvent({ key: 'R', shiftKey: true });
  dispatchKey(hit.event, sim.bindings);
  assert.equal(hit.prevented(), true);
  assert.equal(sim.repeatRuns(), 1);

  // 2. Ignores key repeat spam while held.
  const held = fakeKeyEvent({ key: 'R', shiftKey: true, repeat: true });
  dispatchKey(held.event, sim.bindings);
  assert.equal(sim.repeatRuns(), 1);

  // 3. Triggers in active Sketch mode WITHOUT switching to Rectangle ('R'), while plain 'r' still switches to Rectangle.
  const sketchSim = mockKeyboardBindings({
    sketch: {
      current: { tool: 'circle' } as unknown as KeyboardBindings['sketch']['current'],
      update: () => {},
      switchTool: tool => { sketchSim.switchedTools().push(tool); },
      finish: () => {},
      cancelAction: () => false,
      applyAction: () => false,
    },
  });
  dispatchKey(fakeKeyEvent({ key: 'R', shiftKey: true }).event, sketchSim.bindings);
  assert.equal(sketchSim.repeatRuns(), 1);
  assert.deepEqual(sketchSim.switchedTools(), []);

  dispatchKey(fakeKeyEvent({ key: 'r', shiftKey: false }).event, sketchSim.bindings);
  assert.equal(sketchSim.repeatRuns(), 1);
  assert.deepEqual(sketchSim.switchedTools(), ['rectangle']);

  // 4. Guards text inputs / textareas / contentEditable (both 3D mode and sketch number box).
  const origInput = (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
  const origTextarea = (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement;
  const origEl = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  class StubInput { type = 'text'; classList = { contains: () => false }; }
  class StubNumberInput { type = 'number'; classList = { contains: () => false }; }
  class StubTextarea {}
  class StubEditable { isContentEditable = true; tabIndex = -1; }
  (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = StubInput;
  (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement = StubTextarea;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = StubEditable;
  try {
    const inputEvt = fakeKeyEvent({ key: 'R', shiftKey: true, target: new StubInput() });
    dispatchKey(inputEvt.event, sim.bindings);
    assert.equal(inputEvt.prevented(), false);
    assert.equal(sim.repeatRuns(), 1);

    const textareaEvt = fakeKeyEvent({ key: 'R', shiftKey: true, target: new StubTextarea() });
    dispatchKey(textareaEvt.event, sim.bindings);
    assert.equal(textareaEvt.prevented(), false);
    assert.equal(sim.repeatRuns(), 1);

    const editableEvt = fakeKeyEvent({ key: 'R', shiftKey: true, target: new StubEditable() });
    dispatchKey(editableEvt.event, sim.bindings);
    assert.equal(editableEvt.prevented(), false);
    assert.equal(sim.repeatRuns(), 1);

    (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = StubNumberInput;
    const sketchNumberEvt = fakeKeyEvent({ key: 'R', shiftKey: true, target: new StubNumberInput() });
    dispatchKey(sketchNumberEvt.event, sketchSim.bindings);
    assert.equal(sketchNumberEvt.prevented(), false);
    assert.equal(sketchSim.repeatRuns(), 1);
    assert.deepEqual(sketchSim.switchedTools(), ['rectangle']);
  } finally {
    if (origInput === undefined) delete (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
    else (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = origInput;
    if (origTextarea === undefined) delete (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement;
    else (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement = origTextarea;
    if (origEl === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origEl;
  }

  // 5. Defers to Place on Face when active.
  let placeSpun = 0;
  const placeSim = mockKeyboardBindings({
    placeOnFaceKey: evt => {
      if (evt.shiftKey && evt.key.toLowerCase() === 'r') {
        placeSpun++;
        return true;
      }
      return false;
    },
  });
  dispatchKey(fakeKeyEvent({ key: 'R', shiftKey: true }).event, placeSim.bindings);
  assert.equal(placeSpun, 1);
  assert.equal(placeSim.repeatRuns(), 0);
});

test('Repeat Last Command shortcut parsing, macOS Option-key matching, capture, and persistence', () => {
  assert.deepEqual(parseShortcutBinding('shift+r'), { key: 'R', shift: true, ctrl: false, alt: false, meta: false });
  assert.equal(formatShortcutBinding('ctrl+shift+q'), 'Ctrl+Shift+Q');
  assert.equal(formatShortcutKbd('Shift+R'), '⇧R');
  assert.equal(formatShortcutKbd('Alt+R'), '⌥R');
  assert.equal(parseShortcutBinding('r'), null); // bare letter rejected
  assert.equal(parseShortcutBinding('Shift'), null);
  assert.deepEqual(parseShortcutBinding('f4'), { key: 'F4', shift: false, ctrl: false, alt: false, meta: false });

  // macOS Option+R emits key='®' with code='KeyR'.
  assert.equal(matchesShortcutEvent({ key: '®', code: 'KeyR', altKey: true, shiftKey: false, ctrlKey: false, metaKey: false }, 'Alt+R'), true);
  assert.equal(matchesShortcutEvent({ key: 'r', code: 'KeyR', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false }, 'Shift+R'), false);

  assert.equal(captureShortcutFromKeyEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }), null);
  assert.equal(captureShortcutFromKeyEvent({ key: 'Escape', code: 'Escape', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }), null);
  assert.equal(captureShortcutFromKeyEvent({ key: '®', code: 'KeyR', shiftKey: false, ctrlKey: false, altKey: true, metaKey: false }), 'Alt+R');
  assert.equal(captureShortcutFromKeyEvent({ key: 'F4', code: 'F4', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }), 'F4');

  const backing = new Map<string, string>();
  const storage = { getItem: (k: string) => backing.get(k) ?? null, setItem: (k: string, v: string) => { backing.set(k, v); } };
  assert.equal(writeRepeatShortcut('alt+q', storage), true);
  assert.equal(readRepeatShortcut(storage), 'Alt+Q');
  backing.set(REPEAT_SHORTCUT_KEY, 'invalid-key');
  assert.equal(readRepeatShortcut(storage), DEFAULT_REPEAT_SHORTCUT);
  assert.equal(sanitizeRepeatShortcut(42), DEFAULT_REPEAT_SHORTCUT);

  const emptyEntry = createRepeatLastCommandEntry(null, 'Shift+R');
  assert.equal(emptyEntry.available({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }).ok, false);
  const extrudeCmd = commands.find(c => c.id === 'extrude')!;
  const readyEntry = createRepeatLastCommandEntry({ kind: 'command', commandId: extrudeCmd.id, label: extrudeCmd.label, icon: extrudeCmd.icon }, 'Shift+R');
  assert.equal(readyEntry.label, 'Repeat: Extrude');
  assert.equal(readyEntry.available({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }).ok, true);
});

test('Mouse Gesture Ring sector geometry, activation threshold, deadzone cancellation, and SVG path generation', () => {
  assert.equal(shouldOpenGestureRing(4, 3), false);
  assert.equal(shouldOpenGestureRing(GESTURE_OPEN_THRESHOLD_PX, 0), true);

  // Deadzone cancels cleanly regardless of angle.
  assert.equal(computeGestureSectorIndex(0, 0, 8), null);
  assert.equal(computeGestureSectorIndex(12, -16, 8), null); // hypot = 20 < 24
  assert.equal(computeGestureSectorIndex(12, -16, 4), null);
  assert.equal(computeGestureSectorIndex(0, -(GESTURE_DEADZONE_RADIUS_PX - 1), 8), null);

  // 8-sector compass directions starting North (0) clockwise.
  assert.equal(computeGestureSectorIndex(0, -60, 8), 0); // N
  assert.equal(computeGestureSectorIndex(8, -60, 8), 0); // near N (+7.6 deg)
  assert.equal(computeGestureSectorIndex(-8, -60, 8), 0); // near N (-7.6 deg)
  assert.equal(computeGestureSectorIndex(48, -48, 8), 1); // NE
  assert.equal(computeGestureSectorIndex(60, 0, 8), 2); // E
  assert.equal(computeGestureSectorIndex(48, 48, 8), 3); // SE
  assert.equal(computeGestureSectorIndex(0, 60, 8), 4); // S
  assert.equal(computeGestureSectorIndex(-48, 48, 8), 5); // SW
  assert.equal(computeGestureSectorIndex(-60, 0, 8), 6); // W
  assert.equal(computeGestureSectorIndex(-48, -48, 8), 7); // NW

  // 4-sector cardinal directions.
  assert.equal(computeGestureSectorIndex(0, -60, 4), 0); // N
  assert.equal(computeGestureSectorIndex(60, 0, 4), 1); // E
  assert.equal(computeGestureSectorIndex(0, 60, 4), 2); // S
  assert.equal(computeGestureSectorIndex(-60, 0, 4), 3); // W

  const wedgePath = describeAnnularWedgePath(140, 140, 28, 112, -22.5, 22.5);
  assert.ok(wedgePath.startsWith('M ') && wedgePath.includes(' A 112 112 ') && wedgePath.endsWith(' Z'));
});

test('Mouse Gesture Ring coexists safely with #1340 CAD Navigation Presets and button overrides', () => {
  const navOf = (preset: NavigationPreferences['preset']): NavigationPreferences => ({
    ...DEFAULT_NAVIGATION_PREFERENCES,
    preset,
  });

  // Default preset binds plain Right-drag to Orbit: Auto mode MUST NOT hijack plain Right-drag!
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('default'), { button: 2 }), false);
  // Shift+Right-drag is Pan in Default preset: preserved!
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('default'), { button: 2, shiftKey: true }), false);
  // Alt+Right-drag is unbound in Default preset: opens Gesture Ring!
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('default'), { button: 2, altKey: true }), true);
  assert.equal(describeActiveGestureTrigger(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('default')).activeLabel, 'Alt + Right-drag');

  // SolidWorks, Fusion, Blender, Creo, NX leave plain Right-drag unbound: Gesture Ring activates on plain Right-drag!
  for (const preset of ['solidworks', 'fusion', 'blender', 'creo', 'nx'] as const) {
    assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf(preset), { button: 2 }), true, `${preset} plain right-drag`);
    assert.equal(describeActiveGestureTrigger(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf(preset)).activeLabel, 'Right-drag');
  }

  // Maya & Alias bind Alt+Right-drag to Zoom: plain Right-drag triggers Gesture Ring, Alt+Right-drag stays Zoom!
  for (const preset of ['maya', 'alias'] as const) {
    assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf(preset), { button: 2 }), true);
    assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf(preset), { button: 2, altKey: true }), false);
  }

  // Custom override binding right-drag to orbit on SolidWorks blocks Gesture Ring in Auto mode.
  const solidworksRightOrbit = withButtonOverride(navOf('solidworks'), { button: 'right', action: 'orbit' });
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, solidworksRightOrbit, { button: 2 }), false);

  // Unbinding right-drag on Default allows plain Right-drag Gesture Ring in Auto mode.
  const defaultRightUnbound = withButtonOverride(navOf('default'), { button: 'right', action: 'nothing' });
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, defaultRightUnbound, { button: 2 }), true);

  // Disabled gesture ring or active placement/cage/focusPick never triggers.
  assert.equal(canTriggerMouseGestureRing({ ...DEFAULT_MOUSE_GESTURE_PREFERENCES, enabled: false }, navOf('solidworks'), { button: 2 }), false);
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('solidworks'), { button: 2 }, { placing: true }), false);
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('solidworks'), { button: 2 }, { cage: true }), false);
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('solidworks'), { button: 2 }, { focusPick: true }), false);
  assert.equal(canTriggerMouseGestureRing(DEFAULT_MOUSE_GESTURE_PREFERENCES, navOf('solidworks'), { button: 0 }), false);
});

test('Mouse Gesture Ring customization rebinds slots, persists in localStorage, and sanitizes invalid payloads', () => {
  let prefs: MouseGesturePreferences = DEFAULT_MOUSE_GESTURE_PREFERENCES;
  prefs = withGestureSlotBinding(prefs, 'model', 2, 'box');
  prefs = withGestureSlotBinding(prefs, 'sketch', 0, 'sketch-slot');
  assert.equal(activeGestureSlots(prefs, 'model')[2], 'box');
  assert.equal(activeGestureSlots(prefs, 'sketch')[0], 'sketch-slot');

  // Cross-context invalid action is rejected safely.
  const unchanged = withGestureSlotBinding(prefs, 'model', 0, 'sketch-trim');
  assert.equal(unchanged, prefs);

  // 4-sector mode keeps 4-slot arrays independent of 8-slot arrays.
  let fourPrefs: MouseGesturePreferences = { ...prefs, sectorCount: 4 };
  fourPrefs = withGestureSlotBinding(fourPrefs, 'model', 1, 'revolve');
  assert.equal(activeGestureSlots(fourPrefs, 'model').length, 4);
  assert.equal(activeGestureSlots(fourPrefs, 'model')[1], 'revolve');
  assert.equal(activeGestureSlots({ ...fourPrefs, sectorCount: 8 }, 'model')[1], 'extrude');

  const backing = new Map<string, string>();
  const storage = { getItem: (k: string) => backing.get(k) ?? null, setItem: (k: string, v: string) => { backing.set(k, v); } };
  assert.equal(writeMouseGesturePreferences(fourPrefs, storage), true);
  assert.deepEqual(readMouseGesturePreferences(storage), fourPrefs);

  backing.set(MOUSE_GESTURE_PREFERENCES_KEY, '{bad-json');
  assert.deepEqual(readMouseGesturePreferences(storage), DEFAULT_MOUSE_GESTURE_PREFERENCES);

  const sanitized = sanitizeMouseGesturePreferences({
    enabled: false,
    sectorCount: 99,
    trigger: 'bogus',
    modelSlots8: ['nonexistent-cmd', 'box'],
  });
  assert.equal(sanitized.enabled, false);
  assert.equal(sanitized.sectorCount, 8);
  assert.equal(sanitized.trigger, 'auto');
  assert.equal(sanitized.modelSlots8[0], 'sketch');
  assert.equal(sanitized.modelSlots8[1], 'box');

  const denied = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  assert.deepEqual(readMouseGesturePreferences(denied), DEFAULT_MOUSE_GESTURE_PREFERENCES);
  assert.equal(writeMouseGesturePreferences(fourPrefs, denied), false);
});

test('MouseGestureRingOverlay, Preferences dialog, ViewportStatusBar, and ShortcutHelp SSR render cleanly', () => {
  const ringModelHtml = renderToStaticMarkup(createElement(MouseGestureRingOverlay, {
    state: { cx: 400, cy: 300, pointerX: 460, pointerY: 240, activeSector: 1, context: 'model' },
    preferences: DEFAULT_MOUSE_GESTURE_PREFERENCES,
  }));
  assert.match(ringModelHtml, /data-gesture-ring="open"/);
  assert.match(ringModelHtml, /data-gesture-context="model"/);
  assert.match(ringModelHtml, /data-active-sector="1"/);
  assert.match(ringModelHtml, /data-active-command="extrude"/);
  for (const label of ['Sketch', 'Extrude', 'Fillet', 'Chamfer', 'Hole', 'Shell', 'Measure', 'Iso']) {
    assert.ok(ringModelHtml.includes(label), `Missing default model slot ${label}`);
  }

  const ringDeadzoneHtml = renderToStaticMarkup(createElement(MouseGestureRingOverlay, {
    state: { cx: 400, cy: 300, pointerX: 405, pointerY: 304, activeSector: null, context: 'sketch' },
    preferences: DEFAULT_MOUSE_GESTURE_PREFERENCES,
  }));
  assert.match(ringDeadzoneHtml, /data-gesture-context="sketch"/);
  assert.match(ringDeadzoneHtml, /data-active-sector="deadzone"/);
  assert.match(ringDeadzoneHtml, /Cancel \(deadzone\)/);
  assert.match(ringDeadzoneHtml, /Finish/);

  const navState: NavigationPreferencesState = {
    preferences: { ...DEFAULT_NAVIGATION_PREFERENCES, preset: 'solidworks' },
    persistent: true,
    setPreferences: () => {},
    setPreset: () => {},
    setFreeOrbit: () => {},
    setOrbitAround: () => {},
    setViewAngleLock: () => {},
    setSpaceToPan: () => {},
    setButtonOverride: () => {},
    clearButtonOverride: () => {},
    resetOverrides: () => {},
  };
  const gestureState: MouseGesturePreferencesState = {
    preferences: DEFAULT_MOUSE_GESTURE_PREFERENCES,
    persistent: true,
    setPreferences: () => {},
    setEnabled: () => {},
    setSectorCount: () => {},
    setTrigger: () => {},
    setSlot: () => {},
    resetDefaults: () => {},
  };
  const repeatState: RepeatShortcutPreferenceState = {
    shortcut: 'Shift+R',
    persistent: true,
    setShortcut: () => {},
    resetShortcut: () => {},
  };

  const prefsHtml = renderToStaticMarkup(createElement(MouseGesturePreferencesPanel, {
    navigation: navState,
    mouseGestures: gestureState,
    repeatShortcut: repeatState,
  }));
  assert.match(prefsHtml, /Enable Mouse Gesture Ring/);
  assert.match(prefsHtml, /4 sectors/);
  assert.match(prefsHtml, /8 sectors/);
  assert.match(prefsHtml, /3D Modeling Ring/);
  assert.match(prefsHtml, /Sketch Mode Ring/);
  assert.match(prefsHtml, /Reset to Defaults/);
  assert.match(prefsHtml, /Rebind \(Shift\+R\)/);

  const statusHtml = renderToStaticMarkup(createElement(ViewportStatusBar, {
    ortho: false,
    busy: false,
    slow: false,
    modelUnavailable: false,
    fresh: true,
    doc: emptyDoc(),
    bodies: [],
    shownBodies: [],
    selection: { faces: [], edges: [], bodies: [] },
    lastMs: 4,
    hasInstances: false,
    viewportInstances: [],
    instanceEntries: new Map(),
    placedBusy: false,
    quickMeasurementEnabled: false,
    cursorSink: { current: null },
    navigationControls: {
      navigation: navState,
      onOpenPreferences: () => {},
      onOpenGesturePreferences: () => {},
      mouseGesturesEnabled: true,
    },
    repeatCommand: {
      target: { kind: 'command', commandId: 'box', label: 'Box', icon: 'cad-box' },
      shortcut: 'Shift+R',
      onRepeat: () => {},
    },
  }));
  assert.match(statusHtml, /data-repeat-status="Box"/);
  assert.match(statusHtml, /aria-label="Mouse gesture preferences"/);

  const helpEntries = buildShortcutHelpEntries('Shift+R', 'Right-drag');
  assert.ok(helpEntries.general.some(([k, what]) => k === '⇧R' && /Repeat the last modeling or sketch command/.test(what)));
  assert.ok(helpEntries.mouse.some(([k, what]) => k === 'Right-drag' && /Mouse Gesture Ring/.test(what)));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { createValueStore } from '../src/state/valueStore.ts';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { OrbitCamera, dot } from '../src/viewport/camera.ts';
import {
  DEFAULT_NAVIGATION_PREFERENCES,
  NAVIGATION_PRESETS,
  NAVIGATION_PREFERENCES_KEY,
  presetDefinitionOf,
  readNavigationPreferences,
  resolveEffectiveBindings,
  resolvePointerNavigationAction,
  sanitizeNavigationPreferences,
  withButtonOverride,
  withoutButtonOverride,
  writeNavigationPreferences,
  type NavigationPreferences,
  type NavigationPreferencesState,
} from '../src/viewport/navigationPreferences.ts';
import { dispatchKey, releaseSpacePan, type KeyboardBindings } from '../src/app/useStudioKeyboard.ts';
import {
  NavigationPreferencesDialog,
  NavigationPreferencesPanel,
} from '../src/ui/NavigationPreferencesDialog.tsx';
import { ViewportStatusBar } from '../src/ui/ViewportStatusBar.tsx';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls.tsx';
import { ShortcutHelp, MOUSE as HELP_MOUSE } from '../src/ui/ShortcutHelp.tsx';

function mockKeyboardBindings(overrides?: Partial<KeyboardBindings>): {
  bindings: KeyboardBindings;
  paletteOpened: () => number;
  spaceHeld: () => boolean;
  spaceUsed: { current: boolean };
} {
  let opened = 0;
  const heldRef = { current: false };
  const usedRef = { current: false };
  const downAtRef = { current: 0 };
  const doc = emptyDoc();
  const bindings: KeyboardBindings = {
    dialog: {
      blocked: false,
      paletteOpen: false,
      openPalette: () => { opened++; },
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
    sketch: {
      current: null,
      update: () => {},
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
    spacePan: {
      enabled: true,
      heldRef,
      usedRef,
      downAtRef,
    },
    ...overrides,
  };
  return {
    bindings,
    paletteOpened: () => opened,
    spaceHeld: () => heldRef.current,
    spaceUsed: usedRef,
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
    code: init.code ?? (init.key === ' ' ? 'Space' : init.key),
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

test('all 8 CAD navigation presets resolve expected mouse and modifier gestures', () => {
  assert.deepEqual(
    NAVIGATION_PRESETS.map(p => p.id),
    ['default', 'fusion', 'solidworks', 'blender', 'creo', 'nx', 'alias', 'maya'],
  );

  const prefsOf = (preset: NavigationPreferences['preset']): NavigationPreferences => ({
    ...DEFAULT_NAVIGATION_PREFERENCES,
    preset,
  });

  // Default
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 2 }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 0, altKey: true }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 1 }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 2, shiftKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 0 }), 'nothing');
  assert.equal(resolvePointerNavigationAction(prefsOf('default'), { button: 0, ctrlKey: true }), 'nothing');

  // Fusion
  assert.equal(resolvePointerNavigationAction(prefsOf('fusion'), { button: 1 }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('fusion'), { button: 1, shiftKey: true }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('fusion'), { button: 1, ctrlKey: true }), 'zoom');
  assert.equal(resolvePointerNavigationAction(prefsOf('fusion'), { button: 2 }), 'nothing');

  // SolidWorks
  assert.equal(resolvePointerNavigationAction(prefsOf('solidworks'), { button: 1 }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('solidworks'), { button: 1, ctrlKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('solidworks'), { button: 1, shiftKey: true }), 'zoom');

  // Blender & Creo
  for (const preset of ['blender', 'creo'] as const) {
    assert.equal(resolvePointerNavigationAction(prefsOf(preset), { button: 1 }), 'orbit');
    assert.equal(resolvePointerNavigationAction(prefsOf(preset), { button: 1, shiftKey: true }), 'pan');
    assert.equal(resolvePointerNavigationAction(prefsOf(preset), { button: 1, ctrlKey: true }), 'zoom');
  }

  // NX
  assert.equal(resolvePointerNavigationAction(prefsOf('nx'), { button: 1 }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('nx'), { button: 1, shiftKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('nx'), { button: 1, altKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('nx'), { button: 1, ctrlKey: true }), 'zoom');

  // Alias & Maya
  assert.equal(resolvePointerNavigationAction(prefsOf('alias'), { button: 0, shiftKey: true, altKey: true }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('alias'), { button: 1, shiftKey: true, altKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('alias'), { button: 2, shiftKey: true, altKey: true }), 'zoom');
  assert.equal(resolvePointerNavigationAction(prefsOf('maya'), { button: 0, altKey: true }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefsOf('maya'), { button: 1, altKey: true }), 'pan');
  assert.equal(resolvePointerNavigationAction(prefsOf('maya'), { button: 2, altKey: true }), 'zoom');
  assert.equal(resolvePointerNavigationAction(prefsOf('maya'), { button: 1 }), 'nothing');
});

test('per-button custom overrides supersede preset bindings and reset cleanly', () => {
  let prefs: NavigationPreferences = { ...DEFAULT_NAVIGATION_PREFERENCES, preset: 'fusion', overrides: [] };

  // Override Fusion Middle drag from pan -> orbit, and Alt+Right -> zoom.
  prefs = withButtonOverride(prefs, { button: 'middle', action: 'orbit' });
  prefs = withButtonOverride(prefs, { button: 'right', alt: true, action: 'zoom' });
  assert.equal(resolvePointerNavigationAction(prefs, { button: 'middle' }), 'orbit');
  assert.equal(resolvePointerNavigationAction(prefs, { button: 'right', altKey: true }), 'zoom');
  assert.equal(prefs.overrides.length, 2);

  // Explicit 'nothing' override disables an inherited preset binding.
  prefs = withButtonOverride(prefs, { button: 'middle', shift: true, action: 'nothing' });
  assert.equal(resolvePointerNavigationAction(prefs, { button: 'middle', shiftKey: true }), 'nothing');

  const effective = resolveEffectiveBindings(prefs);
  assert.equal(effective.find(r => r.button === 'middle' && !r.shift && !r.ctrl && !r.alt)?.action, 'orbit');

  // Clear one override restores Fusion default ('pan' for unmodified middle).
  prefs = withoutButtonOverride(prefs, { button: 'middle' });
  assert.equal(resolvePointerNavigationAction(prefs, { button: 'middle' }), 'pan');

  // Redundant override equal to active preset does not create extra override entry.
  const sameAsPreset = withButtonOverride(prefs, { button: 'middle', action: 'pan' });
  assert.equal(sameAsPreset.overrides.some(o => o.button === 'middle' && !o.shift && !o.ctrl && !o.alt), false);
});

test('Space-hold activates Pan across all presets, skips text inputs, and preserves Space tap palette', () => {
  // Pointer resolver overrides any preset Left action when spaceHeld + spaceToPan are true.
  const mayaDisabledLeft = withButtonOverride(
    { ...DEFAULT_NAVIGATION_PREFERENCES, preset: 'maya', spaceToPan: true },
    { button: 'left', action: 'nothing' },
  );
  assert.equal(resolvePointerNavigationAction(mayaDisabledLeft, { button: 'left', spaceHeld: true }), 'pan');
  assert.equal(
    resolvePointerNavigationAction({ ...mayaDisabledLeft, spaceToPan: false }, { button: 'left', spaceHeld: true }),
    'nothing',
  );

  // Space hold -> Left drag pans -> Space release does NOT open Command Palette.
  const sim = mockKeyboardBindings();
  const down1 = fakeKeyEvent({ key: ' ', code: 'Space' });
  dispatchKey(down1.event, sim.bindings);
  assert.equal(down1.prevented(), true);
  assert.equal(sim.spaceHeld(), true);
  assert.equal(sim.paletteOpened(), 0);
  sim.spaceUsed.current = true;
  const openedAfterDrag = releaseSpacePan(sim.bindings, { openPaletteOnTap: true });
  assert.equal(openedAfterDrag, false);
  assert.equal(sim.spaceHeld(), false);
  assert.equal(sim.paletteOpened(), 0);

  // Quick Space tap without drag opens Command Palette on release.
  const simTap = mockKeyboardBindings();
  const t0 = 1000;
  dispatchKey(fakeKeyEvent({ key: ' ', code: 'Space' }).event, simTap.bindings);
  simTap.bindings.spacePan!.downAtRef.current = t0;
  const openedOnTap = releaseSpacePan(simTap.bindings, { openPaletteOnTap: true, now: t0 + 30 });
  assert.equal(openedOnTap, true);
  assert.equal(simTap.paletteOpened(), 1);

  // Long hold (>= 350ms) without drag exits Space-pan cleanly without opening Palette.
  const simLong = mockKeyboardBindings();
  dispatchKey(fakeKeyEvent({ key: ' ', code: 'Space' }).event, simLong.bindings);
  simLong.bindings.spacePan!.downAtRef.current = 1000;
  assert.equal(releaseSpacePan(simLong.bindings, { openPaletteOnTap: true, now: 1500 }), false);
  assert.equal(simLong.paletteOpened(), 0);

  // Text-editing input guard (HTMLInputElement-like node in Node test env using global stub).
  const OrigInput = (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
  class StubInput {}
  (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = StubInput;
  try {
    const simInput = mockKeyboardBindings();
    const inputEvt = fakeKeyEvent({ key: ' ', code: 'Space', target: new StubInput() });
    dispatchKey(inputEvt.event, simInput.bindings);
    assert.equal(simInput.spaceHeld(), false);
    assert.equal(inputEvt.prevented(), false);
    assert.equal(simInput.paletteOpened(), 0);
  } finally {
    if (OrigInput === undefined) delete (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
    else (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = OrigInput;
  }

  // Disabled spaceToPan preserves immediate Command Palette on keydown.
  const simDisabled = mockKeyboardBindings();
  simDisabled.bindings.spacePan!.enabled = false;
  dispatchKey(fakeKeyEvent({ key: ' ', code: 'Space' }).event, simDisabled.bindings);
  assert.equal(simDisabled.spaceHeld(), false);
  assert.equal(simDisabled.paletteOpened(), 1);
});

test('Free Orbit crosses north and south poles smoothly without gimbal lock or snap', () => {
  // Turntable clamps pitch strictly inside (-PI/2, PI/2) and keeps up.z > 0.
  const turntable = new OrbitCamera();
  turntable.setView('front');
  for (let i = 0; i < 60; i++) turntable.orbit(0, 10);
  assert.ok(turntable.pitch < Math.PI / 2);
  assert.ok(turntable.basis().up[2] > 0);

  // Free Orbit sweeps full >360 degrees vertically continuously across poles with no discontinuity.
  const free = new OrbitCamera();
  free.freeOrbit = true;
  free.setView('front');
  let prev = free.basis();
  let sawUpsideDown = false;
  const projectedOriginStart = free.project([0, 0, 10], 800, 600);
  for (let i = 0; i < 200; i++) {
    free.orbit(0, 5); // 200 * 5 * 0.008 = 8 radians (> 360 deg!)
    const cur = free.basis();
    const fDot = dot(prev.forward, cur.forward);
    const uDot = dot(prev.up, cur.up);
    const rDot = dot(prev.right, cur.right);
    assert.ok(fDot > 0.99, `Step ${i} forward continuity broken: ${fDot}`);
    assert.ok(uDot > 0.99, `Step ${i} up continuity broken: ${uDot}`);
    assert.ok(rDot > 0.99, `Step ${i} right continuity broken: ${rDot}`);
    if (cur.up[2] < -0.9) sawUpsideDown = true;
    // Projector cache must stay coherent with Free Orbit orientation!
    const rayCenter = free.ray(0, 0);
    assert.ok(dot(rayCenter.dir, cur.forward) > 0.999999);
    prev = cur;
  }
  assert.equal(sawUpsideDown, true, 'Free Orbit must smoothly pass upside-down past poles');
  const projectedOriginAfter = free.project([0, 0, 10], 800, 600);
  assert.notDeepEqual(projectedOriginAfter, projectedOriginStart);

  // Explicit roll from horizontal view works and resets cleanly on setView.
  free.setView('front');
  const beforeRollRight = free.basis().right;
  free.rotateRoll(0.4);
  const rolledBasis = free.basis();
  assert.ok(Math.abs(dot(beforeRollRight, rolledBasis.right) - Math.cos(0.4)) < 1e-6);
  assert.ok(Math.abs(rolledBasis.right[2]) > 0.35);
  free.setView('iso');
  assert.equal(free.roll, 0);
  assert.ok(Math.abs(free.basis().right[2]) < 1e-12);
});

test('Orbit Around modes (view-center, cursor-point, origin) preserve exact screen anchor', () => {
  const w = 1000, h = 800;

  // Origin pivot keeps [0, 0, 0] pinned at the exact same screen pixel across multi-step orbit.
  for (const freeOrbit of [false, true]) {
    const cam = new OrbitCamera();
    cam.aspect = w / h;
    cam.target = [40, 25, 18];
    cam.freeOrbit = freeOrbit;
    const origin: Vec3 = [0, 0, 0];
    const before = cam.project(origin, w, h);
    for (let i = 0; i < 15; i++) cam.orbit(14, 7, { pivot: origin, freeOrbit });
    const after = cam.project(origin, w, h);
    assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 1e-4,
      `Origin drifted on screen (free=${freeOrbit}): ${before} -> ${after}`);
    assert.ok(Math.hypot(cam.target[0] - 40, cam.target[1] - 25, cam.target[2] - 18) > 1);
  }

  // Cursor-point pivot keeps arbitrary 3D surface hit pinned under cursor in both perspective & ortho.
  for (const ortho of [false, true]) {
    const cam = new OrbitCamera();
    cam.aspect = w / h;
    cam.ortho = ortho;
    cam.freeOrbit = true;
    const pivot: Vec3 = [18, -12, 9];
    const before = cam.project(pivot, w, h);
    const distBefore = cam.distance;
    for (let i = 0; i < 12; i++) cam.orbit(-12, 9, { pivot });
    const after = cam.project(pivot, w, h);
    assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 1e-4,
      `Cursor pivot drifted (ortho=${ortho}): ${before} -> ${after}`);
    assert.ok(Math.abs(cam.distance - distBefore) < 1e-9);
  }
});

test('View Angle Lock restricts yaw, pitch, and roll independently', () => {
  // Yaw lock keeps azimuth/forward horizontally locked.
  const yawLocked = new OrbitCamera();
  yawLocked.viewAngleLock = { yaw: true, pitch: false, roll: false };
  const yawBefore = yawLocked.yaw;
  yawLocked.orbit(80, 0);
  assert.equal(yawLocked.yaw, yawBefore);
  yawLocked.orbit(80, 25);
  assert.equal(yawLocked.yaw, yawBefore);
  assert.ok(yawLocked.pitch !== Math.PI * 0.2);

  // Pitch lock keeps elevation locked while allowing yaw.
  const pitchLocked = new OrbitCamera();
  pitchLocked.viewAngleLock = { yaw: false, pitch: true, roll: false };
  const pitchBefore = pitchLocked.pitch;
  pitchLocked.orbit(30, 80);
  assert.equal(pitchLocked.pitch, pitchBefore);
  assert.ok(pitchLocked.yaw !== -Math.PI * 0.32);

  // Roll lock keeps horizon level through diagonal Free Orbit strokes AND blocks manual roll.
  const rollLocked = new OrbitCamera();
  rollLocked.freeOrbit = true;
  rollLocked.viewAngleLock = { yaw: false, pitch: false, roll: true };
  rollLocked.rotateRoll(0.75);
  assert.ok(Math.abs(rollLocked.basis().right[2]) < 1e-9);
  for (const [dx, dy] of [[30, 0], [0, 40], [-30, 0], [0, -40], [0, 220]]) {
    rollLocked.orbit(dx, dy);
    const right = rollLocked.basis().right;
    assert.ok(Math.abs(right[2]) < 1e-6, `Roll lock leaked horizon tilt: right.z=${right[2]}`);
  }
});

test('navigation preferences persist safely in localStorage and sanitize invalid payloads', () => {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
  };
  const custom: NavigationPreferences = {
    preset: 'solidworks',
    overrides: [{ button: 'right', ctrl: true, action: 'pan' }],
    freeOrbit: true,
    orbitAround: 'cursor-point',
    viewAngleLock: { yaw: false, pitch: true, roll: true },
    spaceToPan: false,
  };
  assert.equal(writeNavigationPreferences(custom, storage), true);
  assert.deepEqual(readNavigationPreferences(storage), {
    ...custom,
    overrides: [{ button: 'right', shift: false, ctrl: true, alt: false, action: 'pan' }],
  });

  // Malformed JSON & unknown fields sanitize back to safe defaults without throwing.
  backing.set(NAVIGATION_PREFERENCES_KEY, '{not-json');
  assert.deepEqual(readNavigationPreferences(storage), DEFAULT_NAVIGATION_PREFERENCES);
  assert.deepEqual(sanitizeNavigationPreferences({
    preset: 'nonexistent',
    orbitAround: 'invalid',
    overrides: [{ button: 'unknown', action: 'pan' }, { button: 'left', alt: true, action: 'zoom' }],
  }), {
    ...DEFAULT_NAVIGATION_PREFERENCES,
    overrides: [{ button: 'left', shift: false, ctrl: false, alt: true, action: 'zoom' }],
  });

  // Denied storage fails closed gracefully.
  const denied = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  assert.deepEqual(readNavigationPreferences(denied), DEFAULT_NAVIGATION_PREFERENCES);
  assert.equal(writeNavigationPreferences(custom, denied), false);
});

test('Navigation UI SSR renders presets, status bar switcher, display popover trigger, and help entries', () => {
  const prefs: NavigationPreferences = {
    preset: 'fusion',
    overrides: [{ button: 'right', alt: true, action: 'zoom' }],
    freeOrbit: true,
    orbitAround: 'cursor-point',
    viewAngleLock: { yaw: true, pitch: false, roll: false },
    spaceToPan: true,
  };
  const navState: NavigationPreferencesState = {
    preferences: prefs,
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

  const dialogHtml = renderToStaticMarkup(createElement(NavigationPreferencesPanel, {
    navigation: navState,
    reverseWheelZoom: false,
    onReverseWheelZoomChange: () => {},
  }));
  for (const p of NAVIGATION_PRESETS) {
    assert.ok(dialogHtml.includes(p.label), `Missing preset label ${p.label}`);
  }
  assert.match(dialogHtml, /Free Orbit/);
  assert.match(dialogHtml, /Space-hold to Pan/);
  assert.match(dialogHtml, /Reverse wheel zoom/);
  assert.match(dialogHtml, /Cursor point/);
  assert.match(dialogHtml, /View Angle Lock/);
  assert.match(dialogHtml, /Alt\+Right drag/);
  assert.match(dialogHtml, /Custom/);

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
      spacePanActive: true,
      onOpenPreferences: () => {},
    },
  }));
  assert.match(statusHtml, /Perspective/);
  assert.match(statusHtml, /aria-label="Navigation preset"/);
  assert.match(statusHtml, /<option value="fusion" selected="">Fusion \*<\/option>/);
  assert.match(statusHtml, />Free Orbit</);
  assert.match(statusHtml, />Pivot: Cursor</);
  assert.match(statusHtml, />Lock: Y</);
  assert.match(statusHtml, />Space Pan</);

  const displayHtml = renderToStaticMarkup(createElement(ViewDisplayControls, {
    doc: emptyDoc(),
    viewport: { current: null },
    cornerRight: { current: null },
    display: {
      displayOpen: true,
      setDisplayOpen: () => {},
      displayMode: 'shaded-with-edges',
      setDisplayMode: () => {},
      effectiveDisplayMode: 'shaded-with-edges',
      clearDisplayModeFailure: () => {},
      isolatedInstances: undefined,
      setIsolatedInstances: () => {},
      isolationSelection: [],
    },
    view: {
      ortho: false,
      sketching: false,
      navigationPreferences: {
        presetLabel: presetDefinitionOf('fusion').label,
        open: () => {},
      },
      ao: false,
      setAo: () => {},
      theme: 'dark',
      setTheme: () => {},
      rendering: false,
      printing: false,
      viewBackend: 'webgpu',
    },
    section: {
      section: null,
      documentSession: 1,
      setSection: () => {},
      sectionHatchOn: true,
      setSectionHatchOn: () => {},
      sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
      sectionFacePick: null,
      setSectionFacePick: () => {},
      sketchSection: () => {},
      cameraEye: () => [0, 0, 100] as Vec3,
    },
    analysis: {
      analysis: null,
      setAnalysis: () => {},
      mapKind: null,
      setMapKind: () => {},
      mapLegend: null,
      mapUnavailableReason: null,
      mapNote: null,
      mapScope: { kind: 'whole' } as unknown as Parameters<typeof ViewDisplayControls>[0]['analysis']['mapScope'],
      mapHover: null,
      setMapHover: () => {},
      mouldResult: null,
      mouldSpread: 0,
      setMouldSpread: () => {},
    },
    picking: {
      pickFilter: 'all',
      cyclePickFilter: () => {},
      snapStep: 1,
      cycleSnapStep: () => {},
      setSelection: () => {},
    },
    explodeStore: createValueStore(0),
  }));
  assert.match(displayHtml, /Navigation: Fusion…/);

  assert.equal(typeof ShortcutHelp, 'function');
  assert.ok(HELP_MOUSE.some(([k, v]) => k === 'Space-hold + Left-drag' && v === 'Pan viewport'));
});

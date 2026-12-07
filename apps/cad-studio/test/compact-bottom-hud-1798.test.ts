import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { emptyDoc } from '@barocss/cad-model/doc';
import { ViewportStatusBar } from '../src/ui/ViewportStatusBar.tsx';
import { shouldDismissPopover } from '../src/app/popoverBus.ts';
import { DEFAULT_NAVIGATION_PREFERENCES } from '../src/viewport/navigationPreferences.ts';

test('#1798 compactNav renders single-row status + Nav trigger while preserving non-compact mode', () => {
  const nav = {
    preferences: DEFAULT_NAVIGATION_PREFERENCES,
    setPreset: () => {},
    setFreeOrbit: () => {},
    setOrbitAround: () => {},
    setViewAngleLock: () => {},
    setZoomToCursor: () => {},
    setInvertZoom: () => {},
    setSensitivity: () => {},
    setOverride: () => {},
    clearOverrides: () => {},
    resetAll: () => {},
    overrides: [],
  } as never;

  const compactHtml = renderToStaticMarkup(createElement(ViewportStatusBar, {
    compactNav: true,
    ortho: false,
    busy: false,
    slow: false,
    modelUnavailable: false,
    fresh: true,
    doc: emptyDoc(),
    bodies: [],
    shownBodies: [],
    selection: { faces: [], edges: [], bodies: [] },
    lastMs: 12,
    hasInstances: false,
    viewportInstances: [],
    instanceEntries: new Map(),
    placedBusy: false,
    quickMeasurementEnabled: false,
    cursorSink: { current: null },
    navigationControls: {
      navigation: nav,
      onOpenPreferences: () => {},
    },
  }));

  assert.match(compactHtml, /data-nav-compact-trigger="true"/);
  assert.match(compactHtml, />Nav</);
  // Full dropdown menu is collapsed by default so bottom HUD stays on one crisp row
  assert.doesNotMatch(compactHtml, /aria-label="Viewport navigation menu"/);

  // Popover bus isolates new nav and tools popovers cleanly
  assert.equal(shouldDismissPopover('nav', 'nav'), false);
  assert.equal(shouldDismissPopover('tools', 'nav'), true);
  assert.equal(shouldDismissPopover('display', 'tools'), true);
});

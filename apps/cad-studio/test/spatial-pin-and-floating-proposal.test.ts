import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Proposal } from '@barocss/cad-model/engine/schema/proposals';
import type { Selection } from '@barocss/cad-model/app/commands';
import {
  AUTONOMY_MODES,
  DEFAULT_AUTONOMY_LEVEL,
  autonomyModeOf,
  formatAutonomyLabel,
  formatAutonomyTooltip,
  normalizeAutonomyLevel,
} from '../src/app/autonomyModes';
import { AUTONOMY_TIPS } from '../src/chat/useStudioChat';
import {
  addOrReuseSpatialPin,
  extractSpatialPinEntities,
  formatSpatialPinLabel,
  formatSpatialPinPlaceholder,
  formatSpatialPinPrompt,
  hasGeometrySelection,
  removeSpatialPin,
  spatialPinContextChips,
  type SpatialPin,
} from '../src/app/spatialPins';
import {
  FloatingProposalBar,
  handleFloatingProposalKeyDown,
  isInteractiveKeyTarget,
  type FloatingProposalBarProps,
  type FloatingProposalController,
} from '../src/ui/FloatingProposalBar';
import {
  SpatialPinPrompt,
  buildSpatialPinSubmission,
  type SpatialPinSubmitPayload,
} from '../src/ui/SpatialPinPrompt';
import { ChatIntegrationsPopover } from '../src/ui/ChatIntegrationsPopover';
import type { ProposalOverlay } from '../src/engine/client';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const { build } = createRequire(join(process.cwd(), 'package.json'))('esbuild') as typeof import('esbuild');

interface HookHarness {
  states: unknown[];
  cursor: number;
}

const shared = globalThis as typeof globalThis & { __ux933Hooks?: HookHarness };

function resetHooks(initial: unknown[] = []): HookHarness {
  const harness: HookHarness = { states: [...initial], cursor: 0 };
  shared.__ux933Hooks = harness;
  return harness;
}

function beginRender(): void {
  if (shared.__ux933Hooks) shared.__ux933Hooks.cursor = 0;
}

async function buildInteractiveModule<T>(
  entry: string,
  exportName: string,
  extraStubs: Record<string, string> = {},
): Promise<T> {
  const temp = await mkdtemp(join(tmpdir(), 'cad-ux933-ui-'));
  try {
    const outfile = join(temp, 'mod.mjs');
    await build({
      entryPoints: [resolve(entry)],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      jsx: 'automatic',
      logLevel: 'silent',
      plugins: [{
        name: 'ux933-hooks',
        setup(b) {
          b.onResolve({ filter: /^(react(?:\/jsx-runtime)?|@\/components\/.+|\.\/atoms|\.\/(?:chat|quickstart)\.css)$/ }, args => ({
            path: args.path,
            namespace: 'ux933',
          }));
          for (const key of Object.keys(extraStubs)) {
            b.onResolve({ filter: new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }, args => ({
              path: args.path,
              namespace: 'ux933-extra',
            }));
          }
          b.onLoad({ filter: /.*/, namespace: 'ux933-extra' }, ({ path }) => ({
            contents: extraStubs[path] ?? 'export {};',
          }));
          b.onLoad({ filter: /.*/, namespace: 'ux933' }, ({ path }) => {
            if (path === 'react') {
              return {
                contents: [
                  'export const Fragment = "fragment";',
                  'export const useState = (init) => {',
                  '  const h = globalThis.__ux933Hooks;',
                  '  const idx = h.cursor++;',
                  '  if (!(idx in h.states)) h.states[idx] = typeof init === "function" ? init() : init;',
                  '  const set = (next) => { h.states[idx] = typeof next === "function" ? next(h.states[idx]) : next; };',
                  '  return [h.states[idx], set];',
                  '};',
                  'export const useRef = (init) => ({ current: init });',
                  'export const useEffect = () => {};',
                  'export const useLayoutEffect = () => {};',
                  'export const useEffectEvent = (fn) => fn;',
                  'export const useMemo = (fn) => fn();',
                  'export const useCallback = (fn) => fn;',
                ].join('\n'),
              };
            }
            if (path === 'react/jsx-runtime') {
              return {
                contents: 'export const jsx = (type, props) => ({ type, props }), jsxs = jsx, Fragment = "fragment";',
              };
            }
            if (path.endsWith('/tool-button')) {
              return { contents: 'export const ToolIconButton = "button";' };
            }
            if (path.endsWith('/button')) {
              return { contents: 'export const Button = "button";' };
            }
            if (path.endsWith('/input')) {
              return { contents: 'export const Input = "input";' };
            }
            if (path.endsWith('/message')) {
              return { contents: 'export const Message = "div";' };
            }
            if (path.endsWith('/tool')) {
              return { contents: 'export const Tool = "div";' };
            }
            if (path.endsWith('/proposal')) {
              return { contents: 'export const ProposalLink = "div";' };
            }
            if (path.endsWith('/reasoning')) {
              return { contents: 'export const Reasoning = "div";' };
            }
            if (path.endsWith('/chat.css') || path.endsWith('/quickstart.css')) {
              return { contents: '' };
            }
            return { contents: 'export const Icon = "icon"; export const Kbd = "kbd";' };
          });
        },
      }],
    });
    const mod = await import(pathToFileURL(outfile).href);
    return mod[exportName] as T;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const walk = (node: Loose): Loose[] => {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(walk);
  if (typeof node.type === 'function') {
    return walk(node.type(node.props ?? {}));
  }
  return [node, ...walk(node.props?.children)];
};

const textOf = (node: Loose): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}));
    return textOf(node.props?.children);
  }
  return '';
};

const byLabel = (node: Loose, label: string) =>
  walk(node).find(el => el.props?.['aria-label'] === label);

const byText = (node: Loose, type: string, text: string) =>
  walk(node).find(el => el.type === type && textOf(el).trim() === text);

const InteractiveFloatingProposalBar = await buildInteractiveModule<(props: FloatingProposalBarProps) => Loose>(
  'src/ui/FloatingProposalBar.tsx',
  'FloatingProposalBar',
);
const InteractiveSpatialPinPrompt = await buildInteractiveModule<(props: Loose) => Loose>(
  'src/ui/SpatialPinPrompt.tsx',
  'SpatialPinPrompt',
);
const InteractiveIntegrationsPopover = await buildInteractiveModule<(props: Loose) => Loose>(
  'src/ui/ChatIntegrationsPopover.tsx',
  'ChatIntegrationsPopover',
);
const InteractiveChatPanel = await buildInteractiveModule<(props: Loose) => Loose>(
  'src/ui/ChatPanel.tsx',
  'ChatPanel',
  {
    '../chat/useStudioChat': `
      export const useStudioChat = () => ({
        status: { enabled: true, model: 'claude-sonnet' },
        runtime: {
          settings: { preference: 'auto', byok: { provider: 'anthropic', apiKey: '' } },
          resolved: { mode: 'local-mcp', label: 'Local MCP', badge: 'Local MCP', tone: 'ready', reason: '' },
          probingLocal: false,
          updateSettings: () => {},
          refreshLocalStatus: async () => {},
        },
        autonomy: 2,
        setAutonomy: () => {},
        messages: [],
        running: false,
        send: async () => true,
        stop: () => {},
        reset: () => {},
        notice: () => {},
        imageLimitNotice: () => null,
      });
    `,
    '../chat/useBrowserPartSummary': `
      export const useBrowserPartSummary = (source) => source ? {
        enabled: !!source.mockEnabled,
        ready: true,
        failed: false,
        toggle: source.onToggle ?? (() => {}),
      } : undefined;
    `,
    '../chat/useBrowserPartProposal': `
      export const useBrowserPartProposal = (_summary, proposal, readShared) => proposal && readShared ? {
        options: [{ kind: 'Extrude', title: 'Allow one Extrude proposal', enabled: !!proposal.mockEnabled, pending: false }],
        ready: true,
        failed: false,
        revoke: () => {},
        toggle: proposal.onToggle ?? (() => {}),
      } : undefined;
    `,
    './TaskRunApprovalHistory': 'export const TaskRunApprovalHistory = () => null;',
  },
);

// ---------------------------------------------------------------------------
// 1. AUTONOMY_MODES mapping & formatting
// ---------------------------------------------------------------------------

test('AUTONOMY_MODES maps levels 1..4 1:1 with human-readable labels, descriptions, and tooltips', () => {
  assert.equal(DEFAULT_AUTONOMY_LEVEL, 3);
  assert.equal(AUTONOMY_MODES.length, 4);
  assert.deepEqual(
    AUTONOMY_MODES.map(mode => [mode.level, mode.code, mode.label]),
    [
      [1, 'L1', 'Review All'],
      [2, 'L2', 'Smart Copilot'],
      [3, 'L3', 'Auto-Build Safe'],
      [4, 'L4', 'Autonomous Spec-Guard'],
    ],
  );
  assert.match(AUTONOMY_MODES[0].description, /3D diff proposal/);
  assert.match(AUTONOMY_MODES[1].description, /single feature\/parameter/);
  assert.match(AUTONOMY_MODES[2].description, /low\/medium-risk/);
  assert.match(AUTONOMY_MODES[3].description, /assemblies\/drawings\/locked parts/);

  assert.equal(normalizeAutonomyLevel(1), 1);
  assert.equal(normalizeAutonomyLevel('3'), 3);
  assert.equal(normalizeAutonomyLevel(0), 3);
  assert.equal(normalizeAutonomyLevel(99), 3);
  assert.equal(normalizeAutonomyLevel('invalid'), 3);
  assert.equal(autonomyModeOf(4).label, 'Autonomous Spec-Guard');
  assert.equal(formatAutonomyLabel(1), 'Review All');
  assert.equal(formatAutonomyTooltip(2), AUTONOMY_MODES[1].tooltip);
  assert.deepEqual(AUTONOMY_TIPS, AUTONOMY_MODES.map(mode => mode.tooltip));
});

// ---------------------------------------------------------------------------
// 2. FloatingProposalBar rendering, callbacks, partial leaveOut & keyboard
// ---------------------------------------------------------------------------

function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'P1',
    title: 'Add 4x M6 mounting holes',
    status: 'open',
    by: { agent: 'chat', model: 'claude' },
    at: '2026-12-01T00:00:00Z',
    base: 'rev0',
    ops: [],
    summary: '4 holes added',
    risk: {
      level: 'medium',
      features_touched: 2,
      references_broken: 0,
      hard_requirements_changed: [],
      approval: [],
    },
    ...overrides,
  };
}

function makeFloatingController(
  proposal: Proposal,
  overrides: Partial<FloatingProposalController> = {},
): FloatingProposalController {
  const doc = { ...emptyDoc(), proposals: [proposal] };
  const ghost: NonNullable<FloatingProposalController['ghost']> = {
    id: proposal.id,
    session: 0,
    base: doc,
    proposal,
    bodies: [{ volume: 950 } as BodyResult],
    placed: null,
    after: true,
    full: doc,
    shown: doc,
    parts: [
      { id: 'n2', kind: 'added', label: 'Mounting holes', children: [] },
      { id: 'n3', kind: 'changed', label: 'Edge fillet', children: [] },
      { id: 'n4', kind: 'deleted', label: 'Legacy boss', children: [] },
    ],
    leaveOut: [],
  };
  return {
    ghost,
    proposalOverlay: null,
    drawingCallouts: undefined,
    screwChangesAvailable: false,
    toggleScrewChanges: () => {},
    proposalBusy: false,
    reviewBlocked: false,
    isStale: () => false,
    showProposal: async () => {},
    rebaseIt: async () => {},
    tickPart: async () => {},
    flipGhost: () => {},
    acceptIt: async () => {},
    rejectIt: () => {},
    ...overrides,
  };
}

test('FloatingProposalBar renders nothing without an active open ghost proposal', () => {
  const proposal = makeProposal();
  const doc = { ...emptyDoc(), proposals: [proposal] };
  const html = renderToStaticMarkup(
    createElement(FloatingProposalBar, {
      controller: makeFloatingController(proposal, { ghost: null }),
      doc,
      bodies: [{ volume: 1000 } as BodyResult],
      fresh: true,
      massReady: true,
      placedPreviewEnabled: true,
    }),
  );
  assert.equal(html, '');
});

test('FloatingProposalBar displays identity, risk, quantitative deltas, stock removed, mate distance, and drawing callouts', () => {
  const proposal = makeProposal({ risk: { level: 'high', features_touched: 3, references_broken: 1, hard_requirements_changed: [], approval: [] } });
  const doc = { ...emptyDoc(), proposals: [proposal] };
  const overlay: ProposalOverlay = { added: null, removed: null, changedFaces: [], method: 'boolean', why: null, stockRemovedMM3: 42.5 };

  const html = renderToStaticMarkup(
    createElement(FloatingProposalBar, {
      controller: makeFloatingController(proposal, {
        proposalOverlay: overlay,
        drawingCallouts: {
          changes: [{
            key: 'c1',
            fitChanged: true,
            before: { sheet: 0, sheetName: 'Sheet 1', view: 'front', id: 'hole-1', kind: 'diameter', lines: ['Ø6'] },
            after: { sheet: 0, sheetName: 'Sheet 1', view: 'front', id: 'hole-1', kind: 'diameter', lines: ['Ø6.5 H7'] },
          }],
        },
      }),
      doc,
      bodies: [{ volume: 1000 } as BodyResult],
      fresh: true,
      massReady: true,
      placedPreviewEnabled: true,
    }),
  );
  assert.match(html, /P1/);
  assert.match(html, /Add 4x M6 mounting holes/);
  assert.match(html, /high risk/);
  assert.match(html, /Stock −42\.5 mm³/);
  assert.match(html, /−50 mm³ \(−5%\)/);
  assert.match(html, /1 callout · fit/);
  assert.match(html, /Parts \(3\/3\)/);
  assert.match(html, /Before/);
  assert.match(html, /After/);

  // Mate distance variant
  const mateCtrl = makeFloatingController(proposal);
  mateCtrl.ghost = {
    ...mateCtrl.ghost!,
    placed: { kind: 'ready', volumeChange: 0, distanceMate: { before: 12.5, after: 18.0 } } as Loose,
  };
  const mateHtml = renderToStaticMarkup(
    createElement(FloatingProposalBar, {
      controller: mateCtrl,
      doc,
      bodies: [{ volume: 1000 } as BodyResult],
      fresh: true,
      massReady: true,
      placedPreviewEnabled: true,
    }),
  );
  assert.match(mateHtml, /Mate 18 mm/);
});

test('FloatingProposalBar interactive Before/After toggle, partial leaveOut checkboxes, and Accept/Reject/Rebase/Hide callbacks', async () => {
  const proposal = makeProposal();
  const doc = { ...emptyDoc(), proposals: [proposal] };
  const calls: string[] = [];
  const baseCtrl = makeFloatingController(proposal, {
    flipGhost: () => calls.push('flip'),
    showProposal: async p => { calls.push(`hide:${p.id}`); },
    rejectIt: p => calls.push(`reject:${p.id}`),
    acceptIt: async p => { calls.push(`accept:${p.id}`); },
    rebaseIt: async p => { calls.push(`rebase:${p.id}`); },
    tickPart: async (id, checked) => { calls.push(`tick:${id}:${checked}`); },
  });

  resetHooks();
  beginRender();
  const closedView = InteractiveFloatingProposalBar({
    controller: baseCtrl,
    doc,
    bodies: [{ volume: 1000 } as BodyResult],
    fresh: true,
    massReady: true,
    placedPreviewEnabled: true,
  });

  const flipBtn = byLabel(closedView, 'Show before');
  assert.ok(flipBtn);
  flipBtn.props.onClick();
  byText(closedView, 'button', 'Hide').props.onClick();
  byText(closedView, 'button', 'Reject').props.onClick();
  byText(closedView, 'button', 'Accept⌘↵').props.onClick();

  // Open Parts popover and untick feature n2
  const partsBtn = byLabel(closedView, 'Select features for P1');
  assert.ok(partsBtn);
  partsBtn.props.onClick();

  beginRender();
  const openView = InteractiveFloatingProposalBar({
    controller: { ...baseCtrl, ghost: { ...baseCtrl.ghost!, leaveOut: ['n3'] } },
    doc,
    bodies: [{ volume: 1000 } as BodyResult],
    fresh: true,
    massReady: true,
    placedPreviewEnabled: true,
  });

  const keepN2 = byLabel(openView, 'Keep n2');
  const keepN3 = byLabel(openView, 'Keep n3');
  const keepN4 = byLabel(openView, 'Keep n4');
  assert.equal(keepN2.props.checked, true);
  assert.equal(keepN3.props.checked, false);
  assert.equal(keepN4.props.disabled, true, 'deleted feature checkbox stays disabled');
  keepN2.props.onChange({ currentTarget: { checked: false } });
  assert.ok(byText(openView, 'button', 'Accept 2 of 3⌘↵'));

  // Stale proposal shows Rebase & preview instead of Accept
  beginRender();
  const staleView = InteractiveFloatingProposalBar({
    controller: { ...baseCtrl, isStale: () => true },
    doc,
    bodies: [{ volume: 1000 } as BodyResult],
    fresh: true,
    massReady: true,
    placedPreviewEnabled: true,
  });
  const rebaseBtn = byText(staleView, 'button', 'Rebase & preview');
  assert.ok(rebaseBtn);
  rebaseBtn.props.onClick();

  assert.deepEqual(calls, ['flip', 'hide:P1', 'reject:P1', 'accept:P1', 'tick:n2:false', 'rebase:P1']);
});

test('handleFloatingProposalKeyDown handles Space and Cmd/Ctrl+Enter safely without stealing input keys', () => {
  const makeEvent = (overrides: Partial<Loose> = {}) => {
    let prevented = false;
    let stopped = false;
    return {
      key: ' ',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      target: { tagName: 'CANVAS' },
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
      get prevented() { return prevented; },
      get stopped() { return stopped; },
      ...overrides,
    };
  };

  let flips = 0;
  let accepts = 0;
  let closed = 0;
  const baseOpts = {
    disabled: false,
    stale: false,
    proposalBusy: false,
    reviewBlocked: false,
    partsOpen: false,
    calloutsOpen: false,
    onClosePopovers: () => { closed++; },
    onFlip: () => { flips++; },
    onAccept: () => { accepts++; },
  };

  // Space on canvas toggles Before/After
  const spaceEv = makeEvent({ key: ' ' });
  assert.equal(handleFloatingProposalKeyDown(spaceEv as Loose, baseOpts), true);
  assert.equal(spaceEv.prevented, true);
  assert.equal(flips, 1);

  // Space inside interactive elements is ignored
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']) {
    const ignored = makeEvent({ key: ' ', target: { tagName } });
    assert.equal(isInteractiveKeyTarget(ignored.target as Loose), true);
    assert.equal(handleFloatingProposalKeyDown(ignored as Loose, baseOpts), false);
  }
  const editable = makeEvent({ key: ' ', target: { tagName: 'DIV', isContentEditable: true } });
  assert.equal(handleFloatingProposalKeyDown(editable as Loose, baseOpts), false);
  assert.equal(flips, 1);

  // Cmd+Enter and Ctrl+Enter accept when active and unblocked
  const cmdEnter = makeEvent({ key: 'Enter', metaKey: true });
  assert.equal(handleFloatingProposalKeyDown(cmdEnter as Loose, baseOpts), true);
  assert.equal(accepts, 1);

  const ctrlEnter = makeEvent({ key: 'Enter', ctrlKey: true });
  assert.equal(handleFloatingProposalKeyDown(ctrlEnter as Loose, baseOpts), true);
  assert.equal(accepts, 2);

  // Blocked when stale, busy, reviewBlocked, or typing in textarea
  assert.equal(handleFloatingProposalKeyDown(makeEvent({ key: 'Enter', metaKey: true }) as Loose, { ...baseOpts, stale: true }), false);
  assert.equal(handleFloatingProposalKeyDown(makeEvent({ key: 'Enter', metaKey: true }) as Loose, { ...baseOpts, proposalBusy: true }), false);
  assert.equal(handleFloatingProposalKeyDown(makeEvent({ key: 'Enter', metaKey: true }) as Loose, { ...baseOpts, reviewBlocked: true }), false);
  assert.equal(handleFloatingProposalKeyDown(makeEvent({ key: 'Enter', metaKey: true, target: { tagName: 'TEXTAREA' } }) as Loose, baseOpts), false);
  assert.equal(accepts, 2);

  // Escape closes open popovers
  const escEv = makeEvent({ key: 'Escape' });
  assert.equal(handleFloatingProposalKeyDown(escEv as Loose, { ...baseOpts, partsOpen: true }), true);
  assert.equal(closed, 1);
});

// ---------------------------------------------------------------------------
// 3. Spatial Pins & SpatialPinPrompt flow
// ---------------------------------------------------------------------------

test('spatialPins extracts persistent B-Rep entities, deduplicates pins, and formats structured prompts', () => {
  const bodies: BodyResult[] = [{
    key: 'b1',
    mesh: {
      faces: [
        { name: 'n1.top+extra' },
        { name: 'n1.front' },
      ],
      edges: [
        { names: ['n1.e0'] },
      ],
    },
  } as unknown as BodyResult];

  const empty: Selection = { faces: [], edges: [], bodies: [], vertices: [] };
  assert.equal(hasGeometrySelection(empty), false);

  const sel1: Selection = { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] };
  assert.equal(hasGeometrySelection(sel1), true);
  const entities1 = extractSpatialPinEntities(sel1, bodies);
  assert.deepEqual(entities1, [{ kind: 'face', name: 'n1.top' }]);
  assert.equal(formatSpatialPinLabel(entities1), 'n1.top');

  // Create #1
  const r1 = addOrReuseSpatialPin([], entities1, { point: [10, 20, 5], anchor: { x: 100, y: 120 } });
  assert.equal(r1.created, true);
  assert.equal(r1.activePin?.index, 1);
  assert.equal(r1.pins.length, 1);

  // Deduplicate identical entity set -> reuses #1 and updates anchor
  const r1Dup = addOrReuseSpatialPin(r1.pins, entities1, { anchor: { x: 150, y: 160 } });
  assert.equal(r1Dup.created, false);
  assert.equal(r1Dup.activePin?.index, 1);
  assert.deepEqual(r1Dup.activePin?.anchor, { x: 150, y: 160 });
  assert.equal(r1Dup.pins.length, 1);

  // Create #2 for edge + body + vertex
  const sel2: Selection = {
    faces: [],
    edges: [{ body: 0, edge: 0 }],
    bodies: [0],
    vertices: [{ body: 0, at: [1.234, -0, 5] }],
  };
  const entities2 = extractSpatialPinEntities(sel2, bodies);
  assert.deepEqual(entities2, [
    { kind: 'edge', name: 'n1.e0' },
    { kind: 'body', name: 'b1' },
    { kind: 'vertex', name: 'b1@(1.23,0,5)' },
  ]);
  assert.equal(formatSpatialPinLabel(entities2), 'n1.e0 +2');

  const r2 = addOrReuseSpatialPin(r1Dup.pins, entities2);
  assert.equal(r2.created, true);
  assert.equal(r2.activePin?.index, 2);

  assert.equal(formatSpatialPinPlaceholder(r1Dup.activePin, r2.pins), 'Ask AI about #1 (n1.top)…');
  assert.equal(formatSpatialPinPlaceholder(null, []), 'Ask AI about this model…');

  const prompt = formatSpatialPinPrompt('Add a 2 mm chamfer along #2 and counterbore on #1', r2.pins);
  assert.equal(
    prompt,
    'Add a 2 mm chamfer along #2 and counterbore on #1\n\n[Spatial pins: #1 (face n1.top @ (10, 20, 5 mm)); #2 (edge n1.e0; body b1; vertex b1@(1.23,0,5))]',
  );

  // Context chips omit vertices and deduplicate face/edge/body
  assert.deepEqual(spatialPinContextChips(r2.pins), [
    { kind: 'face', name: 'n1.top' },
    { kind: 'edge', name: 'n1.e0' },
    { kind: 'body', name: 'b1' },
  ]);

  // Removing #1 leaves #2; adding a new pin gets #3
  const afterRemove = removeSpatialPin(r2.pins, 1);
  assert.deepEqual(afterRemove.map(p => p.index), [2]);
  const r3 = addOrReuseSpatialPin(afterRemove, [{ kind: 'face', name: 'n1.front' }]);
  assert.equal(r3.activePin?.index, 3);
});

test('SpatialPinPrompt submits structured prompt with viewport snapshot toggle and dismisses on Esc', () => {
  const pin1: SpatialPin = {
    index: 1,
    key: 'face:n1.top',
    entities: [{ kind: 'face', name: 'n1.top' }],
    label: 'n1.top',
    anchor: { x: 240, y: 180 },
  };
  const submissions: SpatialPinSubmitPayload[] = [];
  const removed: number[] = [];
  let dismissed = 0;

  resetHooks();
  beginRender();
  const view1 = InteractiveSpatialPinPrompt({
    open: true,
    pins: [pin1],
    activePin: pin1,
    captureViewportAvailable: true,
    onRemovePin: (idx: number) => removed.push(idx),
    onClearPins: () => {},
    onSubmit: (payload: SpatialPinSubmitPayload) => submissions.push(payload),
    onClose: () => { dismissed++; },
  });

  // Verify placeholder, pin badge, and remove control
  const input = byLabel(view1, 'Inline AI prompt');
  assert.equal(input.props.placeholder, 'Ask AI about #1 (n1.top)…');
  assert.ok(byLabel(view1, 'Spatial pin #1: n1.top'));

  // Type prompt text and submit (snapshot enabled by default)
  input.props.onChange({ target: { value: 'Add M5 tapped hole at center of #1' } });
  beginRender();
  const view2 = InteractiveSpatialPinPrompt({
    open: true,
    pins: [pin1],
    activePin: pin1,
    captureViewportAvailable: true,
    onRemovePin: (idx: number) => removed.push(idx),
    onClearPins: () => {},
    onSubmit: (payload: SpatialPinSubmitPayload) => submissions.push(payload),
    onClose: () => { dismissed++; },
  });
  const form = walk(view2).find(el => el.type === 'form');
  form.props.onSubmit({ preventDefault() {} });

  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].includeViewport, true);
  assert.match(submissions[0].prompt, /Add M5 tapped hole at center of #1/);
  assert.match(submissions[0].prompt, /#1 \(face n1\.top\)/);
  assert.deepEqual(submissions[0].chips, [{ kind: 'face', name: 'n1.top' }]);

  // Toggle snapshot off and submit again
  const snapBtn = byLabel(view2, 'Attach live viewport snapshot');
  assert.equal(snapBtn.props['aria-pressed'], true);
  snapBtn.props.onClick();

  beginRender();
  const view3 = InteractiveSpatialPinPrompt({
    open: true,
    pins: [pin1],
    activePin: pin1,
    captureViewportAvailable: true,
    onRemovePin: (idx: number) => removed.push(idx),
    onClearPins: () => {},
    onSubmit: (payload: SpatialPinSubmitPayload) => submissions.push(payload),
    onClose: () => { dismissed++; },
  });
  assert.equal(byLabel(view3, 'Attach live viewport snapshot').props['aria-pressed'], false);

  // Escape dismisses and stops propagation
  let escPrevented = false;
  let escStopped = false;
  byLabel(view3, 'Inline AI prompt').props.onKeyDown({
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);
  assert.equal(dismissed, 1);

  // Remove pin chip
  byLabel(view3, 'Remove pin #1').props.onClick();
  assert.deepEqual(removed, [1]);

  // Blank submission is rejected
  assert.equal(buildSpatialPinSubmission('   ', [pin1], true), null);
});

// ---------------------------------------------------------------------------
// 4. ChatPanel Integrations popover & Autonomy labels
// ---------------------------------------------------------------------------

test('ChatIntegrationsPopover toggles WebMCP and Browser Proposal controls with active dot indicator', () => {
  const calls: string[] = [];
  const browserSummary = {
    enabled: true,
    ready: true,
    failed: false,
    toggle: () => calls.push('summary'),
  };
  const browserProposal = {
    options: [
      { kind: 'Extrude', title: 'Allow Extrude proposal', enabled: false, pending: false },
      { kind: 'Hole', title: 'Allow Hole proposal', enabled: true, pending: false },
    ],
    ready: true,
    failed: false,
    toggle: (kind: string) => calls.push(`proposal:${kind}`),
  };

  resetHooks();
  beginRender();
  const closed = InteractiveIntegrationsPopover({ browserSummary, browserProposal });
  const trigger = byLabel(closed, 'Integrations');
  assert.ok(trigger);
  assert.equal(trigger.props['aria-expanded'], false);
  assert.equal(trigger.props['data-integrations-active'], 'true');
  assert.equal(byLabel(closed, 'Chat integrations'), undefined);

  // Open popover
  trigger.props.onClick();
  beginRender();
  const opened = InteractiveIntegrationsPopover({ browserSummary, browserProposal });
  assert.ok(byLabel(opened, 'Chat integrations'));
  const webMcpBtn = byLabel(opened, 'Share part summary and plane measurements with browser tools');
  const extrudeBtn = byLabel(opened, 'Allow one browser Extrude proposal');
  const holeBtn = byLabel(opened, 'Allow one browser Hole proposal');
  assert.ok(webMcpBtn);
  assert.ok(extrudeBtn);
  assert.ok(holeBtn);
  webMcpBtn.props.onClick();
  extrudeBtn.props.onClick();
  assert.deepEqual(calls, ['summary', 'proposal:Extrude']);

  // Inactive indicator when nothing is enabled & empty state when unavailable
  const emptyHtml = renderToStaticMarkup(createElement(ChatIntegrationsPopover, { defaultOpen: true }));
  assert.match(emptyHtml, /data-integrations-active="false"/);
  assert.match(emptyHtml, /No browser tool integrations \(WebMCP\)/);
});

test('ChatPanel renders human-readable autonomy labels with numeric values 1..4 and moves WebMCP into Integrations popover', () => {
  const prevWindow = (globalThis as Loose).window;
  (globalThis as Loose).window = { location: { hostname: 'localhost' } };
  try {
    resetHooks();
    beginRender();
    const tree = InteractiveChatPanel({
      base: emptyDoc,
      evaluate: async () => [],
      blocked: null,
      onPreview: () => {},
      check: async () => null,
      onCommit: () => {},
      context: [],
      onSelect: () => {},
      onClose: () => {},
      browserSummary: { mockEnabled: true } as Loose,
      browserProposal: { mockEnabled: false } as Loose,
    });

    const select = byLabel(tree, 'Autonomy');
    assert.ok(select);
    assert.equal(select.type, 'select');
    const options = walk(select).filter(el => el.type === 'option');
    assert.deepEqual(
      options.map(opt => [opt.props.value, textOf(opt)]),
      [
        [1, 'Review All'],
        [2, 'Smart Copilot'],
        [3, 'Auto-Build Safe'],
        [4, 'Autonomous Spec-Guard'],
      ],
    );

    // Integrations trigger is in the header with active indicator, while WebMCP button stays inside the closed popover
    const integrationsBtn = byLabel(tree, 'Integrations');
    assert.ok(integrationsBtn);
    assert.equal(integrationsBtn.props['data-integrations-active'], 'true');
    assert.equal(byLabel(tree, 'Share part summary and plane measurements with browser tools'), undefined);
  } finally {
    if (prevWindow === undefined) delete (globalThis as Loose).window;
    else (globalThis as Loose).window = prevWindow;
  }
});

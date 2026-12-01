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
import { computeDesignHealth, type HealthCheckItem } from '../src/app/designHealth';
import { buildExportMenuItems, ExportMenu, type ExportMenuExchange } from '../src/ui/ExportMenu';
import { DesignHealthPill } from '../src/ui/DesignHealthPill';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const shared = globalThis as typeof globalThis & { __ux931Hooks?: { state: boolean } };
const { build } = createRequire(join(process.cwd(), 'package.json'))('esbuild') as typeof import('esbuild');

async function buildInteractiveModule<T>(entry: string, exportName: string): Promise<T> {
  const temp = await mkdtemp(join(tmpdir(), 'cad-ux931-ui-'));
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
        name: 'ux931-hooks',
        setup(b) {
          b.onResolve({ filter: /^(react(?:\/jsx-runtime)?|@\/components\/ui\/.+|\.\/atoms)$/ }, args => ({ path: args.path, namespace: 'ux931' }));
          b.onLoad({ filter: /.*/, namespace: 'ux931' }, ({ path }) => {
            if (path === 'react') {
              return {
                contents: [
                  'export const useState = (init) => [globalThis.__ux931Hooks.state, (next) => { globalThis.__ux931Hooks.state = typeof next === "function" ? next(globalThis.__ux931Hooks.state) : next; }];',
                  'export const useRef = (init) => ({ current: init });',
                  'export const useEffect = () => {};',
                  'export const useLayoutEffect = () => {};',
                ].join('\n'),
              };
            }
            if (path === 'react/jsx-runtime') {
              return { contents: 'export const jsx = (type, props) => ({ type, props }), jsxs = jsx, Fragment = "fragment";' };
            }
            if (path.endsWith('/dropdown-menu')) {
              return { contents: 'export const DropdownMenuItem = "dropdown-menu-item";' };
            }
            if (path.endsWith('/tool-button')) {
              return { contents: 'export const ToolIconButton = "button";' };
            }
            if (path.endsWith('/button')) {
              return { contents: 'export const Button = "button";' };
            }
            return { contents: 'export const Icon = "icon";' };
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

const walk = (node: Loose): Loose[] => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(walk) : [node, ...walk(node.props?.children)];
const byLabel = (node: Loose, label: string) => walk(node).find(el => el.props?.['aria-label'] === label);

const InteractiveExportMenu = await buildInteractiveModule<(props: Loose) => Loose>('src/ui/ExportMenu.tsx', 'ExportMenu');
const InteractiveHealthPill = await buildInteractiveModule<(props: Loose) => Loose>('src/ui/DesignHealthPill.tsx', 'DesignHealthPill');

// StudioTopBar imports TemplatePicker -> samples.ts which uses Vite's import.meta.glob.
// Bundle StudioTopBar with samples stubbed and its own React SSR renderer so it runs cleanly under Node.
const renderStudioTopBar = await (async () => {
  const temp = await mkdtemp(join(tmpdir(), 'cad-ux931-topbar-'));
  try {
    const outfile = join(temp, 'topbar.mjs');
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { StudioTopBar } from './src/ui/StudioTopBar.tsx';
          export const render = (props) => renderToStaticMarkup(createElement(StudioTopBar, props));
        `,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      jsx: 'automatic',
      logLevel: 'silent',
      plugins: [{
        name: 'stub-vite-glob',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/app\/samples$/ }, args => ({ path: args.path, namespace: 'stub-samples' }));
          b.onLoad({ filter: /.*/, namespace: 'stub-samples' }, () => ({
            contents: 'export const ROBOT_SAMPLES = []; export const robotSampleFile = async () => null;',
          }));
        },
      }],
    });
    const mod = await import(pathToFileURL(outfile).href);
    return mod.render as (props: Loose) => string;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
})();

test('buildExportMenuItems builds CAD and optional robotics items with disabled states', () => {
  const base = buildExportMenuItems({
    stl() {},
    async threeMf() {},
    async step() {},
  });
  assert.deepEqual(base.map(i => i.label), ['Export STL', 'Export 3MF', 'Export STEP']);
  assert.ok(base.every(i => !i.disabled && i.description.length > 0 && i.icon.length > 0));

  const full = buildExportMenuItems({
    stl() {},
    async threeMf() {},
    async step() {},
    editableCopy: { async run() {}, disabled: true },
    async iges() {},
    urdf: { run() {}, disabled: false },
    mjcf: { run() {}, disabled: true },
  });
  assert.deepEqual(full.map(i => i.label), [
    'Export STL',
    'Export 3MF',
    'Export STEP',
    'Review editable STEP copy',
    'Export IGES',
    'Export URDF',
    'Export MJCF',
  ]);
  assert.equal(full.find(i => i.id === 'editable-step-copy')?.disabled, true);
  assert.equal(full.find(i => i.id === 'urdf')?.disabled, false);
  assert.equal(full.find(i => i.id === 'mjcf')?.disabled, true);
});

test('ExportMenu renders accessible trigger and dropdown items with disabled attributes', () => {
  const exchange: ExportMenuExchange = {
    stl() {},
    async threeMf() {},
    async step() {},
    editableCopy: { async run() {}, disabled: true },
    async iges() {},
    urdf: { run() {}, disabled: false },
    mjcf: { run() {}, disabled: true },
  };
  const closedHtml = renderToStaticMarkup(createElement(ExportMenu, { exchange }));
  assert.match(closedHtml, /aria-label="Export"/);
  assert.match(closedHtml, /aria-haspopup="menu"/);
  assert.match(closedHtml, /aria-expanded="false"/);
  assert.doesNotMatch(closedHtml, /role="menu"/);

  const openHtml = renderToStaticMarkup(createElement(ExportMenu, { exchange, defaultOpen: true }));
  assert.match(openHtml, /aria-expanded="true"/);
  assert.match(openHtml, /role="menu"[^>]*aria-label="Export"/);
  for (const label of [
    'Export STL',
    'Export 3MF',
    'Export STEP',
    'Review editable STEP copy',
    'Export IGES',
    'Export URDF',
    'Export MJCF',
  ]) {
    assert.match(openHtml, new RegExp(`role="menuitem"[^>]*aria-label="${label}"`), label);
  }
  assert.match(openHtml, /aria-label="Review editable STEP copy"[^>]*disabled=""/);
  assert.match(openHtml, /aria-label="Export MJCF"[^>]*disabled=""/);
  assert.match(openHtml, /ROBOTICS/);
});

test('ExportMenu interactive toggle, callbacks, disabled guards, and overflow close', () => {
  shared.__ux931Hooks = { state: false };
  const calls: string[] = [];
  let overflowClosed = 0;
  const exchange: ExportMenuExchange = {
    stl() { calls.push('stl'); },
    async threeMf() { calls.push('3mf'); },
    async step() { calls.push('step'); },
    editableCopy: { async run() { calls.push('editable'); }, disabled: true },
    async iges() { calls.push('iges'); },
    urdf: { run() { calls.push('urdf'); }, disabled: false },
    mjcf: { run() { calls.push('mjcf'); }, disabled: true },
  };
  const props = { exchange, inOverflow: true, onCloseOverflow: () => { overflowClosed++; } };

  // Closed initially; inOverflow wraps trigger in DropdownMenuItem.
  let tree = InteractiveExportMenu(props);
  assert.ok(walk(tree).some(el => el.type === 'dropdown-menu-item'));
  assert.equal(byLabel(tree, 'Export STL'), undefined);

  // Open via trigger click.
  byLabel(tree, 'Export').props.onClick({ detail: 1 });
  assert.equal(shared.__ux931Hooks.state, true);
  tree = InteractiveExportMenu(props);

  // Clicking disabled item does not run callback or close menu.
  byLabel(tree, 'Review editable STEP copy').props.onClick();
  byLabel(tree, 'Export MJCF').props.onClick();
  assert.deepEqual(calls, []);
  assert.equal(shared.__ux931Hooks.state, true);
  assert.equal(overflowClosed, 0);

  // Clicking enabled items invokes callback, closes menu, and closes overflow.
  for (const [label, expected] of [
    ['Export STL', 'stl'],
    ['Export 3MF', '3mf'],
    ['Export STEP', 'step'],
    ['Export IGES', 'iges'],
    ['Export URDF', 'urdf'],
  ] as const) {
    shared.__ux931Hooks.state = true;
    tree = InteractiveExportMenu(props);
    byLabel(tree, label).props.onClick();
    assert.equal(calls.at(-1), expected);
    assert.equal(shared.__ux931Hooks.state, false);
  }
  assert.equal(overflowClosed, 5);
});

test('DesignHealthPill renders compact status pill across idle, ok, warn, and fail states', () => {
  const idle = computeDesignHealth({});
  const ok = computeDesignHealth({
    spec: { summary: { pass: 3, fail: 0, unknown: 0 }, outcomes: {} },
  });
  const warn = computeDesignHealth({
    printWarnings: ['Open shell', 'Thin wall'],
  });
  const fail = computeDesignHealth({
    modelUnavailable: true,
  });

  for (const [report, expectedStatus, expectedBadge] of [
    [idle, 'idle', 'Checks'],
    [ok, 'ok', '✓ Spec 3/3'],
    [warn, 'warn', '⚠ 2 checks'],
    [fail, 'fail', '✗ 1 fail'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(DesignHealthPill, { report }));
    assert.match(html, new RegExp(`data-health-status="${expectedStatus}"`));
    assert.ok(html.includes(expectedBadge), expectedBadge);
    assert.match(html, /aria-haspopup="dialog"/);
    assert.match(html, /aria-expanded="false"/);
  }

  const openOkHtml = renderToStaticMarkup(createElement(DesignHealthPill, { report: ok, defaultOpen: true }));
  assert.match(openOkHtml, /role="dialog"[^>]*aria-label="Design health checks"/);
  assert.match(openOkHtml, /All active design checks are passing/);
});

test('DesignHealthPill interactive popover toggle, entity highlight, and Fix with AI callbacks', () => {
  shared.__ux931Hooks = { state: false };
  const report = computeDesignHealth({
    spec: {
      summary: { pass: 1, fail: 1, unknown: 0 },
      outcomes: {
        R1: { status: 'fail', measured: 1.2, entities: ['n1.side0'], hint: 'Increase thickness' },
      },
    },
    printWarnings: ['Overhang warning'],
  });

  const selected: HealthCheckItem[] = [];
  const prompts: { prompt: string; item?: HealthCheckItem }[] = [];
  const props = {
    report,
    onSelectEntities: (item: HealthCheckItem) => selected.push(item),
    onFixWithAi: (prompt: string, item?: HealthCheckItem) => prompts.push({ prompt, item }),
  };

  let tree = InteractiveHealthPill(props);
  assert.equal(byLabel(tree, 'Design health checks'), undefined);

  // Open popover by clicking pill.
  byLabel(tree, `Design health: ${report.badgeText}`).props.onClick();
  assert.equal(shared.__ux931Hooks.state, true);
  tree = InteractiveHealthPill(props);
  assert.ok(byLabel(tree, 'Design health checks'));

  // Clicking highlightable spec item selects its entities.
  byLabel(tree, 'Highlight Requirement R1').props.onClick();
  assert.equal(selected.length, 1);
  assert.deepEqual(selected[0].entities, ['n1.side0']);

  // Non-entity warning item does not have a Locate button.
  assert.equal(byLabel(tree, 'Locate Print / DFM warning'), undefined);
  assert.ok(byLabel(tree, 'Locate Requirement R1'));

  // Clicking Fix with AI sends structured prompt and closes popover.
  byLabel(tree, 'Fix with AI: Requirement R1').props.onClick();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].prompt, /\[FAIL · SPEC\] Requirement R1/);
  assert.equal(prompts[0].item?.id, 'spec:R1');
  assert.equal(shared.__ux931Hooks.state, false);

  // Reopen and click Fix all with AI.
  shared.__ux931Hooks.state = true;
  tree = InteractiveHealthPill(props);
  byLabel(tree, 'Fix all with AI').props.onClick();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].prompt, /1\. \[FAIL · SPEC\]/);
  assert.match(prompts[1].prompt, /2\. \[WARN · DFM\]/);
  assert.equal(prompts[1].item, undefined);
  assert.equal(shared.__ux931Hooks.state, false);
});

test('StudioTopBar consolidates export actions into Export menu and renders DesignHealthPill', () => {
  const report = computeDesignHealth({
    spec: { summary: { pass: 2, fail: 0, unknown: 0 }, outcomes: {} },
  });
  const html = renderStudioTopBar({
    file: {
      name: 'Bracket-01',
      dirty: false,
      rename() {},
      newPart() {},
      async open() {},
      save() {},
      async insertPart() {},
    },
    workspace: {
      rendering: false,
      drawing: false,
      sketchButton: null,
      requestMode() {},
      requestSketch() {},
      finishSketch() {},
      finishBlocked: false,
      focus: { remember() {}, take: () => null, dialog: null },
    },
    history: {
      undo: { text: 'Undo', disabled: true },
      redo: { text: 'Redo', disabled: true },
      replay() {},
    },
    panels: {
      chat: { open: false, toggle() {} },
      library: { open: false, toggle() {} },
      parameters: { open: false, toggle() {} },
      versions: { open: false, toggle() {} },
    },
    template: {
      doc: emptyDoc(),
      onTemplate() {},
      onNotice() {},
    },
    exchange: {
      stl() {},
      async threeMf() {},
      async step() {},
      editableCopy: { async run() {}, disabled: false },
      async iges() {},
    },
    health: {
      report,
      onSelectEntities() {},
      onFixWithAi() {},
    },
  });

  // Unified Export trigger exists; individual topbar export buttons are consolidated.
  assert.match(html, /aria-label="Export"/);
  assert.doesNotMatch(html, /aria-label="Export STL"/);
  assert.doesNotMatch(html, /aria-label="Export 3MF"/);
  assert.doesNotMatch(html, /aria-label="Export STEP"/);
  assert.doesNotMatch(html, /aria-label="Export IGES"/);
  assert.doesNotMatch(html, /aria-label="Review editable STEP copy"/);

  // Design health pill is rendered in topbar.
  assert.match(html, /aria-label="Design health: ✓ Spec 2\/2"/);
  assert.match(html, /data-health-status="ok"/);
});

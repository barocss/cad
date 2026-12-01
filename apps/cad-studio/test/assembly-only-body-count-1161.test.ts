import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emptyDoc, rectanglePart, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import {
  countRenderedInstanceBodies,
  formatEvalMs,
  resolveBrowserBodyReadout,
  resolveStatusBarReadout,
  sumRenderedInstanceEvalMs,
} from '../src/ui/studioBodyReadout';

const studioRoot = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(studioRoot, 'package.json'))('esbuild') as typeof import('esbuild');

const makeBody = (key: string, kind: 'solid' | 'sheet' = 'solid'): BodyResult => ({
  key,
  ref: { node: 1, side: 'solid' },
  mesh: { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], edges: [], bounds: { min: [0, 0, 0], max: [1, 1, 1] } },
  topology: kind === 'solid'
    ? { kind: 'solid', openShells: 0, boundaryEdges: 0 }
    : { kind: 'sheet', openShells: 1, boundaryEdges: 4 },
} as unknown as BodyResult);

const makeAssemblyOnlyDoc = (): StudioDoc => {
  const plate = rectanglePart(60, 40, 5);
  return {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Plate 1', doc: plate, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'p2', name: 'Plate 2', doc: plate, position: [50, -10, 5], rotation: [0, 0, 90] },
    ],
  };
};

const makeMixedDoc = (): StudioDoc => ({
  ...starterDoc(),
  instances: makeAssemblyOnlyDoc().instances,
});

const uiRenderers = await (async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'assembly-only-body-count-1161-'));
  const outfile = join(outDir, 'bundle.mjs');
  try {
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { ModelBrowser } from './src/ui/ModelBrowser.tsx';
          import { LeftNavigationPanel } from './src/ui/LeftNavigationPanel.tsx';
          export const renderModelBrowser = (props) => renderToStaticMarkup(createElement(ModelBrowser, props));
          export const renderLeftNav = (props) => renderToStaticMarkup(createElement(LeftNavigationPanel, props));
        `,
        resolveDir: studioRoot,
        loader: 'tsx',
      },
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      alias: { '@': join(studioRoot, 'src') },
      plugins: [
        {
          name: 'stub-css',
          setup(b) {
            b.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' }));
            b.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
          },
        },
      ],
    });
    return await import(pathToFileURL(outfile).href) as {
      renderModelBrowser(props: unknown): string;
      renderLeftNav(props: unknown): string;
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
})();

test('formatEvalMs formats zero, sub-millisecond, and rounded millisecond timings', () => {
  assert.equal(formatEvalMs(0), '0 ms');
  assert.equal(formatEvalMs(-5), '0 ms');
  assert.equal(formatEvalMs(Number.NaN), '0 ms');
  assert.equal(formatEvalMs(0.24), '<1 ms');
  assert.equal(formatEvalMs(0.6), '1 ms');
  assert.equal(formatEvalMs(14.4), '14 ms');
  assert.equal(formatEvalMs(14.6), '15 ms');
});

test('resolveStatusBarReadout reports rendered assembly instance body count and timing in assembly-only documents', () => {
  const b1 = makeBody('b1', 'solid');
  const b2 = makeBody('b2', 'solid');
  const s1 = makeBody('s1', 'sheet');
  const entries = new Map([
    ['p1', { evalMs: 11.4 }],
    ['p2', { evalMs: 9.2 }],
  ]);

  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0.04,
      hasInstances: true,
      viewportInstances: [
        { id: 'p1', bodies: [b1] },
        { id: 'p2', bodies: [b2] },
      ],
      instanceEntries: entries,
      placedBusy: false,
    }),
    'Perspective · 2 solids · 21 ms',
  );

  // Orthographic + multi-body mixed topology instances
  assert.equal(
    resolveStatusBarReadout({
      ortho: true,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: true,
      viewportInstances: [
        { id: 'p1', bodies: [b1, b2] },
        { id: 'p2', bodies: [s1] },
      ],
      instanceEntries: entries,
      placedBusy: false,
    }),
    'Orthographic · 2 solids · 1 open surface · 21 ms',
  );

  // Sub-millisecond cached placed evaluation never displays 0 ms
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: true,
      viewportInstances: [
        { id: 'p1', bodies: [b1] },
        { id: 'p2', bodies: [b2] },
      ],
      instanceEntries: new Map([
        ['p1', { evalMs: 0.18 }],
        ['p2', { evalMs: 0.12 }],
      ]),
      placedBusy: false,
    }),
    'Perspective · 2 solids · <1 ms',
  );

  // While placed instances are still evaluating in an assembly-only doc, status shows Computing…
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: true,
      viewportInstances: [],
      instanceEntries: new Map(),
      placedBusy: true,
    }),
    'Computing…',
  );

  // Hidden assembly instances (0 rendered) report 0 bodies
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: true,
      viewportInstances: [],
      instanceEntries: entries,
      placedBusy: false,
    }),
    'Perspective · 0 bodies · 0 ms',
  );

  // Root model failure is not masked by instances
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: true,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: true,
      viewportInstances: [{ id: 'p1', bodies: [b1] }],
      instanceEntries: entries,
      placedBusy: false,
    }),
    'Model evaluation failed',
  );
});

test('resolveStatusBarReadout preserves part-only, empty, and mixed document behavior', () => {
  const rootBody = makeBody('root', 'solid');
  const instBody = makeBody('inst', 'solid');
  const entries = new Map([
    ['p1', { evalMs: 18 }],
    ['p2', { evalMs: 14 }],
  ]);

  // Part-only
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 1,
      shownBodies: [rootBody],
      lastMs: 12.4,
      hasInstances: false,
      viewportInstances: [],
      instanceEntries: new Map(),
      placedBusy: false,
    }),
    'Perspective · 1 solid · 12 ms',
  );

  // Mixed (root + instances): preserves root body count and root timing
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 1,
      shownBodies: [rootBody],
      lastMs: 12.4,
      hasInstances: true,
      viewportInstances: [
        { id: 'p1', bodies: [instBody] },
        { id: 'p2', bodies: [instBody] },
      ],
      instanceEntries: entries,
      placedBusy: true,
    }),
    'Perspective · 1 solid · 12 ms',
  );

  // Empty doc (0 root bodies, 0 instances)
  assert.equal(
    resolveStatusBarReadout({
      ortho: false,
      busy: false,
      slow: false,
      modelUnavailable: false,
      rootBodiesCount: 0,
      shownBodies: [],
      lastMs: 0,
      hasInstances: false,
      viewportInstances: [],
      instanceEntries: new Map(),
      placedBusy: false,
    }),
    'Perspective · 0 bodies · 0 ms',
  );
});

test('countRenderedInstanceBodies, sumRenderedInstanceEvalMs, and resolveBrowserBodyReadout handle all document types', () => {
  const b1 = makeBody('b1', 'solid');
  const b2 = makeBody('b2', 'solid');
  const b3 = makeBody('b3', 'solid');

  assert.equal(
    countRenderedInstanceBodies([
      { id: 'p1', bodies: [b1, b2] },
      { id: 'p2', bodies: [b3] },
    ]),
    3,
  );
  assert.equal(
    sumRenderedInstanceEvalMs(
      [{ id: 'p1', bodies: [b1] }, { id: 'p2', bodies: [b2] }],
      new Map([['p1', { evalMs: 7.5 }], ['p2', { evalMs: 4.2 }]]),
    ),
    11.7,
  );

  // Assembly-only ready
  assert.deepEqual(
    resolveBrowserBodyReadout({
      rootBodyCount: 0,
      instanceCount: 2,
      renderedInstanceBodyCount: 2,
      fresh: true,
      busy: false,
      instancesBusy: false,
    }),
    { mode: 'assembly', count: 2, fresh: true, busy: false, scopeLabel: 'Assembly' },
  );

  // Assembly-only evaluating
  assert.deepEqual(
    resolveBrowserBodyReadout({
      rootBodyCount: 0,
      instanceCount: 2,
      renderedInstanceBodyCount: 0,
      fresh: true,
      busy: false,
      instancesBusy: true,
    }),
    { mode: 'assembly', count: 0, fresh: false, busy: true, scopeLabel: 'Assembly' },
  );

  // Mixed document preserves Base part count
  assert.deepEqual(
    resolveBrowserBodyReadout({
      rootBodyCount: 1,
      instanceCount: 2,
      renderedInstanceBodyCount: 2,
      fresh: true,
      busy: false,
      instancesBusy: false,
    }),
    { mode: 'part', count: 1, fresh: true, busy: false, scopeLabel: 'Base part' },
  );

  // Part-only
  assert.deepEqual(
    resolveBrowserBodyReadout({
      rootBodyCount: 1,
      instanceCount: 0,
      renderedInstanceBodyCount: 0,
      fresh: true,
      busy: false,
      instancesBusy: false,
    }),
    { mode: 'part', count: 1, fresh: true, busy: false, scopeLabel: 'Base part' },
  );
});

test('ModelBrowser and LeftNavigationPanel render rendered assembly body count for assembly-only docs without regressing part or mixed docs', () => {
  const noop = () => {};
  const makeBrowserProps = (
    doc: StudioDoc,
    bodies: BodyResult[],
    extra: { embedded?: boolean; renderedInstanceBodyCount?: number; instancesBusy?: boolean; fresh?: boolean; busy?: boolean } = {},
  ) => ({
    ref: null,
    embedded: extra.embedded ?? true,
    model: {
      doc,
      evaluated: doc,
      namesDoc: doc,
      bodies,
      generation: 1,
      fresh: extra.fresh ?? true,
      busy: extra.busy ?? false,
      renderedInstanceBodyCount: extra.renderedInstanceBodyCount,
      instancesBusy: extra.instancesBusy,
    },
    state: { open: true, toggle: noop, blocked: null, onCollapse: noop },
    actions: {
      reveal: {
        register: noop,
        registerInstance: noop,
        pointerDown: noop,
        reveal: noop,
        feedback: null,
        openPaths: new Set<string>(),
        togglePath: noop,
      },
      queryOwner: () => true,
      selectQueryMatches: noop,
      isolationAction: undefined,
    },
    geometry: {
      bodies: {
        selection: { faces: [], edges: [], bodies: [] },
        rows: { expanded: [], setExpanded: noop, renaming: null, setRenaming: noop, editNode: null, setRowHover: noop },
        changes: {
          commit: () => true,
          commitVisibility: () => true,
          setSelection: noop,
          setDirectSel: noop,
          setInstanceSel: noop,
          rememberFocus: noop,
          editRepair: async () => {},
          editFeature: noop,
        },
      },
      sketches: { indices: [], selected: undefined, onPick: noop },
      instances: { selection: [], edit: null, onPick: noop, onEdit: noop },
      cuts: { editing: null, onEdit: noop, onDelete: noop },
      direct: { selected: [], actions: { retarget: noop, commit: () => true, selectGeometry: noop, selectModel: noop } },
      locked: false,
    },
  });

  const assemblyDoc = makeAssemblyOnlyDoc();
  const assemblyHtml = uiRenderers.renderModelBrowser(
    makeBrowserProps(assemblyDoc, [], { embedded: true, renderedInstanceBodyCount: 2, instancesBusy: false }),
  );
  assert.match(assemblyHtml, /<span>BODIES<\/span><span class="muted" aria-busy="false">2<\/span>/);
  assert.match(assemblyHtml, /Instances <span class="muted">2<\/span>/);
  assert.match(assemblyHtml, /Plate 1/);
  assert.match(assemblyHtml, /Plate 2/);

  const assemblyBusyHtml = uiRenderers.renderModelBrowser(
    makeBrowserProps(assemblyDoc, [], { embedded: true, renderedInstanceBodyCount: 0, instancesBusy: true }),
  );
  assert.match(assemblyBusyHtml, /<span>BODIES<\/span><span class="muted" aria-busy="true">…<\/span>/);

  const assemblyStandaloneHtml = uiRenderers.renderModelBrowser(
    makeBrowserProps(assemblyDoc, [], { embedded: false, renderedInstanceBodyCount: 2, instancesBusy: false }),
  );
  assert.match(assemblyStandaloneHtml, /Assembly · 2 bodies/);

  // Mixed document preserves root body count (1) and Base part scope
  const mixedDoc = makeMixedDoc();
  const rootBody = makeBody('b1', 'solid');
  const mixedHtml = uiRenderers.renderModelBrowser(
    makeBrowserProps(mixedDoc, [rootBody], { embedded: true, renderedInstanceBodyCount: 2, instancesBusy: false }),
  );
  assert.match(mixedHtml, /<span>BODIES<\/span><span class="muted" aria-busy="false">1<\/span>/);
  assert.match(mixedHtml, /Instances <span class="muted">2<\/span>/);

  const mixedStandaloneHtml = uiRenderers.renderModelBrowser(
    makeBrowserProps(mixedDoc, [rootBody], { embedded: false, renderedInstanceBodyCount: 2, instancesBusy: false }),
  );
  assert.match(mixedStandaloneHtml, /Base part · 1 body/);

  // LeftNavigationPanel Tree tab badge reflects resolved count
  const assemblyReadout = resolveBrowserBodyReadout({
    rootBodyCount: 0,
    instanceCount: 2,
    renderedInstanceBodyCount: 2,
    fresh: true,
    busy: false,
    instancesBusy: false,
  });
  const navHtml = uiRenderers.renderLeftNav({
    open: true,
    tab: 'tree',
    badges: { tree: assemblyReadout.count, specs: null },
    onToggle: noop,
    onSelectTab: noop,
    treeContent: null,
    specsContent: null,
    versionsContent: null,
  });
  assert.match(navHtml, /<span>Tree<\/span><span class="left-nav-badge">2<\/span>/);
});

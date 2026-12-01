import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { listSkeletonItems, mergeBounds, resolveDocSkeletons, skeletonBoundsOf } from '../src/skeleton/skeletonBounds';
import { SkeletonMarks } from '../src/skeleton/SkeletonMarks';
import { useSkeletonEditor } from '../src/skeleton/useSkeletonEditor';
import { NO_SELECTION } from '../src/skeleton/skeletonTool';
import { createSelectionSlice } from '../src/state/store/selectionSlice';
import { OrbitCamera } from '../src/viewport/camera';
import type { ToolView } from '../src/viewport/Viewport';

const studioRoot = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(studioRoot, 'package.json'))('esbuild') as typeof import('esbuild');

const makeChassisSkeletonDoc = (): StudioDoc => ({
  ...emptyDoc(),
  nodes: [
    {
      kind: 'skeleton',
      id: 'n0',
      name: 'chassis-wireframe',
      points: [
        [0, 0, 0],
        [80, 0, 0],
        [80, 50, 0],
        [0, 50, 0],
        [0, 0, 40],
        [80, 0, 40],
        [80, 50, 40],
        [0, 50, 40],
      ],
      segments: [
        [0, 1], [1, 2], [2, 3], [3, 0],
        [4, 5], [5, 6], [6, 7], [7, 4],
        [0, 4], [1, 5], [2, 6], [3, 7],
      ],
    },
  ],
  nextId: 1,
});

const outlinerBundle = await (async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'skeleton-outliner-1175-'));
  const outfile = join(outDir, 'bundle.mjs');
  try {
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { ModelBrowser } from './src/ui/ModelBrowser.tsx';
          import { SkeletonBrowserRows } from './src/ui/BrowserGeometryRows.tsx';
          export { SkeletonBrowserRows };
          export const renderModelBrowser = (props) => renderToStaticMarkup(createElement(ModelBrowser, props));
          export const renderSkeletonRows = (props) => renderToStaticMarkup(createElement(SkeletonBrowserRows, props));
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
      SkeletonBrowserRows(props: unknown): ReactElement | null;
      renderModelBrowser(props: unknown): string;
      renderSkeletonRows(props: unknown): string;
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
})();

function collectElements(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  const el = node as ReactElement<{ children?: unknown }>;
  if ('type' in el && 'props' in el) {
    out.push(el);
    collectElements(el.props?.children, out);
  }
  return out;
}

test('skeletonBoundsOf resolves standalone, parameterized, hidden, and merged skeleton bounds', () => {
  const standalone = makeChassisSkeletonDoc();
  const bounds = skeletonBoundsOf(standalone);
  assert.deepEqual(bounds, { min: [0, 0, 0], max: [80, 50, 40] });

  const items = listSkeletonItems(standalone);
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'n0');
  assert.equal(items[0].name, 'chassis-wireframe');
  assert.equal(items[0].hidden, false);

  // Hidden skeleton is excluded from scene fit unless includeHidden is requested (e.g., framing selected row)
  const hiddenKeys = new Set(['n0']);
  assert.equal(skeletonBoundsOf(standalone, { hiddenKeys }), null);
  assert.deepEqual(
    skeletonBoundsOf(standalone, { indices: [0], hiddenKeys, includeHidden: true }),
    { min: [0, 0, 0], max: [80, 50, 40] },
  );

  // Suppressed skeletons are ignored, unnamed skeletons fall back to "Skeleton <index+1>"
  const mixedNames: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'skeleton', id: 'n0', suppressed: true, points: [[0, 0, 0], [500, 0, 0]], segments: [[0, 1]] },
      { kind: 'skeleton', id: 'n1', points: [[10, -5, 2], [35, 15, 12]], segments: [[0, 1]] },
    ],
  };
  assert.deepEqual(skeletonBoundsOf(mixedNames), { min: [10, -5, 2], max: [35, 15, 12] });
  assert.equal(listSkeletonItems(mixedNames)[0].name, 'Skeleton 2');

  // Parameterized Dim coordinates and bound length constraint resolve to final bounds
  const constrained: StudioDoc = {
    ...emptyDoc(),
    parameters: { span: 120 },
    nodes: [
      {
        kind: 'skeleton',
        id: 'n0',
        name: 'arm',
        points: [[0, 0, 0], [50, 0, 0]],
        segments: [[0, 1]],
        constraints: [
          { kind: 'fixed', point: 0, at: [0, 0, 0] },
          { kind: 'along', segment: 0, axis: 'x' },
          { kind: 'length', segment: 0, value: { parameter: 'span' } },
        ],
      },
    ],
  };
  const resolvedConstrained = skeletonBoundsOf(constrained);
  assert.ok(resolvedConstrained);
  assert.ok(Math.abs(resolvedConstrained.min[0] - 0) < 1e-6);
  assert.ok(Math.abs(resolvedConstrained.max[0] - 120) < 1e-6);
  assert.ok(Math.abs(resolvedConstrained.min[1]) < 1e-6 && Math.abs(resolvedConstrained.max[1]) < 1e-6);
  assert.ok(Math.abs(resolvedConstrained.min[2]) < 1e-6 && Math.abs(resolvedConstrained.max[2]) < 1e-6);

  // Invalid / conflicting parameter does not throw during bounds lookup
  const conflict: StudioDoc = {
    ...constrained,
    parameters: { span: -10 },
  };
  assert.equal(resolveDocSkeletons(conflict).nodes.length, 1);

  // Union with smaller solid body bounds includes extending skeleton bounds
  assert.deepEqual(
    mergeBounds({ min: [5, 5, 0], max: [25, 20, 15] }, bounds),
    { min: [0, 0, 0], max: [80, 50, 40] },
  );
});

test('OrbitCamera.fit frames the 80x50x40 mm standalone skeleton centered inside the 1440x900 viewport', () => {
  const doc = makeChassisSkeletonDoc();
  const bounds = skeletonBoundsOf(doc);
  assert.ok(bounds);

  const width = 1440;
  const height = 900;
  const areaPx = { left: 272, right: width - 292, top: 56, bottom: height - 72 };
  const area = {
    left: areaPx.left / width,
    right: areaPx.right / width,
    top: areaPx.top / height,
    bottom: areaPx.bottom / height,
  };
  const camera = new OrbitCamera();
  camera.aspect = width / height;
  camera.fit(bounds.min, bounds.max, area);

  const item = listSkeletonItems(doc)[0];
  const projected = item.points.map(p => camera.project(p, width, height));
  for (const [x, y] of projected) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
    assert.ok(x >= areaPx.left && x <= areaPx.right, `x=${x} out of area [${areaPx.left}, ${areaPx.right}]`);
    assert.ok(y >= areaPx.top && y <= areaPx.bottom, `y=${y} out of area [${areaPx.top}, ${areaPx.bottom}]`);
  }
  const [boxCx, boxCy] = camera.project([40, 25, 20], width, height);
  assert.ok(Math.abs(boxCx - (areaPx.left + areaPx.right) / 2) < 1, `box center X ${boxCx} far from work area center`);
  assert.ok(Math.abs(boxCy - (areaPx.top + areaPx.bottom) / 2) < 1, `box center Y ${boxCy} far from work area center`);
});

test('useSkeletonEditor and SkeletonMarks respect hiddenKeys, Dim coordinates, and selection highlight', () => {
  const doc = makeChassisSkeletonDoc();
  const width = 1440;
  const height = 900;
  const camera = new OrbitCamera();
  camera.aspect = width / height;
  camera.fit([0, 0, 0], [80, 50, 40]);
  const view: ToolView = {
    w: width,
    h: height,
    camera,
    project: p => camera.project(p, width, height),
    ray: (x, y) => camera.ray(x, y),
    vertices: () => [],
    request() {},
  };

  let editor!: ReturnType<typeof useSkeletonEditor>;
  function Harness({ hiddenKeys, selectedIndices }: { hiddenKeys?: ReadonlySet<string>; selectedIndices?: readonly number[] }) {
    editor = useSkeletonEditor(doc, () => {}, () => {}, 1, true, { hiddenKeys, selectedIndices });
    return null;
  }

  // Visible + selected skeleton renders 12 highlighted segments (.skel-faint.sel) and 8 vertex dots (.skel-sel-pt)
  renderToStaticMarkup(createElement(Harness, { selectedIndices: [0] }));
  assert.ok(editor.tool);
  const selectedSvg = renderToStaticMarkup(createElement('svg', null, editor.tool.marks(view)));
  assert.equal((selectedSvg.match(/class="skel-faint sel"/g) ?? []).length, 12);
  assert.equal((selectedSvg.match(/class="skel-sel-pt"/g) ?? []).length, 8);

  // Hidden skeleton is omitted from rendered marks
  renderToStaticMarkup(createElement(Harness, { hiddenKeys: new Set(['n0']), selectedIndices: [0] }));
  assert.ok(editor.tool);
  const hiddenSvg = renderToStaticMarkup(createElement('svg', null, editor.tool.marks(view)));
  assert.equal((hiddenSvg.match(/class="skel-faint/g) ?? []).length, 0);

  // SkeletonMarks resolves Dim parameter expressions cleanly with no NaN coordinates
  const dimMarks = renderToStaticMarkup(
    createElement('svg', null, createElement(SkeletonMarks, {
      view,
      skeletons: [{ kind: 'skeleton', id: 'n0', points: [[0, 0, 0], [{ parameter: 'w' } as unknown as number, 0, 0]], segments: [[0, 1]] }],
      parameters: { w: 75 },
      draft: null,
      diagnosis: null,
      selection: NO_SELECTION,
      chainFrom: null,
      hover: null,
      dragging: null,
      plane: 'xy',
      axis: null,
      onPickConstraint() {},
    })),
  );
  assert.match(dimMarks, /class="skel-faint"/);
  assert.doesNotMatch(dimMarks, /NaN/);
});

test('ModelBrowser and SkeletonBrowserRows render SKELETONS section with selection, visibility toggle, and edit', () => {
  const doc = makeChassisSkeletonDoc();
  const items = listSkeletonItems(doc).map(item => ({
    index: item.index,
    key: item.key,
    name: item.name,
    title: item.title,
    hidden: false,
  }));

  const noop = () => {};
  const html = outlinerBundle.renderModelBrowser({
    ref: null,
    embedded: true,
    model: {
      doc,
      evaluated: doc,
      namesDoc: doc,
      bodies: [],
      generation: 1,
      fresh: true,
      busy: false,
      renderedInstanceBodyCount: 0,
      instancesBusy: false,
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
      sketches: { indices: [], selected: [], onPick: noop },
      skeletons: { items, selected: [0], onPick: noop, onToggleHidden: noop, onEdit: noop },
      instances: { selection: [], edit: null, onPick: noop, onEdit: noop },
      cuts: { editing: null, onEdit: noop, onDelete: noop },
      direct: { selected: [], actions: { retarget: noop, commit: noop, selectGeometry: noop, selectModel: noop } },
      locked: false,
    },
  });

  assert.match(html, /class="ol-head">Skeletons<\/div>/);
  assert.match(html, />chassis-wireframe</);
  assert.match(html, /class="ol-row sel"/);
  assert.match(html, /aria-label="Hide chassis-wireframe"/);
  assert.doesNotMatch(html, /class="ol-head">Sketches<\/div>/);

  const hiddenHtml = outlinerBundle.renderSkeletonRows({
    items: items.map(item => ({ ...item, hidden: true })),
    selected: [],
    onPick() {},
    onToggleHidden() {},
  });
  assert.match(hiddenHtml, /class="ol-row hidden-obj"/);
  assert.match(hiddenHtml, /aria-label="Show chassis-wireframe"/);
  assert.match(hiddenHtml, /aria-pressed="true"/);

  // Interactive callback checks via element tree
  const picks: Array<[number, boolean]> = [];
  const toggles: string[] = [];
  const edits: number[] = [];
  const tree = outlinerBundle.SkeletonBrowserRows({
    items,
    selected: [0],
    onPick: (index: number, additive: boolean) => picks.push([index, additive]),
    onToggleHidden: (key: string) => toggles.push(key),
    onEdit: (index: number) => edits.push(index),
  });
  const buttons = collectElements(tree).filter(el => el.type === 'button');
  assert.equal(buttons.length, 2);
  (buttons[0].props as { onClick(): void }).onClick();
  (buttons[1].props as { onClick(e: { shiftKey: boolean }): void }).onClick({ shiftKey: false });
  (buttons[1].props as { onClick(e: { shiftKey: boolean }): void }).onClick({ shiftKey: true });
  (buttons[1].props as { onDoubleClick(): void }).onDoubleClick();

  assert.deepEqual(toggles, ['n0']);
  assert.deepEqual(picks, [[0, false], [0, true]]);
  assert.deepEqual(edits, [0]);
});

test('selectionSlice manages skeletonSel and resets it in clearAll alongside other selections', () => {
  const slice = createSelectionSlice();
  assert.deepEqual(slice.store.get().skeletonSel, []);
  slice.store.patch({ skeletonSel: [0, 2], directSel: ['d1'], instanceSel: ['i1'] });
  assert.deepEqual(slice.store.get().skeletonSel, [0, 2]);
  slice.clearAll();
  assert.deepEqual(slice.store.get().skeletonSel, []);
  assert.deepEqual(slice.store.get().directSel, []);
  assert.deepEqual(slice.store.get().instanceSel, []);
  assert.deepEqual(slice.store.get().selection.bodies, []);
});

test('starterDoc without skeletons produces null skeletonBoundsOf', () => {
  assert.equal(skeletonBoundsOf(starterDoc()), null);
  assert.deepEqual(listSkeletonItems(starterDoc()), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  applyMerge,
  makeBranch,
  makeVersion,
  makeVersions,
  mergeDocs,
  type Conflict,
  type MergeResult,
  type Resolutions,
} from '@barocss/cad-model/versions';
import { MergeConflictChoices } from '../src/storage/MergeConflictChoices';
import {
  applyManualParameterOverrides,
  buildConflictPreviewDocs,
  inspectConflict,
  resolveMergeBranchDocs,
  type ConflictOverlayMode,
} from '../src/storage/mergeConflictPreview';
import type { ProjectActions } from '../src/storage/useProject';
import type { VersionComparison } from '../src/storage/useWorkingVersionComparison';

type Props = { children?: unknown; [key: string]: unknown };
type View = ReactElement<Props>;
type PanelProps = Parameters<typeof import('../src/storage/VersionsPanel').VersionsPanel>[0];

function elements(node: unknown): View[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...elements(node.props.children)];
}

const byAria = (node: View, label: string) => {
  const el = elements(node).find(e => e.props['aria-label'] === label);
  assert.ok(el, `Expected element with aria-label="${label}"`);
  return el;
};

const baseDoc: StudioDoc = {
  ...withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  ),
  parameters: { width: 40, thickness: 10 },
  drawing: {
    sheet: 'A4',
    projection: 'third',
    hidden: true,
    dimensions: [
      { id: 'd1', kind: 'linear', view: 'front', a: [0, 0], b: [40, 0], offset: 8, tol: { kind: 'symmetric', value: 0.2 } } as never,
    ],
  },
};

const oursDoc: StudioDoc = {
  ...baseDoc,
  parameters: { width: 52, thickness: 10 },
  nodes: [
    baseDoc.nodes[0],
    { ...baseDoc.nodes[1], height: 14 } as StudioDoc['nodes'][number],
  ],
  drawing: {
    ...baseDoc.drawing!,
    dimensions: [
      { id: 'd1', kind: 'linear', view: 'front', a: [0, 0], b: [52, 0], offset: 8, tol: { kind: 'symmetric', value: 0.1 } } as never,
    ],
  },
};

const theirsDoc: StudioDoc = {
  ...baseDoc,
  parameters: { width: 64, thickness: 10 },
  nodes: [
    baseDoc.nodes[0],
    { ...baseDoc.nodes[1], height: 22 } as StudioDoc['nodes'][number],
  ],
  drawing: {
    ...baseDoc.drawing!,
    dimensions: [
      { id: 'd1', kind: 'linear', view: 'front', a: [0, 0], b: [64, 0], offset: 10, tol: { kind: 'symmetric', value: 0.05 } } as never,
    ],
  },
};

test('inspectConflict classifies feature, parameter, mates, bodies, and drawing conflicts', () => {
  const feat = inspectConflict({ code: 'FEATURE_EDITED_BOTH', where: 'feature:n1', message: 'feat', ours: {}, theirs: {} });
  assert.equal(feat.category, 'feature');
  assert.equal(feat.targetId, 'n1');
  assert.equal(feat.supportsManualScalar, false);

  const param = inspectConflict({ code: 'PARAMETER_BOTH', where: 'parameter:width', message: 'param', ours: 52, theirs: 64 });
  assert.equal(param.category, 'parameter');
  assert.equal(param.supportsManualScalar, true);
  assert.equal(param.oursDisplay, '52');
  assert.equal(param.theirsDisplay, '64');

  const mate = inspectConflict({ code: 'ITEM_EDITED_BOTH', where: 'mates:m2', message: 'mate', ours: {}, theirs: {} });
  assert.equal(mate.category, 'mates');
  assert.equal(mate.label, 'Mate m2');

  const drawing = inspectConflict({ code: 'FIELD_BOTH', where: 'field:drawing', message: 'drawing', ours: {}, theirs: {} });
  assert.equal(drawing.category, 'drawing');
});

test('buildConflictPreviewDocs builds distinct Ours, Theirs, and Ours-vs-Theirs 3D diff pairs', () => {
  let log = makeVersions(baseDoc, { at: '2026-12-01T00:00:00Z', name: 'Base' });
  log = makeBranch(log, 'feat-heavy');
  log = makeVersion({ ...log, current: 'main' }, oursDoc, { at: '2026-12-01T00:01:00Z', name: 'Main-52' }).log;
  log = makeVersion({ ...log, current: 'feat-heavy' }, theirsDoc, { at: '2026-12-01T00:02:00Z', name: 'Heavy-64' }).log;
  log = { ...log, current: 'main' };

  const docs = resolveMergeBranchDocs(log, 'feat-heavy');
  assert.ok(docs);

  const merged = mergeDocs(docs.baseDoc, docs.oursDoc, docs.theirsDoc);
  assert.ok('conflicts' in merged);
  const featConflict = merged.conflicts.find(c => c.where.startsWith('feature:'))!;
  assert.ok(featConflict);

  const oursPreview = buildConflictPreviewDocs(docs, merged.conflicts, featConflict, 'ours', {}, { ours: 'main', theirs: 'feat-heavy' });
  assert.equal(oursPreview.mode, 'ours');
  assert.equal((oursPreview.beforeDoc.nodes[1] as { height: number }).height, 10);
  assert.equal((oursPreview.afterDoc.nodes[1] as { height: number }).height, 14);
  assert.equal(oursPreview.changes.same, false);

  const theirsPreview = buildConflictPreviewDocs(docs, merged.conflicts, featConflict, 'theirs', {}, { ours: 'main', theirs: 'feat-heavy' });
  assert.equal(theirsPreview.mode, 'theirs');
  assert.equal((theirsPreview.beforeDoc.nodes[1] as { height: number }).height, 14);
  assert.equal((theirsPreview.afterDoc.nodes[1] as { height: number }).height, 22);

  const diffPreview = buildConflictPreviewDocs(docs, merged.conflicts, featConflict, 'both', {}, { ours: 'main', theirs: 'feat-heavy' });
  assert.equal(diffPreview.mode, 'both');
  assert.equal(diffPreview.beforeDoc.parameters?.width, 52);
  assert.equal(diffPreview.afterDoc.parameters?.width, 64);
});

test('applyManualParameterOverrides applies valid numeric overrides and refuses invalid text', () => {
  const conflicts: Conflict[] = [
    { code: 'PARAMETER_BOTH', where: 'parameter:width', message: 'width changed', ours: 52, theirs: 64 },
  ];
  const ok = applyManualParameterOverrides(oursDoc, { 'parameter:width': '58.5' }, conflicts);
  assert.ok('doc' in ok);
  assert.equal(ok.doc.parameters?.width, 58.5);
  assert.deepEqual(ok.applied, ['width']);

  const bad = applyManualParameterOverrides(oursDoc, { 'parameter:width': 'not-a-number' }, conflicts);
  assert.ok('error' in bad);
  assert.match(bad.error, /finite number/i);
});

test('MergeConflictChoices toggles 3D Ours / Theirs / Diff preview buttons and manual override', () => {
  const c: Conflict = {
    code: 'PARAMETER_BOTH',
    where: 'parameter:width',
    message: '[PARAMETER_BOTH] parameter “width” was changed on both branches',
    ours: 52,
    theirs: 64,
  };
  const modes: ConflictOverlayMode[] = [];
  const manualChanges: string[] = [];

  const tree = MergeConflictChoices({
    conflict: c,
    ours: 'main',
    theirs: 'feat-heavy',
    answer: 'ours',
    onAnswer() {},
    previewMode: 'ours',
    onPreviewMode: mode => modes.push(mode),
    manualValue: '58',
    onManualValue: val => manualChanges.push(val),
  });

  const html = renderToStaticMarkup(tree);
  assert.ok(html.includes('3D Ours'));
  assert.ok(html.includes('3D Theirs'));
  assert.ok(html.includes('3D Diff'));
  assert.ok(html.includes('Manual override'));

  // Clicking active 'ours' toggles off to 'none'; clicking 'theirs' and 'both' selects those modes
  (byAria(tree, 'Preview parameter:width ours in 3D').props.onClick as () => void)();
  (byAria(tree, 'Preview parameter:width theirs in 3D').props.onClick as () => void)();
  (byAria(tree, 'Preview parameter:width ours vs theirs diff in 3D').props.onClick as () => void)();
  assert.deepEqual(modes, ['none', 'theirs', 'both']);

  const manualInput = byAria(tree, 'parameter:width manual value');
  (manualInput.props.onChange as (e: unknown) => void)({ target: { value: '60' } });
  assert.deepEqual(manualChanges, ['60']);
});

test('VersionsPanel 3D merge conflict viewer toggles viewport overlays, 2D drawing diffs, and resolves cleanly', async () => {
  const hooks = globalThis as typeof globalThis & {
    __mergeState?: (initial: unknown) => [unknown, (next: unknown) => void];
    __mergeMemo?: (compute: () => unknown, deps: unknown[]) => unknown;
  };
  const studio = existsSync(resolve('src/storage/VersionsPanel.tsx')) ? process.cwd() : resolve('apps/cad-studio');
  const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');
  const temp = await mkdtemp(join(tmpdir(), 'merge-3d-viewer-'));
  let VersionsPanel: (props: PanelProps) => View;
  try {
    const outfile = join(temp, 'panel.mjs');
    await build({
      entryPoints: [join(studio, 'src/storage/VersionsPanel.tsx')],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      plugins: [{
        name: 'panel-hooks',
        setup(builder) {
          builder.onResolve({ filter: /^react$/ }, args =>
            args.importer.endsWith('/VersionsPanel.tsx') ? { path: 'react', namespace: 'panel-hooks' } : undefined);
          builder.onLoad({ filter: /.*/, namespace: 'panel-hooks' }, () => ({
            contents: 'export const useState=x=>globalThis.__mergeState(x),useMemo=(f,d)=>globalThis.__mergeMemo(f,d);',
          }));
        },
      }],
    });
    ({ VersionsPanel } = await import(pathToFileURL(outfile).href));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }

  const prev = { state: hooks.__mergeState, memo: hooks.__mergeMemo };
  const slots: unknown[] = [];
  let cursor = 0;
  let dirty = false;
  hooks.__mergeState = initial => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], next => {
      const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next;
      if (!Object.is(slots[i], value)) { slots[i] = value; dirty = true; }
    }];
  };
  hooks.__mergeMemo = (compute, deps) => {
    const i = cursor++;
    const old = slots[i] as { deps: unknown[]; value: unknown } | undefined;
    if (!old || deps.some((v, k) => !Object.is(v, old.deps[k]))) slots[i] = { deps, value: compute() };
    return (slots[i] as { value: unknown }).value;
  };

  try {
    let log = makeVersions(baseDoc, { at: '2026-12-01T00:00:00Z', name: 'Base' });
    log = makeBranch(log, 'feat-heavy');
    log = makeVersion({ ...log, current: 'main' }, oursDoc, { at: '2026-12-01T00:01:00Z' }).log;
    log = makeVersion({ ...log, current: 'feat-heavy' }, theirsDoc, { at: '2026-12-01T00:02:00Z' }).log;
    log = { ...log, current: 'main' };

    const comparisons: Array<VersionComparison | null> = [];
    const opened: StudioDoc[] = [];
    let latestMerge: Promise<MergeResult | null> = Promise.resolve(null);
    const view = {
      store: { kind: 'cloud', name: 'Hardware PR Demo' },
      part: 'bracket.bcad',
      parts: [{ path: 'bracket.bcad', size: 100, tag: 'c1' }],
      log,
      offered: null,
    } as ProjectActions['view'];
    const project = {
      view,
      merge(from: string, working: StudioDoc, resolve?: Resolutions) {
        latestMerge = Promise.resolve(applyMerge(view.log!, { from, working, resolve, at: '2026-12-01T00:10:00Z' }));
        return latestMerge;
      },
    } as ProjectActions;

    const props: PanelProps = {
      project,
      doc: oursDoc,
      comparing: null,
      onMakeVersion: async () => true,
      onOpen: next => opened.push(next),
      onCompare: next => { comparisons.push(next); props.comparing = next; },
      onInsert() {},
      evaluate: async () => null,
    };

    const render = () => {
      for (let i = 0; i < 10; i++) {
        cursor = 0;
        dirty = false;
        const node = VersionsPanel(props);
        if (!dirty) return node;
      }
      throw new Error('Did not settle');
    };

    // 1. Trigger merge -> conflicts surface
    (byAria(render(), 'Merge').props.onClick as () => void)();
    await latestMerge;
    await Promise.resolve();

    const conflictTree = render();
    const choiceElements = elements(conflictTree).filter(e => e.props.conflict);
    assert.ok(choiceElements.length >= 2, 'Expected feature and parameter conflicts');

    // 2. Toggle 3D Theirs overlay on the first conflict -> emits conflictPreview to viewport via onCompare
    const firstChoice = choiceElements[0];
    assert.equal(typeof firstChoice.props.onPreviewMode, 'function');
    (firstChoice.props.onPreviewMode as (mode: ConflictOverlayMode) => void)('theirs');
    const previewed = comparisons.at(-1);
    assert.ok(previewed?.conflictPreview);
    assert.equal(previewed.conflictPreview.mode, 'theirs');

    // 3. Toggle 2D drawing dimension diffs inside merge conflict viewer
    (byAria(render(), 'Toggle merge drawing dimension diff').props.onClick as () => void)();
    const withDims = render();
    assert.ok(elements(withDims).some(e => e.props['aria-label'] === 'Merge drawing dimension comparison'));

    // 4. Resolve each conflict (including manual override on parameter:width) and merge!
    for (const el of elements(render()).filter(e => e.props.conflict)) {
      const c = el.props.conflict as Conflict;
      if (c.where === 'parameter:width') {
        (el.props.onManualValue as (val: string) => void)('58');
      } else {
        (el.props.onAnswer as (side: 'ours' | 'theirs') => void)('theirs');
      }
    }
    const applyBtn = byAria(render(), 'Merge with these answers');
    assert.equal(applyBtn.props.disabled, false);
    (applyBtn.props.onClick as () => void)();
    await latestMerge;
    await Promise.resolve();

    assert.equal(opened.length, 1);
    assert.equal(opened[0].parameters?.width, 58, 'Manual parameter override should be applied to merged doc');
    assert.equal(comparisons.at(-1), null, 'Active 3D conflict overlay should clear after merge completes');
  } finally {
    hooks.__mergeState = prev.state;
    hooks.__mergeMemo = prev.memo;
  }
});

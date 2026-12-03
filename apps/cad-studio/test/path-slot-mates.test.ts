import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packFaceTable, unpackFaceTable } from '../src/workers/transferables';
import { faceTableOf, previewMatrix, solveDoc, type FaceTable, type Mate } from '@barocss/cad-model/assembly';
import { rectanglePart, withNode, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { flattenAssembly } from '@barocss/cad-model/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type Hooks = { useRef: Loose; useState: Loose; useMemo: Loose; useCallback: Loose; useEffect: Loose };
const shared = globalThis as typeof globalThis & { __pathSlotHooks?: Hooks };
const studio = process.cwd(), model = resolve(studio, '../../packages/barocss-cad-model/src');
const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');
const temporary = await mkdtemp(join(tmpdir(), 'cad-path-slot-ui-'));
let useAssembly: (args: Loose) => Loose, MatePanel: (props: Loose) => Loose;
try {
  const outfile = join(temporary, 'workflow.mjs');
  await build({
    stdin: { contents: `export { useAssembly } from './src/assembly/useAssembly'; export { MatePanel } from './src/ui/MatePanel';`, resolveDir: studio, loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', logLevel: 'silent', define: { 'import.meta.env.DEV': 'false' },
    plugins: [{
      name: 'path-slot-recorder',
      setup(builder) {
        builder.onResolve({ filter: /^@barocss\/cad-model\// }, args => ({ path: resolve(model, args.path.slice('@barocss/cad-model/'.length) + '.ts') }));
        builder.onResolve({ filter: /^(react(?:\/jsx-runtime)?|\.\/faceClient|\.\/atoms|@\/components\/ui\/(?:button|native-select))$/ }, args => ({ path: args.path, namespace: 'recorder' }));
        builder.onLoad({ filter: /.*/, namespace: 'recorder' }, ({ path }) => ({
          contents:
            path === 'react' ? 'export const useRef=(...a)=>globalThis.__pathSlotHooks.useRef(...a),useState=(...a)=>globalThis.__pathSlotHooks.useState(...a),useMemo=(...a)=>globalThis.__pathSlotHooks.useMemo(...a),useCallback=(...a)=>globalThis.__pathSlotHooks.useCallback(...a),useEffect=(...a)=>globalThis.__pathSlotHooks.useEffect(...a);'
              : path === 'react/jsx-runtime' ? 'export const jsx=(type,props,key)=>({type,props,key}),jsxs=jsx; export const Fragment="fragment";'
                : path === './faceClient' ? 'export class FaceClient { table(){throw new Error("requires readFaces")} }'
                  : path === './atoms' ? 'export const Icon="icon";'
                    : path.endsWith('/button') ? 'export const Button="button";'
                      : 'export const NativeSelect="select";',
        }));
      },
    }],
  });
  ({ useAssembly, MatePanel } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

const doc = (): Loose => ({ format: 'barocss-cad-model', schema: 3, units: 'mm', nodes: [], parameters: {}, outputs: {} });
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const same = (a: readonly unknown[] | undefined, b: readonly unknown[]) => !!a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const walk = (node: Loose): Loose[] => {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(walk);
  if (typeof node.type === 'function' && node.type.name === 'MateEditor') return [node, ...walk(node.type(node.props))];
  return [node, ...walk(node.props?.children)];
};
const find = (tree: Loose, label: string) => walk(tree).find(node => node.props?.['aria-label'] === label);

const sCurveFace: FaceTable[string] = {
  kind: 'curve',
  point: [0, 0, 0],
  segments: [{
    kind: 'nurbs',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [40, 40, 0], [80, -40, 0], [120, 0, 0]],
    weights: [1, 1, 1, 1],
  }],
  length: 138.07,
};
const straightSlotFace: FaceTable[string] = {
  kind: 'slot',
  slotKind: 'straight',
  point: [20, 20, 0],
  end: [80, 20, 0],
  axis: [0, 0, 1],
  radius: 5,
  length: 60,
  span: [0, 8],
};
const arcSlotFace: FaceTable[string] = {
  kind: 'slot',
  slotKind: 'arc',
  point: [95, 60, 0],
  end: [60, 95, 0],
  axis: [0, 0, 1],
  radius: 5,
  length: (Math.PI / 2) * 35,
  center: [60, 60, 0],
  arcRadius: 35,
  sweep: Math.PI / 2,
  span: [0, 8],
};

function fixture() {
  const previous = shared.__pathSlotHooks, slots: Loose[] = [], effects = new Map<number, () => void>(), commits: Loose[] = [];
  let cursor = 0;
  const memo = (make: () => unknown, deps: unknown[]) => { const i = cursor++, before = slots[i]; if (!before || !same(before.deps, deps)) slots[i] = { deps, value: make() }; return slots[i].value; };
  shared.__pathSlotHooks = {
    useRef(value: unknown) { const i = cursor++; return slots[i] ??= { current: value }; },
    useState(value: unknown) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], (next: Loose) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useMemo: memo, useCallback: (callback: unknown, deps: unknown[]) => memo(() => callback, deps),
    useEffect(make: () => Loose, deps: unknown[]) { const i = cursor++, before = slots[i]; if (!before || !same(before.deps, deps)) effects.set(i, () => { before?.cleanup?.(); slots[i] = { deps, cleanup: make() }; }); },
  };
  const baseTable: FaceTable = { 'origin:xy': { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1] }, 'curve:s': sCurveFace, 'n2.slot': straightSlotFace };
  const movingTable: FaceTable = { 'origin:xy': { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1] }, 'pin.side': { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 4, outer: true, span: [0, 20] } };
  const original = { ...doc(), instances: [{ id: 'p', name: 'Carriage', doc: doc(), position: [0, 0, 0], rotation: [0, 0, 0] }] };
  const args: Loose = {
    doc: original, evaluated: original, bodies: [], instanceBodies: new Map(),
    readFaces: async (owner: string) => owner === 'base' ? baseTable : movingTable,
    setDoc(next: Loose) { args.doc = typeof next === 'function' ? next(args.doc) : next; },
    commit(instances: Loose[], mates: Loose[]) { commits.push({ instances, mates }); args.doc = { ...args.doc, instances, mates }; },
  };
  return {
    args, commits,
    render() { cursor = 0; return useAssembly(args); },
    async flush() { const pending = [...effects.values()]; effects.clear(); for (const effect of pending) effect(); await tick(); },
    async ready() { this.render(); await this.flush(); this.render(); await this.flush(); return this.render(); },
    panel(api: Loose) { return MatePanel({ assembly: api, instances: args.doc.instances, instance: 'p', onRefused() {} }); },
    cleanup() { for (const slot of slots) slot?.cleanup?.(); shared.__pathSlotHooks = previous; },
  };
}

test('transferables: packFaceTable / unpackFaceTable round-trips curve (line, arc, NURBS) and straight/arc slots losslessly', () => {
  const table: FaceTable = {
    'curve:s': sCurveFace,
    'curve:composite': {
      kind: 'curve',
      point: [0, 0, 0],
      closed: true,
      length: 50,
      segments: [
        { kind: 'line', start: [0, 0, 0], end: [20, 0, 0] },
        { kind: 'arc', center: [20, 5, 0], axis: [0, 0, 1], radius: 5, start: [20, 0, 0], end: [20, 10, 0], sweep: Math.PI },
      ],
    },
    'n2.slot': straightSlotFace,
    'n3.slot': arcSlotFace,
  };
  const { packed, transfer } = packFaceTable(table);
  assert.ok(transfer.length >= 2);
  const unpacked = unpackFaceTable(packed);
  assert.deepEqual(unpacked, table);
});

test('Studio Path Mate UI: slider scrubs u = 0.1 -> 0.5 -> 0.9 with live pose & orientation changes', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.render().start();
    f.render().setDraft({ kind: 'path', orientation: 'tangent' });
    f.render().pickFace({ part: 'base', face: 'curve:s' });
    f.render().pickFace({ part: 'p', face: 'origin:xy' });
    assert.equal(f.commits.length, 1);
    assert.equal(f.args.doc.mates[0].kind, 'path');

    const poses: { x: number; yaw: number }[] = [];
    for (const u of [0.1, 0.5, 0.9]) {
      const api = await f.ready();
      const tree = f.panel(api);
      const slider = find(tree, 'Path position slider');
      assert.ok(slider, 'expected Path position slider in Assembly Inspector');
      slider.props.onChange({ target: { value: String(u) } });
      await f.ready();
      const inst = f.args.doc.instances[0];
      poses.push({ x: inst.position[0], yaw: inst.rotation[2] });
    }
    assert.ok(poses[0].x < poses[1].x && poses[1].x < poses[2].x, `expected monotonic X progress: ${JSON.stringify(poses)}`);
    assert.ok(poses[0].yaw > 10 && poses[1].yaw < -10 && poses[2].yaw > 10, `expected S-curve tangent yaw reversal across u=0.1/0.5/0.9: ${JSON.stringify(poses)}`);
  } finally {
    f.cleanup();
  }
});

test('Studio Slot Mate UI: slider scrubs pin along slot and clamps at both ends', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.render().start();
    f.render().setDraft({ kind: 'slot' });
    f.render().pickFace({ part: 'base', face: 'n2.slot' });
    f.render().pickFace({ part: 'p', face: 'pin.side' });
    assert.equal(f.commits.length, 1);
    assert.equal(f.args.doc.mates[0].kind, 'slot');

    const api0 = await f.ready();
    const slider0 = find(f.panel(api0), 'Slot position slider');
    assert.ok(slider0, 'expected Slot position slider in Assembly Inspector');
    slider0.props.onChange({ target: { value: '0' } });
    await f.ready();
    assert.ok(Math.abs(f.args.doc.instances[0].position[0] - 20) <= 1e-4);

    const api1 = await f.ready();
    const slider1 = find(f.panel(api1), 'Slot position slider');
    assert.ok(slider1);
    slider1.props.onChange({ target: { value: '1' } });
    await f.ready();
    assert.ok(Math.abs(f.args.doc.instances[0].position[0] - 80) <= 1e-4);
  } finally {
    f.cleanup();
  }
});

test('drag previewMatrix: pose delta maps placed point cleanly from old pose to constrained curve pose', () => {
  const m = previewMatrix({
    kind: 'pose',
    from: { position: [10, 0, 0], rotation: [0, 0, 0] },
    to: { position: [30, 15, 0], rotation: [0, 0, 90] },
  });
  // Transform a point on the instance at local (2, 0, 0): old world = (12, 0, 0), new world = (30, 17, 0).
  const px = 12, py = 0, pz = 0;
  const nx = m[0] * px + m[4] * py + m[8] * pz + m[12];
  const ny = m[1] * px + m[5] * py + m[9] * pz + m[13];
  const nz = m[2] * px + m[6] * py + m[10] * pz + m[14];
  assert.ok(Math.hypot(nx - 30, ny - 17, nz - 0) <= 1e-9, `got (${nx}, ${ny}, ${nz})`);
});

test('#1397 Studio useAssembly: refuses unsatisfied Path Mate on grounded flexible hinge child and diagnoses saved invalid mate', async () => {
  const plateWithHole = (w: number, d: number, h: number, c: [number, number], r = 5) => {
    const p = rectanglePart(w, d, h);
    return withNode(p, { kind: 'hole', parent: { node: p.nodes.length - 1, side: 'solid' }, center: c, radius: r } as never);
  };
  const PLATE = plateWithHole(100, 40, 10, [20, 20]);
  const LID = plateWithHole(60, 20, 5, [10, 10]);
  const sub = solveDoc({
    ...PLATE,
    instances: [{ id: 'lid', name: 'Lid', doc: LID, position: [0, 0, 30], rotation: [0, 0, 0] }],
    mates: [
      { id: 'c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'lid', face: 'n2.side0' } },
      { id: 'f', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'lid', face: 'n1.bottom' } },
    ],
  }).doc;
  const rail400 = rectanglePart(400, 20, 10);
  const sub1: PartInstance = { id: 'sub1', name: 'Hinge 1', doc: sub, position: [0, 0, -5], rotation: [0, 0, 0], grounded: true, rigidity: 'flexible', flexible: true };

  const mountStudio = (initialDoc: StudioDoc) => {
    const previous = shared.__pathSlotHooks, slots: Loose[] = [], effects = new Map<number, () => void>(), commits: Loose[] = [];
    let cursor = 0;
    const memo = (make: () => unknown, deps: unknown[]) => { const i = cursor++, before = slots[i]; if (!before || !same(before.deps, deps)) slots[i] = { deps, value: make() }; return slots[i].value; };
    shared.__pathSlotHooks = {
      useRef(value: unknown) { const i = cursor++; return slots[i] ??= { current: value }; },
      useState(value: unknown) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], (next: Loose) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
      useMemo: memo, useCallback: (callback: unknown, deps: unknown[]) => memo(() => callback, deps),
      useEffect(make: () => Loose, deps: unknown[]) { const i = cursor++, before = slots[i]; if (!before || !same(before.deps, deps)) effects.set(i, () => { before?.cleanup?.(); slots[i] = { deps, cleanup: make() }; }); },
    };
    const args: Loose = {
      doc: initialDoc, evaluated: initialDoc, bodies: [], instanceBodies: new Map(),
      readFaces: async (_owner: string, input: StudioDoc) => faceTableOf(input.instances?.length ? flattenAssembly(input) : input),
      setDoc(next: Loose) { args.doc = typeof next === 'function' ? next(args.doc) : next; },
      commit(instances: Loose[], mates: Loose[]) { commits.push({ instances, mates }); args.doc = { ...args.doc, instances, mates }; },
    };
    return {
      args, commits,
      render() { cursor = 0; return useAssembly(args); },
      async flush() { const pending = [...effects.values()]; effects.clear(); for (const effect of pending) effect(); await tick(); },
      async ready() { this.render(); await this.flush(); this.render(); await this.flush(); return this.render(); },
      cleanup() { for (const slot of slots) slot?.cleanup?.(); shared.__pathSlotHooks = previous; },
    };
  };

  // 1. Live pick in Studio refuses adding unreachable Path Mate on grounded flexible child without committing.
  const f1 = mountStudio({ ...rail400, instances: [sub1] });
  try {
    await f1.ready();
    const beforeSnap = JSON.stringify(f1.args.doc);
    f1.render().start();
    f1.render().setDraft({ kind: 'path', orientation: 'free' });
    f1.render().pickFace({ part: 'base', face: 'n1.side0|n1.top' });
    f1.render().pickFace({ part: 'sub1/lid', face: 'n1.top' });
    const draft = f1.render().currentDraft();
    assert.ok(draft?.error, 'expected refusal on Studio mate draft');
    assert.match(draft.error, /sub1\/lid/);
    assert.equal(f1.commits.length, 0, 'refused Studio pick must not commit');
    assert.equal(JSON.stringify(f1.args.doc), beforeSnap, 'refused Studio pick preserves document & joints');
  } finally {
    f1.cleanup();
  }

  // 2. Reopened document with an already-saved invalid Path Mate surfaces the diagnostic in Studio without mutating state.
  const invalidMate: Mate = { id: 'm1', kind: 'path', a: { part: 'base', face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' };
  const f2 = mountStudio({ ...rail400, instances: [sub1], mates: [invalidMate] });
  try {
    const api = await f2.ready();
    assert.equal(api.problems.length, 1);
    assert.equal(api.problems[0].mate, 'm1');
    assert.match(api.problems[0].reason, /sub1\/lid/);
    assert.deepEqual(f2.args.doc.instances[0].position, [0, 0, -5]);
    assert.equal(f2.args.doc.instances[0].joints, undefined);
  } finally {
    f2.cleanup();
  }
});

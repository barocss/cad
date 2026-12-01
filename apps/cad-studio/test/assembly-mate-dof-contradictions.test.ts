import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { addPart, BASE, tableOf } from '@barocss/cad-model/assembly';
import type { useAssembly as Hook } from '../src/assembly/useAssembly';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const shared = globalThis as typeof globalThis & { __mateDofHooks?: Loose };
const studio = process.cwd();
const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');
const temporary = await mkdtemp(join(tmpdir(), 'cad-mate-dof-'));
let useAssembly: typeof Hook;
try {
  const hook = resolve(studio, 'src/assembly/useAssembly.ts');
  const outfile = join(temporary, 'assembly.mjs');
  await build({
    entryPoints: [hook], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    define: { 'import.meta.env.DEV': 'false' },
    plugins: [{
      name: 'mate-dof-hooks',
      setup(builder) {
        builder.onResolve({ filter: /^(react|\.\/faceClient)$/ }, args => ({ path: args.path, namespace: 'mate-dof-hooks' }));
        builder.onLoad({ filter: /.*/, namespace: 'mate-dof-hooks' }, ({ path }) => ({
          contents: path === 'react'
            ? 'export const useRef=(...a)=>globalThis.__mateDofHooks.useRef(...a),useState=(...a)=>globalThis.__mateDofHooks.useState(...a),useMemo=(...a)=>globalThis.__mateDofHooks.useMemo(...a),useCallback=(...a)=>globalThis.__mateDofHooks.useCallback(...a),useEffect=(...a)=>globalThis.__mateDofHooks.useEffect(...a);'
            : 'export class FaceClient {}',
        }));
      },
    }],
  });
  ({ useAssembly } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

function twoHolePlate(width: number, depth: number, height: number, h1: [number, number], h2: [number, number], radius = 5): StudioDoc {
  const box = rectanglePart(width, depth, height);
  const withH1 = withNode(box, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: h1, radius });
  return withNode(withH1, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: h2, radius });
}

function harness(initial: StudioDoc) {
  const old = shared.__mateDofHooks, slots: Loose[] = [], effects = new Map<number, () => void>();
  let cursor = 0;
  const same = (a: Loose[], b: Loose[]) => a?.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const memo = (make: () => Loose, deps: Loose[]) => {
    const i = cursor++, before = slots[i];
    if (!before || !same(before.deps, deps)) slots[i] = { deps, value: make() };
    return slots[i].value;
  };
  shared.__mateDofHooks = {
    useRef(value: Loose) { return slots[cursor++] ??= { current: value }; },
    useState(value: Loose) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], (next: Loose) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useMemo: memo,
    useCallback: (callback: Loose, deps: Loose[]) => memo(() => callback, deps),
    useEffect(make: () => Loose, deps: Loose[]) {
      const i = cursor++, before = slots[i];
      if (!before || !same(before.deps, deps)) {
        effects.set(i, () => { before?.cleanup?.(); slots[i] = { deps, cleanup: make() }; });
      }
    },
  };
  const commits: StudioDoc[] = [];
  const args: Parameters<typeof Hook>[0] = {
    doc: initial, evaluated: initial, bodies: [], instanceBodies: new Map(),
    readFaces: async (_owner, input) => tableOf(input),
    setDoc(next) { args.doc = typeof next === 'function' ? next(args.doc) : next; args.evaluated = args.doc; },
    commit(instances, mates) { args.doc = { ...args.doc, instances, mates }; args.evaluated = args.doc; commits.push(args.doc); },
  };
  return {
    args, commits,
    render() { cursor = 0; return useAssembly(args); },
    async flush() {
      const jobs = [...effects.values()]; effects.clear();
      for (const job of jobs) job();
      for (let i = 0; i < 8; i++) await Promise.resolve();
    },
    cleanup() { for (const slot of slots) slot?.cleanup?.(); shared.__mateDofHooks = old; },
  };
}

async function settle(f: ReturnType<typeof harness>) {
  let api = f.render();
  for (let i = 0; i < 4; i++) {
    await f.flush();
    api = f.render();
  }
  return api;
}

test('814 Studio hook: coupled 2-hole concentric + coincident tracks DOF, refuses contradictory edits atomically, and recovers after part-driven conflict', async () => {
  const base = twoHolePlate(100, 40, 10, [20, 20], [60, 20], 5);
  const arm = twoHolePlate(60, 20, 5, [10, 10], [50, 10], 5);
  const initial = addPart(base, { name: 'Arm', doc: arm, position: [120, -30, 30], rotation: [0, 0, 55] }).doc;
  const f = harness(initial);
  try {
    let api = await settle(f);

    // 1. Add 1st concentric -> free: 1 slide, 1 turn
    api.start(); api = f.render();
    api.setDraft({ kind: 'concentric' });
    api.pickFace({ part: BASE, face: 'n2.side0' });
    api.pickFace({ part: 'p1', face: 'n2.side0' });
    api = await settle(f);
    assert.deepEqual(api.problems, []);
    assert.deepEqual(api.freedom.p1, { turns: 1, slides: 1 });

    // 2. Add 2nd parallel concentric -> locks rotation -> free: 1 slide, 0 turns
    api.start(); api = f.render();
    api.setDraft({ kind: 'concentric' });
    api.pickFace({ part: BASE, face: 'n3.side0' });
    api.pickFace({ part: 'p1', face: 'n3.side0' });
    api = await settle(f);
    assert.deepEqual(api.problems, []);
    assert.deepEqual(api.freedom.p1, { turns: 0, slides: 1 });
    assert.deepEqual(f.args.doc.instances![0].position, [10, 10, 30]);
    assert.deepEqual(f.args.doc.instances![0].rotation, [0, 0, 0]);

    // 3. Add coincident top-to-bottom -> 0 DoF (fully placed)
    api.start(); api = f.render();
    api.setDraft({ kind: 'coincident' });
    api.pickFace({ part: BASE, face: 'n1.top' });
    api.pickFace({ part: 'p1', face: 'n1.bottom' });
    api = await settle(f);
    assert.deepEqual(api.problems, []);
    assert.deepEqual(api.freedom.p1, { turns: 0, slides: 0 });
    assert.deepEqual(f.args.doc.instances![0].position, [10, 10, 10]);

    // 4. Refused contradictory edit: trying to flip m1 to reversed while m2/m3 hold +Z must refuse atomically
    const commitsBefore = f.commits.length, docBefore = JSON.stringify(f.args.doc);
    const editRefusal = api.edit('m1', { flip: true });
    assert.ok(editRefusal && /180°/.test(editRefusal), `expected 180° conflict, got: ${editRefusal}`);
    assert.equal(f.commits.length, commitsBefore);
    assert.equal(JSON.stringify(f.args.doc), docBefore);

    // 5. Simulate a base part feature edit that moves hole 2 from x=60 to x=70 (50 mm spacing vs arm's 40 mm)
    const editedBase = twoHolePlate(100, 40, 10, [20, 20], [70, 20], 5);
    f.args.doc = { ...editedBase, instances: f.args.doc.instances, mates: f.args.doc.mates };
    f.args.evaluated = f.args.doc;
    api = await settle(f);
    assert.equal(api.problems.length, 1);
    assert.equal(api.problems[0].mate, 'm2');
    assert.match(api.problems[0].reason, /40 mm apart.*50 mm apart/);
    // m1 + m3 still hold Arm with 1 free turn, 0 slides
    assert.deepEqual(api.freedom.p1, { turns: 1, slides: 0 });

    // 6. Clean recovery by deleting the conflicting mate m2
    api.remove('m2');
    api = await settle(f);
    assert.deepEqual(api.problems, []);
    assert.deepEqual(api.freedom.p1, { turns: 1, slides: 0 });
    assert.equal(f.args.doc.mates?.length, 2);
  } finally {
    f.cleanup();
  }
});

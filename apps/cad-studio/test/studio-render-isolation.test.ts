import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { useOwnedScalarHoverStore as Hook } from '../src/viewport/useOwnedScalarHoverStore';

type Hooks = {
  useRef(value: unknown): unknown;
  useCallback(callback: unknown, deps: unknown[]): unknown;
  useMemo(make: () => unknown, deps: unknown[]): unknown;
  useSyncExternalStore(): unknown;
};
const shared = globalThis as typeof globalThis & { __scalarHoverStoreHooks?: Hooks };
const studio = existsSync(resolve('src/viewport/useOwnedScalarHoverStore.ts')) ? process.cwd() : resolve('apps/cad-studio');
const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');
const temporary = await mkdtemp(join(tmpdir(), 'scalar-hover-store-'));
let useOwnedScalarHoverStore: typeof Hook;
try {
  const outfile = join(temporary, 'hook.mjs');
  await build({
    entryPoints: [join(studio, 'src/viewport/useOwnedScalarHoverStore.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    plugins: [{
      name: 'hover-store-hooks',
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'hover-store-hooks' }));
        builder.onLoad({ filter: /.*/, namespace: 'hover-store-hooks' }, () => ({
          contents: 'export const useRef=(...a)=>globalThis.__scalarHoverStoreHooks.useRef(...a),useCallback=(...a)=>globalThis.__scalarHoverStoreHooks.useCallback(...a),useMemo=(...a)=>globalThis.__scalarHoverStoreHooks.useMemo(...a),useSyncExternalStore=(...a)=>globalThis.__scalarHoverStoreHooks.useSyncExternalStore(...a);',
        }));
      },
    }],
  });
  ({ useOwnedScalarHoverStore } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

function fixture() {
  const old = shared.__scalarHoverStoreHooks;
  const refs: { current: unknown }[] = [];
  const callbacks: { callback: unknown; deps: unknown[] }[] = [];
  const memos: { value: unknown; deps: unknown[] }[] = [];
  let refIndex = 0, callbackIndex = 0, memoIndex = 0;
  let parentRenders = 0;
  shared.__scalarHoverStoreHooks = {
    useRef(value) { return refs[refIndex++] ??= { current: value }; },
    useMemo(make, deps) {
      const index = memoIndex++, previous = memos[index];
      if (!previous || !deps.every((value, i) => Object.is(previous.deps[i], value))) {
        memos[index] = { value: make(), deps };
      }
      return memos[index].value;
    },
    useCallback(callback, deps) {
      const index = callbackIndex++, previous = callbacks[index];
      if (!previous || !deps.every((value, i) => Object.is(previous.deps[i], value))) {
        callbacks[index] = { callback, deps };
      }
      return callbacks[index].callback;
    },
    useSyncExternalStore() { return null; },
  };
  return {
    render(owner: object | null) {
      parentRenders++;
      refIndex = callbackIndex = memoIndex = 0;
      return useOwnedScalarHoverStore(owner);
    },
    get parentRenders() { return parentRenders; },
    cleanup() { shared.__scalarHoverStoreHooks = old; },
  };
}

test('useOwnedScalarHoverStore notifies only subscribers without triggering parent renders and preserves zero/finite/dedup rules', () => {
  const h = fixture(), owner = {};
  try {
    const first = h.render(owner);
    assert.equal(h.parentRenders, 1);
    assert.equal(first.store.get(), null);

    let notifications = 0;
    const unsubscribe = first.store.subscribe(() => { notifications++; });

    first.setHover(6);
    assert.equal(first.store.get(), 6);
    assert.equal(notifications, 1);
    assert.equal(h.parentRenders, 1, 'hover updates must not re-render parent');

    // Duplicate value must not notify subscribers again.
    first.setHover(6);
    assert.equal(notifications, 1);

    // Zero is a valid hover sample.
    first.setHover(0);
    assert.equal(first.store.get(), 0);
    assert.equal(notifications, 2);

    // Updater function reads live sample.
    first.setHover(v => (v === null ? 1 : v + 2.5));
    assert.equal(first.store.get(), 2.5);

    // Non-finite values clear to null.
    for (const bad of [NaN, Infinity, -Infinity]) {
      first.setHover(bad);
      assert.equal(first.store.get(), null);
    }
    unsubscribe();
  } finally {
    h.cleanup();
  }
});

test('useOwnedScalarHoverStore retires stale callbacks and clears synchronously on owner change', () => {
  const h = fixture(), ownerA = {}, ownerB = {};
  try {
    const a1 = h.render(ownerA);
    a1.setHover(4.2);
    assert.equal(a1.store.get(), 4.2);

    const b = h.render(ownerB);
    assert.equal(b.store.get(), null, 'new owner clears synchronously during render');
    b.setHover(1.5);
    a1.setHover(9.9);
    a1.setHover(null);
    assert.equal(b.store.get(), 1.5, 'retired ownerA callback cannot overwrite or clear ownerB');

    const none = h.render(null);
    assert.equal(none.store.get(), null);
    none.setHover(3);
    assert.equal(none.store.get(), null);

    const a2 = h.render(ownerA);
    assert.equal(a2.store.get(), null, 'returning to ownerA starts a fresh epoch');
    assert.notEqual(a2.setHover, a1.setHover);
  } finally {
    h.cleanup();
  }
});

test('sameSliceExcept ignores leaf-only UI fields while detecting root-owned slice updates (#1700)', async () => {
  const { sameSliceExcept } = await import('../src/state/store/useStudioSliceAdapters');
  const eq = sameSliceExcept<{ selection: number; expanded: string[]; rowHover: number | null }>(new Set(['expanded', 'rowHover']));

  const base = { selection: 1, expanded: ['b0'], rowHover: null };
  assert.equal(eq(base, { ...base, expanded: ['b0', 'b1'] }), true, 'expanded change must not invalidate root selector');
  assert.equal(eq(base, { ...base, rowHover: 2 }), true, 'rowHover change must not invalidate root selector');
  assert.equal(eq(base, { ...base, selection: 2 }), false, 'selection change must invalidate root selector');
});

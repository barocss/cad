import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server.edge';
import { setImmediate as turn } from 'node:timers/promises';
import { canonical, emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { pickFolder, reopenFolder } from '../src/storage/access';
import { handleStore, type DirHandle, type FileHandle } from '../src/storage/handleStore';
import { readPart, readVersions, versionsPath } from '../src/storage/project';
import { useProject, type ProjectActions } from '../src/storage/useProject';

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const code = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return (e as { code?: string }).code ?? null; } };

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

function makeLockManager() {
  const tails = new Map<string, Promise<void>>();
  const requested: string[] = [];
  return {
    requested,
    locks: {
      async request<T>(name: string, callback: () => Promise<T>): Promise<T> {
        requested.push(name);
        const previous = tails.get(name);
        let release!: () => void;
        const next = new Promise<void>(resolve => { release = resolve; });
        tails.set(name, next);
        if (previous) await previous;
        try { return await callback(); }
        finally {
          if (tails.get(name) === next) tails.delete(name);
          release();
        }
      },
    },
  };
}

async function withMockNavigatorLocks<T>(locks: unknown, run: () => Promise<T>): Promise<T> {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prev = desc?.value;
  const patched = prev && typeof prev === 'object' ? Object.create(prev) : {};
  Object.defineProperty(patched, 'locks', { configurable: true, value: locks });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: patched });
  try { return await run(); }
  finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
}

async function withMockWindow<T>(picker: () => Promise<DirHandle>, run: () => Promise<T>): Promise<T> {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { showDirectoryPicker: picker } });
  try { return await run(); }
  finally {
    if (desc) Object.defineProperty(globalThis, 'window', desc);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

interface BackingHooks {
  close?(path: string, bytes: Uint8Array): Promise<void>;
  read?(path: string): Promise<void>;
  write?(path: string): Promise<void>;
}

function makeBackingFs(options: { freezeClock?: boolean } = {}) {
  const files = new Map<string, { bytes: Uint8Array; time: number }>();
  let clock = 1000;
  const nextTime = () => (options.freezeClock ? 1000 : ++clock);

  function view(name: string, identity: symbol, hooks: BackingHooks = {}): DirHandle {
    function dir(prefix: string): DirHandle {
      return {
        kind: 'directory',
        name: prefix ? prefix.slice(0, -1).split('/').pop()! : name,
        async isSameEntry(other: DirHandle) {
          return (other as DirHandle & { __identity?: symbol }).__identity === identity;
        },
        async getDirectoryHandle(child) {
          return dir(`${prefix}${child}/`);
        },
        async getFileHandle(child, o): Promise<FileHandle> {
          const path = `${prefix}${child}`;
          if (!files.has(path)) {
            if (!o?.create) throw Object.assign(new Error(`missing ${path}`), { name: 'NotFoundError' });
            files.set(path, { bytes: new Uint8Array(0), time: nextTime() });
          }
          return {
            kind: 'file',
            name: child,
            async getFile() {
              await hooks.read?.(path);
              const entry = files.get(path);
              if (!entry) throw Object.assign(new Error(`missing ${path}`), { name: 'NotFoundError' });
              const copy = entry.bytes.slice();
              return { size: copy.length, lastModified: entry.time, arrayBuffer: async () => copy.buffer };
            },
            async createWritable() {
              let staged = new Uint8Array(0);
              return {
                async write(data) {
                  await hooks.write?.(path);
                  staged = data.slice();
                },
                async close() {
                  await hooks.close?.(path, staged);
                  files.set(path, { bytes: staged.slice(), time: nextTime() });
                },
                async abort() {},
              };
            },
          };
        },
        async removeEntry(child) {
          if (!files.delete(`${prefix}${child}`)) throw Object.assign(new Error(`missing ${child}`), { name: 'NotFoundError' });
        },
        async *entries() {
          const seen = new Map<string, boolean>();
          for (const path of files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length);
            const slash = rest.indexOf('/');
            seen.set(slash < 0 ? rest : rest.slice(0, slash), slash >= 0);
          }
          for (const [child, isDir] of seen) {
            yield [child, isDir ? dir(`${prefix}${child}/`) : await this.getFileHandle(child)];
          }
        },
        __identity: identity,
      } as DirHandle & { __identity: symbol };
    }
    return dir('');
  }

  return {
    files,
    seed(path: string, bytes: Uint8Array) { files.set(path, { bytes: bytes.slice(), time: nextTime() }); },
    view,
  };
}

const partDoc = (height: number): StudioDoc =>
  withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] }),
    { kind: 'extrude', sketch: 0, height },
  );

async function mountProject(picker: () => Promise<DirHandle>) {
  let api!: ProjectActions;
  const errors: { title: string; hint: string }[] = [];
  let openedDoc: StudioDoc | null = null;
  function Probe() {
    api = useProject({
      onOpened(doc) { openedDoc = doc; },
      onError(title, hint) { errors.push({ title, hint }); },
    });
    return null;
  }
  renderToString(createElement(Probe));
  await withMockWindow(picker, () => api.openFolder());
  return { api, errors, getOpened: () => openedDoc };
}

test('#621: pickFolder and reopenFolder share canonical Web Locks per folder+path via isSameEntry without blocking distinct folders or paths', async () => {
  const { locks } = makeLockManager();
  const fs1 = makeBackingFs();
  const fs2 = makeBackingFs();
  const id1 = Symbol('folder-1');
  const id2 = Symbol('folder-2');
  fs1.seed('part.bcad', enc('seed'));
  fs2.seed('part.bcad', enc('other-folder-seed'));

  await withMockNavigatorLocks(locks, async () => {
    const closeEntered = latch();
    const closeRelease = latch();
    let holdClose = true;

    const handleA = fs1.view('Project', id1, {
      async close(path) {
        if (path === 'part.bcad' && holdClose) {
          holdClose = false;
          closeEntered.release();
          await closeRelease.wait;
        }
      },
    });
    const handleB = fs1.view('Project', id1);
    const handleOtherFolderSameName = fs2.view('Project', id2);

    const storeA = (await withMockWindow(async () => handleA, () => pickFolder()))!;
    const storeB = (await reopenFolder(handleB))!;
    const storeOther = (await withMockWindow(async () => handleOtherFolderSameName, () => pickFolder()))!;
    assert.ok(storeA && storeB && storeOther);

    const tag0 = (await storeA.read('part.bcad'))!.tag;
    const writeA = storeA.write('part.bcad', enc('tab-A-longer'), { expect: tag0 });
    await closeEntered.wait;

    // Tab B's competing write to the same file waits on the shared canonical folder lock.
    let bSettled = false;
    const writeB = storeB.write('part.bcad', enc('tab-B-longer'), { expect: tag0 }).finally(() => { bSettled = true; });
    await turn();
    assert.equal(bSettled, false, 'same canonical folder+path must serialize across pickFolder and reopenFolder');

    // Independent path in the same folder and same path in another same-named folder both finish immediately.
    await storeB.write('other.bcad', enc('independent-path'));
    await storeOther.write('part.bcad', enc('other-folder-ok'));
    assert.equal(dec((await storeB.read('other.bcad'))!.bytes), 'independent-path');
    assert.equal(dec((await storeOther.read('part.bcad'))!.bytes), 'other-folder-ok');

    closeRelease.release();
    await writeA;
    assert.equal(await code(writeB), 'STORAGE_CHANGED');
    assert.equal(dec((await storeB.read('part.bcad'))!.bytes), 'tab-A-longer');
  });
});

test('#621: missing Web Locks on isSameEntry folder fails closed on mutations while keeping reads working', async () => {
  const fs = makeBackingFs();
  const id = Symbol('folder-no-locks');
  fs.seed('part.bcad', enc('kept-bytes'));
  const handle = fs.view('Project', id);

  await withMockNavigatorLocks(undefined, async () => {
    const store = (await withMockWindow(async () => handle, () => pickFolder()))!;
    assert.equal(dec((await store.read('part.bcad'))!.bytes), 'kept-bytes');
    assert.equal(await code(store.write('part.bcad', enc('overwrite'))), 'STORAGE_UNAVAILABLE');
    assert.equal(await code(store.write('new.bcad', enc('created'))), 'STORAGE_UNAVAILABLE');
    assert.equal(await code(store.remove('part.bcad')), 'STORAGE_UNAVAILABLE');
    assert.equal(dec((await store.read('part.bcad'))!.bytes), 'kept-bytes');
    assert.equal(await store.read('new.bcad'), null);
  });
});

test('#621: weak-tag collision (identical size and lastModified) is rejected across save, makeVersion, and branches', async () => {
  const { locks } = makeLockManager();
  const fs = makeBackingFs({ freezeClock: true });
  const id = Symbol('weak-tag-folder');

  await withMockNavigatorLocks(locks, async () => {
    const tabA = await mountProject(async () => fs.view('Project', id));
    const tabB = await mountProject(async () => fs.view('Project', id));

    assert.equal(await tabA.api.save(partDoc(10), 'part'), true);
    assert.equal(await tabB.api.openPart('part.bcad'), true);

    // Tab A writes H=17 (same 2-digit byte length and frozen timestamp -> identical size-lastModified tag).
    assert.equal(await tabA.api.save(partDoc(17), 'part'), true);
    const savedTagA = (await readPart(handleStore(fs.view('Project', id), 'folder'), 'part.bcad'));
    assert.ok('doc' in savedTagA);

    // Tab B saves H=15: must refuse STORAGE_CHANGED via SHA-256 verification instead of silently overwriting H=17.
    let cleanCallbackCalls = 0;
    const okB = await tabB.api.save(partDoc(15), 'part', () => { cleanCallbackCalls++; });
    assert.equal(okB, false);
    assert.equal(cleanCallbackCalls, 0);
    assert.equal(tabB.errors.length, 1);
    assert.match(tabB.errors[0].title, /part\.bcad changed elsewhere/);
    assert.match(tabB.errors[0].hint, /click Close, change File name, then click Save/);

    const afterRefusal = await readPart(handleStore(fs.view('Project', id), 'folder'), 'part.bcad');
    assert.ok('doc' in afterRefusal);
    assert.equal(canonical(afterRefusal.doc), canonical(partDoc(17)));

    // Same weak-tag collision guard applies to makeVersion and branch log writes.
    assert.equal(await tabA.api.makeVersion(partDoc(17), 'part', { versionName: 'v1' }), true);
    const tabC = await mountProject(async () => fs.view('Project', id));
    assert.equal(await tabC.api.openPart('part.bcad'), true);
    assert.equal(await tabA.api.makeVersion(partDoc(18), 'part', { versionName: 'v2' }), true);
    assert.equal(await tabC.api.makeVersion(partDoc(19), 'part', { versionName: 'v2-stale' }), false);
    const latest = await readPart(handleStore(fs.view('Project', id), 'folder'), 'part.bcad');
    assert.ok('doc' in latest);
    assert.equal(canonical(latest.doc), canonical(partDoc(18)));
    const latestLog = await readVersions(handleStore(fs.view('Project', id), 'folder'), 'part.bcad');
    assert.ok(latestLog && 'log' in latestLog);
    assert.equal(latestLog.log.versions.length, 2);

    // Verify weak-tag collision guard directly on version log file with equal-length branch names.
    const directStore = handleStore(fs.view('Project', id), 'folder');
    const logFile = (await directStore.read(versionsPath('part.bcad')))!;
    const mutatedBytes = enc(dec(logFile.bytes).replace('"v2"', '"w2"'));
    assert.equal(mutatedBytes.length, logFile.bytes.length);
    await directStore.write(versionsPath('part.bcad'), mutatedBytes);
    assert.equal(await tabA.api.makeBranch('b2'), false);
    assert.match(tabA.errors.at(-1)!.title, /The versions changed elsewhere/);
  });
});

test('#621: two-tab overlapping Save in both A/B orders preserves winner, keeps loser dirty, and releases lock on failure', async () => {
  for (const reverse of [false, true]) {
    const { locks } = makeLockManager();
    const fs = makeBackingFs();
    const id = Symbol(`race-${String(reverse)}`);
    const entered = latch();
    const release = latch();
    let holdNextClose = false;
    let failNextClose = false;

    await withMockNavigatorLocks(locks, async () => {
      const winnerTab = await mountProject(async () => fs.view('Project', id, {
        async close(path) {
          if (path === 'part.bcad' && holdNextClose) {
            holdNextClose = false;
            entered.release();
            await release.wait;
            if (failNextClose) {
              failNextClose = false;
              throw new Error('synthetic disk flush failure');
            }
          }
        },
      }));
      const loserTab = await mountProject(async () => fs.view('Project', id));

      assert.equal(await winnerTab.api.save(partDoc(10), 'part'), true);
      assert.equal(await loserTab.api.openPart('part.bcad'), true);

      const firstDoc = reverse ? partDoc(15) : partDoc(17);
      const secondDoc = reverse ? partDoc(17) : partDoc(15);

      holdNextClose = true;
      let winnerClean = 0;
      let loserClean = 0;
      const saveWinner = winnerTab.api.save(firstDoc, 'part', () => { winnerClean++; });
      await entered.wait;

      const saveLoser = loserTab.api.save(secondDoc, 'part', () => { loserClean++; });
      await turn();
      assert.equal(loserClean, 0);

      release.release();
      assert.equal(await saveWinner, true);
      assert.equal(await saveLoser, false);
      assert.equal(winnerClean, 1);
      assert.equal(loserClean, 0);
      assert.match(loserTab.errors[0].title, /part\.bcad changed elsewhere/);
      assert.match(loserTab.errors[0].hint, /click Close, change File name, then click Save/);

      const onDisk = await readPart(handleStore(fs.view('Project', id), 'folder'), 'part.bcad');
      assert.ok('doc' in onDisk);
      assert.equal(canonical(onDisk.doc), canonical(firstDoc));

      // Lock failure case: if winner close throws before commit, lock releases and loser retry succeeds cleanly.
      const enteredFail = latch();
      const releaseFail = latch();
      const failingTab = await mountProject(async () => fs.view('Project', id, {
        async close(path) {
          if (path === 'part.bcad') {
            enteredFail.release();
            await releaseFail.wait;
            throw new Error('synthetic close failure');
          }
        },
      }));
      assert.equal(await failingTab.api.openPart('part.bcad'), true);
      const retryTab = await mountProject(async () => fs.view('Project', id));
      assert.equal(await retryTab.api.openPart('part.bcad'), true);

      const failingSave = failingTab.api.save(partDoc(21), 'part');
      await enteredFail.wait;
      const waitingSave = retryTab.api.save(partDoc(22), 'part', () => { loserClean++; });
      releaseFail.release();

      assert.equal(await failingSave, false);
      assert.equal(await waitingSave, true);
      assert.equal(loserClean, 1);
      const afterRetry = await readPart(handleStore(fs.view('Project', id), 'folder'), 'part.bcad');
      assert.ok('doc' in afterRetry);
      assert.equal(canonical(afterRetry.doc), canonical(partDoc(22)));
    });
  }
});

test('#621: concurrent first-time Save of same File name admits one writer and guides the other to rename', async () => {
  const { locks } = makeLockManager();
  const fs = makeBackingFs();
  const id = Symbol('first-save-race');
  const entered = latch();
  const release = latch();
  let hold = true;

  await withMockNavigatorLocks(locks, async () => {
    const tabA = await mountProject(async () => fs.view('Project', id, {
      async close(path) {
        if (path === 'Bracket.bcad' && hold) {
          hold = false;
          entered.release();
          await release.wait;
        }
      },
    }));
    const tabB = await mountProject(async () => fs.view('Project', id));

    let cleanA = 0;
    let cleanB = 0;
    const pA = tabA.api.save(partDoc(17), 'Bracket', () => { cleanA++; });
    await entered.wait;
    const pB = tabB.api.save(partDoc(15), 'Bracket', () => { cleanB++; });
    release.release();

    assert.equal(await pA, true);
    assert.equal(await pB, false);
    assert.equal(cleanA, 1);
    assert.equal(cleanB, 0);
    assert.match(tabB.errors[0].title, /Bracket\.bcad changed elsewhere/);
    assert.match(tabB.errors[0].hint, /already has Bracket\.bcad\. Save under another name/);

    // Renaming File name on the rejected unsaved tab succeeds without touching Bracket.bcad.
    assert.equal(await tabB.api.save(partDoc(15), 'Bracket-copy', () => { cleanB++; }), true);
    assert.equal(cleanB, 1);
    const savedA = await readPart(handleStore(fs.view('Project', id), 'folder'), 'Bracket.bcad');
    const savedB = await readPart(handleStore(fs.view('Project', id), 'folder'), 'Bracket-copy.bcad');
    assert.ok('doc' in savedA && 'doc' in savedB);
    assert.equal(canonical(savedA.doc), canonical(partDoc(17)));
    assert.equal(canonical(savedB.doc), canonical(partDoc(15)));
  });
});

test('#621: external writer creating non-empty file between checkTag and placeholder check is refused', async () => {
  const files = new Map<string, { bytes: Uint8Array; time: number }>();
  let clock = 1;
  let injectOnCreate = true;
  const root: DirHandle = {
    kind: 'directory',
    name: 'ExtRace',
    async getDirectoryHandle() { return root; },
    async getFileHandle(name, o) {
      if (!files.has(name)) {
        if (!o?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
        // Simulate an uncoordinated external OS writer creating a non-empty file right as create:true opens.
        files.set(name, { bytes: injectOnCreate ? enc('external-content') : new Uint8Array(0), time: clock++ });
        injectOnCreate = false;
      }
      return {
        kind: 'file',
        name,
        async getFile() {
          const entry = files.get(name)!;
          return { size: entry.bytes.length, lastModified: entry.time, arrayBuffer: async () => entry.bytes.slice().buffer };
        },
        async createWritable() {
          let staged = new Uint8Array(0);
          return {
            async write(d) { staged = d.slice(); },
            async close() { files.set(name, { bytes: staged.slice(), time: clock++ }); },
            async abort() {},
          };
        },
      };
    },
    async removeEntry(name) { files.delete(name); },
    async *entries() {},
  };

  const store = handleStore(root, 'folder');
  assert.equal(await code(store.write('new.bcad', enc('studio-write'), { expect: null })), 'STORAGE_CHANGED');
  assert.equal(dec(files.get('new.bcad')!.bytes), 'external-content');
});

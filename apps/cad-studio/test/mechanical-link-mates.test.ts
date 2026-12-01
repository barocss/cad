import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/doc';

const DEG = Math.PI / 180;
function rotationMatrix(rot: readonly number[]): number[] {
  const [ax, ay, az] = rot.map(v => v * DEG);
  const [cx, sx] = [Math.cos(ax), Math.sin(ax)];
  const [cy, sy] = [Math.cos(ay), Math.sin(ay)];
  const [cz, sz] = [Math.cos(az), Math.sin(az)];
  return [
    cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
    cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
    -sy, sx * cy, cx * cy,
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type Hooks = { useRef: Loose; useState: Loose; useMemo: Loose; useCallback: Loose; useEffect: Loose; useLayoutEffect?: Loose };
const shared = globalThis as typeof globalThis & { __mechStudioHooks?: Hooks };
const studio = process.cwd(), model = resolve(studio, '../../packages/barocss-cad-model/src');
const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');

const temporary = await mkdtemp(join(tmpdir(), 'cad-mech-links-studio-'));
let useAssembly: (args: Loose) => Loose, MatePanel: (props: Loose) => Loose, useInstanceGizmo: (args: Loose) => Loose;
try {
  const outfile = join(temporary, 'workflow.mjs');
  await build({
    stdin: {
      contents: `
        export { useAssembly } from './src/assembly/useAssembly';
        export { MatePanel } from './src/ui/MatePanel';
        export { useInstanceGizmo } from './src/assembly/useInstanceGizmo';
      `,
      resolveDir: studio,
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'silent',
    define: { 'import.meta.env.DEV': 'false' },
    plugins: [{
      name: 'mech-studio-workflow-recorder',
      setup(builder) {
        builder.onResolve({ filter: /^@barocss\/cad-model\// }, args => ({ path: resolve(model, args.path.slice('@barocss/cad-model/'.length) + '.ts') }));
        builder.onResolve({ filter: /^(react(?:\/jsx-runtime)?|\.\/faceClient|\.\/atoms|@\/components\/ui\/(?:button|native-select)|@\/viewport\/gizmo|\.\.\/viewport\/gizmo)$/ }, args => ({ path: args.path, namespace: 'recorder' }));
        builder.onLoad({ filter: /.*/, namespace: 'recorder' }, ({ path }) => ({
          contents:
            path === 'react'
              ? 'export const useRef=(...a)=>globalThis.__mechStudioHooks.useRef(...a),useState=(...a)=>globalThis.__mechStudioHooks.useState(...a),useMemo=(...a)=>globalThis.__mechStudioHooks.useMemo(...a),useCallback=(...a)=>globalThis.__mechStudioHooks.useCallback(...a),useEffect=(...a)=>globalThis.__mechStudioHooks.useEffect(...a),useLayoutEffect=(...a)=>globalThis.__mechStudioHooks.useLayoutEffect(...a);'
              : path === 'react/jsx-runtime'
                ? 'export const jsx=(type,props,key)=>({type,props,key}),jsxs=jsx; export const Fragment="fragment";'
                : path === './faceClient'
                  ? 'export class FaceClient { table(){throw new Error("This fixture uses explicit linked tables")} }'
                  : path === './atoms'
                    ? 'export const Icon="icon";'
                    : path.endsWith('/button')
                      ? 'export const Button="button";'
                      : path.endsWith('/native-select')
                        ? 'export const NativeSelect="select";'
                        : 'export {};',
        }));
      },
    }],
  });
  ({ useAssembly, MatePanel, useInstanceGizmo } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

const emptyPartDoc = (name = 'p'): Loose => ({ format: 'barocss-cad-model', schema: 3, units: 'mm', name, nodes: [], parameters: {}, outputs: {} });
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const same = (a: readonly unknown[] | undefined, b: readonly unknown[]) => !!a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const walk = (node: Loose): Loose[] => {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(walk);
  if (typeof node.type === 'function' && (node.type.name === 'MateEditor' || node.type.name === 'NumberField')) return [node, ...walk(node.type(node.props))];
  return [node, ...walk(node.props?.children)];
};
const find = (tree: Loose, label: string) => walk(tree).find(node => node.props?.['aria-label'] === label);
const text = (node: Loose): string => typeof node === 'string' || typeof node === 'number' ? String(node) : !node ? '' : Array.isArray(node) ? node.map(text).join(' ') : text(node.props?.children);
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b}`);
const wrap180 = (deg: number) => Math.atan2(Math.sin(deg * DEG), Math.cos(deg * DEG)) / DEG;
const angleZ = (rot: readonly number[]) => {
  const R = rotationMatrix(rot);
  return Math.atan2(R[3], R[0]) / DEG;
};

const TABLES: Record<string, Loose> = {
  base: {
    shaft1: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 10, outer: true },
    shaft2: { kind: 'cylinder', point: [50, 0, 0], axis: [0, 0, 1], radius: 20, outer: true },
    railX: { kind: 'cylinder', point: [0, 35, 0], axis: [1, 0, 0], radius: 5, outer: true },
    nutZ: { kind: 'cylinder', point: [0, 80, 0], axis: [0, 0, 1], radius: 6, outer: false },
    planeZ0: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1], centre: [0, 0, 0] },
  },
  g1: {
    shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 10, outer: true },
    bottom: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1], centre: [0, 0, 0] },
  },
  g2: {
    shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 20, outer: true },
    bottom: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1], centre: [0, 0, 0] },
  },
  rack: {
    rail: { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 5, outer: true },
    edgeX: { kind: 'line', point: [0, 0, 0], axis: [1, 0, 0], length: 120 },
    top: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1], centre: [0, 0, 0] },
  },
  bolt: {
    shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 6, outer: true },
  },
};

function createStudioFixture(initialDoc?: Loose) {
  const previous = shared.__mechStudioHooks, slots: Loose[] = [], gSlots: Loose[] = [], effects = new Map<number, () => void>(), layoutEffects = new Map<number, () => void>(), commits: Loose[] = [];
  let activeSlots = slots;
  let cursor = 0;
  const memo = (make: () => unknown, deps: unknown[]) => {
    const i = cursor++, before = activeSlots[i];
    if (!before || !same(before.deps, deps)) activeSlots[i] = { deps, value: make() };
    return activeSlots[i].value;
  };
  shared.__mechStudioHooks = {
    useRef(value: unknown) { const i = cursor++; return activeSlots[i] ??= { current: value }; },
    useState(value: unknown) { const i = cursor++, s = activeSlots; if (!(i in s)) s[i] = value; return [s[i], (next: Loose) => { s[i] = typeof next === 'function' ? next(s[i]) : next; }]; },
    useMemo: memo,
    useCallback: (cb: unknown, deps: unknown[]) => memo(() => cb, deps),
    useEffect(make: () => Loose, deps: unknown[]) {
      const i = cursor++, before = activeSlots[i], s = activeSlots;
      if (!before || !same(before.deps, deps)) effects.set(i, () => { before?.cleanup?.(); s[i] = { deps, cleanup: make() }; });
    },
    useLayoutEffect(make: () => Loose, deps: unknown[]) {
      const i = cursor++, before = activeSlots[i], s = activeSlots;
      if (!before || !same(before.deps, deps)) layoutEffects.set(i, () => { before?.cleanup?.(); s[i] = { deps, cleanup: make() }; });
    },
  };

  const doc = initialDoc ?? {
    ...emptyPartDoc('mech-asm'),
    instances: [
      { id: 'g1', name: 'Gear 1', doc: emptyPartDoc('g1'), position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'g2', name: 'Gear 2', doc: emptyPartDoc('g2'), position: [50, 0, 0], rotation: [0, 0, 0] },
      { id: 'rack', name: 'Rack', doc: emptyPartDoc('rack'), position: [0, 35, 0], rotation: [0, 0, 0] },
      { id: 'bolt', name: 'Bolt', doc: emptyPartDoc('bolt'), position: [0, 80, 10], rotation: [0, 0, 0] },
    ],
    mates: [
      { id: 'm1', kind: 'concentric', a: { part: 'base', face: 'shaft1' }, b: { part: 'g1', face: 'shaft' }, flip: false },
      { id: 'm2', kind: 'coincident', a: { part: 'base', face: 'planeZ0' }, b: { part: 'g1', face: 'bottom' } },
      { id: 'm3', kind: 'concentric', a: { part: 'base', face: 'shaft2' }, b: { part: 'g2', face: 'shaft' }, flip: false },
      { id: 'm4', kind: 'coincident', a: { part: 'base', face: 'planeZ0' }, b: { part: 'g2', face: 'bottom' } },
      { id: 'm5', kind: 'concentric', a: { part: 'base', face: 'railX' }, b: { part: 'rack', face: 'rail' }, flip: false },
      { id: 'm6', kind: 'coincident', a: { part: 'base', face: 'planeZ0' }, b: { part: 'rack', face: 'top' } },
    ],
  };

  const args: Loose = {
    doc,
    evaluated: doc,
    bodies: [],
    instanceBodies: new Map(),
    readFaces: async (owner: string) => TABLES[owner] ?? null,
    setDoc(next: Loose) { args.doc = typeof next === 'function' ? next(args.doc) : next; },
    commit(instances: Loose[], mates: Loose[]) { commits.push({ instances, mates }); args.doc = { ...args.doc, instances, mates }; },
  };

  const dummyBody = (id: string) => ({
    key: id,
    mesh: { bounds: { min: [-5, -5, -5], max: [5, 5, 5] }, positions: new Float32Array(), indices: new Uint32Array(), normals: new Float32Array(), faces: [] },
  });
  const instBodiesGizmo = new Map(['g1', 'g2', 'rack', 'bolt'].map(id => [id, { key: id, bodies: [dummyBody(id)] }]));
  const docSession = {};

  return {
    args,
    commits,
    render() { activeSlots = slots; cursor = 0; return useAssembly(args); },
    async flush() {
      for (const fn of [...layoutEffects.values()]) fn();
      layoutEffects.clear();
      for (const fn of [...effects.values()]) fn();
      effects.clear();
      await tick();
    },
    async ready() {
      for (let i = 0; i < 8; i++) {
        const api = this.render();
        if (!effects.size && !layoutEffects.size) return api;
        await this.flush();
      }
      return this.render();
    },
    panel(api: Loose, inst = 'g1') { activeSlots = slots; return MatePanel({ assembly: api, instances: args.doc.instances, instance: inst, onRefused(msg: string) { throw new Error(`Refused: ${msg}`); } }); },
    gizmo(api: Loose, selectedId = 'g1') {
      activeSlots = gSlots;
      cursor = 0;
      return useInstanceGizmo({
        doc: args.doc,
        selectedId,
        enabled: true,
        bodies: [],
        instanceBodies: instBodiesGizmo,
        freedom: api.freedom,
        tableFor: api.tableFor,
        documentSession: docSession,
        open: docSession,
        sourceCurrent: () => true,
        commit(instances: Loose[]) { args.commit(instances, args.doc.mates); return true; },
        commitAssembly(instances: Loose[], mates: Loose[]) { args.commit(instances, mates); return true; },
      });
    },
    cleanup() { for (const slot of [...slots, ...gSlots]) slot?.cleanup?.(); shared.__mechStudioHooks = previous; },
  };
}

test('Studio MatePanel UI: draft & slider driving for Gear, Rack-and-Pinion, Screw + chain handoff + .bcad roundtrip', async () => {
  const f = createStudioFixture();
  try {
    let api = await f.ready();

    // 1. Draft Gear mate via UI select (20T / 40T -> ratio 0.5).
    api.start();
    let tree = f.panel(f.render());
    find(tree, 'Mate type').props.onChange({ target: { value: 'gear' } });
    f.render().setDraft({ teethA: 20, teethB: 40, ratio: 0.5 });
    f.render().pickFace({ part: 'g1', face: 'shaft' });
    f.render().pickFace({ part: 'g2', face: 'shaft' });
    api = await f.ready();
    const gearMate = api.mates.find((m: Loose) => m.kind === 'gear');
    assert.ok(gearMate && gearMate.ratio === 0.5);

    // 2. Drive Gear slider to +90° -> g1 = 90°, g2 = -45°.
    tree = f.panel(api);
    find(tree, 'Gear drive angle slider').props.onChange({ target: { value: '90' } });
    api = await f.ready();
    near(wrap180(angleZ(f.args.doc.instances.find((i: Loose) => i.id === 'g1').rotation)), 90);
    near(wrap180(angleZ(f.args.doc.instances.find((i: Loose) => i.id === 'g2').rotation)), -45);
    assert.match(text(find(f.panel(api), 'Gear readout')), /A =\s*90\s*°.*B =\s*-45\s*°/);

    // Toggle internal mesh (Reverse): g2 flips synchronously to +45°!
    find(f.panel(api), 'Gear reverse').props.onChange({ target: { checked: true } });
    api = await f.ready();
    near(wrap180(angleZ(f.args.doc.instances.find((i: Loose) => i.id === 'g2').rotation)), 45);
    find(f.panel(api), 'Gear reverse').props.onChange({ target: { checked: false } });
    find(f.panel(api), 'Gear drive angle slider').props.onChange({ target: { value: '0' } });
    api = await f.ready();

    // 3. Add Rack-and-Pinion mate (pitchRadius = 15 mm) on g1 -> rack!
    api.start();
    api.setDraft({ kind: 'rack-pinion', pitchRadius: 15 });
    api.pickFace({ part: 'g1', face: 'shaft' });
    api.pickFace({ part: 'rack', face: 'edgeX' });
    api = await f.ready();
    const rpMate = api.mates.find((m: Loose) => m.kind === 'rack-pinion');
    assert.ok(rpMate);

    // Drive Gear to 720° -> g1 turns 2 revs, g2 turns -360°, rack translates 15 * 4π mm!
    api.select(gearMate.id);
    api = await f.ready();
    find(f.panel(api), 'Gear drive angle slider').props.onChange({ target: { value: '720' } });
    api = await f.ready();
    near(f.args.doc.instances.find((i: Loose) => i.id === 'rack').position[0], 15 * 4 * Math.PI);

    // Switch slider to Rack-and-Pinion Distance mode (component handoff clears gearMate.driveAngle cleanly!):
    api.select(rpMate.id);
    api = await f.ready();
    find(f.panel(api), 'Rack-pinion parameter mode').props.onChange({ target: { value: 'distance' } });
    api = await f.ready();
    find(f.panel(api), 'Rack-pinion drive slider').props.onChange({ target: { value: '30' } });
    api = await f.ready();
    near(f.args.doc.instances.find((i: Loose) => i.id === 'rack').position[0], 30);
    near(wrap180(angleZ(f.args.doc.instances.find((i: Loose) => i.id === 'g1').rotation)), wrap180((30 / 15) / DEG));

    // 4. Add Screw mate (`pitchMmPerRev = 4`, right-hand) and drive multi-turn 540° -> +6 mm!
    api.start();
    api.setDraft({ kind: 'screw', pitchMmPerRev: 4, hand: 'right' });
    api.pickFace({ part: 'base', face: 'nutZ' });
    api.pickFace({ part: 'bolt', face: 'shaft' });
    api = await f.ready();
    const screwMate = api.mates.find((m: Loose) => m.kind === 'screw');
    assert.ok(screwMate);
    find(f.panel(api, 'bolt'), 'Screw drive slider').props.onChange({ target: { value: '540' } });
    api = await f.ready();
    near(f.args.doc.instances.find((i: Loose) => i.id === 'bolt').position[2], 16);

    // Flip to left-hand thread via UI select -> 540° gives -6 mm => z = 4 mm!
    find(f.panel(api, 'bolt'), 'Screw hand').props.onChange({ target: { value: 'left' } });
    api = await f.ready();
    near(f.args.doc.instances.find((i: Loose) => i.id === 'bolt').position[2], 4);
    find(f.panel(api, 'bolt'), 'Screw hand').props.onChange({ target: { value: 'right' } });
    api = await f.ready();
    near(f.args.doc.instances.find((i: Loose) => i.id === 'bolt').position[2], 16);

    // 5. Viewport Gizmo drag preview & commit on g1 (`onTurn` +90°) moves coupled g2 & rack in real time!
    // Run gizmo render cycle once so layoutEffects register `ownerNow`.
    const f2 = createStudioFixture(f.args.doc);
    try {
      const api2 = await f2.ready();
      let g = f2.gizmo(api2, 'g1');
      for (const fn of [...(effectsOrLayout(f2)), ...[]]) void fn;
      await f2.flush();
      g = f2.gizmo(api2, 'g1');
      assert.ok(g.gizmo);
      const beforeRackX = f2.args.doc.instances.find((i: Loose) => i.id === 'rack').position[0];
      g.gizmo.onStart(1);
      g.gizmo.onTurn([0, 0, 1], 90, false);
      const previewed = f2.gizmo(api2, 'g1');
      assert.ok(previewed.instancePreview);
      assert.ok(previewed.coupledTransforms && previewed.coupledTransforms.has('rack') && previewed.coupledTransforms.has('g2'));
      g.gizmo.onTurn([0, 0, 1], 90, true);
      near(f2.args.doc.instances.find((i: Loose) => i.id === 'rack').position[0] - beforeRackX, 15 * (Math.PI / 2));
    } finally { f2.cleanup(); }

    // 6. Full .bcad Save / Open Roundtrip in fresh Studio session retains exact state with zero drift!
    const bytes = encodeStudioFile(f.args.doc);
    const opened = await readStudioFile(bytes);
    assert.ok('doc' in opened);
    const reopened = createStudioFixture(opened.doc);
    try {
      const rApi = await reopened.ready();
      assert.deepEqual(rApi.problems, []);
      near(reopened.args.doc.instances.find((i: Loose) => i.id === 'rack').position[0], 30);
      near(reopened.args.doc.instances.find((i: Loose) => i.id === 'bolt').position[2], 16);
    } finally { reopened.cleanup(); }
  } finally {
    f.cleanup();
  }
});

function effectsOrLayout(_f: unknown) { return []; }

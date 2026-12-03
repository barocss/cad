import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { carryOver, placedDoc } from '@barocss/cad-model/engine/doc';
import { resolveShopRows } from '@barocss/cad-model/engine/shopRows';
import { evaluatePart, evaluatePlaced } from '@barocss/cad-model/engine/evaluate';
import { placementOf } from '@barocss/cad-model/engine/placement';
import { solveDoc } from '@barocss/cad-model/assembly';
import { beginInPlace, contextTransform, turnMoved, elsewhereOf, openAccepted, versionsToMerge, editInPlaceRefusal, finishInPlace, inPlaceBlock, inPlaceContext, inPlaceContextCurrent, sessionChanged, stacksAfter, type AssemblySaved, type InPlaceSession, type PlacedContextEntry } from '../src/app/editInPlace';
import { editInPlaceActions } from '../src/app/editInPlaceActions';
import { instanceEvaluationCurrent, instanceEvaluationSources } from '../src/viewport/instanceEvaluation';
import { modelSketchSnaps } from '../src/viewport/modelSketchSnaps';

// Roadmap 10 ⑧: a part edited in place inside its assembly. Pure helpers: the context's transform, the session's transitions and the actions it blocks.

const pin = rectanglePart(10, 10, 20), taller = rectanglePart(10, 10, 30);
const inst = (id: string, doc: StudioDoc, position: [number, number, number], rotation: [number, number, number] = [0, 0, 0], part?: string): PartInstance =>
  ({ id, name: id, doc, position, rotation, ...(part ? { part: { id: part, rev: 'A' } } : {}) });
const asm: StudioDoc = { ...rectanglePart(60, 20, 5), instances: [inst('a', pin, [10, 0, 0], [0, 0, 90], 'p1'), inst('b', rectanglePart(8, 8, 8), [30, 5, 2], [0, 45, 0]), inst('c', pin, [40, 0, 0], [0, 0, 0], 'p1')] };
const saved: AssemblySaved = { undo: [{ doc: pin, marker: null }], redo: [{ doc: taller, marker: null }], marker: 3, dirty: true };
const apply = (m: readonly number[], t: readonly number[], p: readonly number[]) => [0, 1, 2].map(r => m[3 * r] * p[0] + m[3 * r + 1] * p[1] + m[3 * r + 2] * p[2] + t[r]);
const near = (x: readonly number[], y: readonly number[], what: string) => x.forEach((v, i) => assert.ok(Math.abs(v - y[i]) < 1e-4, `${what}: ${x} vs ${y}`));

async function bodiesOf(doc: StudioDoc) { const r = await evaluatePart(doc, 1); assert.ok(r.ok); return r.bodies; }

test('the context is the inverse of the edited placement: the part itself maps to the identity, others to where they stand relative to it', () => {
  const [a, b] = asm.instances!;
  const self = contextTransform(a, a);
  near(self.m, [1, 0, 0, 0, 1, 0, 0, 0, 1], 'self rotation'); near(self.t, [0, 0, 0], 'self position');
  const ea = placementOf(a), eb = placementOf(b);
  // A point of b, placed in the assembly, then taken to a's coordinates by hand: Rᵀ (p − t).
  const p = [1, 2, 3], world = apply(eb.m, eb.t, p), rel = world.map((v, i) => v - ea.t[i]);
  const inv = [ea.m[0], ea.m[3], ea.m[6], ea.m[1], ea.m[4], ea.m[7], ea.m[2], ea.m[5], ea.m[8]];
  const at = contextTransform(a, b);
  near(apply(at.m, at.t, p), apply(inv, [0, 0, 0], rel), 'other instance');
  // The assembly's own body: the same, from its own coordinates.
  const own = contextTransform(a);
  near(apply(own.m, own.t, p), apply(inv, [0, 0, 0], p.map((v, i) => v - ea.t[i])), 'assembly body');
});

test('the context bodies: the assembly\'s own and the other visible parts (already placed), never the edited one, all by the inverse placement only', async () => {
  const own = await bodiesOf(asm);
  // What the Studio's placed lane gives instanceBodies: bodies in the assembly's coordinates (evaluatePlaced), an other instance NOT at the origin.
  const placedOf = async (i: PartInstance) => { const r = evaluatePlaced(placedDoc(i, asm), placedDoc({ ...i, position: [0, 0, 0], rotation: [0, 0, 0] }, asm), placementOf(i), 1); assert.ok(r.ok); return r.bodies; };
  const [a, b, c] = asm.instances!, map = new Map([['a', { bodies: await placedOf(a) }], ['b', { bodies: await placedOf(b) }], ['c', { bodies: await placedOf(c) }]]);
  const before = own[0].mesh.positions.slice();
  const ctx = inPlaceContext(asm, 'a', own, map);
  assert.equal(ctx.length, own.length + map.get('b')!.bodies.length + map.get('c')!.bodies.length, 'own + b + c; not a');
  assert.deepEqual([...own[0].mesh.positions], [...before], 'the sources are untouched');
  const ea = placementOf(a), inv = [ea.m[0], ea.m[3], ea.m[6], ea.m[1], ea.m[4], ea.m[7], ea.m[2], ea.m[5], ea.m[8]];
  for (const [which, id] of [[own.length, 'b'], [ctx.length - 1, 'c']] as const) {
    const world = map.get(id)!.bodies[0].mesh.positions;
    for (const k of [0, 3, 6]) near([ctx[which].mesh.positions[k], ctx[which].mesh.positions[k + 1], ctx[which].mesh.positions[k + 2]], apply(inv, [0, 0, 0], [world[k] - ea.t[0], world[k + 1] - ea.t[1], world[k + 2] - ea.t[2]]), `${id} vertex`);
  }
  // A hidden part is left out.
  const hidden = { ...asm, instances: asm.instances!.map(i => i.id === 'b' ? { ...i, hidden: true } : i) };
  assert.equal(inPlaceContext(hidden, 'a', own, map).length, ctx.length - map.get('b')!.bodies.length);
  assert.deepEqual(inPlaceContext(asm, 'nope', own, map), []);
});

test('a turn that began on one document and ends on another is moved (dropped), the same one is not', () => {
  const s = beginInPlace(asm, 'a', [], new Map(), saved)!;
  assert.equal(turnMoved(null, null), false); assert.equal(turnMoved(undefined, null), false);
  assert.equal(turnMoved(null, s), true, 'began on the assembly, ends in the session');
  assert.equal(turnMoved(s, null), true, 'began in the session, ends after Finish');
  assert.equal(turnMoved(s, s), false);
});

test('the part evaluates with the rows its assembly gives it, while the authored document is never given them', () => {
  const row = { id: 'sec1', section: { kind: 'tube', width: 20, height: 20, thickness: 2 } };
  const parent = { ...asm, frames: { version: 1, sections: [row] } } as unknown as StudioDoc;
  const part = parent.instances![0].doc;
  const view = resolveShopRows(part, parent).doc;
  assert.equal(view.frames?.sections?.[0].id, 'sec1', 'inherited into what is evaluated');
  assert.equal(part.frames, undefined, 'not into the authored part');
  // A command built on the evaluated view and committed: the part's own (absent) rows are carried over, not the inherited ones.
  const built = { ...view, nodes: [...view.nodes] } as StudioDoc;
  assert.equal(carryOver(built, view, part).frames, undefined);
});

test('refusals: a running tool, a stale model, a nested path, another session', () => {
  const ok = { session: false, working: false, fresh: true };
  assert.equal(editInPlaceRefusal(asm, 'a', ok), null);
  assert.match(editInPlaceRefusal(asm, 'a', { ...ok, working: true })!, /running command/);
  assert.match(editInPlaceRefusal(asm, 'a', { ...ok, fresh: false })!, /not finish computing|does not compute/);
  assert.match(editInPlaceRefusal(asm, 'a/x', ok)!, /through its sub-assembly/);
  assert.match(editInPlaceRefusal(asm, 'zz', ok)!, /not placed/);
  assert.match(editInPlaceRefusal(asm, 'a', { ...ok, session: true })!, /being edited/);
  assert.match(editInPlaceRefusal(asm, 'a', { ...ok, elsewhere: 'the chat turn' })!, /chat turn/);
});

test('session: begins on the instance\'s document with the sharing count; changed only when the part differs; finish is one commit, cancel nothing', async () => {
  const s = beginInPlace(asm, 'a', await bodiesOf(asm), new Map(), saved)!;
  assert.equal(s.name, 'a'); assert.equal(s.shared, 2); assert.equal(s.base, pin);
  assert.equal(beginInPlace(asm, 'nope', [], new Map(), saved), null);
  assert.equal(sessionChanged(s, pin), false); assert.equal(sessionChanged(s, JSON.parse(JSON.stringify(pin))), false);
  assert.equal(sessionChanged(s, taller), true);
  const none = finishInPlace(s, pin);
  assert.ok('doc' in none && !none.changed && none.doc === asm);
  assert.deepEqual(stacksAfter(s, false), { undo: saved.undo, redo: saved.redo });
  const done = finishInPlace(s, taller);
  assert.ok('doc' in done && done.changed);
  assert.deepEqual(done.doc.instances!.map(i => [i.id, i.part?.rev ?? '-', i.doc === taller]), [['a', 'B', true], ['b', '-', false], ['c', 'B', true]], 'both sharers take it');
  const stacks = stacksAfter(s, true);
  assert.equal(stacks.undo.length, 2); assert.equal(stacks.undo[1].doc, asm, 'Undo restores the whole previous assembly'); assert.equal(stacks.undo[1].marker, 3); assert.deepEqual(stacks.redo, []);
});

test('session: the actions it disables say so; none are blocked outside a session', async () => {
  assert.equal(inPlaceBlock(null, 'saving'), null);
  const s = beginInPlace(asm, 'a', [], new Map(), saved)!;
  assert.equal(inPlaceBlock(s, 'saving'), 'Finish or cancel editing a before saving.');
});

test('Finish refuses a working document that is the assembly itself (a path that landed it in the session)', () => {
  const s = beginInPlace(asm, 'a', [], new Map(), saved)!;
  const r = finishInPlace(s, asm);
  assert.ok('error' in r && /contains/.test(r.error));
});

test('what Edit part waits for: a chat turn, an import, a project file that is opening; and the guards a session puts on arriving opens', () => {
  const idle = { chat: false, importing: false, projectOpening: false };
  assert.equal(elsewhereOf(idle), null);
  assert.equal(elsewhereOf({ ...idle, chat: true }), 'the chat turn');
  assert.equal(elsewhereOf({ ...idle, importing: true }), 'the import');
  assert.equal(elsewhereOf({ ...idle, projectOpening: true }), 'a project file that is opening');
  assert.match(editInPlaceRefusal(asm, 'a', { session: false, working: false, fresh: true, elsewhere: elsewhereOf({ ...idle, projectOpening: true }) })!, /project file that is opening/);
  // openedImport, the project's onOpened / canOpen and onLinked all ask this: nothing arriving touches the document while a part is edited.
  const s = beginInPlace(asm, 'a', [], new Map(), saved)!;
  assert.equal(openAccepted(null), true); assert.equal(openAccepted(undefined), true); assert.equal(openAccepted(s), false);
});

test('a moved chat turn merges none of its version log (a session turn\'s make_version never lands in the assembly\'s history)', () => {
  const log = { versions: ['v1'] };
  assert.equal(versionsToMerge(true, log), undefined);
  assert.equal(versionsToMerge(false, log), log);
  assert.equal(versionsToMerge(false, undefined), undefined);
});

test('#1342: finishInPlace re-solves parent assembly mates and ghosted inPlace context supplies sketch vertex and crossing snaps', async () => {
  const basePlate = rectanglePart(80, 40, 5);
  const blockA = rectanglePart(20, 20, 10);
  const blockATaller = rectanglePart(20, 20, 28);
  const follower = rectanglePart(10, 10, 10);
  const matedAsm: StudioDoc = solveDoc({
    ...basePlate,
    instances: [
      { id: 'a', name: 'Linked A', doc: blockA, position: [0, 0, 5], rotation: [0, 0, 0], grounded: true, part: { id: 'blk', rev: 'A' } },
      { id: 'b', name: 'Follower B', doc: follower, position: [0, 0, 40], rotation: [0, 0, 0] },
    ],
    mates: [{ id: 'm1', kind: 'coincident', a: { part: 'a', face: 'n1.top' }, b: { part: 'b', face: 'n1.bottom' } }],
  }).doc;
  const own = await bodiesOf(matedAsm);
  const bBodies = await (async () => {
    const r = evaluatePlaced(placedDoc(matedAsm.instances![1], matedAsm), placedDoc({ ...matedAsm.instances![1], position: [0, 0, 0], rotation: [0, 0, 0] }, matedAsm), placementOf(matedAsm.instances![1]), 1);
    assert.ok(r.ok);
    return r.bodies;
  })();
  const session = beginInPlace(matedAsm, 'a', own, new Map([['b', { bodies: bBodies }]]), saved)!;
  assert.ok(session.context.length >= 2, 'ghosted parent base + follower B are in context');

  // Verify snap references against ghosted parent context during Edit in Place on sketch planes.
  const editedBodies = await bodiesOf(blockA);
  const viewBodies = [...editedBodies, ...session.context];
  const crossingBodies = [...editedBodies, ...session.context];
  const planeTopContext = { origin: [0, 0, -5] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const snaps = modelSketchSnaps(null, viewBodies, undefined, planeTopContext, crossingBodies);
  assert.ok(snaps.points.length > 0, 'ghosted parent context exposes vertex/midpoint snap points');
  // At local z = -2.5 (parent base spans z = 0..5 world -> z = -5..0 in Linked A's local frame), vertical edges of parent base cross the sketch plane.
  const planeLow = { origin: [0, 0, -2.5] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const lowSnaps = modelSketchSnaps(null, viewBodies, undefined, planeLow, crossingBodies);
  assert.ok(lowSnaps.crossings.length > 0, 'ghosted parent base body produces sketch-plane crossing snaps inside Edit in Place');

  // Finish Edit re-solves follower B onto new top of Linked A (+18 mm height).
  const beforeZ = matedAsm.instances![1].position[2];
  const finished = finishInPlace(session, blockATaller);
  assert.ok('doc' in finished && finished.changed);
  assert.ok(Math.abs(finished.doc.instances![1].position[2] - (beforeZ + 18)) < 1e-4, 'parent mate updated follower B height after Finish Edit');
});

async function evaluatedEntry(parent: StudioDoc, instance: PartInstance, revision = 1) {
  const source = instanceEvaluationSources(parent).get(instance.id);
  assert.ok(source?.ok, source && !source.ok ? source.error : 'missing source');
  const placed = evaluatePlaced(placedDoc(instance, parent), source.base, placementOf(instance), revision);
  assert.ok(placed.ok, placed.ok ? '' : placed.error.detail);
  return { key: `${instance.id}#${revision}`, sourceKey: source.key, inst: instance, bodies: placed.bodies };
}

function createHarness(initialDoc: StudioDoc, ownBodies: Awaited<ReturnType<typeof bodiesOf>>, instanceBodies: Map<string, PlacedContextEntry>, initialSaved: AssemblySaved = saved, passSources = true) {
  let doc = initialDoc;
  let currentSession: InPlaceSession | null = null;
  let askDiscard = false;
  let stacks = { undo: initialSaved.undo, redo: initialSaved.redo };
  let status = { marker: initialSaved.marker, dirty: initialSaved.dirty };
  const notices: { title: string; hint: string; detail: string }[] = [];
  const returned: string[] = [];
  let entered = 0;
  let begins = 0;

  const actions = editInPlaceActions({
    model: {
      doc,
      bodies: ownBodies,
      instanceBodies,
      ...(passSources ? { instanceSources: instanceEvaluationSources(doc) } : {}),
      fresh: true,
    },
    document: { read: () => doc, beginOpen: () => { begins++; }, replace: next => { doc = next; } },
    session: {
      get current() { return currentSession; },
      read: () => currentSession,
      set: next => { currentSession = next; },
      get askDiscard() { return askDiscard; },
      setAskDiscard: next => { askDiscard = next; },
    },
    history: {
      current: { ...stacks, ...status },
      setStacks: next => { stacks = next; },
      setStatus: (marker, dirty) => { status = { marker, dirty }; },
    },
    work: { busy: false, toolOpen: () => false, elsewhere: () => ({ chat: false, importing: false, projectOpening: false }) },
    ui: {
      notice: err => notices.push(err),
      entered: () => { entered++; },
      returned: owner => returned.push(owner),
      workspaceExit: { hasDraft: () => false, switchWhenReady: fn => fn() },
    },
  });

  return {
    actions,
    setDoc: (next: StudioDoc) => { doc = next; },
    state: () => ({ doc, session: currentSession, askDiscard, stacks, status, notices, entered, begins, returned }),
  };
}

const sortXY = (pts: readonly { at: [number, number] }[]) =>
  pts.map(p => p.at).sort((u, v) => (u[0] - v[0]) || (u[1] - v[1]));

test('#1399: moved sibling with pending placed reply refuses Edit In Place, never leaks old crossings, and allows entry once current', async () => {
  const box = rectanglePart(10, 10, 20);
  const basePlate = rectanglePart(2, 2, 2);
  const instA = inst('a', box, [10, 0, 0]);
  const instB30 = inst('b', box, [30, 0, 0]);
  const docBeforeMove: StudioDoc = { ...basePlate, instances: [instA, instB30] };
  const instB80: PartInstance = { ...instB30, position: [80, 0, 0] };
  const docAfterMove: StudioDoc = { ...basePlate, instances: [instA, instB80] };

  const own = await bodiesOf(docAfterMove);
  const aBodies = await bodiesOf(box);
  const bStaleEntry = await evaluatedEntry(docBeforeMove, instB30, 1);
  const bCurrentEntry = await evaluatedEntry(docAfterMove, instB80, 2);
  const movedSources = instanceEvaluationSources(docAfterMove);

  assert.equal(instanceEvaluationCurrent(bStaleEntry, instB80, movedSources.get('b')), false);
  assert.equal(instanceEvaluationCurrent(bCurrentEntry, instB80, movedSources.get('b')), true);
  assert.equal(inPlaceContextCurrent(docAfterMove, 'a', new Map([['b', bStaleEntry]]), movedSources), false);

  // 1) Action refuses entry with notice while placed reply for moved B is still pending (both with & without explicit instanceSources).
  for (const passSources of [true, false]) {
    const staleMap = new Map<string, PlacedContextEntry>([['b', bStaleEntry]]);
    const h = createHarness(docAfterMove, own, staleMap, saved, passSources);
    h.actions.startInPlace('a');
    const st = h.state();
    assert.equal(st.session, null, 'must not enter Edit In Place while visible sibling B is stale');
    assert.equal(st.doc, docAfterMove, 'assembly document remains active');
    assert.equal(st.entered, 0);
    assert.equal(st.begins, 0);
    assert.equal(st.notices.length, 1);
    assert.match(st.notices[0].title, /Can’t edit this part now/);
    assert.match(st.notices[0].hint, /Other visible parts have not finished computing/);
    assert.deepEqual(st.stacks, { undo: saved.undo, redo: saved.redo });
  }

  // 2) Defense-in-depth: direct inPlaceContext / beginInPlace also withholds stale PlacedBodyMap entries, never exposing X=20..30 crossings.
  const withheld = inPlaceContext(docAfterMove, 'a', own, new Map([['b', bStaleEntry]]), movedSources);
  assert.equal(withheld.length, own.length, 'stale B ghost must be withheld from direct context');
  const planeZ10 = { origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const withheldSnaps = modelSketchSnaps(null, [...aBodies, ...withheld], undefined, planeZ10, [...aBodies, ...withheld]);
  assert.ok(!withheldSnaps.crossings.some(c => c.at[0] === 20 || c.at[0] === 30), 'never expose stale X=20..30 crossings');

  // 3) All-current control: once B's placed result arrives at X=80, entry succeeds with A-local X=70..80 crossings and vertex snaps.
  const currentMap = new Map<string, PlacedContextEntry>([['b', bCurrentEntry]]);
  const hCurrent = createHarness(docAfterMove, own, currentMap);
  hCurrent.actions.startInPlace('a');
  const entered = hCurrent.state();
  assert.ok(entered.session, 'enters once every visible sibling is current');
  assert.equal(entered.notices.length, 0);
  assert.equal(entered.entered, 1);
  assert.equal(entered.doc, box);

  const viewBodies = [...aBodies, ...entered.session.context];
  const snapsZ10 = modelSketchSnaps(null, viewBodies, undefined, planeZ10, viewBodies);
  // A itself has vertical edges at local (0,0), (0,10), (10,0), (10,10); B at X=80 has local (70,0), (70,10), (80,0), (80,10).
  const bCrossings = sortXY(snapsZ10.crossings).filter(([x]) => x >= 69);
  assert.deepEqual(bCrossings, [[70, 0], [70, 10], [80, 0], [80, 10]], 'current placed result supplies A-local X=70..80 crossings');
  const planeZ0 = { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const snapsZ0 = modelSketchSnaps(null, viewBodies, undefined, planeZ0, viewBodies);
  assert.ok(snapsZ0.points.some(p => p.kind === 'end' && p.at[0] === 70 && p.at[1] === 0), 'all-current control retains vertex snaps');
  assert.ok(snapsZ0.points.some(p => p.kind === 'mid' && p.at[0] === 75 && p.at[1] === 0), 'all-current control retains midpoint snaps');
});

test('#1399: changed sibling definition (and parent-context change) refuses stale context until replaced', async () => {
  const box = rectanglePart(10, 10, 20);
  const widerBox = rectanglePart(25, 10, 20);
  const instA = inst('a', box, [10, 0, 0]);
  const instBOrig = inst('b', box, [30, 0, 0], [0, 0, 0], 'part-b');
  const docOrig: StudioDoc = { ...rectanglePart(2, 2, 2), instances: [instA, instBOrig] };
  const instBRevised: PartInstance = { ...instBOrig, doc: widerBox, part: { id: 'part-b', rev: 'B' } };
  const docRevised: StudioDoc = { ...docOrig, instances: [instA, instBRevised] };

  const own = await bodiesOf(docRevised);
  const aBodies = await bodiesOf(box);
  const oldBEntry = await evaluatedEntry(docOrig, instBOrig, 1);
  const newBEntry = await evaluatedEntry(docRevised, instBRevised, 2);

  // Stale definition entry -> refused.
  const hStale = createHarness(docRevised, own, new Map([['b', oldBEntry]]));
  hStale.actions.startInPlace('a');
  assert.equal(hStale.state().session, null);
  assert.equal(hStale.state().notices.length, 1);

  // Also test parent-row/frame change where instB object identity didn't change, only sourceKey changed.
  const sectionRow = (width: number) => ({ id: 'R', source: 'Test section', section: { kind: 'rect-tube' as const, width, height: 10, wall: 2, outerRadius: 0 } });
  const frameB: PartInstance = {
    id: 'b',
    name: 'b',
    doc: {
      format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 1,
      nodes: [
        { kind: 'frame-member', section: { kind: 'library', id: 'R' }, start: [0, 0, 0], end: [20, 0, 0] } as unknown as StudioDoc['nodes'][number],
      ],
      outputs: { b1: { node: 0, side: 'solid' } },
    },
    position: [30, 0, 0],
    rotation: [0, 0, 0],
  };
  const shopParent10: StudioDoc = { ...rectanglePart(2, 2, 2), frames: { version: 1, sections: [sectionRow(10)] }, instances: [instA, frameB] } as unknown as StudioDoc;
  const shopParent25: StudioDoc = { ...rectanglePart(2, 2, 2), frames: { version: 1, sections: [sectionRow(25)] }, instances: [instA, frameB] } as unknown as StudioDoc;
  const shopOldEntry = await evaluatedEntry(shopParent10, frameB, 10);
  const shopNewEntry = await evaluatedEntry(shopParent25, frameB, 11);
  assert.equal(inPlaceContextCurrent(shopParent10, 'a', new Map([['b', shopOldEntry]])), true);
  assert.equal(inPlaceContextCurrent(shopParent25, 'a', new Map([['b', shopOldEntry]])), false, 'same inst identity cannot pass when parent frame sourceKey changed');
  const hParentStale = createHarness(shopParent25, own, new Map([['b', shopOldEntry]]));
  hParentStale.actions.startInPlace('a');
  assert.equal(hParentStale.state().session, null);
  assert.equal(hParentStale.state().notices.length, 1);
  const hParentCurrent = createHarness(shopParent25, own, new Map([['b', shopNewEntry]]));
  hParentCurrent.actions.startInPlace('a');
  assert.ok(hParentCurrent.state().session, 'enters once parent-context frame evaluation catches up');

  const hCurrent = createHarness(docRevised, own, new Map([['b', newBEntry]]));
  hCurrent.actions.startInPlace('a');
  const entered = hCurrent.state();
  assert.ok(entered.session, 'enters once revised B placed result arrives');
  const planeZ10 = { origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const viewBodies = [...aBodies, ...entered.session.context];
  const snaps = modelSketchSnaps(null, viewBodies, undefined, planeZ10, viewBodies);
  assert.deepEqual(sortXY(snaps.crossings).filter(([x]) => x >= 19), [[20, 0], [20, 10], [45, 0], [45, 10]]);
});

test('#1399: hidden-only pending or missing siblings and stale owner entry do not block entry; Finish/Cancel history unchanged', async () => {
  const box = rectanglePart(10, 10, 20);
  const taller = rectanglePart(10, 10, 35);
  const basePlate = rectanglePart(2, 2, 2);
  const instA0 = inst('a', box, [0, 0, 0]);
  const instA10 = inst('a', box, [10, 0, 0]);
  const instB80 = inst('b', box, [80, 0, 0]);
  const instC30: PartInstance = { ...inst('c', box, [30, 0, 0]), hidden: true };
  const instC120: PartInstance = { ...instC30, position: [120, 0, 0], hidden: true };
  const instDMissingHidden: PartInstance = { ...inst('d', box, [160, 0, 0]), hidden: true };

  const prevDoc: StudioDoc = { ...basePlate, instances: [instA0, instB80, instC30] };
  const curDoc: StudioDoc = { ...basePlate, instances: [instA10, instB80, instC120, instDMissingHidden] };

  const own = await bodiesOf(curDoc);
  const aBodies = await bodiesOf(box);
  const aStale = await evaluatedEntry(prevDoc, instA0, 1);
  const bCurrent = await evaluatedEntry(curDoc, instB80, 2);
  const cStaleHidden = await evaluatedEntry(prevDoc, instC30, 3);
  // Owner 'a' stale + hidden 'c' stale + hidden 'd' missing, while visible 'b' is current -> must NOT block!
  const map = new Map<string, PlacedContextEntry>([['a', aStale], ['b', bCurrent], ['c', cStaleHidden]]);

  const h = createHarness(curDoc, own, map, saved);
  h.actions.startInPlace('a');
  const entered = h.state();
  assert.ok(entered.session, 'hidden-only pending/missing siblings and stale owner entry must not block');
  assert.equal(entered.notices.length, 0);
  assert.deepEqual(entered.stacks, { undo: [], redo: [] });

  // Only own + visible current B should be in context (not hidden C, not D, not A).
  assert.equal(entered.session.context.length, own.length + bCurrent.bodies.length);
  const planeZ10 = { origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const viewBodies = [...aBodies, ...entered.session.context];
  const snaps = modelSketchSnaps(null, viewBodies, undefined, planeZ10, viewBodies);
  assert.deepEqual(sortXY(snaps.crossings).filter(([x]) => x >= 15), [[70, 0], [70, 10], [80, 0], [80, 10]]);

  // Cancel after modifying doc asks for discard, and second Cancel restores assembly and original undo/redo/marker/dirty.
  h.setDoc(taller);
  h.actions.cancelInPlaceSession({} as never);
  assert.equal(h.state().askDiscard, true);
  assert.ok(h.state().session);
  h.actions.cancelInPlaceSession({} as never);
  const afterCancel = h.state();
  assert.equal(afterCancel.session, null);
  assert.equal(afterCancel.doc, curDoc);
  assert.deepEqual(afterCancel.stacks, { undo: saved.undo, redo: saved.redo });
  assert.deepEqual(afterCancel.status, { marker: saved.marker, dirty: saved.dirty });
  assert.deepEqual(afterCancel.returned, ['a']);

  // Re-enter, edit A to taller, Finish -> pushes curDoc onto undo with saved.marker, clears redo, marks dirty.
  h.actions.startInPlace('a');
  assert.ok(h.state().session);
  h.setDoc(taller);
  h.actions.finishInPlaceSession();
  const afterFinish = h.state();
  assert.equal(afterFinish.session, null);
  assert.equal(afterFinish.doc.instances![0].doc, taller);
  assert.equal(afterFinish.stacks.undo.length, saved.undo.length + 1);
  assert.equal(afterFinish.stacks.undo.at(-1)!.doc, curDoc);
  assert.equal(afterFinish.stacks.undo.at(-1)!.marker, saved.marker);
  assert.deepEqual(afterFinish.stacks.redo, []);
  assert.deepEqual(afterFinish.status, { marker: null, dirty: true });
  assert.deepEqual(afterFinish.returned, ['a', 'a']);
});

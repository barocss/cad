import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidElement, type ReactElement } from 'react';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import { dispatchTool, type ChatState } from '@barocss/cad-model/chat';
import { camPackage, type CamPackage, type SetupProgram } from '@barocss/cad-model/mfg';
import { CamPanel } from '../src/viewport/CamPanel';
import type { CamOptions } from '../src/viewport/camDisplay';
import { camNoMovesMessage, camOmissionsOf } from '../src/viewport/camOmissions';
import type { CamState } from '../src/viewport/camPreview';
import type { CamReply, CamRequest } from '../src/viewport/cam.worker';

type ElementProps = { children?: unknown; [key: string]: unknown };
type View = ReactElement<ElementProps>;

const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);
const cmd = (command: string, values: Record<string, unknown>, sel: Record<string, unknown> = {}): [string, Record<string, unknown>] => ['run_command', { command, values, ...sel }];

async function build(calls: [string, Record<string, unknown>][], initialDoc: StudioDoc = emptyDoc()): Promise<ChatState> {
  let initialBodies: BodyResult[] = [];
  if (initialDoc.nodes.length) {
    const ev = await evaluate(initialDoc);
    assert.ok(ev.ok, 'initial document failed to evaluate');
    initialBodies = ev.bodies;
  }
  let s = { doc: initialDoc, bodies: initialBodies, turnBase: initialDoc } as never as ChatState;
  for (const [tool, args] of calls) {
    const r = await dispatchTool(s, tool, args, evaluate);
    assert.ok(!r.isError, `${tool}: ${r.content}`);
    s = r.state;
  }
  return s;
}

function elements(node: unknown): View[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<ElementProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join('');
  if (isValidElement<ElementProps>(node)) return text(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

function byAttr(view: View, attr: string): View | undefined {
  return elements(view).find(el => attr in el.props);
}

function byRole(view: View, role: string): View[] {
  return elements(view).filter(el => el.props.role === role);
}

function byAriaLabel(view: View, label: string): View | undefined {
  return elements(view).find(el => el.props['aria-label'] === label);
}

function detailsElement(view: View): View {
  const el = elements(view).find(e => e.type === 'details');
  assert.ok(el, 'expected <details> element in CamPanel');
  return el;
}

async function runWorker(requests: CamRequest[]): Promise<CamReply[]> {
  const replies: CamReply[] = [];
  const prevSelf = (globalThis as Record<string, unknown>).self;
  (globalThis as Record<string, unknown>).self = {
    name: 'cam',
    postMessage(data: CamReply) {
      replies.push(data);
    },
  };
  try {
    const { handleMessage } = await import('../src/viewport/cam.worker');
    for (const req of requests) {
      handleMessage({ data: req } as MessageEvent<CamRequest>);
      const deadline = Date.now() + 10000;
      while (!replies.some(r => r.request === req.request)) {
        if (Date.now() > deadline) throw new Error(`cam.worker timed out on request ${req.request}`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  } finally {
    if (prevSelf === undefined) delete (globalThis as Record<string, unknown>).self;
    else (globalThis as Record<string, unknown>).self = prevSelf;
  }
  return replies;
}

function stateFromReply(reply: CamReply, setupIndex = 0): CamState {
  if (reply.error) {
    return {
      stage: 'error',
      display: null,
      package: reply.package,
      count: reply.package?.setups[setupIndex]?.moves.length,
      error: reply.error,
    };
  }
  return {
    stage: 'ready',
    display: reply.display ?? null,
    package: reply.package,
    count: reply.package?.setups[setupIndex]?.moves.length,
  };
}

function renderPanel(state: CamState, options: CamOptions, reason?: string): View {
  return CamPanel({ options, onOptions() {}, state, reason }) as View;
}

const withBlockStock = (doc: StudioDoc, size: [number, number, number], allowance?: number): StudioDoc => ({
  ...doc,
  process: 'cnc-milling',
  machining: {
    version: 1,
    ...(allowance !== undefined ? { allowance } : {}),
    stock: [{ id: 'B1', kind: 'block', size, source: 'test block stock' }],
  },
} as StudioDoc);

test('issue #49 partial refusal: cnc8-pocket + Ø4 through-hole + Ø6 tool shows skipped hole1/CAM_TOOL_TOO_LARGE at start, End, and Details; Ø4 recovers to 203 moves without mutating doc', async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/cnc8-pocket.bcad'), 'utf8')) as StudioDoc;
  const built = await build([cmd('hole', { d: 4, x: 22, y: 20 }, { faces: ['n1.top'] })], fixture);
  const snapshotBefore = JSON.stringify(built.doc);

  const [rStart, rEnd, rRecoveredStart, rRecoveredEnd] = await runWorker([
    { request: 101, sourceKey: 101, source: { doc: built.doc, bodies: built.bodies }, setup: 0, progress: 0, cellPitch: 1 },
    { request: 102, sourceKey: 101, setup: 0, progress: 999, cellPitch: 1 },
    { request: 103, sourceKey: 101, setup: 0, progress: 0, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } },
    { request: 104, sourceKey: 101, setup: 0, progress: 999, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } },
  ]);

  // 1. Partial refusal at Start (Move 1/90) and End (Move 90/90) with default Ø6 tool.
  assert.equal(rStart.error, undefined);
  assert.equal(rEnd.error, undefined);
  assert.equal(rStart.package?.setups[0]?.moves.length, 90);
  assert.equal(rEnd.display?.progress, 90);
  assert.equal(rEnd.package?.refusals?.length, 1);
  assert.deepEqual(rEnd.package?.refusals?.[0], {
    feature: 'hole1',
    setup: '+Z',
    code: 'CAM_TOOL_TOO_LARGE',
    message: 'Ø4 hole is narrower than the Ø6 tool: a plunge would overcut it',
  });

  for (const [label, reply, progress, expectedMove] of [
    ['start', rStart, 0, 'Move 1 of 90'],
    ['end', rEnd, 90, 'Move 90 of 90'],
  ] as const) {
    const view = renderPanel(stateFromReply(reply), { setup: 0, progress, cellPitch: 1 });
    const statusText = text(byRole(view, 'status')[0]);
    assert.match(statusText, new RegExp(expectedMove), `${label} move count`);
    assert.match(statusText, /1 skipped in \+Z/, `${label} status mentions skipped count & setup`);

    const omissionsBox = byAttr(view, 'data-cam-omissions');
    assert.ok(omissionsBox, `${label} renders visible omissions box outside Details`);
    const omissionsText = text(omissionsBox);
    assert.match(omissionsText, /1 operation skipped in \+Z/);
    assert.match(omissionsText, /hole1 \(\+Z\) · CAM_TOOL_TOO_LARGE/);
    assert.match(omissionsText, /Ø4 hole is narrower than the Ø6 tool/);

    // Overcut line clarifies scope (computed paths) separately from skipped operations.
    const fullText = text(view);
    assert.match(fullText, /No overcut on computed paths \(skipped operations not machined; to the field's resolution\)/);
    assert.match(fullText, /NOT FOR PRODUCTION/);

    // Details also lists refused operation explicitly.
    const details = detailsElement(view);
    const refusalsDetail = byAttr(details, 'data-cam-refusals-detail');
    assert.ok(refusalsDetail, `${label} Details includes refused operations`);
    assert.match(text(refusalsDetail), /Refused operations \(1\)/);
    assert.match(text(refusalsDetail), /hole1 \(\+Z\) · CAM_TOOL_TOO_LARGE/);
    assert.match(text(details), /One setup at a time from the whole stock/);
  }

  // 2. Recovery with Set tool → Ø4 clears all refusals and updates +Z to 203 moves.
  assert.equal(rRecoveredStart.error, undefined);
  assert.equal(rRecoveredStart.package?.setups[0]?.moves.length, 203);
  assert.equal(rRecoveredStart.package?.refusals, undefined);

  const recoveredView = renderPanel(stateFromReply(rRecoveredStart), { setup: 0, progress: 0, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } });
  const recoveredStatus = text(byRole(recoveredView, 'status')[0]);
  assert.match(recoveredStatus, /Move 1 of 203/);
  assert.doesNotMatch(recoveredStatus, /skipped/i);
  assert.equal(byAttr(recoveredView, 'data-cam-omissions'), undefined);
  assert.equal(byAttr(detailsElement(recoveredView), 'data-cam-refusals-detail'), undefined);
  assert.match(text(recoveredView), /No overcut on computed paths \(to the field's resolution\)/);

  // At End with the 12 mm default flute on a 20 mm through-hole, heightfield surfaces CAM_BURIED while keeping refusals cleared.
  assert.match(rRecoveredEnd.error ?? '', /CAM_BURIED/);
  assert.equal(rRecoveredEnd.package?.refusals, undefined);
  const buriedView = renderPanel(stateFromReply(rRecoveredEnd), { setup: 0, progress: 203, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } });
  assert.match(text(byRole(buriedView, 'status')[0]), /CAM_BURIED/);
  assert.equal(byAttr(buriedView, 'data-cam-omissions'), undefined);

  // Document is never mutated by CNC preview operations.
  assert.equal(JSON.stringify(built.doc), snapshotBefore);
});

test('issue #49 0-moves all-refused vs no-features & Ø6 → Ø4 → Ø6 recovery cycle', async () => {
  // Part A: 40×40×12 block with NO holes (zero machinable features) + matching 40×40×12 stock (allowance 0).
  const plainBuilt = await build([cmd('box', { w: 40, d: 40, h: 12, x: 0, y: 0, z: 0 })]);
  const plainDoc = withBlockStock(plainBuilt.doc, [40, 40, 12], 0);

  // Part B: 40×40×12 block + Ø4 through-hole at [20, 20, 12] + matching 40×40×12 stock.
  const holeBuilt = await build([cmd('hole', { d: 4, x: 20, y: 20 }, { faces: ['n1.top'] })], plainDoc);
  const holeDoc = holeBuilt.doc;
  const holeSnapshot = JSON.stringify(holeDoc);

  const [rPlain, rRefused, rDia4, rBackDia6] = await runWorker([
    { request: 201, sourceKey: 201, source: { doc: plainDoc, bodies: plainBuilt.bodies }, setup: 0, progress: 0, cellPitch: 1 },
    { request: 202, sourceKey: 202, source: { doc: holeDoc, bodies: holeBuilt.bodies }, setup: 0, progress: 0, cellPitch: 1 },
    { request: 203, sourceKey: 202, setup: 0, progress: 3, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } },
    { request: 204, sourceKey: 202, setup: 0, progress: 3, cellPitch: 1, tool: { kind: 'flat', diameter: 6 } },
  ]);

  // 1. Plain block: clearly distinguished as "No machinable CNC features found for this part."
  assert.equal(rPlain.error, 'No machinable CNC features found for this part.');
  assert.equal(rPlain.package?.refusals, undefined);
  const plainView = renderPanel(stateFromReply(rPlain), { setup: 0, progress: 0, cellPitch: 1 });
  assert.equal(text(byRole(plainView, 'status')[0]), 'No machinable CNC features found for this part.');
  assert.equal(byAttr(plainView, 'data-cam-omissions'), undefined);
  assert.equal(byAttr(detailsElement(plainView), 'data-cam-refusals-detail'), undefined);
  assert.equal(byAriaLabel(plainView, 'CNC progress')?.props.disabled, true);
  assert.equal(byAriaLabel(plainView, 'CNC progress to the end')?.props.disabled, true);

  // 2. Hole block with Ø6: 0 moves because hole1 was refused by tool diameter; reason visible in summary & Details.
  assert.equal(rRefused.error, 'No CNC moves: 1 operation refused by the Ø6 tool. Use Set tool for a smaller tool.');
  assert.equal(rRefused.package?.setups.length, 0);
  assert.equal(rRefused.package?.refusals?.length, 1);

  for (const [label, reply, opts] of [
    ['initial Ø6', rRefused, { setup: 0, progress: 0, cellPitch: 1 } as CamOptions],
    ['reverted Ø6', rBackDia6, { setup: 0, progress: 3, cellPitch: 1, tool: { kind: 'flat', diameter: 6 } } as CamOptions],
  ] as const) {
    const view = renderPanel(stateFromReply(reply), opts);
    assert.equal(
      text(byRole(view, 'status')[0]),
      'No CNC moves: 1 operation refused by the Ø6 tool. Use Set tool for a smaller tool.',
      `${label} status`,
    );
    const omissionsBox = byAttr(view, 'data-cam-omissions');
    assert.ok(omissionsBox, `${label} renders visible refusal reason`);
    assert.match(text(omissionsBox), /1 operation refused/);
    assert.match(text(omissionsBox), /hole1 \(\+Z\) · CAM_TOOL_TOO_LARGE: Ø4 hole is narrower than the Ø6 tool/);
    const detail = byAttr(detailsElement(view), 'data-cam-refusals-detail');
    assert.ok(detail, `${label} Details lists refused operation`);
    assert.match(text(detail), /hole1 \(\+Z\) · CAM_TOOL_TOO_LARGE/);
    // Progress & End stay locked, while Set tool stays usable to recover.
    assert.equal(byAriaLabel(view, 'CNC progress')?.props.disabled, true);
    assert.equal(byAriaLabel(view, 'CNC progress to the end')?.props.disabled, true);
    assert.notEqual(byAriaLabel(view, 'Set the CNC tool')?.props.disabled, true);
  }

  // 3. Set tool → Ø4: 3 moves (rapid, plunge, retract), End reaches 3/3, refusals cleared.
  assert.equal(rDia4.error, undefined);
  assert.equal(rDia4.package?.setups[0]?.moves.length, 3);
  assert.equal(rDia4.display?.progress, 3);
  assert.equal(rDia4.package?.refusals, undefined);

  const dia4View = renderPanel(stateFromReply(rDia4), { setup: 0, progress: 3, cellPitch: 1, tool: { kind: 'flat', diameter: 4 } });
  assert.equal(text(byRole(dia4View, 'status')[0]), 'Move 3 of 3 · retract');
  assert.equal(byAttr(dia4View, 'data-cam-omissions'), undefined);
  assert.equal(byAttr(detailsElement(dia4View), 'data-cam-refusals-detail'), undefined);
  assert.equal(byAriaLabel(dia4View, 'CNC progress')?.props.disabled, false);
  assert.equal(byAriaLabel(dia4View, 'CNC progress to the end')?.props.disabled, false);

  // Document is never mutated.
  assert.equal(JSON.stringify(holeDoc), holeSnapshot);
});

test('setup switching updates active-setup refusal summary, caps >3 inline items, surfaces skipped features, and suppresses stale omissions when reason is set', () => {
  const mkSetup = (setup: string, notes?: string[]): SetupProgram => ({
    setup,
    frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    axis: [0, 0, 1],
    safeZ: { value: 25, basis: 'estimate' },
    entry: { rampAngle: 3, basis: 'estimate', rule: '' },
    moves: [{ kind: 'rapid', a: [0, 0, 25], b: [10, 10, 25] }],
    passes: [],
    ...(notes ? { notes } : {}),
  });
  const plusZ = mkSetup('+Z', ['hole1: [CAM_TOOL_TOO_LARGE] Ø4 hole is narrower than the Ø6 tool: a plunge would overcut it']);
  const minusZ = mkSetup('−Z', ['hole5: drilled in the +Z setup, not again here']);
  const pkg: CamPackage = {
    banner: 'NOT FOR PRODUCTION',
    notForProduction: true,
    version: 'cam-package-v1',
    tool: { kind: 'flat', diameter: 6, cornerRadius: 0, fluteLength: 18, shankDiameter: 6, basis: { diameter: 'estimate', shape: 'estimate' } },
    stepover: 2.4,
    stepdown: 3,
    basis: 'estimates',
    stock: { kind: 'box', min: [0, 0, 0], max: [40, 40, 12] },
    setups: [plusZ, minusZ],
    skipped: [{ feature: 'slot1', why: 'a slot is open on a side: not previewed' }],
    refusals: [
      { feature: 'hole1', setup: '+Z', code: 'CAM_TOOL_TOO_LARGE', message: 'Ø4 hole is narrower than the Ø6 tool: a plunge would overcut it' },
      { feature: 'hole2', setup: '+Z', code: 'CAM_TOOL_TOO_LARGE', message: 'Ø3 hole is narrower than the Ø6 tool: a plunge would overcut it' },
      { feature: 'hole3', setup: '+Z', code: 'CAM_TOOL_TOO_LARGE', message: 'Ø3 hole is narrower than the Ø6 tool: a plunge would overcut it' },
      { feature: 'hole4', setup: '+Z', code: 'CAM_TOOL_TOO_LARGE', message: 'Ø2 hole is narrower than the Ø6 tool: a plunge would overcut it' },
    ],
  };

  // On +Z setup: all 4 +Z refusals are active, capped at 3 inline + "+1 more in Details", and all 4 appear in Details.
  const plusZState: CamState = { stage: 'pending', display: null, package: pkg, count: 1 };
  const plusZView = renderPanel(plusZState, { setup: 0, progress: 0, cellPitch: 1 });
  const plusZOmissions = text(byAttr(plusZView, 'data-cam-omissions'));
  assert.match(plusZOmissions, /4 operations skipped in \+Z/);
  assert.match(plusZOmissions, /\+1 more in Details/);
  assert.match(plusZOmissions, /1 feature not machined/);
  assert.match(plusZOmissions, /slot1: a slot is open on a side: not previewed/);
  const plusZDetail = text(byAttr(detailsElement(plusZView), 'data-cam-refusals-detail'));
  assert.match(plusZDetail, /Refused operations \(4\)/);
  assert.match(plusZDetail, /hole4 \(\+Z\) · CAM_TOOL_TOO_LARGE/);

  // Switch to −Z setup: +Z refusals disappear from the active setup alert, while non-refusal setup note appears in Details.
  const minusZView = renderPanel(plusZState, { setup: 1, progress: 0, cellPitch: 1 });
  const minusZOmissions = text(byAttr(minusZView, 'data-cam-omissions'));
  assert.doesNotMatch(minusZOmissions, /CAM_TOOL_TOO_LARGE/);
  assert.match(minusZOmissions, /slot1: a slot is open on a side: not previewed/);
  const minusZNotes = text(byAttr(detailsElement(minusZView), 'data-cam-notes-detail'));
  assert.match(minusZNotes, /hole5: drilled in the \+Z setup, not again here/);

  // Duplicate [CAM_TOOL_TOO_LARGE] setup.notes are deduplicated from setupNotes.
  assert.deepEqual(camOmissionsOf(pkg, plusZ).setupNotes, []);

  // camNoMovesMessage distinguishes skipped-only vs refusal+skipped.
  assert.equal(
    camNoMovesMessage({ ...pkg, setups: [], refusals: undefined }),
    'No CNC moves: 1 feature not machined in this preview.',
  );
  assert.equal(
    camNoMovesMessage({ ...pkg, setups: [] }),
    'No CNC moves: 4 operations refused by the Ø6 tool and 1 feature not machined. Use Set tool for a smaller tool.',
  );

  // When an external `reason` blocks CNC preview, stale package omissions are suppressed.
  const blockedView = renderPanel(plusZState, { setup: 0, progress: 0, cellPitch: 1 }, 'Close Section view to preview CNC removal.');
  assert.equal(text(byRole(blockedView, 'status')[0]), 'Close Section view to preview CNC removal.');
  assert.equal(byAttr(blockedView, 'data-cam-omissions'), undefined);

  // Sanity check: camPackage helper signature still accepts BodyResult[] directly.
  assert.equal(typeof camPackage, 'function');
  const emptyBodies: BodyResult[] = [];
  assert.equal(camPackage(emptyDoc(), emptyBodies).setups.length, 0);
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluatePart } from '@barocss/cad-model/engine/evaluate';
import type { SketchPlane } from '@barocss/cad-model/sketch/plane';
import { runServerTurn } from '../src/chat/client';
import {
  STUDIO_CONTEXT_LIMITS,
  buildStudioTurnContext,
  cameraEyeFromRenderCamera,
  checkStudioTurnContext,
  formatStudioContextPrompt,
  studioChatModeGuidance,
  studioContextRequiresProposalOnly,
  studioWorkspaceMode,
  type StudioTurnContextInput,
} from '../src/chat/studioTurnContext';
import {
  VIEWPORT_SNAPSHOT_MAX_BASE64,
  captureViewportSnapshot,
  checkViewportSnapshot,
  pngDimensions,
  viewportSnapshotDataUrl,
  type ViewportSnapshot,
} from '../src/chat/viewportSnapshot';
import { stateFileStore } from '../server/cadMcp';
import { createChatServer } from '../server/chatServer';
import { axisSection } from '../src/viewport/sectionView';

const STUDIO = { origin: 'http://127.0.0.1:52020' };
const JSON_POST = { ...STUDIO, 'content-type': 'application/json' };
const XY: SketchPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
const scratch = () => mkdtempSync(join(tmpdir(), 'cad-studio-ctx-test-'));

/** Minimal valid PNG header + IHDR bytes with configurable width/height for headless tests. */
function makePngBytes(width: number, height: number, extraBytes = 0): Uint8Array {
  const bytes = new Uint8Array(33 + extraBytes);
  // PNG signature
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length (13) + type "IHDR"
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 6; // RGBA
  return bytes;
}

function makePngBlob(width: number, height: number, extraBytes = 0): Blob {
  const bytes = makePngBytes(width, height, extraBytes);
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: 'image/png' });
}

function fakeClaude() {
  const spawned: { args: string[]; stdin: string; env: NodeJS.ProcessEnv; stateFile?: string }[] = [];
  const spawn = (_command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdin?: boolean }) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    if (args[0] === '--version') {
      setImmediate(() => { child.stdout.end('2.1.283 (Claude Code)\n'); child.emit('close', 0); });
      return child;
    }
    const mcpIdx = args.indexOf('--mcp-config');
    const mcp = mcpIdx >= 0 ? JSON.parse(args[mcpIdx + 1]).mcpServers.cad : undefined;
    const stateFile = mcp?.env?.CAD_CHAT_STATE as string | undefined;
    const record = { args, stdin: '', env: mcp?.env ?? {}, stateFile };
    spawned.push(record);
    child.stdin = new PassThrough();
    child.stdin.on('data', (chunk: Buffer) => { record.stdin += chunk.toString('utf8'); });
    child.stdin.on('end', () => {
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: 'sid-1' }) + '\n');
        child.stdout.end();
        child.emit('close', 0);
      });
    });
    return child;
  };
  return { spawn, spawned };
}

async function serve(handler: ReturnType<typeof createChatServer>) {
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/api/chat`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

function baseInput(doc: StudioDoc, overrides: Partial<StudioTurnContextInput> = {}): StudioTurnContextInput {
  return {
    doc,
    bodies: [],
    fresh: true,
    busy: false,
    sketch: null,
    drawing: false,
    rendering: false,
    camera: { target: [10, 20, 30], distance: 100, yaw: 0, pitch: 0, fovY: 0.5585, ortho: false },
    backend: 'webgpu',
    displayMode: 'shaded-edges',
    section: null,
    selection: { faces: [], edges: [], bodies: [] },
    instanceSelection: [],
    directSelection: [],
    workerFailure: null,
    activeCommand: null,
    editNode: null,
    ...overrides,
  };
}

test('buildStudioTurnContext serializes camera, section, full selection, diagnostics, and active editor state', async () => {
  const baseDoc = rectanglePart(64, 32, 8);
  const doc: StudioDoc = {
    ...withNode(baseDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [16, 16], radius: 4 }),
    instances: [{ id: 'p1', name: 'Pin', doc: emptyDoc(), position: [0, 0, 0], rotation: [0, 0, 0] }],
    direct: { sources: {}, objects: [{ id: 'd1', name: 'GuideCurve', kind: 'curve' } as any] },
  };
  const evalRes = await evaluatePart(doc, 1);
  assert.equal(evalRes.ok, true);
  const bodies = evalRes.ok ? evalRes.bodies : [];

  const ctx = buildStudioTurnContext(baseInput(doc, {
    bodies,
    section: axisSection({ axis: 'z', at: 4.123456, keep: 'negative' }),
    sectionExact: true,
    excludedSectionInstances: ['p1'],
    selection: {
      faces: [{ body: 0, face: 0 }],
      edges: [{ body: 0, edge: 0 }],
      vertices: [{ body: 0, at: [1.23456, 2.34567, 3.45678] }],
      bodies: [0],
      sketches: [0],
    },
    instanceSelection: ['p1'],
    directSelection: ['d1'],
    workerFailure: { title: 'Worker restarted', hint: 'Retry evaluation', detail: 'OOM', code: 'WORKER_OOM' },
    evaluationResult: { ok: false, revision: 2, wallTime: 0.1, error: { title: 'Fillet too large', hint: 'Reduce radius', detail: 'RADIUS_EXCEEDS_FACE', code: 'RADIUS_EXCEEDS_FACE', feature: 'n2' } },
    assemblyProblems: [{ mate: 'm1', reason: 'Conflicts with m0' }],
    referenceProblems: [{ index: 0, where: 'Fillet 1', node: 2, name: 'n1.edge0', candidates: ['n1.edge1'] }],
    editNode: 2,
    activeCommand: {
      cmd: { id: 'fillet', label: 'Fillet', icon: 'cad-fillet', group: 'modify', available: () => ({ ok: true }) },
      values: { radius: 2.5, note: 'edge round', hugeFontBlob: 'x'.repeat(600) },
      preview: 'error',
      error: { title: 'Radius exceeds face', hint: 'Use R <= 2 mm', detail: 'bad radius', code: 'RADIUS' },
      ctx: { doc, bodies, selection: { faces: [], edges: [], bodies: [] } },
    },
    inPlace: true,
    marker: 2,
  }));

  assert.equal(checkStudioTurnContext(ctx), null);
  assert.equal(ctx.version, 1);
  assert.equal(ctx.mode, 'model');
  assert.deepEqual(ctx.camera?.eye, cameraEyeFromRenderCamera({ target: [10, 20, 30], distance: 100, yaw: 0, pitch: 0 }));
  assert.equal(ctx.camera?.projection, 'perspective');
  assert.equal(ctx.camera?.backend, 'webgpu');
  assert.equal(ctx.camera?.displayMode, 'shaded-edges');

  assert.equal(ctx.section?.mode, 'plane');
  assert.equal(ctx.section?.exact, true);
  assert.deepEqual(ctx.section?.planes[0], { normal: [0, 0, -1], offset: -4.123, axis: 'z' });
  assert.deepEqual(ctx.section?.excludedInstances, ['p1']);

  assert.equal(ctx.selection.faces.length, 1);
  assert.equal(ctx.selection.edges.length, 1);
  assert.deepEqual(ctx.selection.vertices, [{ body: bodies[0].key, at: [1.235, 2.346, 3.457] }]);
  assert.deepEqual(ctx.selection.bodies, [bodies[0].key]);
  assert.deepEqual(ctx.selection.instances, ['p1 (Pin)']);
  assert.deepEqual(ctx.selection.direct, ['d1 (GuideCurve)']);
  assert.deepEqual(ctx.selection.sketches, [0]);

  assert.ok(ctx.diagnostics);
  assert.deepEqual(ctx.diagnostics.items.map(d => d.source), ['worker', 'evaluation', 'command', 'reference', 'assembly']);

  assert.equal(ctx.editor?.editNode?.index, 2);
  assert.equal(ctx.editor?.editNode?.kind, 'hole');
  assert.equal(ctx.editor?.activeCommand?.id, 'fillet');
  assert.deepEqual(ctx.editor?.activeCommand?.values, { radius: 2.5, note: 'edge round' });
  assert.equal(ctx.editor?.inPlace, true);
  assert.equal(ctx.editor?.marker, 2);

  const prompt = formatStudioContextPrompt(ctx);
  assert.match(prompt, /\[Studio context\]/);
  assert.match(prompt, /propose-only while Fillet HUD is open/);
  assert.match(prompt, /Camera: perspective/);
  assert.match(prompt, /Section: plane \(exact\)/);
  assert.match(prompt, /vertices: /);
  assert.match(prompt, /instances: p1 \(Pin\)/);
  assert.match(prompt, /direct: d1 \(GuideCurve\)/);
  assert.match(prompt, /Fillet too large/);
  assert.match(prompt, /editing node #2 \(hole/);
});

test('buildStudioTurnContext enforces selection, section, diagnostic, and total serialized byte bounds', () => {
  const doc = emptyDoc();
  const manyInstances = Array.from({ length: 40 }, (_, i) => `inst_${i}`);
  const manyDirect = Array.from({ length: 40 }, (_, i) => `direct_${i}`);
  const manyVertices = Array.from({ length: 40 }, (_, i) => ({ body: 0, at: [i, i + 1, i + 2] as [number, number, number] }));
  const manyProblems = Array.from({ length: 30 }, (_, i) => ({ mate: `m${i}`, reason: 'R'.repeat(400) }));

  const ctx = buildStudioTurnContext(baseInput(doc, {
    selection: { faces: [], edges: [], bodies: [], vertices: manyVertices },
    instanceSelection: manyInstances,
    directSelection: manyDirect,
    assemblyProblems: manyProblems,
    section: {
      mode: 'box',
      planes: Array.from({ length: 10 }, (_, i) => ({ normal: [1, 0, 0] as [number, number, number], offset: i })),
    },
  }));

  assert.equal(checkStudioTurnContext(ctx), null);
  assert.equal(ctx.selection.instances.length, STUDIO_CONTEXT_LIMITS.maxSelectionItems);
  assert.equal(ctx.selection.direct.length, STUDIO_CONTEXT_LIMITS.maxSelectionItems);
  assert.equal(ctx.selection.vertices.length, STUDIO_CONTEXT_LIMITS.maxSelectionItems);
  assert.equal(ctx.selection.truncated, true);
  assert.equal(ctx.section?.planes.length, STUDIO_CONTEXT_LIMITS.maxSectionPlanes);
  assert.equal(ctx.diagnostics?.items.length, STUDIO_CONTEXT_LIMITS.maxDiagnostics);
  assert.equal(ctx.diagnostics?.truncated, true);
  for (const item of ctx.diagnostics!.items) {
    assert.ok(item.title.length <= STUDIO_CONTEXT_LIMITS.maxDiagnosticText);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(ctx)).byteLength;
  assert.ok(bytes <= STUDIO_CONTEXT_LIMITS.maxSerializedBytes, `serialized size ${bytes} exceeded cap`);

  // Server validator rejects invalid/oversized context shapes.
  assert.match(checkStudioTurnContext({ version: 2, mode: 'model', selection: ctx.selection })!, /version/);
  assert.match(checkStudioTurnContext({ ...ctx, mode: 'invalid' })!, /mode/);
  assert.match(checkStudioTurnContext({ ...ctx, camera: { ...ctx.camera!, distance: Number.NaN } })!, /distance/);
  assert.match(checkStudioTurnContext({ ...ctx, selection: { ...ctx.selection, faces: Array.from({ length: 30 }, (_, i) => `f${i}`) } })!, /selection\.faces/);
});

test('captureViewportSnapshot handles bounded PNG capture and graceful headless/unavailable fallbacks', async () => {
  const png = makePngBytes(640, 480);
  assert.deepEqual(pngDimensions(png), { width: 640, height: 480 });
  assert.equal(pngDimensions(new Uint8Array([1, 2, 3])), null);

  // Valid PNG capture
  const ok = await captureViewportSnapshot({
    backend: 'webgpu',
    getCamera: () => ({ target: [0, 0, 0], distance: 50, yaw: 0.5, pitch: 0.4, fovY: 0.55, ortho: true }),
    capture: async () => makePngBlob(640, 480),
  }, { mode: 'render', displayMode: 'shaded' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.snapshot.media_type, 'image/png');
    assert.equal(ok.snapshot.width, 640);
    assert.equal(ok.snapshot.height, 480);
    assert.equal(ok.snapshot.mode, 'render');
    assert.equal(ok.snapshot.camera?.projection, 'orthographic');
    assert.equal(checkViewportSnapshot(ok.snapshot), null);
    assert.match(viewportSnapshotDataUrl(ok.snapshot), /^data:image\/png;base64,/);
  }

  // Graceful fallbacks (never throws)
  assert.equal((await captureViewportSnapshot(null)).ok, false);
  assert.equal((await captureViewportSnapshot({ capture: async () => null })).ok, false);
  assert.equal((await captureViewportSnapshot({ capture: async () => { throw new Error('WebGPU device lost'); } })).ok, false);
  assert.equal((await captureViewportSnapshot({ capture: async () => new Blob(['not a png'], { type: 'text/plain' }) })).ok, false);
  assert.equal((await captureViewportSnapshot({ capture: async () => makePngBlob(4096, 2160) })).ok, false);
  assert.equal((await captureViewportSnapshot({ capture: async () => makePngBlob(100, 100, 3000) }, { maxBase64: 1024 })).ok, false);

  // Validator rejects bad payloads
  assert.match(checkViewportSnapshot({ media_type: 'image/jpeg', data: 'QUJD', width: 10, height: 10 })!, /PNG/);
  assert.match(checkViewportSnapshot({ media_type: 'image/png', data: 'data:image/png;base64,QUJD', width: 10, height: 10 })!, /no data: prefix/);
  assert.match(checkViewportSnapshot({ media_type: 'image/png', data: 'A'.repeat(VIEWPORT_SNAPSHOT_MAX_BASE64 + 4), width: 10, height: 10 })!, /too large/);
  assert.match(checkViewportSnapshot({ media_type: 'image/png', data: 'QUJD', width: 0, height: 10 })!, /dimensions/);
});

test('mode-aware guidance keeps sketch, drawing, render, and open command HUD non-blocking with appropriate permissions', () => {
  assert.equal(studioWorkspaceMode({ sketch: null, drawing: false, rendering: false }), 'model');
  assert.equal(studioWorkspaceMode({ sketch: { plane: XY, tool: 'rectangle', shape: null }, drawing: false, rendering: false }), 'sketch');
  assert.equal(studioWorkspaceMode({ sketch: null, drawing: true, rendering: false }), 'drawing');
  assert.equal(studioWorkspaceMode({ sketch: null, drawing: false, rendering: true }), 'render');

  const modelIdle = studioChatModeGuidance('model', null);
  assert.equal(modelIdle.permissions, 'full');
  assert.equal(modelIdle.banner, null);

  const sketchMode = studioChatModeGuidance('sketch', null);
  assert.equal(sketchMode.permissions, 'propose-only');
  assert.match(sketchMode.banner!, /Sketch mode/);

  const hudOpen = studioChatModeGuidance('model', 'Fillet');
  assert.equal(hudOpen.permissions, 'propose-only');
  assert.match(hudOpen.banner!, /Fillet HUD open/);

  const drawingMode = studioChatModeGuidance('drawing', null);
  assert.equal(drawingMode.permissions, 'full');
  assert.match(drawingMode.banner!, /Drawing mode/);

  const renderMode = studioChatModeGuidance('render', null);
  assert.equal(renderMode.permissions, 'full');
  assert.match(renderMode.banner!, /Render mode/);

  const doc = emptyDoc();
  const sketchCtx = buildStudioTurnContext(baseInput(doc, {
    sketch: { plane: XY, tool: 'circle', shape: { kind: 'circle', c: [0, 0], r: 5 }, done: [] },
  }));
  assert.equal(sketchCtx.mode, 'sketch');
  assert.equal(sketchCtx.editor?.sketch?.tool, 'circle');
  assert.equal(studioContextRequiresProposalOnly(sketchCtx), true);

  const drawingCtx = buildStudioTurnContext(baseInput(doc, { drawing: true }));
  assert.equal(drawingCtx.mode, 'drawing');
  assert.equal(studioContextRequiresProposalOnly(drawingCtx), false);

  const renderCtx = buildStudioTurnContext(baseInput(doc, { rendering: true }));
  assert.equal(renderCtx.mode, 'render');
  assert.equal(studioContextRequiresProposalOnly(renderCtx), false);
});

test('chatServer injects StudioTurnContext and live viewport snapshot, and enforces L1 propose-only in sketch/HUD modes', async () => {
  const doc = rectanglePart(40, 20, 6);
  const fake = fakeClaude();
  const srv = await serve(createChatServer({ mcpScript: '/x/cadMcp.mjs', spawn: fake.spawn, workDir: scratch() }));
  const snapshot: ViewportSnapshot = {
    media_type: 'image/png',
    data: Buffer.from(makePngBytes(320, 240)).toString('base64'),
    width: 320,
    height: 240,
    mode: 'render',
  };
  const renderContext = buildStudioTurnContext(baseInput(doc, { rendering: true }));
  const sketchContext = buildStudioTurnContext(baseInput(doc, {
    sketch: { plane: XY, tool: 'rectangle', shape: null, done: [] },
  }));

  try {
    // 1. Render mode turn with studioContext + viewportSnapshot + user image preserves autonomy L3 and puts viewport snapshot first.
    const userImg = Buffer.from(makePngBytes(16, 16)).toString('base64');
    const res1 = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: JSON_POST,
      body: JSON.stringify({
        text: 'How does the lighting look?',
        doc,
        autonomy: 3,
        studioContext: renderContext,
        viewportSnapshot: snapshot,
        images: [{ media_type: 'image/png', data: userImg }],
      }),
    });
    assert.equal(res1.status, 200);
    await res1.text();

    const run1 = fake.spawned[0];
    assert.equal(run1.env.CAD_AUTONOMY, '3');
    const msg1 = JSON.parse(run1.stdin).message.content as any[];
    assert.deepEqual(msg1.map(b => b.type), ['image', 'image', 'text']);
    assert.equal(msg1[0].source.data, snapshot.data);
    assert.equal(msg1[1].source.data, userImg);
    assert.match(msg1[2].text, /\[Studio context\]/);
    assert.match(msg1[2].text, /Mode: render/);
    assert.match(msg1[2].text, /Live viewport snapshot attached \(320×240 PNG, render mode\)/);

    // 2. Sketch mode turn caps autonomy to L1 even when user preference is L4.
    const res2 = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: JSON_POST,
      body: JSON.stringify({
        text: 'Why is this sketch over-constrained?',
        doc,
        autonomy: 4,
        studioContext: sketchContext,
      }),
    });
    assert.equal(res2.status, 200);
    await res2.text();

    const run2 = fake.spawned[1];
    assert.equal(run2.env.CAD_AUTONOMY, '1');
    const msg2 = JSON.parse(run2.stdin).message.content as any[];
    assert.equal(msg2.length, 1);
    assert.match(msg2[0].text, /Autonomy L1:/);
    assert.match(msg2[0].text, /Mode: sketch \(propose-only while sketch is open/);

    // 3. Invalid context or snapshot is rejected with 400 before spawning CLI.
    const badCtx = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: JSON_POST,
      body: JSON.stringify({ text: 'hi', doc, studioContext: { version: 99, mode: 'model', selection: {} } }),
    });
    assert.equal(badCtx.status, 400);

    const badSnap = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: JSON_POST,
      body: JSON.stringify({ text: 'hi', doc, viewportSnapshot: { media_type: 'image/gif', data: 'QUJD', width: 10, height: 10 } }),
    });
    assert.equal(badSnap.status, 400);
    assert.equal(fake.spawned.length, 2);
  } finally {
    await srv.close();
  }

  // 4. cadMcp stateFileStore enforces approvalRequired when studioContext is in sketch or active-command mode.
  const dir = scratch();
  const statePath = join(dir, 'state.json');
  writeFileSync(statePath, JSON.stringify({ doc, changed: false, studioContext: sketchContext }));
  const opened = await stateFileStore(statePath).open();
  assert.equal(opened.approvalRequired, true);
  stateFileStore(statePath).save({ doc, changed: false, version: 1 }, 'select');
  const persisted = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(persisted.studioContext?.mode, 'sketch');
});

test('runServerTurn forwards studioContext and viewportSnapshot in the POST /turn payload', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')));
    const sse = `event: done\ndata: ${JSON.stringify({ type: 'done', end: 'done' })}\n\n`;
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;

  const doc = emptyDoc();
  const studioContext = buildStudioTurnContext(baseInput(doc, { drawing: true }));
  const viewportSnapshot: ViewportSnapshot = {
    media_type: 'image/png',
    data: Buffer.from(makePngBytes(64, 48)).toString('base64'),
    width: 64,
    height: 48,
    mode: 'drawing',
  };

  try {
    const done = await runServerTurn({
      text: 'Check drawing tolerances',
      doc,
      studioContext,
      viewportSnapshot,
      onEvent: () => {},
    });
    assert.equal(done.end, 'done');
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].studioContext, studioContext);
    assert.deepEqual(captured[0].viewportSnapshot, viewportSnapshot);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

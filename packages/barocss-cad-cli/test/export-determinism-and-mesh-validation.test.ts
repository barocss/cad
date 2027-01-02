import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DETERMINISTIC_STEP_TIMESTAMP,
  DEFAULT_MESH_EXPORT_VALIDATION_POLICY,
  validateGlbMesh,
} from '@barocss/cad/io';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { encodeBodiesGlb } from '../src/glb.ts';
import { CliRefusalError, createMcpDispatcher, exportDocument, runCli } from '../src/index.ts';

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeRichPartDoc() {
  let doc = emptyDoc();
  // Body 1: extruded plate with circular through-hole via boolean difference
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [20, 15], radius: 5 });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 12 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });
  // Body 2: separate cylinder boss
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [65, 15], radius: 8 });
  doc = withNode(doc, { kind: 'extrude', sketch: 5, height: 16 });
  return doc;
}

function makeOpenSheetDoc() {
  // Valid open sheet B-Rep (4 extruded side walls, top and bottom open -> open boundary edges)
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 10 });
  return doc;
}

function makeUnitCubeMesh(size = 10) {
  const s = size;
  const positions = new Float64Array([
    0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0,
    0, 0, s, s, 0, s, s, s, s, 0, s, s,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  const normals = new Float64Array([
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
    -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ]);
  return { positions, indices, normals };
}

async function runCaptured(argv: string[]): Promise<{ code: number; stdout: string }> {
  let captured = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await runCli(argv);
    return { code, stdout: captured };
  } finally {
    process.stdout.write = origWrite;
  }
}

test('determinism contract: STEP, STL, and GLB produce byte-identical outputs and matching SHA-256 across repeated exports', t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-export-det-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const doc = makeRichPartDoc();

  for (const format of ['step', 'stl', 'glb'] as const) {
    const out1 = join(dir, `part-a.${format}`);
    const out2 = join(dir, `part-b.${format}`);
    const res1 = exportDocument(doc, { format, out: out1, name: 'bracket' });
    const res2 = exportDocument(doc, { format, out: out2, name: 'bracket' });

    const bytes1 = readFileSync(res1.out);
    const bytes2 = readFileSync(res2.out);
    assert.equal(Buffer.compare(bytes1, bytes2), 0, `${format} must be byte-identical across runs`);
    assert.equal(res1.bytes, bytes1.byteLength);
    assert.equal(res2.bytes, bytes2.byteLength);
    assert.equal(res1.sha256, sha256(bytes1));
    assert.equal(res1.sha256, res2.sha256);

    const det = res1.metadata?.determinism as {
      schema: string;
      format: string;
      deterministic: boolean;
      sha256: string;
      bytes: number;
      pinnedParameters: Record<string, unknown>;
      nonDeterministicElements: unknown[];
    };
    assert.ok(det, `${format} must include metadata.determinism`);
    assert.equal(det.schema, 'barocss-export-determinism');
    assert.equal(det.format, format);
    assert.equal(det.deterministic, true);
    assert.equal(det.sha256, res1.sha256);
    assert.equal(det.bytes, res1.bytes);
    assert.equal(det.nonDeterministicElements.length, 0);
    if (format === 'step') {
      assert.equal(det.pinnedParameters.timestamp, DETERMINISTIC_STEP_TIMESTAMP);
    }
  }

  // Explicit STEP timestamp override is recorded deterministically
  const customTs = '2026-12-15T12:00:00Z';
  const stepCustom1 = exportDocument(doc, { format: 'step', out: join(dir, 'ts1.step'), name: 'bracket', timestamp: customTs });
  const stepCustom2 = exportDocument(doc, { format: 'step', out: join(dir, 'ts2.step'), name: 'bracket', timestamp: customTs });
  assert.equal(stepCustom1.sha256, stepCustom2.sha256);
  const customDet = stepCustom1.metadata?.determinism as { pinnedParameters: Record<string, unknown> };
  assert.equal(customDet.pinnedParameters.timestamp, customTs);
  assert.equal(customDet.pinnedParameters.timestampSource, 'explicit');
});

test('mesh validation report attaches to STL and GLB exports with per-format refuse/warn policy', t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-export-meshval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1. Valid multi-body CAD part passes both STL (default refuse) and GLB (default warn)
  const cleanDoc = makeRichPartDoc();
  for (const format of ['stl', 'glb'] as const) {
    const res = exportDocument(cleanDoc, { format, out: join(dir, `clean.${format}`), name: 'clean' });
    const mv = res.metadata?.meshValidation as {
      schema: string;
      format: string;
      policy: string;
      ok: boolean;
      status: string;
      isManifold: boolean;
      isWatertight: boolean;
      hasConsistentNormals: boolean;
      hasNoDegenerateTriangles: boolean;
      metrics: {
        triangleCount: number;
        openBoundaryEdgeCount: number;
        nonManifoldEdgeCount: number;
        invertedNormalCount: number;
        degenerateTriangleCount: number;
      };
      issues: unknown[];
    };
    assert.ok(mv, `${format} must attach metadata.meshValidation`);
    assert.equal(mv.schema, 'barocss-mesh-export-validation');
    assert.equal(mv.format, format);
    assert.equal(mv.policy, DEFAULT_MESH_EXPORT_VALIDATION_POLICY[format]);
    assert.equal(mv.ok, true);
    assert.equal(mv.status, 'passed');
    assert.equal(mv.isManifold, true);
    assert.equal(mv.isWatertight, true);
    assert.equal(mv.hasConsistentNormals, true);
    assert.equal(mv.hasNoDegenerateTriangles, true);
    assert.ok(mv.metrics.triangleCount > 0);
    assert.equal(mv.metrics.openBoundaryEdgeCount, 0);
    assert.equal(mv.metrics.nonManifoldEdgeCount, 0);
    assert.equal(mv.metrics.invertedNormalCount, 0);
    assert.equal(mv.metrics.degenerateTriangleCount, 0);
    assert.equal(mv.issues.length, 0);
  }

  // 2. Open surface sheet: STL refuses by default (3D printing policy) and does NOT write the file
  const openDoc = makeOpenSheetDoc();
  const refusedStlPath = join(dir, 'open-refused.stl');
  assert.throws(
    () => exportDocument(openDoc, { format: 'stl', out: refusedStlPath }),
    (err: unknown) => {
      if (!(err instanceof CliRefusalError)) return false;
      assert.equal(err.refusal.code, 'MESH_OPEN_BOUNDARY_EDGES');
      const details = err.refusal.details as { meshValidation?: { metrics?: { openBoundaryEdgeCount?: number } } };
      assert.ok((details?.meshValidation?.metrics?.openBoundaryEdgeCount ?? 0) > 0);
      return true;
    },
  );
  assert.equal(existsSync(refusedStlPath), false, 'refused STL must not be written to disk');

  // 3. Open surface sheet: STL with meshValidationMode='warn' succeeds and attaches warning report
  const warnedStlPath = join(dir, 'open-warned.stl');
  const warnedStl = exportDocument(openDoc, { format: 'stl', out: warnedStlPath, meshValidationMode: 'warn' });
  assert.equal(existsSync(warnedStlPath), true);
  const warnedStlMv = warnedStl.metadata?.meshValidation as { ok: boolean; status: string; metrics: { openBoundaryEdgeCount: number } };
  assert.equal(warnedStlMv.ok, false);
  assert.equal(warnedStlMv.status, 'warning');
  assert.ok(warnedStlMv.metrics.openBoundaryEdgeCount > 0);

  // 4. Open surface sheet: GLB warns by default (display format), refuses when meshValidationMode='refuse'
  const warnedGlbPath = join(dir, 'open-default.glb');
  const warnedGlb = exportDocument(openDoc, { format: 'glb', out: warnedGlbPath });
  assert.equal(existsSync(warnedGlbPath), true);
  const warnedGlbMv = warnedGlb.metadata?.meshValidation as { ok: boolean; status: string; policy: string; metrics: { openBoundaryEdgeCount: number } };
  assert.equal(warnedGlbMv.policy, 'warn');
  assert.equal(warnedGlbMv.ok, false);
  assert.equal(warnedGlbMv.status, 'warning');
  assert.ok(warnedGlbMv.metrics.openBoundaryEdgeCount > 0);

  const refusedGlbPath = join(dir, 'open-refused.glb');
  assert.throws(
    () => exportDocument(openDoc, { format: 'glb', out: refusedGlbPath, meshValidationMode: 'refuse' }),
    (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'MESH_OPEN_BOUNDARY_EDGES',
  );
  assert.equal(existsSync(refusedGlbPath), false);
});

test('GLB meta-validation catches open boundary, non-manifold edge, inverted normals, and degenerate triangles on encoded GLB bytes', () => {
  const doc = emptyDoc();
  const asBody = (mesh: { positions: Float64Array; normals: Float64Array; indices: Uint32Array }) =>
    [{ key: 'b1', mesh }] as unknown as Parameters<typeof encodeBodiesGlb>[0];

  const cube = makeUnitCubeMesh(10);
  // Clean cube GLB passes
  const cleanGlb = encodeBodiesGlb(asBody(cube), doc, 'clean');
  const cleanReport = validateGlbMesh(cleanGlb, { policy: 'refuse' });
  assert.equal(cleanReport.ok, true);
  assert.equal(cleanReport.isWatertight, true);
  assert.equal(cleanReport.isManifold, true);
  assert.equal(cleanReport.hasConsistentNormals, true);
  assert.equal(cleanReport.hasNoDegenerateTriangles, true);

  // -0.0 canonicalization in encodeBodiesGlb produces byte-identical GLB
  const negZeroPositions = new Float64Array(cube.positions);
  for (let i = 0; i < negZeroPositions.length; i++) {
    if (negZeroPositions[i] === 0) negZeroPositions[i] = -0;
  }
  const negZeroGlb = encodeBodiesGlb(asBody({ ...cube, positions: negZeroPositions }), doc, 'clean');
  assert.equal(Buffer.compare(Buffer.from(cleanGlb), Buffer.from(negZeroGlb)), 0);

  // 1. Open boundary GLB
  const openGlb = encodeBodiesGlb(asBody({ ...cube, indices: cube.indices.slice(6) }), doc, 'open');
  const openReport = validateGlbMesh(openGlb, { policy: 'refuse' });
  assert.equal(openReport.ok, false);
  assert.equal(openReport.metrics.openBoundaryEdgeCount, 4);
  assert.equal(openReport.issues[0].code, 'MESH_OPEN_BOUNDARY_EDGES');

  // 2. Non-manifold GLB (fin attached to edge 0-1)
  const finGlb = encodeBodiesGlb(
    asBody({
      positions: new Float64Array([...cube.positions, 5, -5, 5]),
      normals: new Float64Array([...cube.normals, 0, -1, 0]),
      indices: new Uint32Array([...cube.indices, 0, 1, 8]),
    }),
    doc,
    'nonmanifold',
  );
  const finReport = validateGlbMesh(finGlb, { policy: 'refuse' });
  assert.equal(finReport.ok, false);
  assert.equal(finReport.metrics.nonManifoldEdgeCount, 1);
  assert.ok(finReport.issues.some(i => i.code === 'MESH_NON_MANIFOLD_EDGES'));

  // 3. Inverted normal GLB (flipped triangle 0 + globally inverted shell)
  const flippedIndices = new Uint32Array(cube.indices);
  flippedIndices[1] = cube.indices[2];
  flippedIndices[2] = cube.indices[1];
  const flippedGlb = encodeBodiesGlb(asBody({ ...cube, indices: flippedIndices }), doc, 'flipped');
  const flippedReport = validateGlbMesh(flippedGlb, { policy: 'refuse' });
  assert.equal(flippedReport.ok, false);
  assert.equal(flippedReport.metrics.inconsistentWindingEdgeCount, 3);
  assert.equal(flippedReport.issues[0].code, 'MESH_INVERTED_NORMALS');

  // 4. Degenerate triangle GLB (collinear triangle)
  const degenGlb = encodeBodiesGlb(
    asBody({
      positions: new Float64Array([...cube.positions, 5, 0, 0]),
      normals: new Float64Array([...cube.normals, 0, 0, 1]),
      indices: new Uint32Array([...cube.indices, 0, 8, 1]),
    }),
    doc,
    'degenerate',
  );
  const degenReport = validateGlbMesh(degenGlb, { policy: 'refuse' });
  assert.equal(degenReport.ok, false);
  assert.equal(degenReport.metrics.degenerateTriangleCount, 1);
  assert.equal(degenReport.issues[0].code, 'MESH_DEGENERATE_TRIANGLES');

  // 5. Corrupt NORMAL accessor reference must fail with MESH_INVALID_FORMAT (never silently skipped)
  const view = new DataView(cleanGlb.buffer, cleanGlb.byteOffset, cleanGlb.byteLength);
  const jsonLen = view.getUint32(12, true);
  const parsedJson = JSON.parse(new TextDecoder().decode(cleanGlb.subarray(20, 20 + jsonLen))) as {
    meshes: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
  };
  parsedJson.meshes[0].primitives[0].attributes.NORMAL = 99;
  const corruptJsonBytes = new TextEncoder().encode(JSON.stringify(parsedJson));
  const paddedJsonLen = (corruptJsonBytes.byteLength + 3) & ~3;
  const binChunk = cleanGlb.subarray(20 + jsonLen);
  const corruptGlb = new Uint8Array(20 + paddedJsonLen + binChunk.byteLength);
  const cView = new DataView(corruptGlb.buffer);
  cView.setUint32(0, 0x46546c67, true);
  cView.setUint32(4, 2, true);
  cView.setUint32(8, corruptGlb.byteLength, true);
  cView.setUint32(12, paddedJsonLen, true);
  cView.setUint32(16, 0x4e4f534a, true);
  corruptGlb.set(corruptJsonBytes, 20);
  corruptGlb.fill(0x20, 20 + corruptJsonBytes.byteLength, 20 + paddedJsonLen);
  corruptGlb.set(binChunk, 20 + paddedJsonLen);
  const corruptNormalReport = validateGlbMesh(corruptGlb, { policy: 'refuse' });
  assert.equal(corruptNormalReport.ok, false);
  assert.equal(corruptNormalReport.issues[0].code, 'MESH_INVALID_FORMAT');
});

test('CLI --mesh-validation flag and MCP export_step / export_stl / export_asset expose determinism and meshValidation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-mcp-meshval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // CLI test with open-sheet .bcad
  const openBcad = join(dir, 'open-sheet.bcad');
  writeFileSync(openBcad, encodeStudioFile(makeOpenSheetDoc()));

  // Default STL refuses with exit code 1
  const refuseRes = await runCaptured(['export', openBcad, '--format', 'stl', '--out', join(dir, 'cli-refuse.stl')]);
  assert.equal(refuseRes.code, 1);
  const refusePayload = JSON.parse(refuseRes.stdout) as { ok: boolean; refusal?: { code: string } };
  assert.equal(refusePayload.ok, false);
  assert.equal(refusePayload.refusal?.code, 'MESH_OPEN_BOUNDARY_EDGES');

  // --mesh-validation warn allows STL export with warning report
  const warnRes = await runCaptured(['export', openBcad, '--format', 'stl', '--out', join(dir, 'cli-warn.stl'), '--mesh-validation', 'warn']);
  assert.equal(warnRes.code, 0);
  const warnPayload = JSON.parse(warnRes.stdout) as {
    ok: boolean;
    sha256: string;
    metadata?: { meshValidation?: { status: string }; determinism?: { deterministic: boolean; sha256: string } };
  };
  assert.equal(warnPayload.ok, true);
  assert.equal(warnPayload.metadata?.meshValidation?.status, 'warning');
  assert.equal(warnPayload.metadata?.determinism?.deterministic, true);
  assert.equal(warnPayload.metadata?.determinism?.sha256, warnPayload.sha256);

  // MCP export_step, export_stl (inline + file), export_asset (glb)
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: dir });
  t.after(() => dispatcher.dispose());
  await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doc_create', arguments: {} } });
  await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'feature_add',
      arguments: {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { kind: 'extrude', sketch: 0, height: 10 },
        ],
      },
    },
  });

  const step1 = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { name: 'mcp_box' } },
  }) as { result?: { structuredContent?: { sha256?: string; determinism?: { deterministic?: boolean; sha256?: string } } } };
  const step2 = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { name: 'mcp_box' } },
  }) as { result?: { structuredContent?: { sha256?: string } } };
  assert.equal(step1.result?.structuredContent?.sha256, step2.result?.structuredContent?.sha256);
  assert.equal(step1.result?.structuredContent?.determinism?.deterministic, true);
  assert.equal(step1.result?.structuredContent?.determinism?.sha256, step1.result?.structuredContent?.sha256);

  const stlInline = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: {} },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: {
        sha256?: string;
        meshValidation?: { ok?: boolean; status?: string; isWatertight?: boolean; isManifold?: boolean };
        determinism?: { deterministic?: boolean; sha256?: string };
      };
    };
  };
  assert.equal(Boolean(stlInline.result?.isError), false);
  assert.equal(stlInline.result?.structuredContent?.meshValidation?.ok, true);
  assert.equal(stlInline.result?.structuredContent?.meshValidation?.status, 'passed');
  assert.equal(stlInline.result?.structuredContent?.meshValidation?.isWatertight, true);
  assert.equal(stlInline.result?.structuredContent?.meshValidation?.isManifold, true);
  assert.equal(stlInline.result?.structuredContent?.determinism?.deterministic, true);
  assert.equal(stlInline.result?.structuredContent?.determinism?.sha256, stlInline.result?.structuredContent?.sha256);

  const glbAsset = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'export_asset', arguments: { format: 'glb', out: 'mcp_box.glb', meshValidationMode: 'refuse' } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: {
        sha256?: string;
        metadata?: { meshValidation?: { ok?: boolean; policy?: string }; determinism?: { deterministic?: boolean } };
      };
    };
  };
  assert.equal(Boolean(glbAsset.result?.isError), false);
  assert.equal(glbAsset.result?.structuredContent?.metadata?.meshValidation?.ok, true);
  assert.equal(glbAsset.result?.structuredContent?.metadata?.meshValidation?.policy, 'refuse');
  assert.equal(glbAsset.result?.structuredContent?.metadata?.determinism?.deterministic, true);
});

test('#4107 MCP export_stl inline(base64) matches file export byte-for-byte on multi-body docs and refuses 0-body docs cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-stl-multibody-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const multiBcad = join(dir, 'multi.bcad');
  writeFileSync(multiBcad, encodeStudioFile(makeRichPartDoc()));
  const emptyBcad = join(dir, 'empty.bcad');
  writeFileSync(emptyBcad, encodeStudioFile(emptyDoc()));

  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: dir });
  t.after(() => dispatcher.dispose());

  // 1. Multi-body doc with body omitted: file export (out) and inline base64 export must match 1:1
  const fileRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: { path: multiBcad, out: join(dir, 'multi.stl') } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: { out?: string; bytes?: number; sha256?: string; triangles?: number };
    };
  };
  const inlineRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: { path: multiBcad } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: { out?: string | null; bytes?: number; sha256?: string; triangles?: number; base64?: string };
    };
  };

  assert.equal(Boolean(fileRes.result?.isError), false);
  assert.equal(Boolean(inlineRes.result?.isError), false);
  assert.equal(inlineRes.result?.structuredContent?.out, null);
  assert.equal(inlineRes.result?.structuredContent?.triangles, fileRes.result?.structuredContent?.triangles);
  assert.equal(inlineRes.result?.structuredContent?.bytes, fileRes.result?.structuredContent?.bytes);
  assert.equal(inlineRes.result?.structuredContent?.sha256, fileRes.result?.structuredContent?.sha256);

  const fileBytes = readFileSync(join(dir, 'multi.stl'));
  const inlineBytes = Buffer.from(inlineRes.result?.structuredContent?.base64 ?? '', 'base64');
  assert.equal(Buffer.compare(fileBytes, inlineBytes), 0, 'inline base64 STL bytes must match file STL bytes 1:1');

  // Also verify single-body exports only contain their target body, whereas multi-body inline STL spans ALL bodies
  const stlBoundsX = (buf: Buffer): [number, number] => {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const triCount = view.getUint32(80, true);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < triCount; i++) {
      const base = 84 + i * 50;
      for (let v = 0; v < 3; v++) {
        const x = view.getFloat32(base + 12 + v * 12, true);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    return [minX, maxX];
  };
  const probeExport = exportDocument(makeRichPartDoc(), { format: 'stl', out: join(dir, 'probe.stl') });
  const bodyKeys = (probeExport.metadata?.bodyKeys as string[] | undefined) ?? [];
  assert.ok(bodyKeys.length >= 2, `expected multi-body fixture (>= 2 bodies), got ${JSON.stringify(bodyKeys)}`);
  const singleRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: { path: multiBcad, body: bodyKeys[0] } },
  }) as { result?: { isError?: boolean; structuredContent?: { triangles?: number; base64?: string } } };
  assert.equal(Boolean(singleRes.result?.isError), false, `single-body export for ${bodyKeys[0]} failed`);
  const [allMinX, allMaxX] = stlBoundsX(inlineBytes);
  const [singleMinX, singleMaxX] = stlBoundsX(Buffer.from(singleRes.result?.structuredContent?.base64 ?? '', 'base64'));
  // Body 1 (plate) spans x in [0, 40]; Body 2 (boss at x=65, r=8) spans x in [57, 73]
  assert.ok(Math.abs(singleMinX - 0) < 1e-3 && Math.abs(singleMaxX - 40) < 1e-3, `single body ${bodyKeys[0]} X bounds expected [0, 40], got [${singleMinX}, ${singleMaxX}]`);
  assert.ok(Math.abs(allMinX - 0) < 1e-3 && Math.abs(allMaxX - 73) < 1e-3, `multi-body inline STL X bounds expected [0, 73], got [${allMinX}, ${allMaxX}]`);

  // 2. Empty doc (0 bodies) with body omitted returns clear NO_BODY refusal (never 'Body "undefined" not found.')
  const emptyRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: { path: emptyBcad } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: { refusal?: { code?: string; message?: string } };
    };
  };
  assert.equal(emptyRes.result?.isError, true);
  assert.equal(emptyRes.result?.structuredContent?.refusal?.code, 'NO_BODY');
  assert.equal(emptyRes.result?.structuredContent?.refusal?.message, 'There is no evaluated body to export to STL.');
});

test('#6708 & #6707: exportDocument(stl) and MCP export_stl pass on mitered multi-body frames and replace-face(consume=true) solids', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-stl-6708-6707-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // #6708: Mitered rectangular hollow frame (2 touching manifold members along miter seam)
  let frameDoc = emptyDoc();
  frameDoc = withNode(frameDoc, {
    kind: 'frame',
    points: [[0, 0, 8], [60, 0, 8], [60, 40, 8]],
    segments: [[0, 1], [1, 2]],
    section: { kind: 'rect-tube', width: 16, height: 16, wall: 2, outerRadius: 0 },
    corners: { default: 'mitre' },
  } as Parameters<typeof withNode>[1]);

  const frameStlOut = join(dir, 'miter-frame.stl');
  const frameExp = exportDocument(frameDoc, { format: 'stl', out: frameStlOut, name: 'miter_frame' });
  assert.equal(frameExp.ok, true);
  assert.equal(existsSync(frameStlOut), true);
  const frameMeta = frameExp.metadata as {
    bodyKeys?: string[];
    triangles?: number;
    meshValidation?: {
      ok?: boolean;
      status?: string;
      isManifold?: boolean;
      isWatertight?: boolean;
      metrics?: { nonManifoldEdgeCount?: number; openBoundaryEdgeCount?: number; signedVolume?: number };
    };
  };
  assert.equal(frameMeta.bodyKeys?.length, 2);
  assert.equal(frameMeta.meshValidation?.ok, true);
  assert.equal(frameMeta.meshValidation?.status, 'passed');
  assert.equal(frameMeta.meshValidation?.isManifold, true);
  assert.equal(frameMeta.meshValidation?.isWatertight, true);
  assert.equal(frameMeta.meshValidation?.metrics?.nonManifoldEdgeCount, 0);
  assert.equal(frameMeta.meshValidation?.metrics?.openBoundaryEdgeCount, 0);
  assert.ok((frameMeta.meshValidation?.metrics?.signedVolume ?? 0) > 1000);

  // Verify MCP inline export_stl also passes on the mitered frame and matches file bytes 1:1
  const frameBcad = join(dir, 'miter-frame.bcad');
  writeFileSync(frameBcad, encodeStudioFile(frameDoc));
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: dir });
  t.after(() => dispatcher.dispose());
  const mcpFrameRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: { name: 'export_stl', arguments: { path: frameBcad } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: {
        ok?: boolean;
        meshValidation?: { ok?: boolean; isManifold?: boolean; isWatertight?: boolean };
      };
    };
  };
  assert.equal(Boolean(mcpFrameRes.result?.isError), false);
  assert.equal(mcpFrameRes.result?.structuredContent?.ok, true);
  assert.equal(mcpFrameRes.result?.structuredContent?.meshValidation?.ok, true);
  assert.equal(mcpFrameRes.result?.structuredContent?.meshValidation?.isManifold, true);
  assert.equal(mcpFrameRes.result?.structuredContent?.meshValidation?.isWatertight, true);

  // #6707: replace-face with consume: true consumes the open tool sheet and exports cleanly to STL
  const makeReplaceFaceDoc = (consume: boolean) => {
    let d = emptyDoc();
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-28, -20], max: [28, 20] });
    d = withNode(d, { kind: 'extrude', sketch: 0, height: 22 });
    d = withNode(d, {
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      points: [[-32, 20], [0, 26], [32, 19]],
      plane: { origin: [0, -24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    } as Parameters<typeof withNode>[1]);
    d = withNode(d, {
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      points: [[-32, 18], [0, 24], [32, 21]],
      plane: { origin: [0, 24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    } as Parameters<typeof withNode>[1]);
    d = withNode(d, {
      kind: 'surface-loft',
      version: 1,
      sections: [2, 3],
      smooth: true,
    } as Parameters<typeof withNode>[1]);
    d = withNode(d, {
      kind: 'replace-face',
      parent: { node: 1, side: 'solid' },
      faces: ['n1.top'],
      sheet: { node: 4, side: 'solid' },
      consume,
      sigs: { 'n1.top': { k: 'plane', p: [0, 0, 22], d: [0, 0, 1], s: 56 * 40, n: 1 } },
    } as Parameters<typeof withNode>[1]);
    return d;
  };

  const repConsumedOut = join(dir, 'replace-face-consumed.stl');
  const repConsumed = exportDocument(makeReplaceFaceDoc(true), { format: 'stl', out: repConsumedOut, name: 'replace_face_solid' });
  assert.equal(repConsumed.ok, true);
  const repMeta = repConsumed.metadata as {
    bodyKeys?: string[];
    meshValidation?: {
      ok?: boolean;
      isWatertight?: boolean;
      isManifold?: boolean;
      metrics?: { openBoundaryEdgeCount?: number; nonManifoldEdgeCount?: number };
    };
  };
  assert.equal(repMeta.bodyKeys?.length, 1);
  assert.equal(repMeta.meshValidation?.ok, true);
  assert.equal(repMeta.meshValidation?.isWatertight, true);
  assert.equal(repMeta.meshValidation?.isManifold, true);
  assert.equal(repMeta.meshValidation?.metrics?.openBoundaryEdgeCount, 0);
  assert.equal(repMeta.meshValidation?.metrics?.nonManifoldEdgeCount, 0);

  // When consume: false leaves the open sheet unconsumed, default strict STL export MUST still refuse it
  assert.throws(
    () => exportDocument(makeReplaceFaceDoc(false), { format: 'stl', out: join(dir, 'replace-face-kept.stl') }),
    (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'MESH_OPEN_BOUNDARY_EDGES',
  );
});

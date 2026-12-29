import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encodeBinaryStl } from '@barocss/cad';
import { encodePngBytes } from '@barocss/cad-model/chat/views';
import { createMcpDispatcher, runCli } from '../src/index.ts';

/** Builds a 20x10x5 grid box mesh with an optional open top hole, flipped triangle, and non-manifold fin. */
function buildTestStlBytes(mode: 'clean' | 'defective' | 'self-intersecting'): Uint8Array {
  const P: number[] = [];
  const I: number[] = [];
  const at = new Map<string, number>();
  const v = (x: number, y: number, z: number) => {
    const k = `${x},${y},${z}`;
    let idx = at.get(k);
    if (idx === undefined) {
      idx = P.length / 3;
      P.push(x, y, z);
      at.set(k, idx);
    }
    return idx;
  };
  const quad = (a: number, b: number, c: number, d: number) => I.push(a, b, c, a, c, d);

  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      // Omit one interior top cell (i=1, j=1) in defective mode to create a clean 4-edge open boundary hole
      if (mode === 'defective' && i === 1 && j === 1) continue;
      quad(v(5 * i, 5 * j, 5), v(5 * i + 5, 5 * j, 5), v(5 * i + 5, 5 * j + 5, 5), v(5 * i, 5 * j + 5, 5));
    }
  }
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      quad(v(5 * i, 5 * j, 0), v(5 * i, 5 * j + 5, 0), v(5 * i + 5, 5 * j + 5, 0), v(5 * i + 5, 5 * j, 0));
    }
  }
  for (let i = 0; i < 4; i++) {
    quad(v(5 * i, 0, 0), v(5 * i + 5, 0, 0), v(5 * i + 5, 0, 5), v(5 * i, 0, 5));
    quad(v(5 * i, 15, 0), v(5 * i, 15, 5), v(5 * i + 5, 15, 5), v(5 * i + 5, 15, 0));
  }
  for (let j = 0; j < 3; j++) {
    quad(v(0, 5 * j, 0), v(0, 5 * j, 5), v(0, 5 * j + 5, 5), v(0, 5 * j + 5, 0));
    quad(v(20, 5 * j, 0), v(20, 5 * j + 5, 0), v(20, 5 * j + 5, 5), v(20, 5 * j, 5));
  }

  if (mode === 'defective') {
    // Flip winding of one bottom triangle -> inconsistentEdges > 0
    const tmp = I[1];
    I[1] = I[2];
    I[2] = tmp;
    // Attach an external fin sharing edge (0,0,5)-(5,0,5) -> nonManifoldEdges > 0
    const e0 = v(0, 0, 5);
    const e1 = v(5, 0, 5);
    const finTip = v(2.5, -3, 8);
    I.push(e0, e1, finTip);
  }

  if (mode === 'self-intersecting') {
    // Add a second closed box overlapping/crossing the first box's faces
    const addCrossingBox = (cx: number, cy: number, cz: number, h: number) => {
      const base = P.length / 3;
      for (let k = 0; k < 8; k++) {
        P.push(cx + (k & 1 ? h : -h), cy + (k & 2 ? h : -h), cz + (k & 4 ? h : -h));
      }
      for (const [a, e, f, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
        I.push(base + a, base + e, base + f, base + a, base + f, base + d);
      }
    };
    addCrossingBox(10, 5, 5, 3);
  }

  return encodeBinaryStl(P, I, `test-${mode}`);
}

async function runCliJson(argv: string[]) {
  const chunks: string[] = [];
  const err: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    err.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runCli(argv);
    const raw = chunks.join('').trim();
    const payload = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    return { code, payload, err };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

async function callMcpTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
) {
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(resp && resp.result, `expected MCP result for ${name}`);
  return resp.result as {
    isError: boolean;
    content: McpContentBlock[];
    structuredContent: Record<string, unknown>;
  };
}

test('#4895 CLI & MCP mesh-check / mesh-repair diagnose defective STL, preserve source file, and converge to 0 repairable defects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mesh-cli-4895-'));
  try {
    const brokenPath = join(dir, 'broken.stl');
    const cleanOrigPath = join(dir, 'clean.stl');
    const repairedPath = join(dir, 'repaired.stl');
    const crossingPath = join(dir, 'crossing.stl');

    const brokenBytes = buildTestStlBytes('defective');
    writeFileSync(brokenPath, brokenBytes);
    const brokenShaBefore = createHash('sha256').update(brokenBytes).digest('hex');

    writeFileSync(cleanOrigPath, buildTestStlBytes('clean'));
    writeFileSync(crossingPath, buildTestStlBytes('self-intersecting'));

    // 1. Clean STL passes with exit code 0
    const cleanCheck = await runCliJson(['mesh-check', cleanOrigPath, '--strict']);
    assert.equal(cleanCheck.code, 0);
    assert.equal(cleanCheck.payload?.passed, true);
    assert.equal(cleanCheck.payload?.totalDefectCount, 0);

    // 2. Defective STL (hole + flipped winding + non-manifold fin) fails with exit code 1 and defect counts
    const brokenCheck = await runCliJson(['mesh-check', brokenPath, '--strict']);
    assert.equal(brokenCheck.code, 1);
    assert.equal(brokenCheck.payload?.passed, false);
    const defects = brokenCheck.payload?.defects as Record<string, number>;
    assert.ok(defects.holes >= 1, `expected hole >= 1, got ${JSON.stringify(defects)}`);
    assert.ok(defects.inconsistentEdges >= 1, `expected inconsistentEdges >= 1, got ${JSON.stringify(defects)}`);
    assert.ok(defects.nonManifoldEdges >= 1, `expected nonManifoldEdges >= 1, got ${JSON.stringify(defects)}`);

    // 3. In-place overwrite of source file is refused explicitly
    const overwriteAttempt = await runCliJson(['mesh-repair', brokenPath, '--out', brokenPath]);
    assert.equal(overwriteAttempt.code, 1);
    assert.equal((overwriteAttempt.payload?.refusal as { code: string })?.code, 'OVERWRITE_FORBIDDEN');
    assert.equal(createHash('sha256').update(readFileSync(brokenPath)).digest('hex'), brokenShaBefore);

    // 4. CLI mesh-repair writes separate file, leaves original immutable, and passes post-repair strict check
    const cliRepair = await runCliJson(['mesh-repair', brokenPath, '--out', repairedPath, '--strict']);
    assert.equal(cliRepair.code, 0, JSON.stringify(cliRepair.payload));
    assert.equal(cliRepair.payload?.passed, true);
    assert.equal(cliRepair.payload?.repairableDefectsRemaining, 0);
    assert.equal(existsSync(repairedPath), true);
    assert.equal(createHash('sha256').update(readFileSync(brokenPath)).digest('hex'), brokenShaBefore);

    const recheckCli = await runCliJson(['mesh-check', repairedPath, '--strict']);
    assert.equal(recheckCli.code, 0);
    assert.equal(recheckCli.payload?.passed, true);

    // 5. Same loop via structured MCP tools + self-intersection unrepairable stopping signal
    const dispatcher = await createMcpDispatcher({
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });
    try {
      const mcpCheck1 = await callMcpTool(dispatcher, 1, 'mesh_check', { path: brokenPath, strict: true });
      assert.equal(mcpCheck1.isError, false);
      assert.equal(mcpCheck1.structuredContent.passed, false);
      assert.ok((mcpCheck1.structuredContent.repairableDefectCount as number) >= 3);

      const mcpOut = join(dir, 'mcp-repaired.stl');
      const mcpRepair = await callMcpTool(dispatcher, 2, 'mesh_repair', {
        path: brokenPath,
        out: mcpOut,
        strict: true,
      });
      assert.equal(mcpRepair.isError, false);
      assert.equal(mcpRepair.structuredContent.passed, true);
      assert.equal(mcpRepair.structuredContent.repairableDefectsRemaining, 0);

      const mcpCheck2 = await callMcpTool(dispatcher, 3, 'mesh_check', { path: mcpOut, strict: true });
      assert.equal(mcpCheck2.isError, false);
      assert.equal(mcpCheck2.structuredContent.passed, true);
      assert.equal(mcpCheck2.structuredContent.totalDefectCount, 0);

      // Self-intersecting mesh explicitly reports unrepairableDefects + needsHumanReview
      const crossingOut = join(dir, 'crossing-repaired.stl');
      const crossingRepair = await callMcpTool(dispatcher, 4, 'mesh_repair', {
        path: crossingPath,
        out: crossingOut,
        strict: true,
      });
      assert.equal(crossingRepair.isError, false);
      assert.equal(crossingRepair.structuredContent.passed, false);
      assert.ok((crossingRepair.structuredContent.unrepairableDefectsRemaining as number) > 0);
      assert.deepEqual(crossingRepair.structuredContent.unrepairableDefects, ['selfIntersections']);
      assert.equal(crossingRepair.structuredContent.needsHumanReview, true);
    } finally {
      dispatcher.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4946 MCP render_preview and compare_picture emit native image/png MCP content blocks alongside text summary and preserve refusals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-vision-4946-'));
  const dispatcher = await createMcpDispatcher({
    workspaceDir: dir,
    toolExposure: 'full',
    paramCheck: 'strict',
  });
  try {
    await callMcpTool(dispatcher, 1, 'doc_create', { units: 'mm' });

    // Empty-doc refusal path unchanged
    const emptyPreview = await callMcpTool(dispatcher, 2, 'render_preview', {});
    assert.equal(emptyPreview.isError, true);
    assert.equal((emptyPreview.structuredContent.refusal as { code: string }).code, 'NO_BODY');

    await callMcpTool(dispatcher, 3, 'feature_add', {
      features: [{ kind: 'box', width: 40, depth: 20, height: 16 }],
    });

    // 1. render_preview inline returns text summary + MCP image content block
    const previewRes = await callMcpTool(dispatcher, 4, 'render_preview', {});
    assert.equal(previewRes.isError, false);
    assert.equal(previewRes.content.length, 2);
    assert.equal(previewRes.content[0]?.type, 'text');
    const summaryJson = JSON.parse((previewRes.content[0] as { type: 'text'; text: string }).text) as Record<string, unknown>;
    assert.equal(summaryJson.image, undefined, 'text summary omits raw base64 blob when image block is attached');
    assert.equal(summaryJson.imageSha256, previewRes.structuredContent.imageSha256);
    assert.ok(summaryJson.views && typeof summaryJson.views === 'object');

    const imgBlock = previewRes.content[1];
    assert.equal(imgBlock?.type, 'image');
    if (imgBlock?.type === 'image') {
      assert.equal(imgBlock.mimeType, 'image/png');
      const pngBuf = Buffer.from(imgBlock.data, 'base64');
      assert.ok(pngBuf.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71])), 'valid PNG magic bytes');
      assert.equal(createHash('sha256').update(pngBuf).digest('hex'), previewRes.structuredContent.imageSha256);
    }

    // 2. render_preview with `out` only omits inline image block
    const savedPreviewPath = join(dir, 'saved-preview.png');
    const savedOnlyRes = await callMcpTool(dispatcher, 5, 'render_preview', { out: savedPreviewPath });
    assert.equal(savedOnlyRes.isError, false);
    assert.equal(savedOnlyRes.content.length, 1);
    assert.equal(savedOnlyRes.content[0]?.type, 'text');
    assert.equal(savedOnlyRes.structuredContent.image, undefined);

    // 3. compare_picture returns diff image block by default when diffOut is omitted, and omits it when diffOut is saved
    const refW = 200;
    const refH = 120;
    const rgba = new Uint8ClampedArray(refW * refH * 4).fill(255);
    for (let y = 30; y < 90; y++) {
      for (let x = 25; x < 175; x++) {
        const o = (y * refW + x) * 4;
        rgba[o] = 30;
        rgba[o + 1] = 40;
        rgba[o + 2] = 55;
        rgba[o + 3] = 255;
      }
    }
    const refPath = join(dir, 'ref.png');
    writeFileSync(refPath, await encodePngBytes(rgba, refW, refH));

    const cmpInline = await callMcpTool(dispatcher, 6, 'compare_picture', {
      referencePath: refPath,
      view: 'front',
    });
    assert.equal(cmpInline.isError, false);
    assert.equal(cmpInline.content.length, 2);
    assert.equal(cmpInline.content[0]?.type, 'text');
    const cmpSummary = JSON.parse((cmpInline.content[0] as { type: 'text'; text: string }).text) as Record<string, unknown>;
    assert.equal(cmpSummary.diffImage, undefined);
    assert.equal(cmpInline.content[1]?.type, 'image');
    if (cmpInline.content[1]?.type === 'image') {
      assert.equal(cmpInline.content[1].mimeType, 'image/png');
      const diffBuf = Buffer.from(cmpInline.content[1].data, 'base64');
      assert.ok(diffBuf.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71])));
    }

    const diffOutPath = join(dir, 'diff-only.png');
    const cmpFileOnly = await callMcpTool(dispatcher, 7, 'compare_picture', {
      referencePath: refPath,
      view: 'front',
      diffOut: diffOutPath,
    });
    assert.equal(cmpFileOnly.isError, false);
    assert.equal(cmpFileOnly.content.length, 1);
    assert.equal(cmpFileOnly.structuredContent.diffImage, undefined);
    assert.equal(existsSync(diffOutPath), true);
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4900 CLI & MCP mesh-quad-gate enforces pre-conversion quality gate, non-destructive auto-repair, and unrepairable halt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mesh-quad-gate-4900-'));
  try {
    const cleanPath = join(dir, 'clean.stl');
    const brokenPath = join(dir, 'broken.stl');
    const crossingPath = join(dir, 'crossing.stl');
    const quadOutPath = join(dir, 'repaired-quad.obj');

    writeFileSync(cleanPath, buildTestStlBytes('clean'));
    const brokenBytes = buildTestStlBytes('defective');
    writeFileSync(brokenPath, brokenBytes);
    const brokenSha = createHash('sha256').update(brokenBytes).digest('hex');
    writeFileSync(crossingPath, buildTestStlBytes('self-intersecting'));

    // 1. Clean STL fast-paths directly (repaired: false, exit 0)
    const cleanGate = await runCliJson(['mesh-quad-gate', cleanPath]);
    assert.equal(cleanGate.code, 0, JSON.stringify(cleanGate.payload));
    assert.equal(cleanGate.payload?.status, 'converted');
    assert.equal(cleanGate.payload?.repaired, false);
    assert.equal(cleanGate.payload?.passed, true);
    const cleanQual = cleanGate.payload?.conversionQuality as Record<string, number>;
    assert.ok(cleanQual.quadCount > 0, JSON.stringify(cleanQual));
    assert.equal(cleanQual.nonManifoldAfter, 0);

    // 2. Defective STL without --auto-repair -> blocked (exit 1) with repairProposal, source untouched
    const blockedGate = await runCliJson(['mesh-quad-gate', brokenPath]);
    assert.equal(blockedGate.code, 1);
    assert.equal(blockedGate.payload?.status, 'blocked');
    assert.equal(blockedGate.payload?.passed, false);
    assert.equal((blockedGate.payload?.repairProposal as { canAutoRepair: boolean })?.canAutoRepair, true);
    assert.equal(createHash('sha256').update(readFileSync(brokenPath)).digest('hex'), brokenSha);

    // 3. In-place overwrite refused explicitly
    const overwriteGate = await runCliJson(['mesh-quad-gate', brokenPath, '--auto-repair', '--out', brokenPath]);
    assert.equal(overwriteGate.code, 1);
    assert.equal((overwriteGate.payload?.refusal as { code: string })?.code, 'OVERWRITE_FORBIDDEN');
    assert.equal(createHash('sha256').update(readFileSync(brokenPath)).digest('hex'), brokenSha);

    // 4. Defective STL with --auto-repair --out <quad.obj> -> non-destructive repair + conversion (exit 0)
    const repairedGate = await runCliJson(['mesh-quad-gate', brokenPath, '--auto-repair', '--out', quadOutPath]);
    assert.equal(repairedGate.code, 0, JSON.stringify(repairedGate.payload));
    assert.equal(repairedGate.payload?.status, 'converted');
    assert.equal(repairedGate.payload?.repaired, true);
    assert.equal(repairedGate.payload?.passed, true);
    assert.equal(existsSync(quadOutPath), true);
    assert.equal(createHash('sha256').update(readFileSync(brokenPath)).digest('hex'), brokenSha);
    const objText = readFileSync(quadOutPath, 'utf8');
    assert.ok(/^f \d+ \d+ \d+ \d+$/m.test(objText), 'written OBJ should contain quad faces');

    // 5. MCP mesh_quad_gate parity + self-intersecting blocked_after_repair stopping signal
    const dispatcher = await createMcpDispatcher({
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });
    try {
      const mcpBlocked = await callMcpTool(dispatcher, 1, 'mesh_quad_gate', { path: brokenPath });
      assert.equal(mcpBlocked.isError, false);
      assert.equal(mcpBlocked.structuredContent.status, 'blocked');
      assert.equal(mcpBlocked.structuredContent.passed, false);

      const mcpCrossing = await callMcpTool(dispatcher, 2, 'mesh_quad_gate', {
        path: crossingPath,
        autoRepair: true,
      });
      assert.equal(mcpCrossing.isError, false);
      assert.equal(mcpCrossing.structuredContent.status, 'blocked_after_repair');
      assert.equal(mcpCrossing.structuredContent.passed, false);
      assert.equal(mcpCrossing.structuredContent.needsHumanReview, true);
      const rem = mcpCrossing.structuredContent.remainingBlockingDefects as Array<{ kind: string; repairable: boolean }>;
      assert.ok(rem.some(d => d.kind === 'selfIntersections' && d.repairable === false));
    } finally {
      dispatcher.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

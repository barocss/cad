import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { createMcpDispatcher, exportDocument, runCli } from '../src/index.ts';

function makeBoxDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 15 });
  return doc;
}

test('#3731 exportDocument(step) runs self cross-validation by default and binds sourceRevision + sha256', t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-step-cv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const doc = makeBoxDoc();
  const expectedRev = revisionOf(doc);

  const outVerified = join(dir, 'part-verified.step');
  const res = exportDocument(doc, { format: 'step', out: outVerified });
  assert.equal(res.ok, true);
  assert.equal(res.metadata?.sourceRevision, expectedRev);
  const v = res.metadata?.verification as {
    schema: string;
    format: string;
    ok: boolean;
    status: string;
    sourceRevision: string;
    sha256: string;
    source: { solidCount: number; volumeMm3: number };
    reimported: { solidCount: number; volumeMm3: number };
    diffs: { solidCountDelta: number; volumeRelErr: number; surfaceAreaRelErr: number; centroidAbsErrMm: number; bboxMaxAbsErrMm: number };
    issues: unknown[];
  };
  assert.ok(v);
  assert.equal(v.schema, 'barocss-export-cross-validation');
  assert.equal(v.format, 'step');
  assert.equal(v.ok, true);
  assert.equal(v.status, 'passed');
  assert.equal(v.sourceRevision, expectedRev);
  assert.equal(v.sha256, res.sha256);
  assert.equal(v.source.solidCount, 1);
  assert.equal(v.reimported.solidCount, 1);
  assert.equal(v.diffs.solidCountDelta, 0);
  assert.ok(Math.abs(v.source.volumeMm3 - 9000) < 1e-3);
  assert.ok(v.diffs.volumeRelErr < 1e-6);
  assert.ok(v.diffs.surfaceAreaRelErr < 1e-6);
  assert.ok(v.diffs.centroidAbsErrMm < 1e-6);
  assert.ok(v.diffs.bboxMaxAbsErrMm < 1e-6);
  assert.equal(v.issues.length, 0);

  // Explicit opt-out verify: false still records revision + sha256 with status: 'skipped'
  const outSkipped = join(dir, 'part-skipped.step');
  const skipped = exportDocument(doc, { format: 'step', out: outSkipped, verify: false });
  const sv = skipped.metadata?.verification as { enabled?: boolean; status: string; sourceRevision: string; sha256: string };
  assert.equal(sv.enabled, false);
  assert.equal(sv.status, 'skipped');
  assert.equal(sv.sourceRevision, expectedRev);
  assert.equal(sv.sha256, skipped.sha256);
});

test('#3731 MCP export_step includes self cross-validation report by default (inline & file) and rejects bad options', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-step-cv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: dir });
  t.after(() => dispatcher.dispose());

  await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doc_create', arguments: {} } });
  const added = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'feature_add',
      arguments: {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [25, 25] },
          { kind: 'extrude', sketch: 0, height: 10 },
        ],
      },
    },
  });
  assert.equal(Boolean((added?.result as { isError?: boolean } | undefined)?.isError), false);

  // 1. Inline export_step (default verify=true)
  const inlineRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { name: 'inline_box' } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: {
        ok?: boolean;
        sha256?: string;
        sourceRevision?: string;
        verification?: { ok?: boolean; status?: string; sha256?: string; sourceRevision?: string; diffs?: { solidCountDelta?: number; volumeRelErr?: number } };
      };
    };
  };
  assert.equal(Boolean(inlineRes?.result?.isError), false);
  const sc = inlineRes.result?.structuredContent;
  assert.equal(sc?.ok, true);
  assert.ok(typeof sc?.sourceRevision === 'string' && sc.sourceRevision.length > 0);
  assert.equal(sc?.verification?.ok, true);
  assert.equal(sc?.verification?.status, 'passed');
  assert.equal(sc?.verification?.sha256, sc?.sha256);
  assert.equal(sc?.verification?.sourceRevision, sc?.sourceRevision);
  assert.equal(sc?.verification?.diffs?.solidCountDelta, 0);
  assert.ok((sc?.verification?.diffs?.volumeRelErr ?? 1) < 1e-6);

  // 2. File export_step (verify: false opt-out)
  const fileRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { out: 'box.step', verify: false } },
  }) as {
    result?: {
      isError?: boolean;
      structuredContent?: {
        verification?: { enabled?: boolean; status?: string; sha256?: string };
        sha256?: string;
      };
    };
  };
  assert.equal(Boolean(fileRes?.result?.isError), false);
  assert.equal(fileRes.result?.structuredContent?.verification?.enabled, false);
  assert.equal(fileRes.result?.structuredContent?.verification?.status, 'skipped');
  assert.equal(fileRes.result?.structuredContent?.verification?.sha256, fileRes.result?.structuredContent?.sha256);

  // 3. Invalid verifyMode / verifyTolerances return VALUE refusal
  const badMode = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { verifyMode: 'ignore' } },
  }) as { result?: { isError?: boolean; structuredContent?: { refusal?: { code?: string } } } };
  assert.equal(badMode?.result?.isError, true);
  assert.equal(badMode?.result?.structuredContent?.refusal?.code, 'VALUE');

  const badTol = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'export_step', arguments: { verifyTolerances: { volumeRelTol: -0.1 } } },
  }) as { result?: { isError?: boolean; structuredContent?: { refusal?: { code?: string } } } };
  assert.equal(badTol?.result?.isError, true);
  assert.equal(badTol?.result?.structuredContent?.refusal?.code, 'VALUE');
});

test('#3731 CLI export --format step supports default verification and --no-verify', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-step-cv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const docPath = join(dir, 'box.bcad');
  const stepPath = join(dir, 'box.step');
  const skippedPath = join(dir, 'box-skip.step');

  let out = '';
  const io = {
    stdout: (chunk: string) => { out += chunk; },
    stderr: () => {},
  };

  writeFileSync(docPath, encodeStudioFile(makeBoxDoc()));

  const runCaptured = async (argv: string[]) => {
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
  };

  const expRes = await runCaptured(['export', docPath, '--format', 'step', '--out', stepPath]);
  assert.equal(expRes.code, 0);
  const parsed = JSON.parse(expRes.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metadata?.verification?.ok, true);
  assert.equal(parsed.metadata?.verification?.status, 'passed');
  assert.equal(parsed.metadata?.verification?.sha256, parsed.sha256);

  const skipRes = await runCaptured(['export', docPath, '--format', 'step', '--out', skippedPath, '--no-verify']);
  assert.equal(skipRes.code, 0);
  const parsedSkip = JSON.parse(skipRes.stdout);
  assert.equal(parsedSkip.metadata?.verification?.status, 'skipped');
});

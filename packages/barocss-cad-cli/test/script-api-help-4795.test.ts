import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  buildScriptApiReference,
  lookupScriptCommand,
  verifyScriptApiReferenceAlignment,
  type ScriptCommandSpec,
} from '../src/scriptApiHelp.ts';
import {
  CliRefusalError,
  DSL_SPEC_DEFAULT_TOKEN_BUDGET,
  DSL_SPEC_DOMAINS,
  INSPECT_PART_SCHEMA,
  KERNEL_LIMITS_REGISTRY,
  KERNEL_LIMITS_SCHEMA,
  MCP_SCRIPT_SPEC_BASE_URI,
  createMcpDispatcher,
  inspectPart,
  listMcpScriptSpecResources,
  queryKernelLimits,
  readMcpScriptSpecResource,
  renderDslSpec,
  runCli,
  saveBcadDocumentSafe,
  verifyCanonicalDslSpecAlignment,
} from '../src/index.ts';

const sampleCommands: readonly ScriptCommandSpec[] = [
  {
    id: 'solid.extrude',
    domain: 'modeling',
    summary: 'Extrude a closed 2D sketch profile into a solid body.',
    params: [
      { name: 'sketchId', type: 'string', required: true },
      { name: 'distanceMm', type: 'number', required: true },
    ],
    returnsHandle: 'body_',
    example: 'solid.extrude({ sketchId: "sk_1", distanceMm: 20 })',
  },
  {
    id: 'sketch.rectangle',
    domain: 'sketch',
    summary: 'Create a rectangular sketch profile on a plane.',
    params: [
      { name: 'widthMm', type: 'number', required: true },
      { name: 'heightMm', type: 'number', required: true },
    ],
    returnsHandle: 'sk_',
    example: 'sketch.rectangle({ widthMm: 40, heightMm: 20 })',
  },
];

describe('scriptApiHelp (#4795)', () => {
  it('builds a deterministically sorted reference with domains and handle rules', () => {
    const ref = buildScriptApiReference(sampleCommands);
    assert.deepEqual(
      ref.commands.map((c) => c.id),
      ['sketch.rectangle', 'solid.extrude'],
    );
    assert.deepEqual(ref.domains, ['modeling', 'sketch']);
    assert.ok(ref.handleRules.length >= 4);
    assert.equal(lookupScriptCommand(ref, 'solid.extrude')?.returnsHandle, 'body_');
    assert.equal(lookupScriptCommand(ref, 'missing.cmd'), null);
  });

  it('rejects duplicate command IDs', () => {
    assert.throws(
      () => buildScriptApiReference([sampleCommands[0], sampleCommands[0]]),
      /Duplicate script command id/,
    );
  });

  it('detects missing and stale command IDs against the live registry', () => {
    const ref = buildScriptApiReference(sampleCommands);

    const aligned = verifyScriptApiReferenceAlignment(ref, ['sketch.rectangle', 'solid.extrude']);
    assert.equal(aligned.aligned, true);
    assert.deepEqual(aligned.missingFromReference, []);
    assert.deepEqual(aligned.staleInReference, []);

    const drifted = verifyScriptApiReferenceAlignment(ref, ['sketch.rectangle', 'mesh.export']);
    assert.equal(drifted.aligned, false);
    assert.deepEqual(drifted.missingFromReference, ['mesh.export']);
    assert.deepEqual(drifted.staleInReference, ['solid.extrude']);
  });

  it('renders ultra-compact barocss-cad spec <= 1,000 tokens aligned 100% with cadCommandRegistry (#4927)', () => {
    const base = renderDslSpec();
    assert.equal(base.mode, 'base');
    assert.equal(base.domain, 'core');
    assert.equal(base.alignment.aligned, true);
    assert.deepEqual(base.alignment.missingFromReference, []);
    assert.deepEqual(base.alignment.staleInReference, []);
    assert.ok(
      base.tokens.estimatedTokens <= DSL_SPEC_DEFAULT_TOKEN_BUDGET,
      `Base DSL spec must stay <= ${DSL_SPEC_DEFAULT_TOKEN_BUDGET} tokens (got ${base.tokens.estimatedTokens})`,
    );
    assert.match(base.text, /Units:\s*mm/i);
    assert.match(base.text, /\+Z up/i);
    assert.match(base.text, /edge\(faceA,\s*faceB\)/);
    assert.match(base.text, /barocss-cad eval/);

    const alignment = verifyCanonicalDslSpecAlignment();
    assert.equal(alignment.aligned, true);

    // Every domain drill-down renders cleanly
    for (const domain of DSL_SPEC_DOMAINS) {
      const domRes = renderDslSpec({ domain });
      assert.equal(domRes.domain, domain);
      assert.ok(domRes.text.length > 40);
    }

    // Single-command lookup works for both cadCommandRegistry IDs and chat DSL commands
    const filletSpec = renderDslSpec({ id: 'fillet' });
    assert.equal(filletSpec.mode, 'command');
    assert.equal(filletSpec.commandId, 'fillet');
    assert.match(filletSpec.text, /fillet/);

    const rectSpec = renderDslSpec({ id: 'sketch.rectangle' });
    assert.equal(rectSpec.commandId, 'sketch.rectangle');

    // Adversarial inputs: unknown domain, unknown command, prototype-polluting keys
    assert.throws(() => renderDslSpec({ domain: 'nonexistent_domain' }), /Unknown spec domain/i);
    assert.throws(() => renderDslSpec({ id: 'no_such_cmd_xyz' }), /Unknown command/i);
    assert.throws(() => renderDslSpec(JSON.parse('{"__proto__":{"polluted":true}}')), /Forbidden option key/i);
  });

  it('serves barocss-cad spec CLI and MCP barocss://script_spec resources cleanly (#4927)', async () => {
    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    try {
      const codeBase = await runCli(['spec']);
      assert.equal(codeBase, 0);
      const outBase = chunks.join('');
      assert.match(outBase, /barocss-cad-script-v1/);

      chunks.length = 0;
      const codeJson = await runCli(['spec', 'assembly', '--json']);
      assert.equal(codeJson, 0);
      const parsed = JSON.parse(chunks.join('')) as { domain: string; alignment: { aligned: boolean } };
      assert.equal(parsed.domain, 'assembly');
      assert.equal(parsed.alignment.aligned, true);
    } finally {
      process.stdout.write = origWrite;
    }

    // MCP resources/list & resources/read
    const resources = listMcpScriptSpecResources();
    assert.ok(resources.some(r => r.uri === MCP_SCRIPT_SPEC_BASE_URI));
    assert.equal(readMcpScriptSpecResource('script_spec').uri, MCP_SCRIPT_SPEC_BASE_URI);
    assert.match(readMcpScriptSpecResource(`${MCP_SCRIPT_SPEC_BASE_URI}/drawing`).text, /drawing/i);
    assert.match(readMcpScriptSpecResource(`${MCP_SCRIPT_SPEC_BASE_URI}/cmd/fillet`).text, /fillet/i);
    assert.throws(() => readMcpScriptSpecResource(`${MCP_SCRIPT_SPEC_BASE_URI}/../etc/passwd`), /Invalid resource URI/i);

    const mcp = await createMcpDispatcher({ toolExposure: 'core', loadEnvPlugins: false });
    try {
      const init = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.ok((init?.result as { capabilities?: { resources?: unknown } }).capabilities?.resources);

      const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
      const listed = (listRes?.result as { resources: Array<{ uri: string }> }).resources;
      assert.ok(listed.some(r => r.uri === MCP_SCRIPT_SPEC_BASE_URI));

      const readRes = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: MCP_SCRIPT_SPEC_BASE_URI },
      });
      const contents = (readRes?.result as { contents: Array<{ uri: string; text: string }> }).contents;
      assert.equal(contents.length, 1);
      assert.equal(contents[0].uri, MCP_SCRIPT_SPEC_BASE_URI);
      assert.match(contents[0].text, /barocss-cad-script-v1/);

      const badRead = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: 'barocss://script_spec/../secret' },
      });
      assert.equal(badRead?.error?.code, -32602);
    } finally {
      mcp.dispose();
    }
  });

  it('queries structured kernel/grammar/shader/decompile/pbr/assembly limits via API, MCP describe.query_limits, and CLI query-limits (#6220)', async () => {
    assert.ok(KERNEL_LIMITS_REGISTRY.length >= 10);

    const all = queryKernelLimits();
    assert.equal(all.schema, KERNEL_LIMITS_SCHEMA);
    assert.equal(all.matchCount, KERNEL_LIMITS_REGISTRY.length);

    const sweepRes = queryKernelLimits({ query: 'sweep' });
    assert.ok(sweepRes.entries.some(e => e.id === 'sweep-profile-offset' && e.status === 'supported' && e.relatedIssues.includes('#6212')));

    const shaderLimited = queryKernelLimits({ domain: 'shader', status: 'limited' });
    assert.ok(shaderLimited.matchCount >= 2);
    assert.ok(shaderLimited.entries.every(e => e.domain === 'shader' && e.status === 'limited'));

    const leather = queryKernelLimits({ query: 'leather' });
    assert.ok(leather.entries.some(e => e.id === 'rt-leather-wire-mesh' && e.relatedIssues.includes('#6214')));

    const scaleTicks = queryKernelLimits({ query: 'scale_ticks' });
    assert.ok(scaleTicks.entries.some(e => e.id === 'scale-ticks-planar-at-uv' && e.status === 'limited'));

    assert.throws(() => queryKernelLimits({ domain: 'invalid_domain' as never }), err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_LIMIT_DOMAIN');
    assert.throws(() => queryKernelLimits({ status: 'unknown_status' as never }), err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_LIMIT_STATUS');

    // MCP describe action query_limits
    const mcp = await createMcpDispatcher({ toolExposure: 'full', loadEnvPlugins: false });
    try {
      const res = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'describe', arguments: { action: 'query_limits', domain: 'decompile' } },
      });
      const result = res?.result as { isError: boolean; structuredContent: { matchCount: number; entries: Array<{ id: string }> } };
      assert.equal(result.isError, false);
      assert.ok(result.structuredContent.entries.some(e => e.id === 'open-arc-decompile'));

      const badAct = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'describe', arguments: { action: 'not_real' } },
      });
      assert.equal((badAct?.result as { isError: boolean }).isError, true);
    } finally {
      mcp.dispose();
    }

    // CLI query-limits
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-query-limits-6220-')));
    try {
      const outPath = join(tmpDir, 'limits.json');
      const code = await runCli(['query-limits', '--domain', 'pbr', '--out', outPath]);
      assert.equal(code, 0);
      const parsed = JSON.parse(readFileSync(outPath, 'utf8')) as { schema: string; matchCount: number };
      assert.equal(parsed.schema, KERNEL_LIMITS_SCHEMA);
      assert.ok(parsed.matchCount >= 1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('inspects part integrity, bbox, skipped blends, round-trip volRelErr, limits, and Gate G0/G2 via API, MCP query.inspect_part, and CLI inspect-part (#6220)', async () => {
    const validBoxDoc: StudioDoc = {
      ...emptyDoc(),
      nodes: [
        {
          id: 'sk1',
          kind: 'sketch',
          profile: 'rectangle',
          min: [0, 0],
          max: [40, 20],
        } as unknown as StudioDoc['nodes'][number],
        {
          id: 'ex1',
          kind: 'extrude',
          sketch: 0,
          height: 10,
        } as unknown as StudioDoc['nodes'][number],
      ],
    };

    const passRep = await inspectPart({ doc: validBoxDoc });
    assert.equal(passRep.schema, INSPECT_PART_SCHEMA);
    assert.equal(passRep.passed, true);
    assert.equal(passRep.partCount, 1);
    const p0 = passRep.parts[0];
    assert.equal(p0.manifold, true);
    assert.equal(p0.openShells, 0);
    assert.equal(p0.boundaryEdges, 0);
    assert.deepEqual(p0.bboxMm.size, [40, 20, 10]);
    assert.equal(p0.roundTrip.ok, true);
    assert.ok(p0.roundTrip.volRelErr !== null && p0.roundTrip.volRelErr <= 1e-6);
    assert.equal(p0.gates.G0.passed, true);
    assert.equal(p0.gates.G2.passed, true);

    // Simulated barocad runtime with skipped fillet -> Gate G2 MUST FAIL
    const g2FailRep = await inspectPart({
      source: 'box 40 20 10 |> fillet 5',
      barocadRuntime: {
        compileBarocad: () => ({
          ok: true,
          doc: validBoxDoc,
          skippedBlends: [{ kind: 'fillet', radius: 5, reason: 'edge radius exceeds adjacent face width' }],
        }),
        decompileStudioDocToBarocad: () => ({ source: 'box 40 20 10', degradedOps: [] }),
      },
    });
    assert.equal(g2FailRep.sourceKind, 'barocad');
    assert.equal(g2FailRep.gates.G0.passed, true);
    assert.equal(g2FailRep.gates.G2.passed, false);
    assert.equal(g2FailRep.gates.G2.totalSkipped, 1);
    assert.equal(g2FailRep.passed, false);

    // Simulated barocad runtime with degraded round-trip op -> Gate G0 MUST FAIL
    const g0FailRep = await inspectPart({
      source: 'box 40 20 10',
      barocadRuntime: {
        compileBarocad: () => ({ ok: true, doc: validBoxDoc }),
        decompileStudioDocToBarocad: () => ({ source: 'box 40 20 10', degradedOps: ['unrepresentable_loft'] }),
      },
    });
    assert.equal(g0FailRep.gates.G0.passed, false);
    assert.equal(g0FailRep.parts[0].roundTrip.degradedOps.length, 1);
    assert.equal(g0FailRep.passed, false);

    // MCP query.inspect_part + CLI inspect-part
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-inspect-part-6220-')));
    try {
      const bcadPath = join(tmpDir, 'box.bcad');
      const outPath = join(tmpDir, 'inspect.json');
      await saveBcadDocumentSafe(bcadPath, validBoxDoc);

      const mcp = await createMcpDispatcher({
        workspaceDir: tmpDir,
        allowedDirs: [tmpDir],
        toolExposure: 'full',
        loadEnvPlugins: false,
      });
      try {
        const res = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 20,
          method: 'tools/call',
          params: { name: 'query', arguments: { action: 'inspect_part', docPath: bcadPath } },
        });
        const r = res?.result as { isError: boolean; structuredContent: { passed: boolean; gates: { G0: { passed: boolean }; G2: { passed: boolean } } } };
        assert.equal(r.isError, false, JSON.stringify(r));
        assert.equal(r.structuredContent.passed, true);
        assert.equal(r.structuredContent.gates.G0.passed, true);
        assert.equal(r.structuredContent.gates.G2.passed, true);
      } finally {
        mcp.dispose();
      }

      const cliCode = await runCli(['inspect-part', bcadPath, '--out', outPath]);
      assert.equal(cliCode, 0);
      const cliJson = JSON.parse(readFileSync(outPath, 'utf8')) as { passed: boolean; partCount: number };
      assert.equal(cliJson.passed, true);
      assert.equal(cliJson.partCount, 1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

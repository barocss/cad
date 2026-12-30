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
    assert.ok(shaderLimited.matchCount >= 1);
    assert.ok(shaderLimited.entries.every(e => e.domain === 'shader' && e.status === 'limited'));

    const leather = queryKernelLimits({ query: 'leather' });
    assert.ok(leather.entries.some(e => e.id === 'rt-leather-wire-mesh' && e.relatedIssues.includes('#6214')));

    const scaleTicks = queryKernelLimits({ query: 'scale_ticks' });
    const stEntry = scaleTicks.entries.find(e => e.id === 'scale-ticks-planar-at-uv');
    assert.ok(stEntry && stEntry.status === 'supported');
    assert.ok(stEntry.relatedIssues.includes('#6234'));
    assert.match(stEntry.summary, /face=curved/i);
    assert.match(stEntry.summary, /at=\[u,\s*v\]/i);

    const nestedTrans = queryKernelLimits({ query: 'nested' });
    const ntEntry = nestedTrans.entries.find(e => e.id === 'nested-double-transmission-rt');
    assert.ok(ntEntry && ntEntry.status === 'supported' && ntEntry.relatedIssues.includes('#6238'));
    assert.match(ntEntry.summary, /computeTransmissiveNestRoles/);

    const tiltedGlass = queryKernelLimits({ query: 'tilted' });
    const tgEntry = tiltedGlass.entries.find(e => e.id === 'tilted-front-pt-glass-reflection');
    assert.ok(tgEntry && tgEntry.status === 'supported' && tgEntry.relatedIssues.includes('#6238'));
    assert.match(tgEntry.summary, /milky veil/i);

    const loftFilletShell = queryKernelLimits({ query: 'loft-fillet-shell' });
    const lfsEntry = loftFilletShell.entries.find(e => e.id === 'loft-fillet-shell');
    assert.ok(lfsEntry && lfsEntry.status === 'supported' && lfsEntry.relatedIssues.includes('#6239'));
    assert.match(lfsEntry.summary, /OFFSET_FOLDS/);

    const cots = queryKernelLimits({ query: 'cots' });
    const cotsEntry = cots.entries.find(e => e.id === 'cots-hardware-macros');
    assert.ok(cotsEntry && cotsEntry.relatedIssues.includes('#6135') && cotsEntry.relatedIssues.includes('#6215'));
    assert.match(cotsEntry.summary, /#6135/);
    assert.match(cotsEntry.summary, /#6215/);

    // v0.5.149–v0.5.150 capability sync (#6258–#6278)
    for (const [query, expectedId, expectedIssue] of [
      ['dual studio', 'dual-studio-glass-metal-env', '#6264'],
      ['wood_grain', 'wood-grain-3d-cathedral', '#6264'],
      ['knolling', 'reverse-cad-metrology-edges-knolling', '#6263'],
      ['flat-strap', 'anisotropic-flat-strap-sweep-corner-r', '#6265'],
      ['loft corner_r shell', 'loft-corner-r-shell', '#6272'],
      ['open move line smooth', 'open-straight-line-sweep-smooth', '#6275'],
      ['export_usd', 'barocad-robot-usd-multi-convex', '#6261'],
      ['soft-jaw', 'cam-job-soft-jaw-step', '#6259'],
      ['tr-bdf2', 'implicit-tr-bdf2-stiff-mbd', '#6258'],
      ['section cap outline', 'cpu-studio-section-cap-outline', '#6271'],
      ['stacked', 'assembly-mate-contact-check', '#6278'],
    ] as const) {
      const hit = queryKernelLimits({ query });
      const entry = hit.entries.find(e => e.id === expectedId);
      assert.ok(entry, `expected kernelLimits entry "${expectedId}" for query "${query}"`);
      assert.equal(entry.status, 'supported');
      assert.ok(entry.relatedIssues.includes(expectedIssue), `expected ${expectedId} to reference ${expectedIssue}`);
    }

    assert.throws(() => queryKernelLimits({ domain: 'invalid_domain' as never }), err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_LIMIT_DOMAIN');
    assert.throws(() => queryKernelLimits({ domain: { toString: () => 'kernel' } as never }), err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_LIMIT_DOMAIN');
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

    // Simulated barocad runtime with real BarocadSkippedBlend fields (CE1b: requestedValue & skippedCount) -> Gate G2 MUST FAIL with exact count & radius
    const g2FailRep = await inspectPart({
      source: 'box body size=[20,20,10]\nfillet body r=2 edges=all',
      barocadRuntime: {
        compileBarocad: () => ({
          ok: true,
          doc: validBoxDoc,
          skippedBlends: [{
            op: 'fillet',
            bodyId: 'ex1',
            requestedValue: 2,
            skippedCount: 24,
            totalCount: 24,
            status: 'skipped',
            reason: 'edge radius exceeds shell thickness',
          }],
        }),
        decompileStudioDocToBarocad: () => ({ source: 'box body size=[20,20,10]', degradedOps: [] }),
      },
    });
    assert.equal(g2FailRep.sourceKind, 'barocad');
    assert.equal(g2FailRep.gates.G0.passed, true);
    assert.equal(g2FailRep.gates.G2.passed, false);
    assert.equal(g2FailRep.gates.G2.totalSkipped, 24);
    assert.equal(g2FailRep.parts[0].filletChamfer.skipped, 24);
    assert.match(g2FailRep.parts[0].filletChamfer.diagnostics[0], /r=2\b/);
    assert.equal(g2FailRep.passed, false);

    // R2 regression (CE1a): multi-body doc — skippedBlend targeting "brk.body" must NOT leak onto unrelated sibling "plate.p"
    const twoBodyDoc: StudioDoc = {
      ...emptyDoc(),
      nodes: [
        { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] } as unknown as StudioDoc['nodes'][number],
        { id: 'exA', kind: 'extrude', sketch: 0, height: 10 } as unknown as StudioDoc['nodes'][number],
        { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [80, 30] } as unknown as StudioDoc['nodes'][number],
        { id: 'exB', kind: 'extrude', sketch: 2, height: 5 } as unknown as StudioDoc['nodes'][number],
      ],
      bodies: {
        exA: { name: 'brk.body' },
        exB: { name: 'plate.p' },
      },
    } as StudioDoc;
    const ce1aRep = await inspectPart({
      source: 'part brk:\n  box body size=[20,20,10]\npart plate:\n  box p size=[30,30,5] at=[50,0,0]',
      barocadRuntime: {
        compileBarocad: () => ({
          ok: true,
          doc: twoBodyDoc,
          skippedBlends: [{
            op: 'fillet',
            bodyId: 'body',
            requestedValue: 2,
            skippedCount: 4,
            totalCount: 12,
            status: 'partial',
            reason: 'inner shell corner skipped',
          }],
        }),
        decompileStudioDocToBarocad: () => ({ source: 'box body', degradedOps: [] }),
      },
    });
    assert.equal(ce1aRep.partCount, 2);
    const pBrk = ce1aRep.parts.find(p => p.bodyId === 'exA')!;
    const pPlate = ce1aRep.parts.find(p => p.bodyId === 'exB')!;
    assert.equal(pBrk.filletChamfer.skipped, 4);
    assert.equal(pBrk.gates.G2.passed, false);
    assert.equal(pPlate.filletChamfer.skipped, 0);
    assert.equal(pPlate.gates.G2.passed, true);
    assert.equal(ce1aRep.gates.G2.totalSkipped, 4);

    // R2 regression (CE1d): 3-body doc with overlapping [0..10] & [5..15] and disjoint [200..210] -> ONLY overlapping pair gets coplanarOverlap=1
    const threeBodyDoc: StudioDoc = {
      ...emptyDoc(),
      nodes: [
        { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] } as unknown as StudioDoc['nodes'][number],
        { id: 'ex0', kind: 'extrude', sketch: 0, height: 10 } as unknown as StudioDoc['nodes'][number],
        { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [5, 0], max: [15, 10] } as unknown as StudioDoc['nodes'][number],
        { id: 'ex1', kind: 'extrude', sketch: 2, height: 10 } as unknown as StudioDoc['nodes'][number],
        { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [200, 0], max: [210, 10] } as unknown as StudioDoc['nodes'][number],
        { id: 'ex2', kind: 'extrude', sketch: 4, height: 10 } as unknown as StudioDoc['nodes'][number],
      ],
    };
    const ce1dRep = await inspectPart({ doc: threeBodyDoc });
    assert.equal(ce1dRep.partCount, 3);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex0')!.coplanarOverlap, 1);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex0')!.gates.G2.passed, false);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex1')!.coplanarOverlap, 1);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex1')!.gates.G2.passed, false);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex2')!.coplanarOverlap, 0);
    assert.equal(ce1dRep.parts.find(p => p.bodyId === 'ex2')!.gates.G2.passed, true);

    // R2 regression (CE1e): nested subassembly traversal finds leaf part recursively
    const nestedAsmDoc: StudioDoc = {
      ...emptyDoc(),
      instances: [
        {
          id: 'subasm',
          name: 'subassembly_1',
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          doc: {
            ...emptyDoc(),
            instances: [
              {
                id: 'leaf_box',
                name: 'leaf_box',
                position: [10, 0, 0],
                rotation: [0, 0, 0],
                doc: validBoxDoc,
              },
            ],
          },
        },
      ],
    };
    const ce1eRep = await inspectPart({ doc: nestedAsmDoc });
    assert.equal(ce1eRep.partCount, 1);
    assert.equal(ce1eRep.parts[0].scope, 'subasm/leaf_box');
    assert.equal(ce1eRep.parts[0].partName, 'leaf_box');
    assert.equal(ce1eRep.passed, true);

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

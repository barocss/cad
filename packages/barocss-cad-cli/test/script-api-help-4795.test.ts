import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildScriptApiReference,
  lookupScriptCommand,
  verifyScriptApiReferenceAlignment,
  type ScriptCommandSpec,
} from '../src/scriptApiHelp.ts';
import {
  DSL_SPEC_DEFAULT_TOKEN_BUDGET,
  DSL_SPEC_DOMAINS,
  MCP_SCRIPT_SPEC_BASE_URI,
  createMcpDispatcher,
  listMcpScriptSpecResources,
  readMcpScriptSpecResource,
  renderDslSpec,
  runCli,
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
});

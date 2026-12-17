import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MCP_PROFILE_NAMES,
  MCP_PROFILE_REFUSAL_CODES,
  authorizeToolInvocation,
  measureProfileContextCost,
  reportCapabilities,
  resolveVisibleTools,
} from '../src/mcpProfiles.ts';

const SAMPLE_CATALOG = [
  { name: 'cad_capabilities', profiles: ['core', 'modeling', 'verification', 'agent'], sideEffect: 'read_only', schemaJson: '{"name":"cad_capabilities"}' },
  { name: 'box_create', profiles: ['modeling', 'agent'], sideEffect: 'write_scoped_path', schemaJson: '{"name":"box_create","props":{}}' },
  { name: 'analyze_fea', profiles: ['verification', 'agent'], sideEffect: 'read_only', schemaJson: '{"name":"analyze_fea","props":{}}' },
  { name: 'file_delete', profiles: ['modeling'], sideEffect: 'destructive', schemaJson: '{"name":"file_delete","props":{}}' },
  { name: 'exec_local_script', profiles: ['local_isolated'], sideEffect: 'destructive', localOnly: true, egress: 'local_exec', schemaJson: '{"name":"exec_local_script"}' },
  { name: 'send_image_external', profiles: ['local_isolated'], sideEffect: 'read_only', localOnly: true, egress: 'external_image', schemaJson: '{"name":"send_image_external"}' },
  { name: 'gpu_pathtrace', profiles: ['verification'], sideEffect: 'read_only', schemaJson: '{"name":"gpu_pathtrace"}', unavailableReason: 'Headless WebGPU adapter not detected' },
] as const;

describe('mcpProfiles (#3707)', () => {
  it('excludes isolated local-only tools from full and remote listings', () => {
    assert.deepEqual([...MCP_PROFILE_NAMES], ['core', 'modeling', 'verification', 'agent', 'full', 'local_isolated']);
    const fullNames = resolveVisibleTools(SAMPLE_CATALOG, 'full').map((t) => t.name);
    assert.equal(fullNames.includes('exec_local_script'), false);
    assert.equal(fullNames.includes('send_image_external'), false);

    const remoteIsolated = resolveVisibleTools(SAMPLE_CATALOG, 'local_isolated', { remote: true });
    assert.equal(remoteIsolated.length, 0);

    const localIsolated = resolveVisibleTools(SAMPLE_CATALOG, 'local_isolated', { remote: false }).map((t) => t.name);
    assert.deepEqual(localIsolated, ['exec_local_script', 'send_image_external']);
  });

  it('enforces token scope intersection on both list and call and measures context cost', () => {
    const cost = measureProfileContextCost(SAMPLE_CATALOG, 'agent');
    assert.equal(cost.toolCount, 3);
    assert.ok(cost.estimatedTokens > 0);

    const scopedList = resolveVisibleTools(SAMPLE_CATALOG, 'agent', { allowedScopes: ['cad_capabilities'] });
    assert.deepEqual(scopedList.map((t) => t.name), ['cad_capabilities']);

    const deniedCall = authorizeToolInvocation(SAMPLE_CATALOG, 'agent', 'box_create', {}, { allowedScopes: ['cad_capabilities'] });
    assert.equal(deniedCall.ok, false);
    if (!deniedCall.ok) {
      assert.equal(deniedCall.refusal.code, MCP_PROFILE_REFUSAL_CODES.SCOPE_DENIED);
    }

    const blockedLocal = authorizeToolInvocation(SAMPLE_CATALOG, 'full', 'exec_local_script', { overwrite: true });
    assert.equal(blockedLocal.ok, false);
    if (!blockedLocal.ok) {
      assert.equal(blockedLocal.refusal.code, MCP_PROFILE_REFUSAL_CODES.LOCAL_ONLY_FORBIDDEN);
    }
  });

  it('enforces overwrite flag, binary inline guard, and reports unavailable capabilities', () => {
    const noOverwrite = authorizeToolInvocation(SAMPLE_CATALOG, 'modeling', 'file_delete', {});
    assert.equal(noOverwrite.ok, false);
    if (!noOverwrite.ok) {
      assert.equal(noOverwrite.refusal.code, MCP_PROFILE_REFUSAL_CODES.OVERWRITE_FLAG_REQUIRED);
    }

    const inlineStep = authorizeToolInvocation(SAMPLE_CATALOG, 'modeling', 'box_create', {
      filename: 'bracket.step',
      inlineContent: 'ISO-10303-21;...',
    });
    assert.equal(inlineStep.ok, false);
    if (!inlineStep.ok) {
      assert.equal(inlineStep.refusal.code, MCP_PROFILE_REFUSAL_CODES.BINARY_INLINE_FORBIDDEN);
    }

    const caps = reportCapabilities(SAMPLE_CATALOG, 'verification');
    assert.deepEqual(caps.available, ['cad_capabilities', 'analyze_fea']);
    assert.equal(caps.unavailable.length, 1);
    assert.equal(caps.unavailable[0].name, 'gpu_pathtrace');
  });
});

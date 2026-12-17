import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCli } from '../src/cli.ts';
import { createMcpDispatcher } from '../src/mcp.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';
import {
  DOMAIN_SKILL_CATALOG,
  DOMAIN_SKILL_TOPICS,
  buildMcpPrintConfig,
  listDomainSkills,
  readDomainSkill,
  readMasterSkillIndex,
  resolveSkillFilePath,
} from '../src/skills.ts';

const PKG_ROOT = resolve(import.meta.dirname, '..');

test('Issue #3382: every modular domain skill in DOMAIN_SKILL_CATALOG exists on disk and is packed in @barocss/cad-cli', () => {
  assert.ok(Object.isFrozen(DOMAIN_SKILL_CATALOG));
  assert.ok(Object.isFrozen(DOMAIN_SKILL_TOPICS));
  assert.equal(DOMAIN_SKILL_CATALOG.length, 11);

  const pkg = JSON.parse(readFileSync(resolve(PKG_ROOT, 'package.json'), 'utf8')) as { files?: string[] };
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('skills'), 'package.json files must include "skills"');

  const master = readMasterSkillIndex();
  assert.ok(master.includes('skill_reference'), 'master SKILL.md must document skill_reference');

  for (const entry of listDomainSkills()) {
    const abs = resolveSkillFilePath(entry.relativePath);
    assert.ok(abs && existsSync(abs), `missing skill file for topic "${entry.topic}": ${entry.relativePath}`);
    assert.ok(entry.relativePath.startsWith('skills/'), `skill path must live under skills/: ${entry.relativePath}`);
    const loaded = readDomainSkill(entry.topic);
    assert.equal(loaded.ok, true, `readDomainSkill("${entry.topic}") must succeed`);
    if (loaded.ok) {
      assert.ok(loaded.markdown.trim().startsWith('# BaroCSS CAD'), `${entry.topic} markdown must have a heading`);
      assert.ok(loaded.markdown.length >= 200, `${entry.topic} markdown should be concise & substantive`);
    }
    assert.ok(master.includes(`\`${entry.topic}\``), `master SKILL.md index must list topic "${entry.topic}"`);
  }

  // Verify npm pack --dry-run includes SKILL.md and all 11 domain skill files in the published tarball:
  const pack = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: PKG_ROOT, encoding: 'utf8' });
  assert.equal(pack.status, 0, `npm pack --dry-run failed: ${pack.stderr}`);
  const parsed = JSON.parse(pack.stdout) as Array<{ files: Array<{ path: string }> }>;
  const packedPaths = new Set(parsed[0].files.map(f => f.path));
  assert.ok(packedPaths.has('skills/barocss-cad/SKILL.md'), 'tarball must include master SKILL.md');
  for (const entry of DOMAIN_SKILL_CATALOG) {
    assert.ok(packedPaths.has(entry.relativePath), `tarball must include ${entry.relativePath}`);
  }
});

test('Issue #3382: MCP skill_reference lists index, loads each domain skill, and refuses unknown topics cleanly', async () => {
  const schema = STRUCTURED_MCP_TOOLS.find(t => t.name === 'skill_reference');
  assert.ok(schema, 'STRUCTURED_MCP_TOOLS must include skill_reference');
  assert.equal(schema.annotations.readOnlyHint, true);

  const dispatcher = await createMcpDispatcher();

  // 1. No args -> returns full index
  const idxResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'skill_reference', arguments: {} },
  });
  const idxBody = (idxResp?.result as { isError: boolean; structuredContent: Record<string, unknown> });
  assert.equal(idxBody.isError, false);
  assert.equal(idxBody.structuredContent.ok, true);
  assert.equal(idxBody.structuredContent.mode, 'index');
  const skills = idxBody.structuredContent.skills as Array<{ topic: string }>;
  assert.equal(skills.length, DOMAIN_SKILL_CATALOG.length);
  assert.deepEqual(skills.map(s => s.topic), [...DOMAIN_SKILL_TOPICS]);
  assert.equal(typeof idxBody.structuredContent.indexMarkdown, 'string');

  // 2. Load specific domain topic (sheet-metal, fea-cae & drawings)
  for (const topic of ['sheet-metal', 'fea-cae', 'drawings'] as const) {
    const resp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'skill_reference', arguments: { topic } },
    });
    const body = (resp?.result as { isError: boolean; structuredContent: Record<string, unknown> });
    assert.equal(body.isError, false);
    assert.equal(body.structuredContent.mode, 'topic');
    assert.equal(body.structuredContent.topic, topic);
    assert.ok(typeof body.structuredContent.markdown === 'string' && body.structuredContent.markdown.length > 100);
  }

  // 3. Unknown topic -> typed UNKNOWN_SKILL refusal listing availableTopics
  const badResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'skill_reference', arguments: { topic: 'nonexistent-topic' } },
  });
  const badBody = (badResp?.result as { isError: boolean; structuredContent: { ok: boolean; refusal: { code: string; details?: { availableTopics?: string[] } } } });
  assert.equal(badBody.isError, true);
  assert.equal(badBody.structuredContent.ok, false);
  assert.equal(badBody.structuredContent.refusal.code, 'UNKNOWN_SKILL');
  assert.deepEqual(badBody.structuredContent.refusal.details?.availableTopics, [...DOMAIN_SKILL_TOPICS]);
});

test('Issue #3382: barocss-cad mcp --print-config emits ready-to-paste Claude, Cursor, and Codex snippets', async () => {
  const allCfg = buildMcpPrintConfig({ client: 'all', command: 'barocss-cad', workspaceDir: PKG_ROOT });
  assert.equal(allCfg.schema, 'barocss-cad-mcp-config');
  assert.equal(allCfg.ok, true);
  assert.ok(allCfg.configs.claude && allCfg.configs.cursor && allCfg.configs.codex);
  assert.deepEqual(JSON.parse(allCfg.configs.claude.json).mcpServers['barocss-cad'].command, 'barocss-cad');
  assert.ok(allCfg.configs.codex.toml.includes('[mcp_servers.barocss_cad]'));
  assert.ok(allCfg.configs.codex.toml.includes('--workspace'));

  // Run via runCli capturing stdout:
  let captured = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await runCli(['mcp', '--print-config', '--client', 'cursor']);
    assert.equal(code, 0);
  } finally {
    process.stdout.write = origWrite;
  }
  const printed = JSON.parse(captured) as ReturnType<typeof buildMcpPrintConfig>;
  assert.equal(printed.client, 'cursor');
  assert.ok(printed.configs.cursor?.targetFile === '.cursor/mcp.json');
  assert.equal(printed.configs.claude, undefined);
  assert.equal(printed.configs.codex, undefined);

  // Invalid client exits 2
  const badCode = await runCli(['mcp', '--print-config', '--client', 'unknown']);
  assert.equal(badCode, 2);
});

test('Issue #3733: mechanical-verification domain skill loads via skill_reference with stage gates, fail-fast, and revision re-run rules', async () => {
  assert.ok(DOMAIN_SKILL_TOPICS.includes('mechanical-verification'));

  const loaded = readDomainSkill('mechanical-verification');
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;

  const md = loaded.markdown;
  assert.ok(md.includes('Stage-Gate Pipeline'), 'must document ordered stage-gate pipeline');
  assert.ok(md.includes('Fail-Fast Rule'), 'must document stop-on-failure fail-fast rule');
  assert.ok(md.includes('Revision-Change Invalidation'), 'must document revision-change invalidation & pre-manufacturing re-run rule');
  for (const tool of ['export_snapshot', 'check', 'analyze_tolerance', 'analyze_fea', 'analyze_thermal', 'analyze_dfm', 'export_step', 'import_step', 'compare_bodies', 'doc_save']) {
    assert.ok(md.includes(`\`${tool}\``), `must map MCP tool ${tool}`);
  }
  for (const refTopic of ['checking', 'tolerances', 'fea-cae', 'dfm-printing', 'assemblies', 'exchange']) {
    assert.ok(md.includes(`\`${refTopic}\``), `must cross-reference domain ${refTopic}`);
  }

  const schema = STRUCTURED_MCP_TOOLS.find(t => t.name === 'skill_reference');
  assert.ok(schema, 'STRUCTURED_MCP_TOOLS must include skill_reference');
  const topicProp = (schema.inputSchema.properties as Record<string, { enum?: string[] }>).topic;
  assert.ok(Array.isArray(topicProp.enum) && topicProp.enum.includes('mechanical-verification'));

  const dispatcher = await createMcpDispatcher();
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3733,
    method: 'tools/call',
    params: { name: 'skill_reference', arguments: { topic: 'mechanical-verification' } },
  });
  const body = (resp?.result as { isError: boolean; structuredContent: Record<string, unknown> });
  assert.equal(body.isError, false);
  assert.equal(body.structuredContent.ok, true);
  assert.equal(body.structuredContent.mode, 'topic');
  assert.equal(body.structuredContent.topic, 'mechanical-verification');
  assert.equal(body.structuredContent.markdown, md);
});

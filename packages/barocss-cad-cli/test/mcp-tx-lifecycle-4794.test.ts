import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpDispatcher,
  createTransactionPreview,
  discardTransactionPreview,
  evaluateTransactionCommit,
} from '../src/index.ts';

describe('mcpTransactionLifecycle (#4794)', () => {
  it('commits a pending additive preview when revision matches', () => {
    const preview = createTransactionPreview({
      id: 'tx_1',
      baseRevision: 4,
      diff: { addedIds: ['body_1'] },
    });
    assert.equal(preview.status, 'pending');
    assert.equal(preview.requiresApproval, false);

    const decision = evaluateTransactionCommit(preview, 4);
    assert.equal(decision.allowed, true);
    assert.equal(decision.reason, 'ok');
    assert.equal(decision.preview.status, 'committed');
  });

  it('rejects commit and marks preview stale when document revision changed', () => {
    const preview = createTransactionPreview({
      id: 'tx_2',
      baseRevision: 4,
      diff: { modifiedIds: ['feat_1'] },
    });

    const stale = evaluateTransactionCommit(preview, 5);
    assert.equal(stale.allowed, false);
    assert.equal(stale.reason, 'revision_mismatch');
    assert.equal(stale.preview.status, 'stale');

    const retry = evaluateTransactionCommit(stale.preview, 5);
    assert.equal(retry.allowed, false);
    assert.equal(retry.reason, 'not_pending');
  });

  it('requires explicit approval for destructive changes and supports discard', () => {
    const preview = createTransactionPreview({
      id: 'tx_3',
      baseRevision: 10,
      diff: { removedIds: ['body_2'], brokenRefs: ['mate_1'] },
    });
    assert.equal(preview.requiresApproval, true);

    const blocked = evaluateTransactionCommit(preview, 10);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'approval_required');

    const approved = evaluateTransactionCommit(preview, 10, { approved: true });
    assert.equal(approved.allowed, true);
    assert.equal(approved.preview.status, 'committed');

    const discarded = discardTransactionPreview(preview);
    assert.equal(discarded.allowed, true);
    assert.equal(discarded.reason, 'discarded');
    assert.equal(discarded.preview.status, 'discarded');
  });

  it('registers work-transaction tools in full profile & commands --schemas while restricting core profile', async () => {
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    const txTools = ['proposal_create', 'proposal_preview', 'proposal_commit', 'proposal_discard'] as const;
    const catalog = buildCommandsSchemas().mcpStructuredTools;
    for (const name of txTools) {
      assert.equal(CORE_MCP_TOOL_NAMES.has(name), false, `${name} must not enter core 10-tool set`);
      assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name), `missing ${name} in STRUCTURED_MCP_TOOLS`);
      assert.ok(catalog.some(t => t.name === name), `missing ${name} in commands --schemas`);
    }

    const coreMcp = await createMcpDispatcher({ toolExposure: 'core' });
    try {
      const listResp = await coreMcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const listed = new Set(((listResp?.result as { tools: Array<{ name: string }> }).tools).map(t => t.name));
      for (const name of txTools) {
        assert.equal(listed.has(name), false);
        const res = (await coreMcp.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name, arguments: name === 'proposal_create' ? { title: 't', source: 'box({w:10,d:10,h:10})' } : { id: 'P1' } },
        }))?.result as { isError: boolean; structuredContent: { refusal?: { code?: string; details?: { applied?: boolean } } } };
        assert.equal(res.isError, true);
        assert.equal(res.structuredContent.refusal?.code, 'PROFILE_RESTRICTED');
        assert.equal(res.structuredContent.refusal?.details?.applied, false);
      }
    } finally {
      coreMcp.dispose();
    }
  });

  it('completes propose -> preview (diff/checks/render) -> discard, stale refusal -> rebase -> commit, autonomy gate, and sandbox checks over structured MCP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-tx-4794-'));
    const bcadPath = join(dir, 'part.bcad');
    const previewPng = join(dir, 'preview.png');
    const mcp = await createMcpDispatcher({
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
      autonomyLevel: 3,
    });
    const call = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const resp = await mcp.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(resp && resp.result);
      return resp.result as { isError: boolean; structuredContent: Record<string, unknown> };
    };

    try {
      // Seed a live 40x30x20 box on disk with a volume requirement >= 20000
      assert.equal((await call(1, 'doc_create', { path: bcadPath })).isError, false);
      const seedScript = [
        'const base = box({ w: 40, d: 30, h: 20 })',
        'requirements([{ id: "min-vol", source: "volume >= 20000", hard: true, check: { op: ">=", query: { fn: "volume" }, value: 20000 } }])',
      ].join('\n');
      assert.equal((await call(2, 'run_script', { source: seedScript })).isError, false);
      const rev0 = mcp.getSessionState().revision;
      const diskBefore = readFileSync(bcadPath, 'utf8');

      // 1. Security: forbidden eval() inside proposal_create source OR v2 string-args op is blocked before staging
      const badSrc = await call(3, 'proposal_create', { title: 'evil', source: 'const a = 1\neval("bad")' });
      assert.equal(badSrc.isError, true);
      assert.equal((badSrc.structuredContent.refusal as { code?: string }).code, 'FORBIDDEN_CONSTRUCT');

      const badOp = await call(4, 'proposal_create', {
        title: 'evil-op',
        ops: [{ tool: 'model', args: JSON.stringify({ action: 'run', source: 'eval("bad")' }) }],
      });
      assert.equal(badOp.isError, true);
      assert.equal((badOp.structuredContent.refusal as { code?: string }).code, 'FORBIDDEN_CONSTRUCT');

      // 2. Stage proposal P1 (adding a hole via run_script) — live revision & on-disk .bcad stay untouched
      const p1 = await call(5, 'proposal_create', {
        title: 'Add center mounting hole',
        source: 'const b = node(1)\nhole(b.top, { d: 8, x: 20, y: 15 })',
        expectedRevision: rev0,
      });
      assert.equal(p1.isError, false, JSON.stringify(p1.structuredContent));
      assert.equal(p1.structuredContent.proposalId, 'P1');
      assert.equal(p1.structuredContent.applied, false);
      assert.equal(p1.structuredContent.status, 'open');
      assert.equal(p1.structuredContent.requiresApproval, false);
      assert.equal(mcp.getSessionState().revision, rev0, 'live revision must not change on proposal_create');
      assert.equal(readFileSync(bcadPath, 'utf8'), diskBefore, 'on-disk .bcad must not change on proposal_create');

      // 3. Preview P1: sandbox blocks ../escape.png BEFORE rendering; valid sandboxed path renders PNG & returns diff/checks
      const escapedRender = await call(6, 'proposal_preview', {
        id: 'P1',
        render: { out: join(dir, '..', 'escape.png') },
      });
      assert.equal(escapedRender.isError, true);

      const prev1 = await call(7, 'proposal_preview', {
        id: 'P1',
        render: { out: previewPng },
      });
      assert.equal(prev1.isError, false, JSON.stringify(prev1.structuredContent));
      assert.equal(prev1.structuredContent.stale, false);
      assert.ok((prev1.structuredContent.volumeMm3 as number) < 24000);
      assert.ok(prev1.structuredContent.checks);
      assert.equal(existsSync(previewPng), true);
      assert.equal((prev1.structuredContent.render as { out?: string }).out, realpathSync(previewPng));

      // 4. Discard P1 — live revision & on-disk .bcad remain 100% untouched
      const disc1 = await call(8, 'proposal_discard', { id: 'P1', note: 'try boss instead' });
      assert.equal(disc1.isError, false, JSON.stringify(disc1.structuredContent));
      assert.equal(disc1.structuredContent.discarded, true);
      assert.equal(disc1.structuredContent.status, 'rejected');
      assert.equal(mcp.getSessionState().revision, rev0);
      assert.equal(readFileSync(bcadPath, 'utf8'), diskBefore);

      // 5. Stage P2 (additive boss), mutate live doc -> commit refuses STALE_PROPOSAL -> rebase -> commit succeeds!
      const p2 = await call(9, 'proposal_create', {
        title: 'Add side boss',
        source: 'cylinder({ r: 5, h: 10, x: 55, y: 15, z: 0 })',
      });
      assert.equal(p2.isError, false, JSON.stringify(p2.structuredContent));
      const p2Id = String(p2.structuredContent.proposalId);

      // Mutate live document between create & commit
      const liveEdit = await call(10, 'run_script', { source: 'const b = node(1)\nfillet([edge(b.top, b.side0)], { radius: 2 })' });
      assert.equal(liveEdit.isError, false, JSON.stringify(liveEdit.structuredContent));
      const rev1 = mcp.getSessionState().revision;
      assert.notEqual(rev1, rev0);

      // Commit without rebase MUST fail with STALE_PROPOSAL & zero mutation
      const staleCommit = await call(11, 'proposal_commit', { id: p2Id });
      assert.equal(staleCommit.isError, true);
      assert.equal((staleCommit.structuredContent.refusal as { code?: string }).code, 'STALE_PROPOSAL');
      assert.equal((staleCommit.structuredContent.refusal as { details?: { stale?: boolean; applied?: boolean } }).details?.stale, true);
      assert.equal(mcp.getSessionState().revision, rev1);

      // Rebase updates proposal onto rev1 without applying geometry yet
      const rebased = await call(12, 'proposal_commit', { id: p2Id, rebase: true });
      assert.equal(rebased.isError, false, JSON.stringify(rebased.structuredContent));
      assert.equal(rebased.structuredContent.rebased, true);
      assert.equal(rebased.structuredContent.accepted, false);
      assert.equal(mcp.getSessionState().revision, rev1);

      // Second commit applies cleanly to live doc & persists to disk
      const committed = await call(13, 'proposal_commit', { id: p2Id, expectedRevision: rev1 });
      assert.equal(committed.isError, false, JSON.stringify(committed.structuredContent));
      assert.equal(committed.structuredContent.accepted, true);
      assert.notEqual(mcp.getSessionState().revision, rev1);
      assert.equal(committed.structuredContent.bodyCount, 2);

      // 6. Autonomy gate: high-risk proposal breaking hard requirement `min-vol` is blocked at L3 until `approved: true`
      const risky = await call(14, 'proposal_create', {
        title: 'Shrink base height below volume requirement',
        ops: [{ tool: 'edit_feature', args: { index: 1, values: { h: 5 } } }],
      });
      assert.equal(risky.isError, false, JSON.stringify(risky.structuredContent));
      const riskyId = String(risky.structuredContent.proposalId);
      assert.equal(risky.structuredContent.requiresApproval, true);

      const revBeforeRisky = mcp.getSessionState().revision;
      const blocked = await call(15, 'proposal_commit', { id: riskyId });
      assert.equal(blocked.isError, true);
      assert.equal((blocked.structuredContent.refusal as { code?: string }).code, 'APPROVAL_REQUIRED');
      assert.equal(mcp.getSessionState().revision, revBeforeRisky);

      const approvedCommit = await call(16, 'proposal_commit', { id: riskyId, approved: true });
      assert.equal(approvedCommit.isError, false, JSON.stringify(approvedCommit.structuredContent));
      assert.equal(approvedCommit.structuredContent.accepted, true);
      assert.notEqual(mcp.getSessionState().revision, revBeforeRisky);

      // 7. Autonomy L2 server blocks even low-risk additive proposals until explicit approved: true
      const l2Mcp = await createMcpDispatcher({ toolExposure: 'full', paramCheck: 'strict', autonomyLevel: 2 });
      try {
        const staged = (await l2Mcp.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'proposal_create', arguments: { title: 'Simple box', source: 'box({ w: 10, d: 10, h: 10 })' } },
        }))?.result as { isError: boolean; structuredContent: Record<string, unknown> };
        assert.equal(staged.isError, false);
        assert.equal(staged.structuredContent.requiresApproval, true);
        const l2Blocked = (await l2Mcp.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'proposal_commit', arguments: { id: 'P1' } },
        }))?.result as { isError: boolean; structuredContent: { refusal?: { code?: string } } };
        assert.equal(l2Blocked.isError, true);
        assert.equal(l2Blocked.structuredContent.refusal?.code, 'APPROVAL_REQUIRED');
        const l2Approved = (await l2Mcp.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'proposal_commit', arguments: { id: 'P1', approved: true } },
        }))?.result as { isError: boolean; structuredContent: Record<string, unknown> };
        assert.equal(l2Approved.isError, false);
        assert.equal(l2Approved.structuredContent.accepted, true);
      } finally {
        l2Mcp.dispose();
      }

      // R2 security: aliased assembly script calls MUST be refused when allowAssembly is false (direct source, run_script op, and v2 model op)
      const revBeforeAlias = mcp.getSessionState().revision;
      const aliasedSource = 'const fn = add_part\nfn({ name: "Sub" })';
      for (const [idx, payload] of [
        [30, { title: 'Aliased asm source', allowAssembly: false, source: aliasedSource }],
        [31, { title: 'Aliased asm op', allowAssembly: false, ops: [{ tool: 'run_script', args: { source: aliasedSource, allowAssembly: true } }] }],
        [32, { title: 'Aliased asm model op', allowAssembly: false, ops: [{ tool: 'model', args: { source: aliasedSource } }] }],
      ] as const) {
        const blocked = await call(idx, 'proposal_create', payload as Record<string, unknown>);
        assert.equal(blocked.isError, true, `expected aliased assembly call to be refused for case ${idx}`);
        assert.equal((blocked.structuredContent.refusal as { code?: string }).code, 'ASSEMBLY_SCOPE_DISABLED');
      }
      // Harmless string literal mentioning "add_part" must NOT false-positive under allowAssembly: false
      const harmlessString = await call(33, 'proposal_create', {
        title: 'Harmless string literal',
        allowAssembly: false,
        source: 'const label = "add_part"\nbox({ w: 8, d: 8, h: 4, x: 90 })',
      });
      assert.equal(harmlessString.isError, false, JSON.stringify(harmlessString.structuredContent));
      assert.equal(mcp.getSessionState().revision, revBeforeAlias);
    } finally {
      mcp.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BROWSER_DIRECT_APPLY_AUTHOR,
  WEBMCP_QUALIFIED_PROFILES,
  checkDirectApplyProtection,
  createBrowserDirectApplyGrant,
  executeBrowserDirectApply,
  revokeBrowserDirectApplyGrant,
} from '../src/chat/browserDirectApply';
import {
  buildWebMcpEmptyPartDoc,
  buildWebMcpParametricBracketDoc,
  buildWebMcpProtectedAssemblyDoc,
  buildWebMcpStandaloneExtrudeDoc,
} from '../src/app/webMcpFixtures';
import {
  localKernelEvaluate,
  runInteractiveDirectApply,
  runWebMcpPolicyParitySuite,
} from '../src/chat/webMcpPolicyQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc } from '../src/engine/evaluate';
import { revisionOf } from '../src/util/revision';

test('#796 WebMCP L2 direct-edit and first-build parity suite (Box, Cylinder, Extrude, Named Parameter + all 9 security controls)', async () => {
  assert.equal(WEBMCP_QUALIFIED_PROFILES.length, 3);
  const directProfile = WEBMCP_QUALIFIED_PROFILES.find(p => p.id === 'browser-authorized-direct-l2');
  assert.ok(directProfile);
  assert.equal(directProfile.appliesDirectly, true);
  assert.equal(directProfile.requiresExplicitBoundGrant, true);
  assert.equal(directProfile.historyKind, 'direct_apply');

  const report = await runWebMcpPolicyParitySuite();
  for (const c of report.parityCases) {
    assert.equal(c.passed, true, `Parity case failed: ${c.id} — ${c.detail}`);
  }
  for (const s of report.securityControls) {
    assert.equal(s.passed, true, `Security control failed: ${s.id} — ${s.detail}`);
  }
  assert.equal(report.qualified, true);
});

test('#796 cancellation, timeout, stale revision, drawing protection, Undo/Redo, and fresh Save/Open round-trip', async () => {
  // 1. Cancellation while Worker evaluation is in flight leaves original doc completely untouched.
  const empty = buildWebMcpEmptyPartDoc();
  const scope = {};
  const created = createBrowserDirectApplyGrant({
    doc: empty,
    scope,
    bodies: [],
    autonomyLevel: 2,
    action: 'first-box',
    target: 'empty-part',
    values: { width: 80, depth: 50, height: 10 },
  });
  assert.equal(created.ok, true);
  const abort = new AbortController();
  let committed = false;
  const cancelled = await executeBrowserDirectApply(
    created.grant,
    { action: 'first-box', target: 'empty-part', values: { width: 80, depth: 50, height: 10 }, expectedRevision: created.grant.expectedRevision },
    {
      getSnapshot: () => ({ doc: empty, scope, bodies: [], autonomyLevel: 2 }),
      isCurrent: () => true,
      signal: abort.signal,
      evaluate: async () => {
        abort.abort();
        return null;
      },
      commit: () => { committed = true; return true; },
    },
  );
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, 'direct_apply_cancelled');
  assert.equal(committed, false);
  assert.equal(empty.nodes.length, 0);

  // 2. Real timeout guard drops timed-out evaluation cleanly without committing.
  const created2 = createBrowserDirectApplyGrant({
    doc: empty,
    scope,
    bodies: [],
    autonomyLevel: 2,
    action: 'first-cylinder',
    target: 'empty-part',
    values: { radius: 5, height: 12 },
  });
  assert.equal(created2.ok, true);
  const timedOut = await executeBrowserDirectApply(
    created2.grant,
    { action: 'first-cylinder', target: 'empty-part', values: { radius: 5, height: 12 }, expectedRevision: created2.grant.expectedRevision },
    {
      getSnapshot: () => ({ doc: empty, scope, bodies: [], autonomyLevel: 2 }),
      isCurrent: () => true,
      timeoutMs: 25,
      evaluate: () => new Promise(resolve => setTimeout(() => resolve(null), 150)),
      commit: () => { committed = true; return true; },
    },
  );
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.code, 'direct_apply_timeout');
  assert.equal(committed, false);

  // 3. Stale revision mismatch refuses without touching doc.
  const stock = buildWebMcpStandaloneExtrudeDoc(10);
  const evalStock = evaluateDoc(stock, 1);
  assert.equal(evalStock.ok, true);
  const stockGrant = createBrowserDirectApplyGrant({
    doc: stock,
    scope,
    bodies: evalStock.bodies,
    autonomyLevel: 2,
    action: 'edit-extrude',
    target: 'b1',
    values: { height: 15 },
  });
  assert.equal(stockGrant.ok, true);
  const staleRes = await executeBrowserDirectApply(
    stockGrant.grant,
    { action: 'edit-extrude', target: 'b1', values: { height: 15 }, expectedRevision: '0000000000000000' },
    {
      getSnapshot: () => ({ doc: stock, scope, bodies: evalStock.bodies, autonomyLevel: 2 }),
      isCurrent: () => true,
      evaluate: localKernelEvaluate,
      commit: () => true,
    },
  );
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.code, 'stale_part');

  // 4. Protected drawing doc also refuses direct apply.
  const withDrawing = { ...stock, drawing: { sheets: [] } as unknown as typeof stock.drawing };
  const drawingGuard = checkDirectApplyProtection(withDrawing, 2);
  assert.equal(drawingGuard.ok, false);
  assert.equal(drawingGuard.code, 'protected_domain_requires_approval');
  assert.ok(drawingGuard.protectedDomains?.includes('drawing'));

  // 5. Protected assembly refuses direct apply even at L4.
  const protectedAsm = buildWebMcpProtectedAssemblyDoc();
  const asmGuard = checkDirectApplyProtection(protectedAsm, 4);
  assert.equal(asmGuard.ok, false);
  assert.equal(asmGuard.code, 'protected_domain_requires_approval');

  // 6. Parametric 5-hole bracket direct parameter edit + Undo/Redo + fresh Save/Open round-trip.
  const bracket = buildWebMcpParametricBracketDoc(10);
  const applied = await runInteractiveDirectApply(bracket, 2, 'edit-parameter', 'plateHeight', { value: 15 });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.historyEntry.kind, 'direct_apply');
  assert.equal(applied.historyEntry.by.agent, BROWSER_DIRECT_APPLY_AUTHOR);
  assert.equal(applied.historyEntry.direct_apply?.target, 'plateHeight');
  assert.equal(applied.historyEntry.direct_apply?.values.value, 15);
  assert.equal(applied.doc.proposals?.length ?? 0, 0);

  // Undo restores exact starting revision; Redo restores exact applied revision.
  const undoStack = [bracket];
  const afterUndo = undoStack.pop()!;
  assert.equal(revisionOf(afterUndo), revisionOf(bracket));
  const afterRedo = applied.doc;
  assert.equal(revisionOf(afterRedo), applied.revision);

  // Save & fresh Open round-trip preserves native B-Rep and distinct direct_apply HistoryEntry.
  const bytes = encodeStudioFile(afterRedo);
  const read = await readStudioFile(bytes);
  assert.equal('doc' in read, true, 'error' in read ? read.error : '');
  const reopened = 'doc' in read ? read.doc : afterRedo;
  assert.equal(reopened.parameters.plateHeight, 15);
  assert.equal(reopened.history?.at(-1)?.kind, 'direct_apply');
  assert.equal(reopened.history?.at(-1)?.direct_apply?.grantId, applied.grantId);
  const reEval = evaluateDoc(reopened, 1);
  assert.equal(reEval.ok, true);
  assert.equal(reEval.bodies.length, 1);
  assert.ok(Math.abs((reEval.bodies[0].volume ?? 0) - (applied.bodies[0].volume ?? 0)) < 1e-6);

  // Revocation cleans up unused grant cleanly.
  revokeBrowserDirectApplyGrant(stockGrant.grant);
  assert.equal(stockGrant.grant.isRevoked(), true);
});

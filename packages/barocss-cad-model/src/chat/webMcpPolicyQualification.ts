// Issue #796: Real B-Rep browser-vs-stdio parity suite & interactive runner for
// WebMCP L2 direct-edit and first-build policy parity.
import {
  buildWebMcpEmptyPartDoc,
  buildWebMcpParametricBracketDoc,
  buildWebMcpProtectedAssemblyDoc,
  buildWebMcpStandaloneExtrudeDoc,
} from '../app/webMcpFixtures';
import {
  BROWSER_DIRECT_APPLY_AUTHOR,
  WEBMCP_QUALIFIED_PROFILES,
  checkDirectApplyProtection,
  createBrowserDirectApplyGrant,
  executeBrowserDirectApply,
  revokeBrowserDirectApplyGrant,
  type BrowserDirectApplyAction,
  type BrowserDirectApplyOutcome,
  type BrowserDirectApplyValues,
} from './browserDirectApply';
import type { ChatState, Evaluate } from './toolKit';
import type { StudioDoc } from '../doc/types';
import { encodeStudioFile, readStudioFile } from '../engine/container';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { revisionOf } from '../util/revision';

export interface WebMcpDocInspection {
  readonly revision: string;
  readonly volume: number;
  readonly faces: number;
  readonly bodyCount: number;
  readonly firstBodyKey?: string;
}

/** Inspect live StudioDoc B-Rep metrics and revision through curated `@barocss/cad-model/chat` barrel. */
export function inspectWebMcpDocState(doc: StudioDoc): WebMcpDocInspection {
  const ev = evaluateDoc(doc, 1);
  const bodies = ev.ok ? ev.bodies : [];
  return {
    revision: revisionOf(doc),
    volume: bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0),
    faces: bodies.reduce((sum, b) => sum + (b.mesh?.faces?.length ?? 0), 0),
    bodyCount: bodies.length,
    firstBodyKey: bodies[0]?.key,
  };
}

/** Local synchronous-backed Evaluate adapter using the real @barocss/cad kernel (`evaluateDoc`). */
export const localKernelEvaluate: Evaluate = async (doc, screwWinding) => {
  return evaluateDoc(doc, 1, 8, false, screwWinding);
};

export interface WebMcpParityCaseResult {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface WebMcpPolicyParityReport {
  readonly qualified: boolean;
  readonly profileCount: number;
  readonly parityCases: readonly WebMcpParityCaseResult[];
  readonly securityControls: readonly WebMcpParityCaseResult[];
  readonly summary: string;
}

function nativePartShape(doc: StudioDoc) {
  return {
    nodes: doc.nodes,
    outputs: doc.outputs,
    parameters: doc.parameters,
  };
}

/**
 * Execute one Studio-interactive user-authorized bound direct-apply action against the live document.
 * Returns the updated StudioDoc (with distinct `direct_apply` HistoryEntry) or refusal details.
 */
export async function runInteractiveDirectApply(
  doc: StudioDoc,
  autonomyLevel: 1 | 2 | 3 | 4,
  action: BrowserDirectApplyAction,
  target: string,
  values: BrowserDirectApplyValues,
): Promise<BrowserDirectApplyOutcome> {
  const evaluated = evaluateDoc(doc, 1);
  const bodies: BodyResult[] = evaluated.ok ? evaluated.bodies : [];
  const scope = {};
  const created = createBrowserDirectApplyGrant({
    doc,
    scope,
    bodies,
    autonomyLevel,
    action,
    target,
    values,
  });
  if (!created.ok) {
    return { ok: false, applied: false, code: created.code, message: created.message, protectedDomains: created.protectedDomains };
  }
  const grant = created.grant;
  let committed: StudioDoc | undefined;
  return executeBrowserDirectApply(
    grant,
    {
      action,
      target,
      values: values as Readonly<Record<string, unknown>>,
      expectedRevision: grant.expectedRevision,
    },
    {
      getSnapshot: () => ({ doc, scope, bodies, autonomyLevel }),
      isCurrent: () => true,
      evaluate: localKernelEvaluate,
      commit: nextDoc => {
        committed = nextDoc;
        return Boolean(committed);
      },
    },
  );
}

/**
 * Full real-kernel #796 WebMCP L2 direct-edit & first-build policy parity + security control suite.
 * Compares browser authorized direct-apply L2, browser reviewed proposal + Accept, and file-bound stdio L2
 * across Box, Cylinder, Extrude height, and Named Parameter fixtures, plus all 7 security/protection controls.
 */
export async function runWebMcpPolicyParitySuite(): Promise<WebMcpPolicyParityReport> {
  const { acceptProposal, proposeBrowserBox, proposeBrowserCylinder, proposeBrowserExtrude, runTool } = await import('./tools');
  const parityCases: WebMcpParityCaseResult[] = [];
  const securityControls: WebMcpParityCaseResult[] = [];

  // 1. First-build Box (80 x 50 x 10 = 40,000 mm³): browser direct L2 === stdio L2 === browser reviewed Accept
  {
    const empty = buildWebMcpEmptyPartDoc();
    const rev = revisionOf(empty);
    const stdioState: ChatState = { doc: empty, bodies: [] };
    const stdioOut = await runTool(
      stdioState,
      'features',
      { action: 'command', command: 'box', values: { w: 80, d: 50, h: 10, x: 0, y: 0, z: 0 }, expectedRevision: rev },
      localKernelEvaluate,
    );
    const directOut = await runInteractiveDirectApply(empty, 2, 'first-box', 'empty-part', { width: 80, depth: 50, height: 10 });
    const propOut = await proposeBrowserBox({ doc: empty, bodies: [], approvalRequired: true }, { width: 80, depth: 50, height: 10, expectedRevision: rev }, localKernelEvaluate);
    const propId = propOut.state.doc.proposals?.at(-1)?.id;
    const acceptedOut = propId ? await acceptProposal(propOut.state, propId, localKernelEvaluate, { by: { agent: 'user' } }) : undefined;

    const volDirect = directOut.ok ? directOut.bodies[0]?.volume ?? 0 : 0;
    const nativeMatchStdio = directOut.ok && !stdioOut.isError &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape(stdioOut.state.doc));
    const nativeMatchProposal = directOut.ok && Boolean(acceptedOut && 'state' in acceptedOut) &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape((acceptedOut as { state: ChatState }).state.doc));
    const hasDistinctHistory = directOut.ok &&
      directOut.historyEntry.kind === 'direct_apply' &&
      directOut.historyEntry.by.agent === BROWSER_DIRECT_APPLY_AUTHOR &&
      directOut.historyEntry.direct_apply?.authorizedBy === 'user' &&
      (directOut.doc.proposals?.length ?? 0) === 0;
    const ok = directOut.ok && nativeMatchStdio && nativeMatchProposal && hasDistinctHistory && Math.abs(volDirect - 40_000) < 1e-6;
    parityCases.push({
      id: 'first-box-parity',
      label: 'First Box 80×50×10 parity (Direct L2 === Stdio L2 === Proposal Accept)',
      passed: ok,
      detail: ok ? `40,000.0 mm³ · native identical · history=${directOut.ok ? directOut.historyId : 'none'}` : 'First Box parity mismatch',
    });
  }

  // 2. First-build Cylinder (R5 x 12 = 942.477796 mm³)
  {
    const empty = buildWebMcpEmptyPartDoc();
    const rev = revisionOf(empty);
    const expectedVol = Math.PI * 25 * 12;
    const stdioOut = await runTool(
      { doc: empty, bodies: [] },
      'features',
      { action: 'command', command: 'cylinder', values: { r: 5, h: 12, x: 0, y: 0, z: 0 }, expectedRevision: rev },
      localKernelEvaluate,
    );
    const directOut = await runInteractiveDirectApply(empty, 2, 'first-cylinder', 'empty-part', { radius: 5, height: 12 });
    const propOut = await proposeBrowserCylinder({ doc: empty, bodies: [], approvalRequired: true }, { radius: 5, height: 12, expectedRevision: rev }, localKernelEvaluate);
    const propId = propOut.state.doc.proposals?.at(-1)?.id;
    const acceptedOut = propId ? await acceptProposal(propOut.state, propId, localKernelEvaluate, { by: { agent: 'user' } }) : undefined;

    const volDirect = directOut.ok ? directOut.bodies[0]?.volume ?? 0 : 0;
    const nativeMatch = directOut.ok && !stdioOut.isError && Boolean(acceptedOut && 'state' in acceptedOut) &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape(stdioOut.state.doc)) &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape((acceptedOut as { state: ChatState }).state.doc));
    const ok = directOut.ok && nativeMatch && Math.abs(volDirect - expectedVol) < 1e-3 && directOut.historyEntry.kind === 'direct_apply';
    parityCases.push({
      id: 'first-cylinder-parity',
      label: 'First Cylinder R5×12 parity (Direct L2 === Stdio L2 === Proposal Accept)',
      passed: ok,
      detail: ok ? `${volDirect.toFixed(3)} mm³ · native identical · history=${directOut.ok ? directOut.historyId : 'none'}` : 'First Cylinder parity mismatch',
    });
  }

  // 3. Standalone Extrude height edit (10 -> 15 mm, 40,000 -> 60,000 mm³) + Save/Open round-trip
  {
    const stock = buildWebMcpStandaloneExtrudeDoc(10);
    const evalStock = evaluateDoc(stock, 1);
    const stockBodies = evalStock.ok ? evalStock.bodies : [];
    const rev = revisionOf(stock);
    const stdioOut = await runTool(
      { doc: stock, bodies: stockBodies },
      'features',
      { action: 'edit', index: 1, values: { h: 15 }, expectedRevision: rev },
      localKernelEvaluate,
    );
    const directOut = await runInteractiveDirectApply(stock, 2, 'edit-extrude', 'b1', { height: 15 });
    const propOut = await proposeBrowserExtrude({ doc: stock, bodies: stockBodies, approvalRequired: true }, { body: 'b1', height: 15, expectedRevision: rev }, localKernelEvaluate);
    const propId = propOut.state.doc.proposals?.at(-1)?.id;
    const acceptedOut = propId ? await acceptProposal(propOut.state, propId, localKernelEvaluate, { by: { agent: 'user' } }) : undefined;

    let reopenOk = false;
    if (directOut.ok) {
      const encoded = encodeStudioFile(directOut.doc);
      const read = await readStudioFile(encoded);
      if ('doc' in read) {
        const reopened = read.doc;
        const reEval = evaluateDoc(reopened, 1);
        const reVol = reEval.ok ? reEval.bodies[0]?.volume ?? 0 : 0;
        reopenOk =
          JSON.stringify(nativePartShape(reopened)) === JSON.stringify(nativePartShape(directOut.doc)) &&
          reopened.history?.at(-1)?.kind === 'direct_apply' &&
          reopened.history?.at(-1)?.direct_apply?.grantId === directOut.grantId &&
          Math.abs(reVol - 60_000) < 1e-6;
      }
    }
    const volDirect = directOut.ok ? directOut.bodies[0]?.volume ?? 0 : 0;
    const nativeMatch = directOut.ok && !stdioOut.isError && Boolean(acceptedOut && 'state' in acceptedOut) &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape(stdioOut.state.doc)) &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape((acceptedOut as { state: ChatState }).state.doc));
    const ok = directOut.ok && nativeMatch && reopenOk && Math.abs(volDirect - 60_000) < 1e-6;
    parityCases.push({
      id: 'extrude-edit-parity',
      label: 'Extrude height 10→15 mm parity + Save/Open round-trip',
      passed: ok,
      detail: ok ? '60,000.0 mm³ · stdio & proposal identical · fresh Open preserved direct_apply' : 'Extrude parity/reopen failed',
    });
  }

  // 4. Named Parameter edit on complex parametric bracket (`plateHeight: 10 -> 15 mm`, keeping hard requirement passing)
  {
    const bracket = buildWebMcpParametricBracketDoc(10);
    const evalBracket = evaluateDoc(bracket, 1);
    const bracketBodies = evalBracket.ok ? evalBracket.bodies : [];
    const stdioOut = await runTool(
      { doc: bracket, bodies: bracketBodies },
      'features',
      { action: 'parameters', set: { plateHeight: 15 } },
      localKernelEvaluate,
    );
    const directOut = await runInteractiveDirectApply(bracket, 2, 'edit-parameter', 'plateHeight', { value: 15 });
    const volBefore = bracketBodies[0]?.volume ?? 0;
    const volAfter = directOut.ok ? directOut.bodies[0]?.volume ?? 0 : 0;
    const nativeMatch = directOut.ok && !stdioOut.isError &&
      JSON.stringify(nativePartShape(directOut.doc)) === JSON.stringify(nativePartShape(stdioOut.state.doc));
    const ok = directOut.ok && nativeMatch && volAfter > volBefore + 15_000 && directOut.historyEntry.direct_apply?.target === 'plateHeight';
    parityCases.push({
      id: 'parameter-edit-parity',
      label: 'Named parameter plateHeight 10→15 mm on 5-hole bracket (Direct L2 === Stdio L2)',
      passed: ok,
      detail: ok ? `${volBefore.toFixed(0)} → ${volAfter.toFixed(0)} mm³ · hard req PASS · native identical` : 'Parameter parity failed',
    });
  }

  // --- Security & Policy Negative Controls ---
  const empty = buildWebMcpEmptyPartDoc();
  const emptyScope = {};

  // S1: L1 Review All refusal
  {
    const res = createBrowserDirectApplyGrant({
      doc: empty,
      scope: emptyScope,
      bodies: [],
      autonomyLevel: 1,
      action: 'first-box',
      target: 'empty-part',
      values: { width: 80, depth: 50, height: 10 },
    });
    const ok = !res.ok && res.code === 'l1_review_all_requires_approval';
    securityControls.push({
      id: 'l1-refusal',
      label: 'L1 Review All refuses direct-apply',
      passed: ok,
      detail: ok ? res.code : 'L1 was not blocked',
    });
  }

  // S2: Bound value tamper refusal + S3: One-use consumption refusal
  {
    const created = createBrowserDirectApplyGrant({
      doc: empty,
      scope: emptyScope,
      bodies: [],
      autonomyLevel: 2,
      action: 'first-box',
      target: 'empty-part',
      values: { width: 80, depth: 50, height: 10 },
    });
    let tamperBlocked = false;
    let oneUseBlocked = false;
    if (created.ok) {
      const grant = created.grant;
      const tampered = await executeBrowserDirectApply(
        grant,
        { action: 'first-box', target: 'empty-part', values: { width: 90, depth: 50, height: 10 }, expectedRevision: grant.expectedRevision },
        { getSnapshot: () => ({ doc: empty, scope: emptyScope, bodies: [], autonomyLevel: 2 }), isCurrent: () => true, evaluate: localKernelEvaluate, commit: () => true },
      );
      tamperBlocked = !tampered.ok && tampered.code === 'grant_values_mismatch' && !grant.isUsed();

      const first = await executeBrowserDirectApply(
        grant,
        { action: 'first-box', target: 'empty-part', values: { width: 80, depth: 50, height: 10 }, expectedRevision: grant.expectedRevision },
        { getSnapshot: () => ({ doc: empty, scope: emptyScope, bodies: [], autonomyLevel: 2 }), isCurrent: () => true, evaluate: localKernelEvaluate, commit: () => true },
      );
      const second = await executeBrowserDirectApply(
        grant,
        { action: 'first-box', target: 'empty-part', values: { width: 80, depth: 50, height: 10 }, expectedRevision: grant.expectedRevision },
        { getSnapshot: () => ({ doc: empty, scope: emptyScope, bodies: [], autonomyLevel: 2 }), isCurrent: () => true, evaluate: localKernelEvaluate, commit: () => true },
      );
      oneUseBlocked = first.ok && !second.ok && second.code === 'grant_consumed';
    }
    securityControls.push({
      id: 'value-binding',
      label: 'Tampered values (90 vs authorized 80 mm) refused',
      passed: tamperBlocked,
      detail: tamperBlocked ? 'grant_values_mismatch' : 'tamper not blocked',
    });
    securityControls.push({
      id: 'one-use-grant',
      label: 'Second execution on consumed one-use grant refused',
      passed: oneUseBlocked,
      detail: oneUseBlocked ? 'grant_consumed' : 'reuse not blocked',
    });
  }

  // S4: Explicit revocation refusal
  {
    const created = createBrowserDirectApplyGrant({
      doc: empty,
      scope: emptyScope,
      bodies: [],
      autonomyLevel: 2,
      action: 'first-box',
      target: 'empty-part',
      values: { width: 80, depth: 50, height: 10 },
    });
    let ok = false;
    if (created.ok) {
      revokeBrowserDirectApplyGrant(created.grant);
      const res = await executeBrowserDirectApply(
        created.grant,
        { action: 'first-box', target: 'empty-part', values: { width: 80, depth: 50, height: 10 }, expectedRevision: created.grant.expectedRevision },
        { getSnapshot: () => ({ doc: empty, scope: emptyScope, bodies: [], autonomyLevel: 2 }), isCurrent: () => true, evaluate: localKernelEvaluate, commit: () => true },
      );
      ok = !res.ok && res.code === 'grant_revoked';
    }
    securityControls.push({
      id: 'revocation',
      label: 'User revocation retires grant immediately',
      passed: ok,
      detail: ok ? 'grant_revoked' : 'revocation failed',
    });
  }

  // S5: Late-result drop when a second empty file with the SAME revision is opened mid-evaluation!
  {
    const docA = buildWebMcpEmptyPartDoc();
    const docB = buildWebMcpEmptyPartDoc();
    const scopeA = {};
    const scopeB = {};
    const created = createBrowserDirectApplyGrant({
      doc: docA,
      scope: scopeA,
      bodies: [],
      autonomyLevel: 2,
      action: 'first-box',
      target: 'empty-part',
      values: { width: 80, depth: 50, height: 10 },
    });
    let currentDoc = docA;
    let currentScope: object = scopeA;
    let commitCalled = false;
    let ok = false;
    if (created.ok) {
      const slowEval: Evaluate = async (candidate, screwWinding) => {
        currentDoc = docB;
        currentScope = scopeB;
        return localKernelEvaluate(candidate, screwWinding);
      };
      const res = await executeBrowserDirectApply(
        created.grant,
        { action: 'first-box', target: 'empty-part', values: { width: 80, depth: 50, height: 10 }, expectedRevision: created.grant.expectedRevision },
        {
          getSnapshot: () => ({ doc: currentDoc, scope: currentScope, bodies: [], autonomyLevel: 2 }),
          isCurrent: () => true,
          evaluate: slowEval,
          commit: () => { commitCalled = true; return true; },
        },
      );
      ok = !res.ok && res.code === 'stale_part' && !commitCalled && docA.nodes.length === 0 && docB.nodes.length === 0;
    }
    securityControls.push({
      id: 'late-result-doc-swap',
      label: 'Same-revision replacement file opened mid-eval drops late result',
      passed: ok,
      detail: ok ? 'stale_part · 0 commits · both docs intact' : 'late result leaked',
    });
  }

  // S6: Protected domains refusal (assembly, mates, locked boundaries, drawing)
  {
    const assemblyDoc = buildWebMcpProtectedAssemblyDoc();
    const res = checkDirectApplyProtection(assemblyDoc, 2);
    const hasAll = !res.ok && res.code === 'protected_domain_requires_approval' &&
      Boolean(res.protectedDomains?.includes('assembly')) &&
      Boolean(res.protectedDomains?.includes('mates')) &&
      Boolean(res.protectedDomains?.includes('locked boundaries')) &&
      Boolean(res.protectedDomains?.includes('locked part'));
    securityControls.push({
      id: 'protected-domains',
      label: 'Protected assembly/mates/locked-boundary domains require approval',
      passed: hasAll,
      detail: hasAll && !res.ok ? `${res.protectedDomains?.join(', ')}` : 'protected domain missed',
    });
  }

  // S7: Hard-risk requirement violation refusal (`plateHeight: 10 -> 4 mm` breaks hard `R-MIN-VOL >= 28,000 mm³`)
  {
    const bracket = buildWebMcpParametricBracketDoc(10);
    const res = await runInteractiveDirectApply(bracket, 2, 'edit-parameter', 'plateHeight', { value: 4 });
    const ok = !res.ok && res.code === 'hard_risk_requires_approval';
    securityControls.push({
      id: 'hard-risk-refusal',
      label: 'Edit breaking hard requirement (plateHeight=4 mm) refused',
      passed: ok,
      detail: ok ? 'hard_risk_requires_approval (R-MIN-VOL)' : 'hard requirement break was not blocked',
    });
  }

  const allPassed = parityCases.every(c => c.passed) && securityControls.every(c => c.passed);
  return {
    qualified: allPassed,
    profileCount: WEBMCP_QUALIFIED_PROFILES.length,
    parityCases,
    securityControls,
    summary: `${parityCases.filter(c => c.passed).length}/${parityCases.length} parity · ${securityControls.filter(c => c.passed).length}/${securityControls.length} controls · ${WEBMCP_QUALIFIED_PROFILES.length} profiles`,
  };
}

import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool } from '@barocss/cad-agent/tools';
import {
  acceptProposal,
  agentMayNotAccept,
  changeOf,
  checkSpec,
  documentRevision,
  factsOf,
  isEmptyDiff,
  previewProposal,
  proposalIsStale,
  proposalRevisionOf,
  rebaseProposal,
  rejectProposal,
  requirementEvidenceRevision,
  treeDiff,
  verifyReferences,
} from '@barocss/cad-model/chat';
import {
  COOPERATIVE_SEQUENCE_REFUSAL_CODES,
  declareCooperativeSequence,
  readRobot,
  verifyCooperativeSequence,
  type CooperativeTaskSequence,
  type CooperativeWorkcellSpec,
} from '@barocss/cad-model/robot';
import { renderViews } from '@barocss/cad-agent/views';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { validateRunScriptRequest } from '../runScriptContract.ts';
import { writeAtomicBytes } from '../refusal.ts';
import {
  type McpSession,
  type McpToolCallResult,
  MAX_SESSION_CHECKPOINTS,
  summarizeBodiesVolume,
  commitSessionDoc,
  evalForSession,
  makeSessionBaseState,
  toolOk,
  toolRefusal,
  isRecord,
  checkExpectedRevision,
  scopePath,
} from './sessionHelpers.ts';

export async function handleTransactionsTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult | null> {
  const evaluate = evalForSession();
  switch (name) {
  case 'proposal_create': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `proposal_create is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'proposal_create', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) {
      return toolRefusal({ code: 'VALUE', message: 'proposal_create requires a non-empty string "title".' });
    }
    const revBefore = revisionOf(session.doc);
    const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
      });
    }

    const allowAssembly = args.allowAssembly === true;
    const validateScriptSource = (src: string) => {
      const check = validateRunScriptRequest(
        { source: src, dryRun: false, profile: session.toolExposure, allowAssembly },
        revBefore,
      );
      if (!check.ok && check.rejection) {
        return toolRefusal({
          code: check.rejection.code.toUpperCase(),
          message: check.rejection.message,
          details: { line: check.rejection.line, atomic: true, applied: false, rolledBack: true },
        });
      }
      return null;
    };
    const opsList: Array<Record<string, unknown>> = [];
    if (Array.isArray(args.ops)) {
      for (const op of args.ops) {
        if (!isRecord(op)) {
          return toolRefusal({ code: 'VALUE', message: 'Each item in `ops` must be an object { tool, args, opId? }.' });
        }
        let parsedOpArgs: Record<string, unknown> | null = isRecord(op.args) ? op.args : null;
        if (!parsedOpArgs && typeof op.args === 'string' && op.args.trim().startsWith('{')) {
          try {
            const candidate: unknown = JSON.parse(op.args.trim());
            if (isRecord(candidate)) parsedOpArgs = candidate;
          } catch { /* let runOps report invalid JSON */ }
        }
        const isScriptOp =
          op.tool === 'run_script' ||
          op.tool === 'model' ||
          (op.tool === 'history' &&
            (parsedOpArgs?.action === 'run' || parsedOpArgs?.action === 'run_script'));
        if (isScriptOp) {
          if (typeof parsedOpArgs?.source === 'string') {
            const bad = validateScriptSource(parsedOpArgs.source);
            if (bad) return bad;
          }
          opsList.push({
            ...op,
            args: {
              ...(parsedOpArgs ?? {}),
              allowAssembly,
            },
          });
          continue;
        }
        opsList.push(op);
      }
    }
    if (typeof args.source === 'string' && args.source.trim().length > 0) {
      const bad = validateScriptSource(args.source);
      if (bad) return bad;
      opsList.push({ tool: 'run_script', args: { source: args.source, allowAssembly } });
    }
    if (opsList.length === 0) {
      return toolRefusal({ code: 'VALUE', message: 'proposal_create requires non-empty `ops` and/or `source`.' });
    }

    const baseState = makeSessionBaseState(session);
    const proposeArgs: Record<string, unknown> = {
      title,
      ops: opsList,
      ...(typeof args.plan === 'string' ? { plan: args.plan } : {}),
      ...(Array.isArray(args.requirements) ? { requirements: args.requirements } : {}),
    };
    const out = await dispatchTool(baseState, 'propose', proposeArgs, evaluate);
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(out.content) as Record<string, unknown>; } catch { /* plain text */ }
    if (out.isError) {
      return toolRefusal({
        code: 'PROPOSAL_CREATE_FAILED',
        message: typeof payload.error === 'string' ? payload.error : out.content,
        details: { atomic: true, applied: false, rolledBack: true },
      });
    }
    const proposalId = String(payload.proposal ?? '');
    const stored = out.state.doc.proposals?.find(p => p.id === proposalId);
    if (!stored) {
      return toolRefusal({ code: 'PROPOSAL_CREATE_FAILED', message: 'Proposal was not recorded on document.' });
    }

    // Stage proposal in session memory only — live geometry, revisionOf(doc), and on-disk .bcad stay untouched.
    session.doc = out.state.doc;
    session.chatState = out.state;

    const approvalReason = agentMayNotAccept(stored, session.autonomyLevel);
    return toolOk({
      ok: true,
      proposalId: stored.id,
      proposalRevision: proposalRevisionOf(stored),
      baseRevision: revBefore,
      baseDocumentRevision: documentRevision(session.doc),
      status: stored.status,
      applied: false,
      summary: stored.summary,
      diff: payload.diff ?? {},
      change: payload.change ?? {},
      checks: (payload.checks as Record<string, unknown> | undefined) ?? stored.checks ?? null,
      brokenReferences: Array.isArray(payload.broken_references) ? payload.broken_references : [],
      risk: stored.risk,
      requiresApproval: approvalReason !== null,
      approvalReason,
    });
  }

  case 'proposal_preview': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `proposal_preview is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'proposal_preview', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const liveEvidenceRev = requirementEvidenceRevision(session.doc);
    const liveRev = revisionOf(session.doc);
    const targetId = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : null;

    if (!targetId) {
      const list = (session.doc.proposals ?? []).filter(p => args.all === true || p.status === 'open');
      return toolOk({
        ok: true,
        currentRevision: liveRev,
        proposals: list.map(p => {
          const reason = p.status === 'open' ? agentMayNotAccept(p, session.autonomyLevel) : null;
          return {
            proposalId: p.id,
            title: p.title,
            status: p.status,
            stale: proposalIsStale(p, liveEvidenceRev),
            summary: p.summary,
            opsCount: p.ops.length,
            risk: p.risk,
            checks: p.checks ?? null,
            requiresApproval: reason !== null,
            approvalReason: reason,
            ...(p.status === 'open' ? { proposalRevision: proposalRevisionOf(p) } : {}),
          };
        }),
      });
    }

    // Enforce file-scope sandbox BEFORE any evaluation or rendering when render.out is requested.
    const renderOpts = isRecord(args.render) ? args.render : null;
    let safeRenderOut: string | null = null;
    if (renderOpts && typeof renderOpts.out === 'string' && renderOpts.out.trim()) {
      safeRenderOut = scopePath(session, renderOpts.out.trim());
    }

    const proposal = session.doc.proposals?.find(p => p.id === targetId);
    if (!proposal) {
      return toolRefusal({
        code: 'PROPOSAL_NOT_FOUND',
        message: `No proposal "${targetId}" in active document.`,
        details: { proposalId: targetId },
      });
    }

    const stale = proposalIsStale(proposal, liveEvidenceRev);
    const approvalReason = proposal.status === 'open' ? agentMayNotAccept(proposal, session.autonomyLevel) : null;
    if (proposal.status !== 'open' || stale) {
      return toolOk({
        ok: true,
        proposalId: proposal.id,
        status: proposal.status,
        stale,
        baseRevision: proposal.base,
        currentRevision: liveRev,
        summary: proposal.summary,
        diff: {},
        change: {},
        checks: proposal.checks ?? null,
        brokenReferences: [],
        risk: proposal.risk,
        requiresApproval: approvalReason !== null,
        approvalReason,
        bodyCount: 0,
        volumeMm3: null,
        render: null,
      });
    }

    const baseState = makeSessionBaseState(session);
    const preview = await previewProposal(baseState, targetId, evaluate);
    if ('error' in preview) {
      return toolRefusal({
        code: 'PROPOSAL_PREVIEW_FAILED',
        message: preview.error,
        details: { proposalId: targetId },
      });
    }

    const diff = treeDiff(session.doc, preview.doc);
    const change = changeOf(factsOf(session.doc, baseState.bodies), factsOf(preview.doc, preview.bodies));
    const refs = await verifyReferences(preview.doc, preview.bodies, evaluate);
    const brokenReferences = [
      ...refs.problems.map(pr => ({
        where: pr.where,
        name: pr.name,
        ...(pr.candidates.length ? { could_be: pr.candidates } : { gone: true }),
      })),
      ...refs.changes.map(ch => ({ where: ch.where, name: ch.was, now: ch.now })),
    ];

    let checks: Record<string, unknown> | null = (proposal.checks as unknown as Record<string, unknown> | undefined) ?? null;
    if (session.doc.requirements?.length || preview.doc.requirements?.length) {
      const beforeCheck = await checkSpec(session.doc, baseState.bodies, evaluate);
      const afterCheck = await checkSpec(preview.doc, preview.bodies, evaluate);
      const flipped = [...afterCheck.outcomes].filter(
        ([reqId, o]) => (beforeCheck.outcomes.get(reqId)?.status ?? 'unknown') !== o.status,
      );
      checks = {
        before: { pass: beforeCheck.summary.pass, fail: beforeCheck.summary.fail, unknown: beforeCheck.summary.unknown },
        after: { pass: afterCheck.summary.pass, fail: afterCheck.summary.fail, unknown: afterCheck.summary.unknown },
        newly_failing: flipped.filter(([, o]) => o.status === 'fail').map(([reqId]) => reqId),
        newly_passing: flipped.filter(([, o]) => o.status === 'pass').map(([reqId]) => reqId),
      };
    }

    const stats = summarizeBodiesVolume(preview.bodies);
    let renderSummary: Record<string, unknown> | null = null;
    let inlineImages: Array<{ data: string; mimeType?: string }> | undefined;
    if (renderOpts && preview.bodies.length > 0) {
      const rendered = await renderViews(preview.doc, preview.bodies, evaluate, {
        ...(Array.isArray(renderOpts.highlight)
          ? { highlight: renderOpts.highlight.filter((x): x is string => typeof x === 'string') }
          : {}),
        ...(typeof renderOpts.labels === 'string' && ['none', 'faces', 'edges', 'both'].includes(renderOpts.labels)
          ? { labels: renderOpts.labels as 'none' | 'faces' | 'edges' | 'both' }
          : {}),
      });
      if (typeof rendered === 'string') {
        return toolRefusal({ code: 'RENDER_FAILED', message: rendered, details: { proposalId: targetId } });
      }
      const pngBytes = Buffer.from(rendered.image, 'base64');
      const savedRenderPath = safeRenderOut ? writeAtomicBytes(safeRenderOut, pngBytes).path : null;
      const includeInline = !savedRenderPath || renderOpts.includeInline === true;
      renderSummary = {
        imageSha256: rendered.imageSha256,
        bytes: pngBytes.byteLength,
        out: savedRenderPath,
        views: rendered.views,
      };
      if (includeInline) {
        inlineImages = [{ data: rendered.image, mimeType: 'image/png' }];
      }
    }

    const payload = {
      ok: true,
      proposalId: proposal.id,
      status: proposal.status,
      stale: false,
      baseRevision: proposal.base,
      currentRevision: liveRev,
      summary: proposal.summary,
      diff,
      change,
      checks,
      brokenReferences,
      risk: proposal.risk,
      requiresApproval: approvalReason !== null,
      approvalReason,
      bodyCount: stats.bodyCount,
      volumeMm3: stats.volumeMm3,
      render: renderSummary,
    };
    return toolOk(payload, inlineImages ? { textSummary: payload, images: inlineImages } : undefined);
  }

  case 'proposal_commit': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `proposal_commit is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'proposal_commit', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const targetId = typeof args.id === 'string' ? args.id.trim() : '';
    if (!targetId) {
      return toolRefusal({ code: 'VALUE', message: 'proposal_commit requires a non-empty string "id".' });
    }
    const revBefore = revisionOf(session.doc);
    const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: { ...(revRefusal.details ?? {}), proposalId: targetId, atomic: true, applied: false, rolledBack: true },
      });
    }

    const proposal = session.doc.proposals?.find(p => p.id === targetId);
    if (!proposal) {
      return toolRefusal({
        code: 'PROPOSAL_NOT_FOUND',
        message: `No proposal "${targetId}" in active document.`,
        details: { proposalId: targetId, atomic: true, applied: false },
      });
    }
    if (proposal.status !== 'open') {
      return toolRefusal({
        code: 'PROPOSAL_NOT_OPEN',
        message: `Proposal "${targetId}" is already ${proposal.status}.`,
        details: { proposalId: targetId, status: proposal.status, atomic: true, applied: false },
      });
    }

    const baseState = makeSessionBaseState(session);
    const approved = args.approved === true;
    const stale = proposalIsStale(proposal, requirementEvidenceRevision(session.doc));
    if (stale) {
      if (args.rebase !== true) {
        return toolRefusal({
          code: 'STALE_PROPOSAL',
          message: `Proposal "${targetId}" is stale because the live document changed after staging. Rebase it with rebase: true (or create a fresh proposal) and inspect proposal_preview before committing.`,
          details: {
            proposalId: targetId,
            stale: true,
            baseRevision: proposal.base,
            currentRevision: revBefore,
            atomic: true,
            applied: false,
            rolledBack: true,
          },
        });
      }
      const rebased = await rebaseProposal(
        baseState,
        targetId,
        evaluate,
        { agent: approved ? 'user' : 'mcp' },
      );
      if ('error' in rebased) {
        return toolRefusal({
          code: 'REBASE_FAILED',
          message: rebased.error,
          details: { proposalId: targetId, stale: true, atomic: true, applied: false, rolledBack: true },
        });
      }
      // Rebase refreshes proposal metadata in memory only; live geometry stays untouched until explicit commit.
      session.doc = rebased.state.doc;
      session.chatState = rebased.state;
      const updated = rebased.state.doc.proposals!.find(p => p.id === targetId)!;
      const rebasedApproval = agentMayNotAccept(updated, session.autonomyLevel);
      return toolOk({
        ok: true,
        proposalId: targetId,
        accepted: false,
        rebased: true,
        revisionBefore: revBefore,
        revisionAfter: revBefore,
        digest: digestOf(session.doc),
        diff: rebased.made.diff,
        change: rebased.made.change,
        checks: updated.checks ?? null,
        brokenReferences: rebased.made.broken,
        risk: updated.risk,
        requiresApproval: rebasedApproval !== null,
        approvalReason: rebasedApproval,
        savedPath: session.docPath,
      });
    }

    const approvalReason = agentMayNotAccept(proposal, session.autonomyLevel);
    if (approvalReason !== null && !approved) {
      return toolRefusal({
        code: 'APPROVAL_REQUIRED',
        message: approvalReason,
        details: {
          proposalId: targetId,
          autonomyLevel: session.autonomyLevel,
          risk: proposal.risk,
          atomic: true,
          applied: false,
          rolledBack: true,
        },
      });
    }

    const leaveOut = Array.isArray(args.leaveOut)
      ? args.leaveOut.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const accepted = await acceptProposal(baseState, targetId, evaluate, {
      by: { agent: approved ? 'user' : 'mcp' },
      ...(leaveOut.length ? { leaveOut } : {}),
    });
    if ('error' in accepted) {
      return toolRefusal({
        code: accepted.stale ? 'STALE_PROPOSAL' : 'PROPOSAL_COMMIT_FAILED',
        message: accepted.error,
        details: { proposalId: targetId, stale: Boolean(accepted.stale), atomic: true, applied: false, rolledBack: true },
      });
    }

    const finalized = commitSessionDoc(session, accepted.state.doc, { bodies: accepted.state.bodies });
    const stats = summarizeBodiesVolume(finalized.bodies);
    return toolOk({
      ok: true,
      proposalId: targetId,
      accepted: true,
      rebased: false,
      revisionBefore: revBefore,
      revisionAfter: finalized.revision,
      digest: finalized.digest,
      bodyCount: stats.bodyCount,
      volumeMm3: stats.volumeMm3,
      leftOut: accepted.leftOut,
      savedPath: finalized.path,
    });
  }

  case 'proposal_discard': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `proposal_discard is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'proposal_discard', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const targetId = typeof args.id === 'string' ? args.id.trim() : '';
    if (!targetId) {
      return toolRefusal({ code: 'VALUE', message: 'proposal_discard requires a non-empty string "id".' });
    }
    const note = typeof args.note === 'string' ? args.note : undefined;
    const discarded = rejectProposal(session.doc, targetId, note, 'mcp');
    if ('error' in discarded) {
      return toolRefusal({
        code: 'PROPOSAL_DISCARD_FAILED',
        message: discarded.error,
        details: { proposalId: targetId, atomic: true, applied: false },
      });
    }
    // Record rejection in session memory only — live geometry, revisionOf(doc), and on-disk .bcad stay untouched.
    session.doc = discarded;
    session.chatState = { ...session.chatState, doc: discarded };
    return toolOk({
      ok: true,
      proposalId: targetId,
      status: 'rejected',
      discarded: true,
      revision: revisionOf(session.doc),
    });
  }

  case 'checkpoint_create': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `checkpoint_create is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'checkpoint_create', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const cpName = typeof args.name === 'string' ? args.name.trim() : '';
    if (!cpName || cpName === 'current' || cpName === '__proto__' || cpName === 'constructor' || cpName === 'prototype') {
      return toolRefusal({
        code: 'VALUE',
        message: 'checkpoint_create requires a valid non-empty name (cannot be "current" or a reserved prototype key).',
      });
    }
    const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
    if (revRefusal) return toolRefusal(revRefusal);

    const existingKeys = Object.keys(session.tx.checkpoints).filter(k => k !== cpName);
    const kept = existingKeys.slice(-(MAX_SESSION_CHECKPOINTS - 1));
    const nextCheckpoints = Object.create(null) as Record<string, StudioDoc>;
    for (const k of kept) nextCheckpoints[k] = session.tx.checkpoints[k];
    nextCheckpoints[cpName] = session.doc;
    session.tx = { ...session.tx, checkpoints: nextCheckpoints };

    return toolOk({
      ok: true,
      name: cpName,
      revision: revisionOf(session.doc),
      documentRevision: documentRevision(session.doc),
      featureCount: session.doc.nodes.length,
      checkpoints: Object.keys(session.tx.checkpoints),
    });
  }

  case 'checkpoint_diff': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `checkpoint_diff is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'checkpoint_diff', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const fromName = typeof args.from === 'string' && args.from.trim() ? args.from.trim() : 'current';
    const toName = typeof args.to === 'string' && args.to.trim() ? args.to.trim() : 'current';
    const resolveCp = (label: string): StudioDoc | undefined => {
      if (label === 'current') return session.doc;
      return Object.prototype.hasOwnProperty.call(session.tx.checkpoints, label)
        ? session.tx.checkpoints[label]
        : undefined;
    };
    const fromDoc = resolveCp(fromName);
    const toDoc = resolveCp(toName);
    if (!fromDoc || !toDoc) {
      const missing = !fromDoc ? fromName : toName;
      return toolRefusal({
        code: 'CHECKPOINT_NOT_FOUND',
        message: `No checkpoint "${missing}". Available: ${Object.keys(session.tx.checkpoints).join(', ') || 'none'}.`,
        details: { missing, checkpoints: Object.keys(session.tx.checkpoints) },
      });
    }
    const fromEv = evaluateDoc(fromDoc, 0, 8, false);
    const toEv = evaluateDoc(toDoc, 0, 8, false);
    const diff = treeDiff(fromDoc, toDoc);
    const change = changeOf(
      factsOf(fromDoc, fromEv.ok ? fromEv.bodies : []),
      factsOf(toDoc, toEv.ok ? toEv.bodies : []),
    );
    return toolOk({
      ok: true,
      from: fromName,
      to: toName,
      fromRevision: revisionOf(fromDoc),
      toRevision: revisionOf(toDoc),
      empty: isEmptyDiff(diff),
      diff,
      change,
    });
  }

  case 'checkpoint_restore': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `checkpoint_restore is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'checkpoint_restore', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const cpName = typeof args.name === 'string' ? args.name.trim() : '';
    if (!cpName) {
      return toolRefusal({ code: 'VALUE', message: 'checkpoint_restore requires a non-empty checkpoint "name".' });
    }
    const targetDoc = Object.prototype.hasOwnProperty.call(session.tx.checkpoints, cpName)
      ? session.tx.checkpoints[cpName]
      : undefined;
    if (!targetDoc) {
      return toolRefusal({
        code: 'CHECKPOINT_NOT_FOUND',
        message: `No checkpoint "${cpName}". Available: ${Object.keys(session.tx.checkpoints).join(', ') || 'none'}.`,
        details: { name: cpName, checkpoints: Object.keys(session.tx.checkpoints) },
      });
    }
    const revBefore = revisionOf(session.doc);
    const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: { ...(revRefusal.details ?? {}), name: cpName, atomic: true, applied: false },
      });
    }
    const dryRun = args.dryRun === true;
    const diff = treeDiff(session.doc, targetDoc);
    if (dryRun) {
      return toolOk({
        ok: true,
        name: cpName,
        dryRun: true,
        restored: false,
        revisionBefore: revBefore,
        revisionAfter: revBefore,
        digest: digestOf(session.doc),
        diff,
        savedPath: session.docPath,
      });
    }
    const finalized = commitSessionDoc(session, targetDoc);
    return toolOk({
      ok: true,
      name: cpName,
      dryRun: false,
      restored: true,
      revisionBefore: revBefore,
      revisionAfter: finalized.revision,
      digest: finalized.digest,
      diff,
      savedPath: finalized.path,
    });
  }

  case 'robot_sequence_declare': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `robot_sequence_declare is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'robot_sequence_declare', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    const revBefore = revisionOf(session.doc);
    const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
      });
    }
    const seqInput = args.sequence as CooperativeTaskSequence;
    const declared = declareCooperativeSequence(session.doc, seqInput);
    if (!declared.ok) {
      return toolRefusal({
        code: declared.refusal.code,
        message: declared.refusal.message,
        details: {
          ...(declared.refusal.stepId ? { stepId: declared.refusal.stepId } : {}),
          ...(declared.refusal.details ?? {}),
          atomic: true,
          applied: false,
        },
      });
    }
    const finalized = commitSessionDoc(session, declared.doc);
    const robotsUsed = [...new Set(declared.sequence.steps.map(s => s.robot))];
    return toolOk({
      ok: true,
      sequenceId: declared.sequence.id,
      stepCount: declared.sequence.steps.length,
      robots: robotsUsed,
      revisionBefore: revBefore,
      revisionAfter: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'robot_sequence_verify': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `robot_sequence_verify is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'robot_sequence_verify', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    let targetSeq: CooperativeTaskSequence | undefined;
    if (isRecord(args.sequence)) {
      targetSeq = args.sequence as unknown as CooperativeTaskSequence;
    } else if (typeof args.sequenceId === 'string' && args.sequenceId.trim()) {
      const wanted = args.sequenceId.trim();
      const stored = readRobot(session.doc.robot).cooperativeSequences ?? [];
      targetSeq = stored.find(s => s.id === wanted);
      if (!targetSeq) {
        return toolRefusal({
          code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.SEQUENCE_NOT_FOUND,
          message: `No cooperative sequence "${wanted}" in active document (available: ${stored.map(s => s.id).join(', ') || 'none'}).`,
          details: { sequenceId: wanted, available: stored.map(s => s.id) },
        });
      }
    } else {
      return toolRefusal({
        code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
        message: 'robot_sequence_verify requires either `sequence` or `sequenceId`.',
      });
    }
    if (!isRecord(args.workcell)) {
      return toolRefusal({
        code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
        message: 'robot_sequence_verify requires a `workcell` object with `robots`.',
      });
    }
    const workcell = args.workcell as unknown as CooperativeWorkcellSpec;
    const report = verifyCooperativeSequence(targetSeq, workcell, {
      ...(typeof args.samplesPerStep === 'number' ? { samplesPerStep: args.samplesPerStep } : {}),
      ...(typeof args.handoffConsistencyTolMm === 'number'
        ? { handoffConsistencyTolMm: args.handoffConsistencyTolMm }
        : {}),
      ...(args.allowConcurrentIndependentSteps === true ? { allowConcurrentIndependentSteps: true } : {}),
    });
    if (report.status === 'REFUSED' && report.refusal) {
      return toolRefusal({
        code: report.refusal.code,
        message: report.refusal.message,
        details: {
          ...(report.refusal.stepId ? { stepId: report.refusal.stepId } : {}),
          ...(report.refusal.details ?? {}),
        },
      });
    }
    return toolOk(report as unknown as Record<string, unknown>);
  }
    default:
      return null;
  }
}

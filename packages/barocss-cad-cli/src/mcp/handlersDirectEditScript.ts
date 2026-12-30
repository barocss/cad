import { featureId } from '@barocss/cad-model/doc/ids';
import {
  applyInstant3dEdit,
  classifyDocEdgeDrag,
  directMoveEdge,
  directMoveFace,
  directResizeCylinder,
  resolveEntityProvenance,
  type DirectMoveEdgeInput,
  type Instant3dParameter,
} from '@barocss/cad-model/engine/directManipulation';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool, type ChatState } from '@barocss/cad-agent/tools';
import { executeModelScript } from '@barocss/cad-model/chat';
import {
  executeDeleteFaceHealAction,
  executeInverseEditAction,
  executePromoteAction,
  type PromoteActionInput,
} from '@barocss/cad-model/app/vefbAgentActions';
import { cadCommandRegistry, type CadCommandCategory } from '@barocss/cad-model/commands/commandRegistry';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { evaluateSinglePass } from '../evalLoop.ts';
import { isRunScriptExposed, validateRunScriptRequest } from '../runScriptContract.ts';
import { toCliRefusal } from '../refusal.ts';
import {
  type McpSession,
  type McpToolCallResult,
  commitSessionDoc,
  evalForSession,
  toolOk,
  toolRefusal,
  isRecord,
  readOptionalVec3,
  readOptionalBodyRef,
  applyScopedPartDoc,
  firstBodyVolume,
  resolvePartScope,
  checkExpectedRevision,
  resolveTargetDoc,
} from './sessionHelpers.ts';

export async function handleDirectEditScriptTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
  rawArgs: unknown,
): Promise<McpToolCallResult | null> {
  const evaluate = evalForSession();
  switch (name) {
  case 'move_edge': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const rawEdge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;
    const rawEdges = Array.isArray(args.edges)
      ? args.edges.filter((e): e is string => typeof e === 'string' && e.trim().length > 0).map(e => e.trim())
      : undefined;
    if (!rawEdge && (!rawEdges || rawEdges.length === 0)) {
      return toolRefusal({ code: 'VALUE', message: 'move_edge requires "edge" or a non-empty "edges" array.' });
    }

    const dragVector = readOptionalVec3(args.dragVector, 'dragVector');
    const offset = readOptionalVec3(args.offset, 'offset');
    const along = readOptionalVec3(args.along, 'along');
    const pivot = readOptionalVec3(args.pivot, 'pivot');
    const axis = readOptionalVec3(args.axis, 'axis');
    const body = readOptionalBodyRef(args.body);
    const rawShape = isRecord(args.shape) && args.shape.kind === 'g2'
      ? { kind: 'g2' as const, ...(typeof args.shape.tension === 'number' ? { tension: args.shape.tension } : {}) }
      : undefined;

    const input: DirectMoveEdgeInput = {
      ...(rawEdge ? { edge: rawEdge } : {}),
      ...(rawEdges ? { edges: rawEdges } : {}),
      ...(body ? { body } : {}),
      ...(dragVector ? { dragVector } : {}),
      ...(typeof args.mode === 'string' ? { mode: args.mode as DirectMoveEdgeInput['mode'] } : {}),
      ...(typeof args.intent === 'string' ? { intent: args.intent as DirectMoveEdgeInput['intent'] } : {}),
      ...(typeof args.amount === 'number' ? { amount: args.amount } : {}),
      ...(offset ? { offset } : {}),
      ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
      ...(typeof args.distanceMM === 'number' ? { distanceMM: args.distanceMM } : {}),
      ...(typeof args.distance2 === 'number' ? { distance2: args.distance2 } : {}),
      ...(typeof args.distance2MM === 'number' ? { distance2MM: args.distance2MM } : {}),
      ...(typeof args.angle === 'number' ? { angle: args.angle } : {}),
      ...(typeof args.angleDeg === 'number' ? { angleDeg: args.angleDeg } : {}),
      ...(typeof args.radius === 'number' ? { radius: args.radius } : {}),
      ...(typeof args.radiusMM === 'number' ? { radiusMM: args.radiusMM } : {}),
      ...(typeof args.targetFace === 'string' && args.targetFace.trim() ? { targetFace: args.targetFace.trim() } : {}),
      ...(along ? { along } : {}),
      ...(pivot ? { pivot } : {}),
      ...(axis ? { axis } : {}),
      ...(typeof args.propagation === 'string' ? { propagation: args.propagation as DirectMoveEdgeInput['propagation'] } : {}),
      ...(args.autoReblend === true ? { autoReblend: true } : {}),
      ...(rawShape ? { shape: rawShape } : {}),
      ...(args.preferChamfer === true ? { preferChamfer: true } : {}),
      ...(args.clamp === true ? { clamp: true } : {}),
    };

    const edited = directMoveEdge(scope.doc, input);
    const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
    if (!candidateEv.ok) {
      return toolRefusal(toCliRefusal(candidateEv.error, 'DIRECT_EDGE_FAILED'));
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
    const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
    const nodeMode = edited.node.kind === 'direct-move-edge' ? edited.node.mode : edited.intent;
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      nodeIndex: edited.nodeIndex,
      featureId: featureId(edited.doc.nodes, edited.nodeIndex),
      mode: nodeMode,
      intent: edited.intent,
      amount: edited.amount,
      ...(edited.classification ? { classification: edited.classification } : {}),
      bodyCount: candidateEv.bodies.length,
      volume: firstBodyVolume(candidateEv.bodies),
      savedPath: finalized.path,
    });
  }

  case 'move_face': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const faces = Array.isArray(args.faces)
      ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim())
      : [];
    if (faces.length === 0) {
      return toolRefusal({ code: 'VALUE', message: 'move_face requires a non-empty "faces" array.' });
    }
    const offset = readOptionalVec3(args.offset, 'offset');
    const body = readOptionalBodyRef(args.body);
    const edited = directMoveFace(scope.doc, {
      faces,
      ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
      ...(offset ? { offset } : {}),
      ...(body ? { body } : {}),
    });
    const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
    if (!candidateEv.ok) {
      return toolRefusal(toCliRefusal(candidateEv.error, 'DIRECT_FACE_FAILED'));
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
    const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      nodeIndex: edited.nodeIndex,
      featureId: featureId(edited.doc.nodes, edited.nodeIndex),
      nodeKind: edited.node.kind,
      amount: edited.amount,
      bodyCount: candidateEv.bodies.length,
      volume: firstBodyVolume(candidateEv.bodies),
      savedPath: finalized.path,
    });
  }

  case 'resize_cylinder': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const faces = Array.isArray(args.faces)
      ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim())
      : [];
    if (faces.length === 0) {
      return toolRefusal({ code: 'VALUE', message: 'resize_cylinder requires a non-empty "faces" array.' });
    }
    if (typeof args.radius !== 'number' || !Number.isFinite(args.radius) || args.radius <= 0) {
      return toolRefusal({ code: 'VALUE', message: 'resize_cylinder requires a positive numeric "radius" in mm.' });
    }
    const body = readOptionalBodyRef(args.body);
    const edited = directResizeCylinder(scope.doc, {
      faces,
      radius: args.radius,
      ...(body ? { body } : {}),
    });
    const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
    if (!candidateEv.ok) {
      return toolRefusal(toCliRefusal(candidateEv.error, 'RESIZE_CYLINDER_FAILED'));
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
    const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      nodeIndex: edited.nodeIndex,
      featureId: featureId(edited.doc.nodes, edited.nodeIndex),
      radius: edited.amount,
      bodyCount: candidateEv.bodies.length,
      volume: firstBodyVolume(candidateEv.bodies),
      savedPath: finalized.path,
    });
  }

  case 'inspect_entity_provenance': {
    const target = await resolveTargetDoc(session, args.path);
    const scope = resolvePartScope(target.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);

    const face = typeof args.face === 'string' && args.face.trim() ? args.face.trim() : undefined;
    const edge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;
    if (!face && !edge) {
      return toolRefusal({ code: 'VALUE', message: 'inspect_entity_provenance requires "face" or "edge".' });
    }
    const evaluated = evaluateDoc(scope.doc, 0, 8, false);
    const provenance = resolveEntityProvenance(
      scope.doc,
      evaluated.ok ? evaluated : undefined,
      face ? { face } : { edge: edge! },
    );
    const dragVector = readOptionalVec3(args.dragVector, 'dragVector');
    let dragClassification: Record<string, unknown> | undefined;
    if (edge && dragVector) {
      const classified = classifyDocEdgeDrag(scope.doc, {
        edge,
        dragVector,
        ...(args.preferChamfer === true ? { preferChamfer: true } : {}),
      });
      dragClassification = classified.classification as unknown as Record<string, unknown>;
    }
    return toolOk({
      ok: true,
      revision: revisionOf(scope.doc),
      entity: {
        ...(provenance.face ? { face: provenance.face } : {}),
        ...(provenance.edge ? { edge: provenance.edge } : {}),
      },
      sources: provenance.sources,
      parameters: provenance.parameters,
      editable: provenance.editable,
      ...(provenance.reason ? { reason: provenance.reason } : {}),
      ...(dragClassification ? { dragClassification } : {}),
    });
  }

  case 'edit_upstream_feature': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'EDIT', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const hasValue = typeof args.value === 'number' && Number.isFinite(args.value);
    const hasDelta = typeof args.delta === 'number' && Number.isFinite(args.delta);
    if (hasValue === hasDelta) {
      return toolRefusal({ code: 'VALUE', message: 'edit_upstream_feature requires exactly one of "value" or "delta".' });
    }

    let targetParam: Instant3dParameter | { readonly nodeIndex: number; readonly path: readonly (string | number)[] };
    const face = typeof args.face === 'string' && args.face.trim() ? args.face.trim() : undefined;
    const edge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;

    if (typeof args.nodeIndex === 'number' && Array.isArray(args.path) && args.path.length > 0) {
      if (!Number.isInteger(args.nodeIndex) || args.nodeIndex < 0) {
        return toolRefusal({ code: 'VALUE', message: 'nodeIndex must be a non-negative integer.' });
      }
      const path = args.path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number');
      if (path.length !== args.path.length) {
        return toolRefusal({ code: 'VALUE', message: 'path entries must be strings or integers.' });
      }
      targetParam = { nodeIndex: args.nodeIndex, path };
    } else if (face || edge) {
      const evaluated = evaluateDoc(scope.doc, 0, 8, false);
      const prov = resolveEntityProvenance(
        scope.doc,
        evaluated.ok ? evaluated : undefined,
        face ? { face } : { edge: edge! },
      );
      if (!prov.editable || prov.parameters.length === 0) {
        return toolRefusal({
          code: 'NOT_EDITABLE',
          message: prov.reason ?? `No editable upstream parameter found for ${face ?? edge}.`,
        });
      }
      const wantedKey = typeof args.parameterKey === 'string' && args.parameterKey.trim()
        ? args.parameterKey.trim()
        : undefined;
      const chosen = wantedKey
        ? prov.parameters.find(p => p.key === wantedKey)
        : prov.parameters[0];
      if (!chosen) {
        return toolRefusal({
          code: 'UNKNOWN_PARAMETER',
          message: `Parameter "${wantedKey}" not found on ${face ?? edge}. Available: ${prov.parameters.map(p => p.key).join(', ')}.`,
        });
      }
      targetParam = chosen;
    } else {
      return toolRefusal({
        code: 'VALUE',
        message: 'edit_upstream_feature requires either "face"/"edge" or explicit "nodeIndex" + "path".',
      });
    }

    const edited = applyInstant3dEdit(
      scope.doc,
      targetParam,
      hasValue ? { value: args.value as number } : { delta: args.delta as number },
    );
    const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
    if (!candidateEv.ok) {
      return toolRefusal(toCliRefusal(candidateEv.error, 'INSTANT3D_EDIT_FAILED'));
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
    const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      nodeCount: edited.doc.nodes.length,
      target: edited.target,
      ...(edited.parameterName ? { parameterName: edited.parameterName } : {}),
      parameter: edited.parameter,
      previous: edited.previous,
      next: edited.next,
      bodyCount: candidateEv.bodies.length,
      volume: firstBodyVolume(candidateEv.bodies),
      savedPath: finalized.path,
    });
  }

  case 'promote_entity': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const body = readOptionalBodyRef(args.body);
    const dryRun = args.dryRun === true;
    const receipt = executePromoteAction(scope.doc, {
      mode: args.mode as PromoteActionInput['mode'],
      ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
      ...(typeof args.face === 'string' ? { face: args.face } : {}),
      ...(typeof args.radius === 'number' ? { radius: args.radius } : {}),
      ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
      ...(typeof args.symmetric === 'boolean' ? { symmetric: args.symmetric } : {}),
      ...(typeof args.angle === 'number' ? { angle: args.angle } : {}),
      ...(args.axis === 'x' || args.axis === 'y' ? { axis: args.axis } : {}),
      ...(Array.isArray(args.axisOrigin) && args.axisOrigin.length === 2
        ? { axisOrigin: [Number(args.axisOrigin[0]), Number(args.axisOrigin[1])] as const }
        : {}),
      ...(typeof args.axisOffsetMm === 'number' ? { axisOffsetMm: args.axisOffsetMm } : {}),
      ...(body ? { body } : {}),
      ...(args.booleanOp === 'new' || args.booleanOp === 'union' || args.booleanOp === 'difference'
        ? { booleanOp: args.booleanOp }
        : {}),
      ...(Array.isArray(args.viewSketches) ? { viewSketches: args.viewSketches.map(Number) } : {}),
      ...(Array.isArray(args.views) ? { views: args.views as PromoteActionInput['views'] } : {}),
      ...(typeof args.autoAlignCenters === 'boolean' ? { autoAlignCenters: args.autoAlignCenters } : {}),
      ...(typeof args.extrusionMarginMM === 'number' ? { extrusionMarginMM: args.extrusionMarginMM } : {}),
      ...(typeof args.softFilletRadius === 'number' ? { softFilletRadius: args.softFilletRadius } : {}),
      dryRun,
    });
    if (!receipt.ok) {
      return toolRefusal(receipt.refusal ?? { code: 'PROMOTE_FAILED', message: 'Promote action refused.' });
    }
    const { doc: nextPartDoc, ...publicReceipt } = receipt;
    if (dryRun) {
      return toolOk({
        ...publicReceipt,
        revision: revisionOf(session.doc),
        digest: digestOf(session.doc),
        savedPath: session.docPath,
      });
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
    const finalized = commitSessionDoc(session, nextRoot);
    return toolOk({
      ...publicReceipt,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'inverse_edit': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'EDIT', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const body = readOptionalBodyRef(args.body);
    const dryRun = args.dryRun === true;
    const receipt = executeInverseEditAction(scope.doc, {
      ...(typeof args.face === 'string' ? { face: args.face } : {}),
      ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
      ...(typeof args.delta === 'number' ? { delta: args.delta } : {}),
      ...(typeof args.value === 'number' ? { value: args.value } : {}),
      ...(args.unit === 'mm' || args.unit === 'deg' ? { unit: args.unit } : {}),
      ...(body ? { body } : {}),
      ...(args.includeDirectAlternative === true ? { includeDirectAlternative: true } : {}),
      ...(typeof args.candidateId === 'string' ? { candidateId: args.candidateId } : {}),
      dryRun,
    });
    if (!receipt.ok) {
      return toolRefusal(receipt.refusal ?? { code: 'INVERSE_EDIT_FAILED', message: 'Inverse edit refused.' });
    }
    const { doc: nextPartDoc, ...publicReceipt } = receipt;
    if (dryRun) {
      return toolOk({
        ...publicReceipt,
        revision: revisionOf(session.doc),
        digest: digestOf(session.doc),
        savedPath: session.docPath,
      });
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
    const finalized = commitSessionDoc(session, nextRoot);
    return toolOk({
      ...publicReceipt,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'delete_face_heal': {
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) return toolRefusal(revRefusal);

    const faces = Array.isArray(args.faces)
      ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : [];
    const body = readOptionalBodyRef(args.body);
    const dryRun = args.dryRun === true;
    const receipt = executeDeleteFaceHealAction(scope.doc, {
      faces,
      ...(body ? { body } : {}),
      ...(typeof args.expandCoaxial === 'boolean' ? { expandCoaxial: args.expandCoaxial } : {}),
      dryRun,
    });
    if (!receipt.ok) {
      return toolRefusal(receipt.refusal ?? { code: 'DELETE_FACE_HEAL_FAILED', message: 'Delete face heal refused.' });
    }
    const { doc: nextPartDoc, ...publicReceipt } = receipt;
    if (dryRun) {
      return toolOk({
        ...publicReceipt,
        revision: revisionOf(session.doc),
        digest: digestOf(session.doc),
        savedPath: session.docPath,
      });
    }
    const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
    const finalized = commitSessionDoc(session, nextRoot);
    return toolOk({
      ...publicReceipt,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'list_registered_commands': {
    const category = typeof args.category === 'string' ? (args.category as CadCommandCategory) : undefined;
    const commands = category ? cadCommandRegistry.listByCategory(category) : cadCommandRegistry.list();
    return toolOk({
      ok: true,
      commandCount: commands.length,
      commands,
    });
  }

  case 'run_script': {
    if (!isRunScriptExposed(session.toolExposure)) {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `run_script is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: {
          tool: 'run_script',
          profile: session.toolExposure,
          line: null,
          atomic: true,
          applied: false,
          rolledBack: true,
        },
      });
    }

    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const allowAssembly = args.allowAssembly === true;
    if (allowAssembly && scope.part !== undefined) {
      return toolRefusal({
        code: 'ASSEMBLY_SCOPE_DISABLED',
        message: 'allowAssembly: true is only permitted on the root document (omit `part` or pass part: "base").',
        details: { part: scope.part, line: null, atomic: true, applied: false, rolledBack: true },
      });
    }

    const revBefore = revisionOf(scope.doc);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: {
          ...(revRefusal.details ?? {}),
          line: null,
          atomic: true,
          applied: false,
          rolledBack: true,
        },
      });
    }

    const source = typeof args.source === 'string' ? args.source : '';
    const dryRun = args.dryRun === true;
    const validation = validateRunScriptRequest(
      {
        source,
        dryRun,
        profile: session.toolExposure,
        allowAssembly,
      },
      revBefore,
    );
    if (!validation.ok && validation.rejection) {
      return toolRefusal({
        code: validation.rejection.code.toUpperCase(),
        message: validation.rejection.message,
        details: {
          line: validation.rejection.line,
          atomic: validation.rejection.atomic,
          applied: validation.rejection.applied,
          rolledBack: true,
        },
      });
    }

    const initEval = evaluateDoc(scope.doc, 0, 8, false);
    const initBodies = initEval.ok ? initEval.bodies : [];
    const chatState: ChatState = { doc: scope.doc, bodies: initBodies };
    const result = await executeModelScript(dispatchTool, chatState, source, evaluate, {
      dryRun,
      allowAssembly,
    });
    if (!result.ok) {
      return toolRefusal({
        code: result.code.toUpperCase(),
        message: result.message,
        details: {
          line: result.line,
          col: result.col,
          atomic: true,
          applied: false,
          rolledBack: true,
        },
      });
    }

    if (!dryRun) {
      const nextRoot = applyScopedPartDoc(session.doc, scope.part, result.state.doc);
      const finalized = commitSessionDoc(session, nextRoot);
      return toolOk({
        ok: true,
        dryRun: false,
        rolledBack: false,
        script: result.script,
        revisionBefore: revBefore,
        revisionAfter: finalized.revision,
        digest: finalized.digest,
        bodyCount: result.bodyCount,
        volumeMm3: result.volumeMm3,
        calls: result.calls,
        names: result.names,
        queriesUsed: result.queriesUsed,
        diff: result.diff,
        change: result.change,
        brokenReferences: result.broken,
        savedPath: finalized.path,
      });
    }

    return toolOk({
      ok: true,
      dryRun: true,
      rolledBack: false,
      script: result.script,
      revisionBefore: revBefore,
      revisionAfter: revBefore,
      digest: digestOf(session.doc),
      bodyCount: result.bodyCount,
      volumeMm3: result.volumeMm3,
      calls: result.calls,
      names: result.names,
      queriesUsed: result.queriesUsed,
      diff: result.diff,
      change: result.change,
      brokenReferences: result.broken,
      savedPath: session.docPath,
    });
  }

  case 'eval_script': {
    if (!isRunScriptExposed(session.toolExposure)) {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `eval_script is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: {
          tool: 'eval_script',
          profile: session.toolExposure,
          atomic: true,
          applied: false,
        },
      });
    }
    if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
      return toolRefusal({
        code: 'INVALID_INPUT',
        message: 'eval_script arguments must be a plain object.',
        details: { atomic: true, applied: false },
      });
    }
    const findForbiddenKey = (value: unknown, path = 'arguments'): string | null => {
      if (value === null || typeof value !== 'object') return null;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const hit = findForbiddenKey(value[i], `${path}[${i}]`);
          if (hit) return hit;
        }
        return null;
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          return `${path}.${key}`;
        }
        const hit = findForbiddenKey((value as Record<string, unknown>)[key], `${path}.${key}`);
        if (hit) return hit;
      }
      return null;
    };
    const badKeyPath = findForbiddenKey(rawArgs);
    if (badKeyPath) {
      return toolRefusal({
        code: 'INVALID_INPUT',
        message: `Forbidden prototype-polluting key at ${badKeyPath}.`,
        details: { path: badKeyPath, atomic: true, applied: false },
      });
    }
    if (typeof args.source !== 'string') {
      return toolRefusal({
        code: 'INVALID_INPUT',
        message: 'eval_script requires a string `source`.',
        details: { field: 'source', atomic: true, applied: false },
      });
    }
    for (const boolField of ['dryRun', 'allowAssembly', 'allowInterference'] as const) {
      const val = args[boolField];
      if (val !== undefined && typeof val !== 'boolean') {
        return toolRefusal({
          code: 'INVALID_INPUT',
          message: `eval_script \`${boolField}\` must be a boolean.`,
          details: { field: boolField, atomic: true, applied: false },
        });
      }
    }
    const scope = resolvePartScope(session.doc, args.part);
    if ('refusal' in scope) return toolRefusal(scope.refusal);
    const allowAssembly = args.allowAssembly === true;
    if (allowAssembly && scope.part !== undefined) {
      return toolRefusal({
        code: 'ASSEMBLY_SCOPE_DISABLED',
        message: 'allowAssembly: true is only permitted on the root document (omit `part` or pass part: "base").',
        details: { part: scope.part, atomic: true, applied: false },
      });
    }
    const revBefore = revisionOf(scope.doc);
    const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
    if (revRefusal) {
      return toolRefusal({
        ...revRefusal,
        details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
      });
    }
    const source = args.source;
    const dryRun = args.dryRun !== false;
    const allowInterference = args.allowInterference === true;
    const evalResult = await evaluateSinglePass({
      source,
      doc: scope.doc,
      allowAssembly,
      allowInterference,
      routedVia: 'in-process',
    });

    let applied = false;
    let revisionAfter = revBefore;
    let savedPath = session.docPath;
    if (!dryRun && evalResult.verdict.ok) {
      const nextRoot = applyScopedPartDoc(session.doc, scope.part, evalResult.doc);
      const finalized = commitSessionDoc(session, nextRoot);
      applied = true;
      revisionAfter = finalized.revision;
      savedPath = finalized.path;
    }
    return toolOk({
      ok: evalResult.verdict.ok,
      dryRun,
      applied,
      revisionBefore: revBefore,
      revisionAfter,
      bodies: evalResult.bodies,
      hints: evalResult.hints,
      verdict: evalResult.verdict,
      ndjson: evalResult.ndjson,
      savedPath,
    });
  }
    default:
      return null;
  }
}

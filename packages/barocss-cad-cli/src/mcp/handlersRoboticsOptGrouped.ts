import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { dispatchTool } from '@barocss/cad-agent/tools';
import {
  applyTo,
  composeInto,
  frameTarget,
  invert,
  jointValuesIn,
  jointValuesOut,
  readMjcf,
  readUrdf,
  solveIk,
  type IkTarget,
  type RigidMotion,
} from '@barocss/cad-model/robot';
import { mjcfOf, robotViewOf, treeOf, urdfOf } from '@barocss/cad-model/robot/verbs';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { rotationMatrix } from '@barocss/cad-model/engine/placement';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import {
  compareImageCrops,
  type CropCoordinateMode,
  type CropEdgeCompareMode,
  type CropRoiSpec,
} from '../comparePicture.ts';
import { generateKnollingCatalog } from '../knollingCatalog.ts';
import { inspectPart } from '../inspectPart.ts';
import { measureJoints, type JointPairSpec } from '../measureJoints.ts';
import {
  fitQuadraticVignetteBackground,
  sampleCylinderSurfaceGenerator,
  solveApertureAxisFromEllipse,
  solveUnconstrainedPinholeCamera,
  type CameraCorrespondence,
  type PinholeCameraParams,
} from '../singleViewMetrology.ts';
import { queryKernelLimits, type KernelLimitDomain, type KernelLimitStatus } from '../kernelLimits.ts';
import { normalizeMcpFeatures } from '../mcpNormalize.ts';
import { loadBcadDocument, writeAtomicBytes } from '../refusal.ts';
import { isHiddenEntryName } from '../mcpHardening.ts';
import { runAssemblyTool } from '@barocss/cad-model/chat/assembly';
import { runRobotTool } from '@barocss/cad-model/chat/robot';
import {
  ROBOT_MCP_REFUSAL_CODES,
  handleRobotMcpTool,
  validateRobotInputSafety,
  type RobotExportBinaryFile,
  type RobotMcpToolName,
} from '../robotMcpTools.ts';
import {
  exportRobotUrdfOrMjcfFromAssembly,
  proposeRobotAnnotationReview,
  resolveRobotAssembly,
  runAssemblyRobotAnalysis,
  validateCliCollisionMode,
  verifyExternalMotionClip,
  type MultiConvexOptions,
  type RobotExternalMotionVerifyInput,
} from '../robotSim2Real.ts';
import { handleOptimizationLifecycleTool } from '../optimizationLifecycle.ts';
import {
  type McpSession,
  type McpToolCallResult,
  makeChatState,
  commitSessionDoc,
  evalForSession,
  makeSessionBaseState,
  toolOk,
  toolRefusal,
  isRecord,
  toOutcomeRefusal,
  scopePath,
} from './sessionHelpers.ts';

export async function handleRoboticsOptGroupedTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
  rawArgs: unknown,
): Promise<McpToolCallResult | null> {
  const evaluate = evalForSession();
  switch (name) {
  case 'assembly_list_mates': {
    const baseState = makeSessionBaseState(session);
    const listArgs: Record<string, unknown> = {};
    if (args.faces_of !== undefined) listArgs.faces_of = args.faces_of;
    if (args.include_steps !== undefined) listArgs.include_steps = args.include_steps;
    if (args.step_index !== undefined) listArgs.step_index = args.step_index;
    const outcome = await runAssemblyTool(baseState, 'get_assembly', listArgs, evaluate);
    const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
    if (outcome.isError) {
      return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_REFUSED', 'Failed to list assembly parts and mates.'));
    }
    return toolOk({
      ok: true,
      ...parsed,
      revision: revisionOf(session.doc),
    });
  }
  case 'assembly_insert_instance': {
    const baseState = makeSessionBaseState(session);
    const insertArgs: Record<string, unknown> = { name: args.name };
    if (args.copy_of !== undefined) insertArgs.copy_of = args.copy_of;
    if (args.position !== undefined) insertArgs.position = args.position;
    if (args.rotation !== undefined) insertArgs.rotation = args.rotation;
    if (args.grounded !== undefined) insertArgs.grounded = args.grounded;
    const outcome = await runAssemblyTool(baseState, 'add_part', insertArgs, evaluate);
    const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
    if (outcome.isError) {
      return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_REFUSED', 'Failed to insert assembly part instance.'));
    }
    let nextDoc = outcome.doc;
    let featureResult: Record<string, unknown> | undefined;
    if (Array.isArray(args.features) && args.features.length > 0) {
      const partId = typeof parsed.part === 'string' ? parsed.part : '';
      const inst = (nextDoc.instances ?? []).find(i => i.id === partId);
      if (!inst) {
        return toolRefusal({ code: 'ASSEMBLY_REFUSED', message: `Inserted instance "${partId}" not found in document.` });
      }
      const partState = makeChatState(nextDoc, baseState.bodies);
      const normalized = normalizeMcpFeatures(
        args.features,
        inst.doc.nodes,
        inst.doc.parameters ?? {},
      );
      const featOutcome = await dispatchTool(
        partState,
        'add_features',
        { features: normalized, part: partId },
        evaluate,
      );
      const featParsed = JSON.parse(featOutcome.content) as Record<string, unknown>;
      if (featOutcome.isError) {
        return toolRefusal(toOutcomeRefusal(featParsed, 'FEATURE_REFUSED', 'Failed to build inline features for assembly instance.'));
      }
      nextDoc = featOutcome.state.doc;
      featureResult = featParsed;
    }
    const committed = commitSessionDoc(session, nextDoc);
    return toolOk({
      ok: true,
      ...parsed,
      ...(featureResult ? { features: featureResult } : {}),
      revision: committed.revision,
      digest: committed.digest,
      savedPath: committed.path,
    });
  }
  case 'assembly_add_mate': {
    const baseState = makeSessionBaseState(session);
    const outcome = await runAssemblyTool(baseState, 'add_mate', args, evaluate);
    const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
    if (outcome.isError) {
      return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_MATE_REFUSED', 'Failed to add assembly mate.'));
    }
    const committed = commitSessionDoc(session, outcome.doc);
    return toolOk({
      ok: true,
      ...parsed,
      revision: committed.revision,
      digest: committed.digest,
      savedPath: committed.path,
    });
  }
  case 'robot_list_joints':
  case 'robot_export_urdf':
  case 'get_joints':
  case 'set_joints':
  case 'set_frames':
  case 'forward_kinematics':
  case 'link_inertia':
  case 'export_urdf':
  case 'export_mjcf':
  case 'sweep_path':
  case 'gravity_torques':
  case 'motion_torques':
  case 'size_actuators':
  case 'set_pose':
  case 'set_waypoint':
  case 'check_path':
  case 'play_motion': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `${name} is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: name, profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    if (rawArgs !== undefined && !isRecord(rawArgs)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${name}: arguments must be a JSON object.`,
      });
    }
    const safetyErr = validateRobotInputSafety(rawArgs ?? {}, name);
    if (safetyErr) {
      return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
    }
    const canonicalTool: RobotMcpToolName =
      name === 'robot_list_joints'
        ? 'get_joints'
        : name === 'robot_export_urdf'
          ? 'export_urdf'
          : name;
    const canWriteOut = name === 'robot_export_urdf' || name === 'export_urdf' || name === 'export_mjcf';
    if (canWriteOut && args.out !== undefined && (typeof args.out !== 'string' || !args.out.trim())) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${name}: "out" must be a non-empty string file path.`,
      });
    }
    if (canWriteOut && args.writeMeshes !== undefined && typeof args.writeMeshes !== 'boolean') {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${name}: "writeMeshes" must be a boolean.`,
      });
    }
    const collisionMode = canWriteOut ? validateCliCollisionMode(args.collisionMode) : undefined;
    const multiConvex =
      canWriteOut && isRecord(args.multiConvex) ? (args.multiConvex as MultiConvexOptions) : undefined;
    if (canWriteOut && args.multiConvex !== undefined && !isRecord(args.multiConvex)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${name}: "multiConvex" must be an object.`,
      });
    }
    const hasInlineSource = typeof args.source === 'string' && args.source.trim().length > 0;
    const rawDocPath =
      typeof args.docPath === 'string' && args.docPath.trim().length > 0 ? args.docPath.trim() : undefined;
    // Validate workspace sandbox on docPath and out fail-fast before any compilation or export.
    const scopedDocPath = rawDocPath ? scopePath(session, rawDocPath) : undefined;
    const outPathRaw = canWriteOut && typeof args.out === 'string' && args.out.trim() ? args.out.trim() : undefined;
    const writeMeshes = canWriteOut ? args.writeMeshes !== false : false;
    const scopedOutPath = outPathRaw ? scopePath(session, outPathRaw) : null;

    // Strip all MCP-only, path, and internal runtime keys before forwarding to handleRobotMcpTool.
    const strippedRobotKeys = new Set([
      'source',
      'docPath',
      'path',
      'doc',
      'barocadRuntime',
      ...(canWriteOut ? ['out', 'writeMeshes', 'collisionMode', 'multiConvex'] : []),
    ]);
    const robotArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      if (strippedRobotKeys.has(k)) continue;
      robotArgs[k] = v;
    }

    // Direct .barocad / external file input OR collisionMode-aware URDF/MJCF export path
    const isReadOrExportForExternal =
      canWriteOut
      || canonicalTool === 'get_joints'
      || canonicalTool === 'link_inertia'
      || canonicalTool === 'forward_kinematics'
      || canonicalTool === 'set_pose'
      || canonicalTool === 'gravity_torques'
      || canonicalTool === 'motion_torques'
      || canonicalTool === 'size_actuators'
      || canonicalTool === 'sweep_path'
      || canonicalTool === 'check_path';

    if ((hasInlineSource || scopedDocPath) && isReadOrExportForExternal) {
      const resolved = await resolveRobotAssembly({
        ...(hasInlineSource ? { source: args.source as string } : {}),
        ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
      });
      if (canWriteOut) {
        const leaveOut: 'cam'[] =
          Array.isArray(robotArgs.leave_out) && robotArgs.leave_out.includes('cam') ? ['cam'] : [];
        const fmt = canonicalTool === 'export_mjcf' ? 'mjcf' : 'urdf';
        const exported = exportRobotUrdfOrMjcfFromAssembly(resolved, fmt, {
          name: typeof robotArgs.name === 'string' ? robotArgs.name : 'robot',
          leaveOut,
          ...(collisionMode ? { collisionMode } : {}),
          ...(multiConvex ? { multiConvex } : {}),
          ...(scopedOutPath ? { out: scopedOutPath } : {}),
          writeMeshes,
          scopeMeshPath: p => scopePath(session, p),
        });
        return toolOk({
          ok: true,
          tool: name,
          canonicalTool,
          category: 'export',
          sourceKind: resolved.sourceKind,
          content: exported.content,
          changed: false,
          summary: exported.summary,
          exportHashes: exported.exportHashes,
          out: exported.out,
          writtenFiles: exported.writtenFiles,
          revision: revisionOf(session.doc),
        });
      }
      const analyzed = runAssemblyRobotAnalysis(resolved, canonicalTool, robotArgs);
      return toolOk({
        ok: true,
        tool: name,
        canonicalTool,
        category: canonicalTool === 'set_pose' ? 'preview' : 'read',
        sourceKind: resolved.sourceKind,
        content: analyzed.content,
        changed: false,
        summary: analyzed.summary,
        revision: revisionOf(session.doc),
      });
    }

    const baseState = makeSessionBaseState(session);
    let nextDoc: StudioDoc | null = null;
    let capturedExportFiles: readonly RobotExportBinaryFile[] = [];
    const res = await handleRobotMcpTool(canonicalTool, robotArgs, {
      runRobotTool: async (rName, rArgs) => {
        if (rName === 'export_urdf' || rName === 'export_mjcf') {
          const view = await robotViewOf(session.doc, baseState.bodies, evaluate);
          const exportName = typeof rArgs.name === 'string' ? rArgs.name : 'robot';
          const leaveOut: 'cam'[] =
            Array.isArray(rArgs.leave_out) && rArgs.leave_out.includes('cam') ? ['cam'] : [];
          const colOpts = {
            ...(collisionMode ? { collisionMode } : {}),
            ...(multiConvex ? { multiConvex } : {}),
          };
          if (rName === 'export_mjcf') {
            const r = mjcfOf(view, exportName, treeOf(view), { leaveOut, ...colOpts });
            if (!r.ok) return { error: `MJCF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}` };
            const check = readMjcf(r.xml, new Set(r.files.map(f => f.path)));
            capturedExportFiles = r.files;
            return {
              content: {
                mjcf: r.xml,
                ...(collisionMode ? { collisionMode } : {}),
                files: r.files.map(f => ({ path: f.path, bytes: f.data.length })),
                notes: r.notes,
                check: check.issues,
              },
              exportFiles: r.files,
              changed: false,
              summary: `MJCF: ${check.model.bodies.length} bodies${check.issues.length ? `, ${check.issues.length} issues` : ''}`,
            };
          }
          const r = urdfOf(view, exportName, treeOf(view), { leaveOut, ...colOpts });
          if (!r.ok) return { error: `URDF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}` };
          const check = readUrdf(r.urdf, new Set(r.files.map(f => f.path)));
          capturedExportFiles = r.files;
          return {
            content: {
              urdf: r.urdf,
              ...(collisionMode ? { collisionMode } : {}),
              files: r.files.map(f => ({ path: f.path, bytes: f.data.length })),
              notes: r.notes,
              check: check.issues,
            },
            exportFiles: r.files,
            changed: false,
            summary: `URDF: ${check.model.links.length} links, ${check.model.joints.length} joints${check.issues.length ? `, ${check.issues.length} issues` : ''}`,
          };
        }
        const out = await runRobotTool(session.doc, baseState.bodies, rName, rArgs, evaluate);
        if ('error' in out) return { error: out.error };
        if (out.changed) nextDoc = out.doc;
        return { content: out.content, changed: out.changed, summary: out.summary };
      },
    });
    if (!res.ok) {
      return toolRefusal({
        code: res.refusal.code,
        message: res.refusal.message,
        ...(res.refusal.hint ? { hint: res.refusal.hint } : {}),
      });
    }
    let savedOut: string | null = null;
    const writtenFiles: Array<{ path: string; outPath: string; bytes: number; sha256: string }> = [];
    if (scopedOutPath && res.content && typeof res.content === 'object') {
      const rec = res.content as Record<string, unknown>;
      const xml = canonicalTool === 'export_urdf' ? rec.urdf : rec.mjcf;
      if (typeof xml === 'string') {
        const outDir = dirname(scopedOutPath);
        // Pre-validate every mesh target path inside the workspace sandbox before writing any file.
        const validatedMeshTargets: Array<{ file: RobotExportBinaryFile; targetPath: string }> = [];
        if (writeMeshes) {
          for (const f of capturedExportFiles) {
            const rel = f.path.trim();
            const segs = rel.split(/[\\/]+/);
            if (
              !rel ||
              rel.includes('\0') ||
              isAbsolute(rel) ||
              segs.some(seg => !seg || seg === '.' || seg === '..' || isHiddenEntryName(seg))
            ) {
              return toolRefusal({
                code: 'FILE_SCOPE_DENIED',
                message: `Refusing unsafe mesh bundle path "${f.path}" during ${name} export.`,
                details: { path: f.path },
              });
            }
            const scopedMeshPath = scopePath(session, join(outDir, rel));
            validatedMeshTargets.push({ file: f, targetPath: scopedMeshPath });
          }
        }
        const writtenXml = writeAtomicBytes(scopedOutPath, Buffer.from(xml, 'utf8'));
        savedOut = writtenXml.path;
        for (const { file, targetPath } of validatedMeshTargets) {
          const writtenMesh = writeAtomicBytes(targetPath, file.data);
          writtenFiles.push({
            path: file.path,
            outPath: writtenMesh.path,
            bytes: writtenMesh.bytes,
            sha256: writtenMesh.sha256,
          });
        }
      }
    }
    const committed = res.changed && nextDoc ? commitSessionDoc(session, nextDoc) : null;
    return toolOk({
      ok: true,
      tool: name,
      canonicalTool: res.tool,
      category: res.category,
      content: res.content,
      changed: res.changed,
      summary: res.summary,
      ...(res.exportHashes ? { exportHashes: res.exportHashes } : {}),
      ...(canWriteOut ? { out: savedOut, writtenFiles } : {}),
      revision: committed ? committed.revision : revisionOf(session.doc),
      ...(res.category === 'write'
        ? {
            digest: committed ? committed.digest : digestOf(session.doc),
            savedPath: committed ? committed.path : session.docPath,
          }
        : {}),
    });
  }
  case 'robot_ik': {
    if (session.toolExposure !== 'full') {
      return toolRefusal({
        code: 'PROFILE_RESTRICTED',
        message: `robot_ik is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
        details: { tool: 'robot_ik', profile: session.toolExposure, atomic: true, applied: false },
      });
    }
    if (rawArgs !== undefined && !isRecord(rawArgs)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: arguments must be a JSON object.',
      });
    }
    const safetyErr = validateRobotInputSafety(rawArgs ?? {}, 'robot_ik');
    if (safetyErr) {
      return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
    }
    const allowedKeys = new Set(['link', 'frame', 'position', 'rotation', 'tool', 'mode', 'start']);
    const extraKeys = Object.keys(args).filter(k => !allowedKeys.has(k));
    if (extraKeys.length > 0) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `robot_ik: unexpected parameter(s) ${extraKeys.join(', ')}.`,
      });
    }
    const hasLink = typeof args.link === 'string' && args.link.trim().length > 0;
    const hasFrame = typeof args.frame === 'string' && args.frame.trim().length > 0;
    if (args.link !== undefined && !hasLink) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "link" must be a non-empty string.',
      });
    }
    if (args.frame !== undefined && !hasFrame) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "frame" must be a non-empty string.',
      });
    }
    if (hasLink === hasFrame) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: specify exactly one of "link" or "frame".',
      });
    }
    if (hasFrame && args.tool !== undefined) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "tool" cannot be combined with "frame".',
      });
    }
    const isVec3 = (v: unknown): v is [number, number, number] =>
      Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
    if (!isVec3(args.position)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "position" must be [x, y, z] finite numbers in mm.',
      });
    }
    if (args.rotation !== undefined && !isVec3(args.rotation)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "rotation" must be [rx, ry, rz] finite Euler degrees.',
      });
    }
    if (args.tool !== undefined && !isVec3(args.tool)) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "tool" must be [tx, ty, tz] finite numbers in mm.',
      });
    }
    if (args.mode !== undefined && args.mode !== 'pose' && args.mode !== 'position') {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "mode" must be "pose" or "position".',
      });
    }
    if (
      args.start !== undefined &&
      (!isRecord(args.start) || !Object.values(args.start).every(v => typeof v === 'number' && Number.isFinite(v)))
    ) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'robot_ik: "start" must be an object mapping joint keys to finite numbers.',
      });
    }
    const effectiveMode: 'pose' | 'position' =
      args.mode === 'pose' || args.mode === 'position'
        ? args.mode
        : args.rotation !== undefined
          ? 'pose'
          : 'position';
    const rotDeg: [number, number, number] = args.rotation ?? [0, 0, 0];
    const poseWant: RigidMotion = {
      R: Float64Array.from(rotationMatrix(rotDeg)),
      t: Float64Array.from(args.position),
    };
    const baseState = makeSessionBaseState(session);
    const view = await robotViewOf(session.doc, baseState.bodies, evaluate);
    const tree = treeOf(view);
    const startPublic = (args.start ?? {}) as Record<string, number>;
    const knownJointKeys = new Set(tree.joints.map(j => j.key));
    const unknownStartKeys = Object.keys(startPublic).filter(k => !knownJointKeys.has(k));
    if (unknownStartKeys.length > 0) {
      return toolRefusal({
        code: ROBOT_MCP_REFUSAL_CODES.JOINT_UNKNOWN,
        message: `robot_ik: unknown start joint key(s) ${unknownStartKeys.join(', ')}; joints: ${[...knownJointKeys].join(', ') || 'none'}.`,
      });
    }
    const startCore = jointValuesIn(tree, startPublic);
    try {
      let target: IkTarget;
      if (hasFrame) {
        target = frameTarget(tree, (args.frame as string).trim(), poseWant, effectiveMode);
      } else {
        const linkId = (args.link as string).trim();
        const solved = solveDoc(session.doc).doc;
        const inst = solved.instances?.find(i => i.id === linkId);
        const M: RigidMotion = {
          R: Float64Array.from(inst ? rotationMatrix(inst.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1]),
          t: Float64Array.from(inst ? inst.position : [0, 0, 0]),
        };
        const toolWorld = args.tool ? applyTo(M, args.tool) : [M.t[0], M.t[1], M.t[2]];
        const mTool: RigidMotion = { R: M.R, t: Float64Array.from(toolWorld) };
        const motion = composeInto({ R: new Float64Array(9), t: new Float64Array(3) }, poseWant, invert(mTool));
        target = { link: linkId, motion, tool: toolWorld, mode: effectiveMode };
      }
      const ikRes = solveIk(tree, target, startCore);
      const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
      const valuesOut = jointValuesOut(tree, ikRes.q);
      const errorMm = r6(ikRes.errorM * 1000);
      const errorDeg = r6(ikRes.errorRad * (180 / Math.PI));
      return toolOk({
        ok: true,
        tool: 'robot_ik',
        category: 'read',
        content: {
          target: {
            ...(hasFrame ? { frame: (args.frame as string).trim() } : { link: (args.link as string).trim() }),
            mode: effectiveMode,
            position: args.position,
            ...(args.rotation ? { rotation: args.rotation } : {}),
            ...(args.tool ? { tool: args.tool } : {}),
          },
          reached: ikRes.reached,
          values: valuesOut,
          errorMm,
          errorDeg,
          singular: ikRes.singular,
          sigmaMin: r6(ikRes.sigmaMin),
          sigmaMax: r6(ikRes.sigmaMax),
          iterations: ikRes.iterations,
          restarts: ikRes.restarts,
        },
        changed: false,
        summary: `robot_ik: ${ikRes.reached ? 'reached' : 'unreached'} (err ${errorMm} mm, ${errorDeg} deg)`,
        revision: revisionOf(session.doc),
      });
    } catch (err) {
      if (isRefusal(err)) {
        return toolRefusal({ code: err.code, message: err.message });
      }
      throw err;
    }
  }
  case 'optimize_goal_seek':
  case 'optimize_multivariate':
  case 'optimize_pareto_sweep': {
    if (name === 'optimize_pareto_sweep') {
      if (
        args.applyRecommended !== undefined &&
        typeof args.applyRecommended !== 'boolean'
      ) {
        return toolRefusal({
          code: 'OPT_INVALID_INPUT',
          message: 'applyRecommended must be a boolean.',
        });
      }
      if (
        args.applyCandidateIndex !== undefined &&
        (typeof args.applyCandidateIndex !== 'number' ||
          !Number.isInteger(args.applyCandidateIndex) ||
          args.applyCandidateIndex < 0)
      ) {
        return toolRefusal({
          code: 'OPT_INVALID_INPUT',
          message: 'applyCandidateIndex must be a non-negative integer.',
        });
      }
    }
    const hasExplicitDoc = isRecord(args.doc);
    const targetDoc: StudioDoc = hasExplicitDoc ? (args.doc as unknown as StudioDoc) : session.doc;
    const optOutcome = await handleOptimizationLifecycleTool(
      name,
      { ...args, doc: targetDoc },
      evaluate,
      { metricProviders: session.metricProviders },
    );
    if (!optOutcome.ok) {
      return toolRefusal(optOutcome.refusal);
    }
    session.outcomeLedger.push(optOutcome.outcomeLedgerEntry);

    if (name === 'optimize_goal_seek' && 'result' in optOutcome && 'parameter' in optOutcome.result) {
      const shouldApply = !hasExplicitDoc && args.apply !== false;
      const committed = shouldApply ? commitSessionDoc(session, optOutcome.result.doc) : null;
      const resultSummary = Object.fromEntries(
        Object.entries(optOutcome.result).filter(([k]) => k !== 'doc'),
      );
      return toolOk({
        ok: true,
        applied: shouldApply,
        result: resultSummary,
        delta: optOutcome.delta,
        evidence: optOutcome.evidence,
        outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
        sweepLedgerEntry: optOutcome.sweepLedgerEntry,
        outcomeLedgerCount: session.outcomeLedger.length,
        revision: committed ? committed.revision : revisionOf(session.doc),
        ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
      });
    }

    if (name === 'optimize_multivariate' && 'result' in optOutcome && 'variables' in optOutcome.result) {
      const shouldApply = !hasExplicitDoc && args.apply !== false;
      const committed = shouldApply ? commitSessionDoc(session, optOutcome.result.doc) : null;
      const resultSummary = Object.fromEntries(
        Object.entries(optOutcome.result).filter(([k]) => k !== 'doc'),
      );
      return toolOk({
        ok: true,
        applied: shouldApply,
        result: resultSummary,
        delta: optOutcome.delta,
        evidence: optOutcome.evidence,
        outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
        sweepLedgerEntry: optOutcome.sweepLedgerEntry,
        outcomeLedgerCount: session.outcomeLedger.length,
        revision: committed ? committed.revision : revisionOf(session.doc),
        ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
      });
    }

    if (name === 'optimize_pareto_sweep' && 'frontier' in optOutcome) {
      const shouldApply = !hasExplicitDoc && (args.applyRecommended === true || args.applyCandidateIndex !== undefined);
      const committed = shouldApply ? commitSessionDoc(session, optOutcome.bestDoc) : null;
      return toolOk({
        ok: true,
        strategy: optOutcome.strategy,
        ...(optOutcome.seed !== undefined ? { seed: optOutcome.seed } : {}),
        totalSamples: optOutcome.totalSamples,
        feasibleSamples: optOutcome.feasibleSamples,
        failedSamples: optOutcome.failedSamples,
        samples: optOutcome.samples,
        frontier: optOutcome.frontier,
        recommended: optOutcome.recommended,
        selectedCandidate: optOutcome.selectedCandidate,
        selectedCandidateIndex: optOutcome.selectedCandidateIndex,
        applied: shouldApply,
        appliedParameters: shouldApply && optOutcome.selectedCandidate ? optOutcome.selectedCandidate.variables : null,
        deltas: optOutcome.deltas,
        evidence: optOutcome.evidence,
        outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
        sweepLedgerEntry: optOutcome.sweepLedgerEntry,
        outcomeLedgerCount: session.outcomeLedger.length,
        revision: committed ? committed.revision : revisionOf(session.doc),
        ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
      });
    }

    return toolRefusal({ code: 'OPT_TOOL_UNKNOWN', message: `Unexpected optimization outcome for "${name}".` });
  }
  case 'query': {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (action !== 'inspect_part') {
      return toolRefusal({
        code: 'UNKNOWN_ACTION',
        message: `Unknown query action "${action}". Supported actions: inspect_part.`,
      });
    }
    if (args.volRelErrMax !== undefined && (typeof args.volRelErrMax !== 'number' || !Number.isFinite(args.volRelErrMax))) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'query.inspect_part `volRelErrMax` must be a finite number.',
      });
    }
    let targetDoc: StudioDoc | undefined;
    let sourceText: string | undefined;
    if (typeof args.source === 'string' && args.source.trim().length > 0) {
      sourceText = args.source;
    } else if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
      const safeDocPath = scopePath(session, args.docPath.trim());
      if (!existsSync(safeDocPath)) {
        return toolRefusal({ code: 'FILE_NOT_FOUND', message: `Document not found: ${args.docPath}` });
      }
      if (safeDocPath.toLowerCase().endsWith('.barocad')) {
        sourceText = readFileSync(safeDocPath, 'utf8');
      } else {
        const loaded = await loadBcadDocument(safeDocPath, { writeBackupOnMigrate: false });
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        targetDoc = loaded.doc;
      }
    } else {
      targetDoc = session.doc;
    }
    const report = await inspectPart({
      ...(targetDoc ? { doc: targetDoc } : {}),
      ...(sourceText ? { source: sourceText } : {}),
      ...(typeof args.partName === 'string' ? { partName: args.partName } : {}),
      ...(typeof args.bodyId === 'string' ? { bodyId: args.bodyId } : {}),
      ...(typeof args.volRelErrMax === 'number' ? { volRelErrMax: args.volRelErrMax } : {}),
      surface: 'mcp',
    });
    return toolOk({ ...report });
  }
  case 'assembly': {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (action === 'annotate_review' || action === 'robot_annotate') {
      const safetyErr = validateRobotInputSafety(rawArgs ?? {}, action);
      if (safetyErr) {
        return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
      }
      if (args.docPath !== undefined && (typeof args.docPath !== 'string' || !args.docPath.trim())) {
        return toolRefusal({
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `assembly.${action}: "docPath" must be a non-empty string file path.`,
        });
      }
      const mode = typeof args.mode === 'string' ? args.mode.trim() : 'propose';
      if (mode !== 'propose' && mode !== 'verify_motion') {
        return toolRefusal({
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `assembly.${action} "mode" must be "propose" or "verify_motion" (got "${mode}").`,
        });
      }
      const hasInlineSource = typeof args.source === 'string' && args.source.trim().length > 0;
      const hasInlineUrdf = typeof args.urdf === 'string' && args.urdf.trim().length > 0;
      const hasInlineMjcf = typeof args.mjcf === 'string' && args.mjcf.trim().length > 0;
      const rawDocPath = typeof args.docPath === 'string' && args.docPath.trim().length > 0 ? args.docPath.trim() : undefined;
      const scopedDocPath = rawDocPath ? scopePath(session, rawDocPath) : undefined;
      const resolved = await resolveRobotAssembly({
        ...(hasInlineSource ? { source: args.source as string } : {}),
        ...(hasInlineUrdf ? { urdf: args.urdf as string } : {}),
        ...(hasInlineMjcf ? { mjcf: args.mjcf as string } : {}),
        ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
        ...(!hasInlineSource && !hasInlineUrdf && !hasInlineMjcf && !scopedDocPath ? { doc: session.doc } : {}),
      });
      if (mode === 'propose') {
        const proposal = proposeRobotAnnotationReview(resolved);
        return toolOk({ action, ...(proposal as unknown as Record<string, unknown>) });
      }
      const verifyInput: RobotExternalMotionVerifyInput = {
        ...(typeof args.approvedReviewToken === 'string' ? { approvedReviewToken: args.approvedReviewToken } : {}),
        ...(Array.isArray(args.waypoints) ? { waypoints: args.waypoints as readonly Record<string, number>[] } : {}),
        ...(typeof args.durationS === 'number' ? { durationS: args.durationS } : {}),
        ...(typeof args.dtS === 'number' ? { dtS: args.dtS } : {}),
        ...(args.profile === 'trapezoid' || args.profile === 's-curve' ? { profile: args.profile } : {}),
        ...(Array.isArray(args.g) ? { g: args.g as [number, number, number] } : {}),
      };
      const verified = verifyExternalMotionClip(resolved, verifyInput);
      return toolOk({ action, ...(verified as unknown as Record<string, unknown>) });
    }
    if (action === 'knolling_catalog') {
      if (args.docPath !== undefined && (typeof args.docPath !== 'string' || !args.docPath.trim())) {
        return toolRefusal({ code: 'INVALID_PARAMS', message: 'assembly.knolling_catalog `docPath` must be a non-empty string.' });
      }
      if (args.sheetOut !== undefined && (typeof args.sheetOut !== 'string' || !args.sheetOut.trim())) {
        return toolRefusal({ code: 'INVALID_PARAMS', message: 'assembly.knolling_catalog `sheetOut` must be a non-empty string.' });
      }
      if (args.docOut !== undefined && (typeof args.docOut !== 'string' || !args.docOut.trim())) {
        return toolRefusal({ code: 'INVALID_PARAMS', message: 'assembly.knolling_catalog `docOut` must be a non-empty string.' });
      }
      const hasInlineSource = typeof args.source === 'string' && args.source.trim().length > 0;
      const scopedDocPath =
        typeof args.docPath === 'string' && args.docPath.trim().length > 0
          ? scopePath(session, args.docPath.trim())
          : undefined;
      const scopedSheetOut =
        typeof args.sheetOut === 'string' && args.sheetOut.trim().length > 0
          ? scopePath(session, args.sheetOut.trim())
          : undefined;
      const scopedDocOut =
        typeof args.docOut === 'string' && args.docOut.trim().length > 0
          ? scopePath(session, args.docOut.trim())
          : undefined;
      const report = await generateKnollingCatalog({
        ...(typeof args.columns === 'number' ? { columns: args.columns } : {}),
        ...(typeof args.paddingMm === 'number' ? { paddingMm: args.paddingMm } : {}),
        ...(typeof args.view === 'string' ? { view: args.view as Parameters<typeof generateKnollingCatalog>[0]['view'] } : {}),
        ...(typeof args.tilePx === 'number' ? { tilePx: args.tilePx } : {}),
        ...(hasInlineSource ? { source: args.source as string } : {}),
        ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
        ...(!hasInlineSource && !scopedDocPath ? { doc: session.doc } : {}),
        ...(scopedSheetOut ? { sheetOut: scopedSheetOut } : {}),
        ...(scopedDocOut ? { docOut: scopedDocOut } : {}),
      });
      return toolOk({ ...report });
    }
    if (action !== 'measure_joints') {
      return toolRefusal({
        code: 'UNKNOWN_ACTION',
        message: `Unknown assembly action "${action}". Supported actions: measure_joints, knolling_catalog, annotate_review, robot_annotate.`,
      });
    }
    if (args.pairs !== undefined && !Array.isArray(args.pairs)) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'assembly.measure_joints `pairs` must be an array of { a, b, ... } specs.',
      });
    }
    if (args.checkFloatingParts !== undefined && typeof args.checkFloatingParts !== 'boolean') {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'assembly.measure_joints `checkFloatingParts` must be a boolean.',
      });
    }
    for (const numField of ['maxAirGapMm', 'defaultMaxAirGapMm', 'defaultMaxOverlapMm3', 'strictG1OverlapMm3', 'autoAdjacencyMm'] as const) {
      const v = args[numField];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
        return toolRefusal({
          code: 'INVALID_PARAMS',
          message: `assembly.measure_joints \`${numField}\` must be a finite number.`,
        });
      }
    }
    let targetDoc: StudioDoc = session.doc;
    if (typeof args.source === 'string' && args.source.trim().length > 0) {
      const resolved = await resolveRobotAssembly({ source: args.source });
      targetDoc = resolved.doc;
    } else if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
      const safeDocPath = scopePath(session, args.docPath.trim());
      if (!existsSync(safeDocPath)) {
        return toolRefusal({ code: 'FILE_NOT_FOUND', message: `Document not found: ${args.docPath}` });
      }
      if (safeDocPath.toLowerCase().endsWith('.barocad')) {
        const resolved = await resolveRobotAssembly({ docPath: safeDocPath });
        targetDoc = resolved.doc;
      } else {
        const loaded = await loadBcadDocument(safeDocPath, { writeBackupOnMigrate: false });
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        targetDoc = loaded.doc;
      }
    }
    const report = measureJoints({
      doc: targetDoc,
      ...(Array.isArray(args.pairs) ? { pairs: args.pairs as readonly JointPairSpec[] } : {}),
      ...(typeof args.maxAirGapMm === 'number' ? { maxAirGapMm: args.maxAirGapMm } : {}),
      ...(typeof args.defaultMaxAirGapMm === 'number' ? { defaultMaxAirGapMm: args.defaultMaxAirGapMm } : {}),
      ...(typeof args.defaultMaxOverlapMm3 === 'number' ? { defaultMaxOverlapMm3: args.defaultMaxOverlapMm3 } : {}),
      ...(typeof args.strictG1OverlapMm3 === 'number' ? { strictG1OverlapMm3: args.strictG1OverlapMm3 } : {}),
      ...(typeof args.autoAdjacencyMm === 'number' ? { autoAdjacencyMm: args.autoAdjacencyMm } : {}),
      ...(typeof args.checkFloatingParts === 'boolean' ? { checkFloatingParts: args.checkFloatingParts } : {}),
      surface: 'mcp',
    });
    return toolOk({ ...report });
  }
  case 'image': {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (action === 'vignette_background') {
      if (typeof args.imagePath !== 'string' || !args.imagePath.trim()) {
        return toolRefusal({ code: 'INVALID_PARAMS', message: 'image.vignette_background requires a non-empty string `imagePath`.' });
      }
      if (args.maskOut !== undefined && (typeof args.maskOut !== 'string' || !args.maskOut.trim())) {
        return toolRefusal({ code: 'INVALID_PARAMS', message: 'image.vignette_background `maskOut` must be a non-empty string.' });
      }
      const safeImagePath = scopePath(session, args.imagePath.trim());
      if (!existsSync(safeImagePath)) {
        return toolRefusal({ code: 'FILE_NOT_FOUND', message: `Image not found: ${args.imagePath}` });
      }
      const safeMaskOut =
        typeof args.maskOut === 'string' && args.maskOut.trim().length > 0
          ? scopePath(session, args.maskOut.trim())
          : undefined;
      const report = await fitQuadraticVignetteBackground({
        imageBytes: readFileSync(safeImagePath),
        ...(typeof args.borderPx === 'number' ? { borderPx: args.borderPx } : {}),
        ...(typeof args.borderFraction === 'number' ? { borderFraction: args.borderFraction } : {}),
        ...(typeof args.threshold === 'number' ? { threshold: args.threshold } : {}),
        ...(safeMaskOut ? { maskOut: safeMaskOut } : {}),
      });
      const { mask: _rawMask, ...summary } = report;
      void _rawMask;
      return toolOk({ ...summary });
    }
    if (action === 'solve_camera') {
      const report = solveUnconstrainedPinholeCamera({
        width: args.width as number,
        height: args.height as number,
        correspondences: args.correspondences as readonly CameraCorrespondence[],
        ...(isRecord(args.initial) ? { initial: args.initial as Partial<PinholeCameraParams> } : {}),
        ...(typeof args.minFovYDeg === 'number' ? { minFovYDeg: args.minFovYDeg } : {}),
        ...(typeof args.maxFovYDeg === 'number' ? { maxFovYDeg: args.maxFovYDeg } : {}),
        ...(typeof args.fixTarget === 'boolean' ? { fixTarget: args.fixTarget } : {}),
        ...(typeof args.maxIterations === 'number' ? { maxIterations: args.maxIterations } : {}),
      });
      return toolOk({ ...report });
    }
    if (action === 'solve_aperture_axis') {
      const report = solveApertureAxisFromEllipse({
        ...(typeof args.tiltDeg === 'number' ? { tiltDeg: args.tiltDeg } : {}),
        ...(typeof args.tiltRad === 'number' ? { tiltRad: args.tiltRad } : {}),
        ...(typeof args.axisRatio === 'number' ? { axisRatio: args.axisRatio } : {}),
        ...(typeof args.minorPx === 'number' ? { minorPx: args.minorPx } : {}),
        ...(typeof args.majorPx === 'number' ? { majorPx: args.majorPx } : {}),
        openSign: args.openSign as -1 | 1,
        ...(isRecord(args.basis) ? { basis: args.basis as Parameters<typeof solveApertureAxisFromEllipse>[0]['basis'] } : {}),
        ...(isRecord(args.camera) ? { camera: args.camera as unknown as PinholeCameraParams } : {}),
        ...(Array.isArray(args.apertureCenter) ? { apertureCenter: args.apertureCenter as [number, number, number] } : {}),
        ...(typeof args.imageHeight === 'number' ? { imageHeight: args.imageHeight } : {}),
      });
      return toolOk({ ...report });
    }
    if (action === 'sample_cylinder_generator') {
      const report = sampleCylinderSurfaceGenerator({
        origin: args.origin as [number, number, number],
        axis: args.axis as [number, number, number],
        radius: args.radius as number,
        ...(Array.isArray(args.distances) ? { distances: args.distances as readonly number[] } : {}),
        ...(typeof args.dMin === 'number' ? { dMin: args.dMin } : {}),
        ...(typeof args.dMax === 'number' ? { dMax: args.dMax } : {}),
        ...(typeof args.count === 'number' ? { count: args.count } : {}),
        camera: args.camera as unknown as PinholeCameraParams,
        width: args.width as number,
        height: args.height as number,
      });
      return toolOk({ ...report });
    }
    if (action !== 'compare_crops') {
      return toolRefusal({
        code: 'UNKNOWN_ACTION',
        message: `Unknown image action "${action}". Supported actions: compare_crops, vignette_background, solve_camera, solve_aperture_axis, sample_cylinder_generator.`,
      });
    }
    if (typeof args.rtPath !== 'string' || !args.rtPath.trim() || typeof args.ptPath !== 'string' || !args.ptPath.trim()) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'image.compare_crops requires non-empty string `rtPath` and `ptPath`.',
      });
    }
    if (args.excludeBackground !== undefined && typeof args.excludeBackground !== 'boolean') {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'image.compare_crops `excludeBackground` must be a boolean.',
      });
    }
    if (
      args.coordinateMode !== undefined &&
      (typeof args.coordinateMode !== 'string' || !['auto', 'normalized', 'pixel'].includes(args.coordinateMode))
    ) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'image.compare_crops `coordinateMode` must be one of: auto, normalized, pixel.',
      });
    }
    if (
      args.edgeCompareMode !== undefined &&
      (typeof args.edgeCompareMode !== 'string' || !['auto', 'rt-vs-pt', 'pt-vs-ref', 'rt-vs-ref'].includes(args.edgeCompareMode))
    ) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'image.compare_crops `edgeCompareMode` must be one of: auto, rt-vs-pt, pt-vs-ref, rt-vs-ref.',
      });
    }
    for (const numField of [
      'backgroundWhiteThreshold',
      'maxLumaDiff',
      'maxHfRatio',
      'hfEps',
      'contactSheetTilePx',
      'edgeThreshold',
      'chromaEdgeThreshold',
      'edgeLockThresholdPx',
      'maxEdgeChamferPx',
      'minWithin2PxRatio',
    ] as const) {
      const v = args[numField];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
        return toolRefusal({
          code: 'INVALID_PARAMS',
          message: `image.compare_crops \`${numField}\` must be a finite number.`,
        });
      }
    }
    if (args.edgeOverlayOut !== undefined && (typeof args.edgeOverlayOut !== 'string' || !args.edgeOverlayOut.trim())) {
      return toolRefusal({
        code: 'INVALID_PARAMS',
        message: 'image.compare_crops `edgeOverlayOut` must be a non-empty string.',
      });
    }
    const safeRt = scopePath(session, args.rtPath.trim());
    const safePt = scopePath(session, args.ptPath.trim());
    const safeRef =
      typeof args.refPath === 'string' && args.refPath.trim().length > 0
        ? scopePath(session, args.refPath.trim())
        : null;
    const safeSheetOut =
      typeof args.contactSheetOut === 'string' && args.contactSheetOut.trim().length > 0
        ? scopePath(session, args.contactSheetOut.trim())
        : undefined;
    const safeEdgeOverlayOut =
      typeof args.edgeOverlayOut === 'string' && args.edgeOverlayOut.trim().length > 0
        ? scopePath(session, args.edgeOverlayOut.trim())
        : undefined;
    if (!existsSync(safeRt)) {
      return toolRefusal({ code: 'FILE_NOT_FOUND', message: `RT image not found: ${args.rtPath}` });
    }
    if (!existsSync(safePt)) {
      return toolRefusal({ code: 'FILE_NOT_FOUND', message: `PT image not found: ${args.ptPath}` });
    }
    if (safeRef && !existsSync(safeRef)) {
      return toolRefusal({ code: 'FILE_NOT_FOUND', message: `REF image not found: ${args.refPath}` });
    }
    const report = await compareImageCrops({
      rtBytes: readFileSync(safeRt),
      ptBytes: readFileSync(safePt),
      ...(safeRef ? { refBytes: readFileSync(safeRef) } : {}),
      rois: args.rois as readonly CropRoiSpec[],
      ...(typeof args.coordinateMode === 'string' ? { coordinateMode: args.coordinateMode as CropCoordinateMode } : {}),
      ...(typeof args.excludeBackground === 'boolean' ? { excludeBackground: args.excludeBackground } : {}),
      ...(typeof args.backgroundWhiteThreshold === 'number' ? { backgroundWhiteThreshold: args.backgroundWhiteThreshold } : {}),
      ...(typeof args.maxLumaDiff === 'number' ? { maxLumaDiff: args.maxLumaDiff } : {}),
      ...(typeof args.maxHfRatio === 'number' ? { maxHfRatio: args.maxHfRatio } : {}),
      ...(typeof args.hfEps === 'number' ? { hfEps: args.hfEps } : {}),
      ...(typeof args.edgeThreshold === 'number' ? { edgeThreshold: args.edgeThreshold } : {}),
      ...(typeof args.chromaEdgeThreshold === 'number' ? { chromaEdgeThreshold: args.chromaEdgeThreshold } : {}),
      ...(typeof args.edgeLockThresholdPx === 'number' ? { edgeLockThresholdPx: args.edgeLockThresholdPx } : {}),
      ...(typeof args.edgeCompareMode === 'string' ? { edgeCompareMode: args.edgeCompareMode as CropEdgeCompareMode } : {}),
      ...(typeof args.maxEdgeChamferPx === 'number' ? { maxEdgeChamferPx: args.maxEdgeChamferPx } : {}),
      ...(typeof args.minWithin2PxRatio === 'number' ? { minWithin2PxRatio: args.minWithin2PxRatio } : {}),
      ...(safeSheetOut ? { contactSheetOut: safeSheetOut } : {}),
      ...(typeof args.contactSheetTilePx === 'number' ? { contactSheetTilePx: args.contactSheetTilePx } : {}),
      ...(safeEdgeOverlayOut ? { edgeOverlayOut: safeEdgeOverlayOut } : {}),
    });
    return toolOk({ ...report });
  }
  case 'describe': {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (action !== 'query_limits') {
      return toolRefusal({
        code: 'UNKNOWN_ACTION',
        message: `Unknown describe action "${action}". Supported actions: query_limits.`,
      });
    }
    const report = queryKernelLimits({
      ...(typeof args.query === 'string' ? { query: args.query } : {}),
      ...(typeof args.domain === 'string' ? { domain: args.domain as KernelLimitDomain } : {}),
      ...(typeof args.status === 'string' ? { status: args.status as KernelLimitStatus } : {}),
    });
    return toolOk({ ...report });
  }
    default:
      return null;
  }
}

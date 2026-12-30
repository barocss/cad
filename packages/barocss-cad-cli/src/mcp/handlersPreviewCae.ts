import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import {
  exportTimelineScript,
  replayTimelineScript,
  type TimelineScriptDocument,
  type TimelineScriptFormat,
} from '@barocss/cad-agent/timeline';
import { renderViews, type PictureCamera, type PictureViewId } from '@barocss/cad-agent/views';
import { digestOf } from '@barocss/cad-model/util/digest';
import {
  analyzeDfmForDoc,
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  analyzeToleranceStackUp,
  runCamBackplot,
  runCamEmitGCodeForWorkpiece,
  runCamPlanForWorkpiece,
  runCamSimulateStockForWorkpiece,
  runCamSoftJawForWorkpiece,
  type AnalyzeDfmInput,
  type AnalyzeFeaInput,
  type AnalyzeThermalInput,
  type AnalyzeToleranceInput,
  type CamBackplotInput,
  type CamEmitGCodeInput,
  type CamPlanInput,
  type CamSimulateStockInput,
  type CamSoftJawInput,
} from '../cae.ts';
import {
  exportRobotUsdFromAssembly,
  proposeRobotAnnotationReview,
  resolveRobotAssembly,
  validateCliCollisionMode,
  verifyExternalMotionClip,
  type MultiConvexOptions,
  type RobotExternalMotionVerifyInput,
} from '../robotSim2Real.ts';
import { validateRobotInputSafety } from '../robotMcpTools.ts';
import {
  comparePictureAgainstModel,
  type BinaryMaskInput,
  type PictureAlignMode,
  type SegmentationMode,
} from '../comparePicture.ts';
import {
  defaultSelectionSidecarPath,
  normalizeSelectionPayload,
  readSidecarSelection,
  type StudioSelectionSnapshot,
} from '../studioBridge.ts';
import { loadBcadDocument, saveBcadDocumentSafe, toCliRefusal, writeAtomicBytes } from '../refusal.ts';
import { isHiddenEntryName } from '../mcpHardening.ts';
import {
  type McpSession,
  type McpToolCallResult,
  commitSessionDoc,
  evalForSession,
  toolOk,
  toolRefusal,
  isRecord,
  isAllowedLoopbackBridgeUrl,
  isInsideRootDir,
  scopePath,
  resolveTargetDoc,
} from './sessionHelpers.ts';

export async function handlePreviewCaeTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult | null> {
  const evaluate = evalForSession();
  switch (name) {
  case 'render_preview': {
    const ev = evaluateDoc(session.doc, 0, 8, false);
    if (!ev.ok) return toolRefusal(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
    if (ev.bodies.length === 0) return toolRefusal({ code: 'NO_BODY', message: 'There is no body to render.' });
    const rendered = await renderViews(
      session.doc,
      ev.bodies,
      evaluate,
      {
        ...(Array.isArray(args.highlight) ? { highlight: args.highlight.filter((x): x is string => typeof x === 'string') } : {}),
        ...(typeof args.labels === 'string' && ['none', 'faces', 'edges', 'both'].includes(args.labels)
          ? { labels: args.labels as 'none' | 'faces' | 'edges' | 'both' }
          : {}),
      },
    );
    if (typeof rendered === 'string') {
      return toolRefusal({ code: 'RENDER_FAILED', message: rendered });
    }
    let savedPath: string | null = null;
    const pngBytes = Buffer.from(rendered.image, 'base64');
    if (typeof args.out === 'string' && args.out.trim()) {
      const safePngOut = scopePath(session, args.out);
      savedPath = writeAtomicBytes(safePngOut, pngBytes).path;
    }
    const includeInline = !savedPath || args.includeInline === true;
    const summaryPayload = {
      ok: true,
      imageSha256: rendered.imageSha256,
      bytes: pngBytes.byteLength,
      out: savedPath,
      views: rendered.views,
      notes: rendered.notes,
    };
    return toolOk(
      {
        ...summaryPayload,
        ...(includeInline ? { image: rendered.image } : {}),
      },
      includeInline
        ? { textSummary: summaryPayload, images: [{ data: rendered.image, mimeType: 'image/png' }] }
        : undefined,
    );
  }

  case 'export_script': {
    const target = await resolveTargetDoc(session, args.path);
    const formatRaw = typeof args.format === 'string' ? args.format.toLowerCase() : 'json';
    if (formatRaw !== 'json' && formatRaw !== 'js' && formatRaw !== 'cli') {
      return toolRefusal({ code: 'VALUE', message: `Unsupported export format "${formatRaw}". Expected json, js, or cli.` });
    }
    const res = exportTimelineScript(target.doc, {
      format: formatRaw as TimelineScriptFormat,
      ...(typeof args.preferCommands === 'boolean' ? { preferCommands: args.preferCommands } : {}),
      ...(typeof args.includeComments === 'boolean' ? { includeComments: args.includeComments } : {}),
      ...(target.path ? { sourceFile: target.path } : {}),
      ...(typeof args.outDocPath === 'string' && args.outDocPath.trim() ? { outDocPath: args.outDocPath.trim() } : {}),
    });
    let savedPath: string | null = null;
    if (typeof args.out === 'string' && args.out.trim()) {
      const safeScriptOut = scopePath(session, args.out);
      savedPath = writeAtomicBytes(safeScriptOut, res.text).path;
    }
    const includeInline = !savedPath || args.includeInline === true;
    return toolOk({
      ok: true,
      format: res.format,
      sha256: res.sha256,
      bytes: Buffer.byteLength(res.text, 'utf8'),
      out: savedPath,
      metadata: res.metadata,
      ...(includeInline ? { script: res.script, text: res.text } : {}),
    });
  }

  case 'replay_script': {
    let scriptInput: string | TimelineScriptDocument;
    if (typeof args.source === 'string') {
      scriptInput = args.source;
    } else if (isRecord(args.source)) {
      scriptInput = args.source as unknown as TimelineScriptDocument;
    } else if (typeof args.path === 'string' && args.path.trim()) {
      const absScript = scopePath(session, args.path);
      if (!existsSync(absScript)) {
        return toolRefusal({ code: 'SCRIPT_NOT_FOUND', message: `Script file not found: ${absScript}` });
      }
      scriptInput = readFileSync(absScript, 'utf8');
    } else {
      return toolRefusal({ code: 'VALUE', message: 'Pass either `source` (string or timeline JSON object) or `path`.' });
    }

    let baseDoc: StudioDoc = emptyDoc();
    if (typeof args.basePath === 'string' && args.basePath.trim()) {
      const safeBasePath = scopePath(session, args.basePath);
      const loadedBase = await loadBcadDocument(safeBasePath);
      if (!loadedBase.ok) return toolRefusal(loadedBase.refusal);
      baseDoc = loadedBase.doc;
    }

    const formatOpt = typeof args.format === 'string'
      ? (args.format === 'json' || args.format === 'js' ? args.format : null)
      : undefined;
    if (formatOpt === null) {
      return toolRefusal({ code: 'VALUE', message: '`format` must be "json" or "js".' });
    }

    const dryRun = args.dryRun === true;
    const replayed = await replayTimelineScript(scriptInput, evaluate, {
      baseDoc,
      ...(formatOpt ? { format: formatOpt } : {}),
    });

    let savedPath: string | null = null;
    if (!dryRun) {
      if (typeof args.savePath === 'string' && args.savePath.trim()) {
        const safeReplaySave = scopePath(session, args.savePath);
        const saved = await saveBcadDocumentSafe(safeReplaySave, replayed.doc);
        savedPath = saved.path;
        commitSessionDoc(session, replayed.doc, { bodies: replayed.state.bodies, docPath: saved.path, persist: false });
      } else {
        const committed = commitSessionDoc(session, replayed.doc, { bodies: replayed.state.bodies });
        savedPath = committed.saved?.path ?? null;
      }
    }

    return toolOk({
      ok: true,
      dryRun,
      stepsExecuted: replayed.stepsExecuted,
      revision: replayed.revision,
      digest: digestOf(replayed.doc),
      featureCount: replayed.doc.nodes.length,
      instanceCount: replayed.doc.instances?.length ?? 0,
      mateCount: replayed.doc.mates?.length ?? 0,
      parameterCount: Object.keys(replayed.doc.parameters ?? {}).length,
      partIdMap: replayed.partIdMap,
      featureIdMaps: replayed.featureIdMaps,
      savedPath,
    });
  }

  case 'compare_picture': {
    const target = await resolveTargetDoc(session, args.path);
    const ev = evaluateDoc(target.doc, 0, 8, false);
    if (!ev.ok) return toolRefusal(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
    if (!ev.bodies.length) return toolRefusal({ code: 'NO_BODY', message: 'There is no body to render and compare.' });

    let referenceBytes: Uint8Array;
    if (typeof args.referencePath === 'string' && args.referencePath.trim()) {
      const absRef = scopePath(session, args.referencePath);
      if (!existsSync(absRef)) {
        return toolRefusal({ code: 'IMAGE_NOT_FOUND', message: `Reference image not found: ${absRef}`, details: { path: absRef } });
      }
      referenceBytes = new Uint8Array(readFileSync(absRef));
    } else if (typeof args.referenceImage === 'string' && args.referenceImage.trim()) {
      const rawStr = args.referenceImage.trim();
      const dataMatch = /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawStr);
      const b64 = dataMatch ? dataMatch[1] : rawStr;
      referenceBytes = new Uint8Array(Buffer.from(b64, 'base64'));
    } else {
      return toolRefusal({ code: 'NO_REFERENCE', message: 'Pass either `referencePath` or `referenceImage` (PNG/JPEG).' });
    }

    const allowedViews = new Set(['front', 'top', 'right', 'isometric', 'back', 'left', 'opposite-isometric', 'sheet']);
    let view: PictureViewId | undefined;
    if (args.view !== undefined) {
      if (typeof args.view !== 'string' || !allowedViews.has(args.view)) {
        return toolRefusal({ code: 'VALUE', message: `Invalid view "${String(args.view)}".` });
      }
      view = args.view as PictureViewId;
    }

    const isVec3Tuple = (v: unknown): v is [number, number, number] => (
      Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
    );
    let camera: PictureCamera | undefined;
    if (args.camera !== undefined) {
      if (!isRecord(args.camera) || !isVec3Tuple(args.camera.position)) {
        return toolRefusal({ code: 'VALUE', message: '`camera.position` must be a finite [x, y, z] triple.' });
      }
      if (args.camera.target !== undefined && !isVec3Tuple(args.camera.target)) {
        return toolRefusal({ code: 'VALUE', message: '`camera.target` must be a finite [x, y, z] triple.' });
      }
      if (args.camera.up !== undefined && !isVec3Tuple(args.camera.up)) {
        return toolRefusal({ code: 'VALUE', message: '`camera.up` must be a finite [x, y, z] triple.' });
      }
      camera = {
        position: args.camera.position,
        ...(args.camera.target ? { target: args.camera.target } : {}),
        ...(args.camera.up ? { up: args.camera.up } : {}),
      };
    }

    const alignMode = args.alignMode === undefined ? undefined
      : args.alignMode === 'bbox-fit' || args.alignMode === 'pixel'
        ? args.alignMode as PictureAlignMode
        : null;
    if (alignMode === null) {
      return toolRefusal({ code: 'VALUE', message: '`alignMode` must be "bbox-fit" or "pixel".' });
    }

    const segmentationMode = args.segmentationMode === undefined ? undefined
      : args.segmentationMode === 'auto' || args.segmentationMode === 'alpha' || args.segmentationMode === 'color' || args.segmentationMode === 'mask'
        ? args.segmentationMode as SegmentationMode
        : null;
    if (segmentationMode === null) {
      return toolRefusal({ code: 'VALUE', message: '`segmentationMode` must be "auto", "alpha", "color", or "mask".' });
    }

    let backgroundColor: [number, number, number] | undefined;
    if (args.backgroundColor !== undefined) {
      if (
        !Array.isArray(args.backgroundColor) ||
        args.backgroundColor.length !== 3 ||
        args.backgroundColor.some(c => typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 255)
      ) {
        return toolRefusal({
          code: 'VALUE',
          message: '`backgroundColor` must be an [r, g, b] triple of finite numbers between 0 and 255.',
        });
      }
      backgroundColor = [args.backgroundColor[0], args.backgroundColor[1], args.backgroundColor[2]];
    }

    let threshold: number | undefined;
    if (args.threshold !== undefined) {
      if (typeof args.threshold !== 'number' || !Number.isFinite(args.threshold) || args.threshold < 0 || args.threshold > 255) {
        return toolRefusal({
          code: 'VALUE',
          message: '`threshold` must be a finite number between 0 and 255.',
        });
      }
      threshold = args.threshold;
    }

    let mask: BinaryMaskInput | undefined;
    if (args.mask !== undefined) {
      if (!Array.isArray(args.mask) && !isRecord(args.mask)) {
        return toolRefusal({
          code: 'INVALID_MASK',
          message: '`mask` must be a binary array or mask object ({ width, height, rle | data | rows | base64 }).',
        });
      }
      mask = args.mask as BinaryMaskInput;
    }

    const hasDiffOut = typeof args.diffOut === 'string' && args.diffOut.trim().length > 0;
    const hasEdgeOverlayOut = typeof args.edgeOverlayOut === 'string' && args.edgeOverlayOut.trim().length > 0;
    if (args.edgeOverlayOut !== undefined && !hasEdgeOverlayOut) {
      return toolRefusal({ code: 'VALUE', message: '`edgeOverlayOut` must be a non-empty string file path.' });
    }
    const includeDiffImage = typeof args.includeDiffImage === 'boolean' ? args.includeDiffImage : !hasDiffOut;
    const report = await comparePictureAgainstModel(target.doc, ev.bodies, {
      referenceBytes,
      ...(view ? { view } : {}),
      ...(camera ? { camera } : {}),
      ...(typeof args.size === 'number' ? { size: args.size } : {}),
      ...(typeof args.padding === 'number' ? { padding: args.padding } : {}),
      ...(typeof args.hiddenLines === 'boolean' ? { hiddenLines: args.hiddenLines } : {}),
      ...(alignMode ? { alignMode } : {}),
      ...(threshold !== undefined ? { threshold } : {}),
      ...(segmentationMode ? { segmentationMode } : {}),
      ...(backgroundColor ? { backgroundColor } : {}),
      ...(mask !== undefined ? { mask } : {}),
      ...(hasDiffOut ? { diffOut: scopePath(session, args.diffOut as string) } : {}),
      ...(hasEdgeOverlayOut ? { edgeOverlayOut: scopePath(session, args.edgeOverlayOut as string) } : {}),
      ...(typeof args.edgeThreshold === 'number' ? { edgeThreshold: args.edgeThreshold } : {}),
      ...(typeof args.chromaEdgeThreshold === 'number' ? { chromaEdgeThreshold: args.chromaEdgeThreshold } : {}),
      ...(typeof args.edgeLockThresholdPx === 'number' ? { edgeLockThresholdPx: args.edgeLockThresholdPx } : {}),
      includeDiffImage,
    });
    const reportRecord = report as unknown as Record<string, unknown>;
    if (typeof report.diffImage === 'string' && report.diffImage.length > 0) {
      const textSummary: Record<string, unknown> = { ...reportRecord };
      delete textSummary.diffImage;
      return toolOk(reportRecord, {
        textSummary,
        images: [{ data: report.diffImage, mimeType: 'image/png' }],
      });
    }
    return toolOk(reportRecord);
  }

  case 'workspace_list': {
    const dirArg = typeof args.dir === 'string' && args.dir.trim() ? scopePath(session, args.dir.trim()) : null;
    const rawTargetDir = dirArg ?? session.workspaceDir ?? (session.docPath ? dirname(session.docPath) : null);
    const targetDir = rawTargetDir ? scopePath(session, rawTargetDir) : null;
    const files: Array<{ name: string; path: string; sizeBytes: number; mtimeMs: number; active: boolean }> = [];
    if (targetDir && existsSync(targetDir)) {
      const targetDirReal = realpathSync(targetDir);
      for (const entry of readdirSync(targetDir)) {
        if (isHiddenEntryName(entry)) continue;
        if (!entry.toLowerCase().endsWith('.bcad')) continue;
        const full = join(targetDir, entry);
        try {
          const fullReal = realpathSync(full);
          if (!isInsideRootDir(targetDirReal, fullReal)) continue;
          const st = statSync(fullReal);
          if (!st.isFile()) continue;
          files.push({
            name: entry,
            path: full,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            active: session.docPath === full,
          });
        } catch {
          // Ignore unreadable or broken entries.
        }
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
    }
    return toolOk({
      ok: true,
      workspaceDir: targetDir,
      activeDocPath: session.docPath,
      files,
    });
  }

  case 'studio_selection': {
    const bridgeBase =
      (typeof args.bridgeUrl === 'string' && args.bridgeUrl.trim() ? args.bridgeUrl.trim() : null) ??
      session.bridgeUrl ??
      process.env.BAROCSS_STUDIO_BRIDGE_URL ??
      null;
    if (bridgeBase) {
      if (!isAllowedLoopbackBridgeUrl(bridgeBase)) {
        return toolRefusal({
          code: 'BRIDGE_URL_DENIED',
          message: `Refusing non-loopback or malformed Studio bridgeUrl "${bridgeBase}". Only local loopback http://127.0.0.1, http://localhost, or http://[::1] URLs are allowed.`,
          details: { bridgeUrl: bridgeBase },
        });
      }
      try {
        const url = `${bridgeBase.replace(/\/+$/, '')}/api/mcp-live-selection`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { selection?: unknown };
          const selection: StudioSelectionSnapshot | null = data.selection
            ? normalizeSelectionPayload(data.selection)
            : null;
          return toolOk({ ok: true, source: 'bridge-http', selection });
        }
      } catch {
        // Fall back to sidecar file if local loopback HTTP bridge is offline.
      }
    }
    const sidecarPath = defaultSelectionSidecarPath(session.docPath, session.workspaceDir);
    const sidecar = readSidecarSelection(sidecarPath);
    if (sidecar) {
      return toolOk({ ok: true, source: 'sidecar', selection: sidecar });
    }
    return toolOk({ ok: true, source: 'none', selection: null });
  }

  case 'analyze_fea': {
    const target = await resolveTargetDoc(session, args.path);
    const report = analyzeFeaForDoc(target.doc, args as unknown as AnalyzeFeaInput);
    return toolOk(report as unknown as Record<string, unknown>);
  }

  case 'analyze_thermal': {
    const target = await resolveTargetDoc(session, args.path);
    const report = analyzeThermalForDoc(target.doc, args as unknown as AnalyzeThermalInput);
    return toolOk(report as unknown as Record<string, unknown>);
  }

  case 'analyze_dfm': {
    const target = await resolveTargetDoc(session, args.path);
    const report = analyzeDfmForDoc(target.doc, args as unknown as AnalyzeDfmInput);
    return toolOk(report as unknown as Record<string, unknown>);
  }

  case 'analyze_tolerance': {
    const report = analyzeToleranceStackUp(args as unknown as AnalyzeToleranceInput);
    return toolOk(report as unknown as Record<string, unknown>);
  }

  case 'manufacturing_export': {
    const rawAction = typeof args.action === 'string' ? args.action.trim() : '';
    const rawDocPath =
      typeof args.docPath === 'string' && args.docPath.trim()
        ? args.docPath.trim()
        : typeof args.path === 'string' && args.path.trim()
          ? args.path.trim()
          : undefined;
    const scopedDocPath = rawDocPath ? scopePath(session, rawDocPath) : undefined;
    const hasInlineSource = typeof args.source === 'string' && args.source.trim().length > 0;
    const baseWorkpiece = {
      ...(hasInlineSource ? { source: args.source as string } : {}),
      ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
      ...(!hasInlineSource && !scopedDocPath ? { doc: session.doc } : {}),
      ...(typeof args.body === 'string' && args.body.trim() ? { body: args.body.trim() } : {}),
      ...(typeof args.partName === 'string' && args.partName.trim() ? { partName: args.partName.trim() } : {}),
    };

    // Strip all path, workpiece, and internal runtime keys before spreading into CAM engines
    // so raw unscoped paths or injected objects can never overwrite sandboxed paths.
    const restArgs: Record<string, unknown> = {};
    const strippedKeys = new Set([
      'action',
      'path',
      'docPath',
      'doc',
      'source',
      'urdf',
      'mjcf',
      'body',
      'partName',
      'stepOut',
      'htmlOut',
      'gcodePath',
      'out',
      'barocadRuntime',
    ]);
    for (const [k, v] of Object.entries(args)) {
      if (!strippedKeys.has(k)) restArgs[k] = v;
    }

    if (rawAction === 'cam_plan' || rawAction === 'plan') {
      const report = await runCamPlanForWorkpiece({
        ...(restArgs as Omit<CamPlanInput, 'source' | 'docPath' | 'doc' | 'body' | 'partName'>),
        ...baseWorkpiece,
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'cam_soft_jaw' || rawAction === 'soft_jaw') {
      const scopedStepOut =
        typeof args.stepOut === 'string' && args.stepOut.trim()
          ? scopePath(session, args.stepOut.trim())
          : undefined;
      const scopedHtmlOut =
        typeof args.htmlOut === 'string' && args.htmlOut.trim()
          ? scopePath(session, args.htmlOut.trim())
          : undefined;
      const report = await runCamSoftJawForWorkpiece({
        ...(restArgs as Omit<CamSoftJawInput, 'source' | 'docPath' | 'doc' | 'body' | 'partName' | 'stepOut' | 'htmlOut'>),
        ...baseWorkpiece,
        ...(scopedStepOut ? { stepOut: scopedStepOut } : {}),
        ...(scopedHtmlOut ? { htmlOut: scopedHtmlOut } : {}),
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'cam_simulate_stock' || rawAction === 'simulate_stock') {
      const report = await runCamSimulateStockForWorkpiece({
        ...(restArgs as Omit<CamSimulateStockInput, 'source' | 'docPath' | 'doc' | 'body' | 'partName'>),
        ...baseWorkpiece,
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'cam_backplot' || rawAction === 'backplot') {
      const scopedGcodePath =
        typeof args.gcodePath === 'string' && args.gcodePath.trim()
          ? scopePath(session, args.gcodePath.trim())
          : undefined;
      const report = await runCamBackplot({
        ...(restArgs as Omit<CamBackplotInput, 'source' | 'docPath' | 'doc' | 'body' | 'partName' | 'gcodePath'>),
        ...baseWorkpiece,
        ...(scopedGcodePath ? { gcodePath: scopedGcodePath } : {}),
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'cam_emit_gcode' || rawAction === 'emit_gcode') {
      const scopedOut =
        typeof args.out === 'string' && args.out.trim()
          ? scopePath(session, args.out.trim())
          : undefined;
      const report = await runCamEmitGCodeForWorkpiece({
        ...(restArgs as Omit<CamEmitGCodeInput, 'source' | 'docPath' | 'doc' | 'body' | 'partName' | 'out'>),
        ...baseWorkpiece,
        ...(scopedOut ? { out: scopedOut } : {}),
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'export_usd') {
      const safetyErr = validateRobotInputSafety(args, 'export_usd');
      if (safetyErr) {
        return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
      }
      if (args.out !== undefined && (typeof args.out !== 'string' || !args.out.trim())) {
        return toolRefusal({ code: 'ROBOT_INVALID_INPUT', message: 'export_usd: "out" must be a non-empty string file path.' });
      }
      if (args.docPath !== undefined && (typeof args.docPath !== 'string' || !args.docPath.trim())) {
        return toolRefusal({ code: 'ROBOT_INVALID_INPUT', message: 'export_usd: "docPath" must be a non-empty string file path.' });
      }
      const scopedOut =
        typeof args.out === 'string' && args.out.trim()
          ? scopePath(session, args.out.trim())
          : undefined;
      const collisionMode = validateCliCollisionMode(args.collisionMode);
      const multiConvex = isRecord(args.multiConvex) ? (args.multiConvex as MultiConvexOptions) : undefined;
      if (args.multiConvex !== undefined && !isRecord(args.multiConvex)) {
        return toolRefusal({ code: 'ROBOT_INVALID_INPUT', message: 'export_usd: "multiConvex" must be an object.' });
      }
      const hasInlineUrdf = typeof args.urdf === 'string' && args.urdf.trim().length > 0;
      const hasInlineMjcf = typeof args.mjcf === 'string' && args.mjcf.trim().length > 0;
      const resolved = await resolveRobotAssembly({
        ...(hasInlineSource ? { source: args.source as string } : {}),
        ...(hasInlineUrdf ? { urdf: args.urdf as string } : {}),
        ...(hasInlineMjcf ? { mjcf: args.mjcf as string } : {}),
        ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
        ...(!hasInlineSource && !hasInlineUrdf && !hasInlineMjcf && !scopedDocPath ? { doc: session.doc } : {}),
      });
      const leaveOut: 'cam'[] =
        Array.isArray(args.leave_out) && args.leave_out.includes('cam') ? ['cam'] : [];
      const report = exportRobotUsdFromAssembly(resolved, {
        ...(typeof args.name === 'string' && args.name.trim() ? { name: args.name.trim() } : {}),
        ...(collisionMode ? { collisionMode } : {}),
        ...(multiConvex ? { multiConvex } : {}),
        ...(leaveOut.length ? { leaveOut } : {}),
        ...(scopedOut ? { out: scopedOut } : {}),
      });
      return toolOk({ action: rawAction, ...(report as unknown as Record<string, unknown>) });
    }
    if (rawAction === 'annotate_review' || rawAction === 'robot_annotate') {
      const safetyErr = validateRobotInputSafety(args, rawAction);
      if (safetyErr) {
        return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
      }
      if (args.docPath !== undefined && (typeof args.docPath !== 'string' || !args.docPath.trim())) {
        return toolRefusal({ code: 'ROBOT_INVALID_INPUT', message: `${rawAction}: "docPath" must be a non-empty string file path.` });
      }
      const mode = typeof args.mode === 'string' ? args.mode.trim() : 'propose';
      if (mode !== 'propose' && mode !== 'verify_motion') {
        return toolRefusal({
          code: 'ROBOT_INVALID_INPUT',
          message: `manufacturing_export.${rawAction} "mode" must be "propose" or "verify_motion" (got "${mode}").`,
        });
      }
      const hasInlineUrdf = typeof args.urdf === 'string' && args.urdf.trim().length > 0;
      const hasInlineMjcf = typeof args.mjcf === 'string' && args.mjcf.trim().length > 0;
      const resolved = await resolveRobotAssembly({
        ...(hasInlineSource ? { source: args.source as string } : {}),
        ...(hasInlineUrdf ? { urdf: args.urdf as string } : {}),
        ...(hasInlineMjcf ? { mjcf: args.mjcf as string } : {}),
        ...(scopedDocPath ? { docPath: scopedDocPath } : {}),
        ...(!hasInlineSource && !hasInlineUrdf && !hasInlineMjcf && !scopedDocPath ? { doc: session.doc } : {}),
      });
      if (mode === 'propose') {
        const proposal = proposeRobotAnnotationReview(resolved);
        return toolOk({ action: rawAction, ...(proposal as unknown as Record<string, unknown>) });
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
      return toolOk({ action: rawAction, ...(verified as unknown as Record<string, unknown>) });
    }
    return toolRefusal({
      code: 'UNKNOWN_ACTION',
      message: `Unknown manufacturing_export action "${rawAction}". Supported actions: cam_plan (plan), cam_soft_jaw (soft_jaw), cam_simulate_stock (simulate_stock), cam_backplot (backplot), cam_emit_gcode (emit_gcode), export_usd, annotate_review (robot_annotate).`,
    });
  }
    default:
      return null;
  }
}

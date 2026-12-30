import { existsSync, readFileSync } from 'node:fs';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { createCommandStack, currentDoc, stackDepth } from '@barocss/cad-model/history/commandStack';
import {
  insertLinkedDesign,
  refreshLinkedDesigns,
  relinkOccurrence,
  setOccurrenceConfiguration,
  type RefreshLinkedDesignSource,
} from '@barocss/cad-model/assembly/linkedDesign';
import {
  auditContinuumExportHonesty,
  checkContinuumInterference,
  CONTINUUM_REFUSAL_CODES,
  CONTINUUM_REPORT_SCHEMA,
  evaluateContinuumFk,
  exportContinuumMjcf,
  solveContinuumIk,
  type ContinuumIkTarget,
  type ContinuumMechanismSpec,
  type ContinuumObstacle,
  type ContinuumPoseInput,
} from '@barocss/cad-model/robot';
import { cadCommandRegistry } from '@barocss/cad-model/commands/commandRegistry';
import { digestOf } from '@barocss/cad-model/util/digest';
import {
  deletePluginNamespaceEntry,
  getPluginNamespaceEntry,
  isValidCacheSaveMode,
  listPluginNamespaceEntries,
  openDesignContainerWithTrustedCache,
  saveDesignContainerZipWithTrustedCache,
  saveStudioFileWithTrustedCache,
  setPluginNamespaceEntry,
  type CacheSaveMode,
} from '@barocss/cad-model/doc';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { FileSystemTrustedCacheStore } from '../cacheStore.ts';
import { loadBodyFromFile, resolveBodyFromDoc, runBodyComparison } from '../compareBodies.ts';
import { checkMeshFile, quadGateMeshFile, repairMeshFileToPath } from '../meshCheckRepair.ts';
import type { MeshRepairSteps } from '@barocss/cad';
import { loadBcadDocument, writeAtomicBytes } from '../refusal.ts';
import { WasmPluginError, inspectWasmPluginArchive, runWasmPluginTransaction } from '@barocss/plugin-runtime';
import { createAllowedFileReader, loadWasmPluginArchiveFromPath } from '../wasm-plugin-cli.ts';
import {
  type McpSession,
  type McpToolCallResult,
  commitSessionDoc,
  toolOk,
  toolRefusal,
  isRecord,
  MAX_MCP_PLUGIN_ENTRY_BYTES,
  scopePath,
  resolveSessionCacheDir,
  decodeStrictPluginBase64,
  resolveTargetDoc,
} from './sessionHelpers.ts';

export async function handleAssemblyPluginMeshTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult | null> {
  switch (name) {
  case 'contact.enable_sets': {
    const res = cadCommandRegistry.execute({ doc: session.doc }, 'contact.enable_sets', args);
    if (!res.ok) {
      return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
    }
    const finalized = commitSessionDoc(session, res.doc);
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      ...(res.receipt ?? {}),
      savedPath: finalized.path,
    });
  }

  case 'contact.add_pair': {
    const res = cadCommandRegistry.execute({ doc: session.doc }, 'contact.add_pair', args);
    if (!res.ok) {
      return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
    }
    const finalized = commitSessionDoc(session, res.doc);
    return toolOk({
      ok: true,
      revision: finalized.revision,
      digest: finalized.digest,
      ...(res.receipt ?? {}),
      savedPath: finalized.path,
    });
  }

  case 'contact.list': {
    const target = await resolveTargetDoc(session, args.path);
    const res = cadCommandRegistry.execute({ doc: target.doc }, 'contact.list', {});
    if (!res.ok) {
      return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
    }
    return toolOk({
      ok: true,
      revision: revisionOf(target.doc),
      digest: digestOf(target.doc),
      ...(res.receipt ?? {}),
    });
  }

  case 'insert_linked_design': {
    let sourceDoc: StudioDoc | undefined;
    let resolvedSourcePath = typeof args.sourcePath === 'string' && args.sourcePath.trim() ? args.sourcePath.trim() : undefined;
    if (resolvedSourcePath) {
      const safePath = scopePath(session, resolvedSourcePath);
      const loaded = await loadBcadDocument(safePath);
      if (!loaded.ok) return toolRefusal(loaded.refusal);
      sourceDoc = loaded.doc;
      resolvedSourcePath = args.sourcePath as string;
    } else if (isRecord(args.doc)) {
      sourceDoc = args.doc as unknown as StudioDoc;
    }
    const inserted = insertLinkedDesign(session.doc, {
      ...(sourceDoc ? { doc: sourceDoc } : {}),
      ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}),
      ...(resolvedSourcePath ? { sourcePath: resolvedSourcePath } : {}),
      ...(typeof args.name === 'string' ? { name: args.name } : {}),
      ...(typeof args.rev === 'string' ? { rev: args.rev } : {}),
      ...(typeof args.configurationRowId === 'string' ? { configurationRowId: args.configurationRowId } : {}),
      ...(typeof args.configurationId === 'string' ? { configurationId: args.configurationId } : {}),
      ...(isRecord(args.parameterOverrides) ? { parameterOverrides: args.parameterOverrides as Record<string, number> } : {}),
      ...(Array.isArray(args.position) && args.position.length === 3 ? { position: args.position as [number, number, number] } : {}),
      ...(Array.isArray(args.rotation) && args.rotation.length === 3 ? { rotation: args.rotation as [number, number, number] } : {}),
      ...(typeof args.grounded === 'boolean' ? { grounded: args.grounded } : {}),
      ...(args.frameIsolation === 'shared' || args.frameIsolation === 'local-only' ? { frameIsolation: args.frameIsolation } : {}),
    });
    const finalized = commitSessionDoc(session, inserted.doc);
    return toolOk({
      ok: true,
      occurrenceId: inserted.occurrenceId,
      sourceId: inserted.sourceId,
      sourceDigest: inserted.sourceDigest,
      ...(inserted.configurationRowId ? { configurationRowId: inserted.configurationRowId } : {}),
      ...(inserted.configurationId ? { configurationId: inserted.configurationId } : {}),
      ...(inserted.partNumber ? { partNumber: inserted.partNumber } : {}),
      problems: inserted.problems,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'set_occurrence_configuration': {
    const occurrenceId = typeof args.occurrenceId === 'string' ? args.occurrenceId.trim() : '';
    if (!occurrenceId) {
      return toolRefusal({ code: 'INPUT_TARGET', message: 'set_occurrence_configuration requires a non-empty occurrenceId.' });
    }
    const updated = setOccurrenceConfiguration(session.doc, occurrenceId, {
      ...(args.configurationRowId !== undefined ? { configurationRowId: args.configurationRowId as string | null } : {}),
      ...(args.configurationId !== undefined ? { configurationId: args.configurationId as string | null } : {}),
      ...(args.parameterOverrides !== undefined ? { parameterOverrides: args.parameterOverrides as Record<string, number> | null } : {}),
    });
    const finalized = commitSessionDoc(session, updated.doc);
    return toolOk({
      ok: true,
      occurrenceId: updated.occurrenceId,
      ...(updated.configurationRowId ? { configurationRowId: updated.configurationRowId } : {}),
      ...(updated.configurationId ? { configurationId: updated.configurationId } : {}),
      ...(updated.partNumber ? { partNumber: updated.partNumber } : {}),
      problems: updated.problems,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'relink_occurrence': {
    const occurrenceId = typeof args.occurrenceId === 'string' ? args.occurrenceId.trim() : '';
    if (!occurrenceId) {
      return toolRefusal({ code: 'INPUT_TARGET', message: 'relink_occurrence requires a non-empty occurrenceId.' });
    }
    let replacementDoc: StudioDoc | undefined;
    const sourcePath = typeof args.sourcePath === 'string' && args.sourcePath.trim() ? args.sourcePath.trim() : undefined;
    if (sourcePath) {
      const safePath = scopePath(session, sourcePath);
      const loaded = await loadBcadDocument(safePath);
      if (!loaded.ok) return toolRefusal(loaded.refusal);
      replacementDoc = loaded.doc;
    } else if (isRecord(args.doc)) {
      replacementDoc = args.doc as unknown as StudioDoc;
    }
    if (!replacementDoc) {
      return toolRefusal({ code: 'RELINK_INVALID', message: 'relink_occurrence requires either sourcePath or doc.' });
    }
    const relinked = relinkOccurrence(session.doc, occurrenceId, {
      doc: replacementDoc,
      ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}),
      ...(sourcePath ? { sourcePath } : {}),
      ...(typeof args.name === 'string' ? { name: args.name } : {}),
      ...(typeof args.rev === 'string' ? { rev: args.rev } : {}),
      ...(args.configurationRowId !== undefined ? { configurationRowId: args.configurationRowId as string | null } : {}),
      ...(args.configurationId !== undefined ? { configurationId: args.configurationId as string | null } : {}),
      ...(args.parameterOverrides !== undefined ? { parameterOverrides: args.parameterOverrides as Record<string, number> | null } : {}),
    });
    const finalized = commitSessionDoc(session, relinked.doc);
    return toolOk({
      ok: true,
      occurrenceId: relinked.occurrenceId,
      ...(relinked.oldSourceId ? { oldSourceId: relinked.oldSourceId } : {}),
      newSourceId: relinked.newSourceId,
      timelineOrderPreserved: relinked.timelineOrderPreserved,
      retargetedCounts: relinked.retargetedCounts,
      relinkDiagnostics: relinked.relinkDiagnostics,
      problems: relinked.problems,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }

  case 'refresh_linked_designs': {
    const refreshSources: RefreshLinkedDesignSource[] = [];
    if (Array.isArray(args.sources) && args.sources.length > 0) {
      for (const entry of args.sources) {
        if (!isRecord(entry)) {
          return toolRefusal({ code: 'LINKED_DESIGN_INVALID', message: 'refresh_linked_designs sources entries must be objects.' });
        }
        const sourcePath = typeof entry.sourcePath === 'string' && entry.sourcePath.trim() ? entry.sourcePath.trim() : undefined;
        let loadedDoc: StudioDoc | undefined;
        if (isRecord(entry.doc)) {
          loadedDoc = entry.doc as unknown as StudioDoc;
        } else if (sourcePath) {
          const safePath = scopePath(session, sourcePath);
          const loaded = await loadBcadDocument(safePath);
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          loadedDoc = loaded.doc;
        } else if (typeof entry.sourceId === 'string' && session.doc.linkedDesigns?.[entry.sourceId]?.sourcePath) {
          const defPath = session.doc.linkedDesigns[entry.sourceId].sourcePath!;
          const safePath = scopePath(session, defPath);
          const loaded = await loadBcadDocument(safePath);
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          loadedDoc = loaded.doc;
        }
        if (!loadedDoc) {
          return toolRefusal({ code: 'LINKED_DESIGN_INVALID', message: 'Each refresh_linked_designs source requires doc or a readable sourcePath.' });
        }
        refreshSources.push({
          ...(typeof entry.sourceId === 'string' ? { sourceId: entry.sourceId } : {}),
          ...(sourcePath ? { sourcePath } : {}),
          doc: loadedDoc,
          ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
          ...(typeof entry.rev === 'string' ? { rev: entry.rev } : {}),
        });
      }
    } else {
      for (const def of Object.values(session.doc.linkedDesigns ?? {})) {
        if (!def.sourcePath) continue;
        const safePath = scopePath(session, def.sourcePath);
        const loaded = await loadBcadDocument(safePath);
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        refreshSources.push({ sourceId: def.id, sourcePath: def.sourcePath, doc: loaded.doc });
      }
    }
    const refreshed = refreshLinkedDesigns(session.doc, refreshSources);
    const finalized = commitSessionDoc(session, refreshed.doc);
    return toolOk({
      ok: true,
      refreshedDesignIds: refreshed.refreshedDesignIds,
      updatedOccurrences: refreshed.updatedOccurrences,
      relinkDiagnostics: refreshed.relinkDiagnostics,
      problems: refreshed.problems,
      revision: finalized.revision,
      digest: finalized.digest,
      savedPath: finalized.path,
    });
  }
  case 'save_with_cache': {
    const rawMode = args.cache;
    if (!isValidCacheSaveMode(rawMode)) {
      return toolRefusal({
        code: 'VALUE',
        message: `save_with_cache \`cache\` must be "embedded", "store", or "none" (got ${JSON.stringify(rawMode)}).`,
      });
    }
    const rawOut = typeof args.out === 'string' && args.out.trim() ? args.out.trim() : session.docPath;
    if (!rawOut) {
      return toolRefusal({
        code: 'INPUT_PATH',
        message: 'save_with_cache requires `out` when the session has no active docPath.',
      });
    }
    const safeOut = scopePath(session, rawOut);
    const fmt = args.containerFormat === undefined ? 'bcadpack' : args.containerFormat;
    if (fmt !== 'bcadpack' && fmt !== 'zip') {
      return toolRefusal({ code: 'VALUE', message: `containerFormat must be "bcadpack" or "zip" (got ${JSON.stringify(fmt)}).` });
    }
    const cacheDir = rawMode === 'store' || args.cacheDir !== undefined
      ? resolveSessionCacheDir(session, args.cacheDir)
      : undefined;
    const store = rawMode === 'store' && cacheDir ? new FileSystemTrustedCacheStore(cacheDir) : undefined;
    const trustIdentity = typeof args.buildCommitSha === 'string' && args.buildCommitSha.trim()
      ? { buildCommitSha: args.buildCommitSha.trim() }
      : undefined;
    const saved = fmt === 'zip'
      ? await saveDesignContainerZipWithTrustedCache(session.doc, { cache: rawMode as CacheSaveMode, cacheStore: store, trustIdentity })
      : await saveStudioFileWithTrustedCache(session.doc, { cache: rawMode as CacheSaveMode, cacheStore: store, trustIdentity });
    const written = writeAtomicBytes(safeOut, saved.bytes);
    return toolOk({
      ok: true,
      out: written.path,
      fileSha256: written.sha256,
      bytes: written.bytes,
      cacheMode: saved.cacheMode,
      containerFormat: saved.containerFormat,
      cachedBodyCount: saved.cachedBodyCount,
      adoptable: saved.adoptable,
      ...(saved.nonAdoptableReason ? { nonAdoptableReason: saved.nonAdoptableReason } : {}),
      trustKey: saved.trustKey,
      pluginEntries: saved.pluginEntries,
    });
  }

  case 'inspect_trusted_cache': {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    if (!rawPath) {
      return toolRefusal({ code: 'INPUT_PATH', message: 'inspect_trusted_cache requires a non-empty `path`.' });
    }
    const safePath = scopePath(session, rawPath);
    if (!existsSync(safePath)) {
      return toolRefusal({ code: 'DOCUMENT_NOT_FOUND', message: `Document file does not exist: ${rawPath}` });
    }
    const buf = readFileSync(safePath);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const cacheDir = resolveSessionCacheDir(session, args.cacheDir);
    const store = new FileSystemTrustedCacheStore(cacheDir);
    const trustIdentity = typeof args.buildCommitSha === 'string' && args.buildCommitSha.trim()
      ? { buildCommitSha: args.buildCommitSha.trim() }
      : undefined;
    const opened = await openDesignContainerWithTrustedCache(bytes, { cacheStore: store, trustIdentity });
    if (!opened.ok) {
      return toolRefusal({ code: 'INVALID_DOCUMENT', message: opened.error });
    }
    return toolOk({
      ok: true,
      path: safePath,
      adopted: opened.state.adopted,
      cacheSource: opened.state.cacheSource,
      ...(opened.state.fallbackReason ? { fallbackReason: opened.state.fallbackReason } : {}),
      evaluatedFeatures: opened.state.evaluatedFeatures,
      reusedFeatures: opened.state.reusedFeatures,
      stepReparsedCount: opened.state.stepReparsedCount,
      outputCount: opened.state.outputs.length,
      trustKey: opened.state.trustKey,
      pluginEntries: opened.pluginEntries,
    });
  }

  case 'plugin_namespace_data': {
    const action = args.action;
    if (action !== 'list' && action !== 'get' && action !== 'set' && action !== 'delete') {
      return toolRefusal({ code: 'VALUE', message: 'plugin_namespace_data `action` must be list | get | set | delete.' });
    }
    if (action === 'list') {
      const pid = typeof args.pluginId === 'string' && args.pluginId.trim() ? args.pluginId.trim() : undefined;
      return toolOk({
        ok: true,
        action,
        entries: listPluginNamespaceEntries(session.doc, pid),
        revision: revisionOf(session.doc),
      });
    }
    const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : '';
    const relativePath = typeof args.relativePath === 'string' ? args.relativePath.trim() : '';
    if (!pluginId || !relativePath) {
      return toolRefusal({ code: 'VALUE', message: `plugin_namespace_data action "${action}" requires non-empty pluginId and relativePath.` });
    }
    if (action === 'get') {
      const entry = getPluginNamespaceEntry(session.doc, pluginId, relativePath);
      if (!entry) {
        return toolRefusal({ code: 'NOT_FOUND', message: `Plugin namespace entry plugins/${pluginId}/${relativePath} not found.` });
      }
      return toolOk({
        ok: true,
        action,
        entry: {
          pluginId: entry.pluginId,
          relativePath: entry.relativePath,
          fullPath: entry.fullPath,
          byteLength: entry.bytes.byteLength,
          sha256: entry.sha256,
          base64: Buffer.from(entry.bytes).toString('base64'),
        },
        revision: revisionOf(session.doc),
      });
    }
    if (action === 'set') {
      const hasText = typeof args.text === 'string';
      const hasBase64 = typeof args.base64 === 'string';
      if (hasText === hasBase64) {
        return toolRefusal({ code: 'VALUE', message: 'plugin_namespace_data action "set" requires exactly one of `text` or `base64`.' });
      }
      let payload: string | Uint8Array;
      if (hasText) {
        const text = args.text as string;
        const byteLen = Buffer.byteLength(text, 'utf8');
        if (byteLen > MAX_MCP_PLUGIN_ENTRY_BYTES) {
          return toolRefusal({
            code: 'VALUE',
            message: `plugin_namespace_data text payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes (got ${byteLen}).`,
          });
        }
        payload = text;
      } else {
        const decoded = decodeStrictPluginBase64(args.base64 as string);
        if (!(decoded instanceof Uint8Array)) {
          return toolRefusal({ code: 'VALUE', message: decoded.error });
        }
        payload = decoded;
      }
      const nextDoc = setPluginNamespaceEntry(session.doc, pluginId, relativePath, payload);
      const finalized = commitSessionDoc(session, nextDoc);
      return toolOk({
        ok: true,
        action,
        entries: listPluginNamespaceEntries(nextDoc, pluginId),
        revision: finalized.revision,
        savedPath: finalized.path,
      });
    }
    const nextDoc = deletePluginNamespaceEntry(session.doc, pluginId, relativePath);
    const finalized = commitSessionDoc(session, nextDoc);
    return toolOk({
      ok: true,
      action,
      entries: listPluginNamespaceEntries(nextDoc, pluginId),
      revision: finalized.revision,
      savedPath: finalized.path,
    });
  }
  case 'compare_bodies': {
    if (args.pathA !== undefined && (typeof args.pathA !== 'string' || !args.pathA.trim())) {
      return toolRefusal({ code: 'VALUE', message: 'compare_bodies `pathA` must be a non-empty string when provided.' });
    }
    if (args.pathB !== undefined && (typeof args.pathB !== 'string' || !args.pathB.trim())) {
      return toolRefusal({ code: 'VALUE', message: 'compare_bodies `pathB` must be a non-empty string when provided.' });
    }
    if (args.bodyA !== undefined && (typeof args.bodyA !== 'string' || !args.bodyA.trim())) {
      return toolRefusal({ code: 'VALUE', message: 'compare_bodies `bodyA` must be a non-empty string when provided.' });
    }
    if (args.bodyB !== undefined && (typeof args.bodyB !== 'string' || !args.bodyB.trim())) {
      return toolRefusal({ code: 'VALUE', message: 'compare_bodies `bodyB` must be a non-empty string when provided.' });
    }
    const pathARaw = typeof args.pathA === 'string' ? args.pathA.trim() : undefined;
    const pathBRaw = typeof args.pathB === 'string' ? args.pathB.trim() : undefined;
    const bodyA = typeof args.bodyA === 'string' ? args.bodyA.trim() : undefined;
    const bodyB = typeof args.bodyB === 'string' ? args.bodyB.trim() : undefined;
    if (!pathARaw && !pathBRaw && !bodyA && !bodyB) {
      return toolRefusal({
        code: 'VALUE',
        message: 'compare_bodies requires at least one file path (pathA/pathB) or distinct body selectors (bodyA/bodyB) within the active session.',
      });
    }
    for (const [k, v] of [
      ['tolerance', args.tolerance],
      ['spacing', args.spacing],
      ['maxPoints', args.maxPoints],
      ['segmentsPerQuarter', args.segmentsPerQuarter],
      ['clusterRadiusFactor', args.clusterRadiusFactor],
    ] as const) {
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
        return toolRefusal({ code: 'VALUE', message: `compare_bodies \`${k}\` must be a finite number.` });
      }
    }
    if (args.measureRegionVolume !== undefined && typeof args.measureRegionVolume !== 'boolean') {
      return toolRefusal({ code: 'VALUE', message: 'compare_bodies `measureRegionVolume` must be a boolean.' });
    }
    const safePathA = pathARaw ? scopePath(session, pathARaw) : undefined;
    const safePathB = pathBRaw ? scopePath(session, pathBRaw) : undefined;
    const sourceA = safePathA
      ? await loadBodyFromFile(safePathA, bodyA)
      : resolveBodyFromDoc(session.doc, bodyA, 'session', session.docPath);
    const sourceB = safePathB
      ? await loadBodyFromFile(safePathB, bodyB)
      : resolveBodyFromDoc(session.doc, bodyB, 'session', session.docPath);
    const report = runBodyComparison(sourceA, sourceB, {
      ...(args.tolerance !== undefined ? { tolerance: args.tolerance as number } : {}),
      ...(args.spacing !== undefined ? { spacing: args.spacing as number } : {}),
      ...(args.maxPoints !== undefined ? { maxPoints: args.maxPoints as number } : {}),
      ...(args.segmentsPerQuarter !== undefined ? { segmentsPerQuarter: args.segmentsPerQuarter as number } : {}),
      ...(args.measureRegionVolume !== undefined ? { measureRegionVolume: args.measureRegionVolume as boolean } : {}),
      ...(args.clusterRadiusFactor !== undefined ? { clusterRadiusFactor: args.clusterRadiusFactor as number } : {}),
    });
    return toolOk({ ok: true, ...report });
  }
  case 'plugin_inspect': {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolRefusal({ code: 'VALUE', message: 'plugin_inspect requires `path` (string).' });
    }
    const safePath = scopePath(session, args.path);
    try {
      const loaded = loadWasmPluginArchiveFromPath(safePath);
      const inspection = await inspectWasmPluginArchive(loaded.archiveBytes);
      return toolOk({
        pluginId: inspection.pluginId,
        pluginVersion: inspection.pluginVersion,
        name: inspection.name,
        approvalHash: inspection.approvalHash,
        archiveHash: inspection.archiveHash,
        requestedPermissions: inspection.requestedPermissions,
        requestedBudget: inspection.requestedBudget,
        uiSlots: inspection.uiSlots,
        wasmSummary: inspection.wasmSummary,
      });
    } catch (err) {
      if (err instanceof WasmPluginError) {
        return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      }
      throw err;
    }
  }
  case 'plugin_install': {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolRefusal({ code: 'VALUE', message: 'plugin_install requires `path` (string).' });
    }
    const safePath = scopePath(session, args.path);
    const dryRun = args.dryRun === true || args.dry_run === true;
    const hasApproval = args.approvalHash !== undefined || args.archiveHash !== undefined;
    if (hasApproval && (typeof args.approvalHash !== 'string' || !args.approvalHash.trim() || typeof args.archiveHash !== 'string' || !args.archiveHash.trim())) {
      return toolRefusal({
        code: 'VALUE',
        message: 'plugin_install requires BOTH non-empty `approvalHash` and `archiveHash` to approve a plugin.',
      });
    }
    try {
      const loaded = loadWasmPluginArchiveFromPath(safePath);
      const res = await session.wasmPluginStore.install(loaded.archiveBytes, {
        dryRun,
        ...(hasApproval
          ? {
              approve: {
                approvalHash: String(args.approvalHash).trim(),
                archiveHash: String(args.archiveHash).trim(),
              },
            }
          : {}),
        ...(Array.isArray(args.grantedCommandGroups)
          ? { grantedCommandGroups: args.grantedCommandGroups.filter((g): g is string => typeof g === 'string') }
          : {}),
        ...(Array.isArray(args.grantedDirs)
          ? { grantedDirs: args.grantedDirs.filter((d): d is string => typeof d === 'string') }
          : {}),
      });
      if (res.installed) {
        session.wasmPluginPaths.set(res.inspection.pluginId, safePath);
      }
      return toolOk({
        dryRun: res.dryRun,
        installed: res.installed,
        approved: res.approved,
        pluginId: res.inspection.pluginId,
        approvalHash: res.inspection.approvalHash,
        archiveHash: res.inspection.archiveHash,
        grantedCommandGroups: res.record?.grantedCommandGroups ?? [],
        uiSlots: res.inspection.uiSlots,
      });
    } catch (err) {
      if (err instanceof WasmPluginError) {
        return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      }
      throw err;
    }
  }
  case 'plugin_run': {
    if (typeof args.pluginId !== 'string' || !args.pluginId.trim()) {
      return toolRefusal({ code: 'VALUE', message: 'plugin_run requires `pluginId` (string).' });
    }
    if (typeof args.entryId !== 'string' || !args.entryId.trim()) {
      return toolRefusal({ code: 'VALUE', message: 'plugin_run requires `entryId` (string).' });
    }
    const pluginId = args.pluginId.trim();
    const entryId = args.entryId.trim();
    const rawTargetPath = typeof args.path === 'string' && args.path.trim()
      ? scopePath(session, args.path)
      : session.wasmPluginPaths.get(pluginId);
    if (!rawTargetPath) {
      return toolRefusal({
        code: 'approval_required',
        message: `Plugin "${pluginId}" is not installed in this session (install with explicit approvalHash + archiveHash first).`,
      });
    }
    let loaded: ReturnType<typeof loadWasmPluginArchiveFromPath>;
    try {
      loaded = loadWasmPluginArchiveFromPath(rawTargetPath);
    } catch (err) {
      if (err instanceof WasmPluginError) {
        return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      }
      throw err;
    }

    const record = session.wasmPluginStore.get(pluginId);
    const approvedDirs = record?.grantedDirs ?? [];
    const fileBaseDir = loaded.baseDir ?? session.workspaceDir;
    const readAllowedFile = createAllowedFileReader(fileBaseDir, approvedDirs, {
      resolveCandidate: (abs) => scopePath(session, abs),
    });

    const baseHistory = currentDoc(session.history) === session.doc
      ? session.history
      : createCommandStack(session.doc);

    const tx = await runWasmPluginTransaction(
      baseHistory,
      session.wasmPluginStore,
      {
        pluginId,
        entryId,
        ...(args.input && typeof args.input === 'object' && !Array.isArray(args.input)
          ? { input: args.input as Record<string, unknown> }
          : {}),
        archiveBytes: loaded.archiveBytes,
      },
      { ...(readAllowedFile ? { readAllowedFile } : {}) },
    );

    if (!tx.ok) {
      return toolRefusal({
        code: tx.error.code,
        message: tx.error.message,
        ...(tx.error.details ? { details: tx.error.details } : {}),
      });
    }

    if (tx.stack) {
      session.history = tx.stack;
    }
    const committed = commitSessionDoc(session, tx.doc, { bodies: tx.evaluation.bodies });
    return toolOk({
      pluginId,
      entryId,
      adopted: true,
      addedNodes: tx.addedNodes,
      modifiedNodes: tx.modifiedNodes,
      bodyCount: tx.bodyCount,
      undoDepth: stackDepth(session.history).undo,
      output: tx.execution.output,
      metrics: tx.execution.metrics,
      revision: committed.revision,
      savedPath: committed.path,
    });
  }
  case 'mesh_check': {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
    }
    const safePath = scopePath(session, args.path.trim());
    const report = checkMeshFile(safePath, {
      ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
      strict: args.strict === true,
    });
    return toolOk({ ok: true, ...report });
  }
  case 'mesh_repair': {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
    }
    if (typeof args.out !== 'string' || !args.out.trim()) {
      return toolRefusal({ code: 'VALUE', message: '`out` is required and must be a distinct output .stl or .obj file path.' });
    }
    const safeIn = scopePath(session, args.path.trim());
    const safeOut = scopePath(session, args.out.trim());
    let steps: MeshRepairSteps | undefined;
    if (isRecord(args.steps)) {
      const s = args.steps;
      steps = {
        ...(typeof s.weld === 'boolean' ? { weld: s.weld } : {}),
        ...(typeof s.degenerate === 'boolean' ? { degenerate: s.degenerate } : {}),
        ...(typeof s.fins === 'boolean' ? { fins: s.fins } : {}),
        ...(typeof s.orient === 'boolean' ? { orient: s.orient } : {}),
        ...(typeof s.fill === 'boolean'
          ? { fill: s.fill }
          : isRecord(s.fill)
            ? {
                fill: {
                  ...(Array.isArray(s.fill.skip) ? { skip: s.fill.skip.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0) } : {}),
                  ...(typeof s.fill.coarseness === 'number' ? { coarseness: s.fill.coarseness } : {}),
                },
              }
            : {}),
        ...(s.floaters === false
          ? { floaters: false }
          : isRecord(s.floaters) && typeof s.floaters.minFraction === 'number'
            ? { floaters: { minFraction: s.floaters.minFraction } }
            : {}),
        ...(typeof s.weldDistance === 'number' ? { weldDistance: s.weldDistance } : {}),
      };
    }
    const report = repairMeshFileToPath(safeIn, safeOut, {
      ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
      strict: args.strict === true,
      ...(steps ? { steps } : {}),
    });
    return toolOk({ ok: true, ...report });
  }
  case 'mesh_quad_gate': {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
    }
    const safeIn = scopePath(session, args.path.trim());
    const safeOut = typeof args.out === 'string' && args.out.trim()
      ? scopePath(session, args.out.trim())
      : undefined;
    const report = quadGateMeshFile(safeIn, {
      ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
      autoRepair: args.autoRepair === true,
      ...(safeOut ? { out: safeOut } : {}),
      ...(typeof args.weldDistance === 'number' ? { weldDistance: args.weldDistance } : {}),
      ...(typeof args.maxDihedralDeg === 'number' ? { maxDihedralDeg: args.maxDihedralDeg } : {}),
    });
    return toolOk({ ok: true, ...report });
  }
  case 'robot_continuum_query': {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (!['fk', 'ik', 'interference', 'export_audit', 'export_mjcf'].includes(action)) {
      return toolRefusal({
        code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT,
        message: '`action` must be one of fk | ik | interference | export_audit | export_mjcf.',
      });
    }
    let continuumSpec: ContinuumMechanismSpec | undefined;
    if (isRecord(args.continuum)) {
      continuumSpec = args.continuum as unknown as ContinuumMechanismSpec;
    } else if (typeof args.docPath === 'string' && args.docPath.trim()) {
      const safeDoc = scopePath(session, args.docPath.trim());
      if (!existsSync(safeDoc)) {
        return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `Document not found: ${args.docPath}` });
      }
      const parsed = JSON.parse(readFileSync(safeDoc, 'utf8')) as StudioDoc & { continuum?: ContinuumMechanismSpec };
      continuumSpec = parsed.robot?.continuum ?? parsed.continuum;
    } else {
      continuumSpec = session.doc.robot?.continuum;
    }
    if (!continuumSpec) {
      return toolRefusal({
        code: CONTINUUM_REFUSAL_CODES.INVALID_SPEC,
        message: 'No continuum mechanism found (pass `continuum`, `docPath`, or load a document with `robot.continuum`).',
      });
    }
    const poseInput: ContinuumPoseInput = {
      ...(isRecord(args.tensionsN) ? { tensionsN: args.tensionsN as Record<string, number> } : {}),
      ...(isRecord(args.displacementsMm) ? { displacementsMm: args.displacementsMm as Record<string, number> } : {}),
      ...(isRecord(args.spoolAnglesDeg) ? { spoolAnglesDeg: args.spoolAnglesDeg as Record<string, number> } : {}),
    };
    if (action === 'fk') {
      const fk = evaluateContinuumFk(continuumSpec, poseInput);
      if (!fk.ok) return toolRefusal({ code: fk.code, message: fk.message, details: { violations: fk.violations } });
      return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: fk });
    }
    if (action === 'ik') {
      if (!isRecord(args.target)) {
        return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: '`target` with `positionMm` is required for action="ik".' });
      }
      const ik = solveContinuumIk(continuumSpec, args.target as unknown as ContinuumIkTarget);
      if (!ik.ok) {
        return toolRefusal({
          code: ik.code,
          message: ik.message,
          details: {
            reached: false,
            bestPositionErrorMm: ik.bestPositionErrorMm,
            bestAngleErrorDeg: ik.bestAngleErrorDeg,
            violations: ik.violations,
          },
        });
      }
      return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: ik });
    }
    if (action === 'interference') {
      const obstacles = Array.isArray(args.obstacles) ? (args.obstacles as ContinuumObstacle[]) : [];
      const rep = checkContinuumInterference(continuumSpec, poseInput, obstacles);
      if (!rep.ok) return toolRefusal({ code: rep.code, message: rep.message, details: { violations: rep.violations } });
      return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: rep });
    }
    if (action === 'export_audit') {
      const fmtRaw = typeof args.format === 'string' ? args.format.trim().toLowerCase() : 'urdf';
      if (fmtRaw !== 'urdf' && fmtRaw !== 'mjcf' && fmtRaw !== 'sdf' && fmtRaw !== 'usd') {
        return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: '`format` must be urdf | mjcf | sdf | usd.' });
      }
      const audit = auditContinuumExportHonesty(continuumSpec, fmtRaw);
      return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: audit });
    }
    const modelName = typeof args.modelName === 'string' && args.modelName.trim() ? args.modelName.trim() : 'continuum_robot';
    const mjcf = exportContinuumMjcf(continuumSpec, modelName);
    if (!mjcf.ok) return toolRefusal({ code: mjcf.code, message: mjcf.message, details: { violations: mjcf.violations } });
    return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: mjcf });
  }
    default:
      return null;
  }
}

/**
 * Headless CLI & MCP harness for Sandboxed WASM Plugins (`barocss-cad plugin check | test`, #3873).
 *
 * - `loadWasmPluginArchiveFromPath`: reads a `.zip` archive or deterministically packs a plugin
 *   directory (`plugin.json` + `.wasm` entry) with strict symlink/traversal & byte-ceiling guards.
 * - `checkWasmPluginPackage`: bounded read-only inspection (NEVER compiles or executes WASM),
 *   validating manifest, permissions (blocks `net`), budgets, declarative UI slots, static WASM
 *   policy, and returning exact `approvalHash` + `archiveHash`.
 * - `testWasmPluginPackage`: headlessly runs manifest test cases (or smoke tests per entry) in the
 *   fresh-instance WASM sandbox against an isolated scratch document + `CommandStack`, verifying
 *   budgets, permissions, B-Rep evaluation, outputs, and single-step atomic Undo/Redo.
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  MAX_APPROVED_ARCHIVE_BYTES,
  MAX_APPROVED_MANIFEST_BYTES,
  MAX_APPROVED_MODULE_BYTES,
  WasmPluginApprovalStore,
  WasmPluginError,
  inspectWasmPluginArchive,
  isRelativePathWithinAllowedDirs,
  packWasmPluginArchive,
  runWasmPluginTransaction,
  type WasmPluginBudget,
  type WasmPluginExecutionMetrics,
  type WasmPluginInspectionReport,
  type WasmPluginPermissions,
  type WasmPluginTestCaseSpec,
  type WasmPluginUiSlots,
  type WasmStaticSummary,
} from '@barocss/plugin-runtime';
import {
  createCommandStack,
  currentDoc,
  emptyDoc,
  redo,
  stackDepth,
  undo,
} from '@barocss/cad-model/doc';

export interface WasmPluginIssue {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface WasmPluginCheckReport {
  readonly ok: boolean;
  readonly target: string;
  readonly sourceKind: 'zip' | 'directory' | 'unknown';
  readonly pluginId?: string;
  readonly pluginVersion?: string;
  readonly name?: string;
  readonly approvalHash?: string;
  readonly archiveHash?: string;
  readonly permissions?: WasmPluginPermissions;
  readonly budget?: WasmPluginBudget;
  readonly uiSlots?: WasmPluginUiSlots;
  readonly wasmSummary?: WasmStaticSummary;
  readonly issues: readonly WasmPluginIssue[];
}

export interface WasmPluginTestCaseResult {
  readonly name: string;
  readonly entryId: string;
  readonly ok: boolean;
  readonly expectedError?: string;
  readonly actualError?: string;
  readonly message?: string;
  readonly addedNodes?: number;
  readonly bodyCount?: number;
  readonly undoVerified?: boolean;
  readonly metrics?: WasmPluginExecutionMetrics;
  readonly output?: unknown;
}

export interface WasmPluginTestReport {
  readonly ok: boolean;
  readonly target: string;
  readonly pluginId?: string;
  readonly approvalHash?: string;
  readonly archiveHash?: string;
  readonly passed: number;
  readonly failed: number;
  readonly check: WasmPluginCheckReport;
  readonly cases: readonly WasmPluginTestCaseResult[];
}

function isInsideRealDir(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Creates a symlink-safe, size-bounded `readAllowedFile` callback for WASM plugin transactions
 * (`plugin test`, CLI `plugin run`, and MCP `plugin_run`), enforcing both pre- and post-`realpathSync`
 * containment within `baseDir` and `approvedDirs`.
 */
export function createAllowedFileReader(
  baseDir: string | null | undefined,
  approvedDirs: readonly string[],
  options?: { readonly resolveCandidate?: (absCandidate: string) => string },
): ((relPath: string) => string) | undefined {
  if (!baseDir) return undefined;
  return (relPath: string): string => {
    if (!isRelativePathWithinAllowedDirs(relPath, approvedDirs)) {
      throw new WasmPluginError('path_denied', `Path "${relPath}" is outside approved plugin allowedDirs`);
    }
    const baseReal = realpathSync(baseDir);
    const rawCandidate = resolve(baseReal, relPath);
    const candidate = options?.resolveCandidate ? options.resolveCandidate(rawCandidate) : rawCandidate;
    if (!existsSync(candidate)) {
      throw new WasmPluginError('path_denied', `Allowed file not found: ${relPath}`);
    }
    const realTarget = realpathSync(candidate);
    if (!isInsideRealDir(baseReal, realTarget)) {
      throw new WasmPluginError('path_denied', `Allowed file "${relPath}" escapes plugin directory via symlink`);
    }
    const resolvedRel = relative(baseReal, realTarget).replace(/\\/g, '/');
    if (!isRelativePathWithinAllowedDirs(resolvedRel, approvedDirs)) {
      throw new WasmPluginError(
        'path_denied',
        `Resolved target "${resolvedRel}" for "${relPath}" escapes approved plugin allowedDirs via symlink`,
      );
    }
    const st = statSync(realTarget);
    if (!st.isFile() || st.size > MAX_APPROVED_MANIFEST_BYTES) {
      throw new WasmPluginError('path_denied', `Allowed file "${relPath}" is not a readable regular file within limit`);
    }
    return readFileSync(realTarget, 'utf8');
  };
}

/**
 * Loads a `.zip` WASM plugin archive or deterministically packs a plugin directory
 * (`plugin.json` + declared `.wasm` entry) without executing any plugin code.
 */
export function loadWasmPluginArchiveFromPath(targetPath: string): {
  readonly archiveBytes: Uint8Array;
  readonly sourceKind: 'zip' | 'directory';
  readonly baseDir: string | null;
} {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) {
    throw new WasmPluginError('invalid_archive', `Plugin path does not exist: ${abs}`);
  }
  const st = lstatSync(abs);
  const realSt = st.isSymbolicLink() ? statSync(abs) : st;

  if (realSt.isFile()) {
    if (realSt.size > MAX_APPROVED_ARCHIVE_BYTES) {
      throw new WasmPluginError(
        'budget_exceeded',
        `Plugin archive size (${realSt.size} bytes) exceeds hard ceiling (${MAX_APPROVED_ARCHIVE_BYTES} bytes)`,
        { size: realSt.size, maxArchiveBytes: MAX_APPROVED_ARCHIVE_BYTES },
      );
    }
    const buf = readFileSync(abs);
    return {
      archiveBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      sourceKind: 'zip',
      baseDir: null,
    };
  }

  if (realSt.isDirectory()) {
    const rootReal = realpathSync(abs);
    const manifestPath = resolve(rootReal, 'plugin.json');
    if (!existsSync(manifestPath)) {
      throw new WasmPluginError('invalid_manifest', `Plugin directory is missing "plugin.json": ${rootReal}`);
    }
    const manifestReal = realpathSync(manifestPath);
    if (!isInsideRealDir(rootReal, manifestReal)) {
      throw new WasmPluginError('path_denied', 'plugin.json escapes plugin directory via symlink');
    }
    const mst = statSync(manifestReal);
    if (!mst.isFile()) {
      throw new WasmPluginError('invalid_manifest', 'plugin.json must be a regular file');
    }
    if (mst.size > MAX_APPROVED_MANIFEST_BYTES) {
      throw new WasmPluginError(
        'budget_exceeded',
        `plugin.json size (${mst.size} bytes) exceeds limit (${MAX_APPROVED_MANIFEST_BYTES} bytes)`,
      );
    }
    const manifestBuf = readFileSync(manifestReal);
    const manifestBytes = new Uint8Array(manifestBuf.buffer, manifestBuf.byteOffset, manifestBuf.byteLength);

    let parsedEntry = 'plugin.wasm';
    try {
      const parsed = JSON.parse(manifestBuf.toString('utf8')) as { entry?: unknown };
      if (typeof parsed.entry === 'string' && parsed.entry.trim()) {
        parsedEntry = parsed.entry.trim();
      }
    } catch (err) {
      throw new WasmPluginError(
        'invalid_manifest',
        `plugin.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (parsedEntry.startsWith('/') || parsedEntry.includes('\\') || parsedEntry.includes('..')) {
      throw new WasmPluginError('invalid_manifest', `Unsafe plugin.json entry path "${parsedEntry}"`);
    }
    const wasmPath = resolve(rootReal, parsedEntry);
    if (!existsSync(wasmPath)) {
      throw new WasmPluginError('invalid_archive', `Declared WASM module "${parsedEntry}" not found in ${rootReal}`);
    }
    const wasmReal = realpathSync(wasmPath);
    if (!isInsideRealDir(rootReal, wasmReal)) {
      throw new WasmPluginError('path_denied', `WASM entry "${parsedEntry}" escapes plugin directory via symlink`);
    }
    const wst = statSync(wasmReal);
    if (!wst.isFile()) {
      throw new WasmPluginError('invalid_archive', `WASM entry "${parsedEntry}" must be a regular file`);
    }
    if (wst.size > MAX_APPROVED_MODULE_BYTES) {
      throw new WasmPluginError(
        'budget_exceeded',
        `WASM entry size (${wst.size} bytes) exceeds limit (${MAX_APPROVED_MODULE_BYTES} bytes)`,
      );
    }
    const wasmBuf = readFileSync(wasmReal);
    const wasmBytes = new Uint8Array(wasmBuf.buffer, wasmBuf.byteOffset, wasmBuf.byteLength);
    const archiveBytes = packWasmPluginArchive(manifestBytes, wasmBytes);
    return { archiveBytes, sourceKind: 'directory', baseDir: rootReal };
  }

  throw new WasmPluginError('invalid_archive', `Plugin path must be a .zip file or directory: ${abs}`);
}

/**
 * Headless read-only check (`barocss-cad plugin check <dir|zip>`).
 * Validates manifest, permissions, budgets, UI slots, and static WASM safety without running code.
 */
export async function checkWasmPluginPackage(targetPath: string): Promise<WasmPluginCheckReport> {
  const target = resolve(targetPath);
  let sourceKind: 'zip' | 'directory' | 'unknown' = 'unknown';
  try {
    const loaded = loadWasmPluginArchiveFromPath(target);
    sourceKind = loaded.sourceKind;
    const inspection: WasmPluginInspectionReport = await inspectWasmPluginArchive(loaded.archiveBytes);
    return Object.freeze({
      ok: true,
      target,
      sourceKind,
      pluginId: inspection.pluginId,
      pluginVersion: inspection.pluginVersion,
      name: inspection.name,
      approvalHash: inspection.approvalHash,
      archiveHash: inspection.archiveHash,
      permissions: inspection.requestedPermissions,
      budget: inspection.requestedBudget,
      uiSlots: inspection.uiSlots,
      wasmSummary: inspection.wasmSummary,
      issues: Object.freeze([]),
    });
  } catch (err) {
    const issue: WasmPluginIssue = err instanceof WasmPluginError
      ? Object.freeze({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) })
      : Object.freeze({ code: 'invalid_archive', message: err instanceof Error ? err.message : String(err) });
    return Object.freeze({
      ok: false,
      target,
      sourceKind,
      issues: Object.freeze([issue]),
    });
  }
}

function deepSubsetMatches(actual: unknown, expected: Readonly<Record<string, unknown>>): boolean {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
  const rec = actual as Record<string, unknown>;
  for (const [k, v] of Object.entries(expected)) {
    if (JSON.stringify(rec[k]) !== JSON.stringify(v)) return false;
  }
  return true;
}

/**
 * Headless test runner (`barocss-cad plugin test <dir|zip>`).
 * Verifies manifest/archive first, then executes declared test cases (or smoke tests per entry)
 * inside the sandboxed WASM runtime with scratch evaluation and single-step Undo/Redo verification.
 */
export async function testWasmPluginPackage(targetPath: string): Promise<WasmPluginTestReport> {
  const target = resolve(targetPath);
  const check = await checkWasmPluginPackage(target);
  if (!check.ok || !check.pluginId || !check.approvalHash || !check.archiveHash) {
    return Object.freeze({
      ok: false,
      target,
      passed: 0,
      failed: 1,
      check,
      cases: Object.freeze([]),
    });
  }

  const loaded = loadWasmPluginArchiveFromPath(target);
  const store = new WasmPluginApprovalStore();
  const installed = await store.install(loaded.archiveBytes, {
    approve: {
      approvalHash: check.approvalHash,
      archiveHash: check.archiveHash,
    },
  });
  const manifest = installed.inspection.manifest;
  const approvedDirs = installed.record?.grantedDirs ?? [];
  const readAllowedFile = createAllowedFileReader(loaded.baseDir, approvedDirs);

  const specs: readonly WasmPluginTestCaseSpec[] = manifest.tests && manifest.tests.length > 0
    ? manifest.tests
    : manifest.entries.map(e => ({
        name: `smoke:${e.id}`,
        entryId: e.id,
        input: {},
      }));

  const results: WasmPluginTestCaseResult[] = [];
  let passed = 0;
  let failed = 0;

  for (const spec of specs) {
    const baseStack = createCommandStack(emptyDoc());
    const tx = await runWasmPluginTransaction(
      baseStack,
      store,
      {
        pluginId: manifest.id,
        entryId: spec.entryId,
        ...(spec.input ? { input: spec.input } : {}),
        archiveBytes: loaded.archiveBytes,
      },
      { ...(readAllowedFile ? { readAllowedFile } : {}) },
    );

    if (spec.expectError) {
      if (!tx.ok && tx.error.code === spec.expectError && tx.doc.nodes.length === 0) {
        passed++;
        results.push(Object.freeze({
          name: spec.name,
          entryId: spec.entryId,
          ok: true,
          expectedError: spec.expectError,
          actualError: tx.error.code,
        }));
      } else {
        failed++;
        results.push(Object.freeze({
          name: spec.name,
          entryId: spec.entryId,
          ok: false,
          expectedError: spec.expectError,
          actualError: tx.ok ? 'none' : tx.error.code,
          message: tx.ok
            ? `Expected error "${spec.expectError}" but plugin succeeded`
            : `Expected error "${spec.expectError}" but got "${tx.error.code}": ${tx.error.message}`,
        }));
      }
      continue;
    }

    if (!tx.ok) {
      failed++;
      results.push(Object.freeze({
        name: spec.name,
        entryId: spec.entryId,
        ok: false,
        actualError: tx.error.code,
        message: tx.error.message,
      }));
      continue;
    }

    // Verify single-step atomic Undo & Redo round-trip!
    let undoVerified = true;
    let failureMsg: string | undefined;
    if (tx.stack) {
      const depth = stackDepth(tx.stack);
      if (tx.addedNodes > 0 && depth.undo !== 1) {
        undoVerified = false;
        failureMsg = `Expected exactly 1 atomic undo step, got ${depth.undo}`;
      } else if (depth.undo === 1) {
        const afterUndo = undo(tx.stack);
        const afterRedo = redo(afterUndo);
        if (currentDoc(afterUndo).nodes.length !== 0 || currentDoc(afterRedo).nodes.length !== tx.doc.nodes.length) {
          undoVerified = false;
          failureMsg = 'Atomic Undo/Redo round-trip did not restore exact pre/post document state';
        }
      }
    }

    if (!failureMsg && spec.expectMinBodies !== undefined && tx.bodyCount < spec.expectMinBodies) {
      failureMsg = `Expected at least ${spec.expectMinBodies} bodies, got ${tx.bodyCount}`;
    }
    if (!failureMsg && spec.expectAddedNodes !== undefined && tx.addedNodes !== spec.expectAddedNodes) {
      failureMsg = `Expected ${spec.expectAddedNodes} added nodes, got ${tx.addedNodes}`;
    }
    if (!failureMsg && spec.expectOutput && !deepSubsetMatches(tx.execution.output, spec.expectOutput)) {
      failureMsg = `Plugin output ${JSON.stringify(tx.execution.output)} did not match expected ${JSON.stringify(spec.expectOutput)}`;
    }

    if (failureMsg) {
      failed++;
      results.push(Object.freeze({
        name: spec.name,
        entryId: spec.entryId,
        ok: false,
        addedNodes: tx.addedNodes,
        bodyCount: tx.bodyCount,
        undoVerified,
        metrics: tx.execution.metrics,
        output: tx.execution.output,
        message: failureMsg,
      }));
    } else {
      passed++;
      results.push(Object.freeze({
        name: spec.name,
        entryId: spec.entryId,
        ok: true,
        addedNodes: tx.addedNodes,
        bodyCount: tx.bodyCount,
        undoVerified,
        metrics: tx.execution.metrics,
        output: tx.execution.output,
      }));
    }
  }

  return Object.freeze({
    ok: failed === 0,
    target,
    pluginId: manifest.id,
    approvalHash: check.approvalHash,
    archiveHash: check.archiveHash,
    passed,
    failed,
    check,
    cases: Object.freeze(results),
  });
}

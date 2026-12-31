import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { createCommandStack } from '@barocss/cad-model/history/commandStack';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { newTransactions } from '@barocss/cad-model/chat';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { STRUCTURED_MCP_TOOLS } from './schemas.ts';
import { listMcpScriptSpecResources, readMcpScriptSpecResource } from './dslSpec.ts';
import { CliRefusalError, loadBcadDocument, toCliRefusal } from './refusal.ts';
import type { DefinedCadPlugin } from '@barocss/cad/spi';
import { WasmPluginApprovalStore } from '@barocss/plugin-runtime';
import {
  discoverPluginMcpTools,
  executePluginMcpTool,
  loadCadPluginFromSpecifier,
  parsePluginSpecifiersFromEnv,
} from './mcp-plugins.ts';
import {
  compactMcpPayload,
  filterToolsForExposure,
  resolveScopedFilePath,
  validateToolArguments,
  type McpFileScopePolicy,
  type McpParamCheckMode,
  type McpToolExposureTier,
} from './mcpHardening.ts';
import { handleAssemblyPluginMeshTool } from './mcp/handlersAssemblyPluginMesh.ts';
import { handleDirectEditScriptTool } from './mcp/handlersDirectEditScript.ts';
import { handleDocExportTool } from './mcp/handlersDocExport.ts';
import { handlePcbTicketTool } from './mcp/handlersPcbTicket.ts';
import { handlePreviewCaeTool } from './mcp/handlersPreviewCae.ts';
import { handleRoboticsOptGroupedTool } from './mcp/handlersRoboticsOptGrouped.ts';
import { handleScriptsFormsBatchTool } from './mcp/handlersScriptsFormsBatch.ts';
import { handleTransactionsTool } from './mcp/handlersTransactions.ts';
import {
  type McpOptions,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpSession,
  type McpContentBlock,
  type McpToolCallResult,
  createStepLogAppender,
  resolveServerAutonomyLevel,
  SUPPORTED_VERSIONS,
  makeChatState,
  toolRefusal,
  isRecord,
} from './mcp/sessionHelpers.ts';

export type {
  DiskFileMeta,
  JsonRpcRequest,
  JsonRpcResponse,
  McpOptions,
  McpStepLogEntry,
} from './mcp/sessionHelpers.ts';

function readCliPackageVersion(): string {
  const candidates: string[] = [];
  if (typeof import.meta.dirname === 'string' && import.meta.dirname.length > 0) {
    candidates.push(resolve(import.meta.dirname, '..', 'package.json'));
  }
  try {
    candidates.push(fileURLToPath(new URL('../package.json', import.meta.url)));
  } catch {
    // Ignore non-file import.meta.url schemes.
  }
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown };
      if (raw.name === '@barocss/cad-cli' && typeof raw.version === 'string' && raw.version.length > 0) {
        return raw.version;
      }
    } catch {
      // Try next candidate path.
    }
  }
  return '0.5.152';
}

const CLI_PACKAGE_VERSION = readCliPackageVersion();

async function handleToolCall(session: McpSession, name: string, rawArgs: unknown): Promise<McpToolCallResult> {
  const args = isRecord(rawArgs) ? rawArgs : {};
  try {
    const domainResult =
      (await handleDocExportTool(session, name, args, CLI_PACKAGE_VERSION))
      ?? (await handlePreviewCaeTool(session, name, args))
      ?? (await handleDirectEditScriptTool(session, name, args, rawArgs))
      ?? (await handleTransactionsTool(session, name, args))
      ?? (await handleScriptsFormsBatchTool(session, name, args, handleToolCall))
      ?? (await handleAssemblyPluginMeshTool(session, name, args))
      ?? (await handlePcbTicketTool(session, name, args))
      ?? (await handleRoboticsOptGroupedTool(session, name, args, rawArgs));
    if (domainResult) return domainResult;
    const pluginRes = executePluginMcpTool(name, rawArgs, session.localPlugins.values());
    if (pluginRes) return pluginRes;
    return toolRefusal({ code: 'UNKNOWN_TOOL', message: `Unknown structured MCP tool "${name}".` });
  } catch (error) {
    return toolRefusal(toCliRefusal(error, 'MCP_TOOL_ERROR'));
  }
}

export interface McpDispatcher {
  handleMessage(req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
  getSessionState(): { docPath: string | null; workspaceDir: string | null; bridgeUrl: string | null; revision: string };
  registerPlugin(plugin: DefinedCadPlugin, options?: { readonly replace?: boolean }): () => void;
  dispose(): void;
}

/**
 * Creates a transport-agnostic JSON-RPC 2.0 MCP session dispatcher.
 * Shared across stdio (`serveStructuredMcp`), desktop daemons, and HTTP MCP gateways.
 */
export async function createMcpDispatcher(options: McpOptions = {}): Promise<McpDispatcher> {
  let doc: StudioDoc = emptyDoc();
  let docPath: string | null = null;
  const workspaceDir = options.workspaceDir
    ? resolve(options.workspaceDir)
    : options.docPath
      ? dirname(resolve(options.docPath))
      : null;
  const bridgeUrl = options.bridgeUrl?.trim() || null;
  const stepLogPath = options.stepLogPath?.trim() ? resolve(options.stepLogPath.trim()) : null;
  const appendStepLog = createStepLogAppender(stepLogPath);

  const toolExposure: McpToolExposureTier = options.toolExposure ?? 'core';
  const compact = options.compact === true;
  const paramCheck: McpParamCheckMode = options.paramCheck ?? 'warn';
  const explicitAllowedDirs = (options.allowedDirs ?? []).map(d => resolve(d));
  const scopedDirs =
    explicitAllowedDirs.length > 0
      ? Array.from(new Set([...explicitAllowedDirs, ...(options.workspaceDir ? [resolve(options.workspaceDir)] : [])]))
      : options.workspaceDir
        ? [resolve(options.workspaceDir)]
        : [];
  const fileScope: McpFileScopePolicy = {
    ...(scopedDirs.length > 0 ? { allowedDirs: scopedDirs } : {}),
    denyHidden: options.denyHidden ?? true,
  };

  if (options.docPath) {
    const abs = resolveScopedFilePath(options.docPath, fileScope, workspaceDir);
    docPath = abs;
    if (existsSync(abs)) {
      const loaded = await loadBcadDocument(abs);
      if (!loaded.ok) {
        throw new CliRefusalError(loaded.refusal);
      }
      doc = loaded.doc;
      docPath = loaded.path;
    }
  }

  const localPlugins = new Map<string, DefinedCadPlugin>();
  const ev = evaluateDoc(doc, 0, 8, false);
  const session: McpSession = {
    doc,
    docPath,
    workspaceDir,
    bridgeUrl,
    chatState: makeChatState(doc, ev.ok ? ev.bodies : []),
    localPlugins,
    wasmPluginStore: new WasmPluginApprovalStore(),
    wasmPluginPaths: new Map<string, string>(),
    history: createCommandStack(doc),
    toolExposure,
    compact,
    paramCheck,
    fileScope,
    renderJobDir: options.renderJobDir,
    inBatch: false,
    tx: newTransactions(),
    autonomyLevel: resolveServerAutonomyLevel(options.autonomyLevel),
    metricProviders: options.metricProviders ?? [],
    outcomeLedger: [],
  };

  const pluginDisposers: Array<() => void> = [];
  const registerPlugin = (
    plugin: DefinedCadPlugin,
    regOpts?: { readonly replace?: boolean },
  ): (() => void) => {
    const rawDispose = plugin.register(regOpts);
    localPlugins.set(plugin.manifest.id, plugin);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (localPlugins.get(plugin.manifest.id) === plugin) {
        localPlugins.delete(plugin.manifest.id);
      }
      rawDispose();
    };
    pluginDisposers.push(dispose);
    return dispose;
  };

  try {
    for (const plugin of options.plugins ?? []) {
      registerPlugin(plugin, { replace: true });
    }
    const specifiers = [
      ...(options.loadEnvPlugins !== false ? parsePluginSpecifiersFromEnv() : []),
      ...(options.pluginSpecifiers ?? []),
    ];
    const resolveBase = workspaceDir ?? process.cwd();
    for (const spec of specifiers) {
      const loadedPlugin = await loadCadPluginFromSpecifier(spec, resolveBase);
      registerPlugin(loadedPlugin, { replace: true });
    }
  } catch (err) {
    for (let i = pluginDisposers.length - 1; i >= 0; i--) {
      pluginDisposers[i]();
    }
    throw err;
  }

  const builtinToolNames = new Set(STRUCTURED_MCP_TOOLS.map((t) => t.name));

  const handleMessage = async (req: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
    const id = req.id;
    const isNotification = id === undefined || id === null;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return isNotification
        ? null
        : { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
    }

    switch (req.method) {
      case 'initialize': {
        const reqVersion = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '2025-03-26';
        const protocolVersion = SUPPORTED_VERSIONS.has(reqVersion) ? reqVersion : '2025-03-26';
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'barocss-cad-mcp', version: CLI_PACKAGE_VERSION },
          },
        };
      }

      case 'notifications/initialized':
      case 'initialized':
        return null;

      case 'ping':
        return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

      case 'resources/list': {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: listMcpScriptSpecResources(),
          },
        };
      }

      case 'resources/read': {
        if (isNotification) return null;
        const uri = req.params?.uri;
        if (typeof uri !== 'string' || !uri.trim()) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: resources/read requires a non-empty string "uri".' },
          };
        }
        try {
          const content = readMcpScriptSpecResource(uri);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [content],
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: msg },
          };
        }
      }

      case 'tools/list': {
        if (isNotification) return null;
        const requestedTier = req.params?.tier;
        const activeTier: McpToolExposureTier =
          requestedTier === 'core' || requestedTier === 'full' ? requestedTier : session.toolExposure;
        const exposedBuiltins = filterToolsForExposure(STRUCTURED_MCP_TOOLS, activeTier);
        const pluginTools = discoverPluginMcpTools(builtinToolNames, localPlugins.values()).map((pt) => ({
          name: pt.name,
          title: pt.title,
          description: pt.description,
          inputSchema: pt.inputSchema,
          annotations: pt.annotations,
        }));
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              ...exposedBuiltins.map(t => ({
                name: t.name,
                title: t.title,
                description: t.description,
                inputSchema: t.inputSchema,
                outputSchema: t.outputSchema,
                annotations: t.annotations,
              })),
              ...pluginTools,
            ],
          },
        };
      }

      case 'tools/call': {
        if (isNotification) return null;
        const toolName = req.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tools/call requires "name".' } };
        }
        const rawArgs = req.params?.arguments;
        const safeArgs: Record<string, unknown> =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        const revBefore = revisionOf(session.doc);
        const startMs = performance.now();

        // Parameter validation (`--param-check off|warn|strict`, `#3606`)
        const builtinSpec = STRUCTURED_MCP_TOOLS.find(t => t.name === toolName);
        const pluginSpec = !builtinSpec
          ? discoverPluginMcpTools(builtinToolNames, localPlugins.values()).find(pt => pt.name === toolName)
          : undefined;
        const paramCheckResult = validateToolArguments(
          toolName,
          (builtinSpec?.inputSchema ?? pluginSpec?.inputSchema) as Readonly<Record<string, unknown>> | undefined,
          rawArgs,
          session.paramCheck,
        );

        let callResult: Awaited<ReturnType<typeof handleToolCall>>;
        if (!paramCheckResult.ok) {
          callResult = toolRefusal({
            code: 'INVALID_PARAMS',
            message: paramCheckResult.warnings.join(' '),
            details: {
              tool: toolName,
              mode: session.paramCheck,
              issues: paramCheckResult.issues,
            },
          });
        } else {
          callResult = await handleToolCall(session, toolName, rawArgs);
          if (callResult.isError !== true) {
            let finalStructured = callResult.structuredContent as Record<string, unknown>;
            const mutated = paramCheckResult.warnings.length > 0 || session.compact;
            if (paramCheckResult.warnings.length > 0) {
              finalStructured = {
                ...finalStructured,
                paramWarnings: [...paramCheckResult.warnings],
              };
            }
            if (session.compact) {
              finalStructured = compactMcpPayload(finalStructured) as Record<string, unknown>;
            }
            if (mutated) {
              const extraBlocks = (callResult.content as readonly McpContentBlock[]).filter(
                (block): block is Extract<McpContentBlock, { type: 'image' }> => block.type === 'image',
              );
              let nextText = JSON.stringify(finalStructured);
              if (extraBlocks.length > 0 && callResult.content[0]?.type === 'text') {
                try {
                  let parsedSummary = JSON.parse(callResult.content[0].text) as Record<string, unknown>;
                  if (paramCheckResult.warnings.length > 0) {
                    parsedSummary = { ...parsedSummary, paramWarnings: [...paramCheckResult.warnings] };
                  }
                  if (session.compact) {
                    parsedSummary = compactMcpPayload(parsedSummary) as Record<string, unknown>;
                  }
                  nextText = JSON.stringify(parsedSummary);
                } catch {
                  // fall back to nextText
                }
              }
              const nextContent: McpContentBlock[] = [{ type: 'text', text: nextText }, ...extraBlocks];
              callResult = {
                content: nextContent,
                structuredContent: finalStructured,
                isError: false,
              };
            }
          }
        }
        const elapsedMs = Number((performance.now() - startMs).toFixed(3));
        const revAfter = revisionOf(session.doc);
        const ok = callResult.isError !== true;
        const structured = callResult.structuredContent as { refusal?: { code?: unknown } } | undefined;
        const refusalCode =
          !ok && typeof structured?.refusal?.code === 'string' && structured.refusal.code.length > 0
            ? structured.refusal.code
            : null;
        appendStepLog({
          ts: new Date().toISOString(),
          tool: toolName,
          args: safeArgs,
          revBefore,
          revAfter,
          ok,
          refusalCode,
          elapsedMs,
        });
        return { jsonrpc: '2.0', id, result: callResult };
      }

      default:
        return isNotification
          ? null
          : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    }
  };

  return {
    handleMessage,
    getSessionState: () => ({
      docPath: session.docPath,
      workspaceDir: session.workspaceDir,
      bridgeUrl: session.bridgeUrl,
      revision: revisionOf(session.doc),
    }),
    registerPlugin,
    dispose: () => {
      for (let i = pluginDisposers.length - 1; i >= 0; i--) {
        pluginDisposers[i]();
      }
      pluginDisposers.length = 0;
    },
  };
}

function sendJson(obj: Record<string, unknown> | JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/** Runs the stdio JSON-RPC 2.0 structured MCP server (`barocss-cad mcp [--structured]`). */
export async function serveStructuredMcp(options: McpOptions = {}): Promise<number> {
  let dispatcher: McpDispatcher;
  try {
    dispatcher = await createMcpDispatcher(options);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, refusal: toCliRefusal(error, 'MCP_INIT_ERROR') })}\n`);
    return 1;
  }

  let chain = Promise.resolve();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  await new Promise<void>(resolveDone => {
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let req: JsonRpcRequest;
        try {
          req = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          sendJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
          return;
        }
        const response = await dispatcher.handleMessage(req);
        if (response) sendJson(response);
      });
    });
    rl.on('close', () => {
      void chain.then(() => resolveDone());
    });
  });

  dispatcher.dispose();
  return 0;
}

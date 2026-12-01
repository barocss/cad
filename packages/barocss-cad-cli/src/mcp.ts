import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { nodeIndexOf } from '@barocss/cad-model/doc/ids';
import { evaluateDoc, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool, type ChatState } from '@barocss/cad-model/chat/tools';
import { renderViews } from '@barocss/cad-model/chat/views';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { checkDocument } from './check.ts';
import { exportDocument, EXPORT_FORMATS, type ExportFormat } from './export.ts';
import { buildCommandsSchemas, STRUCTURED_MCP_TOOLS } from './schemas.ts';
import { buildDocSnapshot } from './snapshot.ts';
import {
  CliRefusalError,
  loadBcadDocument,
  saveBcadDocument,
  toCliRefusal,
  writeAtomicBytes,
  type CliRefusal,
} from './refusal.ts';

export interface McpOptions {
  structured?: boolean;
  docPath?: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpSession {
  doc: StudioDoc;
  docPath: string | null;
  chatState: ChatState;
}

const SUPPORTED_VERSIONS = new Set(['2025-03-26', '2024-11-05']);

function makeChatState(doc: StudioDoc, bodies: readonly BodyResult[] = []): ChatState {
  return {
    doc,
    bodies: [...bodies],
    turns: [],
    turnBase: doc,
  };
}

function syncSessionDoc(session: McpSession, doc: StudioDoc, docPath?: string | null): string | null {
  const ev = evaluateDoc(doc, 0, 8, false);
  const bodies = ev.ok ? ev.bodies : [];
  session.doc = doc;
  session.chatState = makeChatState(doc, bodies);
  if (docPath !== undefined) session.docPath = docPath;
  if (session.docPath) {
    saveBcadDocument(session.docPath, doc);
  }
  return session.docPath;
}

function evalForSession(): (d: StudioDoc) => Promise<EvalResult | null> {
  return async (d: StudioDoc) => evaluateDoc(d, 0, 8, false);
}

function toolOk(structured: Record<string, unknown>) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: false,
  };
}

function toolRefusal(refusal: CliRefusal) {
  const structured = { ok: false, refusal };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bodyKeysOf(doc: StudioDoc): string[] {
  const ev = evaluateDoc(doc, 0, 8, false);
  return ev.ok ? ev.bodies.map(b => b.key) : [];
}

async function resolveTargetDoc(session: McpSession, pathArg: unknown): Promise<{ doc: StudioDoc; path?: string }> {
  if (typeof pathArg === 'string' && pathArg.length > 0) {
    const loaded = await loadBcadDocument(pathArg);
    if (!loaded.ok) throw new CliRefusalError(loaded.refusal);
    return { doc: loaded.doc, path: loaded.path };
  }
  return { doc: session.doc, ...(session.docPath ? { path: session.docPath } : {}) };
}

async function handleToolCall(session: McpSession, name: string, rawArgs: unknown) {
  const args = isRecord(rawArgs) ? rawArgs : {};
  const evaluate = evalForSession();

  try {
    switch (name) {
      case 'doc_create': {
        if (args.units !== undefined && args.units !== 'mm') {
          return toolRefusal({ code: 'VALUE', message: 'Studio native documents use "mm" model units.' });
        }
        const doc = emptyDoc();
        const pathArg = typeof args.path === 'string' && args.path.trim() ? resolve(args.path) : null;
        if (pathArg && existsSync(pathArg) && args.overwrite !== true) {
          return toolRefusal({
            code: 'FILE_EXISTS',
            message: `Refusing to overwrite existing file without overwrite: true: ${pathArg}`,
            details: { path: pathArg },
          });
        }
        let saved: { path: string; bytes: number; sha256: string } | undefined;
        session.doc = doc;
        session.docPath = pathArg;
        session.chatState = makeChatState(doc, []);
        if (pathArg) {
          saved = saveBcadDocument(pathArg, doc);
        }
        return toolOk({
          ok: true,
          path: saved?.path ?? pathArg,
          units: doc.units,
          revision: revisionOf(doc),
          digest: digestOf(doc),
          featureCount: doc.nodes.length,
          ...(saved ? { bytes: saved.bytes, sha256: saved.sha256 } : {}),
        });
      }

      case 'doc_open': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'doc_open requires a non-empty file path.' });
        }
        const loaded = await loadBcadDocument(args.path);
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        const ev = evaluateDoc(loaded.doc, 0, 8, false);
        session.doc = loaded.doc;
        session.docPath = loaded.path;
        session.chatState = makeChatState(loaded.doc, ev.ok ? ev.bodies : []);
        return toolOk({
          ok: true,
          path: loaded.path,
          units: loaded.doc.units ?? 'mm',
          revision: revisionOf(loaded.doc),
          digest: digestOf(loaded.doc),
          featureCount: loaded.doc.nodes.length,
          parameterCount: Object.keys(loaded.doc.parameters ?? {}).length,
          instanceCount: loaded.doc.instances?.length ?? 0,
          notes: loaded.notes,
        });
      }

      case 'doc_save': {
        const dest = typeof args.path === 'string' && args.path.trim() ? args.path : session.docPath;
        if (!dest) {
          return toolRefusal({ code: 'NO_PATH', message: 'No destination path specified and no session document path is bound.' });
        }
        const saved = saveBcadDocument(dest, session.doc);
        session.docPath = saved.path;
        return toolOk({
          ok: true,
          path: saved.path,
          bytes: saved.bytes,
          sha256: saved.sha256,
          revision: revisionOf(session.doc),
          digest: digestOf(session.doc),
        });
      }

      case 'feature_add': {
        const currentEv = evaluateDoc(session.doc, 0, 8, false);
        const baseState = makeChatState(session.doc, currentEv.ok ? currentEv.bodies : []);
        let outcome;
        if (typeof args.command === 'string' && args.command.trim()) {
          const sel = isRecord(args.selection) ? args.selection : {};
          const faces = Array.isArray(args.faces) ? args.faces : Array.isArray(sel.faces) ? sel.faces : undefined;
          const edges = Array.isArray(args.edges) ? args.edges : Array.isArray(sel.edges) ? sel.edges : undefined;
          const bodies = Array.isArray(args.bodies) ? args.bodies : Array.isArray(sel.bodies) ? sel.bodies : undefined;
          outcome = await dispatchTool(
            baseState,
            'run_command',
            {
              command: args.command,
              values: isRecord(args.values) ? args.values : {},
              ...(faces ? { faces } : {}),
              ...(edges ? { edges } : {}),
              ...(bodies ? { bodies } : {}),
              ...(Array.isArray(args.point) ? { point: args.point } : {}),
              ...(typeof args.part === 'string' ? { part: args.part } : {}),
              ...(typeof args.expectedRevision === 'string' ? { expectedRevision: args.expectedRevision } : {}),
            },
            evaluate,
          );
        } else {
          const features = Array.isArray(args.features)
            ? args.features
            : isRecord(args.feature)
              ? [args.feature]
              : null;
          if (!features || features.length === 0) {
            return toolRefusal({ code: 'VALUE', message: 'Provide either `command` (+ optional `values`) or `feature`/`features`.' });
          }
          outcome = await dispatchTool(
            baseState,
            'add_features',
            {
              features,
              ...(typeof args.part === 'string' ? { part: args.part } : {}),
            },
            evaluate,
          );
        }

        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          const msg = typeof parsed.error === 'string' ? parsed.error : 'Feature operation refused.';
          return toolRefusal(toCliRefusal(new Error(msg), typeof parsed.code === 'string' ? parsed.code : 'FEATURE_REFUSED'));
        }
        const savedPath = outcome.changed ? syncSessionDoc(session, outcome.state.doc) : session.docPath;
        return toolOk({
          ok: true,
          revision: revisionOf(outcome.state.doc),
          digest: digestOf(outcome.state.doc),
          featureCount: outcome.state.doc.nodes.length,
          bodyKeys: bodyKeysOf(outcome.state.doc),
          result: parsed,
          savedPath,
        });
      }

      case 'feature_modify': {
        const currentEv = evaluateDoc(session.doc, 0, 8, false);
        const baseState = makeChatState(session.doc, currentEv.ok ? currentEv.bodies : []);
        const ref = args.feature;
        const resolvedIndex = typeof ref === 'number'
          ? ref
          : typeof ref === 'string'
            ? nodeIndexOf(session.doc.nodes, ref)
            : -1;
        if (!Number.isInteger(resolvedIndex) || resolvedIndex < 0 || resolvedIndex >= session.doc.nodes.length) {
          return toolRefusal({
            code: 'NO_FEATURE',
            message: `Feature "${String(ref)}" not found in document (node count: ${session.doc.nodes.length}).`,
          });
        }
        const outcome = await dispatchTool(
          baseState,
          'edit_feature',
          {
            index: resolvedIndex,
            ...(isRecord(args.values) ? { values: args.values } : {}),
            ...(isRecord(args.node) ? { feature: args.node } : {}),
            ...(typeof args.retainBoxCommand === 'boolean' ? { retainBoxCommand: args.retainBoxCommand } : {}),
            ...(typeof args.part === 'string' ? { part: args.part } : {}),
            ...(typeof args.expectedRevision === 'string' ? { expectedRevision: args.expectedRevision } : {}),
          },
          evaluate,
        );
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          const msg = typeof parsed.error === 'string' ? parsed.error : 'Feature modification refused.';
          return toolRefusal(toCliRefusal(new Error(msg), typeof parsed.code === 'string' ? parsed.code : 'EDIT_REFUSED'));
        }
        const savedPath = outcome.changed ? syncSessionDoc(session, outcome.state.doc) : session.docPath;
        return toolOk({
          ok: true,
          revision: revisionOf(outcome.state.doc),
          digest: digestOf(outcome.state.doc),
          result: parsed,
          savedPath,
        });
      }

      case 'parameter_set': {
        const currentEv = evaluateDoc(session.doc, 0, 8, false);
        const baseState = makeChatState(session.doc, currentEv.ok ? currentEv.bodies : []);

        const toolInput: Record<string, unknown> = {};
        if (typeof args.name === 'string' && typeof args.value === 'number') {
          const exists = Object.hasOwn(session.doc.parameters ?? {}, args.name);
          if (exists) toolInput.set = { [args.name]: args.value };
          else toolInput.add = { [args.name]: args.value };
        }
        if (args.add !== undefined) toolInput.add = args.add;
        if (args.set !== undefined) toolInput.set = args.set;
        if (args.rename !== undefined) toolInput.rename = args.rename;
        if (args.bind !== undefined) toolInput.bind = args.bind;
        if (args.remove !== undefined) toolInput.remove = args.remove;
        if (typeof args.part === 'string') toolInput.part = args.part;

        const outcome = await dispatchTool(baseState, 'set_parameters', toolInput, evaluate);
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          const msg = typeof parsed.error === 'string' ? parsed.error : 'Parameter update refused.';
          return toolRefusal(toCliRefusal(new Error(msg), typeof parsed.code === 'string' ? parsed.code : 'PARAMETER_REFUSED'));
        }
        const savedPath = outcome.changed ? syncSessionDoc(session, outcome.state.doc) : session.docPath;
        return toolOk({
          ok: true,
          revision: revisionOf(outcome.state.doc),
          digest: digestOf(outcome.state.doc),
          parameters: { ...(outcome.state.doc.parameters ?? {}) },
          result: parsed,
          savedPath,
        });
      }

      case 'check': {
        const target = await resolveTargetDoc(session, args.path);
        const report = await checkDocument(target.doc, target.path);
        return toolOk({ ...report });
      }

      case 'export_snapshot': {
        const target = await resolveTargetDoc(session, args.path);
        const snapshot = buildDocSnapshot(target.doc, target.path);
        if (!snapshot.ok && snapshot.bodies.length === 0 && snapshot.refusals.length > 0) {
          return toolRefusal(snapshot.refusals[0]);
        }
        return toolOk({ ...snapshot });
      }

      case 'export_step': {
        const target = await resolveTargetDoc(session, args.path);
        const outPath = typeof args.out === 'string' && args.out.trim() ? args.out : null;
        if (outPath) {
          const res = exportDocument(target.doc, {
            format: 'step',
            out: outPath,
            ...(typeof args.name === 'string' ? { name: args.name } : {}),
          });
          const { readFileSync } = await import('node:fs');
          return toolOk({
            ok: true,
            format: 'step',
            out: res.out,
            bytes: res.bytes,
            sha256: res.sha256,
            ...(args.includeContent === true ? { content: readFileSync(res.out, 'utf8') } : {}),
            scope: res.metadata?.scope ?? {},
          });
        }
        const evaluated = evaluateDoc(target.doc, 0, 8, false);
        if (!evaluated.ok) return toolRefusal(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
        const { exportStudioStep } = await import('@barocss/cad-model/engine/evaluate');
        const { sha256Text } = await import('@barocss/cad-model/util/digest');
        const step = exportStudioStep(target.doc, {
          name: typeof args.name === 'string' ? args.name : 'part',
          timestamp: '1970-01-01T00:00:00Z',
        });
        return toolOk({
          ok: true,
          format: 'step',
          out: null,
          bytes: Buffer.byteLength(step.text, 'utf8'),
          sha256: sha256Text(step.text),
          content: step.text,
          scope: step.scope,
        });
      }

      case 'import_step': {
        const { readFileSync } = await import('node:fs');
        let stepText: string | null = typeof args.content === 'string' && args.content.trim() ? args.content : null;
        if (!stepText && typeof args.path === 'string' && args.path.trim()) {
          const abs = resolve(args.path);
          if (!existsSync(abs)) {
            return toolRefusal({ code: 'DOCUMENT_NOT_FOUND', message: `STEP file does not exist: ${args.path}` });
          }
          stepText = readFileSync(abs, 'utf8');
        }
        if (!stepText) {
          return toolRefusal({ code: 'VALUE', message: 'import_step requires either `path` or `content`.' });
        }
        const importedName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'step-import';
        const importedDoc = withNode(emptyDoc(), { kind: 'import', name: importedName, step: stepText });
        const ev = evaluateDoc(importedDoc, 0, 8, false);
        if (!ev.ok) {
          return toolRefusal(toCliRefusal(ev.error, 'STEP_IMPORT_FAILED'));
        }
        if (ev.bodies.length === 0) {
          return toolRefusal({ code: 'STEP_EMPTY', message: 'Imported STEP produced zero solid bodies.' });
        }
        const savedPath = syncSessionDoc(session, importedDoc);
        return toolOk({
          ok: true,
          revision: revisionOf(importedDoc),
          digest: digestOf(importedDoc),
          bodyKeys: ev.bodies.map(b => b.key),
          savedPath,
        });
      }

      case 'export_stl': {
        const target = await resolveTargetDoc(session, args.path);
        const outPath = typeof args.out === 'string' && args.out.trim() ? args.out : null;
        if (outPath) {
          const res = exportDocument(target.doc, {
            format: 'stl',
            out: outPath,
            ...(typeof args.body === 'string' ? { body: args.body } : {}),
          });
          const { readFileSync } = await import('node:fs');
          return toolOk({
            ok: true,
            format: 'stl',
            out: res.out,
            bytes: res.bytes,
            sha256: res.sha256,
            triangles: res.metadata?.triangles ?? 0,
            ...(args.includeBase64 === true ? { base64: readFileSync(res.out).toString('base64') } : {}),
          });
        }
        const evaluated = evaluateDoc(target.doc, 0, 8, false);
        if (!evaluated.ok) return toolRefusal(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
        if (evaluated.bodies.length === 0) return toolRefusal({ code: 'NO_BODY', message: 'There is no body to export.' });
        const { stlFor } = await import('@barocss/cad-model/engine/evaluate');
        const { meshToStl } = await import('@barocss/cad-model/engine/stl');
        const { sha256Hex } = await import('@barocss/cad-model/util/digest');
        const targetBody = typeof args.body === 'string'
          ? evaluated.bodies.find(b => b.key === args.body)
          : evaluated.bodies[0];
        if (!targetBody) return toolRefusal({ code: 'NO_BODY', message: `Body "${String(args.body)}" not found.` });
        const bytes = stlFor(target.doc, targetBody.key) ?? meshToStl(targetBody.mesh, targetBody.key);
        const triangles = bytes.byteLength >= 84 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) : 0;
        return toolOk({
          ok: true,
          format: 'stl',
          out: null,
          bytes: bytes.byteLength,
          sha256: sha256Hex(bytes),
          triangles,
          base64: Buffer.from(bytes).toString('base64'),
        });
      }

      case 'export_asset': {
        if (typeof args.format !== 'string' || !EXPORT_FORMATS.includes(args.format as ExportFormat)) {
          return toolRefusal({ code: 'VALUE', message: `format must be one of: ${EXPORT_FORMATS.join(', ')}` });
        }
        if (typeof args.out !== 'string' || !args.out.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'export_asset requires non-empty `out` path.' });
        }
        const target = await resolveTargetDoc(session, args.path);
        const res = exportDocument(target.doc, {
          format: args.format as ExportFormat,
          out: args.out,
          ...(typeof args.body === 'string' ? { body: args.body } : {}),
          ...(typeof args.sheet === 'number' ? { sheet: args.sheet } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
        });
        return toolOk({ ...res });
      }

      case 'commands_schemas': {
        const catalog = buildCommandsSchemas({
          ...(typeof args.group === 'string' ? { group: args.group } : {}),
          ...(typeof args.id === 'string' ? { id: args.id } : {}),
        });
        return toolOk({ ok: true, ...catalog });
      }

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
        if (typeof args.out === 'string' && args.out.trim()) {
          const pngBytes = Buffer.from(rendered.image, 'base64');
          savedPath = writeAtomicBytes(args.out, pngBytes).path;
        }
        return toolOk({
          ok: true,
          imageSha256: rendered.imageSha256,
          image: rendered.image,
          out: savedPath,
          views: rendered.views,
          notes: rendered.notes,
        });
      }

      default:
        return toolRefusal({ code: 'UNKNOWN_TOOL', message: `Unknown structured MCP tool "${name}".` });
    }
  } catch (error) {
    return toolRefusal(toCliRefusal(error, 'MCP_TOOL_ERROR'));
  }
}

function sendJson(obj: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/** Runs the stdio JSON-RPC 2.0 structured MCP server (`barocss-cad mcp [--structured]`). */
export async function serveStructuredMcp(options: McpOptions = {}): Promise<number> {
  let doc: StudioDoc = emptyDoc();
  let docPath: string | null = null;

  if (options.docPath) {
    const abs = resolve(options.docPath);
    docPath = abs;
    if (existsSync(abs)) {
      const loaded = await loadBcadDocument(abs);
      if (!loaded.ok) {
        process.stderr.write(`${JSON.stringify({ ok: false, refusal: loaded.refusal })}\n`);
        return 1;
      }
      doc = loaded.doc;
      docPath = loaded.path;
    }
  }

  const ev = evaluateDoc(doc, 0, 8, false);
  const session: McpSession = {
    doc,
    docPath,
    chatState: makeChatState(doc, ev.ok ? ev.bodies : []),
  };

  let chain = Promise.resolve();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  const handleMessage = async (req: JsonRpcRequest) => {
    const id = req.id;
    const isNotification = id === undefined || id === null;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      if (!isNotification) {
        sendJson({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
      }
      return;
    }

    switch (req.method) {
      case 'initialize': {
        const reqVersion = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '2025-03-26';
        const protocolVersion = SUPPORTED_VERSIONS.has(reqVersion) ? reqVersion : '2025-03-26';
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'barocss-cad-mcp', version: '1.0.0' },
          },
        });
        return;
      }

      case 'notifications/initialized':
      case 'initialized':
        return;

      case 'ping':
        if (!isNotification) sendJson({ jsonrpc: '2.0', id, result: {} });
        return;

      case 'tools/list': {
        if (isNotification) return;
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            tools: STRUCTURED_MCP_TOOLS.map(t => ({
              name: t.name,
              title: t.title,
              description: t.description,
              inputSchema: t.inputSchema,
              outputSchema: t.outputSchema,
              annotations: t.annotations,
            })),
          },
        });
        return;
      }

      case 'tools/call': {
        if (isNotification) return;
        const toolName = req.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          sendJson({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tools/call requires "name".' } });
          return;
        }
        const callResult = await handleToolCall(session, toolName, req.params?.arguments);
        sendJson({ jsonrpc: '2.0', id, result: callResult });
        return;
      }

      default:
        if (!isNotification) {
          sendJson({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } });
        }
    }
  };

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
        await handleMessage(req);
      });
    });
    rl.on('close', () => {
      void chain.then(() => resolveDone());
    });
  });

  return 0;
}

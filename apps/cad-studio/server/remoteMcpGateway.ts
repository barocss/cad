// Remote Streamable HTTP MCP Gateway (`/mcp`) + OpenAI ChatGPT Apps SDK Widget Integration.
// Implements MCP 2025-03-26 Streamable HTTP transport (`POST /mcp`, `GET /mcp` SSE, `DELETE /mcp`,
// `Mcp-Session-Id`) with real parametric B-rep evaluation (`@barocss/cad-model`), ISO 10303 STEP export,
// persistent Cloud Share handoff, O(1) PLM Where-Used / MBOM rollups, and `text/html+skybridge` widgets.
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, exportStudioStep } from '@barocss/cad-model/engine/evaluate';
import {
  buildChatGptCadWidgetHtml,
  CHATGPT_CAD_WIDGET_MIME,
  CHATGPT_CAD_WIDGET_URI,
  type WidgetCadPartPayload,
} from './chatgptAppsWidget';
import type { OAuth21Server, CadOAuthScope } from './oauth21Server';
import type { PersistentPlmVaultStore } from './plmVaultStore';

export interface CloudVaultBridge {
  writeProjectFile(
    projectId: string,
    relPath: string,
    bytes: Uint8Array,
  ): { ok: true; record: { tag: string; size: number } } | { ok: false; status: number; message: string };
  createShare(input: {
    projectId: string;
    access: 'view' | 'edit';
    part?: string;
  }): { shareId: string };
  listLibraries(): unknown[];
}

export interface RemoteMcpGatewayOptions {
  vault: CloudVaultBridge;
  plmStore: PersistentPlmVaultStore;
  oauth: OAuth21Server;
  /** When true, `/mcp` enforces OAuth 2.1 Bearer access tokens with per-tool scopes. */
  requireOAuth?: boolean;
  /** Studio web origin for "Open in BaroCSS CAD Studio" handoff links (defaults to server origin). */
  studioWebOrigin?: string;
}

interface StoredRemotePart {
  partId: string;
  title: string;
  preset: 'flange' | 'bracket' | 'enclosure';
  material: string;
  parameters: {
    width: number;
    depth: number;
    height: number;
    boreRadius: number;
    holeCount: number;
  };
  doc: StudioDoc;
  stepText: string;
  stepSha256: string;
  payload: WidgetCadPartPayload;
}

interface RemoteMcpSession {
  id: string;
  createdAt: number;
  sseClients: Set<ServerResponse>;
}

const REMOTE_MCP_TOOLS = [
  {
    name: 'cad_generate_part',
    title: 'Generate Parametric 3D CAD Part',
    description:
      'Generate a real evaluated parametric B-rep CAD part (flange, bracket, or enclosure), verify B-rep geometry and mass properties, export STEP AP214, save to CAD Cloud, and render an interactive 3D preview widget.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Human-readable part title (e.g. NEMA-17 Motor Mount).' },
        preset: { type: 'string', enum: ['flange', 'bracket', 'enclosure'], description: 'Parametric part family (default: bracket).' },
        width: { type: 'number', minimum: 24, maximum: 400, description: 'Overall width in mm (default: 96).' },
        depth: { type: 'number', minimum: 24, maximum: 400, description: 'Overall depth in mm (default: 68).' },
        height: { type: 'number', minimum: 6, maximum: 200, description: 'Overall height/thickness in mm (default: 24).' },
        boreRadius: { type: 'number', minimum: 2, maximum: 80, description: 'Center bore radius in mm (default: 12).' },
        holeCount: { type: 'integer', minimum: 0, maximum: 8, description: 'Corner/bolt mounting hole count (default: 4).' },
        material: { type: 'string', description: 'Engineering material label (default: Al-6061).' },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Generate Parametric 3D CAD Part',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: {
      'openai/outputTemplate': CHATGPT_CAD_WIDGET_URI,
      'openai/toolInvocation/invoking': 'Building parametric B-rep solid in BaroCSS CAD Cloud…',
      'openai/toolInvocation/invoked': 'Parametric 3D CAD solid ready.',
    },
  },
  {
    name: 'cad_update_part',
    title: 'Update Parametric CAD Part Dimensions',
    description:
      'Update width, depth, height, or center bore radius of an existing remote CAD part, re-evaluate the B-rep solid, refresh its STEP export, and return updated 3D mesh and mass telemetry.',
    inputSchema: {
      type: 'object',
      properties: {
        partId: { type: 'string', description: 'Part identifier returned by cad_generate_part.' },
        width: { type: 'number', minimum: 24, maximum: 400 },
        depth: { type: 'number', minimum: 24, maximum: 400 },
        height: { type: 'number', minimum: 6, maximum: 200 },
        boreRadius: { type: 'number', minimum: 2, maximum: 80 },
      },
      required: ['partId'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Update Parametric CAD Part Dimensions',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      'openai/outputTemplate': CHATGPT_CAD_WIDGET_URI,
      'openai/toolInvocation/invoking': 'Rebuilding parametric B-rep geometry…',
      'openai/toolInvocation/invoked': 'Updated 3D solid & mass properties.',
    },
  },
  {
    name: 'cad_export_step',
    title: 'Export ISO 10303 STEP File',
    description: 'Return ISO 10303 STEP AP214 file metadata, SHA-256 checksum, download URL, and STEP snippet for a generated CAD part.',
    inputSchema: {
      type: 'object',
      properties: {
        partId: { type: 'string' },
      },
      required: ['partId'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Export ISO 10303 STEP File',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'plm_where_used',
    title: 'Query PLM Where-Used Assemblies',
    description: 'Look up every parent assembly referencing a part number inside the persistent PLM vault in O(1) time.',
    inputSchema: {
      type: 'object',
      properties: {
        partNumber: { type: 'string', description: 'Part number (e.g. PN-1001).' },
      },
      required: ['partNumber'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Query PLM Where-Used Assemblies',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'plm_bom_summary',
    title: 'Get PLM Vault BOM & ECO Summary',
    description: 'Summarize released/WIP part revisions, active Engineering Change Orders (ECOs), and rollup counts in the PLM vault.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'Get PLM Vault BOM & ECO Summary',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'cloud_list_libraries',
    title: 'List Team Standard-Parts Libraries',
    description: 'List published team standard-parts libraries available in CAD Cloud.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'List Team Standard-Parts Libraries',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const;

const TOOL_REQUIRED_SCOPE: Record<string, CadOAuthScope> = {
  cad_generate_part: 'cad:write',
  cad_update_part: 'cad:write',
  cad_export_step: 'cad:read',
  plm_where_used: 'cad:read',
  plm_bom_summary: 'cad:read',
  cloud_list_libraries: 'cad:read',
};

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function buildParametricPartDoc(params: {
  preset: 'flange' | 'bracket' | 'enclosure';
  width: number;
  depth: number;
  height: number;
  boreRadius: number;
  holeCount: number;
}): StudioDoc {
  const w = params.width;
  const d = params.depth;
  const h = params.height;
  const maxBore = Math.max(2, Math.min(w, d) * 0.36);
  const boreR = Math.min(params.boreRadius, maxBore);
  const boltR = Math.max(1.8, Math.min(4.2, Math.min(w, d) * 0.045));
  const dx = Math.max(boreR + boltR + 4, w * 0.36);
  const dy = Math.max(boreR + boltR + 4, d * 0.36);

  const doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      width: w,
      depth: d,
      height: h,
      bore_r: boreR,
      bolt_r: boltR,
    },
    nodes: [],
  };

  if (params.preset === 'flange') {
    const outerR = Math.max(w, d) / 2;
    const flangeT = Math.max(4, Math.round(h * 0.32));
    const hubR = Math.max(boreR + 5, outerR * 0.62);
    const boltCircle = Math.min(outerR - boltR - 3, (outerR + hubR) * 0.52);
    doc.nodes = [
      { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: outerR } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height: flangeT } as never,
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: hubR } as never,
      { id: 'n3', kind: 'extrude', sketch: 2, height: h, from: 0 } as never,
      { id: 'n4', kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } } as never,
      { id: 'n5', kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, 0], radius: boreR } as never,
    ];
    let parentIdx = 5;
    const count = Math.min(6, Math.max(0, Math.round(params.holeCount)));
    for (let i = 0; i < count; i++) {
      const ang = (i * Math.PI * 2) / count;
      const hx = Number((Math.cos(ang) * boltCircle).toFixed(3));
      const hy = Number((Math.sin(ang) * boltCircle).toFixed(3));
      doc.nodes.push({
        id: `n${parentIdx + 1}`,
        kind: 'hole',
        parent: { node: parentIdx, side: 'solid' },
        center: [hx, hy],
        radius: boltR,
      } as never);
      parentIdx++;
    }
  } else {
    // Parametric rectangular bracket / enclosure base plate with center bore & corner mounting holes
    const hw = w / 2;
    const hd = d / 2;
    doc.nodes = [
      { id: 'n0', kind: 'sketch', profile: 'rect', from: [-hw, -hd], to: [hw, hd] } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height: h } as never,
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: boreR } as never,
    ];
    let parentIdx = 2;
    const corners: [number, number][] = [
      [-dx, -dy],
      [dx, -dy],
      [dx, dy],
      [-dx, dy],
    ];
    const count = Math.min(4, Math.max(0, Math.round(params.holeCount)));
    for (let i = 0; i < count; i++) {
      const [hx, hy] = corners[i];
      doc.nodes.push({
        id: `n${parentIdx + 1}`,
        kind: 'hole',
        parent: { node: parentIdx, side: 'solid' },
        center: [Number(hx.toFixed(3)), Number(hy.toFixed(3))],
        radius: boltR,
      } as never);
      parentIdx++;
    }
  }

  return doc;
}

function decimateMeshForWidget(
  positions: Float64Array | Float32Array | readonly number[],
  indices: Uint32Array | readonly number[],
  maxTriangles = 12_000,
) {
  const triCount = Math.floor(indices.length / 3);
  // Preserve every triangle for watertight shading unless mesh is extremely dense.
  const stride = triCount > maxTriangles ? Math.ceil(triCount / maxTriangles) : 1;
  const outPositions: number[] = [];
  const outIndices: number[] = [];
  const remap = new Map<number, number>();

  for (let t = 0; t < triCount; t += stride) {
    const base = t * 3;
    for (let k = 0; k < 3; k++) {
      const orig = indices[base + k];
      let next = remap.get(orig);
      if (next === undefined) {
        next = outPositions.length / 3;
        remap.set(orig, next);
        outPositions.push(
          Number((positions[orig * 3] ?? 0).toFixed(2)),
          Number((positions[orig * 3 + 1] ?? 0).toFixed(2)),
          Number((positions[orig * 3 + 2] ?? 0).toFixed(2)),
        );
      }
      outIndices.push(next);
    }
  }
  return { positions: outPositions, indices: outIndices };
}

function readBodyText(req: IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        rejectBody(new Error('MCP request body exceeds limit.'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

export class RemoteMcpGateway {
  private readonly vault: CloudVaultBridge;
  private readonly plmStore: PersistentPlmVaultStore;
  private readonly oauth: OAuth21Server;
  private readonly requireOAuth: boolean;
  private readonly studioWebOrigin?: string;
  private readonly sessions = new Map<string, RemoteMcpSession>();
  private readonly parts = new Map<string, StoredRemotePart>();

  constructor(options: RemoteMcpGatewayOptions) {
    this.vault = options.vault;
    this.plmStore = options.plmStore;
    this.oauth = options.oauth;
    this.requireOAuth = Boolean(options.requireOAuth);
    this.studioWebOrigin = options.studioWebOrigin?.replace(/\/+$/, '');
  }

  private evaluateAndPersistPart(
    partId: string,
    title: string,
    preset: 'flange' | 'bracket' | 'enclosure',
    material: string,
    parameters: { width: number; depth: number; height: number; boreRadius: number; holeCount: number },
    origin: string,
  ): StoredRemotePart {
    const doc = buildParametricPartDoc({ preset, ...parameters });
    const ev = evaluateDoc(doc, 0, 8, false);
    if (!ev.ok || !ev.bodies.length) {
      throw new Error('Parametric B-rep evaluation did not produce a valid solid.');
    }
    const primary = ev.bodies[0];
    const mesh = primary.mesh;
    const volumeMm3 = Number((primary.volume ?? (parameters.width * parameters.depth * parameters.height)).toFixed(2));
    const massGrams = Number((primary.mass ?? (volumeMm3 * 2.7) / 1000).toFixed(2));
    let boundsMm: [number, number, number] = [parameters.width, parameters.depth, parameters.height];
    if (mesh && mesh.positions.length >= 3) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
        const x = mesh.positions[i];
        const y = mesh.positions[i + 1];
        const z = mesh.positions[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      if (Number.isFinite(minX)) {
        boundsMm = [
          Number((maxX - minX).toFixed(2)),
          Number((maxY - minY).toFixed(2)),
          Number((maxZ - minZ).toFixed(2)),
        ];
      }
    }

    const stepResult = exportStudioStep(doc, { name: title });
    const stepText = stepResult.text;
    const stepSha256 = createHash('sha256').update(stepText, 'utf8').digest('hex');

    // Persist `.bcad` + `.step` into Cloud Vault and create a real Cloud Share link!
    const bcadBytes = encodeStudioFile(doc);
    const relBcad = `remote-mcp/${partId}.bcad`;
    const relStep = `remote-mcp/${partId}.step`;
    this.vault.writeProjectFile('remote-mcp', relBcad, bcadBytes);
    this.vault.writeProjectFile('remote-mcp', relStep, new TextEncoder().encode(stepText));
    const share = this.vault.createShare({ projectId: 'remote-mcp', access: 'view', part: relBcad });
    const studioOrigin = this.studioWebOrigin || origin;
    const studioShareUrl = share
      ? `${studioOrigin}/?cloudServer=${encodeURIComponent(`${origin}/api/v1`)}&share=${encodeURIComponent(share.shareId)}`
      : studioOrigin;

    const previewMesh = mesh
      ? decimateMeshForWidget(mesh.positions, mesh.indices)
      : { positions: [], indices: [] };

    const faceCount = primary.mesh?.faces?.length ?? 0;
    const edgeCount = primary.mesh?.edges?.length ?? 0;

    const payload: WidgetCadPartPayload = {
      partId,
      title,
      preset,
      material,
      parameters: { ...parameters },
      metrics: {
        validBrep: Boolean(primary.volume && primary.volume > 0 && stepText.includes('ISO-10303-21')),
        volumeMm3,
        massGrams,
        boundsMm,
        faceCount,
        edgeCount,
      },
      previewMesh,
      ...(share ? { shareId: share.shareId } : {}),
      studioShareUrl,
      stepDownloadUrl: `${origin}/widgets/cad-preview/${encodeURIComponent(partId)}/export.step`,
      mcpEndpoint: `${origin}/mcp`,
    };

    const record: StoredRemotePart = {
      partId,
      title,
      preset,
      material,
      parameters: { ...parameters },
      doc,
      stepText,
      stepSha256,
      payload,
    };
    this.parts.set(partId, record);
    return record;
  }

  private getOrCreateDefaultPart(origin: string): StoredRemotePart {
    const existing = this.parts.values().next().value as StoredRemotePart | undefined;
    if (existing) return existing;
    return this.evaluateAndPersistPart(
      'flange-demo',
      'Parametric Flanged Housing',
      'flange',
      'Al-6061',
      { width: 100, depth: 100, height: 34, boreRadius: 14, holeCount: 4 },
      origin,
    );
  }

  private broadcastSessionEvent(sessionId: string | null, event: string, data: unknown): void {
    const targets = sessionId && this.sessions.has(sessionId)
      ? [this.sessions.get(sessionId)!]
      : Array.from(this.sessions.values());
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of targets) {
      for (const client of s.sseClients) {
        if (client.destroyed || client.writableEnded) {
          s.sseClients.delete(client);
          continue;
        }
        client.write(frame);
      }
    }
  }

  /** Handles `/mcp`, `/widgets/cad-preview*`. Returns `true` if handled. */
  async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    parsedUrl: URL,
    pathname: string,
  ): Promise<boolean> {
    const method = (req.method ?? 'GET').toUpperCase();
    const origin = this.oauth.resolveOrigin(req);

    // Public interactive 3D ChatGPT Apps SDK widget preview & STEP download routes
    if (pathname === '/widgets/cad-preview' && method === 'GET') {
      const partId = parsedUrl.searchParams.get('partId');
      const record = (partId ? this.parts.get(partId) : undefined) ?? this.getOrCreateDefaultPart(origin);
      const html = buildChatGptCadWidgetHtml(record.payload);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return true;
    }

    const stepMatch = pathname.match(/^\/widgets\/cad-preview\/([^/]+)\/export\.step$/);
    if (stepMatch && method === 'GET') {
      const partId = decodeURIComponent(stepMatch[1]);
      const record = this.parts.get(partId);
      if (!record) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Part not found.');
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'application/step; charset=utf-8',
        'Content-Disposition': `attachment; filename="${record.partId}.step"`,
        'Cache-Control': 'no-store',
      });
      res.end(record.stepText);
      return true;
    }

    if (pathname !== '/mcp') return false;

    const sendJson = (status: number, body: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      });
      res.end(JSON.stringify(body));
    };

    // OAuth 2.1 Bearer authentication check on `/mcp` when enabled
    const authHeader = req.headers.authorization;
    const verifiedToken = this.oauth.verifyBearerHeader(authHeader);
    if (this.requireOAuth && !verifiedToken) {
      sendJson(
        401,
        { error: 'unauthorized', error_description: 'Valid OAuth 2.1 Bearer access token required.' },
        { 'WWW-Authenticate': this.oauth.buildWwwAuthenticate(origin, 'cad:read cad:write') },
      );
      return true;
    }

    const sessionIdHeader = typeof req.headers['mcp-session-id'] === 'string'
      ? req.headers['mcp-session-id'].trim()
      : null;

    if (method === 'DELETE') {
      if (sessionIdHeader) {
        const session = this.sessions.get(sessionIdHeader);
        if (session) {
          for (const client of session.sseClients) client.end();
          this.sessions.delete(sessionIdHeader);
        }
      }
      res.writeHead(204);
      res.end();
      return true;
    }

    if (method === 'GET') {
      const sid = sessionIdHeader && this.sessions.has(sessionIdHeader)
        ? sessionIdHeader
        : (() => {
            const id = randomUUID();
            this.sessions.set(id, { id, createdAt: Date.now(), sseClients: new Set() });
            return id;
          })();
      const session = this.sessions.get(sid)!;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Connection: 'keep-alive',
        'Mcp-Session-Id': sid,
      });
      res.flushHeaders?.();
      session.sseClients.add(res);
      res.write(`event: ready\ndata: ${JSON.stringify({ sessionId: sid, protocolVersion: '2025-03-26' })}\n\n`);
      req.on('close', () => { session.sseClients.delete(res); });
      return true;
    }

    if (method !== 'POST') {
      sendJson(405, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method Not Allowed' } });
      return true;
    }

    let rpc: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      rpc = JSON.parse(await readBodyText(req)) as typeof rpc;
    } catch {
      sendJson(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return true;
    }

    const id = rpc.id ?? null;
    if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      sendJson(400, { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
      return true;
    }

    let activeSessionId = sessionIdHeader;
    if (rpc.method === 'initialize') {
      activeSessionId = activeSessionId && this.sessions.has(activeSessionId)
        ? activeSessionId
        : randomUUID();
      if (!this.sessions.has(activeSessionId)) {
        this.sessions.set(activeSessionId, { id: activeSessionId, createdAt: Date.now(), sseClients: new Set() });
      }
      sendJson(
        200,
        {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: 'barocss-cad-cloud-mcp',
              version: '1.0.0',
            },
          },
        },
        { 'Mcp-Session-Id': activeSessionId },
      );
      return true;
    }

    const sessionHeaders: Record<string, string> = activeSessionId ? { 'Mcp-Session-Id': activeSessionId } : {};

    if (rpc.method === 'notifications/initialized' || rpc.method === 'initialized') {
      res.writeHead(202, sessionHeaders);
      res.end();
      return true;
    }

    if (rpc.method === 'ping') {
      sendJson(200, { jsonrpc: '2.0', id, result: {} }, sessionHeaders);
      return true;
    }

    if (rpc.method === 'tools/list') {
      sendJson(200, { jsonrpc: '2.0', id, result: { tools: REMOTE_MCP_TOOLS } }, sessionHeaders);
      return true;
    }

    if (rpc.method === 'resources/list') {
      sendJson(
        200,
        {
          jsonrpc: '2.0',
          id,
          result: {
            resources: [
              {
                uri: CHATGPT_CAD_WIDGET_URI,
                name: 'BaroCSS CAD Interactive 3D Preview Widget',
                description: 'Interactive 3D orbit/zoom parametric B-rep viewport with parameter sliders and Studio handoff.',
                mimeType: CHATGPT_CAD_WIDGET_MIME,
              },
            ],
          },
        },
        sessionHeaders,
      );
      return true;
    }

    if (rpc.method === 'resources/read') {
      const uri = rpc.params?.uri;
      if (uri !== CHATGPT_CAD_WIDGET_URI) {
        sendJson(200, { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown resource URI: ${String(uri)}` } }, sessionHeaders);
        return true;
      }
      try {
        const record = this.getOrCreateDefaultPart(origin);
        sendJson(
          200,
          {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri: CHATGPT_CAD_WIDGET_URI,
                  mimeType: CHATGPT_CAD_WIDGET_MIME,
                  text: buildChatGptCadWidgetHtml(record.payload),
                },
              ],
            },
          },
          sessionHeaders,
        );
      } catch (error) {
        sendJson(200, { jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } }, sessionHeaders);
      }
      return true;
    }

    if (rpc.method === 'tools/call') {
      const toolName = typeof rpc.params?.name === 'string' ? rpc.params.name : '';
      const args = (rpc.params?.arguments && typeof rpc.params.arguments === 'object'
        ? rpc.params.arguments
        : {}) as Record<string, unknown>;

      // Enforce per-tool OAuth scope when OAuth is enabled
      const neededScope = TOOL_REQUIRED_SCOPE[toolName];
      if (this.requireOAuth && neededScope && (!verifiedToken || !verifiedToken.scopes.includes(neededScope))) {
        sendJson(
          403,
          { error: 'insufficient_scope', required_scope: neededScope },
          {
            ...sessionHeaders,
            'WWW-Authenticate': this.oauth.buildWwwAuthenticate(origin, neededScope),
          },
        );
        return true;
      }

      try {
        if (toolName === 'cad_generate_part') {
          const presetRaw = args.preset;
          const preset: 'flange' | 'bracket' | 'enclosure' =
            presetRaw === 'flange' || presetRaw === 'enclosure' ? presetRaw : 'bracket';
          const title = typeof args.title === 'string' && args.title.trim()
            ? args.title.trim()
            : preset === 'flange'
              ? 'Parametric Flanged Housing'
              : 'Parametric Mounting Bracket';
          const material = typeof args.material === 'string' && args.material.trim() ? args.material.trim() : 'Al-6061';
          const partId = `part-${randomUUID().slice(0, 8)}`;
          const record = this.evaluateAndPersistPart(
            partId,
            title,
            preset,
            material,
            {
              width: clampNum(args.width, 96, 24, 400),
              depth: clampNum(args.depth, 68, 24, 400),
              height: clampNum(args.height, 24, 6, 200),
              boreRadius: clampNum(args.boreRadius, 12, 2, 80),
              holeCount: Math.round(clampNum(args.holeCount, 4, 0, 8)),
            },
            origin,
          );
          this.broadcastSessionEvent(activeSessionId, 'part-updated', {
            partId: record.partId,
            title: record.title,
            metrics: record.payload.metrics,
          });
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      partId: record.partId,
                      title: record.title,
                      metrics: record.payload.metrics,
                      studioShareUrl: record.payload.studioShareUrl,
                      stepDownloadUrl: record.payload.stepDownloadUrl,
                      widgetPreviewUrl: `${origin}/widgets/cad-preview?partId=${encodeURIComponent(record.partId)}`,
                    }),
                  },
                ],
                structuredContent: record.payload,
                _meta: {
                  'openai/outputTemplate': CHATGPT_CAD_WIDGET_URI,
                  'openai/widgetAccessible': true,
                },
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        if (toolName === 'cad_update_part') {
          const partId = typeof args.partId === 'string' ? args.partId : '';
          const existing = this.parts.get(partId);
          if (!existing) {
            sendJson(
              200,
              {
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `Unknown partId "${partId}".` }) }],
                  isError: true,
                },
              },
              sessionHeaders,
            );
            return true;
          }
          const updated = this.evaluateAndPersistPart(
            existing.partId,
            existing.title,
            existing.preset,
            existing.material,
            {
              width: clampNum(args.width, existing.parameters.width, 24, 400),
              depth: clampNum(args.depth, existing.parameters.depth, 24, 400),
              height: clampNum(args.height, existing.parameters.height, 6, 200),
              boreRadius: clampNum(args.boreRadius, existing.parameters.boreRadius, 2, 80),
              holeCount: existing.parameters.holeCount,
            },
            origin,
          );
          this.broadcastSessionEvent(activeSessionId, 'part-updated', {
            partId: updated.partId,
            metrics: updated.payload.metrics,
          });
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ ok: true, partId: updated.partId, metrics: updated.payload.metrics }) }],
                structuredContent: updated.payload,
                _meta: { 'openai/outputTemplate': CHATGPT_CAD_WIDGET_URI },
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        if (toolName === 'cad_export_step') {
          const partId = typeof args.partId === 'string' ? args.partId : '';
          const record = this.parts.get(partId);
          if (!record) {
            sendJson(
              200,
              {
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `Unknown partId "${partId}".` }) }],
                  isError: true,
                },
              },
              sessionHeaders,
            );
            return true;
          }
          const out = {
            ok: true,
            partId: record.partId,
            title: record.title,
            bytes: Buffer.byteLength(record.stepText, 'utf8'),
            sha256: record.stepSha256,
            downloadUrl: record.payload.stepDownloadUrl,
            headerPreview: record.stepText.slice(0, 240),
          };
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(out) }],
                structuredContent: out,
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        if (toolName === 'plm_where_used') {
          const partNumber = typeof args.partNumber === 'string' ? args.partNumber.trim() : '';
          const result = this.plmStore.getWhereUsed(partNumber);
          const out = { ok: true, partNumber, ...result };
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(out) }],
                structuredContent: out,
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        if (toolName === 'plm_bom_summary') {
          const summary = this.plmStore.getSummary();
          const out = {
            ok: true,
            rootPartId: summary.rootPartId,
            rootRevision: summary.rootRevision,
            revisionCount: summary.revisions.length,
            ecoCount: summary.ecoPackages.length,
            releasedCount: summary.revisions.filter(r => r.state === 'RELEASED').length,
            rollupBom: summary.rollupBom,
            revisions: summary.revisions.map(r => ({
              partId: r.partId,
              revision: r.revision,
              name: r.name,
              state: r.state,
            })),
          };
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(out) }],
                structuredContent: out,
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        if (toolName === 'cloud_list_libraries') {
          const libraries = this.vault.listLibraries();
          const out = { ok: true, count: libraries.length, libraries };
          sendJson(
            200,
            {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(out) }],
                structuredContent: out,
                isError: false,
              },
            },
            sessionHeaders,
          );
          return true;
        }

        sendJson(
          200,
          {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `Unknown tool "${toolName}".` }) }],
              isError: true,
            },
          },
          sessionHeaders,
        );
        return true;
      } catch (error) {
        sendJson(
          200,
          {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
                },
              ],
              isError: true,
            },
          },
          sessionHeaders,
        );
        return true;
      }
    }

    sendJson(200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${rpc.method}` } }, sessionHeaders);
    return true;
  }
}

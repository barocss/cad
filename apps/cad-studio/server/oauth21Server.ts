// OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591) + Protected Resource Metadata (RFC 9728)
// Zero-dependency Node 22 implementation for Remote Streamable HTTP MCP (ChatGPT, Claude Connectors, Cursor).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type CadOAuthScope = 'cad:read' | 'cad:write' | 'plm:release';

export const SUPPORTED_CAD_OAUTH_SCOPES: readonly CadOAuthScope[] = [
  'cad:read',
  'cad:write',
  'plm:release',
];

export interface RegisteredOAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
  created_at: number;
}

interface PendingAuthCode {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  subject: string;
  expiresAt: number;
}

export interface VerifiedAccessToken {
  sub: string;
  clientId: string;
  scopes: string[];
  exp: number;
  iat: number;
}

export interface OAuth21ServerOptions {
  /** HMAC signing secret for issued Bearer tokens (auto-generated ephemeral secret if omitted). */
  signingSecret?: string;
  /** Optional public origin override (e.g. `https://cad.example.com`). */
  publicOrigin?: string;
  /** Access token lifetime in seconds (default 3600). */
  tokenTtlSeconds?: number;
}

function base64UrlEncode(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Buffer {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return base64UrlEncode(createHash('sha256').update(codeVerifier, 'utf8').digest());
}

function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function readBodyText(req: IncomingMessage, maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        rejectBody(new Error('OAuth payload too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function normalizeScopes(raw: string | undefined): string[] {
  const requested = (raw ?? 'cad:read cad:write')
    .split(/\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  const allowed = requested.filter(s => (SUPPORTED_CAD_OAUTH_SCOPES as readonly string[]).includes(s));
  return allowed.length ? Array.from(new Set(allowed)) : ['cad:read'];
}

export class OAuth21Server {
  private readonly secret: string;
  private readonly publicOriginOverride?: string;
  private readonly tokenTtlSeconds: number;
  private readonly clients = new Map<string, RegisteredOAuthClient>();
  private readonly codes = new Map<string, PendingAuthCode>();

  constructor(options: OAuth21ServerOptions = {}) {
    this.secret = options.signingSecret?.trim() || randomBytes(32).toString('hex');
    this.publicOriginOverride = options.publicOrigin?.replace(/\/+$/, '');
    this.tokenTtlSeconds = options.tokenTtlSeconds ?? 3600;
  }

  resolveOrigin(req: IncomingMessage): string {
    if (this.publicOriginOverride) return this.publicOriginOverride;
    const proto =
      typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : 'http';
    const host = req.headers.host || '127.0.0.1:52022';
    return `${proto}://${host}`;
  }

  /** Builds a standards-compliant RFC 9728 `WWW-Authenticate` header for 401 MCP responses. */
  buildWwwAuthenticate(origin: string, requiredScope?: string): string {
    const parts = [
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    ];
    if (requiredScope) parts.push(`scope="${requiredScope}"`);
    return parts.join(', ');
  }

  issueAccessToken(params: { sub: string; clientId: string; scopes: readonly string[] }): {
    access_token: string;
    token_type: 'Bearer';
    expires_in: number;
    scope: string;
  } {
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + this.tokenTtlSeconds;
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: params.sub,
        cid: params.clientId,
        scp: [...params.scopes],
        iat,
        exp,
      }),
    );
    const sig = base64UrlEncode(createHmac('sha256', this.secret).update(`${header}.${payload}`).digest());
    return {
      access_token: `${header}.${payload}.${sig}`,
      token_type: 'Bearer',
      expires_in: this.tokenTtlSeconds,
      scope: params.scopes.join(' '),
    };
  }

  verifyBearerHeader(authHeader: string | undefined, requiredScope?: CadOAuthScope): VerifiedAccessToken | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice('Bearer '.length).trim();
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const expectedSig = base64UrlEncode(createHmac('sha256', this.secret).update(`${header}.${payload}`).digest());
    if (!safeEqualString(sig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(base64UrlDecode(payload).toString('utf8')) as {
        sub?: string;
        cid?: string;
        scp?: unknown;
        exp?: number;
        iat?: number;
      };
      if (typeof decoded.sub !== 'string' || typeof decoded.cid !== 'string' || typeof decoded.exp !== 'number') {
        return null;
      }
      if (decoded.exp <= Math.floor(Date.now() / 1000)) return null;
      const scopes = Array.isArray(decoded.scp)
        ? decoded.scp.filter((s): s is string => typeof s === 'string')
        : [];
      if (requiredScope && !scopes.includes(requiredScope)) return null;
      return {
        sub: decoded.sub,
        clientId: decoded.cid,
        scopes,
        exp: decoded.exp,
        iat: decoded.iat ?? decoded.exp - this.tokenTtlSeconds,
      };
    } catch {
      return null;
    }
  }

  /** Handles `/.well-known/oauth-*` and `/oauth/*` routes. Returns `true` if handled. */
  async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    parsedUrl: URL,
    pathname: string,
  ): Promise<boolean> {
    const method = (req.method ?? 'GET').toUpperCase();
    const origin = this.resolveOrigin(req);

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };

    // 1. RFC 9728 Protected Resource Metadata
    if (pathname === '/.well-known/oauth-protected-resource' && method === 'GET') {
      sendJson(200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: [...SUPPORTED_CAD_OAUTH_SCOPES],
        bearer_methods_supported: ['header'],
        resource_documentation: `${origin}/widgets/cad-preview`,
      });
      return true;
    }

    // 2. RFC 8414 Authorization Server Metadata
    if (pathname === '/.well-known/oauth-authorization-server' && method === 'GET') {
      sendJson(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...SUPPORTED_CAD_OAUTH_SCOPES],
      });
      return true;
    }

    // 3. RFC 7591 Dynamic Client Registration
    if (pathname === '/oauth/register' && method === 'POST') {
      try {
        const raw = await readBodyText(req);
        const parsed = JSON.parse(raw || '{}') as {
          client_name?: string;
          redirect_uris?: unknown;
        };
        const redirectUris = Array.isArray(parsed.redirect_uris)
          ? parsed.redirect_uris.filter((u): u is string => typeof u === 'string' && u.length > 0)
          : [];
        if (!redirectUris.length) {
          sendJson(400, { error: 'invalid_client_metadata', error_description: 'redirect_uris must be a non-empty array.' });
          return true;
        }
        const client: RegisteredOAuthClient = {
          client_id: `barocss_cli_${randomBytes(12).toString('hex')}`,
          client_name: typeof parsed.client_name === 'string' && parsed.client_name.trim()
            ? parsed.client_name.trim()
            : 'MCP Client',
          redirect_uris: redirectUris,
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          created_at: Math.floor(Date.now() / 1000),
        };
        this.clients.set(client.client_id, client);
        sendJson(201, client);
        return true;
      } catch {
        sendJson(400, { error: 'invalid_request', error_description: 'Invalid registration JSON body.' });
        return true;
      }
    }

    // 4. OAuth 2.1 Authorization Endpoint (PKCE S256 required)
    if (pathname === '/oauth/authorize' && (method === 'GET' || method === 'POST')) {
      const params =
        method === 'GET'
          ? parsedUrl.searchParams
          : new URLSearchParams(await readBodyText(req));
      const clientId = params.get('client_id') ?? '';
      const redirectUri = params.get('redirect_uri') ?? '';
      const responseType = params.get('response_type') ?? '';
      const codeChallenge = params.get('code_challenge') ?? '';
      const codeChallengeMethod = params.get('code_challenge_method') ?? '';
      const state = params.get('state') ?? '';
      const scopes = normalizeScopes(params.get('scope') ?? undefined);
      const approve = params.get('approve') === '1' || method === 'POST';

      const client = this.clients.get(clientId);
      if (!client) {
        sendJson(400, { error: 'invalid_client', error_description: 'Unknown client_id. Register via /oauth/register first.' });
        return true;
      }
      if (!client.redirect_uris.includes(redirectUri)) {
        sendJson(400, { error: 'invalid_request', error_description: 'redirect_uri does not match registered client.' });
        return true;
      }
      if (responseType !== 'code') {
        sendJson(400, { error: 'unsupported_response_type', error_description: 'Only response_type=code is supported.' });
        return true;
      }
      if (codeChallengeMethod !== 'S256' || codeChallenge.length < 32) {
        sendJson(400, { error: 'invalid_request', error_description: 'OAuth 2.1 requires PKCE S256 code_challenge.' });
        return true;
      }

      if (!approve) {
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorize BaroCSS CAD Cloud</title></head>
<body style="font-family:system-ui,sans-serif;background:#111318;color:#f3f4f6;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0">
<form method="POST" action="/oauth/authorize" style="background:#1b1f27;border:1px solid #2e3440;border-radius:12px;padding:24px;max-width:420px;width:100%">
<h2 style="margin:0 0 8px">Authorize ${client.client_name.replace(/</g, '&lt;')}</h2>
<p style="color:#9ca3af;font-size:14px">Allow remote MCP access to BaroCSS CAD Cloud with scopes: <code>${scopes.join(' ')}</code></p>
<input type="hidden" name="client_id" value="${clientId}">
<input type="hidden" name="redirect_uri" value="${redirectUri}">
<input type="hidden" name="response_type" value="code">
<input type="hidden" name="code_challenge" value="${codeChallenge}">
<input type="hidden" name="code_challenge_method" value="S256">
<input type="hidden" name="state" value="${state}">
<input type="hidden" name="scope" value="${scopes.join(' ')}">
<input type="hidden" name="approve" value="1">
<button type="submit" style="width:100%;padding:10px 14px;border-radius:8px;border:none;background:#f59e0b;color:#111;font-weight:700;cursor:pointer">Approve Access</button>
</form></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return true;
      }

      const code = `bcad_code_${randomBytes(18).toString('hex')}`;
      this.codes.set(code, {
        code,
        clientId,
        redirectUri,
        codeChallenge,
        scope: scopes.join(' '),
        subject: params.get('subject')?.trim() || 'engineer@barocss.dev',
        expiresAt: Date.now() + 5 * 60 * 1000,
      });

      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    // 5. OAuth 2.1 Token Endpoint (verifies PKCE S256 verifier)
    if (pathname === '/oauth/token' && method === 'POST') {
      const raw = await readBodyText(req);
      const ct = (req.headers['content-type'] ?? '').toLowerCase();
      let fields: Record<string, string> = {};
      if (ct.includes('application/json')) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') fields[k] = v;
          }
        } catch {
          sendJson(400, { error: 'invalid_request', error_description: 'Malformed JSON body.' });
          return true;
        }
      } else {
        const sp = new URLSearchParams(raw);
        for (const [k, v] of sp.entries()) fields[k] = v;
      }

      if (fields.grant_type !== 'authorization_code') {
        sendJson(400, { error: 'unsupported_grant_type', error_description: 'Only authorization_code is supported.' });
        return true;
      }
      const codeRecord = this.codes.get(fields.code ?? '');
      if (!codeRecord || codeRecord.expiresAt < Date.now()) {
        this.codes.delete(fields.code ?? '');
        sendJson(400, { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' });
        return true;
      }
      // Single-use authorization code
      this.codes.delete(codeRecord.code);

      if (fields.client_id !== codeRecord.clientId || fields.redirect_uri !== codeRecord.redirectUri) {
        sendJson(400, { error: 'invalid_grant', error_description: 'client_id or redirect_uri mismatch.' });
        return true;
      }
      const verifier = fields.code_verifier ?? '';
      if (!verifier || !safeEqualString(computePkceS256Challenge(verifier), codeRecord.codeChallenge)) {
        sendJson(400, { error: 'invalid_grant', error_description: 'PKCE S256 code_verifier verification failed.' });
        return true;
      }

      const issued = this.issueAccessToken({
        sub: codeRecord.subject,
        clientId: codeRecord.clientId,
        scopes: normalizeScopes(codeRecord.scope),
      });
      sendJson(200, issued);
      return true;
    }

    return false;
  }
}

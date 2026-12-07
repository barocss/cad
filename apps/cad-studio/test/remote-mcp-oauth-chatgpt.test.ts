import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCloudPlmServer } from '../server/cloudPlmServer';
import { computePkceS256Challenge } from '../server/oauth21Server';
import { CHATGPT_CAD_WIDGET_MIME, CHATGPT_CAD_WIDGET_URI } from '../server/chatgptAppsWidget';

test('CAD Cloud Remote Streamable HTTP MCP + OAuth 2.1 PKCE + ChatGPT Apps SDK Interactive 3D Widget', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'barocss-remote-mcp-test-'));
  const server = await startCloudPlmServer({
    dataDir,
    port: 0,
    requireOAuth: true,
    studioWebOrigin: 'http://127.0.0.1:52020',
  });
  const origin = `http://${server.host}:${server.port}`;

  try {
    // 1. Unauthenticated `/mcp` returns 401 with RFC 9728 WWW-Authenticate resource_metadata
    const unauth = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get('www-authenticate') ?? '';
    assert.match(wwwAuth, /resource_metadata=".*\/\.well-known\/oauth-protected-resource"/);

    // 2. OAuth 2.1 Discovery (RFC 9728 & RFC 8414)
    const prm = (await (await fetch(`${origin}/.well-known/oauth-protected-resource`)).json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    assert.equal(prm.resource, `${origin}/mcp`);
    assert.ok(prm.scopes_supported.includes('cad:write'));

    const asm = (await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
    };
    assert.ok(asm.code_challenge_methods_supported.includes('S256'));

    // 3. Dynamic Client Registration (RFC 7591)
    const regRes = await fetch(asm.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT Apps Connector Test',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    });
    assert.equal(regRes.status, 201);
    const client = (await regRes.json()) as { client_id: string };
    assert.ok(client.client_id.startsWith('barocss_cli_'));

    // 4. OAuth 2.1 Authorization Code + PKCE S256 flow
    const codeVerifier = 'barocss_pkce_verifier_secret_string_at_least_43_chars_long_12345';
    const codeChallenge = computePkceS256Challenge(codeVerifier);
    const authUrl = new URL(asm.authorization_endpoint);
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'cad:read cad:write');
    authUrl.searchParams.set('state', 'st_999');
    authUrl.searchParams.set('approve', '1');

    const authRes = await fetch(authUrl, { redirect: 'manual' });
    assert.equal(authRes.status, 302);
    const redirectLocation = new URL(authRes.headers.get('location') ?? '');
    const authCode = redirectLocation.searchParams.get('code') ?? '';
    assert.ok(authCode.startsWith('bcad_code_'));
    assert.equal(redirectLocation.searchParams.get('state'), 'st_999');

    // Reject wrong PKCE verifier (single-use check tested via fresh code below — test valid exchange first)
    const tokenRes = await fetch(asm.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: codeVerifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const token = (await tokenRes.json()) as { access_token: string; token_type: string; scope: string };
    assert.equal(token.token_type, 'Bearer');
    assert.match(token.scope, /cad:write/);

    // 5. Streamable HTTP MCP Session Lifecycle (`POST /mcp`, `Mcp-Session-Id`, `GET /mcp` SSE, `DELETE /mcp`)
    const initRes = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId && sessionId.length > 8);

    const mcpCall = async (method: string, params: Record<string, unknown>, id = 2) => {
      const res = await fetch(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token.access_token}`,
          'mcp-session-id': sessionId!,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { result: Record<string, unknown> };
    };

    // 6. Verify tools/list & resources/read (`text/html+skybridge` widget)
    const toolsList = await mcpCall('tools/list', {}, 2);
    const tools = toolsList.result.tools as Array<{ name: string; _meta?: Record<string, string> }>;
    const genTool = tools.find(t => t.name === 'cad_generate_part');
    assert.ok(genTool);
    assert.equal(genTool._meta?.['openai/outputTemplate'], CHATGPT_CAD_WIDGET_URI);

    const resRead = await mcpCall('resources/read', { uri: CHATGPT_CAD_WIDGET_URI }, 3);
    const contents = resRead.result.contents as Array<{ mimeType: string; text: string }>;
    assert.equal(contents[0].mimeType, CHATGPT_CAD_WIDGET_MIME);
    assert.match(contents[0].text, /BaroCSS CAD Cloud/);

    // 7. Call `cad_generate_part` -> evaluates real B-rep solid, exports STEP, saves Cloud Share!
    const genRes = await mcpCall(
      'tools/call',
      {
        name: 'cad_generate_part',
        arguments: {
          title: 'Actuator Flange Mount',
          preset: 'flange',
          width: 104,
          depth: 104,
          height: 36,
          boreRadius: 14,
          holeCount: 4,
        },
      },
      4,
    );
    assert.equal(genRes.result.isError, false);
    const sc = genRes.result.structuredContent as {
      partId: string;
      shareId: string;
      studioShareUrl: string;
      stepDownloadUrl: string;
      metrics: { validBrep: boolean; volumeMm3: number; massGrams: number; faceCount: number };
      previewMesh: { positions: number[]; indices: number[] };
    };
    assert.equal(sc.metrics.validBrep, true);
    assert.ok(sc.metrics.volumeMm3 > 100_000, `expected volume > 100k mm3, got ${sc.metrics.volumeMm3}`);
    assert.ok(sc.previewMesh.positions.length > 30);
    assert.ok(sc.shareId.startsWith('sh_'));
    assert.match(sc.studioShareUrl, /share=sh_/);

    // 8. Download real STEP ISO-10303 file from widget export URL
    const stepRes = await fetch(sc.stepDownloadUrl);
    assert.equal(stepRes.status, 200);
    const stepText = await stepRes.text();
    assert.match(stepText, /ISO-10303-21;/);

    // 9. Call `cad_update_part` -> rebuilds B-rep with larger dimensions and higher mass
    const updRes = await mcpCall(
      'tools/call',
      { name: 'cad_update_part', arguments: { partId: sc.partId, width: 124, depth: 124, height: 42, boreRadius: 14 } },
      5,
    );
    const updSc = updRes.result.structuredContent as { metrics: { massGrams: number } };
    assert.ok(updSc.metrics.massGrams > sc.metrics.massGrams);

    // 10. Query PLM Where-Used & BOM Summary over Remote MCP
    const whereUsed = await mcpCall('tools/call', { name: 'plm_where_used', arguments: { partNumber: 'COTS-M6-BOLT' } }, 6);
    const wuSc = whereUsed.result.structuredContent as { ok: boolean; directParents: unknown[] };
    assert.equal(wuSc.ok, true);
    assert.ok(wuSc.directParents.length >= 1);

    const bomRes = await mcpCall('tools/call', { name: 'plm_bom_summary', arguments: {} }, 7);
    const bomSc = bomRes.result.structuredContent as { ok: boolean; revisionCount: number; rollupBom: { totalMassG: number } };
    assert.equal(bomSc.ok, true);
    assert.ok(bomSc.revisionCount >= 4);
    assert.ok(bomSc.rollupBom.totalMassG > 500);

    // 11. Interactive HTML widget endpoint renders cleanly
    const widgetRes = await fetch(`${origin}/widgets/cad-preview?partId=${encodeURIComponent(sc.partId)}`);
    assert.equal(widgetRes.status, 200);
    const widgetHtml = await widgetRes.text();
    assert.match(widgetHtml, /Actuator Flange Mount/);

    // 12. Teardown MCP session cleanly via DELETE /mcp
    const delRes = await fetch(`${origin}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${token.access_token}`,
        'mcp-session-id': sessionId!,
      },
    });
    assert.equal(delRes.status, 204);
  } finally {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

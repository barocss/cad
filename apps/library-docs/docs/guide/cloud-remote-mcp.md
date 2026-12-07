---
title: CAD Cloud, Remote MCP & ChatGPT Apps SDK
description: Complete architecture and deployment guide for BaroCSS CAD Cloud — Remote Streamable HTTP MCP (/mcp), OAuth 2.1 PKCE with Dynamic Client Registration, the interactive ChatGPT Apps SDK 3D widget (text/html+skybridge), live collaboration, PLM Vault, and Docker self-hosting.
---

# CAD Cloud, Remote MCP & ChatGPT Apps SDK

Deploy BaroCSS CAD Cloud to expose parametric B-rep generation, ISO 10303 STEP exports, real-time multi-user collaboration, and persistent PLM/BOM queries over **Remote Streamable HTTP MCP (`/mcp`)** with **OAuth 2.1 PKCE** — complete with an interactive **ChatGPT Apps SDK 3D preview widget (`text/html+skybridge`)** and one-click **"Open in BaroCSS CAD Studio →"** Cloud Share handoff.

![Interactive ChatGPT Apps SDK 3D CAD preview widget showing watertight shaded Actuator Flange Mount, live parameter sliders, Remote MCP rebuild status, STEP download, and Open in BaroCSS CAD Studio button](/shots/guide/cloud-chatgpt-widget.jpg)

## Architecture Overview

A single zero-dependency Node 22 server (`apps/cad-studio/server/cloudPlmServer.ts`) unifies four production surfaces:

```text
ChatGPT Apps / Claude Remote Connectors / Cursor Remote / Web Studio
  │
  ├── OAuth 2.1 PKCE (S256) + Dynamic Client Registration
  │     GET  /.well-known/oauth-protected-resource      (RFC 9728)
  │     GET  /.well-known/oauth-authorization-server    (RFC 8414)
  │     POST /oauth/register                            (RFC 7591)
  │     GET|POST /oauth/authorize                       (PKCE S256)
  │     POST /oauth/token                               (HS256 Bearer JWT)
  │
  ├── Remote Streamable HTTP MCP (Protocol 2025-03-26)
  │     POST   /mcp  (JSON-RPC 2.0 + Mcp-Session-Id)
  │     GET    /mcp  (SSE server-to-client notifications)
  │     DELETE /mcp  (session teardown -> 204)
  │
  ├── ChatGPT Apps SDK Interactive 3D Widget
  │     MCP Resource: ui://widget/barocss-cad-preview.html  (text/html+skybridge)
  │     HTTP Preview: GET /widgets/cad-preview?partId=...
  │     STEP Export:  GET /widgets/cad-preview/:partId/export.step
  │
  └── Cloud Vault, Live Collab & Persistent PLM REST API
        /api/v1/projects/:id/files/*    (content-addressed SHA-256 blobs + ETag If-Match)
        /api/v1/shares/:shareId         (durable Studio Cloud Share links)
        /api/v1/libraries               (Team Standard-Parts Libraries)
        /api/v1/collab/rooms/:id/stream (SSE presence, HLC CRDT LWW ops, 3D review pins)
        /api/v1/plm/*                   (Revision lifecycle, ECO gates, O(1) Where-Used, MBOM CSV/JSON)
```

## 1. Starting CAD Cloud Locally or with Docker

### Quick Local Launch (Development)

```bash
# Starts on http://127.0.0.1:52022 (OAuth optional by default for rapid local testing)
pnpm --filter @barocss/cad-studio-app run cloud

# Enable strict OAuth 2.1 enforcement on /mcp
CAD_CLOUD_REQUIRE_OAUTH=1 pnpm --filter @barocss/cad-studio-app run cloud
```

Verify health:

```bash
curl -s http://127.0.0.1:52022/health | jq
```

```json
{
  "ok": true,
  "service": "barocss-cloud-plm",
  "version": 1,
  "uptimeMs": 412,
  "libraryCount": 1,
  "shareCount": 0,
  "activeCollabRooms": 0,
  "plmRevisionCount": 5,
  "remoteMcpEndpoint": "/mcp",
  "oauthDiscovery": "/.well-known/oauth-protected-resource",
  "chatgptWidgetPreview": "/widgets/cad-preview"
}
```

### Self-Hosted Production Deployment (Docker Compose)

The repository ships a ready-to-deploy `Dockerfile.cloud` and `docker-compose.cloud.yml` at the root:

```bash
# Build and start CAD Cloud + Remote MCP + persistent Docker volume
CAD_CLOUD_PORT=52022 \
CAD_CLOUD_REQUIRE_OAUTH=1 \
docker compose -f docker-compose.cloud.yml up --build -d
```

### Environment Variables Reference

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `CAD_CLOUD_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Network interface to bind. |
| `CAD_CLOUD_PORT` | `52022` | HTTP port. |
| `CAD_CLOUD_DATA_DIR` | `.barocss-cloud-data` (`/data/barocss-cloud` in Docker) | Persistent disk volume for blobs, manifests, shares, collab rooms, and `plm-vault.json`. |
| `CAD_CLOUD_REQUIRE_OAUTH` | `0` (`1` in Docker) | When `1`, `/mcp` enforces OAuth 2.1 PKCE Bearer tokens and per-tool scopes (`cad:read`, `cad:write`, `plm:release`). |
| `CAD_CLOUD_TOKEN` | *(unset)* | Optional static Bearer token for `/api/v1/*` REST routes (supports `?token=` query param for browser `EventSource` SSE). |

::: tip Production HTTPS Requirement for ChatGPT & Claude Connectors
Both OpenAI ChatGPT Apps and Claude Remote Connectors require an **HTTPS** public origin for OAuth 2.1 redirects and `/mcp`. Place Caddy, Nginx, or Cloudflare Tunnel in front of port `52022` and forward `X-Forwarded-Proto: https` and `Host` headers — `OAuth21Server.resolveOrigin()` automatically emits `https://` URLs in `.well-known` discovery documents and widget links.
:::

#### Example Caddy Reverse Proxy (`Caddyfile`)

```txt
cad-cloud.example.com {
  reverse_proxy 127.0.0.1:52022 {
    flush_interval -1
  }
}
```

*(Setting `flush_interval -1` ensures SSE streams on `GET /mcp` and `/api/v1/collab/rooms/:id/stream` flush immediately with zero proxy buffering.)*

## 2. OAuth 2.1 PKCE + Dynamic Client Registration Flow

When `CAD_CLOUD_REQUIRE_OAUTH=1` is active, any unauthenticated request to `/mcp` returns `401 Unauthorized` with an **RFC 9728** `WWW-Authenticate` header so remote MCP clients auto-discover the OAuth endpoints:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://cad-cloud.example.com/.well-known/oauth-protected-resource", scope="cad:read cad:write"
```

### Scopes

| Scope | Granted Capabilities |
| :--- | :--- |
| `cad:read` | `cad_export_step`, `plm_where_used`, `plm_bom_summary`, `cloud_list_libraries`, MCP resource reads |
| `cad:write` | `cad_generate_part`, `cad_update_part` (creates/updates B-rep solids, STEP artifacts, and Cloud Shares) |
| `plm:release` | Reserved for PLM ECO release-gate approval workflows |

### End-to-End OAuth 2.1 Walkthrough (`curl`)

```bash
ORIGIN="http://127.0.0.1:52022"

# 1. Discover protected resource & authorization server metadata
curl -s "$ORIGIN/.well-known/oauth-protected-resource" | jq
curl -s "$ORIGIN/.well-known/oauth-authorization-server" | jq

# 2. Dynamically register an MCP client (RFC 7591)
CLIENT_ID=$(curl -s -X POST "$ORIGIN/oauth/register" \
  -H "Content-Type: application/json" \
  -d '{
    "client_name": "My CAD Remote Client",
    "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"]
  }' | jq -r '.client_id')

# 3. Generate PKCE S256 verifier & challenge
VERIFIER="barocss_pkce_verifier_secret_string_at_least_43_chars_long_12345"
CHALLENGE=$(node -e "const c=require('crypto');console.log(c.createHash('sha256').update('$VERIFIER').digest('base64url'))")

# 4. Authorize (browser opens consent screen; append &approve=1 in automated scripts)
CODE=$(curl -s -D - -o /dev/null \
  "$ORIGIN/oauth/authorize?client_id=$CLIENT_ID&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect&response_type=code&code_challenge=$CHALLENGE&code_challenge_method=S256&scope=cad%3Aread%20cad%3Awrite&state=xyz&approve=1" \
  | grep -i '^location:' | sed -E 's/.*code=([^&]+).*/\1/' | tr -d '\r')

# 5. Exchange single-use authorization code + PKCE verifier for Bearer token
TOKEN=$(curl -s -X POST "$ORIGIN/oauth/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=authorization_code&code=$CODE&client_id=$CLIENT_ID&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect&code_verifier=$VERIFIER" \
  | jq -r '.access_token')
```

## 3. Remote Streamable HTTP MCP (`/mcp`)

`RemoteMcpGateway` implements **MCP Streamable HTTP (`2025-03-26`)**:

- **`POST /mcp`**: Executes JSON-RPC 2.0 requests (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`). Calling `initialize` mints a session ID returned in the `Mcp-Session-Id` response header.
- **`GET /mcp`**: Opens a persistent `text/event-stream` SSE channel bound to `Mcp-Session-Id` for real-time `part-updated` push notifications.
- **`DELETE /mcp`**: Terminates the session and closes attached SSE streams (`204 No Content`).

### Remote MCP Tool Catalog

| Tool | Required Scope | Annotations | Behavior |
| :--- | :--- | :--- | :--- |
| `cad_generate_part` | `cad:write` | `readOnlyHint: false` | Evaluates a parametric B-rep solid (`flange` \| `bracket` \| `enclosure`) in `@barocss/cad-model`, computes exact volume/mass/bounds, exports STEP AP214, saves `.bcad` + `.step` into `PersistentCloudVault`, creates a Cloud Share link, and returns `_meta["openai/outputTemplate"] = "ui://widget/barocss-cad-preview.html"`. |
| `cad_update_part` | `cad:write` | `idempotentHint: true` | Updates `width`, `depth`, `height`, or `boreRadius` for `partId`, rebuilds the B-rep solid & STEP file, broadcasts SSE `part-updated`, and returns refreshed mesh + mass metrics. |
| `cad_export_step` | `cad:read` | `readOnlyHint: true` | Returns STEP AP214 byte size, SHA-256 digest, download URL, and ISO-10303-21 header preview. |
| `plm_where_used` | `cad:read` | `readOnlyHint: true` | O(1) parent-assembly impact lookup in `PersistentPlmVaultStore` (e.g. `COTS-M6-BOLT` -> `SUB-DRIVE-200`, `ASM-ROVER-100`). |
| `plm_bom_summary` | `cad:read` | `readOnlyHint: true` | Returns revision counts, released counts, ECO packages, and full rolled-up MBOM (`totalMassG`, `totalCostUsd`). |
| `cloud_list_libraries` | `cad:read` | `readOnlyHint: true` | Lists published Team Standard-Parts Libraries in `PersistentCloudVault`. |

### Calling Remote `/mcp` with `curl`

```bash
# 1. Initialize Streamable HTTP session and capture Mcp-Session-Id
SESSION_ID=$(curl -s -D - -X POST "$ORIGIN/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}' \
  | grep -i '^mcp-session-id:' | awk '{print $2}' | tr -d '\r')

# 2. Generate a parametric flanged housing
curl -s -X POST "$ORIGIN/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "cad_generate_part",
      "arguments": {
        "title": "Actuator Flange Mount",
        "preset": "flange",
        "width": 104,
        "depth": 104,
        "height": 38,
        "boreRadius": 14,
        "holeCount": 4
      }
    }
  }' | jq '.result.structuredContent | {partId, metrics, studioShareUrl, stepDownloadUrl}'

# 3. Query PLM Where-Used & BOM Rollup
curl -s -X POST "$ORIGIN/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"plm_where_used","arguments":{"partNumber":"COTS-M6-BOLT"}}}' | jq

# 4. Close session cleanly
curl -s -X DELETE "$ORIGIN/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Mcp-Session-Id: $SESSION_ID"
```

## 4. OpenAI ChatGPT Apps SDK Interactive 3D Widget (`text/html+skybridge`)

Legacy ChatGPT Plugins have been superseded by **ChatGPT Apps SDK** built on top of Remote MCP + sandboxed `text/html+skybridge` widgets.

### How BaroCSS CAD Integrates with ChatGPT Apps SDK

1. **Tool Metadata Binding**: Both `cad_generate_part` and `cad_update_part` declare:
   ```json
   "_meta": {
     "openai/outputTemplate": "ui://widget/barocss-cad-preview.html",
     "openai/toolInvocation/invoking": "Building parametric B-rep solid in BaroCSS CAD Cloud…",
     "openai/toolInvocation/invoked": "Parametric 3D CAD solid ready."
   }
   ```
2. **Widget Resource Delivery**: ChatGPT calls `resources/read` for `ui://widget/barocss-cad-preview.html` and receives the self-contained HTML5 widget with MIME type `text/html+skybridge`.
3. **Zero-Dependency 3D B-rep Canvas**: The widget renders the evaluated B-rep triangle mesh (`previewMesh.positions`, `previewMesh.indices`) with interactive drag-to-orbit, scroll-to-zoom, and `Iso` / `Top` / `Front` / `Right` camera presets — no external CDN scripts or heavy WebGL libraries required.
4. **Live Parameter Round-Trip**:
   - Inside ChatGPT, clicking **Apply Parameters via Remote MCP** calls `window.openai.callTool('cad_update_part', { partId, width, depth, height, boreRadius })` and updates the 3D solid + mass/volume cards in place.
   - Outside ChatGPT (when opened directly at `GET /widgets/cad-preview?partId=...`), the same button posts directly to `POST /mcp`.
5. **Studio & Manufacturing Handoff**:
   - **Open in BaroCSS CAD Studio →** opens the full 5-workspace CAD Studio pre-pointed at the persisted Cloud Share (`/?cloudServer=...&share=sh_...`).
   - **Download STEP (AP214)** streams the real `ISO-10303-21` B-rep solid from `/widgets/cad-preview/:partId/export.step`.

### Connecting to ChatGPT or Claude Remote Connectors

1. Deploy CAD Cloud behind HTTPS (for example `https://cad-cloud.example.com`).
2. In **ChatGPT** (Settings → Apps / Developer Mode → Add App) or **Claude** (Settings → Connectors → Add Custom Connector):
   - **MCP Server URL**: `https://cad-cloud.example.com/mcp`
   - **Authentication**: OAuth 2.1 (auto-discovered via `/.well-known/oauth-protected-resource`)
3. Approve the `cad:read cad:write` consent prompt.
4. Prompt naturally:
   - *"Design a 104 mm aluminum actuator flange mount with a 14 mm center bore and 4 mounting holes, then show me the 3D preview."*
   - *"Increase height to 46 mm and tell me the new Al-6061 mass."*
   - *"Check where `COTS-M6-BOLT` is used in our PLM vault and summarize the assembly BOM."*

## 5. Cloud Vault, Live Collaboration & PLM REST API

In addition to `/mcp`, the same server powers CAD Studio's **Versions** and **PLM Vault** panels:

| Surface | Key Endpoints | Highlights |
| :--- | :--- | :--- |
| **Cloud Project Store** | `GET/PUT/DELETE /api/v1/projects/:id/files/*` | Content-addressed SHA-256 blob storage, atomic manifest writes, optimistic ETag concurrency (`If-Match` / `If-None-Match` → `412`). |
| **Share Links & Team Libraries** | `POST /api/v1/projects/:id/shares`, `GET /api/v1/shares/:shareId`, `GET/POST /api/v1/libraries` | Durable read/edit links + publishable standard-parts catalogs. |
| **Live Multi-User Collab** | `GET /api/v1/collab/rooms/:id/stream`, `POST .../join`, `POST .../ops`, `POST .../pins` | Real-time SSE teammate presence, HLC LWW CRDT parameter sync, and durable face-anchored 3D review pins. |
| **Persistent PLM Vault** | `GET /api/v1/plm/vault`, `POST /api/v1/plm/revisions`, `POST .../approve`, `POST /api/v1/plm/eco`, `GET .../where-used`, `GET .../bom` | Immutable `RELEASED` `409` protection, ECO release gate `422` enforcement, O(1) Where-Used impact, and ERP BOM CSV/JSON exports. |

## Related Guides

- [Claude Code, Codex & Live Studio MCP](/guide/claude-codex-mcp)
- [Desktop App (Tauri v2) & Unified AI Model Router](/guide/desktop-app)
- [Embedding & Self-Hosting](/guide/embedding)
- [Projects and Versions in Studio](/studio/projects)

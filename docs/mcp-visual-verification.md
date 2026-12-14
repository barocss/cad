# MCP Visual Verification Loop & Headless Render Jobs (`#3605`)

BaroCSS CAD exposes a deterministic, GPU-free visual inspection and ray-picking loop over MCP (`--tools full`) so autonomous agents can **build → render → pick exact `TopoKey` faces → modify → re-verify** in CI, containers, or local workstations.

## Headless Renderer Fallback Characteristics

| Property | Value |
| --- | --- |
| Backend ID | `cpu-headless-svg-raster` |
| GPU Required | `false` (`fallbackActive: true` reported explicitly in every job receipt) |
| Determinism | Bit-exact across macOS & Linux CI runners |
| Resolution & Layout | `1000 × 1000` PNG, 2×2 orthographic + isometric 4-view sheet (`front`, `top`, `right`, `iso`) with Set-of-Mark face/edge labels and depth-buffered hidden-line removal |
| Typical Latency | `~15–80 ms` per part on CPU (no WebGPU / browser startup overhead) |
| Persistence | Job metadata (`<jobId>.json`) and PNG artifacts (`<jobId>.png`) are persisted atomically on disk and remain queryable by `jobId` across sessions |

> Browser CAD Studio uses the interactive WebGPU PBR renderer; headless CLI/MCP servers explicitly report `backend: "cpu-headless-svg-raster"` and `fallbackActive: true` so agents never confuse software inspection sheets with GPU PBR renders.

## End-to-End Agent Visual Verification Loop

### 1. Create or Modify a Parametric Part

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "feature_add",
    "arguments": {
      "features": [
        { "kind": "box", "width": 60, "depth": 40, "height": 20 },
        { "kind": "fillet", "parent": { "node": 1, "side": "solid" }, "edges": ["n1.side0|n1.side1"], "radius": 4 }
      ]
    }
  }
}
```

### 2. Start an Async Render Job (`render_job_start`)

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "render_job_start",
    "arguments": { "labels": "faces" }
  }
}
```

Returns `{ "ok": true, "jobId": "rj_...", "status": "queued", "backend": "cpu-headless-svg-raster", "fallbackActive": true }`.

### 3. Poll or Await Status (`render_job_status`)

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "render_job_status",
    "arguments": { "jobId": "rj_...", "waitMs": 5000 }
  }
}
```

### 4. Export PNG Artifact (`render_job_export`)

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "render_job_export",
    "arguments": { "jobId": "rj_...", "out": "./renders/part-v1.png" }
  }
}
```

When `out` is provided, PNG bytes are written atomically (`O_EXCL` temp rename inside the scoped workspace) and large inline base64 payloads are omitted by default (pass `"includeInline": true` to also receive base64 inline).

### 5. Ray-Pick Exact Face `TopoKey` (`view_pick`)

Cast either a preset camera ray (`view` + normalized `u, v ∈ [0, 1]`) or an explicit world-space ray (`origin`, `direction`):

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": {
    "name": "view_pick",
    "arguments": { "view": "top", "u": 0.5, "v": 0.5 }
  }
}
```

Returns:

```json
{
  "ok": true,
  "hit": true,
  "bodyIndex": 0,
  "bodyKey": "b2",
  "faceName": "n1.top",
  "nativeFaceName": "n1.top",
  "topoKey": "topokey:v2:b2:n1.top:plane:n(0,0,1)",
  "pointMm": [30, 20, 20],
  "normal": [0, 0, 1],
  "depthMm": 144.222051,
  "surfaceType": "plane"
}
```

### 6. Modify Using the Picked Face & Re-Verify

Pass `faceName` (`"n1.top"`) directly into `inverse_edit` (`+0` history nodes), `promote_entity`, `delete_face_heal`, or `run_command_script`, then start a new `render_job_start` to confirm the updated geometry visually.

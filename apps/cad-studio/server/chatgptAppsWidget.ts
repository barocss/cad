// OpenAI ChatGPT Apps SDK Interactive 3D CAD Widget (`text/html+skybridge`).
// Renders real parametric B-rep preview meshes in a lightweight zero-dependency 3D orbit/zoom canvas,
// exposes live parameter sliders wired to ChatGPT `window.openai.callTool` (or standalone Remote MCP),
// displays B-rep validity / mass / volume metrics, provides direct STEP download, and hands off seamlessly
// to the full BaroCSS CAD Studio web app via Cloud Share URL.

export const CHATGPT_CAD_WIDGET_URI = 'ui://widget/barocss-cad-preview.html';
export const CHATGPT_CAD_WIDGET_MIME = 'text/html+skybridge';

export interface WidgetCadPartPayload {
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
  metrics: {
    validBrep: boolean;
    volumeMm3: number;
    massGrams: number;
    boundsMm: [number, number, number];
    faceCount: number;
    edgeCount: number;
  };
  previewMesh: {
    /** Flat vertex positions `[x0, y0, z0, ...]` in mm, centered near origin. */
    positions: number[];
    /** Triangle index triples `[a, b, c, ...]`. */
    indices: number[];
  };
  shareId?: string;
  studioShareUrl?: string;
  stepDownloadUrl?: string;
  mcpEndpoint?: string;
}

function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

/** Builds the self-contained interactive 3D HTML5 widget (`text/html+skybridge`). */
export function buildChatGptCadWidgetHtml(initialData?: WidgetCadPartPayload | null): string {
  const seedJson = escapeJsonForHtmlScript(initialData ?? null);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<link rel="icon" href="data:," />
<title>BaroCSS CAD Interactive 3D Preview</title>
<style>
  :root {
    --bg: #12151c;
    --panel: #191e28;
    --border: #2a3140;
    --text: #f3f5f9;
    --muted: #93a0b4;
    --accent: #f5b938;
    --ok: #38d39f;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: var(--sans); }
  .shell {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(260px, 0.95fr);
    min-height: 440px;
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    background: var(--bg);
  }
  @media (max-width: 720px) {
    .shell { grid-template-columns: 1fr; }
  }
  .stage {
    position: relative;
    background: radial-gradient(circle at 50% 35%, #202736 0%, #12151c 75%);
    min-height: 360px;
    display: flex;
    flex-direction: column;
  }
  canvas { width: 100%; height: 100%; min-height: 360px; display: block; cursor: grab; }
  canvas:active { cursor: grabbing; }
  .stage-top {
    position: absolute; top: 12px; left: 12px; right: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    pointer-events: none;
  }
  .brand-pill {
    pointer-events: auto;
    display: inline-flex; align-items: center; gap: 8px;
    padding: 5px 10px; border-radius: 999px;
    background: rgba(20, 24, 33, 0.86); border: 1px solid var(--border);
    font-size: 12px; font-weight: 600;
  }
  .badge-ok {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 3px 8px; border-radius: 999px;
    background: rgba(56, 211, 159, 0.14); border: 1px solid rgba(56, 211, 159, 0.45);
    color: var(--ok); font-size: 11px; font-weight: 600; white-space: nowrap;
  }
  .stage-bottom {
    position: absolute; bottom: 12px; left: 12px; right: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    pointer-events: none;
  }
  .cam-bar {
    pointer-events: auto; display: inline-flex; gap: 4px;
    padding: 4px; border-radius: 8px;
    background: rgba(20, 24, 33, 0.88); border: 1px solid var(--border);
  }
  .cam-btn {
    border: 1px solid transparent; background: transparent; color: var(--muted);
    font-size: 11px; padding: 4px 8px; border-radius: 5px; cursor: pointer;
  }
  .cam-btn:hover, .cam-btn.active {
    background: rgba(245, 185, 56, 0.16); border-color: rgba(245, 185, 56, 0.55); color: var(--text);
  }
  .hud-hint {
    font-size: 11px; color: var(--muted); font-family: var(--mono);
    background: rgba(20, 24, 33, 0.82); padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border);
  }
  .side {
    background: var(--panel); border-left: 1px solid var(--border);
    padding: 16px; display: flex; flex-direction: column; gap: 14px;
  }
  .title { font-size: 15px; font-weight: 700; margin: 0; }
  .subtitle { font-size: 12px; color: var(--muted); margin: 3px 0 0; }
  .metrics {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
  }
  .metric-card {
    background: #131720; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px;
  }
  .metric-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .metric-val { font-size: 13px; font-weight: 700; font-family: var(--mono); margin-top: 3px; }
  .sliders { display: flex; flex-direction: column; gap: 10px; }
  .slider-row { display: flex; flex-direction: column; gap: 4px; }
  .slider-head { display: flex; justify-content: space-between; font-size: 12px; }
  .slider-head code { font-family: var(--mono); color: var(--accent); }
  input[type="range"] { width: 100%; accent-color: var(--accent); cursor: pointer; }
  .actions { display: flex; flex-direction: column; gap: 8px; margin-top: auto; }
  .btn-primary, .btn-secondary {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    padding: 9px 12px; border-radius: 8px; font-size: 12.5px; font-weight: 600;
    text-decoration: none; cursor: pointer; border: 1px solid transparent;
  }
  .btn-primary { background: var(--accent); color: #111318; }
  .btn-primary:hover { filter: brightness(1.06); }
  .btn-secondary { background: #131720; border-color: var(--border); color: var(--text); }
  .btn-secondary:hover { border-color: var(--accent); }
  .status-line { font-size: 11px; color: var(--muted); min-height: 16px; }
</style>
</head>
<body>
<div class="shell">
  <div class="stage">
    <div class="stage-top">
      <div class="brand-pill">
        <span>BaroCSS CAD Cloud</span>
        <span class="badge-ok" id="brep-badge">Valid B-rep</span>
      </div>
    </div>
    <canvas id="cad-canvas" aria-label="Interactive 3D CAD preview"></canvas>
    <div class="stage-bottom">
      <div class="cam-bar" role="group" aria-label="Camera views">
        <button type="button" class="cam-btn active" data-view="iso">Iso</button>
        <button type="button" class="cam-btn" data-view="top">Top</button>
        <button type="button" class="cam-btn" data-view="front">Front</button>
        <button type="button" class="cam-btn" data-view="right">Right</button>
      </div>
      <div class="hud-hint" id="hud-dims">Drag to orbit · Scroll to zoom</div>
    </div>
  </div>

  <div class="side">
    <div>
      <h1 class="title" id="part-title">Parametric CAD Part</h1>
      <p class="subtitle" id="part-subtitle">Al-6061 · Remote MCP B-rep Solid</p>
    </div>

    <div class="metrics">
      <div class="metric-card">
        <div class="metric-label">Bounds (mm)</div>
        <div class="metric-val" id="m-bounds">—</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">Mass (Al-6061)</div>
        <div class="metric-val" id="m-mass">—</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">Volume</div>
        <div class="metric-val" id="m-vol">—</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">Topology</div>
        <div class="metric-val" id="m-topo">—</div>
      </div>
    </div>

    <div class="sliders">
      <div class="slider-row">
        <div class="slider-head"><label for="s-width">Width (mm)</label><code id="v-width">96</code></div>
        <input id="s-width" type="range" min="40" max="180" step="2" value="96" />
      </div>
      <div class="slider-row">
        <div class="slider-head"><label for="s-depth">Depth (mm)</label><code id="v-depth">68</code></div>
        <input id="s-depth" type="range" min="40" max="180" step="2" value="68" />
      </div>
      <div class="slider-row">
        <div class="slider-head"><label for="s-height">Height (mm)</label><code id="v-height">24</code></div>
        <input id="s-height" type="range" min="8" max="90" step="2" value="24" />
      </div>
      <div class="slider-row">
        <div class="slider-head"><label for="s-bore">Center Bore Radius (mm)</label><code id="v-bore">12</code></div>
        <input id="s-bore" type="range" min="4" max="32" step="1" value="12" />
      </div>
    </div>

    <div class="status-line" id="sync-status">Ready · Interactive 3D B-rep preview</div>

    <div class="actions">
      <a class="btn-primary" id="open-studio-btn" href="#" target="_blank" rel="noopener noreferrer">Open in BaroCSS CAD Studio →</a>
      <button type="button" class="btn-secondary" id="apply-mcp-btn">Apply Parameters via Remote MCP</button>
      <a class="btn-secondary" id="download-step-btn" href="#" download="part.step">Download STEP (AP214)</a>
    </div>
  </div>
</div>

<script>
(() => {
  const INITIAL_SEED = ${seedJson};
  const openaiHost = window.openai || null;
  let state = (openaiHost && openaiHost.toolOutput) || INITIAL_SEED || {
    partId: 'demo-flange',
    title: 'Parametric Motor Mount',
    preset: 'flange',
    material: 'Al-6061',
    parameters: { width: 96, depth: 68, height: 24, boreRadius: 12, holeCount: 4 },
    metrics: { validBrep: true, volumeMm3: 118420, massGrams: 319.7, boundsMm: [96, 68, 24], faceCount: 14, edgeCount: 28 },
    previewMesh: { positions: [], indices: [] },
    studioShareUrl: '/?cloudShare=demo',
    stepDownloadUrl: '#',
    mcpEndpoint: '/mcp'
  };

  function generateFallbackBoxMesh(w, d, h) {
    const hw = w / 2, hd = d / 2, hh = h / 2;
    const p = [
      -hw,-hd,-hh,  hw,-hd,-hh,  hw, hd,-hh, -hw, hd,-hh,
      -hw,-hd, hh,  hw,-hd, hh,  hw, hd, hh, -hw, hd, hh
    ];
    const idx = [
      0,2,1, 0,3,2,  4,5,6, 4,6,7,
      0,1,5, 0,5,4,  2,3,7, 2,7,6,
      1,2,6, 1,6,5,  3,0,4, 3,4,7
    ];
    return { positions: p, indices: idx };
  }

  const canvas = document.getElementById('cad-canvas');
  const ctx = canvas.getContext('2d');
  let yaw = 0.68, pitch = 0.56, zoom = 1.0;
  let dragging = false, lastX = 0, lastY = 0;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(320, Math.round(rect.width * dpr));
    canvas.height = Math.max(300, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    render();
  }

  function render() {
    const rect = canvas.getBoundingClientRect();
    const cw = rect.width || 640, ch = rect.height || 400;
    ctx.clearRect(0, 0, cw, ch);

    // Subtle CAD grid
    ctx.strokeStyle = 'rgba(147, 160, 180, 0.08)';
    ctx.lineWidth = 1;
    const step = 32;
    for (let x = 0; x < cw; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke(); }
    for (let y = 0; y < ch; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke(); }

    const mesh = (state.previewMesh && state.previewMesh.positions && state.previewMesh.positions.length >= 9)
      ? state.previewMesh
      : generateFallbackBoxMesh(state.parameters.width, state.parameters.depth, state.parameters.height);

    const pos = mesh.positions;
    const indices = mesh.indices;
    const nVerts = Math.floor(pos.length / 3);
    if (!nVerts || !indices.length) return;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1);
    const scale = (Math.min(cw, ch) * 0.56 * zoom) / span;

    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);

    const proj = new Float64Array(nVerts * 3);
    for (let i = 0; i < nVerts; i++) {
      const x = pos[i * 3] - cx;
      const y = pos[i * 3 + 1] - cy;
      const z = pos[i * 3 + 2] - cz;
      // Rotate around Z (yaw), then tilt X (pitch)
      const rx = x * cyaw - y * syaw;
      const ry = x * syaw + y * cyaw;
      const rz = z;
      const tx = rx;
      const ty = ry * sp - rz * cp;
      const tz = ry * cp + rz * sp;
      const persp = 1 / (1 - tz / (span * 4.5));
      proj[i * 3] = cw / 2 + tx * scale * persp;
      proj[i * 3 + 1] = ch / 2 + ty * scale * persp;
      proj[i * 3 + 2] = tz;
    }

    const tris = [];
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const cxp = pos[c * 3], cyp = pos[c * 3 + 1], czp = pos[c * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cxp - ax, vy = cyp - ay, vz = czp - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const light = Math.max(0.24, Math.min(1.0, (nx / nl) * 0.35 + (ny / nl) * -0.25 + (nz / nl) * 0.72 + 0.38));
      const depthZ = (proj[a * 3 + 2] + proj[b * 3 + 2] + proj[c * 3 + 2]) / 3;
      tris.push({ a, b, c, depthZ, light });
    }
    tris.sort((p1, p2) => p1.depthZ - p2.depthZ);

    for (const tri of tris) {
      const shade = Math.round(132 + tri.light * 98);
      const fill = 'rgb(' + Math.round(shade * 0.88) + ',' + Math.round(shade * 0.92) + ',' + shade + ')';
      ctx.beginPath();
      ctx.moveTo(proj[tri.a * 3], proj[tri.a * 3 + 1]);
      ctx.lineTo(proj[tri.b * 3], proj[tri.b * 3 + 1]);
      ctx.lineTo(proj[tri.c * 3], proj[tri.c * 3 + 1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = fill;
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }
  }

  function syncUi() {
    document.getElementById('part-title').textContent = state.title || 'Parametric CAD Part';
    document.getElementById('part-subtitle').textContent = (state.material || 'Al-6061') + ' · Remote MCP B-rep Solid';
    document.getElementById('brep-badge').textContent = state.metrics.validBrep ? 'Valid B-rep' : 'Check Needed';
    const b = state.metrics.boundsMm || [0, 0, 0];
    document.getElementById('m-bounds').textContent = b.map(n => Math.round(n)).join(' × ');
    document.getElementById('m-mass').textContent = Number(state.metrics.massGrams || 0).toFixed(1) + ' g';
    document.getElementById('m-vol').textContent = Math.round(state.metrics.volumeMm3 || 0).toLocaleString() + ' mm³';
    document.getElementById('m-topo').textContent = (state.metrics.faceCount || 0) + 'F · ' + (state.metrics.edgeCount || 0) + 'E';

    document.getElementById('s-width').value = String(state.parameters.width);
    document.getElementById('v-width').textContent = String(state.parameters.width);
    document.getElementById('s-depth').value = String(state.parameters.depth);
    document.getElementById('v-depth').textContent = String(state.parameters.depth);
    document.getElementById('s-height').value = String(state.parameters.height);
    document.getElementById('v-height').textContent = String(state.parameters.height);
    document.getElementById('s-bore').value = String(state.parameters.boreRadius);
    document.getElementById('v-bore').textContent = String(state.parameters.boreRadius);

    const openBtn = document.getElementById('open-studio-btn');
    openBtn.href = state.studioShareUrl || '#';
    const stepBtn = document.getElementById('download-step-btn');
    stepBtn.href = state.stepDownloadUrl || '#';
    render();
  }

  async function applyParamsViaMcp() {
    const status = document.getElementById('sync-status');
    const args = {
      partId: state.partId,
      width: Number(document.getElementById('s-width').value),
      depth: Number(document.getElementById('s-depth').value),
      height: Number(document.getElementById('s-height').value),
      boreRadius: Number(document.getElementById('s-bore').value),
    };
    status.textContent = 'Updating B-rep via Remote MCP…';
    try {
      if (openaiHost && typeof openaiHost.callTool === 'function') {
        const res = await openaiHost.callTool('cad_update_part', args);
        if (res && res.structuredContent) {
          state = { ...state, ...res.structuredContent };
          syncUi();
          status.textContent = 'Updated via ChatGPT Apps SDK MCP';
          return;
        }
      }
      const mcpUrl = state.mcpEndpoint || '/mcp';
      const resp = await fetch(mcpUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: 'cad_update_part', arguments: args },
        }),
      });
      const json = await resp.json();
      const sc = json && json.result && json.result.structuredContent;
      if (sc && sc.partId) {
        state = { ...state, ...sc };
        syncUi();
        status.textContent = 'Rebuilt B-rep via Remote MCP (' + sc.metrics.massGrams.toFixed(1) + ' g)';
      } else {
        status.textContent = 'MCP update returned unexpected response.';
      }
    } catch (err) {
      status.textContent = 'MCP update error: ' + (err && err.message ? err.message : String(err));
    }
  }

  for (const [sliderId, labelId, key] of [
    ['s-width', 'v-width', 'width'],
    ['s-depth', 'v-depth', 'depth'],
    ['s-height', 'v-height', 'height'],
    ['s-bore', 'v-bore', 'boreRadius'],
  ]) {
    document.getElementById(sliderId).addEventListener('input', e => {
      const val = Number(e.target.value);
      document.getElementById(labelId).textContent = String(val);
      state.parameters[key] = val;
    });
  }

  document.getElementById('apply-mcp-btn').addEventListener('click', () => { void applyParamsViaMcp(); });

  document.querySelectorAll('.cam-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cam-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const v = btn.dataset.view;
      if (v === 'iso') { yaw = 0.68; pitch = 0.56; }
      else if (v === 'top') { yaw = 0; pitch = 0.01; }
      else if (v === 'front') { yaw = 0; pitch = Math.PI / 2; }
      else if (v === 'right') { yaw = Math.PI / 2; pitch = Math.PI / 2; }
      render();
    });
  });

  canvas.addEventListener('pointerdown', e => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', e => {
    if (!dragging) return;
    yaw += (e.clientX - lastX) * 0.01;
    pitch = Math.max(0.05, Math.min(Math.PI - 0.05, pitch + (e.clientY - lastY) * 0.01));
    lastX = e.clientX; lastY = e.clientY;
    render();
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    zoom = Math.max(0.45, Math.min(2.4, zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
    render();
  }, { passive: false });

  window.addEventListener('resize', resize);
  syncUi();
  resize();
})();
</script>
</body>
</html>`;
}

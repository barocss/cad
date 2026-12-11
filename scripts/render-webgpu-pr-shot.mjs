#!/usr/bin/env node
/**
 * Real 3D WebGPU PBR + B-Rep Edge PR Screenshot Harness for `barocss/cad`.
 *
 * Renders any `.step`/`.stp` solid or multi-body `.json` scene (`{ bodies: [...] }`)
 * using `@barocss/gpu/viewer` on real Chromium hardware WebGPU (Apple Metal / Vulkan / D3D12)
 * with studio cyclorama IBL, PBR shading, crisp B-Rep feature edges, and GPU silhouette contours.
 *
 * Usage:
 *   node scripts/render-webgpu-pr-shot.mjs --input /tmp/part.step --out /tmp/shot.png \
 *     [--width 1280] [--height 900] [--yaw 38] [--pitch 28] [--edges] [--no-edges] \
 *     [--background "#f1f5f9"] [--title "Caption"]
 *
 * Scene JSON format (for multi-part colored assemblies):
 *   {
 *     "bodies": [
 *       { "id": "base", "step": "...STEP text...", "color": "#cbd5e1", "metallic": 0.35, "roughness": 0.35 },
 *       { "id": "pin",  "brep": { ...BrepJSON... }, "color": "#d97706", "metallic": 0.7,  "roughness": 0.25 }
 *     ]
 *   }
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

const DEFAULT_PALETTE = Object.freeze([
  '#94a3b8', // anodized aluminum
  '#3b82f6', // cobalt blue
  '#0ea5e9', // steel cyan
  '#f59e0b', // brass / amber
  '#10b981', // emerald anodized
  '#8b5cf6', // violet
  '#ec4899', // crimson
  '#64748b', // titanium gray
]);

function parseArgs(argv) {
  const args = {
    input: '',
    out: '',
    width: 1280,
    height: 900,
    yaw: 38,
    pitch: 28,
    edges: true,
    allBrepEdges: false,
    creaseDeg: 22,
    contours: true,
    grid: true,
    segments: 20,
    background: '#f1f5f9',
    title: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--input' || token === '-i') args.input = argv[++i] ?? '';
    else if (token === '--out' || token === '-o') args.out = argv[++i] ?? '';
    else if (token === '--width') args.width = Number(argv[++i]);
    else if (token === '--height') args.height = Number(argv[++i]);
    else if (token === '--yaw') args.yaw = Number(argv[++i]);
    else if (token === '--pitch') args.pitch = Number(argv[++i]);
    else if (token === '--segments') args.segments = Number(argv[++i]);
    else if (token === '--background') args.background = argv[++i] ?? args.background;
    else if (token === '--title') args.title = argv[++i] ?? '';
    else if (token === '--edges') args.edges = true;
    else if (token === '--no-edges') args.edges = false;
    else if (token === '--all-edges') args.allBrepEdges = true;
    else if (token === '--crease-deg') args.creaseDeg = Number(argv[++i]);
    else if (token === '--contours') args.contours = true;
    else if (token === '--no-contours') args.contours = false;
    else if (token === '--grid') args.grid = true;
    else if (token === '--no-grid') args.grid = false;
    else if (token === '--help' || token === '-h') {
      console.log('Usage: node scripts/render-webgpu-pr-shot.mjs --input <file.step|scene.json> --out <shot.png> [--width 1280] [--height 900] [--yaw 38] [--pitch 28] [--no-edges] [--title "..."]');
      process.exit(0);
    }
  }
  if (!args.input || !args.out) {
    console.error('Error: --input <file.step|scene.json> and --out <shot.png> are required.');
    process.exit(2);
  }
  return args;
}

function findChromeBinary() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const cacheDir = join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(cacheDir)) {
    const entries = readdirSync(cacheDir)
      .filter(name => name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      for (const rel of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-linux/chrome',
      ]) {
        const candidate = join(cacheDir, entry, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const sys of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]) {
    if (existsSync(sys)) return sys;
  }
  throw new Error('Could not find Chrome/Chromium binary. Set CHROME=/path/to/chrome.');
}

function loadPlaywrightChromium() {
  const pwCandidates = [
    process.env.PW_DIR,
    REPO_ROOT,
    '/Users/user/github/barocss/office',
    '/Users/user/github/barocss/cad-studio',
  ].filter(Boolean);
  for (const dir of pwCandidates) {
    const pkgJson = join(dir, 'package.json');
    if (!existsSync(pkgJson)) continue;
    try {
      const req = createRequire(pkgJson);
      const pw = req('playwright');
      if (pw?.chromium) return pw.chromium;
    } catch {
      // Try next candidate directory.
    }
  }
  throw new Error('Could not resolve "playwright". Set PW_DIR=/path/to/project-with-playwright.');
}

async function loadCadModule() {
  const distPath = join(REPO_ROOT, 'packages/barocss-cad/dist/index.js');
  if (existsSync(distPath)) {
    return import(distPath);
  }
  const bundled = await build({
    entryPoints: [join(REPO_ROOT, 'packages/barocss-cad/src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    target: 'node22',
  });
  const code = bundled.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function extractSharpMeshEdges(positions, indices, creaseDeg) {
  const cosLimit = Math.cos((creaseDeg * Math.PI) / 180);
  const quant = v => Math.round(v * 1e4);
  const vKey = idx => `${quant(positions[3 * idx])},${quant(positions[3 * idx + 1])},${quant(positions[3 * idx + 2])}`;
  const edgeMap = new Map();
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[3 * t];
    const i1 = indices[3 * t + 1];
    const i2 = indices[3 * t + 2];
    const ax = positions[3 * i1] - positions[3 * i0];
    const ay = positions[3 * i1 + 1] - positions[3 * i0 + 1];
    const az = positions[3 * i1 + 2] - positions[3 * i0 + 2];
    const bx = positions[3 * i2] - positions[3 * i0];
    const by = positions[3 * i2 + 1] - positions[3 * i0 + 1];
    const bz = positions[3 * i2 + 2] - positions[3 * i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-12)) continue;
    const n = [nx / nLen, ny / nLen, nz / nLen];
    const triEdges = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [u, v] of triEdges) {
      const ku = vKey(u);
      const kv = vKey(v);
      const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, { u, v, n, sharp: false, count: 1 });
      } else {
        existing.count++;
        const d = existing.n[0] * n[0] + existing.n[1] * n[1] + existing.n[2] * n[2];
        if (d < cosLimit) existing.sharp = true;
      }
    }
  }
  const segs = [];
  for (const e of edgeMap.values()) {
    if (e.sharp || e.count === 1) {
      segs.push(
        positions[3 * e.u], positions[3 * e.u + 1], positions[3 * e.u + 2],
        positions[3 * e.v], positions[3 * e.v + 1], positions[3 * e.v + 2],
      );
    }
  }
  return segs;
}

function brepToRenderBody(cad, brep, id, style, segmentsPerQuarter, allBrepEdges, creaseDeg) {
  const mesh = cad.tessellateBrep(brep, { segmentsPerQuarter });
  let edgeSegments = [];
  if (allBrepEdges) {
    for (const edge of mesh.edges ?? []) {
      const pts = edge.points;
      if (!pts || pts.length < 6) continue;
      for (let i = 0; i + 5 < pts.length; i += 3) {
        edgeSegments.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
      }
    }
  } else {
    edgeSegments = extractSharpMeshEdges(mesh.positions, mesh.indices, creaseDeg);
  }
  return {
    id,
    positions: Array.from(mesh.positions),
    normals: Array.from(mesh.normals),
    indices: Array.from(mesh.indices),
    edgeSegments,
    color: style.color,
    metallic: style.metallic ?? 0.28,
    roughness: style.roughness ?? 0.36,
    opacity: style.opacity ?? 1,
  };
}

async function loadScenePayload(inputPath, segmentsPerQuarter, allBrepEdges, creaseDeg) {
  const absPath = resolve(inputPath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    throw new Error(`Input file not found: ${absPath}`);
  }
  const cad = await loadCadModule();
  const ext = extname(absPath).toLowerCase();

  if (ext === '.step' || ext === '.stp') {
    const stepText = readFileSync(absPath, 'utf8');
    const brep = cad.importStep(stepText);
    return {
      bodies: [
        brepToRenderBody(cad, brep, 'step_body', { color: DEFAULT_PALETTE[0], metallic: 0.32, roughness: 0.34 }, segmentsPerQuarter, allBrepEdges, creaseDeg),
      ],
    };
  }

  if (ext === '.json') {
    const raw = JSON.parse(readFileSync(absPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.bodies) ? raw.bodies : [raw];
    const bodies = list.map((entry, idx) => {
      const color = entry.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length];
      const style = {
        color,
        metallic: entry.metallic ?? 0.28,
        roughness: entry.roughness ?? 0.36,
        opacity: entry.opacity ?? 1,
      };
      if (entry.brep) {
        return brepToRenderBody(cad, entry.brep, entry.id ?? `body_${idx}`, style, segmentsPerQuarter, allBrepEdges, creaseDeg);
      }
      if (typeof entry.step === 'string') {
        const brep = cad.importStep(entry.step);
        return brepToRenderBody(cad, brep, entry.id ?? `body_${idx}`, style, segmentsPerQuarter, allBrepEdges, creaseDeg);
      }
      if (entry.positions && entry.indices) {
        return {
          id: entry.id ?? `body_${idx}`,
          positions: Array.from(entry.positions),
          normals: entry.normals ? Array.from(entry.normals) : undefined,
          indices: Array.from(entry.indices),
          edgeSegments: entry.edgeSegments ? Array.from(entry.edgeSegments) : [],
          ...style,
        };
      }
      throw new Error(`Unsupported scene body entry at index ${idx}: expected brep, step, or positions+indices.`);
    });
    return { bodies };
  }

  throw new Error(`Unsupported input extension "${ext}". Expected .step, .stp, or .json.`);
}

async function bundleGpuViewerBrowser() {
  const res = await build({
    entryPoints: [join(REPO_ROOT, 'packages/barocss-gpu/src/viewer/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
  });
  return res.outputFiles[0].contents;
}

function buildHarnessHtml({ width, height, background, title }) {
  const safeTitle = title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  canvas { display: block; width: ${width}px; height: ${height}px; }
  .badge {
    position: fixed; left: 18px; bottom: 16px;
    background: rgba(15, 23, 42, 0.82); color: #f8fafc;
    padding: 7px 13px; border-radius: 8px; font-size: 13px; font-weight: 600;
    letter-spacing: 0.01em; backdrop-filter: blur(8px);
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.18);
  }
</style>
</head>
<body>
  <canvas id="viewport" width="${width}" height="${height}"></canvas>
  ${safeTitle ? `<div class="badge">${safeTitle}</div>` : ''}
</body>
</html>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const chromePath = findChromeBinary();
  const chromium = loadPlaywrightChromium();
  const [scene, viewerBundle] = await Promise.all([
    loadScenePayload(args.input, args.segments, args.allBrepEdges, args.creaseDeg),
    bundleGpuViewerBrowser(),
  ]);

  const html = buildHarnessHtml(args);
  const sceneJson = Buffer.from(JSON.stringify(scene), 'utf8');

  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.url === '/gpu-viewer.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(viewerBundle);
      return;
    }
    if (req.url === '/scene.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(sceneJson);
      return;
    }
    res.writeHead(204);
    res.end();
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });

  const consoleErrors = [];
  try {
    const context = await browser.newContext({
      viewport: { width: args.width, height: args.height },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on('pageerror', err => consoleErrors.push(`pageerror: ${String(err)}`));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

    const receipt = await page.evaluate(async opts => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable in Chromium.');
      const adapterInfo = adapter.info
        ? { vendor: adapter.info.vendor ?? '', architecture: adapter.info.architecture ?? '', description: adapter.info.description ?? '' }
        : {};

      const { createViewer, studioEnvironment } = await import('/gpu-viewer.js');
      const sceneData = await (await fetch('/scene.json')).json();
      const canvas = document.getElementById('viewport');

      const viewer = await createViewer(canvas, {
        antialias: true,
        pixelRatio: window.devicePixelRatio || 2,
        background: opts.background,
      });

      const envTex = viewer.createTexture(studioEnvironment('cyclorama', 512), { srgb: true, mipmaps: true });
      viewer.environment = {
        map: envTex,
        sky: [0.96, 0.97, 0.99],
        ground: [0.78, 0.81, 0.86],
        ambient: 0.35,
        exposure: 1.05,
        toneMapping: 'aces',
        ambientOcclusion: true,
      };
      viewer.lights = [
        { kind: 'directional', direction: [-0.55, 0.65, -0.82], intensity: 1.9, color: '#ffffff', castShadow: true },
        { kind: 'directional', direction: [0.75, -0.35, -0.45], intensity: 0.65, color: '#dbeafe' },
        { kind: 'directional', direction: [0.15, 0.85, 0.50], intensity: 0.45, color: '#fef3c7' },
      ];
      viewer.grid = { visible: Boolean(opts.grid) };

      let totalTriangles = 0;
      let totalEdges = 0;
      for (const body of sceneData.bodies) {
        const positions = new Float64Array(body.positions);
        const normals = body.normals ? new Float32Array(body.normals) : undefined;
        const indices = new Uint32Array(body.indices);
        totalTriangles += Math.floor(indices.length / 3);

        viewer.add(
          { positions, ...(normals ? { normals } : {}), indices },
          {
            material: {
              color: body.color,
              metallic: body.metallic,
              roughness: body.roughness,
              opacity: body.opacity,
            },
          },
        );

        if (opts.edges && body.edgeSegments && body.edgeSegments.length >= 6) {
          totalEdges += Math.floor(body.edgeSegments.length / 6);
          viewer.add(
            { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
            { material: { color: '#0f172a', unlit: true, lineWidth: 1.35 } },
          );
        }

        if (opts.contours && normals) {
          viewer.add(
            { topology: 'lines', contour: true, positions, normals, indices },
            { material: { color: '#0f172a', unlit: true, lineWidth: 1.35 } },
          );
        }
      }

      // Position camera at classic Z-up isometric spherical angles, then fit cleanly to exact scene bounds:
      const yawRad = (opts.yaw * Math.PI) / 180;
      const pitchRad = (opts.pitch * Math.PI) / 180;
      const dirX = Math.cos(pitchRad) * Math.sin(yawRad);
      const dirY = -Math.cos(pitchRad) * Math.cos(yawRad);
      const dirZ = Math.sin(pitchRad);
      viewer.camera.up = [0, 0, 1];
      viewer.camera.fovY = 34;
      viewer.camera.target = [0, 0, 0];
      viewer.camera.position = [dirX * 10, dirY * 10, dirZ * 10];
      const bounds = viewer.sceneBounds();
      if (bounds) viewer.camera.fit(bounds, canvas.clientWidth / Math.max(1, canvas.clientHeight), 1.18);

      // Render 3 frames so IBL mipmaps, shadow map, and AO settle cleanly:
      for (let i = 0; i < 3; i++) {
        viewer.render();
        await new Promise(r => requestAnimationFrame(r));
      }

      return {
        backend: 'webgpu',
        adapterInfo,
        bodies: sceneData.bodies.length,
        triangles: totalTriangles,
        edgeSegments: totalEdges,
        frames: viewer.stats.frames,
      };
    }, args);

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU errors detected:\n${consoleErrors.join('\n')}`);
    }

    const outPath = resolve(args.out);
    await page.screenshot({ path: outPath, type: 'png' });
    console.log(JSON.stringify({ ok: true, out: outPath, width: args.width, height: args.height, ...receipt }));
  } finally {
    await browser.close();
    await new Promise(resolveClose => server.close(resolveClose));
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});

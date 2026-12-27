#!/usr/bin/env node
/**
 * Standalone core `@barocss/gpu` headless 4-view PBR + engineering gate verifier for `.barocad` files.
 * Zero Studio dependency: compiles and verifies with `@barocss/barocad`, renders PBR views with
 * `@barocss/gpu/viewer` on headless Chromium WebGPU (Apple Metal on macOS), and falls back cleanly
 * to `@barocss/cad-agent/views` CPU rasterization on GPU-free CI environments.
 *
 * Usage:
 *   node scripts/barocad-gpu-verify.mjs <input.barocad> [--out <dir>] [--views iso,front,right,top]
 *     [--size 800x600] [--backend auto|webgpu|cpu] [--json]
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

export const ALLOWED_VIEWS = Object.freeze(['iso', 'front', 'right', 'top', 'back', 'left', 'bottom']);
export const DEFAULT_VIEWS = Object.freeze(['iso', 'front', 'right', 'top']);
export const DEFAULT_SIZE = Object.freeze({ width: 800, height: 600 });
export const MIN_NON_BACKGROUND_RATIO = 0.01;

const DEFAULT_PALETTE = Object.freeze([
  '#94a3b8',
  '#3b82f6',
  '#0ea5e9',
  '#f59e0b',
  '#10b981',
  '#8b5cf6',
  '#ec4899',
  '#64748b',
]);

const VIEW_SPECS = Object.freeze({
  iso: { label: 'ISO', dir: [1, -1, 0.72], up: [0, 0, 1], projection: 'perspective', fovY: 32, pictureView: 'isometric' },
  front: { label: 'FRONT', dir: [1, 0, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'front' },
  back: { label: 'BACK', dir: [-1, 0, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'back' },
  right: { label: 'RIGHT', dir: [0, -1, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'right' },
  left: { label: 'LEFT', dir: [0, 1, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'left' },
  top: { label: 'TOP', dir: [0, 0, 1], up: [1, 0, 0], projection: 'orthographic', fovY: 30, pictureView: 'top' },
  bottom: { label: 'BOTTOM', dir: [0, 0, -1], up: [1, 0, 0], projection: 'orthographic', fovY: 30, camera: { position: [0, 0, -1000], target: [0, 0, 0], up: [1, 0, 0] } },
});

const USAGE = [
  'Usage: node scripts/barocad-gpu-verify.mjs <input.barocad> [options]',
  'Options:',
  '  --out <dir>                    Output directory for PNGs and report.json',
  '  --views <v1,v2,...>            Comma-separated views (default: iso,front,right,top)',
  '                                 Allowed: iso, front, right, top, back, left, bottom',
  '  --size <WxH>                   Render size in pixels (default: 800x600)',
  '  --backend <auto|webgpu|cpu>    Rendering backend (default: auto)',
  '  --json                         Emit only structured JSON report to stdout',
  '  -h, --help                     Show this help message',
].join('\n');

function parseSize(raw) {
  const match = /^(\d+)x(\d+)$/i.exec(String(raw ?? '').trim());
  if (!match) {
    throw new Error(`Invalid --size "${raw}". Expected <W>x<H>, e.g. 800x600.`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 4096 || height > 4096) {
    throw new Error(`Invalid --size "${raw}". Width and height must be integers between 64 and 4096.`);
  }
  return { width, height };
}

function parseViews(raw) {
  const parts = String(raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('Invalid --views value: must specify at least one view.');
  }
  const seen = new Set();
  const out = [];
  for (const v of parts) {
    if (!ALLOWED_VIEWS.includes(v)) {
      throw new Error(`Unknown view "${v}". Allowed: ${ALLOWED_VIEWS.join(', ')}.`);
    }
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

export function parseCliArgs(argv) {
  const args = {
    input: '',
    out: '',
    views: [...DEFAULT_VIEWS],
    width: DEFAULT_SIZE.width,
    height: DEFAULT_SIZE.height,
    backend: 'auto',
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      return args;
    }
    if (token === '--json') {
      args.json = true;
      continue;
    }
    if (token === '--input' || token === '-i') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error(`Missing value for ${token}.`);
      args.input = val;
      continue;
    }
    if (token === '--out' || token === '-o') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error(`Missing value for ${token}.`);
      args.out = val;
      continue;
    }
    if (token === '--views') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --views.');
      args.views = parseViews(val);
      continue;
    }
    if (token === '--size') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --size.');
      const parsed = parseSize(val);
      args.width = parsed.width;
      args.height = parsed.height;
      continue;
    }
    if (token === '--backend') {
      const val = (argv[++i] ?? '').trim().toLowerCase();
      if (val !== 'auto' && val !== 'webgpu' && val !== 'cpu') {
        throw new Error(`Invalid --backend "${val}". Expected auto, webgpu, or cpu.`);
      }
      args.backend = val;
      continue;
    }
    if (token.startsWith('-')) {
      throw new Error(`Unknown option: ${token}`);
    }
    if (args.input) {
      throw new Error(`Unexpected extra positional argument: ${token}`);
    }
    args.input = token;
  }

  if (!args.input) {
    throw new Error('Missing required <input.barocad> path.');
  }
  return args;
}

export function hexToRgb(hex) {
  const cleaned = String(hex ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return [14, 21, 34];
}

export function computeNonBackgroundRatio(rgba, bgRgb, tolerance = 8) {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return 0;
  let nonBg = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const dr = Math.abs(rgba[i] - bgRgb[0]);
    const dg = Math.abs(rgba[i + 1] - bgRgb[1]);
    const db = Math.abs(rgba[i + 2] - bgRgb[2]);
    if (dr > tolerance || dg > tolerance || db > tolerance) {
      nonBg++;
    }
  }
  return nonBg / pixelCount;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Pure-Node PNG decoder for 8-bit RGB/RGBA non-interlaced PNGs (used for CPU fallback coverage checks). */
export function decodePngToRgba(pngBytes) {
  const buf = Buffer.isBuffer(pngBytes) ? pngBytes : Buffer.from(pngBytes);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 33 || !sig.every((b, i) => buf[i] === b)) {
    throw new Error('Invalid PNG signature.');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: ${width}x${height} bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)];
    const srcStart = y * (1 + stride) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcStart + x];
      const a = x >= bpp ? recon[dstStart + x - bpp] : 0;
      const b = y > 0 ? recon[dstStart - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[dstStart - stride + x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      recon[dstStart + x] = out;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const d = i * 4;
    rgba[d] = recon[s];
    rgba[d + 1] = recon[s + 1];
    rgba[d + 2] = recon[s + 2];
    rgba[d + 3] = bpp === 4 ? recon[s + 3] : 255;
  }
  return { width, height, rgba };
}

function loadWorkspaceSourceMap() {
  const map = new Map();
  const pkgsDir = join(REPO_ROOT, 'packages');
  for (const dir of readdirSync(pkgsDir)) {
    const pkgPath = join(pkgsDir, dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    const exportsMap = pkg.exports;
    if (!pkg.name || !exportsMap || typeof exportsMap !== 'object') continue;
    for (const [subpath, target] of Object.entries(exportsMap)) {
      const rel = typeof target === 'string' ? target : target?.import ?? target?.default;
      if (typeof rel !== 'string') continue;
      const spec = subpath === '.' ? pkg.name : `${pkg.name}/${subpath.replace(/^\.\//, '')}`;
      map.set(spec, resolve(pkgsDir, dir, rel));
    }
  }
  return map;
}

function createWorkspaceSourcePlugin() {
  const map = loadWorkspaceSourceMap();
  return {
    name: 'barocss-workspace-src',
    setup(b) {
      b.onResolve({ filter: /^@barocss\// }, (args) => {
        const resolved = map.get(args.path);
        return resolved ? { path: resolved } : null;
      });
    },
  };
}

let cachedCoreBundlePromise = null;
let cachedCoreTmpDir = null;

async function loadCoreModules() {
  if (!cachedCoreBundlePromise) {
    cachedCoreBundlePromise = (async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-core-'));
      cachedCoreTmpDir = tmpDir;
      const outFile = join(tmpDir, 'core-bundle.mjs');
      await build({
        stdin: {
          contents: [
            `export { compileBarocad, verifyBarocadScript, analyzeBarocadAssemblyClearance } from '@barocss/barocad';`,
            `export { evaluateDoc } from '@barocss/cad-model/engine';`,
            `export { renderViews, renderPictureView } from '@barocss/cad-agent/views';`,
          ].join('\n'),
          resolveDir: REPO_ROOT,
          loader: 'ts',
        },
        outfile: outFile,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        plugins: [createWorkspaceSourcePlugin()],
        logLevel: 'silent',
      });
      return import(pathToFileURL(outFile).href);
    })();
  }
  return cachedCoreBundlePromise;
}

export function disposeCachedCoreBundle() {
  if (cachedCoreTmpDir) {
    rmSync(cachedCoreTmpDir, { recursive: true, force: true });
    cachedCoreTmpDir = null;
    cachedCoreBundlePromise = null;
  }
}

let cachedViewerBundlePromise = null;

async function loadGpuViewerBundle() {
  if (!cachedViewerBundlePromise) {
    cachedViewerBundlePromise = build({
      entryPoints: [join(REPO_ROOT, 'packages/barocss-gpu/src/viewer/index.ts')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
      plugins: [createWorkspaceSourcePlugin()],
      logLevel: 'silent',
    }).then((res) => res.outputFiles[0].contents);
  }
  return cachedViewerBundlePromise;
}

function findChromeBinary() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const cacheDirs = [
    join(homedir(), 'Library/Caches/ms-playwright'),
    join(homedir(), '.cache/ms-playwright'),
  ];
  for (const cacheDir of cacheDirs) {
    if (!existsSync(cacheDir)) continue;
    const entries = readdirSync(cacheDir)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      for (const rel of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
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
    '/usr/bin/chromium-browser',
  ]) {
    if (existsSync(sys)) return sys;
  }
  return null;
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
  return null;
}

function resolveStudioStyle(renderSpec) {
  const look = renderSpec?.look ?? 'dark-rim';
  const isBright = look === 'studio-white' || look === 'cad-clay';
  const background = renderSpec?.background ?? (isBright ? '#eef2f6' : '#182234');
  const envPreset = isBright ? 'cyclorama' : 'softbox';
  const edgeColor = isBright ? '#0f172a' : '#475569';
  const exposure = renderSpec?.exposure ?? (isBright ? 1.05 : 1.24);
  const rimScale = renderSpec?.rim ?? 1.1;
  return { look, isBright, background, envPreset, edgeColor, exposure, rimScale };
}

function buildScenePayload(compiled, bodies) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  const sceneBodies = bodies.map((body, idx) => {
    const app = appearances[body.key];
    const color = app?.color ?? docBodies[body.key]?.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length];
    const metallic = app?.metallic ?? 0.18;
    const roughness = app?.roughness ?? compiled.render?.roughness ?? 0.34;
    const opacity = app?.opacity ?? 1;
    const clearcoat = app?.clearcoat ?? 0;
    const edgeLines = body.mesh.edgeLines && body.mesh.edgeLines.length >= 6
      ? Array.from(body.mesh.edgeLines)
      : [];
    return {
      id: docBodies[body.key]?.name ?? body.key,
      positions: Array.from(body.mesh.positions),
      normals: body.mesh.normals ? Array.from(body.mesh.normals) : undefined,
      indices: Array.from(body.mesh.indices),
      edgeSegments: edgeLines,
      color,
      metallic,
      roughness,
      opacity,
      clearcoat,
    };
  });
  return {
    bodies: sceneBodies,
    studio: resolveStudioStyle(compiled.render),
  };
}

function buildHarnessHtml(width, height, background) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; }
  canvas { display: block; width: ${width}px; height: ${height}px; }
</style>
</head>
<body>
  <canvas id="viewport" width="${width}" height="${height}"></canvas>
</body>
</html>`;
}

async function renderWithWebGpu(scenePayload, views, width, height, outDir) {
  const chromePath = findChromeBinary();
  if (!chromePath) {
    throw new Error('Chrome/Chromium binary not found for WebGPU rendering.');
  }
  const chromium = loadPlaywrightChromium();
  if (!chromium) {
    throw new Error('Playwright package could not be resolved for WebGPU rendering.');
  }

  const viewerBundle = await loadGpuViewerBundle();
  const html = buildHarnessHtml(width, height, scenePayload.studio.background);
  const sceneJson = Buffer.from(JSON.stringify(scenePayload), 'utf8');
  const bgRgb = hexToRgb(scenePayload.studio.background);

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

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const launchArgs = [
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
  ];

  let browser;
  const consoleErrors = [];
  try {
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: launchArgs,
    });
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err)}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

    const rendered = await page.evaluate(async (opts) => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) {
        throw new Error('WebGPU adapter unavailable in headless Chromium.');
      }
      const adapterInfo = adapter.info
        ? {
            vendor: adapter.info.vendor ?? '',
            architecture: adapter.info.architecture ?? '',
            description: adapter.info.description ?? '',
          }
        : {};

      const { createViewer, studioEnvironment } = await import('/gpu-viewer.js');
      const sceneData = await (await fetch('/scene.json')).json();
      const studio = sceneData.studio;
      const canvas = document.getElementById('viewport');
      canvas.width = opts.width;
      canvas.height = opts.height;

      const viewer = await createViewer(canvas, {
        antialias: true,
        pixelRatio: 1,
        background: studio.background,
      });

      const envTex = viewer.createTexture(studioEnvironment(studio.envPreset, 512), { srgb: true, mipmaps: true });
      viewer.environment = {
        map: envTex,
        sky: studio.isBright ? [0.96, 0.97, 0.99] : [0.22, 0.27, 0.36],
        ground: studio.isBright ? [0.76, 0.80, 0.86] : [0.06, 0.08, 0.12],
        ambient: studio.isBright ? 0.36 : 0.28,
        exposure: studio.exposure,
        toneMapping: 'aces',
        ambientOcclusion: true,
      };
      // High-contrast automotive softbox 3-point + rim lighting rig
      viewer.lights = [
        { kind: 'directional', direction: [-0.52, 0.58, -0.78], intensity: 2.35, color: '#ffffff', castShadow: true },
        { kind: 'directional', direction: [0.78, -0.32, -0.45], intensity: 0.85, color: '#dbeafe' },
        { kind: 'directional', direction: [0.18, 0.82, 0.48], intensity: 1.35 * studio.rimScale, color: '#fef3c7' },
        { kind: 'directional', direction: [-0.25, -0.75, 0.35], intensity: 0.55 * studio.rimScale, color: '#cbd5e1' },
      ];
      viewer.grid = { visible: false };

      for (const body of sceneData.bodies) {
        const positions = new Float64Array(body.positions);
        const normals = body.normals ? new Float32Array(body.normals) : undefined;
        const indices = new Uint32Array(body.indices);
        viewer.add(
          { positions, ...(normals ? { normals } : {}), indices },
          {
            material: {
              color: body.color,
              metallic: body.metallic,
              roughness: body.roughness,
              opacity: body.opacity,
              ...(body.clearcoat > 0 ? { clearcoat: body.clearcoat, clearcoatRoughness: 0.08 } : {}),
            },
          },
        );
        if (body.edgeSegments && body.edgeSegments.length >= 6) {
          viewer.add(
            { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
            { material: { color: studio.edgeColor, unlit: true, lineWidth: studio.isBright ? 1.2 : 0.9, opacity: studio.isBright ? 0.85 : 0.45 } },
          );
        }
      }

      const bounds = viewer.sceneBounds();
      if (!bounds) {
        viewer.dispose();
        throw new Error('Scene has empty bounds.');
      }

      const fitBoxToCamera = (camera, box, unitDir, up, aspect, fill = 0.8) => {
        const cx = 0.5 * (box.min[0] + box.max[0]);
        const cy = 0.5 * (box.min[1] + box.max[1]);
        const cz = 0.5 * (box.min[2] + box.max[2]);
        const dx = Math.max(1e-3, box.max[0] - box.min[0]);
        const dy = Math.max(1e-3, box.max[1] - box.min[1]);
        const dz = Math.max(1e-3, box.max[2] - box.min[2]);
        const diag = Math.hypot(dx, dy, dz);
        const ux = unitDir[0];
        const uy = unitDir[1];
        const uz = unitDir[2];
        camera.up = up;
        camera.target = [cx, cy, cz];
        camera.position = [cx + ux * diag * 2, cy + uy * diag * 2, cz + uz * diag * 2];
        const b = camera.basis();
        let halfW = 1e-3;
        let halfH = 1e-3;
        let halfD = 1e-3;
        for (const sx of [-0.5, 0.5]) {
          for (const sy of [-0.5, 0.5]) {
            for (const sz of [-0.5, 0.5]) {
              const px = sx * dx;
              const py = sy * dy;
              const pz = sz * dz;
              halfW = Math.max(halfW, Math.abs(px * b.right[0] + py * b.right[1] + pz * b.right[2]));
              halfH = Math.max(halfH, Math.abs(px * b.up[0] + py * b.up[1] + pz * b.up[2]));
              halfD = Math.max(halfD, Math.abs(px * b.forward[0] + py * b.forward[1] + pz * b.forward[2]));
            }
          }
        }
        if (camera.projection === 'orthographic') {
          const reqHalfH = Math.max(halfH, halfW / Math.max(1e-3, aspect)) / fill;
          const dist = Math.max(diag * 2.5, halfD + 10);
          camera.position = [cx + ux * dist, cy + uy * dist, cz + uz * dist];
          camera.orthoHalfHeight = reqHalfH;
        } else {
          const tanY = Math.tan((camera.fovY * Math.PI) / 360);
          const tanX = tanY * Math.max(1e-3, aspect);
          const distY = halfH / (tanY * fill);
          const distX = halfW / (tanX * fill);
          const dist = Math.max(distX, distY) + halfD * 0.55;
          camera.position = [cx + ux * dist, cy + uy * dist, cz + uz * dist];
          camera.orthoHalfHeight = undefined;
        }
      };

      const scratch = document.createElement('canvas');
      scratch.width = opts.width;
      scratch.height = opts.height;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      const bgRgb = opts.bgRgb;
      const aspect = opts.width / Math.max(1, opts.height);

      const viewOutputs = [];
      for (const view of opts.views) {
        const len = Math.hypot(view.dir[0], view.dir[1], view.dir[2]) || 1;
        const unitDir = [view.dir[0] / len, view.dir[1] / len, view.dir[2] / len];
        viewer.camera.projection = view.projection;
        viewer.camera.fovY = view.fovY;
        const fill = view.projection === 'perspective' ? 0.84 : 0.78;
        fitBoxToCamera(viewer.camera, bounds, unitDir, view.up, aspect, fill);

        for (let f = 0; f < 3; f++) {
          viewer.render();
          await new Promise((r) => requestAnimationFrame(r));
        }
        // Final synchronous draw immediately before 2D canvas readback so WebGPU swapchain image is live.
        viewer.render();
        sctx.clearRect(0, 0, opts.width, opts.height);
        sctx.drawImage(canvas, 0, 0, opts.width, opts.height);
        const img = sctx.getImageData(0, 0, opts.width, opts.height).data;
        let nonBg = 0;
        const totalPx = opts.width * opts.height;
        for (let i = 0; i < totalPx * 4; i += 4) {
          if (
            Math.abs(img[i] - bgRgb[0]) > 8
            || Math.abs(img[i + 1] - bgRgb[1]) > 8
            || Math.abs(img[i + 2] - bgRgb[2]) > 8
          ) {
            nonBg++;
          }
        }
        const ratio = nonBg / Math.max(1, totalPx);
        const dataUrl = scratch.toDataURL('image/png');
        viewOutputs.push({
          name: view.name,
          label: view.label,
          dataUrl,
          nonBackgroundRatio: ratio,
        });
      }

      // Composite contact sheet grid (2x2 for 4 views, otherwise ceil(sqrt(n)) columns).
      const cols = viewOutputs.length <= 1 ? 1 : Math.min(2, viewOutputs.length);
      const rows = Math.ceil(viewOutputs.length / cols);
      const sheet = document.createElement('canvas');
      sheet.width = opts.width * cols;
      sheet.height = opts.height * rows;
      const cctx = sheet.getContext('2d');
      cctx.fillStyle = studio.background;
      cctx.fillRect(0, 0, sheet.width, sheet.height);

      for (let i = 0; i < viewOutputs.length; i++) {
        const vo = viewOutputs[i];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const ox = col * opts.width;
        const oy = row * opts.height;
        const imgEl = new Image();
        await new Promise((resLoad, rejLoad) => {
          imgEl.onload = resLoad;
          imgEl.onerror = rejLoad;
          imgEl.src = vo.dataUrl;
        });
        cctx.drawImage(imgEl, ox, oy, opts.width, opts.height);
        cctx.strokeStyle = studio.isBright ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.25)';
        cctx.lineWidth = 2;
        cctx.strokeRect(ox + 1, oy + 1, opts.width - 2, opts.height - 2);
        cctx.fillStyle = studio.isBright ? 'rgba(15, 23, 42, 0.78)' : 'rgba(15, 23, 42, 0.76)';
        cctx.fillRect(ox + 14, oy + 14, 90, 26);
        cctx.fillStyle = '#f8fafc';
        cctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        cctx.fillText(vo.label, ox + 26, oy + 32);
      }
      const contactSheetDataUrl = sheet.toDataURL('image/png');
      viewer.dispose();
      return { adapterInfo, viewOutputs, contactSheetDataUrl };
    }, {
      width,
      height,
      bgRgb,
      views: views.map((name) => ({ name, ...VIEW_SPECS[name] })),
    });

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU errors detected:\n${consoleErrors.join('\n')}`);
    }

    const viewReports = [];
    for (const vo of rendered.viewOutputs) {
      const b64 = vo.dataUrl.slice(vo.dataUrl.indexOf(',') + 1);
      const outPath = join(outDir, `${vo.name}.png`);
      writeFileSync(outPath, Buffer.from(b64, 'base64'));
      viewReports.push({
        name: vo.name,
        path: outPath,
        width,
        height,
        nonBackgroundRatio: Number(vo.nonBackgroundRatio.toFixed(6)),
      });
    }
    const contactSheetPath = join(outDir, 'contact-sheet.png');
    const sheetB64 = rendered.contactSheetDataUrl.slice(rendered.contactSheetDataUrl.indexOf(',') + 1);
    writeFileSync(contactSheetPath, Buffer.from(sheetB64, 'base64'));

    return {
      backend: 'webgpu',
      fallbackReason: null,
      adapterInfo: rendered.adapterInfo,
      views: viewReports,
      contactSheetPath,
    };
  } finally {
    if (browser) await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function renderWithCpuFallback(core, compiled, bodies, views, width, height, outDir, fallbackReason) {
  const cellSize = Math.max(64, Math.min(1000, Math.min(width, height)));
  const viewReports = [];
  for (const name of views) {
    const spec = VIEW_SPECS[name];
    const res = await core.renderPictureView(compiled.doc, bodies, {
      ...(spec.camera ? { camera: spec.camera } : { view: spec.pictureView }),
      size: cellSize,
      hiddenLines: false,
    });
    if (typeof res === 'string') {
      throw new Error(`CPU fallback failed for view "${name}": ${res}`);
    }
    const outPath = join(outDir, `${name}.png`);
    writeFileSync(outPath, res.png);
    const decoded = decodePngToRgba(res.png);
    const nonBgRatio = computeNonBackgroundRatio(decoded.rgba, [255, 255, 255], 8);
    viewReports.push({
      name,
      path: outPath,
      width: res.width,
      height: res.height,
      nonBackgroundRatio: Number(nonBgRatio.toFixed(6)),
    });
  }

  const sheetRes = await core.renderViews(
    compiled.doc,
    bodies,
    async (doc) => core.evaluateDoc(doc, 1),
    { labels: 'none' },
  );
  if (typeof sheetRes === 'string') {
    throw new Error(`CPU fallback contact sheet failed: ${sheetRes}`);
  }
  const contactSheetPath = join(outDir, 'contact-sheet.png');
  writeFileSync(contactSheetPath, Buffer.from(sheetRes.image, 'base64'));

  return {
    backend: 'cpu-fallback',
    fallbackReason,
    adapterInfo: null,
    views: viewReports,
    contactSheetPath,
  };
}

function isManifoldOk(verify) {
  if (!verify) return false;
  const manifoldErrRe = /strict\s*brep|strict\s*checkbrep|non-watertight|open\s+display\s+boundary|empty\s+mesh|invalid\s+volume|0\s+solid\s+bodies/i;
  return verify.errors.every((msg) => !manifoldErrRe.test(msg));
}

export async function verifyAndRenderBarocad(options) {
  const absInput = resolve(options.input);
  if (!existsSync(absInput) || !statSync(absInput).isFile()) {
    throw new Error(`Input file not found: ${absInput}`);
  }
  const stem = basename(absInput, extname(absInput)) || 'model';
  const outDir = resolve(options.out || join(tmpdir(), `barocad-gpu-verify-${stem}`));
  mkdirSync(outDir, { recursive: true });

  const source = readFileSync(absInput, 'utf8');
  const core = await loadCoreModules();
  const warnings = [];
  const errors = [];

  const compileT0 = performance.now();
  const compiled = core.compileBarocad(source, basename(absInput));
  const compileMs = Number((performance.now() - compileT0).toFixed(3));

  if (!compiled.ok) {
    const report = {
      ok: false,
      input: absInput,
      backend: options.backend === 'cpu' ? 'cpu-fallback' : 'none',
      fallbackReason: null,
      adapterInfo: null,
      compileMs,
      renderMs: 0,
      bodyCount: 0,
      manifoldOk: false,
      roundTripVolRelErr: null,
      interferenceCount: 0,
      totalInterferenceVolumeMm3: 0,
      minClearanceMm: null,
      views: [],
      contactSheetPath: null,
      errors: [...compiled.errors],
      warnings: [],
    };
    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return report;
  }

  warnings.push(...compiled.warnings);
  const verify = core.verifyBarocadScript(source, { strictBrep: true, checkRoundTrip: true });
  const manifoldOk = isManifoldOk(verify);
  if (!verify.ok) {
    errors.push(...verify.errors);
  }

  const evalResult = compiled.evalResult ?? core.evaluateDoc(compiled.doc, 1);
  if (!evalResult.ok || evalResult.bodies.length === 0) {
    errors.push('Failed to evaluate solid bodies for rendering.');
  }
  const bodies = evalResult.ok ? evalResult.bodies : [];
  const clearance = bodies.length >= 2
    ? core.analyzeBarocadAssemblyClearance(compiled, { maxDistanceMm: 2.0 })
    : {
        overlappingPairs: [],
        totalInterferenceVolumeMm3: 0,
        minClearanceMm: null,
      };
  const interferenceCount = clearance.overlappingPairs.length;
  const totalInterferenceVolumeMm3 = Number(clearance.totalInterferenceVolumeMm3.toFixed(6));
  const minClearanceMm = clearance.minClearanceMm === null ? null : Number(clearance.minClearanceMm.toFixed(6));
  if (interferenceCount > 0) {
    warnings.push(`Assembly clearance detected ${interferenceCount} overlapping pair(s), total interference ${totalInterferenceVolumeMm3} mm^3.`);
  }

  const renderT0 = performance.now();
  let renderResult = null;
  if (bodies.length > 0) {
    if (options.backend === 'cpu') {
      renderResult = await renderWithCpuFallback(
        core,
        compiled,
        bodies,
        options.views,
        options.width,
        options.height,
        outDir,
        'requested cpu backend',
      );
    } else {
      const scenePayload = buildScenePayload(compiled, bodies);
      try {
        renderResult = await renderWithWebGpu(scenePayload, options.views, options.width, options.height, outDir);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (options.backend === 'webgpu') {
          throw err;
        }
        renderResult = await renderWithCpuFallback(
          core,
          compiled,
          bodies,
          options.views,
          options.width,
          options.height,
          outDir,
          reason,
        );
      }
    }
    for (const view of renderResult.views) {
      if (!(view.nonBackgroundRatio > MIN_NON_BACKGROUND_RATIO)) {
        errors.push(`View "${view.name}" appears blank (nonBackgroundRatio=${view.nonBackgroundRatio} <= ${MIN_NON_BACKGROUND_RATIO}).`);
      }
    }
  }
  const renderMs = Number((performance.now() - renderT0).toFixed(3));

  const report = {
    ok: errors.length === 0 && verify.ok && manifoldOk,
    input: absInput,
    backend: renderResult?.backend ?? 'none',
    fallbackReason: renderResult?.fallbackReason ?? null,
    adapterInfo: renderResult?.adapterInfo ?? null,
    compileMs,
    renderMs,
    bodyCount: bodies.length,
    manifoldOk,
    roundTripVolRelErr: verify.roundTripVolRelErr,
    interferenceCount,
    totalInterferenceVolumeMm3,
    minClearanceMm,
    views: renderResult?.views ?? [],
    contactSheetPath: renderResult?.contactSheetPath ?? null,
    errors,
    warnings,
  };

  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }

  try {
    const report = await verifyAndRenderBarocad(args);
    if (args.json) {
      console.log(JSON.stringify(report));
    } else {
      const viewsSummary = report.views.map((v) => `${v.name}(${(v.nonBackgroundRatio * 100).toFixed(1)}%)`).join(', ');
      console.log(
        `[${report.ok ? 'PASS' : 'FAIL'}] backend=${report.backend} bodies=${report.bodyCount} manifold=${report.manifoldOk} `
        + `rtErr=${report.roundTripVolRelErr ?? 'n/a'} interference=${report.interferenceCount}(${report.totalInterferenceVolumeMm3}mm^3) `
        + `compile=${report.compileMs}ms render=${report.renderMs}ms views=[${viewsSummary}]`,
      );
      if (report.contactSheetPath) {
        console.log(`contact-sheet: ${report.contactSheetPath}`);
      }
      if (report.errors.length > 0) {
        console.error(`errors: ${report.errors.join(' | ')}`);
      }
    }
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    disposeCachedCoreBundle();
  }
}

const isCliEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}

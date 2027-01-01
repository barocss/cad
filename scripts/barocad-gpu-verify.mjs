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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { build } from 'esbuild';
import { computeNonBackgroundRatio, decodePngToRgba as decodePngBytesToRgba, hexToRgb } from './barocad-png-decode.mjs';
import { DEFAULT_MOTION_FRAMES, DEFAULT_MOTION_VIEW, runMotionVerification } from './barocad-motion-verify.mjs';
import { runTourVerification } from './barocad-tour-verify.mjs';
import { ALLOWED_CPU_MODES, DEFAULT_CPU_MODE, renderMotionWithCpuStudio, renderWithCpuMode } from './barocad-cpu-render.mjs';
import {
  DEFAULT_RENDER_STYLE,
  buildHarnessHtml,
  buildViewerRigConfig,
  parseRenderStyle,
  resolveStudioStyle,
} from './barocad-gpu-style.mjs';
import {
  DEFAULT_DOF_APERTURE,
  DEFAULT_VIDEO_DURATION,
  DEFAULT_VIDEO_FPS,
  renderAssemblyVideo,
} from './barocad-assemble-video.mjs';
import { serializeCalloutOverlaySource } from './barocad-callout-overlay.mjs';
import {
  ALLOWED_VIEWS,
  DEFAULT_ORTHO_FILL,
  DEFAULT_PALETTE,
  DEFAULT_PERSP_FILL,
  DEFAULT_SIZE,
  DEFAULT_VIEWS,
  ExplicitOverrideError,
  MIN_NON_BACKGROUND_RATIO,
  REPO_ROOT,
  USAGE,
  VIEW_SPECS,
  attachSmoothRenderBodies,
  buildScenePayload,
  buildSectionClipPlane,
  createWorkspaceSourcePlugin,
  findChromeBinary,
  formatClearanceInterferenceWarning,
  formatErrorMessage,
  summarizeClearanceMetrics,
  summarizeDeferredClearance,
  summarizeSkippedBlends,
  isManifoldOk,
  loadPlaywrightChromium,
  loadWorkspaceSourceMap,
  materialFinishOption,
  parseCliArgs,
  parseViewSpecs,
  parseViewsJson,
  resolveViewFill,
  resolveViewsAndSpecs,
  resolveWorkspaceSourceSpec,
} from './barocad-gpu-verify-helpers.mjs';

export {
  ALLOWED_CPU_MODES,
  ALLOWED_VIEWS,
  DEFAULT_CPU_MODE,
  DEFAULT_ORTHO_FILL,
  DEFAULT_PERSP_FILL,
  DEFAULT_SIZE,
  DEFAULT_VIEWS,
  MIN_NON_BACKGROUND_RATIO,
  VIEW_SPECS,
  buildScenePayload,
  buildSectionClipPlane,
  computeNonBackgroundRatio,
  hexToRgb,
  loadWorkspaceSourceMap,
  materialFinishOption,
  parseCliArgs,
  parseRenderStyle,
  parseViewSpecs,
  parseViewsJson,
  resolveStudioStyle,
  resolveViewFill,
  resolveViewsAndSpecs,
  resolveWorkspaceSourceSpec,
};
export const decodePngToRgba = (pngBytes) => decodePngBytesToRgba(pngBytes, inflateSync);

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
            `export { classifyBarocadError, classifyBarocadWarning, compileBarocad, verifyBarocadScript, analyzeBarocadAssemblyClearance } from '@barocss/barocad';`,
            `export { checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';`,
            `export { computeKnollingLayout, computeAssemblySequence, evaluateAssemblyPoseAt, evaluateAssemblyCameraAt } from '@barocss/cad-model/assembly';`,
            `export { renderViews, renderPictureView } from '@barocss/cad-agent/views';`,
            `export { encodePng, renderStudioPreviewRgba } from '@barocss/cad-projection';`,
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

async function renderWithWebGpu(scenePayload, views, width, height, outDir, renderOpts = {}) {
  const chromePath = findChromeBinary();
  if (!chromePath) {
    throw new Error('Chrome/Chromium binary not found for WebGPU rendering.');
  }
  const chromium = loadPlaywrightChromium();
  if (!chromium) {
    throw new Error('Playwright package could not be resolved for WebGPU rendering.');
  }

  const viewerBundle = await loadGpuViewerBundle();
  const overlayBundle = Buffer.from(serializeCalloutOverlaySource(), 'utf8');
  const html = buildHarnessHtml(width, height, scenePayload.studio.background);
  const rigConfig = buildViewerRigConfig(scenePayload.studio, {
    ...(renderOpts.aoStrength !== undefined ? { aoStrength: renderOpts.aoStrength } : {}),
    ...(scenePayload.edgeBevelMm > 0 ? { edgeBevelMm: scenePayload.edgeBevelMm } : {}),
  });
  const sceneJson = Buffer.from(JSON.stringify({ ...scenePayload, rig: rigConfig }), 'utf8');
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
    if (req.url === '/overlay.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(overlayBundle);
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

      const { createViewer, productGroundShadow, studioEnvironment, studioEnvironmentHdr, PROCEDURAL_SURFACE_FINISHES } = await import('/gpu-viewer.js');
      const { matchesIsolateTarget, fitBoxToCamera, computeAdaptiveNonBackgroundRatio, drawCalloutOverlay } = await import('/overlay.js');
      const sceneData = await (await fetch('/scene.json')).json();
      const studio = sceneData.studio;
      const isProduct = Boolean(studio.isStudio || studio.renderStyle === 'product' || studio.renderStyle === 'studio-warm');
      const canvas = document.getElementById('viewport');
      canvas.width = opts.width;
      canvas.height = opts.height;

      const viewer = await createViewer(canvas, {
        antialias: true,
        pixelRatio: 1,
        background: studio.background,
        renderStyle: studio.renderStyle,
      });

      const usePathTrace = Boolean(opts.pathTrace);
      const isWarm = studio.renderStyle === 'studio-warm';
      const envTex = (isWarm || (isProduct && !usePathTrace)) ? null : viewer.createTexture(studioEnvironment(studio.envPreset, 512), { srgb: true, mipmaps: true });
      const baseEnv = envTex ? { ...sceneData.rig.environment, map: envTex } : sceneData.rig.environment;
      viewer.environment = usePathTrace
        ? { ...baseEnv, toneMapping: 'agx', exposure: isWarm ? 0.78 : isProduct ? 1.05 : baseEnv.exposure, mapIntensity: isWarm ? 1.0 : isProduct ? 1.15 : 1.0 }
        : baseEnv;
      viewer.lights = (usePathTrace && isWarm) ? [] : sceneData.rig.lights;
      viewer.grid = { visible: false };

      const solidHandles = [];
      const overlayHandles = [];
      const isolateTargets = sceneData.isolate?.targets ?? null;
      const ghostOpacity = sceneData.isolate?.ghostOpacity ?? 0.14;
      for (const body of sceneData.bodies) {
        const isGhost = Boolean(isolateTargets && !matchesIsolateTarget(body.id, isolateTargets));
        const positions = new Float64Array(body.positions);
        const normals = body.normals ? new Float32Array(body.normals) : undefined;
        const indices = new Uint32Array(body.indices);
        solidHandles.push(viewer.add(
          { positions, ...(normals ? { normals } : {}), indices },
          {
            ...(!isGhost && sceneData.section ? { cap: true } : {}),
            ...(isGhost ? { castShadow: false } : {}),
            material: isGhost
              ? { color: '#cbd5e1', metallic: 0, roughness: 0.4, opacity: ghostOpacity, ghost: true }
              : studio.clayOverride
                ? { color: '#9ea4ad', metallic: 0, roughness: 0.88, opacity: 1 }
                : {
                    color: body.color,
                    metallic: body.metallic,
                    roughness: body.roughness,
                    opacity: body.opacity,
                    ...(body.clearcoat > 0 ? { clearcoat: body.clearcoat, clearcoatRoughness: body.clearcoatRoughness ?? 0.08 } : {}),
                    ...(body.emissive > 0 ? { emissive: body.emissive } : {}),
                    ...(body.emissiveColor ? { emissiveColor: body.emissiveColor } : {}),
                    ...(body.transmission > 0 ? { transmission: body.transmission } : {}),
                    ...(body.ior !== undefined ? { ior: body.ior } : {}),
                    ...(body.film > 0 ? { film: body.film } : {}),
                    ...(body.edgeBevelMm > 0 ? { edgeBevelMm: body.edgeBevelMm } : {}),
                    ...(body.alphaCutoff > 0 ? { alphaCutoff: body.alphaCutoff } : {}),
                    ...(body.finish && body.finish !== 'none'
                      ? typeof body.finish === 'object' && typeof body.finish.kind === 'string'
                        ? { finish: body.finish }
                        : typeof body.finish === 'string' && PROCEDURAL_SURFACE_FINISHES.includes(body.finish)
                          ? { surfaceFinish: body.finish }
                          : typeof body.finish === 'string'
                            ? { finish: { kind: body.finish } }
                            : {}
                      : {}),
                  },
          },
        ));
        if (!isGhost && studio.edgeOverlay && body.edgeSegments && body.edgeSegments.length >= 6) {
          overlayHandles.push(viewer.add(
            { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
            { material: { color: studio.edgeColor, unlit: true, lineWidth: studio.isBright ? 1.2 : 0.9, opacity: studio.isBright ? 0.85 : 0.45 } },
          ));
        }
      }

      const unclippedBounds = viewer.sceneBounds();
      if (sceneData.section) viewer.clipPlane = sceneData.section;
      const bounds = viewer.sceneBounds() ?? unclippedBounds;
      if (!bounds) {
        viewer.dispose();
        throw new Error('Scene has empty bounds.');
      }
      const diag = Math.max(1e-3, Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]));
      if (isProduct && !usePathTrace && viewer.environment.ambientOcclusion) {
        const aoRadius = Math.max(0.5, Math.min(24, diag * 0.045));
        viewer.environment = { ...viewer.environment, ambientOcclusion: { ...viewer.environment.ambientOcclusion, radius: aoRadius } };
      }
      const floorMode = sceneData.floor ?? (isProduct ? 'solid' : 'none');
      if (floorMode === 'dots') {
        const dotCell = Math.max(2, Math.pow(10, Math.floor(Math.log10(Math.max(10, diag * 0.08)))));
        viewer.grid = { visible: true, style: 'dots', height: bounds.min[2] - 0.02, color: studio.isBright ? '#64748b' : '#94a3b8', opacity: studio.isBright ? 0.55 : 0.4, cell: dotCell, major: 5, fade: diag * 4.5 };
      }
      if (usePathTrace && isProduct && !isWarm && floorMode === 'solid') {
        const cx = 0.5 * (bounds.min[0] + bounds.max[0]), cy = 0.5 * (bounds.min[1] + bounds.max[1]);
        const span = diag * 18, z = bounds.min[2] - 0.02;
        overlayHandles.push(viewer.add(
          { positions: new Float64Array([cx - span, cy - span, z, cx + span, cy - span, z, cx + span, cy + span, z, cx - span, cy + span, z]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) },
          { material: { color: '#EAEDF1', metallic: 0, roughness: 0.92 }, castShadow: false, clipped: false },
        ));
      } else if (!usePathTrace && sceneData.rig.shadowCatcher && floorMode !== 'none') {
        const catcher = productGroundShadow(bounds, sceneData.rig.shadowCatcher);
        overlayHandles.push(viewer.add(catcher.geometry, catcher.options));
      }

      const scratch = document.createElement('canvas');
      scratch.width = opts.width;
      scratch.height = opts.height;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      const bgRgb = opts.bgRgb;
      const aspect = opts.width / Math.max(1, opts.height);

      const baseRenderEnv = viewer.environment;
      const viewOutputs = [];
      for (const view of opts.views) {
        const len = Math.hypot(view.dir[0], view.dir[1], view.dir[2]) || 1;
        const unitDir = [view.dir[0] / len, view.dir[1] / len, view.dir[2] / len];
        viewer.camera.projection = view.projection;
        viewer.camera.fovY = view.fovY;
        fitBoxToCamera(viewer.camera, bounds, unitDir, view.up, aspect, view.fill, view.target, view.dist);
        if (opts.dofAperture > 0 && view.projection === 'perspective') {
          const pos = viewer.camera.position, tgt = viewer.camera.target;
          const focusDistance = Math.max(1e-2, Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]));
          viewer.environment = { ...baseRenderEnv, depthOfField: { focusDistance, aperture: opts.dofAperture * 24, maxBlurPx: Math.min(24, Math.max(8, opts.dofAperture * 12)) } };
        } else if (viewer.environment.depthOfField) {
          viewer.environment = { ...baseRenderEnv, depthOfField: false };
        }

        let img;
        if (usePathTrace) {
          const cb = viewer.camera.basis();
          const hLen = Math.hypot(unitDir[0], unitDir[1]);
          const envAzOffset = hLen > 0.15 ? (Math.atan2(unitDir[1], unitDir[0]) * 180) / Math.PI + 45 : 0;
          const useCatcher = floorMode !== 'none' && (isWarm || floorMode === 'dots');
          const ptOpts = useCatcher
            ? { width: opts.width, height: opts.height, bounces: 12, ...(isWarm ? { hdrEnvironment: studioEnvironmentHdr('studio-warm', 512, envAzOffset) } : {}), shadowCatcher: { height: bounds.min[2] - 0.02, normal: [0, 0, 1], opacity: isWarm ? 0.54 : 0.38, radius: diag * 1.45, center: [0.5 * (bounds.min[0] + bounds.max[0]), 0.5 * (bounds.min[1] + bounds.max[1]), bounds.min[2]], color: studio.isBright ? [0.10, 0.095, 0.088] : [0.02, 0.02, 0.03], keyDir: [-cb.right[0] * 0.42 - cb.forward[0] * 0.28 + cb.up[0] * 0.86, -cb.right[1] * 0.42 - cb.forward[1] * 0.28 + cb.up[1] * 0.86, -cb.right[2] * 0.42 - cb.forward[2] * 0.28 + cb.up[2] * 0.86], keySpread: 0.62, keyWeight: 0.30 } }
            : { width: opts.width, height: opts.height, bounces: 12, ...(isWarm ? { hdrEnvironment: studioEnvironmentHdr('studio-warm', 512, envAzOffset) } : {}) };
          const session = await viewer.createPathTrace(ptOpts);
          try {
            let rem = opts.ptSamples;
            while (rem > 0) {
              const batch = Math.min(64, rem);
              await session.sample(batch);
              rem -= batch;
            }
            const ptImg = await session.capture(true);
            img = new Uint8ClampedArray(ptImg.data.buffer, ptImg.data.byteOffset, ptImg.data.byteLength);
            sctx.putImageData(new ImageData(img, ptImg.width, ptImg.height), 0, 0);
          } finally { session.dispose(); }
        } else {
          for (let f = 0; f < 3; f++) { viewer.render(); await new Promise((r) => requestAnimationFrame(r)); }
          viewer.render();
          sctx.clearRect(0, 0, opts.width, opts.height);
          sctx.drawImage(canvas, 0, 0, opts.width, opts.height);
          img = sctx.getImageData(0, 0, opts.width, opts.height).data;
        }
        const ratio = computeAdaptiveNonBackgroundRatio(img, opts.width, opts.height, bgRgb, 8);
        if (Array.isArray(sceneData.callouts) && sceneData.callouts.length > 0) {
          drawCalloutOverlay(sctx, sceneData.callouts, { projection: viewer.camera.projection, position: viewer.camera.position, target: viewer.camera.target, up: viewer.camera.up, fovY: viewer.camera.fovY, orthoHalfHeight: viewer.camera.orthoHalfHeight }, opts.width, opts.height, Boolean(studio.isBright));
        }
        const dataUrl = scratch.toDataURL('image/png');
        viewOutputs.push({ name: view.name, label: view.label, dataUrl, nonBackgroundRatio: ratio, projection: view.projection, dir: unitDir, up: view.up, fovY: view.fovY, ...(typeof view.explicitFill === 'number' ? { fill: view.explicitFill } : {}), ...(Array.isArray(view.target) ? { target: view.target } : {}), ...(typeof view.dist === 'number' ? { dist: view.dist } : {}) });
      }

      if (opts.mask) {
        for (const h of overlayHandles) h.visible = false;
        for (const h of solidHandles) h.material = { color: '#ffffff', unlit: true, opacity: 1, metallic: 0, roughness: 1, emissive: 0, clearcoat: 0, transmission: 0, film: 0, finish: null, surfaceFinish: null, map: null, doubleSided: true };
        viewer.setBackground('#000000');
        viewer.environment = { exposure: 1, toneMapping: 'none', ambientOcclusion: false, contactShadows: false, vignette: false, bloom: false, depthOfField: false };
        for (let vi = 0; vi < opts.views.length; vi++) {
          const view = opts.views[vi], len = Math.hypot(view.dir[0], view.dir[1], view.dir[2]) || 1;
          viewer.camera.projection = view.projection; viewer.camera.fovY = view.fovY;
          fitBoxToCamera(viewer.camera, bounds, [view.dir[0] / len, view.dir[1] / len, view.dir[2] / len], view.up, aspect, view.fill, view.target, view.dist);
          const cap = await viewer.capture(), d = new Uint8ClampedArray(cap.data.buffer, cap.data.byteOffset, cap.data.byteLength);
          for (let i = 0; i < d.length; i += 4) { const v = d[i] >= 64 || d[i + 1] >= 64 || d[i + 2] >= 64 ? 255 : 0; d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255; }
          sctx.putImageData(new ImageData(d, cap.width, cap.height), 0, 0); viewOutputs[vi].maskDataUrl = scratch.toDataURL('image/png');
        }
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
        cctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const pillW = Math.max(72, Math.ceil(cctx.measureText(vo.label).width) + 24);
        cctx.fillStyle = studio.isBright ? 'rgba(15, 23, 42, 0.78)' : 'rgba(15, 23, 42, 0.76)';
        cctx.fillRect(ox + 14, oy + 14, pillW, 26);
        cctx.fillStyle = '#f8fafc';
        cctx.fillText(vo.label, ox + 26, oy + 32);
      }
      const contactSheetDataUrl = sheet.toDataURL('image/png');
      viewer.dispose();
      return { adapterInfo, viewOutputs, contactSheetDataUrl };
    }, {
      width,
      height,
      bgRgb,
      mask: Boolean(renderOpts.mask),
      pathTrace: Boolean(renderOpts.pathTrace),
      ptSamples: renderOpts.ptSamples ?? 32,
      dofAperture: renderOpts.dofAperture ?? DEFAULT_DOF_APERTURE,
      views: views.map((name) => { const s = (renderOpts.viewSpecs ?? VIEW_SPECS)[name]; return { name, ...s, fill: resolveViewFill(s), explicitFill: s.fill }; }),
    });

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU errors detected:\n${consoleErrors.join('\n')}`);
    }

    const viewReports = [];
    for (const vo of rendered.viewOutputs) {
      const outPath = join(outDir, `${vo.name}.png`);
      writeFileSync(outPath, Buffer.from(vo.dataUrl.slice(vo.dataUrl.indexOf(',') + 1), 'base64'));
      let maskPath;
      if (vo.maskDataUrl) {
        maskPath = join(outDir, `${vo.name}-mask.png`);
        writeFileSync(maskPath, Buffer.from(vo.maskDataUrl.slice(vo.maskDataUrl.indexOf(',') + 1), 'base64'));
      }
      viewReports.push({ name: vo.name, path: outPath, ...(maskPath ? { maskPath } : {}), width, height, nonBackgroundRatio: Number(vo.nonBackgroundRatio.toFixed(6)), projection: vo.projection, dir: vo.dir, up: vo.up, fovY: vo.fovY, ...(vo.fill !== undefined ? { fill: vo.fill } : {}), ...(vo.target !== undefined ? { target: vo.target } : {}), ...(vo.dist !== undefined ? { dist: vo.dist } : {}) });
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
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function renderWithCpuFallback(core, compiled, bodies, views, width, height, outDir, fallbackReason, cpuMode, cpuTheme, mask, viewSpecs = VIEW_SPECS, extras = {}) {
  return renderWithCpuMode({
    core, compiled, bodies, views, width, height, outDir, fallbackReason, cpuMode, cpuTheme, mask,
    isolateTargets: extras.isolateTargets, ghostOpacity: extras.ghostOpacity, sectionOutline: extras.sectionOutline,
    deps: { viewSpecs, defaultPalette: DEFAULT_PALETTE, hexToRgb, decodePngToRgba, computeNonBackgroundRatio },
  });
}

export function createFsImportResolver(baseDir) {
  const rootDir = resolve(baseDir);
  const realRoot = existsSync(rootDir) ? realpathSync(rootDir) : rootDir;
  const tryReadUnderRoot = (candidate) => {
    if (extname(candidate).toLowerCase() !== '.barocad') return undefined;
    const rel = relative(rootDir, candidate);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
    if (!existsSync(candidate) || !statSync(candidate).isFile()) return undefined;
    const realCandidate = realpathSync(candidate);
    const realRel = relative(realRoot, realCandidate);
    if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) return undefined;
    return readFileSync(realCandidate, 'utf8');
  };
  return (specifier, fromFile) => {
    if (typeof specifier !== 'string' || !specifier.trim()) return undefined;
    const directHit = tryReadUnderRoot(resolve(rootDir, specifier));
    if (directHit !== undefined) return directHit;
    if (typeof fromFile === 'string' && fromFile.trim()) {
      return tryReadUnderRoot(resolve(rootDir, dirname(fromFile), specifier));
    }
    return undefined;
  };
}

export async function verifyAndRenderBarocad(options) {
  const absInput = resolve(options.input);
  if (!existsSync(absInput) || !statSync(absInput).isFile()) {
    throw new Error(`Input file not found: ${absInput}`);
  }
  const { views: viewNames, viewSpecs: activeViewSpecs } = resolveViewsAndSpecs(options);
  const stem = basename(absInput, extname(absInput)) || 'model';
  const outDir = resolve(options.out || join(tmpdir(), `barocad-gpu-verify-${stem}`));
  mkdirSync(outDir, { recursive: true });

  const source = readFileSync(absInput, 'utf8');
  const rawCore = options.core ?? await loadCoreModules();
  const resolveImport = createFsImportResolver(dirname(absInput));
  const core = typeof rawCore.compileBarocad === 'function'
    ? {
        ...rawCore,
        compileBarocad: (src, docName, compileOpts) =>
          rawCore.compileBarocad(src, docName, { resolveImport, ...compileOpts }),
        ...(typeof rawCore.verifyBarocadScript === 'function'
          ? {
              verifyBarocadScript: (src, verifyOpts) =>
                rawCore.verifyBarocadScript(src, {
                  compileOptions: { resolveImport, ...(verifyOpts?.compileOptions ?? {}) },
                  ...verifyOpts,
                }),
            }
          : {}),
      }
    : rawCore;
  const warnings = [];
  const errors = [];

  const compileT0 = performance.now();
  let compiled;
  try {
    compiled = core.compileBarocad(source, basename(absInput));
  } catch (err) {
    compiled = { ok: false, errors: [formatErrorMessage(err)] };
  }
  const compileMs = Number((performance.now() - compileT0).toFixed(3));

  const renderStyle = parseRenderStyle(options.renderStyle ?? DEFAULT_RENDER_STYLE);
  if (!compiled.ok) {
    const diagSeen = new Set();
    const diagnostics = [];
    if (compiled.diagnostic && typeof compiled.diagnostic.message === 'string') {
      diagSeen.add(compiled.diagnostic.message);
      diagnostics.push(compiled.diagnostic);
    }
    if (typeof core.classifyBarocadError === 'function') {
      for (const e of compiled.errors) {
        if (diagSeen.has(e)) continue;
        diagSeen.add(e);
        diagnostics.push(core.classifyBarocadError(e, { source }));
      }
    }
    const report = {
      ok: false,
      input: absInput,
      backend: 'none',
      renderStyle,
      fallbackReason: null,
      adapterInfo: null,
      compileMs,
      evalMs: 0,
      roundTripMs: 0,
      clearanceMs: 0,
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
      ...(diagnostics && diagnostics.length > 0 ? { diagnostics } : {}),
    };
    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return report;
  }

  warnings.push(...compiled.warnings);
  if (Array.isArray(compiled.kernelErrors) && compiled.kernelErrors.length > 0) {
    for (const ke of compiled.kernelErrors) {
      if (!errors.includes(ke)) errors.push(ke);
    }
  }
  const rtT0 = performance.now();
  let verify;
  try {
    verify = core.verifyBarocadScript(source, { strictBrep: true, checkRoundTrip: true, compiled });
  } catch (err) {
    verify = { ok: false, roundTripVolRelErr: null, errors: [formatErrorMessage(err)] };
  }
  const roundTripMs = Number((performance.now() - rtT0).toFixed(3));
  const manifoldOk = isManifoldOk(verify);
  if (!verify.ok) {
    for (const ve of verify.errors) {
      if (!errors.includes(ve)) errors.push(ve);
    }
  }

  const evalT0 = performance.now();
  let evalResult;
  try {
    evalResult = compiled.evalResult ?? core.evaluateDoc(compiled.doc, 1);
  } catch (err) {
    evalResult = { ok: false, bodies: [] };
    errors.push(formatErrorMessage(err));
  }
  const evalMs = compiled.evalResult ? 0 : Number((performance.now() - evalT0).toFixed(3));
  if (!evalResult.ok || evalResult.bodies.length === 0) {
    errors.push('Failed to evaluate solid bodies for rendering.');
  }
  const bodies = evalResult.ok ? evalResult.bodies : [];
  const skipStaticBaseClearance = Boolean(options.skipClearance || bodies.length > 400);
  const clearanceT0 = performance.now();
  let clearance = { overlappingPairs: [], totalInterferenceVolumeMm3: 0, minClearanceMm: null };
  if (!skipStaticBaseClearance && bodies.length >= 2) {
    try {
      clearance = core.analyzeBarocadAssemblyClearance(compiled, { maxDistanceMm: 2.0 });
    } catch (err) {
      errors.push(formatErrorMessage(err));
    }
  }
  const clearanceMs = Number((performance.now() - clearanceT0).toFixed(3));
  if (skipStaticBaseClearance && bodies.length >= 2 && !options.motion) {
    const reason = options.skipClearance ? '--skip-clearance' : `${bodies.length} bodies > 400`;
    warnings.push(`Static pairwise assembly clearance skipped (${reason}).`);
  }
  let interferenceCount = clearance.overlappingPairs.length;
  let totalInterferenceVolumeMm3 = Number(clearance.totalInterferenceVolumeMm3.toFixed(6));
  let minClearanceMm = clearance.minClearanceMm === null ? null : Number(clearance.minClearanceMm.toFixed(6));
  const clearanceWarning = formatClearanceInterferenceWarning(clearance, totalInterferenceVolumeMm3);
  if (clearanceWarning) warnings.push(clearanceWarning);
  for (const ov of (clearance.coplanarOverlaps ?? [])) {
    warnings.push(`Coplanar overlap (z-fighting) between "${ov.bodyA}" and "${ov.bodyB}" on plane ${ov.plane.axis}=${Number(ov.plane.offset.toFixed(3))} (${ov.areaMm2.toFixed(2)} mm^2).`);
  }

  const renderT0 = performance.now();
  let renderResult = null;
  let assemblyVideo = null;
  const cpuMode = options.cpuMode ?? DEFAULT_CPU_MODE;
  const renderBodies = attachSmoothRenderBodies(core, compiled, bodies, options.backend !== 'cpu');
  if (renderBodies.length > 0) {
    if (options.assembleVideo) {
      const scenePayload = buildScenePayload(compiled, renderBodies, renderStyle);
      assemblyVideo = await renderAssemblyVideo({
        core,
        compiled,
        bodies: renderBodies,
        scenePayload,
        width: options.width,
        height: options.height,
        outDir,
        videoPath: options.assembleVideo,
        fps: options.videoFps ?? DEFAULT_VIDEO_FPS,
        durationSec: options.videoDuration ?? DEFAULT_VIDEO_DURATION,
        dofAperture: options.dofAperture ?? DEFAULT_DOF_APERTURE,
        deps: {
          findChromeBinary,
          loadPlaywrightChromium,
          loadGpuViewerBundle,
          buildHarnessHtml,
          buildViewerRigConfig,
          hexToRgb,
        },
      });
      if (assemblyVideo.warnings.length > 0) warnings.push(...assemblyVideo.warnings);
      for (const kf of assemblyVideo.keyframes) {
        if (!(kf.nonBackgroundRatio > MIN_NON_BACKGROUND_RATIO)) {
          errors.push(`Assembly video keyframe t=${kf.t} appears blank (nonBackgroundRatio=${kf.nonBackgroundRatio} <= ${MIN_NON_BACKGROUND_RATIO}).`);
        }
      }
    } else if (options.backend === 'cpu') {
      renderResult = await renderWithCpuFallback(core, compiled, renderBodies, viewNames, options.width, options.height, outDir, 'requested cpu backend', cpuMode, options.cpuTheme, Boolean(options.mask), activeViewSpecs, { isolateTargets: options.isolateTargets, ghostOpacity: options.ghostOpacity });
    } else {
      const scenePayload = buildScenePayload(compiled, renderBodies, renderStyle, options.bg, {
        isolateTargets: options.isolateTargets, ghostOpacity: options.ghostOpacity, floor: options.floor, sectionOutline: options.sectionOutline, edgeBevelMm: options.edgeBevelMm,
      });
      try {
        renderResult = await renderWithWebGpu(scenePayload, viewNames, options.width, options.height, outDir, {
          mask: Boolean(options.mask), pathTrace: Boolean(options.pathTrace), ptSamples: options.ptSamples, aoStrength: options.aoStrength, dofAperture: options.dofAperture ?? DEFAULT_DOF_APERTURE, viewSpecs: activeViewSpecs,
        });
      } catch (err) {
        if (err instanceof ExplicitOverrideError || options.backend === 'webgpu' || options.pathTrace) throw err;
        const reason = err instanceof Error ? err.message : String(err);
        renderResult = await renderWithCpuFallback(core, compiled, renderBodies, viewNames, options.width, options.height, outDir, reason, cpuMode, options.cpuTheme, Boolean(options.mask), activeViewSpecs, { isolateTargets: options.isolateTargets, ghostOpacity: options.ghostOpacity });
      }
    }
    if (renderResult) {
      if (Array.isArray(renderResult.warnings) && renderResult.warnings.length > 0) warnings.push(...renderResult.warnings);
      for (const view of renderResult.views) {
        if (!(view.nonBackgroundRatio > MIN_NON_BACKGROUND_RATIO)) {
          errors.push(`View "${view.name}" appears blank (nonBackgroundRatio=${view.nonBackgroundRatio} <= ${MIN_NON_BACKGROUND_RATIO}).`);
        }
      }
    }
  }
  const renderMs = Number((performance.now() - renderT0).toFixed(3));
  let motion = null;
  if (options.motion) {
    motion = await runMotionVerification({
      core,
      source,
      filename: basename(absInput),
      compiled,
      outDir,
      frameCount: options.motionFrames ?? DEFAULT_MOTION_FRAMES,
      motionView: options.motionView ?? DEFAULT_MOTION_VIEW,
      width: options.width,
      height: options.height,
      backend: options.backend,
      cpuMode,
      skipClearance: Boolean(options.skipClearance),
      staticBaseline: { compiled, bodies, manifoldOk, clearance: skipStaticBaseClearance ? null : clearance },
      deps: {
        findChromeBinary,
        loadPlaywrightChromium,
        loadGpuViewerBundle,
        buildHarnessHtml,
        buildScenePayload: (c, b) => buildScenePayload(c, b, renderStyle, options.bg),
        defaultPalette: DEFAULT_PALETTE,
        renderMotionWithCpuStudio,
        hexToRgb,
        cpuTheme: options.cpuTheme,
        decodePngToRgba,
        computeNonBackgroundRatio,
        viewSpecs: activeViewSpecs,
        isExplicitOverrideError: (err) => err instanceof ExplicitOverrideError,
      },
    });
    if (Array.isArray(motion.warnings) && motion.warnings.length > 0) {
      warnings.push(...motion.warnings);
    }
    if (skipStaticBaseClearance && motion.frames[0] && !motion.frames[0].clearanceSkipped && motion.frames[0].interferenceCount !== null) {
      interferenceCount = motion.frames[0].interferenceCount;
      totalInterferenceVolumeMm3 = motion.frames[0].interferenceVolumeMm3 ?? 0;
      minClearanceMm = interferenceCount > 0 ? 0 : null;
      const reason = options.skipClearance ? '--skip-clearance' : `${bodies.length} bodies > 400`;
      warnings.push(`Static base clearance skipped (${reason}) for --motion run; reporting articulating motion interference from frame 0.`);
    }
    if (motion.effectiveCleanStrokeRatio !== null && motion.effectiveCleanStrokeRatio < 1) {
      warnings.push(`Motion sweep clean-stroke ratio: ${(motion.effectiveCleanStrokeRatio * 100).toFixed(1)}% (${motion.frameCount} frames).`);
    }
  }
  let tour = null;
  if (options.tour && renderBodies.length > 0) {
    tour = await runTourVerification({
      core, source, filename: basename(absInput), compiled, bodies: renderBodies, outDir,
      tourName: options.tourName ?? '', tourVideo: options.tourVideo ?? '',
      width: options.width, height: options.height, backend: options.backend,
      cpuMode, cpuTheme: options.cpuTheme, renderStyle, bg: options.bg,
      pathTrace: Boolean(options.pathTrace), ptSamples: options.ptSamples, aoStrength: options.aoStrength,
      deps: {
        findChromeBinary, loadPlaywrightChromium, loadGpuViewerBundle, buildHarnessHtml, buildViewerRigConfig,
        buildScenePayload, defaultPalette: DEFAULT_PALETTE, hexToRgb, decodePngToRgba, computeNonBackgroundRatio,
        readFileSync, viewSpecs: activeViewSpecs, isExplicitOverrideError: (err) => err instanceof ExplicitOverrideError,
      },
    });
    if (Array.isArray(tour.warnings) && tour.warnings.length > 0) warnings.push(...tour.warnings);
  }

  const diagSeen = new Set();
  const diagnostics = [];
  const pushDiag = (d) => {
    if (!d || typeof d.message !== 'string' || diagSeen.has(d.message)) return;
    diagSeen.add(d.message);
    diagnostics.push(d);
  };
  for (const d of (verify.diagnostics ?? [])) pushDiag(d);
  if (typeof core.classifyBarocadError === 'function') {
    for (const msg of errors) {
      if (!diagSeen.has(msg)) pushDiag(core.classifyBarocadError(msg, { source }));
    }
  }
  for (const d of (compiled.warningDiagnostics ?? [])) pushDiag(d);
  if (typeof core.classifyBarocadWarning === 'function') {
    for (const msg of warnings) {
      if (!diagSeen.has(msg)) pushDiag(core.classifyBarocadWarning(msg, { source }));
    }
  }
  const report = {
    ok: errors.length === 0 && verify.ok && manifoldOk,
    input: absInput,
    backend: assemblyVideo?.backend ?? renderResult?.backend ?? 'none',
    cpuMode: renderResult?.backend === 'cpu-fallback' ? (renderResult.cpuMode ?? cpuMode) : cpuMode,
    ...(options.cpuTheme ? { cpuTheme: options.cpuTheme } : {}),
    ...(options.mask ? { maskFiles: (renderResult?.views ?? []).map((v) => v.maskPath).filter(Boolean) } : {}),
    renderStyle,
    pathTrace: Boolean(options.pathTrace),
    ...(options.pathTrace ? { ptSamples: options.ptSamples ?? 32 } : {}),
    fallbackReason: renderResult?.fallbackReason ?? null,
    adapterInfo: assemblyVideo?.adapterInfo ?? renderResult?.adapterInfo ?? null,
    compileMs,
    evalMs,
    roundTripMs,
    clearanceMs,
    renderMs,
    bodyCount: bodies.length,
    manifoldOk,
    roundTripVolRelErr: verify.roundTripVolRelErr,
    interferenceCount,
    totalInterferenceVolumeMm3,
    minClearanceMm,
    ...summarizeClearanceMetrics(clearance),
    ...summarizeDeferredClearance(clearance),
    ...summarizeSkippedBlends(compiled),
    ...(Array.isArray(clearance.coplanarOverlaps) && clearance.coplanarOverlaps.length > 0 ? { coplanarOverlaps: clearance.coplanarOverlaps } : {}),
    views: renderResult?.views ?? [],
    contactSheetPath: assemblyVideo?.contactSheetPath ?? renderResult?.contactSheetPath ?? null,
    ...(assemblyVideo ? { assemblyVideo } : {}),
    ...(motion ? { motion } : {}),
    ...(tour ? { tour } : {}),
    errors,
    warnings,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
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
        + `warnings=${report.warnings.length} compile=${report.compileMs}ms eval=${report.evalMs ?? 0}ms rt=${report.roundTripMs ?? 0}ms clear=${report.clearanceMs ?? 0}ms render=${report.renderMs}ms views=[${viewsSummary}]`,
      );
      if (report.contactSheetPath) console.log(`contact-sheet: ${report.contactSheetPath}`);
      if (report.warnings.length > 0) console.log(`warnings: ${report.warnings.join(' | ')}`);
      if (report.errors.length > 0) console.error(`errors: ${report.errors.join(' | ')}`);
    }
    if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    if (args.json) {
      const formatted = formatErrorMessage(err);
      console.error(formatted);
      console.log(JSON.stringify({
        ok: false,
        input: resolve(args.input),
        backend: 'none',
        compileMs: 0,
        evalMs: 0,
        roundTripMs: 0,
        clearanceMs: 0,
        renderMs: 0,
        bodyCount: 0,
        manifoldOk: false,
        roundTripVolRelErr: null,
        interferenceCount: 0,
        totalInterferenceVolumeMm3: 0,
        minClearanceMm: null,
        views: [],
        contactSheetPath: null,
        errors: [formatted],
        warnings: [],
      }));
      process.exitCode = 1;
      return;
    }
    throw err;
  } finally {
    disposeCachedCoreBundle();
  }
}

const isCliEntry = (() => {
  if (!process.argv[1]) return false;
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
})();
if (isCliEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}

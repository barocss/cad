/**
 * Declarative `tour:` multi-step 3D storyboard & video renderer for `scripts/barocad-gpu-verify.mjs` (#5894).
 * Reuses `@barocss/gpu` WebGPU PBR/PathTrace, section cut-edge outline, Ghost Isolate, dotted floor,
 * and 3D leader-line callouts to render `tour/step-XX.png`, `tour/storyboard.png`, `tour/manifest.json`,
 * and optional `tour/tour.mp4` crossfade video.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { findFfmpegBinary } from './barocad-assemble-video.mjs';
import { serializeCalloutOverlaySource } from './barocad-callout-overlay.mjs';
import { renderWithCpuMode } from './barocad-cpu-render.mjs';
import { DEFAULT_PERSP_FILL, dirFromAzEl, orthonormalizeUp, resolveViewFill, VIEW_SPECS } from './barocad-gpu-view-specs.mjs';
import { rewriteBarocadParamValues, stitchMotionContactSheetPng } from './barocad-motion-verify.mjs';

const TOUR_EXTRA_VIEWS = Object.freeze({
  side: VIEW_SPECS.right,
  'hero-low': {
    label: 'HERO LOW',
    dir: [0.82, -0.48, 0.22],
    up: [0, 0, 1],
    projection: 'perspective',
    fovY: 32,
  },
});

export function selectTourSpec(compiled, tourName = '') {
  let tours = Array.isArray(compiled?.tours) ? compiled.tours : [];
  if (tours.length === 0) {
    const raw = compiled?.doc?.render?.materials?.['barocad:tours'];
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) tours = parsed;
      } catch { /* ignore malformed metadata */ }
    }
  }
  if (tours.length === 0) {
    throw new Error('No tour: block declared in BaroCAD script (add a `tour:` block with `step "<title>":` entries to use --tour).');
  }
  if (!tourName) return tours[0];
  const found = tours.find((t) => t.name === tourName);
  if (!found) {
    const avail = tours.map((t) => t.name).join(', ');
    throw new Error(`Tour "${tourName}" not found (available tours: ${avail}).`);
  }
  return found;
}

export function resolveTourStepViewSpec(cameraSpec, baseViewSpecs = VIEW_SPECS) {
  const defaultIso = baseViewSpecs.iso ?? VIEW_SPECS.iso;
  if (!cameraSpec || typeof cameraSpec !== 'object') {
    return { ...defaultIso, fill: DEFAULT_PERSP_FILL };
  }
  const zoom = typeof cameraSpec.zoom === 'number' && Number.isFinite(cameraSpec.zoom) ? cameraSpec.zoom : 1;
  const fovY = typeof cameraSpec.fov === 'number' && Number.isFinite(cameraSpec.fov) ? cameraSpec.fov : undefined;

  if (cameraSpec.pos && cameraSpec.target) {
    const dx = cameraSpec.pos[0] - cameraSpec.target[0];
    const dy = cameraSpec.pos[1] - cameraSpec.target[1];
    const dz = cameraSpec.pos[2] - cameraSpec.target[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const dir = [dx / len, dy / len, dz / len];
    return {
      label: 'CUSTOM',
      dir,
      up: Math.abs(dir[2]) < 0.999 ? orthonormalizeUp([0, 0, 1], dir, 'tour') : [1, 0, 0],
      projection: 'perspective',
      fovY: fovY ?? 36,
      fill: Math.min(0.95, Math.max(0.25, DEFAULT_PERSP_FILL * zoom)),
      pos: [...cameraSpec.pos],
      target: [...cameraSpec.target],
    };
  }

  if (typeof cameraSpec.az === 'number' || typeof cameraSpec.el === 'number') {
    const az = typeof cameraSpec.az === 'number' ? cameraSpec.az : 35;
    const el = typeof cameraSpec.el === 'number' ? cameraSpec.el : 28;
    const dir = dirFromAzEl(az, el);
    return {
      label: `AZ ${az}° EL ${el}°`,
      dir,
      up: Math.abs(dir[2]) < 0.999 ? orthonormalizeUp([0, 0, 1], dir, 'tour') : [1, 0, 0],
      projection: 'perspective',
      fovY: fovY ?? 36,
      fill: Math.min(0.95, Math.max(0.25, DEFAULT_PERSP_FILL * zoom)),
      ...(cameraSpec.target ? { target: [...cameraSpec.target] } : {}),
    };
  }

  const presetKey = typeof cameraSpec.view === 'string' ? cameraSpec.view.toLowerCase() : 'iso';
  const base = baseViewSpecs[presetKey] ?? TOUR_EXTRA_VIEWS[presetKey] ?? defaultIso;
  const baseFill = resolveViewFill(base);
  return {
    ...base,
    ...(fovY !== undefined ? { fovY } : {}),
    fill: Math.min(0.95, Math.max(0.25, baseFill * zoom)),
    ...(cameraSpec.target ? { target: [...cameraSpec.target] } : {}),
  };
}

export function buildTourStepPlans(core, source, filename, baseCompiled, baseBodies, tour, options) {
  const paramCache = new Map();
  paramCache.set('{}', { compiled: baseCompiled, bodies: baseBodies });

  const plans = [];
  for (let i = 0; i < tour.steps.length; i++) {
    const step = tour.steps[i];
    const paramKey = step.params && Object.keys(step.params).length > 0
      ? JSON.stringify(Object.entries(step.params).sort(([a], [b]) => a.localeCompare(b)))
      : '{}';

    let entry = paramCache.get(paramKey);
    if (!entry) {
      const stepSource = rewriteBarocadParamValues(source, step.params, { canonicalUnits: true });
      const stepCompiled = core.compileBarocad(stepSource, `${filename}#tour-step-${i + 1}`);
      if (!stepCompiled.ok) {
        const msg = (stepCompiled.errors ?? ['Unknown compile error']).join('; ');
        throw new Error(`Tour step ${i + 1} ("${step.title}") failed to compile with param overrides ${paramKey}: ${msg}`);
      }
      const stepEval = stepCompiled.evalResult ?? core.evaluateDoc(stepCompiled.doc, 1);
      if (!stepEval.ok || stepEval.bodies.length === 0) {
        throw new Error(`Tour step ${i + 1} ("${step.title}") evaluated to 0 solid bodies.`);
      }
      entry = { compiled: stepCompiled, bodies: stepEval.bodies };
      paramCache.set(paramKey, entry);
    }

    const resolvedStep = entry.compiled === baseCompiled
      ? step
      : (selectTourSpec(entry.compiled, tour.name).steps[i] ?? step);

    const scenePayload = options.buildScenePayload(entry.compiled, entry.bodies, {
      ...(resolvedStep.section !== undefined ? { section: resolvedStep.section } : {}),
      ...(resolvedStep.isolate !== undefined ? { isolate: resolvedStep.isolate } : {}),
      ...(resolvedStep.floor !== undefined ? { floor: resolvedStep.floor } : {}),
      ...(Array.isArray(resolvedStep.callouts) ? { callouts: resolvedStep.callouts } : {}),
    });
    const viewSpec = resolveTourStepViewSpec(resolvedStep.camera, options.viewSpecs);
    const slug = `step-${String(i + 1).padStart(2, '0')}`;
    plans.push({
      index: i + 1,
      slug,
      title: resolvedStep.title,
      caption: resolvedStep.caption ?? '',
      duration: resolvedStep.duration ?? 3,
      params: step.params ?? null,
      section: resolvedStep.section ?? null,
      isolate: resolvedStep.isolate ?? null,
      floor: resolvedStep.floor ?? null,
      callouts: resolvedStep.callouts ?? [],
      camera: resolvedStep.camera ?? null,
      viewSpec,
      compiled: entry.compiled,
      bodies: entry.bodies,
      scenePayload,
    });
  }
  return plans;
}

async function renderTourWithWebGpu(plans, width, height, tourDir, renderOpts, deps) {
  const chromePath = deps.findChromeBinary();
  if (!chromePath) throw new Error('Chrome/Chromium binary not found for WebGPU tour rendering.');
  const chromium = deps.loadPlaywrightChromium();
  if (!chromium) throw new Error('Playwright package could not be resolved for WebGPU tour rendering.');

  const viewerBundle = await deps.loadGpuViewerBundle();
  const overlayBundle = Buffer.from(serializeCalloutOverlaySource(), 'utf8');
  const firstStudio = plans[0].scenePayload.studio;
  const html = deps.buildHarnessHtml(width, height, firstStudio.background);
  const bgRgb = deps.hexToRgb(firstStudio.background);

  const stepPayloadBufs = plans.map((p) => {
    const rig = deps.buildViewerRigConfig(p.scenePayload.studio, {
      ...(renderOpts.aoStrength !== undefined ? { aoStrength: renderOpts.aoStrength } : {}),
    });
    return Buffer.from(JSON.stringify({ ...p.scenePayload, rig, viewSpec: p.viewSpec }), 'utf8');
  });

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
    const sm = /^\/step-(\d+)\.json$/.exec(req.url ?? '');
    if (sm) {
      const idx = Number(sm[1]);
      if (idx >= 0 && idx < stepPayloadBufs.length) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(stepPayloadBufs[idx]);
        return;
      }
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
    browser = await chromium.launch({ executablePath: chromePath, headless: true, args: launchArgs });
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err)}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

    const rendered = await page.evaluate(async (opts) => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable in headless Chromium.');
      const adapterInfo = adapter.info
        ? { vendor: adapter.info.vendor ?? '', architecture: adapter.info.architecture ?? '', description: adapter.info.description ?? '' }
        : {};
      const { createViewer, productGroundShadow, studioEnvironment, studioEnvironmentHdr, PROCEDURAL_SURFACE_FINISHES } = await import('/gpu-viewer.js');
      const { matchesIsolateTarget, fitBoxToCamera, drawCalloutOverlay } = await import('/overlay.js');

      const canvas = document.getElementById('viewport');
      canvas.width = opts.width;
      canvas.height = opts.height;
      const scratch = document.createElement('canvas');
      scratch.width = opts.width;
      scratch.height = opts.height;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      const aspect = opts.width / Math.max(1, opts.height);
      const stepOutputs = [];

      for (let si = 0; si < opts.stepMeta.length; si++) {
        const meta = opts.stepMeta[si];
        const sceneData = await (await fetch(`/step-${si}.json`)).json();
        const studio = sceneData.studio;
        const isProduct = Boolean(studio.isStudio || studio.renderStyle === 'product' || studio.renderStyle === 'studio-warm');
        const isWarm = studio.renderStyle === 'studio-warm';
        const usePathTrace = Boolean(opts.pathTrace);

        const viewer = await createViewer(canvas, {
          antialias: true,
          pixelRatio: 1,
          background: studio.background,
          renderStyle: studio.renderStyle,
        });
        try {
          const envTex = (isWarm || (isProduct && !usePathTrace)) ? null : viewer.createTexture(studioEnvironment(studio.envPreset, 512), { srgb: true, mipmaps: true });
          const baseEnv = envTex ? { ...sceneData.rig.environment, map: envTex } : sceneData.rig.environment;
          viewer.environment = usePathTrace
            ? { ...baseEnv, toneMapping: 'agx', exposure: isWarm ? 0.78 : isProduct ? 1.05 : baseEnv.exposure, mapIntensity: isWarm ? 1.0 : isProduct ? 1.15 : 1.0 }
            : baseEnv;
          viewer.lights = (usePathTrace && isWarm) ? [] : sceneData.rig.lights;
          viewer.grid = { visible: false };

          const isolateTargets = sceneData.isolate?.targets ?? null;
          const ghostOpacity = sceneData.isolate?.ghostOpacity ?? 0.14;
          for (const body of sceneData.bodies) {
            const isGhost = Boolean(isolateTargets && !matchesIsolateTarget(body.id, isolateTargets));
            viewer.add(
              {
                positions: new Float64Array(body.positions),
                ...(body.normals ? { normals: new Float32Array(body.normals) } : {}),
                indices: new Uint32Array(body.indices),
              },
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
                        ...(body.clearcoat > 0 ? { clearcoat: body.clearcoat, clearcoatRoughness: 0.08 } : {}),
                        ...(body.emissive > 0 ? { emissive: body.emissive } : {}),
                        ...(body.emissiveColor ? { emissiveColor: body.emissiveColor } : {}),
                        ...(body.transmission > 0 ? { transmission: body.transmission } : {}),
                        ...(body.ior !== undefined ? { ior: body.ior } : {}),
                        ...(body.film > 0 ? { film: body.film } : {}),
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
            );
            if (!isGhost && studio.edgeOverlay && body.edgeSegments && body.edgeSegments.length >= 6) {
              viewer.add(
                { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
                { material: { color: studio.edgeColor, unlit: true, lineWidth: studio.isBright ? 1.2 : 0.9, opacity: studio.isBright ? 0.85 : 0.45 } },
              );
            }
          }

          const unclippedBounds = viewer.sceneBounds();
          if (sceneData.section) viewer.clipPlane = sceneData.section;
          const bounds = unclippedBounds ?? viewer.sceneBounds();
          if (!bounds) throw new Error(`Tour step ${si + 1} has empty bounds.`);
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
          if (!usePathTrace && sceneData.rig.shadowCatcher && floorMode !== 'none') {
            const catcher = productGroundShadow(bounds, sceneData.rig.shadowCatcher);
            viewer.add(catcher.geometry, catcher.options);
          }

          const view = sceneData.viewSpec;
          viewer.camera.projection = view.projection;
          viewer.camera.fovY = view.fovY;
          if (Array.isArray(view.pos) && Array.isArray(view.target)) {
            viewer.camera.up = view.up;
            viewer.camera.position = view.pos;
            viewer.camera.target = view.target;
          } else {
            const len = Math.hypot(view.dir[0], view.dir[1], view.dir[2]) || 1;
            const unitDir = [view.dir[0] / len, view.dir[1] / len, view.dir[2] / len];
            fitBoxToCamera(viewer.camera, bounds, unitDir, view.up, aspect, view.fill ?? 0.84);
            if (Array.isArray(view.target)) {
              const oldT = viewer.camera.target;
              const dx = view.target[0] - oldT[0], dy = view.target[1] - oldT[1], dz = view.target[2] - oldT[2];
              viewer.camera.target = view.target;
              viewer.camera.position = [viewer.camera.position[0] + dx, viewer.camera.position[1] + dy, viewer.camera.position[2] + dz];
            }
          }

          let img;
          if (usePathTrace) {
            const cb = viewer.camera.basis();
            const useCatcher = floorMode !== 'none' && (isWarm || floorMode === 'dots');
            const ptOpts = useCatcher
              ? { width: opts.width, height: opts.height, bounces: 12, ...(isWarm ? { hdrEnvironment: studioEnvironmentHdr('studio-warm', 512) } : {}), shadowCatcher: { height: bounds.min[2] - 0.02, normal: [0, 0, 1], opacity: isWarm ? 0.54 : 0.38, radius: diag * 1.45, center: [0.5 * (bounds.min[0] + bounds.max[0]), 0.5 * (bounds.min[1] + bounds.max[1]), bounds.min[2]], color: studio.isBright ? [0.10, 0.095, 0.088] : [0.02, 0.02, 0.03], keyDir: [-cb.right[0] * 0.42 - cb.forward[0] * 0.28 + cb.up[0] * 0.86, -cb.right[1] * 0.42 - cb.forward[1] * 0.28 + cb.up[1] * 0.86, -cb.right[2] * 0.42 - cb.forward[2] * 0.28 + cb.up[2] * 0.86], keySpread: 0.62, keyWeight: 0.30 } }
              : { width: opts.width, height: opts.height, bounces: 12, ...(isWarm ? { hdrEnvironment: studioEnvironmentHdr('studio-warm', 512) } : {}) };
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

          let nonBg = 0;
          const totalPx = opts.width * opts.height;
          for (let p = 0; p < totalPx * 4; p += 4) {
            if (Math.abs(img[p] - opts.bgRgb[0]) > 8 || Math.abs(img[p + 1] - opts.bgRgb[1]) > 8 || Math.abs(img[p + 2] - opts.bgRgb[2]) > 8) {
              nonBg++;
            }
          }
          if (Array.isArray(sceneData.callouts) && sceneData.callouts.length > 0) {
            drawCalloutOverlay(sctx, sceneData.callouts, {
              projection: viewer.camera.projection,
              position: viewer.camera.position,
              target: viewer.camera.target,
              up: viewer.camera.up,
              fovY: viewer.camera.fovY,
              orthoHalfHeight: viewer.camera.orthoHalfHeight,
            }, opts.width, opts.height, Boolean(studio.isBright));
          }
          stepOutputs.push({
            index: meta.index,
            slug: meta.slug,
            title: meta.title,
            caption: meta.caption,
            dataUrl: scratch.toDataURL('image/png'),
            nonBackgroundRatio: nonBg / Math.max(1, totalPx),
            isBright: Boolean(studio.isBright),
            background: studio.background,
          });
        } finally {
          viewer.dispose();
        }
      }

      // Composite publication-grade storyboard grid with step badges and captions.
      const cols = stepOutputs.length <= 1 ? 1 : Math.min(2, stepOutputs.length);
      const rows = Math.ceil(stepOutputs.length / cols);
      const sheet = document.createElement('canvas');
      sheet.width = opts.width * cols;
      sheet.height = opts.height * rows;
      const cctx = sheet.getContext('2d');
      const sheetBright = stepOutputs[0]?.isBright ?? false;
      cctx.fillStyle = stepOutputs[0]?.background ?? '#0f172a';
      cctx.fillRect(0, 0, sheet.width, sheet.height);

      for (let i = 0; i < stepOutputs.length; i++) {
        const so = stepOutputs[i];
        const ox = (i % cols) * opts.width;
        const oy = Math.floor(i / cols) * opts.height;
        const imgEl = new Image();
        await new Promise((resLoad, rejLoad) => { imgEl.onload = resLoad; imgEl.onerror = rejLoad; imgEl.src = so.dataUrl; });
        cctx.drawImage(imgEl, ox, oy, opts.width, opts.height);
        cctx.strokeStyle = sheetBright ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.28)';
        cctx.lineWidth = 2;
        cctx.strokeRect(ox + 1, oy + 1, opts.width - 2, opts.height - 2);

        const headerText = `${String(so.index).padStart(2, '0')} · ${so.title}`;
        cctx.font = '600 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const pillW = Math.min(opts.width - 28, Math.max(96, Math.ceil(cctx.measureText(headerText).width) + 26));
        cctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        cctx.fillRect(ox + 14, oy + 14, pillW, 30);
        cctx.fillStyle = '#38bdf8';
        cctx.fillRect(ox + 14, oy + 14, 4, 30);
        cctx.fillStyle = '#f8fafc';
        cctx.fillText(headerText, ox + 26, oy + 34);

        if (so.caption) {
          const barH = 34;
          cctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
          cctx.fillRect(ox + 2, oy + opts.height - barH - 2, opts.width - 4, barH);
          cctx.font = '400 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
          cctx.fillStyle = '#e2e8f0';
          cctx.fillText(so.caption, ox + 16, oy + opts.height - 14, opts.width - 32);
        }
      }
      return { adapterInfo, stepOutputs, storyboardDataUrl: sheet.toDataURL('image/png') };
    }, {
      width,
      height,
      bgRgb,
      pathTrace: Boolean(renderOpts.pathTrace),
      ptSamples: renderOpts.ptSamples ?? 32,
      stepMeta: plans.map((p) => ({ index: p.index, slug: p.slug, title: p.title, caption: p.caption })),
    });

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU errors during tour render:\n${consoleErrors.join('\n')}`);
    }

    const stepPaths = [];
    const ratios = [];
    for (const so of rendered.stepOutputs) {
      const p = join(tourDir, `${so.slug}.png`);
      writeFileSync(p, Buffer.from(so.dataUrl.slice(so.dataUrl.indexOf(',') + 1), 'base64'));
      stepPaths.push(p);
      ratios.push(Number(so.nonBackgroundRatio.toFixed(6)));
    }
    const storyboardPath = join(tourDir, 'storyboard.png');
    writeFileSync(storyboardPath, Buffer.from(rendered.storyboardDataUrl.slice(rendered.storyboardDataUrl.indexOf(',') + 1), 'base64'));
    return { backend: 'webgpu', adapterInfo: rendered.adapterInfo, stepPaths, ratios, storyboardPath };
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function renderTourWithCpuFallback(core, plans, width, height, tourDir, cpuMode, cpuTheme, deps) {
  const stepPaths = [];
  const ratios = [];
  const decodedTiles = [];
  const labels = [];
  const bgRgb = deps.hexToRgb(plans[0].scenePayload.studio.background);

  for (const plan of plans) {
    const viewName = plan.slug;
    const stepRender = await renderWithCpuMode({
      core,
      compiled: plan.compiled,
      bodies: plan.bodies,
      views: [viewName],
      width,
      height,
      outDir: tourDir,
      fallbackReason: 'tour cpu render',
      cpuMode,
      cpuTheme,
      mask: false,
      deps: {
        viewSpecs: { [viewName]: plan.viewSpec },
        defaultPalette: deps.defaultPalette,
        hexToRgb: deps.hexToRgb,
        decodePngToRgba: deps.decodePngToRgba,
        computeNonBackgroundRatio: deps.computeNonBackgroundRatio,
      },
    });
    const vr = stepRender.views[0];
    stepPaths.push(vr.path);
    ratios.push(vr.nonBackgroundRatio);
    decodedTiles.push(deps.decodePngToRgba(deps.readFileSync(vr.path)));
    labels.push(`${String(plan.index).padStart(2, '0')} ${plan.title.slice(0, 18)}`);
  }

  const storyboardPath = join(tourDir, 'storyboard.png');
  stitchMotionContactSheetPng(decodedTiles, labels, storyboardPath, bgRgb);
  return { backend: 'cpu-fallback', adapterInfo: null, stepPaths, ratios, storyboardPath };
}

function encodeTourVideoWithFfmpeg(stepPaths, plans, outVideoPath, warnings) {
  const ffmpeg = findFfmpegBinary();
  if (!ffmpeg) {
    warnings.push('ffmpeg binary not found; skipped --tour-video MP4 encoding (storyboard.png and step PNGs were generated).');
    return null;
  }
  const args = ['-y'];
  for (let i = 0; i < stepPaths.length; i++) {
    const dur = Math.max(0.5, plans[i].duration ?? 3);
    args.push('-loop', '1', '-t', String(dur), '-i', stepPaths[i]);
  }
  if (stepPaths.length === 1) {
    args.push('-vf', 'format=yuv420p', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24', outVideoPath);
  } else {
    const fadeSec = 0.4;
    const filters = [];
    let prevLabel = '[0:v]';
    let offset = Math.max(0.1, (plans[0].duration ?? 3) - fadeSec);
    for (let i = 1; i < stepPaths.length; i++) {
      const outLabel = i === stepPaths.length - 1 ? '[vout]' : `[v${i}]`;
      filters.push(`${prevLabel}[${i}:v]xfade=transition=fade:duration=${fadeSec}:offset=${offset.toFixed(3)}${outLabel}`);
      prevLabel = outLabel;
      offset += Math.max(0.1, (plans[i].duration ?? 3) - fadeSec);
    }
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24', outVideoPath);
  }
  execFileSync(ffmpeg, args, { stdio: 'pipe' });
  return outVideoPath;
}

export async function runTourVerification({
  core,
  source,
  filename,
  compiled,
  bodies,
  outDir,
  tourName = '',
  tourVideo = '',
  width,
  height,
  backend = 'auto',
  cpuMode = 'studio',
  cpuTheme,
  renderStyle,
  bg,
  pathTrace = false,
  ptSamples = 32,
  aoStrength,
  deps,
}) {
  const tour = selectTourSpec(compiled, tourName);
  const tourDir = join(outDir, 'tour');
  mkdirSync(tourDir, { recursive: true });
  const warnings = [];

  const plans = buildTourStepPlans(core, source, filename, compiled, bodies, tour, {
    buildScenePayload: (c, b, extras) => deps.buildScenePayload(c, b, renderStyle, bg, extras),
    viewSpecs: deps.viewSpecs,
  });

  let renderOut;
  if (backend === 'cpu') {
    renderOut = await renderTourWithCpuFallback(core, plans, width, height, tourDir, cpuMode, cpuTheme, deps);
  } else {
    try {
      renderOut = await renderTourWithWebGpu(plans, width, height, tourDir, { pathTrace, ptSamples, aoStrength }, deps);
    } catch (err) {
      if (deps.isExplicitOverrideError(err) || backend === 'webgpu' || pathTrace) throw err;
      renderOut = await renderTourWithCpuFallback(core, plans, width, height, tourDir, cpuMode, cpuTheme, deps);
    }
  }

  let videoPath = null;
  if (tourVideo) {
    const targetVideoPath = tourVideo === 'auto' ? join(tourDir, 'tour.mp4') : resolve(tourVideo);
    mkdirSync(dirname(targetVideoPath), { recursive: true });
    videoPath = encodeTourVideoWithFfmpeg(renderOut.stepPaths, plans, targetVideoPath, warnings);
  }

  const steps = plans.map((p, i) => ({
    index: p.index,
    title: p.title,
    ...(p.caption ? { caption: p.caption } : {}),
    duration: p.duration,
    imagePath: renderOut.stepPaths[i],
    nonBackgroundRatio: renderOut.ratios[i],
    ...(p.camera ? { camera: p.camera } : {}),
    ...(p.section ? { section: p.section } : {}),
    ...(p.isolate ? { isolate: p.isolate } : {}),
    ...(p.floor ? { floor: p.floor } : {}),
    ...(p.callouts.length > 0 ? { callouts: p.callouts } : {}),
    ...(p.params ? { params: p.params } : {}),
  }));

  const manifest = {
    tourName: tour.name,
    stepCount: steps.length,
    backend: renderOut.backend,
    storyboardPath: renderOut.storyboardPath,
    ...(videoPath ? { videoPath } : {}),
    steps,
  };
  const manifestPath = join(tourDir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    ...manifest,
    manifestPath,
    adapterInfo: renderOut.adapterInfo,
    warnings,
  };
}

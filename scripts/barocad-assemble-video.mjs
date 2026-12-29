/**
 * Headless WebGPU knolling -> staged inside-out assembly -> hero orbit video renderer.
 * Consumes `@barocss/cad-model/assembly` (`computeKnollingLayout`, `computeAssemblySequence`,
 * `evaluateAssemblyPoseAt`, `evaluateAssemblyCameraAt`) and `@barocss/gpu/viewer` Product-PBR
 * + optional dynamic Aperture Bokeh DoF, then encodes H.264 MP4 via `ffmpeg` when available.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_VIDEO_FPS = 24;
export const DEFAULT_VIDEO_DURATION = 6;
export const DEFAULT_DOF_APERTURE = 0;
export const KEYFRAME_FRACTIONS = Object.freeze([0, 0.35, 0.7, 0.95]);
const KEYFRAME_LABELS = Object.freeze(['T=0% KNOLL', 'T=35% ASSEMBLE', 'T=70% ASSEMBLE', 'T=95% ORBIT']);

export function parseVideoFps(raw) {
  const n = Number(String(raw ?? '').trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 60) {
    throw new Error(`Invalid --video-fps "${raw}". Expected integer between 1 and 60.`);
  }
  return n;
}

export function parseVideoDuration(raw) {
  const n = Number(String(raw ?? '').trim());
  if (!Number.isFinite(n) || n < 0.5 || n > 60) {
    throw new Error(`Invalid --video-duration "${raw}". Expected number between 0.5 and 60 seconds.`);
  }
  return n;
}

export function parseDofAperture(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    throw new Error(`Invalid --dof-aperture "${raw}". Expected finite number between 0 and 2.`);
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 2) {
    throw new Error(`Invalid --dof-aperture "${raw}". Expected finite number between 0 and 2.`);
  }
  return n;
}

/**
 * Builds a column-major 4x4 rigid transform matching `knollingSequence.ts`:
 * extrinsic Euler XYZ rotation `Rz(rz) * Ry(ry) * Rx(rx)` around `assembledCenter`,
 * followed by `translation`.
 */
export function buildPoseTransformMatrix(assembledCenter, translation, rotationDeg) {
  const [cx, cy, cz] = assembledCenter;
  const [tx, ty, tz] = translation;
  const deg = Math.PI / 180;
  const rx = rotationDeg[0] * deg;
  const ry = rotationDeg[1] * deg;
  const rz = rotationDeg[2] * deg;
  const cX = Math.cos(rx), sX = Math.sin(rx);
  const cY = Math.cos(ry), sY = Math.sin(ry);
  const cZ = Math.cos(rz), sZ = Math.sin(rz);

  // R = Rz * Ry * Rx (row-major elements r_ij)
  const r00 = cZ * cY;
  const r01 = cZ * sY * sX - sZ * cX;
  const r02 = cZ * sY * cX + sZ * sX;
  const r10 = sZ * cY;
  const r11 = sZ * sY * sX + cZ * cX;
  const r12 = sZ * sY * cX - cZ * sX;
  const r20 = -sY;
  const r21 = cY * sX;
  const r22 = cY * cX;

  const ox = cx + tx - (r00 * cx + r01 * cy + r02 * cz);
  const oy = cy + ty - (r10 * cx + r11 * cy + r12 * cz);
  const oz = cz + tz - (r20 * cx + r21 * cy + r22 * cz);

  return [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    ox, oy, oz, 1,
  ];
}

export function unionKnollingBounds(a, b, floorZ) {
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2], floorZ),
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2]),
    ],
  };
}

const CARDINAL_AXIS_VEC = Object.freeze({
  x: Object.freeze([1, 0, 0]),
  y: Object.freeze([0, 1, 0]),
  z: Object.freeze([0, 0, 1]),
});

function inferSubassemblyPrefix(name) {
  if (typeof name !== 'string') return undefined;
  const dot = name.indexOf('.');
  return dot > 0 ? name.slice(0, dot) : undefined;
}

function mapMateHints(compiled) {
  const rawMates = Array.isArray(compiled?.mates) ? compiled.mates : [];
  const hints = [];
  for (const m of rawMates) {
    const bodyA = m?.partA ?? m?.bodyA;
    const bodyB = m?.partB ?? m?.bodyB;
    if (typeof bodyA !== 'string' || typeof bodyB !== 'string' || !bodyA || !bodyB) continue;
    const axis = typeof m.axis === 'string' && CARDINAL_AXIS_VEC[m.axis]
      ? [...CARDINAL_AXIS_VEC[m.axis]]
      : Array.isArray(m.axis) && m.axis.length === 3
        ? [m.axis[0], m.axis[1], m.axis[2]]
        : undefined;
    hints.push({
      bodyA,
      bodyB,
      ...(typeof m.kind === 'string' ? { kind: m.kind } : {}),
      ...(axis ? { axis } : {}),
    });
  }
  return hints;
}

function summarizeAssemblySteps(sequence) {
  if (!Array.isArray(sequence?.steps)) return undefined;
  const stageCounts = {};
  let maxWaveDepth = 0;
  let threadedFastenerCount = 0;
  for (const st of sequence.steps) {
    stageCounts[st.stage] = (stageCounts[st.stage] ?? 0) + 1;
    if (typeof st.waveDepth === 'number' && st.waveDepth > maxWaveDepth) maxWaveDepth = st.waveDepth;
    if (typeof st.screwTurns === 'number' && st.screwTurns > 0) threadedFastenerCount++;
  }
  const toSummary = (st) => ({
    order: st.order,
    key: st.key,
    name: st.name,
    stage: st.stage,
    waveDepth: st.waveDepth,
    parentIds: st.parentIds,
    insertionAxis: st.insertionAxis,
    screwTurns: st.screwTurns,
  });
  return {
    motionMode: sequence.motionMode ?? 'linear-insert',
    totalSteps: sequence.steps.length,
    maxWaveDepth,
    threadedFastenerCount,
    stageCounts,
    firstSteps: sequence.steps.slice(0, 6).map(toSummary),
    lastSteps: sequence.steps.slice(Math.max(0, sequence.steps.length - 6)).map(toSummary),
  };
}

export function buildAssemblyTimelinePayload(core, compiled, bodies, opts = {}) {
  const fps = opts.fps ?? DEFAULT_VIDEO_FPS;
  const durationSec = opts.durationSec ?? DEFAULT_VIDEO_DURATION;
  const totalFrames = Math.max(2, Math.round(fps * durationSec));
  const docBodies = compiled.doc?.bodies ?? {};
  const appearances = compiled.render?.bodyAppearances ?? {};
  const knollingBodies = bodies.map((body, idx) => {
    const name = docBodies[body.key]?.name ?? body.key;
    const subassemblyId = inferSubassemblyPrefix(name);
    const app = appearances[body.key];
    const transmission = typeof app?.transmission === 'number' && Number.isFinite(app.transmission)
      ? app.transmission
      : undefined;
    return {
      key: body.key,
      name,
      ...(subassemblyId ? { subassemblyId } : {}),
      bounds: {
        min: [body.mesh.bounds.min[0], body.mesh.bounds.min[1], body.mesh.bounds.min[2]],
        max: [body.mesh.bounds.max[0], body.mesh.bounds.max[1], body.mesh.bounds.max[2]],
      },
      ...(typeof body.volume === 'number' && Number.isFinite(body.volume) && body.volume > 0 ? { volumeMm3: body.volume } : {}),
      ...(transmission !== undefined ? { transmission } : {}),
      materialKey: app?.color ?? docBodies[body.key]?.color ?? `mat_${idx}`,
    };
  });

  const mateHints = mapMateHints(compiled);
  const layout = core.computeKnollingLayout(knollingBodies);
  const sequence = core.computeAssemblySequence(
    knollingBodies,
    layout,
    mateHints.length > 0 ? { mates: mateHints } : {},
  );
  const stageSummary = summarizeAssemblySteps(sequence);
  const stepByKey = sequence.byKey;
  const bodyOrder = bodies.map((b) => {
    const step = stepByKey.get(b.key);
    return {
      key: b.key,
      assembledCenter: step ? [...step.assembledCenter] : [0, 0, 0],
    };
  });
  const bodyIndexByKey = new Map(bodyOrder.map((b, i) => [b.key, i]));

  const frames = [];
  for (let k = 0; k < totalFrames; k++) {
    const t = totalFrames > 1 ? k / (totalFrames - 1) : 1;
    const camera = core.evaluateAssemblyCameraAt(sequence, t);
    const poses = core.evaluateAssemblyPoseAt(sequence, t);
    const compactPoses = new Array(bodyOrder.length);
    for (const p of poses) {
      const idx = bodyIndexByKey.get(p.key);
      if (idx === undefined) continue;
      compactPoses[idx] = [
        p.translation[0], p.translation[1], p.translation[2],
        p.rotationDeg[0], p.rotationDeg[1], p.rotationDeg[2],
      ];
    }
    const focusDistance = Math.max(
      1,
      Math.hypot(
        camera.eye[0] - camera.target[0],
        camera.eye[1] - camera.target[1],
        camera.eye[2] - camera.target[2],
      ),
    );
    frames.push({
      index: k,
      t: Number(t.toFixed(6)),
      phase: camera.phase,
      eye: [...camera.eye],
      target: [...camera.target],
      up: [...camera.up],
      focusDistance,
      poses: compactPoses,
    });
  }

  const keyframeIndices = KEYFRAME_FRACTIONS.map((frac) =>
    Math.min(totalFrames - 1, Math.max(0, Math.round(frac * (totalFrames - 1)))),
  );
  const floorBounds = unionKnollingBounds(layout.bounds, layout.assembledBounds, layout.floorZ);

  return {
    fps,
    durationSec,
    totalFrames,
    assembleEndT: sequence.assembleEndT,
    floorZ: layout.floorZ,
    floorBounds,
    bodyCenters: bodyOrder.map((b) => b.assembledCenter),
    keyframeIndices,
    keyframeLabels: [...KEYFRAME_LABELS],
    ...(stageSummary ? { stageSummary } : {}),
    frames,
  };
}

export function findFfmpegBinary() {
  const override = process.env.FFMPEG?.trim();
  if (override) {
    const resolved = resolve(override);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new Error(`Explicit FFMPEG override is missing or not a file: ${resolved}`);
    }
    return resolved;
  }
  const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return probe.status === 0 ? 'ffmpeg' : null;
}

export async function renderAssemblyVideo({
  core,
  compiled,
  bodies,
  scenePayload,
  width,
  height,
  outDir,
  videoPath,
  fps = DEFAULT_VIDEO_FPS,
  durationSec = DEFAULT_VIDEO_DURATION,
  dofAperture = DEFAULT_DOF_APERTURE,
  maxBlurPx = 12,
  deps,
}) {
  const chromePath = deps.findChromeBinary();
  if (!chromePath) throw new Error('Chrome/Chromium binary not found for WebGPU video rendering.');
  const chromium = deps.loadPlaywrightChromium();
  if (!chromium) throw new Error('Playwright package could not be resolved for WebGPU video rendering.');

  const t0 = performance.now();
  const absVideoPath = resolve(videoPath);
  if (existsSync(absVideoPath) && statSync(absVideoPath).isDirectory()) {
    throw new Error(`Output video path is an existing directory: ${absVideoPath}`);
  }
  const ffmpeg = findFfmpegBinary();
  mkdirSync(dirname(absVideoPath), { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const timeline = buildAssemblyTimelinePayload(core, compiled, bodies, { fps, durationSec });
  const viewerBundle = await deps.loadGpuViewerBundle();
  const html = deps.buildHarnessHtml(width, height, scenePayload.studio.background);
  const rigConfig = deps.buildViewerRigConfig(scenePayload.studio);
  const sceneJson = Buffer.from(JSON.stringify({ ...scenePayload, rig: rigConfig }), 'utf8');
  const timelineJson = Buffer.from(JSON.stringify(timeline), 'utf8');
  const bgRgb = deps.hexToRgb(scenePayload.studio.background);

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
    if (req.url === '/timeline.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(timelineJson);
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

  const framesDir = mkdtempSync(join(tmpdir(), 'barocad-assemble-frames-'));
  let browser;
  const consoleErrors = [];
  const warnings = [];
  const frameRatios = [];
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

    await page.exposeFunction('saveAssembleFrame', async (frameIndex, dataUrl) => {
      const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const outPath = join(framesDir, `frame-${String(frameIndex).padStart(4, '0')}.png`);
      writeFileSync(outPath, Buffer.from(b64, 'base64'));
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

    const result = await page.evaluate(async (opts) => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable in headless Chromium.');
      const adapterInfo = adapter.info
        ? {
            vendor: adapter.info.vendor ?? '',
            architecture: adapter.info.architecture ?? '',
            description: adapter.info.description ?? '',
          }
        : {};

      const { createViewer, productGroundShadow, studioEnvironment, PROCEDURAL_SURFACE_FINISHES } = await import('/gpu-viewer.js');
      const [sceneData, timelineData] = await Promise.all([
        fetch('/scene.json').then((r) => r.json()),
        fetch('/timeline.json').then((r) => r.json()),
      ]);
      const studio = sceneData.studio;
      const isProduct = studio.renderStyle === 'product';
      const canvas = document.getElementById('viewport');
      canvas.width = opts.width;
      canvas.height = opts.height;

      const viewer = await createViewer(canvas, {
        antialias: true,
        pixelRatio: 1,
        background: studio.background,
        renderStyle: studio.renderStyle,
      });

      const envTex = isProduct ? null : viewer.createTexture(studioEnvironment(studio.envPreset, 512), { srgb: true, mipmaps: true });
      const baseEnv = envTex ? { ...sceneData.rig.environment, map: envTex } : { ...sceneData.rig.environment };
      viewer.environment = baseEnv;
      viewer.lights = sceneData.rig.lights;
      viewer.grid = { visible: false };

      const meshHandles = [];
      const edgeHandles = [];
      for (const body of sceneData.bodies) {
        const positions = new Float64Array(body.positions);
        const normals = body.normals ? new Float32Array(body.normals) : undefined;
        const indices = new Uint32Array(body.indices);
        const handle = viewer.add(
          { positions, ...(normals ? { normals } : {}), indices },
          {
            material: {
              color: body.color,
              metallic: body.metallic,
              roughness: body.roughness,
              opacity: body.opacity,
              ...(body.clearcoat > 0 ? { clearcoat: body.clearcoat, clearcoatRoughness: 0.08 } : {}),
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
        meshHandles.push(handle);
        if (studio.edgeOverlay && body.edgeSegments && body.edgeSegments.length >= 6) {
          edgeHandles.push(viewer.add(
            { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
            { material: { color: studio.edgeColor, unlit: true, lineWidth: studio.isBright ? 1.2 : 0.9, opacity: studio.isBright ? 0.85 : 0.45 } },
          ));
        } else {
          edgeHandles.push(null);
        }
      }

      if (sceneData.rig.shadowCatcher) {
        const catcher = productGroundShadow(timelineData.floorBounds, sceneData.rig.shadowCatcher);
        viewer.add(catcher.geometry, catcher.options);
      }

      const buildMat = (center, pose) => {
        const [cx, cy, cz] = center;
        const [tx, ty, tz, rxD, ryD, rzD] = pose;
        const deg = Math.PI / 180;
        const rx = rxD * deg, ry = ryD * deg, rz = rzD * deg;
        const cX = Math.cos(rx), sX = Math.sin(rx);
        const cY = Math.cos(ry), sY = Math.sin(ry);
        const cZ = Math.cos(rz), sZ = Math.sin(rz);
        const r00 = cZ * cY;
        const r01 = cZ * sY * sX - sZ * cX;
        const r02 = cZ * sY * cX + sZ * sX;
        const r10 = sZ * cY;
        const r11 = sZ * sY * sX + cZ * cX;
        const r12 = sZ * sY * cX - cZ * sX;
        const r20 = -sY;
        const r21 = cY * sX;
        const r22 = cY * cX;
        return new Float64Array([
          r00, r10, r20, 0,
          r01, r11, r21, 0,
          r02, r12, r22, 0,
          cx + tx - (r00 * cx + r01 * cy + r02 * cz),
          cy + ty - (r10 * cx + r11 * cy + r12 * cz),
          cz + tz - (r20 * cx + r21 * cy + r22 * cz),
          1,
        ]);
      };

      const scratch = document.createElement('canvas');
      scratch.width = opts.width;
      scratch.height = opts.height;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      const bgRgb = opts.bgRgb;
      const keySet = new Set(timelineData.keyframeIndices);
      const keyImages = new Map();
      const ratios = [];

      viewer.camera.projection = 'perspective';
      viewer.camera.fovY = 34;

      for (const frame of timelineData.frames) {
        for (let i = 0; i < meshHandles.length; i++) {
          const pose = frame.poses[i];
          if (!pose) continue;
          const m = buildMat(timelineData.bodyCenters[i], pose);
          meshHandles[i].transform = m;
          if (edgeHandles[i]) edgeHandles[i].transform = m;
        }
        viewer.camera.up = frame.up;
        viewer.camera.target = frame.target;
        viewer.camera.position = frame.eye;
        viewer.camera.orthoHalfHeight = undefined;
        if (opts.dofAperture > 0) {
          viewer.environment = {
            ...baseEnv,
            depthOfField: {
              focusDistance: frame.focusDistance,
              aperture: opts.dofAperture,
              maxBlurPx: opts.maxBlurPx,
            },
          };
        }
        viewer.render();
        await new Promise((r) => requestAnimationFrame(r));
        viewer.render();
        sctx.clearRect(0, 0, opts.width, opts.height);
        sctx.drawImage(canvas, 0, 0, opts.width, opts.height);
        const dataUrl = scratch.toDataURL('image/png');
        await window.saveAssembleFrame(frame.index, dataUrl);

        if (keySet.has(frame.index)) {
          keyImages.set(frame.index, dataUrl);
          const img = sctx.getImageData(0, 0, opts.width, opts.height).data;
          let nonBg = 0;
          const totalPx = opts.width * opts.height;
          for (let p = 0; p < totalPx * 4; p += 4) {
            if (
              Math.abs(img[p] - bgRgb[0]) > 8
              || Math.abs(img[p + 1] - bgRgb[1]) > 8
              || Math.abs(img[p + 2] - bgRgb[2]) > 8
            ) {
              nonBg++;
            }
          }
          ratios.push({ index: frame.index, t: frame.t, phase: frame.phase, nonBackgroundRatio: nonBg / Math.max(1, totalPx) });
        }
      }

      // Composite 2x2 keyframe contact sheet (T=0%, 35%, 70%, 95%).
      const cols = 2;
      const rows = 2;
      const sheet = document.createElement('canvas');
      sheet.width = opts.width * cols;
      sheet.height = opts.height * rows;
      const cctx = sheet.getContext('2d');
      cctx.fillStyle = studio.background;
      cctx.fillRect(0, 0, sheet.width, sheet.height);
      for (let i = 0; i < timelineData.keyframeIndices.length; i++) {
        const kIdx = timelineData.keyframeIndices[i];
        const url = keyImages.get(kIdx);
        if (!url) continue;
        const ox = (i % cols) * opts.width;
        const oy = Math.floor(i / cols) * opts.height;
        const imgEl = new Image();
        await new Promise((resLoad, rejLoad) => {
          imgEl.onload = resLoad;
          imgEl.onerror = rejLoad;
          imgEl.src = url;
        });
        cctx.drawImage(imgEl, ox, oy, opts.width, opts.height);
        cctx.strokeStyle = studio.isBright ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.25)';
        cctx.lineWidth = 2;
        cctx.strokeRect(ox + 1, oy + 1, opts.width - 2, opts.height - 2);
        const label = timelineData.keyframeLabels[i] ?? `FRAME ${kIdx}`;
        cctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        cctx.fillRect(ox + 14, oy + 14, 152, 26);
        cctx.fillStyle = '#f8fafc';
        cctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        cctx.fillText(label, ox + 24, oy + 32);
      }
      const contactSheetDataUrl = sheet.toDataURL('image/png');
      viewer.dispose();
      return { adapterInfo, keyframeRatios: ratios, contactSheetDataUrl };
    }, {
      width,
      height,
      bgRgb,
      dofAperture,
      maxBlurPx,
    });

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU errors detected:\n${consoleErrors.join('\n')}`);
    }

    const contactSheetPath = join(outDir, 'assemble-contact-sheet.png');
    const sheetB64 = result.contactSheetDataUrl.slice(result.contactSheetDataUrl.indexOf(',') + 1);
    writeFileSync(contactSheetPath, Buffer.from(sheetB64, 'base64'));
    for (const kr of result.keyframeRatios) {
      frameRatios.push({
        index: kr.index,
        t: kr.t,
        phase: kr.phase,
        nonBackgroundRatio: Number(kr.nonBackgroundRatio.toFixed(6)),
      });
    }

    let encoded = false;
    let videoBytes = 0;
    if (ffmpeg) {
      const proc = spawnSync(ffmpeg, [
        '-y',
        '-framerate', String(fps),
        '-i', join(framesDir, 'frame-%04d.png'),
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        absVideoPath,
      ], { encoding: 'utf8' });
      if (proc.status !== 0) {
        throw new Error(`ffmpeg encoding failed (exit ${proc.status}): ${(proc.stderr || proc.stdout || '').trim()}`);
      }
      encoded = true;
      videoBytes = statSync(absVideoPath).size;
    } else {
      warnings.push('ffmpeg not found in PATH; saved assemble-contact-sheet.png without encoding MP4.');
    }

    return {
      backend: 'webgpu',
      adapterInfo: result.adapterInfo,
      videoPath: encoded ? absVideoPath : null,
      encoded,
      videoBytes,
      fps,
      durationSec,
      totalFrames: timeline.totalFrames,
      dofAperture,
      maxBlurPx: dofAperture > 0 ? maxBlurPx : 0,
      ...(timeline.stageSummary ? { stageSummary: timeline.stageSummary } : {}),
      contactSheetPath,
      keyframes: frameRatios,
      renderMs: Number((performance.now() - t0).toFixed(3)),
      warnings,
    };
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* ignore teardown error so server/temp cleanup still runs */ }
    }
    try {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(resolveClose));
    } catch { /* ignore server teardown error */ }
    try {
      rmSync(framesDir, { recursive: true, force: true });
    } catch { /* ignore temp cleanup error */ }
  }
}

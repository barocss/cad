/**
 * Pure CLI parsing, workspace source resolution, browser binary discovery, and scene payload
 * helpers shared by `scripts/barocad-gpu-verify.mjs`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MOTION_FRAMES,
  DEFAULT_MOTION_VIEW,
  parseMotionFrames,
} from './barocad-motion-verify.mjs';
import {
  DEFAULT_CPU_MODE,
  parseBgMode,
  parseCpuMode,
  parseCpuTheme,
} from './barocad-cpu-render.mjs';
import {
  DEFAULT_RENDER_STYLE,
  parseRenderStyle,
  resolveStudioStyle,
} from './barocad-gpu-style.mjs';
import {
  DEFAULT_DOF_APERTURE,
  DEFAULT_VIDEO_DURATION,
  DEFAULT_VIDEO_FPS,
  parseDofAperture,
  parseVideoDuration,
  parseVideoFps,
} from './barocad-assemble-video.mjs';

import {
  ALLOWED_VIEWS,
  DEFAULT_VIEWS,
  VIEW_SPECS,
  parseViewSpecs,
  parseViewsJson,
  resolveViewsAndSpecs,
} from './barocad-gpu-view-specs.mjs';

export { ALLOWED_VIEWS, DEFAULT_VIEWS, VIEW_SPECS, parseViewSpecs, parseViewsJson, resolveViewsAndSpecs };

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..');

export class ExplicitOverrideError extends Error {}

export const DEFAULT_SIZE = Object.freeze({ width: 800, height: 600 });
export const MIN_NON_BACKGROUND_RATIO = 0.01;
export const DEFAULT_PT_SAMPLES = 32;
export const DEFAULT_AO_STRENGTH = 0.55;

export function parsePtSamples(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new Error(`Invalid --pt-samples "${raw}". Expected integer between 1 and 512.`);
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 512) {
    throw new Error(`Invalid --pt-samples "${raw}". Expected integer between 1 and 512.`);
  }
  return n;
}

export function parseAoStrength(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new Error(`Invalid --ao-strength "${raw}". Expected finite number between 0 and 2.`);
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 2) {
    throw new Error(`Invalid --ao-strength "${raw}". Expected finite number between 0 and 2.`);
  }
  return n;
}

export const DEFAULT_PALETTE = Object.freeze([
  '#94a3b8',
  '#3b82f6',
  '#0ea5e9',
  '#f59e0b',
  '#10b981',
  '#8b5cf6',
  '#ec4899',
  '#64748b',
]);

export const USAGE = [
  'Usage: node scripts/barocad-gpu-verify.mjs <input.barocad> [options]',
  'Options:',
  '  --out <dir>                    Output directory for PNGs and report.json',
  '  --views <v1,v2,...>            Comma-separated presets or inline specs (default: iso,front,right,top)',
  '                                 Presets: iso, front, right, top, back, left, bottom',
  '                                 Inline: name[:az=deg][:el=deg][:dir=x/y/z][:up=x/y/z][:persp|ortho][:fov=deg][:fill=n]',
  '  --views-json <file|json>       JSON array of view objects [{name,dir?,az?,el?,up?,projection?,fovY?,fill?}]',
  '  --size <WxH>                   Render size in pixels (default: 800x600)',
  '  --backend <auto|webgpu|cpu>    Rendering backend (default: auto)',
  '  --cpu-mode <flat|shaded|studio> CPU render mode (default: flat)',
  '  --cpu-theme <light|dark>       Override CPU studio theme (default: from look)',
  '  --bg <light|white|dark>        Backdrop alias for CPU theme & WebGPU background',
  '  --mask                         Emit binary silhouette <view>-mask.png alongside views',
  '  --render-style <cad|product|studio-warm> Visual PBR style preset (default: cad)',
  '  --motion                       Sweep articulated params across keyframes',
  '  --motion-frames <N>            Keyframe count, clamped 2..8 (default: 4)',
  '  --motion-view <view>           View for motion strip (default: iso)',
  '  --assemble-video <out.mp4>     Render knolling -> assembly -> orbit MP4 + contact sheet',
  '  --video-fps <N>                Assembly video framerate, 1..60 (default: 24)',
  '  --video-duration <s>           Assembly video duration in seconds, 0.5..60 (default: 6)',
  '  --dof-aperture <n>             Optional aperture bokeh DoF strength, 0..2 (default: 0)',
  '  --path-trace                   Render via WebGPU hardware path-tracer (À-Trous denoised)',
  '  --pt-samples <N>               Path-trace sample count, 1..512 (default: 32)',
  '  --ao-strength <n>              GTAO crevice shadow strength, 0..2 (default: 0.55 in product)',
  '  --no-ao                        Disable GTAO ambient occlusion',
  '  --skip-clearance               Skip static pairwise assembly clearance checks',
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

export function parseCliArgs(argv) {
  const args = {
    input: '',
    out: '',
    views: [...DEFAULT_VIEWS],
    viewSpecs: { ...VIEW_SPECS },
    width: DEFAULT_SIZE.width,
    height: DEFAULT_SIZE.height,
    backend: 'auto',
    cpuMode: DEFAULT_CPU_MODE,
    cpuTheme: undefined,
    bg: undefined,
    mask: false,
    renderStyle: DEFAULT_RENDER_STYLE,
    motion: false,
    motionFrames: DEFAULT_MOTION_FRAMES,
    motionView: DEFAULT_MOTION_VIEW,
    assembleVideo: '',
    videoFps: DEFAULT_VIDEO_FPS,
    videoDuration: DEFAULT_VIDEO_DURATION,
    dofAperture: DEFAULT_DOF_APERTURE,
    pathTrace: false,
    ptSamples: DEFAULT_PT_SAMPLES,
    aoStrength: undefined,
    skipClearance: false,
    json: false,
    help: false,
  };
  let hasViewsFlag = false;
  let hasViewsJsonFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') { args.help = true; return args; }
    if (token === '--json') { args.json = true; continue; }
    if (token === '--motion') { args.motion = true; continue; }
    if (token === '--mask') { args.mask = true; continue; }
    if (token === '--path-trace') { args.pathTrace = true; continue; }
    if (token === '--no-ao') { args.aoStrength = 0; continue; }
    if (token === '--skip-clearance') { args.skipClearance = true; continue; }
    if (token === '--pt-samples') {
      const val = argv[++i];
      if (val === undefined || val === '' || /^-[a-z-]/i.test(val)) throw new Error('Missing value for --pt-samples.');
      args.ptSamples = parsePtSamples(val);
      continue;
    }
    if (token === '--ao-strength') {
      const val = argv[++i];
      if (val === undefined || val === '' || /^-[a-z-]/i.test(val)) throw new Error('Missing value for --ao-strength.');
      args.aoStrength = parseAoStrength(val);
      continue;
    }
    if (token === '--motion-frames') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --motion-frames.');
      args.motionFrames = parseMotionFrames(val);
      continue;
    }
    if (token === '--motion-view') {
      const val = (argv[++i] ?? '').trim().toLowerCase();
      if (!val || val.startsWith('-')) throw new Error('Missing value for --motion-view.');
      args.motionView = val;
      continue;
    }
    if (token === '--assemble-video') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --assemble-video.');
      args.assembleVideo = val;
      continue;
    }
    if (token === '--video-fps') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --video-fps.');
      args.videoFps = parseVideoFps(val);
      continue;
    }
    if (token === '--video-duration') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --video-duration.');
      args.videoDuration = parseVideoDuration(val);
      continue;
    }
    if (token === '--dof-aperture') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --dof-aperture.');
      args.dofAperture = parseDofAperture(val);
      continue;
    }
    if (token === '--input' || token === '-i') {
      const val = argv[++i]; if (!val || val.startsWith('-')) throw new Error(`Missing value for ${token}.`);
      args.input = val; continue;
    }
    if (token === '--out' || token === '-o') {
      const val = argv[++i]; if (!val || val.startsWith('-')) throw new Error(`Missing value for ${token}.`);
      args.out = val; continue;
    }
    if (token === '--views') {
      const val = argv[++i]; if (!val || val.startsWith('-')) throw new Error('Missing value for --views.');
      const parsed = parseViewSpecs(val);
      args.views = parsed.views;
      args.viewSpecs = parsed.viewSpecs;
      hasViewsFlag = true;
      continue;
    }
    if (token === '--views-json') {
      const val = argv[++i]; if (val === undefined || val === '' || /^-[a-z-]/i.test(val)) throw new Error('Missing value for --views-json.');
      const parsed = parseViewsJson(val);
      args.views = parsed.views;
      args.viewSpecs = parsed.viewSpecs;
      hasViewsJsonFlag = true;
      continue;
    }
    if (token === '--size') {
      const val = argv[++i]; if (!val || val.startsWith('-')) throw new Error('Missing value for --size.');
      const parsed = parseSize(val); args.width = parsed.width; args.height = parsed.height; continue;
    }
    if (token === '--backend') {
      const val = (argv[++i] ?? '').trim().toLowerCase();
      if (val !== 'auto' && val !== 'webgpu' && val !== 'cpu') throw new Error(`Invalid --backend "${val}". Expected auto, webgpu, or cpu.`);
      args.backend = val; continue;
    }
    if (token === '--cpu-mode') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --cpu-mode.');
      args.cpuMode = parseCpuMode(val); continue;
    }
    if (token === '--cpu-theme') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --cpu-theme.');
      args.cpuTheme = parseCpuTheme(val); continue;
    }
    if (token === '--bg') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --bg.');
      args.bg = parseBgMode(val);
      args.cpuTheme = args.bg === 'dark' ? 'dark' : 'light';
      continue;
    }
    if (token === '--render-style') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --render-style.');
      args.renderStyle = parseRenderStyle(val); continue;
    }
    if (token.startsWith('-')) throw new Error(`Unknown option: ${token}`);
    if (args.input) throw new Error(`Unexpected extra positional argument: ${token}`);
    args.input = token;
  }
  if (!args.input) throw new Error('Missing required <input.barocad> path.');
  if (hasViewsFlag && hasViewsJsonFlag) {
    throw new Error('Cannot combine --views and --views-json.');
  }
  if (!args.viewSpecs[args.motionView]) {
    throw new Error(`Unknown --motion-view "${args.motionView}". Allowed: ${ALLOWED_VIEWS.join(', ')} (or a custom view name from --views/--views-json).`);
  }
  if (args.assembleVideo && args.backend === 'cpu') {
    throw new Error('--assemble-video requires WebGPU and cannot be combined with --backend cpu.');
  }
  if (args.pathTrace && args.backend === 'cpu') {
    throw new Error('--path-trace requires WebGPU and cannot be combined with --backend cpu.');
  }
  if (args.pathTrace && args.assembleVideo) {
    throw new Error('--path-trace cannot be combined with --assemble-video.');
  }
  return args;
}

export function loadWorkspaceSourceMap(repoRoot = REPO_ROOT) {
  const exact = new Map();
  const wildcards = [];
  const pkgsDir = join(repoRoot, 'packages');
  for (const dir of readdirSync(pkgsDir)) {
    const pkgDir = resolve(pkgsDir, dir);
    const pkgPath = join(pkgDir, 'package.json');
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
      if (spec.includes('*') && rel.includes('*')) {
        const si = spec.indexOf('*');
        const ri = rel.indexOf('*');
        if (spec.indexOf('*', si + 1) === -1 && rel.indexOf('*', ri + 1) === -1) {
          wildcards.push({
            prefix: spec.slice(0, si),
            suffix: spec.slice(si + 1),
            pkgDir,
            targetPrefix: rel.slice(0, ri),
            targetSuffix: rel.slice(ri + 1),
          });
        }
      } else {
        exact.set(spec, resolve(pkgDir, rel));
      }
    }
  }
  // Match more specific wildcard patterns (e.g. `./*.json`) before catch-all `./*`.
  wildcards.sort((a, b) => (b.prefix.length + b.suffix.length) - (a.prefix.length + a.suffix.length));
  return { exact, wildcards };
}

export function resolveWorkspaceSourceSpec(spec, sourceMap = loadWorkspaceSourceMap()) {
  const exactHit = sourceMap.exact.get(spec);
  if (exactHit) return exactHit;
  for (const wc of sourceMap.wildcards) {
    if (!spec.startsWith(wc.prefix) || !spec.endsWith(wc.suffix)) continue;
    if (spec.length < wc.prefix.length + wc.suffix.length) continue;
    const star = spec.slice(wc.prefix.length, spec.length - wc.suffix.length);
    if (!star || star.includes('\0') || star.includes('\\') || star.startsWith('/') || star.split('/').includes('..')) {
      continue;
    }
    const base = resolve(wc.pkgDir, `${wc.targetPrefix}${star}${wc.targetSuffix}`);
    const relToPkg = relative(wc.pkgDir, base);
    if (!relToPkg || relToPkg.startsWith('..') || isAbsolute(relToPkg)) continue;
    const candidates = extname(base)
      ? [base]
      : [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, join(base, 'index.ts')];
    for (const candidate of candidates) {
      const relCand = relative(wc.pkgDir, candidate);
      if (!relCand || relCand.startsWith('..') || isAbsolute(relCand)) continue;
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

export function createWorkspaceSourcePlugin(repoRoot = REPO_ROOT) {
  const sourceMap = loadWorkspaceSourceMap(repoRoot);
  return {
    name: 'barocss-workspace-src',
    setup(b) {
      b.onResolve({ filter: /^@barocss\// }, (args) => {
        const resolved = resolveWorkspaceSourceSpec(args.path, sourceMap);
        return resolved ? { path: resolved } : null;
      });
    },
  };
}

export function findChromeBinary() {
  if (process.env.CHROME !== undefined && process.env.CHROME.trim() !== '') {
    const override = resolve(process.env.CHROME);
    if (!existsSync(override)) {
      throw new ExplicitOverrideError(`Explicit CHROME override not found: ${override}`);
    }
    return override;
  }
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

export function loadPlaywrightChromium(repoRoot = REPO_ROOT) {
  if (process.env.PW_DIR !== undefined && process.env.PW_DIR.trim() !== '') {
    const overrideDir = resolve(process.env.PW_DIR);
    const pkgJson = join(overrideDir, 'package.json');
    if (!existsSync(pkgJson)) {
      throw new ExplicitOverrideError(`Explicit PW_DIR override "${overrideDir}" does not contain package.json.`);
    }
    try {
      const req = createRequire(pkgJson);
      const pw = req('playwright');
      if (pw?.chromium) return pw.chromium;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ExplicitOverrideError(`Explicit PW_DIR override "${overrideDir}" failed to resolve "playwright": ${detail}`);
    }
    throw new ExplicitOverrideError(`Explicit PW_DIR override "${overrideDir}" resolved "playwright" without chromium export.`);
  }
  for (const base of [join(repoRoot, 'package.json'), import.meta.url]) {
    try {
      const req = createRequire(base);
      const pw = req('playwright');
      if (pw?.chromium) return pw.chromium;
    } catch {
      // Standard resolution fallback.
    }
  }
  return null;
}

export function materialFinishOption(finish, proceduralFinishes = []) {
  if (!finish || finish === 'none') return {};
  if (typeof finish === 'object' && typeof finish.kind === 'string') return { finish };
  if (typeof finish === 'string') {
    return proceduralFinishes.includes(finish) ? { surfaceFinish: finish } : { finish: { kind: finish } };
  }
  return {};
}

export function buildSectionClipPlane(renderSpec, doc) {
  const raw = renderSpec?.section ?? doc?.sectionViews?.find((s) => s?.active)?.planes?.[0];
  if (!raw || typeof raw !== 'object') return null;
  const axis = typeof raw.axis === 'string' ? raw.axis.toLowerCase() : null;
  const offset = Number(raw.offset);
  if ((axis !== 'x' && axis !== 'y' && axis !== 'z') || !Number.isFinite(offset)) return null;
  const sign = raw.flip === true ? 1 : -1;
  const normal = axis === 'x' ? [sign, 0, 0] : axis === 'y' ? [0, sign, 0] : [0, 0, sign];
  return {
    axis,
    rawOffset: offset || 0,
    flip: raw.flip === true,
    normal,
    offset: offset * sign || 0,
    cap: typeof raw.cap === 'string' && raw.cap.trim() ? raw.cap.trim() : '#f5b938',
  };
}

export function buildScenePayload(compiled, bodies, renderStyle = DEFAULT_RENDER_STYLE, bg) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docAppearances = compiled.doc?.render?.appearances ?? {};
  const docMatMeta = compiled.doc?.render?.materials ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  const sceneBodies = bodies.map((body, idx) => {
    const app = appearances[body.key];
    const docApp = docAppearances[body.key];
    const color = app?.color ?? docBodies[body.key]?.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length];
    const metallic = app?.metallic ?? 0.18;
    const roughness = app?.roughness ?? compiled.render?.roughness ?? 0.34;
    const opacity = app?.opacity ?? 1;
    const clearcoat = app?.clearcoat ?? 0;
    const transmission = docApp?.transmission ?? app?.transmission;
    const ior = docApp?.ior ?? app?.ior;
    const film = docApp?.film ?? app?.film;
    const rawEmissive = typeof docMatMeta[`barocad:emissive:${body.key}`] === 'string'
      ? docMatMeta[`barocad:emissive:${body.key}`]
      : app?.emissive;
    const emissiveColor = typeof rawEmissive === 'string' && rawEmissive.trim() !== '' ? rawEmissive.trim() : undefined;
    const rawEmStr = docMatMeta[`barocad:emissiveStrength:${body.key}`] !== undefined
      ? Number(docMatMeta[`barocad:emissiveStrength:${body.key}`])
      : app?.emissiveStrength;
    const emissive = emissiveColor
      ? (typeof rawEmStr === 'number' && Number.isFinite(rawEmStr) && rawEmStr >= 0 && rawEmStr <= 20
          ? rawEmStr
          : (renderStyle === 'studio-warm' ? 4.5 : 2.5))
      : undefined;
    const finish = docApp?.finish ?? (
      app?.finish && app.finish !== 'none'
        ? (app.finishScale !== undefined || app.finishStrength !== undefined || app.finishAxis !== undefined
            ? {
                kind: app.finish,
                ...(app.finishScale !== undefined ? { scale: app.finishScale } : {}),
                ...(app.finishStrength !== undefined ? { strength: app.finishStrength } : {}),
                ...(app.finishAxis !== undefined ? { axis: [...app.finishAxis] } : {}),
              }
            : app.finish)
        : null
    );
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
      ...(emissiveColor ? { emissiveColor, emissive } : {}),
      ...(typeof transmission === 'number' && Number.isFinite(transmission) ? { transmission } : {}),
      ...(typeof ior === 'number' && Number.isFinite(ior) ? { ior } : {}),
      ...(typeof film === 'number' && Number.isFinite(film) ? { film } : {}),
      ...(finish ? { finish } : {}),
    };
  });
  const section = buildSectionClipPlane(compiled.render, compiled.doc);
  return {
    bodies: sceneBodies,
    studio: resolveStudioStyle(compiled.render, renderStyle, bg),
    ...(section ? { section } : {}),
  };
}

export function isManifoldOk(verify) {
  if (!verify) return false;
  const manifoldErrRe = /strict\s*brep|strict\s*checkbrep|non-watertight|open\s+display\s+boundary|empty\s+mesh|invalid\s+volume|0\s+solid\s+bodies/i;
  return verify.errors.every((msg) => !manifoldErrRe.test(msg));
}

export function formatErrorMessage(err) {
  if (err && typeof err === 'object') {
    const code = typeof err.code === 'string' && err.code ? `[${err.code}] ` : '';
    const msg = typeof err.message === 'string' ? err.message : String(err);
    return msg.startsWith('[') ? msg : `${code}${msg}`;
  }
  return String(err);
}

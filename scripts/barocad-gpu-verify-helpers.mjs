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
  DEFAULT_GHOST_OPACITY,
  parseFloorMode,
  parseGhostOpacity,
  parseIsolateTargets,
  parseSectionOutline,
  resolveVerifySceneExtras,
} from './barocad-callout-overlay.mjs';

import {
  ALLOWED_VIEWS,
  DEFAULT_ORTHO_FILL,
  DEFAULT_PERSP_FILL,
  DEFAULT_VIEWS,
  VIEW_SPECS,
  parseViewSpecs,
  parseViewsJson,
  resolveViewFill,
  resolveViewsAndSpecs,
} from './barocad-gpu-view-specs.mjs';

export {
  ALLOWED_VIEWS,
  DEFAULT_ORTHO_FILL,
  DEFAULT_PERSP_FILL,
  DEFAULT_VIEWS,
  VIEW_SPECS,
  parseViewSpecs,
  parseViewsJson,
  resolveViewFill,
  resolveViewsAndSpecs,
};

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

export function parseEdgeBevel(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new Error(`Invalid --edge-bevel "${raw}". Expected finite number between 0 and 1.5.`);
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 1.5) {
    throw new Error(`Invalid --edge-bevel "${raw}". Expected finite number between 0 and 1.5.`);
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
  '                                 Inline: name[:az=deg][:el=deg][:dir=x/y/z][:up=x/y/z][:target=x/y/z][:dist=mm][:persp|ortho][:fov=deg][:fill=n]',
  '  --views-json <file|json>       JSON array of view objects [{name,dir?,az?,el?,up?,target?,dist?,projection?,fovY?,fill?}]',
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
  '  --edge-bevel <mm>              Shader-level rounded-edge micro-bevel radius, 0..1.5 mm (default: 0)',
  '  --isolate <id[,id2]>           Render non-target bodies as translucent Fresnel ghost shells',
  '  --ghost-opacity <0.02..0.6>    Opacity for ghosted bodies (default: 0.14)',
  '  --floor <solid|dots|none>      Studio floor style override',
  '  --section-outline <#hex>       Colored cut-edge contour outline on section cap',
  '  --tour [name]                  Render declarative tour: steps into tour/step-XX.png, storyboard.png & manifest.json',
  '  --tour-video [out.mp4]         Encode tour steps into MP4 with crossfade transitions (implies --tour)',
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
    edgeBevelMm: undefined,
    isolateTargets: null,
    ghostOpacity: undefined,
    floor: undefined,
    sectionOutline: undefined,
    tour: false,
    tourName: '',
    tourVideo: '',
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
    if (token === '--tour' || token.startsWith('--tour=')) {
      args.tour = true;
      if (token.startsWith('--tour=')) {
        const val = token.slice('--tour='.length).trim();
        if (!val || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(val)) throw new Error(`Invalid --tour name "${val}".`);
        args.tourName = val;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('-') && !/\.barocad$/i.test(next) && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(next)) {
          args.tourName = argv[++i];
        }
      }
      continue;
    }
    if (token === '--tour-video' || token.startsWith('--tour-video=')) {
      args.tour = true;
      if (token.startsWith('--tour-video=')) {
        const val = token.slice('--tour-video='.length).trim();
        if (!val) throw new Error('Missing value for --tour-video.');
        args.tourVideo = val;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('-') && !/\.barocad$/i.test(next)) {
          args.tourVideo = argv[++i];
        } else {
          args.tourVideo = 'auto';
        }
      }
      continue;
    }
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
    if (token === '--edge-bevel') {
      const val = argv[++i];
      if (val === undefined || val === '' || /^-[a-z-]/i.test(val)) throw new Error('Missing value for --edge-bevel.');
      args.edgeBevelMm = parseEdgeBevel(val);
      continue;
    }
    if (token === '--isolate') {
      const val = argv[++i];
      if (val === undefined || val === '' || val.startsWith('-')) throw new Error('Missing value for --isolate.');
      args.isolateTargets = parseIsolateTargets(val);
      continue;
    }
    if (token === '--ghost-opacity') {
      const val = argv[++i];
      if (val === undefined || val === '' || /^-[a-z-]/i.test(val)) throw new Error('Missing value for --ghost-opacity.');
      args.ghostOpacity = parseGhostOpacity(val);
      continue;
    }
    if (token === '--floor') {
      const val = argv[++i];
      if (val === undefined || val === '' || val.startsWith('-')) throw new Error('Missing value for --floor.');
      args.floor = parseFloorMode(val);
      continue;
    }
    if (token === '--section-outline') {
      const val = argv[++i];
      if (val === undefined || val === '' || val.startsWith('-')) throw new Error('Missing value for --section-outline.');
      args.sectionOutline = parseSectionOutline(val);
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

export function buildSectionClipPlane(renderSpec, doc, outlineOverride) {
  const matMeta = doc?.render?.materials ?? {};
  const raw = renderSpec?.section ?? doc?.sectionViews?.find((s) => s?.active)?.planes?.[0];
  if (!raw || typeof raw !== 'object') return null;
  const axis = typeof raw.axis === 'string' ? raw.axis.toLowerCase() : null;
  const offset = Number(raw.offset);
  if ((axis !== 'x' && axis !== 'y' && axis !== 'z') || !Number.isFinite(offset)) return null;
  const flip = raw.flip === true || matMeta['barocad:sectionFlip'] === 'true';
  const sign = flip ? 1 : -1;
  const normal = axis === 'x' ? [sign, 0, 0] : axis === 'y' ? [0, sign, 0] : [0, 0, sign];
  const rawOutline = outlineOverride
    ?? (typeof raw.outline === 'string' && raw.outline.trim() ? raw.outline.trim() : undefined)
    ?? (typeof matMeta['barocad:sectionOutline'] === 'string' && matMeta['barocad:sectionOutline'].trim() ? matMeta['barocad:sectionOutline'].trim() : undefined);
  const metaOw = matMeta['barocad:sectionOutlineWidth'] !== undefined ? Number(matMeta['barocad:sectionOutlineWidth']) : NaN;
  const rawOw = typeof raw.outlineWidth === 'number' && Number.isFinite(raw.outlineWidth)
    ? raw.outlineWidth
    : (Number.isFinite(metaOw) ? metaOw : undefined);
  const outlineWidth = rawOutline ? Math.min(8, Math.max(0.5, rawOw ?? 2.2)) : undefined;
  return {
    axis,
    rawOffset: offset || 0,
    flip,
    normal,
    offset: offset * sign || 0,
    cap: typeof raw.cap === 'string' && raw.cap.trim() ? raw.cap.trim() : '#f5b938',
    ...(rawOutline ? { outline: rawOutline, outlineWidth } : {}),
  };
}

function parseFinishAxisToken(raw) {
  if (Array.isArray(raw) && raw.length === 3 && raw.every(Number.isFinite)) {
    return [raw[0], raw[1], raw[2]];
  }
  const tok = typeof raw === 'string' ? raw.replace(/^["']|["']$/g, '').trim().toLowerCase() : '';
  if (tok === 'x') return [1, 0, 0];
  if (tok === 'y') return [0, 1, 0];
  if (tok === 'z') return [0, 0, 1];
  return undefined;
}

function buildFaceMaterialAppearance(baseMat, matDef, hexOverride, renderStyle) {
  if (!matDef) {
    return hexOverride ? { ...baseMat, color: hexOverride } : baseMat;
  }
  const color = hexOverride ?? (typeof matDef.base === 'string' && matDef.base.trim() ? matDef.base.trim() : baseMat.color);
  const metallic = typeof matDef.metalness === 'number' && Number.isFinite(matDef.metalness)
    ? matDef.metalness
    : (typeof matDef.metallic === 'number' && Number.isFinite(matDef.metallic) ? matDef.metallic : 0.1);
  const roughness = typeof matDef.roughness === 'number' && Number.isFinite(matDef.roughness)
    ? matDef.roughness
    : 0.35;
  const opacity = typeof matDef.opacity === 'number' && Number.isFinite(matDef.opacity)
    ? matDef.opacity
    : 1;
  const clearcoat = typeof matDef.clearcoat === 'number' && Number.isFinite(matDef.clearcoat)
    ? matDef.clearcoat
    : 0;
  const rawCcr = typeof matDef.clearcoat_roughness === 'number'
    ? matDef.clearcoat_roughness
    : (typeof matDef.clearcoatRoughness === 'number' ? matDef.clearcoatRoughness : undefined);
  const clearcoatRoughness = typeof rawCcr === 'number' && Number.isFinite(rawCcr) && rawCcr >= 0.02 && rawCcr <= 1
    ? rawCcr
    : undefined;
  const transmission = typeof matDef.transmission === 'number' && Number.isFinite(matDef.transmission)
    ? matDef.transmission
    : undefined;
  const ior = typeof matDef.ior === 'number' && Number.isFinite(matDef.ior)
    ? matDef.ior
    : undefined;
  const film = typeof matDef.film === 'number' && Number.isFinite(matDef.film)
    ? matDef.film
    : undefined;
  const emissiveColor = typeof matDef.emissive === 'string' && matDef.emissive.trim() !== ''
    ? matDef.emissive.trim()
    : undefined;
  const rawEmStr = typeof matDef.emissive_strength === 'number'
    ? matDef.emissive_strength
    : (typeof matDef.emissiveStrength === 'number' ? matDef.emissiveStrength : undefined);
  const emissive = emissiveColor
    ? (typeof rawEmStr === 'number' && Number.isFinite(rawEmStr) && rawEmStr >= 0 && rawEmStr <= 20
        ? rawEmStr
        : (renderStyle === 'studio-warm' ? 4.5 : 2.5))
    : undefined;
  const finishKind = typeof matDef.finish === 'string' && matDef.finish.trim() !== '' && matDef.finish.trim() !== 'none'
    ? matDef.finish.trim()
    : null;
  const finishScale = typeof matDef.finish_scale === 'number' && Number.isFinite(matDef.finish_scale)
    ? matDef.finish_scale
    : (typeof matDef.finishScale === 'number' && Number.isFinite(matDef.finishScale) ? matDef.finishScale : undefined);
  const finishStrength = typeof matDef.finish_strength === 'number' && Number.isFinite(matDef.finish_strength)
    ? matDef.finish_strength
    : (typeof matDef.finishStrength === 'number' && Number.isFinite(matDef.finishStrength) ? matDef.finishStrength : undefined);
  const finishAxis = parseFinishAxisToken(matDef.finish_axis ?? matDef.finishAxis);
  const finish = finishKind
    ? (finishScale !== undefined || finishStrength !== undefined || finishAxis !== undefined
        ? {
            kind: finishKind,
            ...(finishScale !== undefined ? { scale: finishScale } : {}),
            ...(finishStrength !== undefined ? { strength: finishStrength } : {}),
            ...(finishAxis !== undefined ? { axis: finishAxis } : {}),
          }
        : finishKind)
    : null;
  const rawCut = typeof matDef.open_area === 'number'
    ? matDef.open_area
    : (typeof matDef.alphaCutoff === 'number' ? matDef.alphaCutoff : undefined);
  const alphaCutoff = finishKind === 'wire_mesh' && typeof rawCut === 'number' && Number.isFinite(rawCut) && rawCut > 0 && rawCut <= 0.85
    ? rawCut
    : undefined;
  return {
    color,
    metallic,
    roughness,
    opacity,
    clearcoat,
    ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
    ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
    ...(emissiveColor ? { emissiveColor, emissive } : {}),
    ...(transmission !== undefined ? { transmission } : {}),
    ...(ior !== undefined ? { ior } : {}),
    ...(film !== undefined ? { film } : {}),
    ...(finish ? { finish } : {}),
  };
}

function compactSubMesh(mesh, triOffsets) {
  const pos = mesh.positions;
  const nrm = mesh.normals && mesh.normals.length === pos.length ? mesh.normals : null;
  const idx = mesh.indices;
  const fov = mesh.faceOfVertex;
  const remap = new Map();
  const outPos = [];
  const outNrm = nrm ? [] : null;
  const outFov = fov ? [] : null;
  const outIdx = [];
  for (let k = 0; k < triOffsets.length; k++) {
    const t = triOffsets[k];
    for (let c = 0; c < 3; c++) {
      const vi = idx[t + c];
      let ni = remap.get(vi);
      if (ni === undefined) {
        ni = outPos.length / 3;
        remap.set(vi, ni);
        outPos.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
        if (outNrm && nrm) outNrm.push(nrm[vi * 3], nrm[vi * 3 + 1], nrm[vi * 3 + 2]);
        if (outFov && fov) outFov.push(fov[vi]);
      }
      outIdx.push(ni);
    }
  }
  return {
    positions: outPos,
    ...(outNrm ? { normals: outNrm } : {}),
    indices: outIdx,
    ...(outFov ? { faceOfVertex: outFov } : {}),
  };
}

/**
 * Splits a body's triangle mesh into per-material sub-meshes when `paint_face` recorded
 * per-face colors (`doc.bodies[k].faces`) or material overrides (`barocad:faceMaterial:*` + `barocad:faceMatDef:*`).
 */
/**
 * Returns the finest owner-preserving display mesh buffer attached to a body (`smoothDetail`,
 * `loftDetail`, `arcSweepDetail`, or finest `cylinderDetail` tier), falling back to the
 * canonical `body.mesh` buffers (#5841).
 */
export function selectRenderMeshBuffers(mesh) {
  if (!mesh || typeof mesh !== 'object') return mesh;
  const cylTiers = Array.isArray(mesh.cylinderDetail?.tiers) ? mesh.cylinderDetail.tiers : null;
  const detail = mesh.smoothDetail
    ?? mesh.loftDetail
    ?? mesh.arcSweepDetail
    ?? (cylTiers && cylTiers.length > 0 ? cylTiers[cylTiers.length - 1] : null);
  if (detail && detail.positions?.length >= 9 && detail.indices?.length >= 3) {
    return detail;
  }
  return mesh;
}

/**
 * Attaches high-resolution display buffers (`smoothDetail`) to curved/revolved bodies via
 * `@barocss/cad-model` `evaluateDoc(..., { smoothDisplay: true })` (reusing the cached B-Rep
 * snapshot) so WebGPU RT/PT and CPU studio render smooth circular silhouettes (#5841).
 */
export function attachSmoothRenderBodies(core, compiled, bodies, enabled = true) {
  if (!enabled || !Array.isArray(bodies) || bodies.length === 0 || bodies.length > 64) return bodies;
  if (bodies.every((b) => Boolean(b?.mesh?.smoothDetail))) return bodies;
  const hasCurved = bodies.some((b) =>
    Array.isArray(b?.mesh?.faces) && b.mesh.faces.some((f) => f?.kind === 'curved'),
  );
  if (!hasCurved || typeof core?.evaluateDoc !== 'function' || !compiled?.doc) return bodies;
  try {
    const smoothEval = core.evaluateDoc(compiled.doc, 1, 8, true, undefined, { smoothDisplay: true });
    if (smoothEval?.ok && Array.isArray(smoothEval.bodies) && smoothEval.bodies.length === bodies.length) {
      return smoothEval.bodies;
    }
  } catch { /* Keep canonical bodies if smooth display refinement is unavailable. */ }
  return bodies;
}

export function summarizeSkippedBlends(compiled) {
  const list = Array.isArray(compiled?.skippedBlends) ? compiled.skippedBlends : [];
  return list.length > 0 ? { skippedBlendCount: list.length, skippedBlends: list } : {};
}

export function expandBodyMaterialGroups(body, baseMat, docBodies, docMatMeta, renderStyle = DEFAULT_RENDER_STYLE) {
  const docFaceColors = docBodies?.[body.key]?.faces ?? null;
  const fmPrefix = `barocad:faceMaterial:${body.key}:`;
  const faceMatOverrides = new Map();
  if (docMatMeta && typeof docMatMeta === 'object') {
    for (const [k, v] of Object.entries(docMatMeta)) {
      if (k.startsWith(fmPrefix) && typeof v === 'string' && v.trim() !== '') {
        faceMatOverrides.set(k.slice(fmPrefix.length), v.trim());
      }
    }
  }
  const hasColors = Boolean(docFaceColors && Object.keys(docFaceColors).length > 0);
  const rawMesh = body.mesh;
  const renderBuf = selectRenderMeshBuffers(rawMesh);
  const mesh = renderBuf && renderBuf.faceOfVertex?.length === renderBuf.positions?.length / 3 ? renderBuf : rawMesh;
  const meshFaces = Array.isArray(rawMesh?.faces) ? rawMesh.faces : [];
  const fov = mesh?.faceOfVertex;
  const idx = mesh?.indices;
  if ((!hasColors && faceMatOverrides.size === 0) || !fov || !idx || idx.length < 3 || meshFaces.length === 0) {
    return [{ groupKey: 'base', mat: baseMat, mesh: null }];
  }

  const parsedMatDefs = new Map();
  const getFaceMatDef = (matName) => {
    if (!matName) return null;
    if (parsedMatDefs.has(matName)) return parsedMatDefs.get(matName);
    let parsed = null;
    const raw = docMatMeta?.[`barocad:faceMatDef:${matName}`];
    if (typeof raw === 'string') {
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') parsed = obj;
      } catch {
        parsed = null;
      }
    }
    parsedMatDefs.set(matName, parsed);
    return parsed;
  };

  const resolveFaceOverride = (face) => {
    if (!face) return null;
    const candidates = [];
    if (typeof face.name === 'string' && face.name) candidates.push(face.name);
    if (Array.isArray(face.nativeFaces)) {
      for (const nf of face.nativeFaces) {
        if (typeof nf?.name === 'string' && nf.name && !candidates.includes(nf.name)) {
          candidates.push(nf.name);
        }
      }
    }
    if (typeof face.name === 'string' && face.name) {
      const stripped = face.name.replace(/#\d+$/, '');
      if (stripped && !candidates.includes(stripped)) candidates.push(stripped);
    }
    let matName = null;
    let hexColor = null;
    for (const nm of candidates) {
      if (!matName && faceMatOverrides.has(nm)) matName = faceMatOverrides.get(nm);
      if (!hexColor && docFaceColors && typeof docFaceColors[nm] === 'string' && docFaceColors[nm].trim() !== '') {
        hexColor = docFaceColors[nm].trim();
      }
      if (matName && hexColor) break;
    }
    if (!matName && !hexColor) return null;
    return { matName, hexColor };
  };

  const faceGroup = new Map();
  const groupMat = new Map();
  groupMat.set('base', baseMat);
  for (const face of meshFaces) {
    const ov = resolveFaceOverride(face);
    if (!ov) continue;
    const matDef = getFaceMatDef(ov.matName);
    const sig = matDef
      ? `mat:${ov.matName}:${ov.hexColor ?? ''}`
      : (ov.hexColor ? `col:${ov.hexColor}` : 'base');
    if (sig === 'base') continue;
    faceGroup.set(face.index, sig);
    if (!groupMat.has(sig)) {
      groupMat.set(sig, buildFaceMaterialAppearance(baseMat, matDef, ov.hexColor, renderStyle));
    }
  }
  if (faceGroup.size === 0) {
    return [{ groupKey: 'base', mat: baseMat, mesh: null }];
  }

  const groupTris = new Map();
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const fIdx = Math.round(fov[idx[t]]);
    const gKey = faceGroup.get(fIdx) ?? 'base';
    let arr = groupTris.get(gKey);
    if (!arr) { arr = []; groupTris.set(gKey, arr); }
    arr.push(t);
  }
  if (groupTris.size === 1) {
    const [onlyKey] = groupTris.keys();
    return [{ groupKey: onlyKey, mat: groupMat.get(onlyKey) ?? baseMat, mesh: null }];
  }
  const out = [];
  for (const [gKey, tris] of groupTris.entries()) {
    out.push({ groupKey: gKey, mat: groupMat.get(gKey) ?? baseMat, mesh: compactSubMesh(mesh, tris) });
  }
  return out;
}

const ORIENTED_LOCAL_FINISH_KINDS = new Set(['wood_grain', 'brushed_metal', 'brushed', 'machined']);

function resolveDocParamMap(doc) {
  const out = {};
  const raw = doc?.parameters;
  if (Array.isArray(raw)) {
    for (const p of raw) {
      if (p && typeof p.name === 'string' && typeof p.value === 'number' && Number.isFinite(p.value)) {
        out[p.name] = p.value;
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

function evalDocDim(dim, params, fallback = 0) {
  if (typeof dim === 'number') return Number.isFinite(dim) ? dim : fallback;
  if (dim && typeof dim === 'object' && typeof dim.parameter === 'string') {
    const v = params[dim.parameter];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }
  return fallback;
}

function mat3Mul(a, b) {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function mat3Vec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function axisAngleMat3(axis, angleDeg) {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(len > 1e-12) || !Number.isFinite(angleDeg)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const ux = axis[0] / len, uy = axis[1] / len, uz = axis[2] / len;
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
  return [
    t * ux * ux + c, t * ux * uy - s * uz, t * ux * uz + s * uy,
    t * ux * uy + s * uz, t * uy * uy + c, t * uy * uz - s * ux,
    t * ux * uz - s * uy, t * uy * uz + s * ux, t * uz * uz + c,
  ];
}

function mirrorPlaneMat3(plane) {
  const n = plane === 'yz' ? [1, 0, 0] : plane === 'xz' ? [0, 1, 0] : plane === 'xy' ? [0, 0, 1] : null;
  if (!n) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return [
    1 - 2 * n[0] * n[0], -2 * n[0] * n[1], -2 * n[0] * n[2],
    -2 * n[1] * n[0], 1 - 2 * n[1] * n[1], -2 * n[1] * n[2],
    -2 * n[2] * n[0], -2 * n[2] * n[1], 1 - 2 * n[2] * n[2],
  ];
}

/**
 * Walks a body's primary solid lineage in `doc.nodes` to recover its accumulated rigid
 * transform (`rotate` / `translate` / `mirror`) so procedural finishes (`wood_grain`,
 * `brushed_metal`, etc.) follow the rotated part's local axis instead of world axes (#6098).
 */
export function resolveBodyAccumulatedTransform(doc, bodyKey) {
  const identityR = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const nodes = Array.isArray(doc?.nodes) ? doc.nodes : null;
  const match = /^b(\d+)/.exec(String(bodyKey ?? ''));
  if (!nodes || !match) return { hasRotation: false, R: identityR, origin: [0, 0, 0] };
  let idx = Number(match[1]);
  const chain = [];
  const visited = new Set();
  while (Number.isInteger(idx) && idx >= 0 && idx < nodes.length && !visited.has(idx)) {
    visited.add(idx);
    const node = nodes[idx];
    if (!node || typeof node !== 'object') break;
    if (node.kind === 'rotate' || node.kind === 'translate' || node.kind === 'mirror') {
      chain.push(node);
    }
    const next = node.parent?.node ?? node.left?.node ?? node.target?.node;
    if (!Number.isInteger(next)) break;
    idx = next;
  }
  if (chain.length === 0) return { hasRotation: false, R: identityR, origin: [0, 0, 0] };
  const params = resolveDocParamMap(doc);
  let R = identityR;
  let origin = [0, 0, 0];
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i];
    if (node.kind === 'translate') {
      const off = Array.isArray(node.offset) ? node.offset : [0, 0, 0];
      origin = [
        origin[0] + evalDocDim(off[0], params),
        origin[1] + evalDocDim(off[1], params),
        origin[2] + evalDocDim(off[2], params),
      ];
    } else if (node.kind === 'rotate') {
      const angle = evalDocDim(node.angle, params);
      const axisVec = Array.isArray(node.axisVector) && node.axisVector.length === 3
        ? node.axisVector.map((v) => evalDocDim(v, params))
        : node.axis === 'x' ? [1, 0, 0] : node.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const M = axisAngleMat3(axisVec, angle);
      const piv = Array.isArray(node.pivot) && node.pivot.length === 3
        ? node.pivot.map((v) => evalDocDim(v, params))
        : [0, 0, 0];
      R = mat3Mul(M, R);
      const rel = [origin[0] - piv[0], origin[1] - piv[1], origin[2] - piv[2]];
      const rotRel = mat3Vec(M, rel);
      origin = [piv[0] + rotRel[0], piv[1] + rotRel[1], piv[2] + rotRel[2]];
    } else if (node.kind === 'mirror' && typeof node.plane === 'string') {
      const M = mirrorPlaneMat3(node.plane);
      R = mat3Mul(M, R);
      origin = mat3Vec(M, origin);
    }
  }
  const hasRotation = Math.abs(R[0] - 1) > 1e-6 || Math.abs(R[4] - 1) > 1e-6 || Math.abs(R[8] - 1) > 1e-6
    || Math.abs(R[1]) > 1e-6 || Math.abs(R[2]) > 1e-6 || Math.abs(R[3]) > 1e-6
    || Math.abs(R[5]) > 1e-6 || Math.abs(R[6]) > 1e-6 || Math.abs(R[7]) > 1e-6;
  return { hasRotation, R, origin };
}

function meshPositionsCenter(positions) {
  if (!positions || positions.length < 3) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return Number.isFinite(minX) ? [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)] : null;
}

/** Transforms a body's procedural finish axis & origin by its accumulated world transform (#6098). */
export function bindFinishToBodyTransform(finish, bodyTransform, bodyCenter = null) {
  if (!finish || finish === 'none') return finish;
  const isObj = typeof finish === 'object' && typeof finish.kind === 'string';
  const kind = isObj ? finish.kind : (typeof finish === 'string' ? finish : '');
  if (!kind || kind === 'none') return finish;
  const hasRot = Boolean(bodyTransform?.hasRotation);
  const R = bodyTransform?.R ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const tOrigin = bodyTransform?.origin ?? [0, 0, 0];
  const explicitAxis = isObj && Array.isArray(finish.axis) && finish.axis.length === 3 && finish.axis.every(Number.isFinite)
    ? finish.axis
    : null;
  const explicitOrigin = isObj && Array.isArray(finish.origin) && finish.origin.length === 3 && finish.origin.every(Number.isFinite)
    ? finish.origin
    : null;
  let nextAxis = explicitAxis;
  if (hasRot && (explicitAxis || ORIENTED_LOCAL_FINISH_KINDS.has(kind))) {
    const raw = mat3Vec(R, explicitAxis ?? [0, 0, 1]);
    const len = Math.hypot(raw[0], raw[1], raw[2]);
    if (len > 1e-12) nextAxis = [raw[0] / len, raw[1] / len, raw[2] / len];
  }
  let nextOrigin = explicitOrigin;
  if (explicitOrigin) {
    const r = mat3Vec(R, explicitOrigin);
    nextOrigin = [r[0] + tOrigin[0], r[1] + tOrigin[1], r[2] + tOrigin[2]];
  } else if (kind === 'wood_grain' && bodyCenter) {
    nextOrigin = [...bodyCenter];
  }
  if (!isObj && !nextAxis && !nextOrigin) return finish;
  const baseObj = isObj ? { ...finish } : { kind };
  if (nextAxis) baseObj.axis = nextAxis;
  if (nextOrigin) baseObj.origin = nextOrigin;
  return baseObj;
}

export function buildScenePayload(compiled, bodies, renderStyle = DEFAULT_RENDER_STYLE, bg, extras = {}) {
  const appearances = compiled.render?.bodyAppearances ?? {};
  const docAppearances = compiled.doc?.render?.appearances ?? {};
  const docMatMeta = compiled.doc?.render?.materials ?? {};
  const docBodies = compiled.doc?.bodies ?? {};
  const sceneBodies = [];
  for (let idx = 0; idx < bodies.length; idx++) {
    const body = bodies[idx];
    const app = appearances[body.key];
    const docApp = docAppearances[body.key];
    const color = app?.color ?? docBodies[body.key]?.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length];
    const metallic = app?.metallic ?? 0.18;
    const roughness = app?.roughness ?? compiled.render?.roughness ?? 0.34;
    const opacity = app?.opacity ?? 1;
    const clearcoat = app?.clearcoat ?? 0;
    const rawCcrMeta = docMatMeta[`barocad:clearcoatRoughness:${body.key}`];
    const rawCcr = rawCcrMeta !== undefined ? Number(rawCcrMeta) : (app?.clearcoatRoughness ?? docApp?.clearcoatRoughness);
    const clearcoatRoughness = typeof rawCcr === 'number' && Number.isFinite(rawCcr) && rawCcr >= 0.02 && rawCcr <= 1
      ? rawCcr
      : undefined;
    const rawCutMeta = docMatMeta[`barocad:alphaCutoff:${body.key}`];
    const rawCut = rawCutMeta !== undefined ? Number(rawCutMeta) : app?.alphaCutoff;
    const alphaCutoff = typeof rawCut === 'number' && Number.isFinite(rawCut) && rawCut > 0 && rawCut <= 0.85
      ? rawCut
      : undefined;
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
    const bodyTransform = resolveBodyAccumulatedTransform(compiled.doc, body.key);
    const bodyCenter = meshPositionsCenter(body.mesh?.positions);
    const rawFinish = docApp?.finish ?? (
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
    const finish = bindFinishToBodyTransform(rawFinish, bodyTransform, bodyCenter);
    const rawEdgeBevel = docApp?.edgeBevelMm ?? app?.edgeBevelMm;
    const edgeBevelMm = typeof rawEdgeBevel === 'number' && Number.isFinite(rawEdgeBevel) && rawEdgeBevel > 0
      ? Math.min(1.5, rawEdgeBevel)
      : undefined;
    const baseMat = {
      color,
      metallic,
      roughness,
      opacity,
      clearcoat,
      ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
      ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
      ...(emissiveColor ? { emissiveColor, emissive } : {}),
      ...(typeof transmission === 'number' && Number.isFinite(transmission) ? { transmission } : {}),
      ...(typeof ior === 'number' && Number.isFinite(ior) ? { ior } : {}),
      ...(typeof film === 'number' && Number.isFinite(film) ? { film } : {}),
      ...(edgeBevelMm !== undefined ? { edgeBevelMm } : {}),
      ...(finish ? { finish } : {}),
    };
    const renderBuf = selectRenderMeshBuffers(body.mesh);
    const edgeLines = renderBuf?.edgeLines && renderBuf.edgeLines.length >= 6
      ? Array.from(renderBuf.edgeLines)
      : (body.mesh.edgeLines && body.mesh.edgeLines.length >= 6 ? Array.from(body.mesh.edgeLines) : []);
    const baseId = docBodies[body.key]?.name ?? body.key;
    const groups = expandBodyMaterialGroups(body, baseMat, docBodies, docMatMeta, renderStyle);
    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi];
      const subMesh = grp.mesh;
      const grpMat = grp.groupKey === 'base' || !grp.mat?.finish || grp.mat.finish === baseMat.finish
        ? grp.mat
        : { ...grp.mat, finish: bindFinishToBodyTransform(grp.mat.finish, bodyTransform, bodyCenter) };
      sceneBodies.push({
        id: groups.length === 1 ? baseId : `${baseId}__${grp.groupKey.replace(/[^A-Za-z0-9_#-]/g, '_')}`,
        positions: subMesh ? subMesh.positions : Array.from(renderBuf.positions),
        normals: subMesh
          ? subMesh.normals
          : (renderBuf.normals ? Array.from(renderBuf.normals) : undefined),
        indices: subMesh ? subMesh.indices : Array.from(renderBuf.indices),
        edgeSegments: gi === 0 ? edgeLines : [],
        ...grpMat,
      });
    }
  }
  const section = extras.section === 'none'
    ? null
    : extras.section && typeof extras.section === 'object'
      ? buildSectionClipPlane({ section: extras.section }, null, extras.sectionOutline)
      : buildSectionClipPlane(compiled.render, compiled.doc, extras.sectionOutline);
  const resolvedExtras = resolveVerifySceneExtras(compiled, {
    isolate: extras.isolate,
    isolateTargets: extras.isolateTargets,
    ghostOpacity: extras.ghostOpacity ?? (extras.isolateTargets ? DEFAULT_GHOST_OPACITY : undefined),
    floor: extras.floor,
    callouts: extras.callouts,
    sceneBodies,
  });
  const rawSceneBevel = extras.edgeBevelMm
    ?? compiled.render?.edgeBevelMm
    ?? (docMatMeta['barocad:edgeBevelMm'] !== undefined ? Number(docMatMeta['barocad:edgeBevelMm']) : undefined);
  const sceneEdgeBevelMm = typeof rawSceneBevel === 'number' && Number.isFinite(rawSceneBevel) && rawSceneBevel > 0
    ? Math.min(1.5, rawSceneBevel)
    : 0;
  return {
    bodies: sceneBodies,
    studio: resolveStudioStyle(compiled.render, renderStyle, bg),
    ...(sceneEdgeBevelMm > 0 ? { edgeBevelMm: sceneEdgeBevelMm } : {}),
    ...(section ? { section } : {}),
    ...resolvedExtras,
  };
}

export function isManifoldOk(verify) {
  if (!verify) return false;
  const manifoldErrRe = /strict\s*brep|strict\s*checkbrep|non-watertight|open\s+display\s+boundary|empty\s+mesh|invalid\s+volume|0\s+solid\s+bodies|FILLET_BUDGET_EXCEEDED|BOOLEAN_BUDGET_EXCEEDED/i;
  return verify.errors.every((msg) => !manifoldErrRe.test(msg));
}

export function formatInterferencePairLabel(pair) {
  if (pair.volumeDeferred || pair.exactVolumeStatus === 'deferred_budget') {
    return `${pair.bodyA} <-> ${pair.bodyB} (deferred: budget exceeded)`;
  }
  if (pair.exactVolumeStatus === 'unavailable') {
    return `${pair.bodyA} <-> ${pair.bodyB} (unmeasured)`;
  }
  return `${pair.bodyA} <-> ${pair.bodyB} (${pair.interferenceVolumeMm3.toFixed(2)} mm^3)`;
}

export function formatClearanceInterferenceWarning(clearance, totalInterferenceVolumeMm3) {
  const overlapping = Array.isArray(clearance?.overlappingPairs) ? clearance.overlappingPairs : [];
  if (overlapping.length === 0) return null;
  const deferredPairs = overlapping.filter((p) => p.volumeDeferred || p.exactVolumeStatus === 'deferred_budget');
  const deferredCount = Math.max(deferredPairs.length, Number(clearance?.exactVolumeDeferredCount ?? 0));
  const sorted = [...overlapping].sort((a, b) => {
    const aDef = (a.volumeDeferred || a.exactVolumeStatus === 'deferred_budget') ? 1 : 0;
    const bDef = (b.volumeDeferred || b.exactVolumeStatus === 'deferred_budget') ? 1 : 0;
    if (aDef !== bDef) return aDef - bDef;
    return b.interferenceVolumeMm3 - a.interferenceVolumeMm3;
  });
  const topPairs = sorted.slice(0, 5).map(formatInterferencePairLabel).join(', ');
  if (deferredCount > 0) {
    return `Assembly clearance detected ${overlapping.length} overlapping pair(s), measured interference ${totalInterferenceVolumeMm3} mm^3 (${deferredCount} pair(s) deferred due to exact Boolean budget): ${topPairs}.`;
  }
  return `Assembly clearance detected ${overlapping.length} overlapping pair(s), total interference ${totalInterferenceVolumeMm3} mm^3: ${topPairs}.`;
}

export function summarizeClearanceMetrics(clearance) {
  const overlapping = clearance?.overlappingPairs ?? [];
  const touching = clearance?.touchingPairs ?? (clearance?.pairs ?? []).filter((p) => p.status === 'touching');
  const volumetricInterferenceCount = typeof clearance?.volumetricInterferenceCount === 'number'
    ? clearance.volumetricInterferenceCount
    : overlapping.filter((p) => p.interferenceVolumeMm3 > 0).length;
  const unresolvedInterferenceCount = typeof clearance?.unresolvedInterferenceCount === 'number'
    ? clearance.unresolvedInterferenceCount
    : overlapping.filter((p) => p.interferenceVolumeMm3 <= 0).length;
  const touchingCount = typeof clearance?.touchingCount === 'number'
    ? clearance.touchingCount
    : touching.length;
  const contactPairs = touching.map((p) => ({
    bodyA: p.bodyA,
    bodyB: p.bodyB,
    minClearanceMm: Number((p.minClearanceMm ?? 0).toFixed(6)),
  }));
  return {
    volumetricInterferenceCount,
    unresolvedInterferenceCount,
    touchingCount,
    contactPairs,
  };
}

export function summarizeDeferredClearance(clearance) {
  const deferredPairs = (clearance?.overlappingPairs ?? []).filter(
    (p) => p.volumeDeferred || p.exactVolumeStatus === 'deferred_budget',
  );
  const deferredInterferencePairCount = Math.max(
    deferredPairs.length,
    Number(clearance?.exactVolumeDeferredCount ?? 0),
  );
  const exactBudgetExceeded = Boolean(clearance?.exactBudgetExceeded || deferredInterferencePairCount > 0);
  return exactBudgetExceeded
    ? {
        exactBudgetExceeded: true,
        deferredInterferencePairCount,
        deferredInterferencePairs: deferredPairs.map((p) => ({ bodyA: p.bodyA, bodyB: p.bodyB })),
      }
    : {};
}

export function formatErrorMessage(err) {
  if (err && typeof err === 'object') {
    const code = typeof err.code === 'string' && err.code ? `[${err.code}] ` : '';
    const msg = typeof err.message === 'string' ? err.message : String(err);
    return msg.startsWith('[') ? msg : `${code}${msg}`;
  }
  return String(err);
}

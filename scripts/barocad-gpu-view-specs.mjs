/**
 * Preset & custom per-view camera spec parser for `scripts/barocad-gpu-verify.mjs`.
 * Zero external dependencies: supports legacy preset lists (`iso,front,right,top`),
 * inline custom specs (`<name>[:key=val...]`), and `--views-json <file.json | inline-json>`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const ALLOWED_VIEWS = Object.freeze(['iso', 'front', 'right', 'top', 'back', 'left', 'bottom']);
export const DEFAULT_VIEWS = Object.freeze(['iso', 'front', 'right', 'top']);
export const DEFAULT_ORTHO_FILL = 0.78;
export const DEFAULT_PERSP_FILL = 0.84;

/** Resolves effective viewport fill fraction consistently across CPU (`flat`/`shaded`/`studio`/`--mask`) and WebGPU (`RT`/`PT`/`--mask`). */
export function resolveViewFill(viewSpec) {
  if (typeof viewSpec?.fill === 'number' && Number.isFinite(viewSpec.fill) && viewSpec.fill > 0 && viewSpec.fill <= 1) {
    return viewSpec.fill;
  }
  return viewSpec?.projection === 'perspective' ? DEFAULT_PERSP_FILL : DEFAULT_ORTHO_FILL;
}

export const VIEW_SPECS = Object.freeze({
  iso: { label: 'ISO', dir: [1, -1, 0.72], up: [0, 0, 1], projection: 'perspective', fovY: 32, pictureView: 'isometric' },
  front: { label: 'FRONT', dir: [1, 0, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'front' },
  back: { label: 'BACK', dir: [-1, 0, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'back' },
  right: { label: 'RIGHT', dir: [0, -1, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'right' },
  left: { label: 'LEFT', dir: [0, 1, 0], up: [0, 0, 1], projection: 'orthographic', fovY: 30, pictureView: 'left' },
  top: { label: 'TOP', dir: [0, 0, 1], up: [1, 0, 0], projection: 'orthographic', fovY: 30, pictureView: 'top' },
  bottom: { label: 'BOTTOM', dir: [0, 0, -1], up: [1, 0, 0], projection: 'orthographic', fovY: 30, camera: { position: [0, 0, -1000], target: [0, 0, 0], up: [1, 0, 0] } },
});

const SAFE_VIEW_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const NUM_TOKEN_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const ALLOWED_JSON_KEYS = new Set(['name', 'label', 'dir', 'az', 'el', 'up', 'projection', 'fovY', 'fov', 'fill', 'target', 'dist']);

function cleanZero(v) {
  return v === 0 ? 0 : v;
}

function normalizeVec3(vec, label, viewName) {
  if (!Array.isArray(vec) || vec.length !== 3) {
    throw new Error(`Invalid ${label} for view "${viewName}": expected 3 finite numbers.`);
  }
  const [x, y, z] = vec;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`Invalid ${label} for view "${viewName}": components must be finite numbers.`);
  }
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-12)) {
    throw new Error(`Invalid ${label} for view "${viewName}": vector must be non-zero.`);
  }
  return [cleanZero(x / len), cleanZero(y / len), cleanZero(z / len)];
}

export function validateViewName(rawName) {
  const name = String(rawName ?? '').trim().toLowerCase();
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\') || !SAFE_VIEW_NAME_RE.test(name)) {
    throw new Error(`Invalid view name "${rawName}". Use 1-64 alphanumeric characters, "_", "-", or single "." (no path separators or "..").`);
  }
  return name;
}

/**
 * Converts spherical camera angles (degrees) into a unit direction vector from target toward camera.
 * `az` rotates around +Z from +X toward +Y; `el` tilts above the XY plane in [-90, 90].
 */
export function dirFromAzEl(azDeg, elDeg) {
  if (!Number.isFinite(azDeg)) throw new Error(`Invalid azimuth "${azDeg}": expected finite degrees.`);
  if (!Number.isFinite(elDeg) || elDeg < -90 || elDeg > 90) {
    throw new Error(`Invalid elevation "${elDeg}": expected finite degrees in [-90, 90].`);
  }
  if (elDeg === 90) return [0, 0, 1];
  if (elDeg === -90) return [0, 0, -1];
  const azRad = (azDeg * Math.PI) / 180;
  const elRad = (elDeg * Math.PI) / 180;
  const ce = Math.cos(elRad);
  const dx = ce * Math.cos(azRad);
  const dy = ce * Math.sin(azRad);
  const dz = Math.sin(elRad);
  return [
    Math.abs(dx) < 1e-15 ? 0 : dx,
    Math.abs(dy) < 1e-15 ? 0 : dy,
    Math.abs(dz) < 1e-15 ? 0 : dz,
  ];
}

function azElFromDir(dir) {
  const u = normalizeVec3(dir, 'dir', 'preset');
  const horiz = Math.hypot(u[0], u[1]);
  return {
    az: horiz < 1e-12 ? 0 : (Math.atan2(u[1], u[0]) * 180) / Math.PI,
    el: (Math.atan2(u[2], horiz) * 180) / Math.PI,
  };
}

function defaultUpForDir(unitDir, azDeg) {
  if (Math.abs(unitDir[2]) < 0.999) {
    return orthonormalizeUp([0, 0, 1], unitDir, 'default');
  }
  if (typeof azDeg === 'number' && Number.isFinite(azDeg) && Math.abs(azDeg) > 1e-9) {
    const azRad = (azDeg * Math.PI) / 180;
    return normalizeVec3([Math.cos(azRad), Math.sin(azRad), 0], 'up', 'default');
  }
  return [1, 0, 0];
}

/** Projects `up` perpendicular to unit `dir` and returns a unit vector; rejects collinear inputs. */
export function orthonormalizeUp(upVec, dirVec, viewName = 'view') {
  const uDir = normalizeVec3(dirVec, 'dir', viewName);
  const uUp = normalizeVec3(upVec, 'up', viewName);
  const d = uUp[0] * uDir[0] + uUp[1] * uDir[1] + uUp[2] * uDir[2];
  const px = uUp[0] - d * uDir[0];
  const py = uUp[1] - d * uDir[1];
  const pz = uUp[2] - d * uDir[2];
  const pLen = Math.hypot(px, py, pz);
  if (!(pLen > 1e-6)) {
    throw new Error(`Invalid up vector for view "${viewName}": up is collinear with camera direction dir.`);
  }
  return [
    Math.abs(px / pLen) < 1e-15 ? 0 : cleanZero(px / pLen),
    Math.abs(py / pLen) < 1e-15 ? 0 : cleanZero(py / pLen),
    Math.abs(pz / pLen) < 1e-15 ? 0 : cleanZero(pz / pLen),
  ];
}

function parseFiniteNum(raw, key, viewName) {
  const s = String(raw ?? '').trim();
  if (!s || !NUM_TOKEN_RE.test(s)) {
    throw new Error(`Invalid ${key} "${raw}" for view "${viewName}": expected finite number.`);
  }
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid ${key} "${raw}" for view "${viewName}": expected finite number.`);
  }
  return n;
}

function parseVec3Value(raw, key, viewName) {
  if (Array.isArray(raw)) {
    if (raw.length !== 3 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new Error(`Invalid ${key} for view "${viewName}": expected [x, y, z] finite numbers.`);
    }
    return normalizeVec3(raw, key, viewName);
  }
  let s = String(raw ?? '').trim();
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('(') && s.endsWith(')'))) {
    s = s.slice(1, -1).trim();
  }
  const parts = s.split(/[,/;]/).map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length !== 3) {
    throw new Error(`Invalid ${key} "${raw}" for view "${viewName}": expected 3 finite numbers.`);
  }
  const nums = parts.map((p) => parseFiniteNum(p, key, viewName));
  return normalizeVec3(nums, key, viewName);
}

function parseProjectionValue(raw, viewName) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'persp' || v === 'perspective') return 'perspective';
  if (v === 'ortho' || v === 'orthographic') return 'orthographic';
  throw new Error(`Invalid projection "${raw}" for view "${viewName}": expected perspective or orthographic.`);
}

function parseFov(raw, viewName) {
  const n = typeof raw === 'number' ? raw : parseFiniteNum(raw, 'fov', viewName);
  if (!Number.isFinite(n) || !(n > 1 && n <= 120)) {
    throw new Error(`Invalid fov "${raw}" for view "${viewName}": expected finite degrees in (1, 120].`);
  }
  return n;
}

function parsePoint3Value(raw, key, viewName) {
  if (Array.isArray(raw)) {
    if (raw.length !== 3 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new Error(`Invalid ${key} for view "${viewName}": expected [x, y, z] finite numbers.`);
    }
    return [cleanZero(raw[0]), cleanZero(raw[1]), cleanZero(raw[2])];
  }
  let s = String(raw ?? '').trim();
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('(') && s.endsWith(')'))) {
    s = s.slice(1, -1).trim();
  }
  const parts = s.split(/[,/;]/).map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length !== 3) {
    throw new Error(`Invalid ${key} "${raw}" for view "${viewName}": expected 3 finite numbers.`);
  }
  const nums = parts.map((p) => parseFiniteNum(p, key, viewName));
  return [cleanZero(nums[0]), cleanZero(nums[1]), cleanZero(nums[2])];
}

function parseDist(raw, viewName) {
  const n = typeof raw === 'number' ? raw : parseFiniteNum(raw, 'dist', viewName);
  if (!Number.isFinite(n) || !(n > 0)) {
    throw new Error(`Invalid dist "${raw}" for view "${viewName}": expected finite number > 0.`);
  }
  return n;
}

function parseFill(raw, viewName) {
  const n = typeof raw === 'number' ? raw : parseFiniteNum(raw, 'fill', viewName);
  if (!Number.isFinite(n) || n < 0.1 || n > 1.0) {
    throw new Error(`Invalid fill "${raw}" for view "${viewName}": expected finite number in [0.1, 1.0].`);
  }
  return n;
}

/**
 * Splits a comma-separated `--views` string while keeping commas inside brackets `[...]`/`(...)`
 * AND keeping up to 3 numeric components of inline `dir=x,y,z` or `up=x,y,z` intact.
 */
function splitViewEntries(raw) {
  const entries = [];
  let start = 0;
  let depth = 0;
  let vecMode = false;
  let vecCommas = 0;
  let tokenStart = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '[' || ch === '(') { depth++; continue; }
    if (ch === ']' || ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;
    if (ch === ':') {
      vecMode = false;
      vecCommas = 0;
      tokenStart = i + 1;
      continue;
    }
    if (ch === '=') {
      const key = raw.slice(tokenStart, i).trim().toLowerCase();
      vecMode = key === 'dir' || key === 'up' || key === 'target';
      vecCommas = 0;
      continue;
    }
    if (ch === ',') {
      if (vecMode && vecCommas < 2) {
        const rest = raw.slice(i + 1);
        const nextSeg = rest.split(/[:,]/, 1)[0].trim();
        if (NUM_TOKEN_RE.test(nextSeg)) {
          vecCommas++;
          continue;
        }
      }
      entries.push(raw.slice(start, i));
      start = i + 1;
      tokenStart = i + 1;
      vecMode = false;
      vecCommas = 0;
    }
  }
  entries.push(raw.slice(start));
  return entries.map((s) => s.trim()).filter(Boolean);
}

function finalizeViewSpec(name, opts) {
  const preset = Object.prototype.hasOwnProperty.call(VIEW_SPECS, name) ? VIEW_SPECS[name] : null;
  const hasDir = opts.dir !== undefined;
  const hasAz = opts.az !== undefined;
  const hasEl = opts.el !== undefined;
  if (hasDir && (hasAz || hasEl)) {
    throw new Error(`Invalid view "${name}": cannot combine dir with az/el.`);
  }
  if (!preset && !hasDir && !hasAz && !hasEl) {
    throw new Error(`Unknown view "${name}". Allowed: ${ALLOWED_VIEWS.join(', ')} (or specify dir= or az=/el=).`);
  }

  let unitDir;
  let azUsed;
  if (hasDir) {
    unitDir = parseVec3Value(opts.dir, 'dir', name);
  } else if (hasAz || hasEl) {
    const baseAngles = preset ? azElFromDir(preset.dir) : { az: -45, el: 25 };
    const az = hasAz ? (typeof opts.az === 'number' ? opts.az : parseFiniteNum(opts.az, 'az', name)) : baseAngles.az;
    const el = hasEl ? (typeof opts.el === 'number' ? opts.el : parseFiniteNum(opts.el, 'el', name)) : baseAngles.el;
    azUsed = az;
    unitDir = dirFromAzEl(az, el);
  } else {
    unitDir = normalizeVec3(preset.dir, 'dir', name);
  }

  const up = opts.up !== undefined
    ? orthonormalizeUp(parseVec3Value(opts.up, 'up', name), unitDir, name)
    : (!hasDir && !hasAz && !hasEl && preset)
      ? orthonormalizeUp(preset.up, unitDir, name)
      : defaultUpForDir(unitDir, azUsed);

  const projection = opts.projection !== undefined
    ? parseProjectionValue(opts.projection, name)
    : (preset?.projection ?? 'perspective');
  const fovY = opts.fovY !== undefined
    ? parseFov(opts.fovY, name)
    : (preset?.fovY ?? 32);
  const fill = opts.fill !== undefined ? parseFill(opts.fill, name) : undefined;
  const target = opts.target !== undefined ? parsePoint3Value(opts.target, 'target', name) : undefined;
  const dist = opts.dist !== undefined ? parseDist(opts.dist, name) : undefined;
  const label = typeof opts.label === 'string' && opts.label.trim()
    ? opts.label.trim().slice(0, 32)
    : (preset?.label ?? name.toUpperCase());

  const spec = {
    name,
    label,
    dir: unitDir,
    up,
    projection,
    fovY,
    ...(fill !== undefined ? { fill } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(dist !== undefined ? { dist } : {}),
  };
  if (!hasDir && !hasAz && !hasEl && opts.up === undefined && target === undefined && dist === undefined && preset?.pictureView) {
    spec.pictureView = preset.pictureView;
  }
  return spec;
}

/**
 * Parses `--views` inline spec string into `{ views, viewSpecs }` (100% backward-compatible
 * with preset lists like `iso,front,right,top`, deduplicating repeated view names).
 */
export function parseViewSpecs(raw) {
  const rawEntries = Array.isArray(raw) ? raw.map((s) => String(s).trim()).filter(Boolean) : splitViewEntries(String(raw ?? ''));
  if (rawEntries.length === 0) {
    throw new Error('Invalid --views value: must specify at least one view.');
  }
  const seen = new Set();
  const views = [];
  const viewSpecs = { ...VIEW_SPECS };

  for (const entry of rawEntries) {
    const tokens = entry.split(':').map((t) => t.trim()).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = validateViewName(tokens[0]);
    const opts = {};
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      const eq = tok.indexOf('=');
      if (eq === -1) {
        const flag = tok.toLowerCase();
        if (flag === 'persp' || flag === 'perspective') { opts.projection = 'perspective'; continue; }
        if (flag === 'ortho' || flag === 'orthographic') { opts.projection = 'orthographic'; continue; }
        throw new Error(`Unknown view option "${tok}" for view "${name}".`);
      }
      const key = tok.slice(0, eq).trim().toLowerCase();
      const val = tok.slice(eq + 1).trim();
      if (!val) throw new Error(`Missing value for option "${key}" in view "${name}".`);
      if (key === 'az') opts.az = val;
      else if (key === 'el') opts.el = val;
      else if (key === 'dir') opts.dir = val;
      else if (key === 'up') opts.up = val;
      else if (key === 'proj' || key === 'projection') opts.projection = val;
      else if (key === 'fov' || key === 'fovy') opts.fovY = val;
      else if (key === 'fill') opts.fill = val;
      else if (key === 'target') opts.target = val;
      else if (key === 'dist') opts.dist = val;
      else throw new Error(`Unknown view option "${key}" for view "${name}".`);
    }
    const spec = finalizeViewSpec(name, opts);
    if (!seen.has(name)) {
      seen.add(name);
      views.push(name);
      viewSpecs[name] = spec;
    }
  }
  if (views.length === 0) {
    throw new Error('Invalid --views value: must specify at least one view.');
  }
  return { views, viewSpecs };
}

/**
 * Parses `--views-json <file.json | inline-json>` into `{ views, viewSpecs }`.
 */
export function parseViewsJson(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new Error('Invalid --views-json value: empty input.');
  let text = trimmed;
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
    const absPath = resolve(trimmed);
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      throw new Error(`--views-json file not found: ${absPath}`);
    }
    text = readFileSync(absPath, 'utf8');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid --views-json JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Invalid --views-json: expected a non-empty JSON array of view objects.');
  }

  const seen = new Set();
  const views = [];
  const viewSpecs = { ...VIEW_SPECS };
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid --views-json entry at index ${i}: expected a plain object.`);
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_JSON_KEYS.has(key)) {
        throw new Error(`Unknown key "${key}" in --views-json entry ${i}.`);
      }
    }
    if (item.fov !== undefined && item.fovY !== undefined) {
      throw new Error(`Invalid --views-json entry ${i}: cannot specify both "fov" and "fovY".`);
    }
    const name = validateViewName(item.name);
    if (seen.has(name)) {
      throw new Error(`Duplicate view name "${name}" in --views-json.`);
    }
    const spec = finalizeViewSpec(name, {
      label: item.label,
      dir: item.dir,
      az: item.az,
      el: item.el,
      up: item.up,
      projection: item.projection,
      fovY: item.fovY !== undefined ? item.fovY : item.fov,
      fill: item.fill,
      target: item.target,
      dist: item.dist,
    });
    seen.add(name);
    views.push(name);
    viewSpecs[name] = spec;
  }
  return { views, viewSpecs };
}

/**
 * Resolves `options.views` / `options.viewSpecs` / `options.viewsJson` for `verifyAndRenderBarocad`.
 */
export function resolveViewsAndSpecs(options) {
  if (options.viewsJson) {
    return parseViewsJson(options.viewsJson);
  }
  if (options.viewSpecs) {
    const viewSpecs = { ...VIEW_SPECS, ...options.viewSpecs };
    const views = Array.isArray(options.views) && options.views.length > 0 ? options.views : [...DEFAULT_VIEWS];
    for (const name of views) {
      if (!viewSpecs[name]) {
        throw new Error(`Unknown view "${name}". Allowed: ${ALLOWED_VIEWS.join(', ')}.`);
      }
    }
    return { views, viewSpecs };
  }
  return parseViewSpecs(options.views ?? DEFAULT_VIEWS);
}

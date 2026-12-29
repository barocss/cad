/**
 * Motion keyframe sweep & kinematic interference telemetry helper for `barocad-gpu-verify.mjs`.
 * Zero external dependencies: reuses Node `zlib` for deterministic CPU-fallback contact sheet stitching
 * and shares the caller's WebGPU Chromium harness for locked-camera multi-frame PBR motion strips.
 */
import { createServer } from 'node:http';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { buildViewerRigConfig } from './barocad-gpu-style.mjs';
import { clipBodiesForSection } from './barocad-cpu-render.mjs';
import { resolveViewFill } from './barocad-gpu-view-specs.mjs';
import {
  EMPTY_MOTION_SWEEP_WARNING,
  applyRigidMateSweepsToSource,
  collectMateTargetPlaceParams,
  extractLimitedMates,
  resolveMateDrivenSweepSpecs,
} from './barocad-motion-mates.mjs';

export { EMPTY_MOTION_SWEEP_WARNING, extractLimitedMates };

export const DEFAULT_MOTION_FRAMES = 4;
export const MIN_MOTION_FRAMES = 2;
export const MAX_MOTION_FRAMES = 8;
export const DEFAULT_MOTION_VIEW = 'iso';

const MOTION_NAME_RE = /(?:_deg|_rad|_angle|_pitch|_yaw|_roll|_tilt|_flap|_steer|_stroke|_extend|_open|_slide|_hinge|_swivel|_sweep|_spin|_phase|_pos|_turn|_elev|_azimuth|^angle$|^pitch$|^yaw$|^roll$|^stroke$|^tilt$|^flap$|^steer$|^hinge$|^swivel$|^sweep$|^spin$)/i;
const MOTION_LABEL_RE = /\b(angle|deg|rad|pitch|yaw|roll|stroke|tilt|hinge|open|slide|swing|sweep|spin|turn|phase|azimuth|elev|extension|travel|rotation)\b/i;

const NUM_SRC = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?';
const UNIT_SRC = '(?:\\s*(?:mm|cm|deg|rad|in|m)\\b)?';
const PARAM_LINE_RE = new RegExp(
  `^(param\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*)(${NUM_SRC})(${UNIT_SRC})(\\s*\\[\\s*(${NUM_SRC})${UNIT_SRC}\\s*\\.\\.\\s*(${NUM_SRC})${UNIT_SRC}\\s*\\])?(.*)$`,
);

function splitCommentOutsideQuotes(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#') return [line.slice(0, i), line.slice(i)];
  }
  return [line, ''];
}

export const FONT_5X7 = Object.freeze({
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'I': ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  'J': ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  '%': ['11001', '11010', '00100', '00100', '01011', '10011', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
});

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', idat), makePngChunk('IEND', Buffer.alloc(0))]);
}

function drawLabelOnRgba(rgba, width, height, text, ox, oy) {
  const scale = 2;
  const charW = 6 * scale;
  const padX = 10;
  const padY = 6;
  const boxW = text.length * charW + padX * 2;
  const boxH = 7 * scale + padY * 2;
  for (let dy = 0; dy < boxH; dy++) {
    const py = oy + dy;
    if (py < 0 || py >= height) continue;
    for (let dx = 0; dx < boxW; dx++) {
      const px = ox + dx;
      if (px < 0 || px >= width) continue;
      const idx = (py * width + px) * 4;
      rgba[idx] = Math.round(rgba[idx] * 0.2 + 15 * 0.8);
      rgba[idx + 1] = Math.round(rgba[idx + 1] * 0.2 + 23 * 0.8);
      rgba[idx + 2] = Math.round(rgba[idx + 2] * 0.2 + 42 * 0.8);
      rgba[idx + 3] = 255;
    }
  }
  for (let ci = 0; ci < text.length; ci++) {
    const ch = text[ci];
    const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[' '];
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = ox + padX + ci * charW + gx * scale + sx;
            const py = oy + padY + gy * scale + sy;
            if (px < 0 || px >= width || py < 0 || py >= height) continue;
            const idx = (py * width + px) * 4;
            rgba[idx] = 248;
            rgba[idx + 1] = 250;
            rgba[idx + 2] = 252;
            rgba[idx + 3] = 255;
          }
        }
      }
    }
  }
}

export function parseMotionFrames(raw) {
  const num = Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid --motion-frames "${raw}". Expected a positive integer (clamped to ${MIN_MOTION_FRAMES}..${MAX_MOTION_FRAMES}).`);
  }
  return Math.max(MIN_MOTION_FRAMES, Math.min(MAX_MOTION_FRAMES, num));
}

export function parseBarocadParamDefs(source) {
  const lines = source.split(/\r?\n/);
  const defs = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const [code] = splitCommentOutsideQuotes(lines[lineIndex]);
    const match = PARAM_LINE_RE.exec(code);
    if (!match) continue;
    const name = match[2];
    const defaultVal = Number(match[3]);
    const unit = (match[4] ?? '').trim();
    const min = match[6] !== undefined ? Number(match[6]) : null;
    const max = match[7] !== undefined ? Number(match[7]) : null;
    const tail = match[8] ?? '';
    const labelMatch = /label\s*=\s*"([^"]*)"/.exec(tail);
    if (!Number.isFinite(defaultVal)) continue;
    defs.push({
      name,
      defaultVal,
      ...(unit ? { unit } : {}),
      min: min !== null && Number.isFinite(min) ? min : null,
      max: max !== null && Number.isFinite(max) ? max : null,
      label: labelMatch ? labelMatch[1] : '',
      lineIndex,
    });
  }
  return defs;
}

export function detectMotionSweepParams(source, compiled) {
  const defs = parseBarocadParamDefs(source);
  const ranged = defs.filter((d) => d.min !== null && d.max !== null && d.max > d.min);
  if (ranged.length === 0) {
    return resolveMateDrivenSweepSpecs(source, compiled, defs);
  }

  // Tier A: explicit kinematic/articulation param names or labels.
  const tierA = ranged.filter((d) => MOTION_NAME_RE.test(d.name) || (d.label && MOTION_LABEL_RE.test(d.label)));
  if (tierA.length > 0) return tierA;

  // Tier B: ranged params driving `place ... at=/rot=` on non-fixed `mate` targets.
  const tierB = collectMateTargetPlaceParams(source, compiled, ranged);
  if (tierB.length > 0) return tierB;

  // Tier C: fall back to all ranged params so simple parametric mechanisms sweep cleanly.
  return ranged;
}

const PARAM_UNIT_SCALE = Object.freeze({
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  deg: 1,
  rad: 180 / Math.PI,
});
const TOP_LEVEL_PARAM_RE = /^(param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.+)$/;
const SIMPLE_NUM_UNIT_RE = new RegExp(`^(${NUM_SRC})(\\s*(mm|cm|m|in|deg|rad))\\s*$`, 'i');

function splitParamRhsAndMeta(rest) {
  let quote = '';
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0) {
      if (ch === '[' && /^\[\s*[^,\]]*\.\./.test(rest.slice(i))) {
        const wsStart = rest.slice(0, i).trimEnd().length;
        return [rest.slice(0, wsStart), rest.slice(wsStart)];
      }
      if (/\s/.test(ch) && /^\s+(?:type|unit|label)\s*=/i.test(rest.slice(i))) {
        const wsStart = rest.slice(0, i).trimEnd().length;
        return [rest.slice(0, wsStart), rest.slice(wsStart)];
      }
    }
  }
  return [rest.trimEnd(), rest.slice(rest.trimEnd().length)];
}

export function rewriteBarocadParamValues(source, paramValues, options = {}) {
  const canonicalUnits = Boolean(options?.canonicalUnits);
  const lines = source.split(/\r?\n/);
  const updated = lines.map((rawLine) => {
    const [code, comment] = splitCommentOutsideQuotes(rawLine);
    // Only rewrite top-level `param` declarations (never indented `param` lines inside `tour:` blocks).
    const match = TOP_LEVEL_PARAM_RE.exec(code);
    if (!match) return rawLine;
    const prefix = match[1];
    const name = match[2];
    if (!Object.prototype.hasOwnProperty.call(paramValues, name)) return rawLine;
    const val = paramValues[name];
    if (!Number.isFinite(val)) return rawLine;
    const [rhsRaw, metaTail] = splitParamRhsAndMeta(match[3]);
    const simpleMatch = SIMPLE_NUM_UNIT_RE.exec(rhsRaw.trim());
    const inlineUnitSuffix = simpleMatch ? simpleMatch[2] : '';
    const inlineUnit = simpleMatch ? simpleMatch[3].toLowerCase() : '';
    const metaUnitMatch = /\bunit\s*=\s*(mm|cm|m|in|deg|rad)\b/i.exec(metaTail);
    const metaUnit = metaUnitMatch ? metaUnitMatch[1].toLowerCase() : '';

    let outVal = val;
    if (canonicalUnits) {
      const declaredUnit = metaUnit || inlineUnit;
      const scale = declaredUnit ? (PARAM_UNIT_SCALE[declaredUnit] ?? 1) : 1;
      outVal = val / scale;
    }
    if (simpleMatch && Math.abs(Number(simpleMatch[1]) - outVal) <= 1e-12) return rawLine;
    const formatted = Number(outVal.toFixed(6));
    const unitOut = metaUnit ? '' : inlineUnitSuffix;
    return `${prefix}${formatted}${unitOut}${metaTail}${comment}`;
  });
  return updated.join('\n');
}

function canonicalPairKey(pair) {
  return pair.bodyA <= pair.bodyB ? `${pair.bodyA} <-> ${pair.bodyB}` : `${pair.bodyB} <-> ${pair.bodyA}`;
}

function formatPairSummary(pair) {
  const isDeferred = Boolean(pair.volumeDeferred || pair.exactVolumeStatus === 'deferred_budget');
  return {
    bodyA: pair.bodyA,
    bodyB: pair.bodyB,
    interferenceVolumeMm3: Number(pair.interferenceVolumeMm3.toFixed(6)),
    minClearanceMm: Number(pair.minClearanceMm.toFixed(6)),
    ...(isDeferred ? { volumeDeferred: true, exactVolumeStatus: 'deferred_budget', exactVolumeMm3: null } : {}),
  };
}

function getBodyAabb(body) {
  const nb = body.nativeBounds;
  if (nb && Array.isArray(nb.min) && Array.isArray(nb.max)) {
    return [nb.min[0], nb.min[1], nb.min[2], nb.max[0], nb.max[1], nb.max[2]];
  }
  const pos = body.mesh?.positions;
  if (!pos || pos.length < 3) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i]; const y = pos[i + 1]; const z = pos[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return Number.isFinite(minX) ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
}

function checkCompiledStrictBrep(core, compiled, bodies, skipStrictBrepLoop = false) {
  const frameErrors = [];
  for (const chk of compiled.checks ?? []) {
    if (!chk.passed) frameErrors.push(`Check failed: ${chk.expr} (${chk.lhs} vs ${chk.rhs})`);
  }
  if (Array.isArray(compiled.kernelErrors) && compiled.kernelErrors.length > 0) {
    frameErrors.push(...compiled.kernelErrors);
  }
  if (bodies.length === 0) {
    frameErrors.push('Failed to evaluate solid bodies for motion frame.');
    return { manifoldOk: false, frameErrors };
  }
  let manifoldOk = true;
  if (!skipStrictBrepLoop && typeof core.partBreps === 'function' && typeof core.checkBrep === 'function') {
    const brepEntries = core.partBreps(compiled.doc);
    if (brepEntries.length === 0) {
      manifoldOk = false;
      frameErrors.push('strictBrep: partBreps returned 0 kernel B-Rep outputs');
    } else {
      for (const { key, brep } of brepEntries) {
        const rep = core.checkBrep(brep, { strict: true });
        if (!rep.valid) {
          manifoldOk = false;
          for (const issue of rep.issues) frameErrors.push(`strict checkBrep [${key}]: ${issue}`);
        }
      }
    }
  }
  return { manifoldOk, frameErrors };
}

function maxBodyGeometricDelta(basePf, testPf) {
  if (!basePf?.compiled || !testPf?.compiled) return Infinity;
  if (basePf.byName.size !== testPf.byName.size) return Infinity;
  let maxDelta = 0;
  for (const [name, a] of basePf.byName.entries()) {
    const b = testPf.byName.get(name);
    if (!b) return Infinity;
    const dVol = Math.abs(a.vol - b.vol);
    if (dVol > maxDelta) maxDelta = dVol;
    for (let i = 0; i < 3; i++) {
      const dc = Math.abs((a.centroid[i] ?? 0) - (b.centroid[i] ?? 0));
      if (dc > maxDelta) maxDelta = dc;
    }
    if (Boolean(a.aabb) !== Boolean(b.aabb)) return Infinity;
    if (a.aabb && b.aabb) {
      for (let i = 0; i < 6; i++) {
        const db = Math.abs(a.aabb[i] - b.aabb[i]);
        if (db > maxDelta) maxDelta = db;
      }
    }
  }
  return maxDelta;
}

function snapshotPreparedFrame(core, frameSource, filename) {
  const compiled = core.compileBarocad(frameSource, filename);
  if (!compiled.ok) return null;
  const evalResult = compiled.evalResult ?? core.evaluateDoc(compiled.doc, 1);
  const bodies = evalResult.ok ? evalResult.bodies : [];
  const byName = new Map();
  const docBodies = compiled.doc?.bodies ?? {};
  for (const b of bodies) {
    const name = docBodies[b.key]?.name || b.key;
    const c = Array.isArray(b.centroid) ? b.centroid : [0, 0, 0];
    const vol = typeof b.volume === 'number' && Number.isFinite(b.volume) ? b.volume : 0;
    byName.set(name, { key: b.key, name, centroid: c, vol, aabb: getBodyAabb(b) });
  }
  return { compiled, bodies, byName };
}

function detectNoOpSweepParams(core, source, filename, sweepParams, preparedFrames) {
  const noOpParams = [];
  if (sweepParams.length === 0) return noOpParams;
  const validFrames = preparedFrames.filter((pf) => pf.compiled);
  if (validFrames.length < 2) return noOpParams;

  if (sweepParams.length === 1) {
    let maxDelta = 0;
    for (let k = 1; k < validFrames.length; k++) {
      const d = maxBodyGeometricDelta(validFrames[0], validFrames[k]);
      if (d > maxDelta) maxDelta = d;
    }
    if (maxDelta >= 1e-6) return noOpParams;
    // Fall through to [0.37, 1] probe so symmetric rotations (e.g. [-180..180] with 2/3 frames) are never falsely flagged.
  }

  for (const p of sweepParams) {
    if (p.max === p.min) {
      noOpParams.push(p.name);
      continue;
    }
    const buildProbeSource = (val) => (p.kind === 'mate-rigid'
      ? applyRigidMateSweepsToSource(source, [p], { [p.name]: val })
      : rewriteBarocadParamValues(source, { [p.name]: val }));
    const baseSnap = snapshotPreparedFrame(core, buildProbeSource(p.min), filename);
    if (!baseSnap) continue;
    let maxDelta = 0;
    for (const frac of [0.37, 1]) {
      const val = Number((p.min + frac * (p.max - p.min)).toFixed(6));
      const testSnap = snapshotPreparedFrame(core, buildProbeSource(val), filename);
      if (!testSnap) {
        maxDelta = Infinity;
        break;
      }
      const d = maxBodyGeometricDelta(baseSnap, testSnap);
      if (d > maxDelta) maxDelta = d;
    }
    if (maxDelta < 1e-6) noOpParams.push(p.name);
  }
  return noOpParams;
}

export function evaluateMotionFrames(core, source, filename, sweepParams, frameCount, options = {}) {
  const count = parseMotionFrames(frameCount);
  const preparedFrames = [];
  const warnings = [];
  const staticBaseline = options?.staticBaseline ?? null;
  const compileCache = new Map();

  const buildByName = (compiled, bodies) => {
    const byName = new Map();
    const docBodies = compiled.doc?.bodies ?? {};
    for (const b of bodies) {
      const name = docBodies[b.key]?.name || b.key;
      const c = Array.isArray(b.centroid) ? b.centroid : [0, 0, 0];
      const vol = typeof b.volume === 'number' && Number.isFinite(b.volume) ? b.volume : 0;
      byName.set(name, { key: b.key, name, centroid: c, vol, aabb: getBodyAabb(b) });
    }
    return byName;
  };

  // Pass 1: compile each unique keyframe source once & collect semantic body bounds/centroids.
  for (let index = 0; index < count; index++) {
    const t = count === 1 ? 0 : Number((index / (count - 1)).toFixed(6));
    const params = {};
    for (const p of sweepParams) {
      params[p.name] = Number((p.min + t * (p.max - p.min)).toFixed(6));
    }
    const frameSource = sweepParams.length > 0
      ? applyRigidMateSweepsToSource(rewriteBarocadParamValues(source, params), sweepParams, params)
      : source;
    let cached = compileCache.get(frameSource);
    if (!cached) {
      if (frameSource === source && staticBaseline?.compiled?.ok && Array.isArray(staticBaseline.bodies)) {
        cached = {
          compiled: staticBaseline.compiled,
          bodies: staticBaseline.bodies,
          byName: buildByName(staticBaseline.compiled, staticBaseline.bodies),
          errors: [],
          fromStaticBaseline: true,
        };
      } else {
        const compiled = core.compileBarocad(frameSource, filename);
        if (!compiled.ok) {
          cached = { compiled: null, bodies: [], byName: new Map(), errors: [...compiled.errors], fromStaticBaseline: false };
        } else {
          const evalResult = compiled.evalResult ?? core.evaluateDoc(compiled.doc, 1);
          const bodies = evalResult.ok ? evalResult.bodies : [];
          cached = { compiled, bodies, byName: buildByName(compiled, bodies), errors: [], fromStaticBaseline: false };
        }
      }
      compileCache.set(frameSource, cached);
    }
    preparedFrames.push({ index, t, params, frameSource, ...cached });
  }

  const isLargeAssembly = preparedFrames.some((pf) => pf.bodies.length > 400);
  const skipClearance = Boolean(options?.skipClearance || isLargeAssembly);
  if (skipClearance && preparedFrames.some((pf) => pf.bodies.length >= 2)) {
    const maxBodies = Math.max(...preparedFrames.map((pf) => pf.bodies.length));
    const reason = options?.skipClearance ? '--skip-clearance' : `${maxBodies} bodies > 400`;
    warnings.push(`Motion pairwise assembly clearance skipped (${reason}).`);
  }
  const noOpParams = detectNoOpSweepParams(core, source, filename, sweepParams, preparedFrames);
  for (const name of noOpParams) {
    warnings.push(`Motion sweep for param "${name}" produced zero geometric change (unbound or no-op param).`);
  }

  const frames = [];
  const sceneEntries = [];
  let baselineKeys = null;
  const evalCache = new Map();
  let deferredWarned = false;

  for (const pf of preparedFrames) {
    if (!pf.compiled) {
      if (pf.index === 0) {
        baselineKeys = new Set();
      }
      frames.push({
        index: pf.index,
        t: pf.t,
        params: pf.params,
        bodyCount: 0,
        manifoldOk: false,
        clearanceSkipped: skipClearance,
        interferenceCount: skipClearance ? null : 0,
        interferenceVolumeMm3: skipClearance ? null : 0,
        interferingPairs: [],
        newInterferencePairs: [],
        strokeClean: false,
        errors: pf.errors,
        imagePath: null,
      });
      sceneEntries.push(null);
      continue;
    }

    const frameSkipped = skipClearance && pf.bodies.length >= 2;
    let evaluated = evalCache.get(pf.frameSource);
    if (!evaluated) {
      const brepCheck = checkCompiledStrictBrep(
        core,
        pf.compiled,
        pf.bodies,
        Boolean(pf.fromStaticBaseline && staticBaseline?.manifoldOk === true),
      );
      const clearance = frameSkipped || pf.bodies.length < 2
        ? { overlappingPairs: [], totalInterferenceVolumeMm3: 0, minClearanceMm: null }
        : (pf.fromStaticBaseline && staticBaseline?.clearance)
          ? staticBaseline.clearance
          : core.analyzeBarocadAssemblyClearance(pf.compiled, { maxDistanceMm: 2.0 });
      if (!deferredWarned && clearance.exactVolumeDeferredCount > 0) {
        deferredWarned = true;
        warnings.push(`Motion clearance deferred exact Boolean volume on ${clearance.exactVolumeDeferredCount} pair(s) due to exact-boolean time budget.`);
      }
      const sortedPairs = [...clearance.overlappingPairs].sort(
        (a, b) => b.interferenceVolumeMm3 - a.interferenceVolumeMm3,
      );
      evaluated = {
        manifoldOk: brepCheck.manifoldOk,
        frameErrors: brepCheck.frameErrors,
        clearance,
        sortedPairs,
      };
      evalCache.set(pf.frameSource, evaluated);
    }

    const { manifoldOk, frameErrors, clearance, sortedPairs } = evaluated;
    const currentKeys = new Set(sortedPairs.map(canonicalPairKey));
    if (pf.index === 0) {
      baselineKeys = currentKeys;
    }
    const baseSet = baselineKeys ?? new Set();
    const newPairs = pf.index === 0
      ? []
      : sortedPairs.filter((pair) => !baseSet.has(canonicalPairKey(pair)));
    const strokeClean = !manifoldOk || pf.bodies.length === 0 || frameErrors.length > 0
      ? false
      : frameSkipped
        ? null
        : (sortedPairs.length === 0 && newPairs.length === 0);

    frames.push({
      index: pf.index,
      t: pf.t,
      params: pf.params,
      bodyCount: pf.bodies.length,
      manifoldOk,
      clearanceSkipped: frameSkipped,
      interferenceCount: frameSkipped ? null : sortedPairs.length,
      interferenceVolumeMm3: frameSkipped ? null : Number(clearance.totalInterferenceVolumeMm3.toFixed(6)),
      interferingPairs: sortedPairs.slice(0, 10).map(formatPairSummary),
      newInterferencePairs: newPairs.slice(0, 25).map(formatPairSummary),
      strokeClean,
      errors: frameErrors,
      imagePath: null,
    });
    sceneEntries.push({ compiled: pf.compiled, bodies: pf.bodies });
  }

  const cleanCount = frames.filter((f) => f.strokeClean === true).length;
  const allSkipped = frames.length > 0 && frames.every((f) => f.strokeClean === null);
  const activeRatio = sweepParams.length > 0
    ? (sweepParams.length - noOpParams.length) / sweepParams.length
    : 1;
  const effectiveCleanStrokeRatio = allSkipped
    ? null
    : Number(((cleanCount / Math.max(1, frames.length)) * activeRatio).toFixed(6));
  return { frames, sceneEntries, effectiveCleanStrokeRatio, noOpParams, warnings };
}

export function stitchMotionContactSheetPng(decodedTiles, labels, outPath, bgRgb) {
  const validTiles = decodedTiles.filter(Boolean);
  if (validTiles.length === 0) return null;
  const cellW = Math.max(...validTiles.map((t) => t.width));
  const cellH = Math.max(...validTiles.map((t) => t.height));
  const count = decodedTiles.length;
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const sheetW = cellW * cols;
  const sheetH = cellH * rows;
  const rgba = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let i = 0; i < sheetW * sheetH; i++) {
    rgba[i * 4] = bgRgb[0];
    rgba[i * 4 + 1] = bgRgb[1];
    rgba[i * 4 + 2] = bgRgb[2];
    rgba[i * 4 + 3] = 255;
  }

  for (let i = 0; i < count; i++) {
    const tile = decodedTiles[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = col * cellW;
    const oy = row * cellH;
    if (tile) {
      const dxOff = Math.floor((cellW - tile.width) / 2);
      const dyOff = Math.floor((cellH - tile.height) / 2);
      for (let y = 0; y < tile.height; y++) {
        const srcRow = y * tile.width * 4;
        const dstRow = ((oy + dyOff + y) * sheetW + ox + dxOff) * 4;
        rgba.set(tile.rgba.subarray(srcRow, srcRow + tile.width * 4), dstRow);
      }
    }
    drawLabelOnRgba(rgba, sheetW, sheetH, labels[i] ?? `T=${i}`, ox + 12, oy + 12);
  }
  writeFileSync(outPath, encodeRgbaToPng(sheetW, sheetH, rgba));
  return outPath;
}

export function computeUnionBounds(scenePayloads) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const scene of scenePayloads) {
    if (!scene?.bodies) continue;
    for (const body of scene.bodies) {
      const pos = body.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

async function renderMotionWithWebGpu(scenePayloads, labels, viewSpec, width, height, outDir, deps) {
  const chromePath = deps.findChromeBinary();
  if (!chromePath) throw new Error('Chrome/Chromium binary not found for WebGPU motion rendering.');
  const chromium = deps.loadPlaywrightChromium();
  if (!chromium) throw new Error('Playwright package could not be resolved for WebGPU motion rendering.');
  const firstValid = scenePayloads.find(Boolean);
  if (!firstValid) throw new Error('No valid motion keyframes to render.');

  const viewerBundle = await deps.loadGpuViewerBundle();
  const studio = firstValid.studio;
  const html = deps.buildHarnessHtml(width, height, studio.background);
  const bgRgb = deps.hexToRgb(studio.background);
  const unionBounds = computeUnionBounds(scenePayloads);
  const sceneBuffers = scenePayloads.map((p) => (p ? Buffer.from(JSON.stringify({ ...p, rig: buildViewerRigConfig(p.studio) }), 'utf8') : null));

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
    const sm = /^\/motion-scene\/(\d+)\.json$/.exec(req.url ?? '');
    if (sm) {
      const idx = Number(sm[1]);
      const buf = sceneBuffers[idx];
      if (buf) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(buf);
        return;
      }
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise((resListen) => server.listen(0, '127.0.0.1', resListen));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  let browser;
  const consoleErrors = [];
  try {
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        '--enable-unsafe-webgpu',
        '--ignore-gpu-blocklist',
        ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
      ],
    });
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
      const { createViewer, productGroundShadow, studioEnvironment, PROCEDURAL_SURFACE_FINISHES } = await import('/gpu-viewer.js');
      const canvas = document.getElementById('viewport');
      canvas.width = opts.width;
      canvas.height = opts.height;

      const fitBoxToCamera = (camera, box, unitDir, up, aspect, fill = 0.8) => {
        const cx = 0.5 * (box.min[0] + box.max[0]);
        const cy = 0.5 * (box.min[1] + box.max[1]);
        const cz = 0.5 * (box.min[2] + box.max[2]);
        const dx = Math.max(1e-3, box.max[0] - box.min[0]);
        const dy = Math.max(1e-3, box.max[1] - box.min[1]);
        const dz = Math.max(1e-3, box.max[2] - box.min[2]);
        const diag = Math.hypot(dx, dy, dz);
        camera.up = up;
        camera.target = [cx, cy, cz];
        camera.position = [cx + unitDir[0] * diag * 2, cy + unitDir[1] * diag * 2, cz + unitDir[2] * diag * 2];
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
          const dist = Math.max(diag * 2.5, halfD + 10);
          camera.position = [cx + unitDir[0] * dist, cy + unitDir[1] * dist, cz + unitDir[2] * dist];
          camera.orthoHalfHeight = Math.max(halfH, halfW / Math.max(1e-3, aspect)) / fill;
        } else {
          const tanY = Math.tan((camera.fovY * Math.PI) / 360);
          const tanX = tanY * Math.max(1e-3, aspect);
          const dist = Math.max(halfH / (tanY * fill), halfW / (tanX * fill)) + halfD * 0.55;
          camera.position = [cx + unitDir[0] * dist, cy + unitDir[1] * dist, cz + unitDir[2] * dist];
          camera.orthoHalfHeight = undefined;
        }
      };

      const scratch = document.createElement('canvas');
      scratch.width = opts.width;
      scratch.height = opts.height;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      const aspect = opts.width / Math.max(1, opts.height);
      const vLen = Math.hypot(opts.view.dir[0], opts.view.dir[1], opts.view.dir[2]) || 1;
      const unitDir = [opts.view.dir[0] / vLen, opts.view.dir[1] / vLen, opts.view.dir[2] / vLen];
      const frameOutputs = [];

      for (let idx = 0; idx < opts.count; idx++) {
        if (!opts.present[idx]) {
          frameOutputs.push(null);
          continue;
        }
        const sceneData = await (await fetch(`/motion-scene/${idx}.json`)).json();
        const st = sceneData.studio;
        const isProduct = Boolean(st.isStudio || st.renderStyle === 'product' || st.renderStyle === 'studio-warm');
        const isWarm = st.renderStyle === 'studio-warm';
        const viewer = await createViewer(canvas, { antialias: true, pixelRatio: 1, background: st.background, renderStyle: st.renderStyle ?? 'cad' });
        const envTex = (isWarm || isProduct) ? null : viewer.createTexture(studioEnvironment(st.envPreset, 512), { srgb: true, mipmaps: true });
        viewer.environment = envTex ? { ...sceneData.rig.environment, map: envTex } : sceneData.rig.environment;
        viewer.lights = sceneData.rig.lights;
        viewer.grid = { visible: false };
        for (const body of sceneData.bodies) {
          viewer.add(
            {
              positions: new Float64Array(body.positions),
              ...(body.normals ? { normals: new Float32Array(body.normals) } : {}),
              indices: new Uint32Array(body.indices),
            },
            {
              ...(sceneData.section ? { cap: true } : {}),
              material: {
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
          if (st.edgeOverlay !== false && body.edgeSegments && body.edgeSegments.length >= 6) {
            viewer.add(
              { topology: 'lines', positions: new Float64Array(body.edgeSegments) },
              { material: { color: st.edgeColor, unlit: true, lineWidth: st.isBright ? 1.2 : 0.9, opacity: st.isBright ? 0.85 : 0.45 } },
            );
          }
        }
        if (sceneData.section) viewer.clipPlane = sceneData.section;
        const bounds = opts.unionBounds ?? viewer.sceneBounds();
        if (!bounds) {
          viewer.dispose();
          frameOutputs.push(null);
          continue;
        }
        if (isProduct && viewer.environment.ambientOcclusion) {
          const diag = Math.max(1e-3, Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]));
          const aoRadius = Math.max(0.5, Math.min(24, diag * 0.045));
          viewer.environment = { ...viewer.environment, ambientOcclusion: { ...viewer.environment.ambientOcclusion, radius: aoRadius } };
        }
        if (sceneData.rig.shadowCatcher) {
          const catcher = productGroundShadow(bounds, sceneData.rig.shadowCatcher);
          viewer.add(catcher.geometry, catcher.options);
        }
        viewer.camera.projection = opts.view.projection;
        viewer.camera.fovY = opts.view.fovY;
        fitBoxToCamera(viewer.camera, bounds, unitDir, opts.view.up, aspect, opts.viewFill);
        for (let f = 0; f < 3; f++) {
          viewer.render();
          await new Promise((r) => requestAnimationFrame(r));
        }
        viewer.render();
        sctx.clearRect(0, 0, opts.width, opts.height);
        sctx.drawImage(canvas, 0, 0, opts.width, opts.height);
        const img = sctx.getImageData(0, 0, opts.width, opts.height).data;
        let nonBg = 0;
        const totalPx = opts.width * opts.height;
        for (let i = 0; i < totalPx * 4; i += 4) {
          if (
            Math.abs(img[i] - opts.bgRgb[0]) > 8
            || Math.abs(img[i + 1] - opts.bgRgb[1]) > 8
            || Math.abs(img[i + 2] - opts.bgRgb[2]) > 8
          ) {
            nonBg++;
          }
        }
        frameOutputs.push({
          dataUrl: scratch.toDataURL('image/png'),
          nonBackgroundRatio: nonBg / Math.max(1, totalPx),
        });
        viewer.dispose();
      }

      const cols = opts.count <= 1 ? 1 : opts.count <= 4 ? 2 : Math.ceil(Math.sqrt(opts.count));
      const rows = Math.ceil(opts.count / cols);
      const sheet = document.createElement('canvas');
      sheet.width = opts.width * cols;
      sheet.height = opts.height * rows;
      const cctx = sheet.getContext('2d');
      cctx.fillStyle = opts.background;
      cctx.fillRect(0, 0, sheet.width, sheet.height);

      for (let i = 0; i < opts.count; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const ox = col * opts.width;
        const oy = row * opts.height;
        const fo = frameOutputs[i];
        if (fo) {
          const imgEl = new Image();
          await new Promise((resLoad, rejLoad) => {
            imgEl.onload = resLoad;
            imgEl.onerror = rejLoad;
            imgEl.src = fo.dataUrl;
          });
          cctx.drawImage(imgEl, ox, oy, opts.width, opts.height);
        }
        cctx.strokeStyle = opts.isBright ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.25)';
        cctx.lineWidth = 2;
        cctx.strokeRect(ox + 1, oy + 1, opts.width - 2, opts.height - 2);
        cctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
        cctx.fillRect(ox + 14, oy + 14, 96, 26);
        cctx.fillStyle = '#f8fafc';
        cctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        cctx.fillText(opts.labels[i], ox + 26, oy + 32);
      }
      return { frameOutputs, contactSheetDataUrl: sheet.toDataURL('image/png') };
    }, {
      count: scenePayloads.length,
      present: scenePayloads.map(Boolean),
      width,
      height,
      bgRgb,
      background: studio.background,
      isBright: studio.isBright,
      unionBounds,
      view: viewSpec,
      viewFill: resolveViewFill(viewSpec),
      labels,
    });

    if (consoleErrors.length > 0) {
      throw new Error(`Browser WebGPU motion errors detected:\n${consoleErrors.join('\n')}`);
    }
    const imagePaths = [];
    const ratios = [];
    for (let i = 0; i < rendered.frameOutputs.length; i++) {
      const fo = rendered.frameOutputs[i];
      if (!fo) {
        imagePaths.push(null);
        ratios.push(0);
        continue;
      }
      const outPath = join(outDir, `motion-${i}.png`);
      writeFileSync(outPath, Buffer.from(fo.dataUrl.slice(fo.dataUrl.indexOf(',') + 1), 'base64'));
      imagePaths.push(outPath);
      ratios.push(Number(fo.nonBackgroundRatio.toFixed(6)));
    }
    const contactSheetPath = join(outDir, 'motion-contact-sheet.png');
    writeFileSync(
      contactSheetPath,
      Buffer.from(rendered.contactSheetDataUrl.slice(rendered.contactSheetDataUrl.indexOf(',') + 1), 'base64'),
    );
    return { backend: 'webgpu', imagePaths, ratios, contactSheetPath };
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections?.();
    await new Promise((resClose) => server.close(resClose));
  }
}

async function renderMotionWithCpuFallback(core, sceneEntries, labels, viewSpec, width, height, outDir, cpuMode, deps) {
  if (cpuMode === 'studio' && deps.renderMotionWithCpuStudio) {
    return deps.renderMotionWithCpuStudio({ core, sceneEntries, labels, viewSpec, width, height, outDir, deps });
  }
  const shading = cpuMode === 'shaded' ? 'shaded' : 'flat';
  const cellSize = Math.max(64, Math.min(1000, Math.min(width, height)));
  const imagePaths = [];
  const ratios = [];
  const decodedTiles = [];
  for (let i = 0; i < sceneEntries.length; i++) {
    const entry = sceneEntries[i];
    if (!entry || entry.bodies.length === 0) {
      imagePaths.push(null);
      ratios.push(0);
      decodedTiles.push(null);
      continue;
    }
    const renderBodies = clipBodiesForSection(entry.compiled, entry.bodies);
    const res = await core.renderPictureView(entry.compiled.doc, renderBodies, {
      ...(viewSpec.camera ? { camera: viewSpec.camera } : { view: viewSpec.pictureView }),
      size: cellSize,
      fill: resolveViewFill(viewSpec),
      hiddenLines: false,
      shading,
    });
    if (typeof res === 'string') {
      throw new Error(`CPU motion fallback (${shading}) failed for frame ${i}: ${res}`);
    }
    const outPath = join(outDir, `motion-${i}.png`);
    writeFileSync(outPath, res.png);
    const decoded = deps.decodePngToRgba(res.png);
    imagePaths.push(outPath);
    ratios.push(Number(deps.computeNonBackgroundRatio(decoded.rgba, [255, 255, 255], 8).toFixed(6)));
    decodedTiles.push(decoded);
  }
  const contactSheetPath = stitchMotionContactSheetPng(
    decodedTiles,
    labels,
    join(outDir, 'motion-contact-sheet.png'),
    [255, 255, 255],
  );
  return { backend: 'cpu-fallback', imagePaths, ratios, contactSheetPath };
}

export async function runMotionVerification({
  core,
  source,
  filename,
  compiled,
  outDir,
  frameCount,
  motionView,
  width,
  height,
  backend,
  cpuMode = 'flat',
  skipClearance = false,
  staticBaseline = null,
  deps,
}) {
  const sweepParams = detectMotionSweepParams(source, compiled);
  const { frames, sceneEntries, effectiveCleanStrokeRatio, noOpParams, warnings } = evaluateMotionFrames(
    core,
    source,
    filename,
    sweepParams,
    frameCount,
    { skipClearance, staticBaseline },
  );
  if (sweepParams.length === 0) {
    warnings.push(EMPTY_MOTION_SWEEP_WARNING);
  }
  const labels = frames.map((f) => `T=${Math.round(f.t * 100)}%`);
  const viewSpec = deps.viewSpecs[motionView];
  let renderOut;

  if (sceneEntries.some((entry) => entry && entry.bodies.length > 0)) {
    if (backend === 'cpu') {
      renderOut = await renderMotionWithCpuFallback(core, sceneEntries, labels, viewSpec, width, height, outDir, cpuMode, deps);
    } else {
      const payloads = sceneEntries.map((entry) => (entry && entry.bodies.length > 0 ? deps.buildScenePayload(entry.compiled, entry.bodies) : null));
      try {
        renderOut = await renderMotionWithWebGpu(payloads, labels, viewSpec, width, height, outDir, deps);
      } catch (err) {
        if (deps.isExplicitOverrideError(err) || backend === 'webgpu') throw err;
        renderOut = await renderMotionWithCpuFallback(core, sceneEntries, labels, viewSpec, width, height, outDir, cpuMode, deps);
      }
    }
    for (let i = 0; i < frames.length; i++) {
      frames[i].imagePath = renderOut.imagePaths[i] ?? null;
      frames[i].nonBackgroundRatio = renderOut.ratios[i] ?? 0;
    }
  }

  return {
    frameCount: frames.length,
    view: motionView,
    sweptParams: sweepParams.map((p) => p.name),
    noOpParams,
    contactSheetPath: renderOut?.contactSheetPath ?? null,
    frames,
    effectiveCleanStrokeRatio,
    warnings,
  };
}

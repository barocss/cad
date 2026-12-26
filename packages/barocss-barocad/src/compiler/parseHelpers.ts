import type { DocPlane } from '@barocss/cad-model/doc';
import { evaluateBarocadExpr } from '../expr.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  SHELL_OPEN_DIRS,
  type Mat3,
  type PlaceStatement,
  type PlacementEntry,
  type RepeatBlock,
} from './types.js';

/** Extracts the first fenced `barocad` / `cad` / `partdown` block from LLM markdown. */
export function extractBarocadBlock(markdown: string): string | null {
  const match = markdown.match(/```(?:barocad|cad|partdown)\s*\r?\n([\s\S]*?)```/i);
  if (!match) return null;
  const code = match[1].trim();
  return code.length > 0 ? code : null;
}

/** Removes the fenced `barocad` block from markdown to keep the chat bubble clean. */
export function stripBarocadBlock(markdown: string): string {
  return markdown.replace(/```(?:barocad|cad|partdown)\s*\r?\n[\s\S]*?```/gi, '').trim();
}

/** Replaces a single `param <name> = <expr>` value in BaroCAD source for instant live edits. */
export function updateBarocadParam(source: string, name: string, newValue: number): string {
  if (!Number.isFinite(newValue)) return source;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(\\s*param\\s+${escaped}\\s*=\\s*)([^\\r\\n]*?)(\\s*(?:\\[|#|\\/\\/)[^\\r\\n]*)?$`, 'm');
  const formatted = Number.isInteger(newValue) ? String(newValue) : String(Math.round(newValue * 1000) / 1000);
  return source.replace(re, (_m, prefix: string, _oldVal: string, rest?: string) => `${prefix}${formatted}${rest ? ` ${rest.trimStart()}` : ''}`);
}

/** Builds a clean `.barocad` download filename from a document name. */
export function buildBarocadDownloadFilename(fileName: string): string {
  const base = fileName
    .trim()
    .replace(/\.(barocad|bcad|step|stp|stl|3mf|obj)$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'model'}.barocad`;
}

/** Formats a kernel `FriendlyError` or generic error into a concise diagnostic string. */
export function formatKernelEvalError(rawErr: unknown): string {
  if (typeof rawErr === 'string' && rawErr.trim()) return rawErr.trim();
  if (rawErr && typeof rawErr === 'object') {
    const obj = rawErr as {
      detail?: unknown;
      message?: unknown;
      title?: unknown;
      feature?: unknown;
      code?: unknown;
    };
    const detail = typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim() : undefined;
    const message = typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : undefined;
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
    const feature = typeof obj.feature === 'string' && obj.feature.trim() ? `[${obj.feature.trim()}] ` : '';
    const primary = detail ?? message ?? title;
    if (primary) return `${feature}${primary}`;
  }
  return 'Script evaluated to 0 solid bodies';
}

export function stripComment(line: string): string {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '#') return line.slice(0, i);
    else if (!inQuotes && ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

export function parseKvArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && /[A-Za-z0-9_]/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    while (i < len && /\s/.test(raw[i])) i++;
    if (!key || raw[i] !== '=') {
      while (i < len && !/\s/.test(raw[i])) i++;
      continue;
    }
    i++;
    while (i < len && /\s/.test(raw[i])) i++;
    const valStart = i;
    if (raw[i] === '"') {
      i++;
      while (i < len && raw[i] !== '"') i++;
      if (i < len) i++;
    } else if (raw[i] === '[') {
      let depth = 0;
      while (i < len) {
        if (raw[i] === '[') depth++;
        else if (raw[i] === ']') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
    } else {
      let paren = 0;
      while (i < len) {
        const ch = raw[i];
        if (ch === '(') paren++;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (paren === 0 && /\s/.test(ch)) {
          const rest = raw.slice(i).trimStart();
          if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(rest)) break;
        }
        i++;
      }
    }
    out[key] = raw.slice(valStart, i).trim();
  }
  return out;
}

export function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = inner.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function parseVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
): [number, number, number] {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Expected [x,y,z], got "${raw}"`);
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 3) throw new Error(`Expected 3 components in "${raw}"`);
  return [evaluateBarocadExpr(parts[0], env), evaluateBarocadExpr(parts[1], env), evaluateBarocadExpr(parts[2], env)];
}

export function parseVec2(raw: string, env: Readonly<Record<string, number>>): [number, number] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Expected [a,b], got "${raw}"`);
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) throw new Error(`Expected 2 components in "${raw}"`);
  return [evaluateBarocadExpr(parts[0], env), evaluateBarocadExpr(parts[1], env)];
}

export function extractLeadingArrayAndRest(raw: string, label: string): { arrRaw: string; restRaw: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) throw new Error(`Expected ${label} [[x,y], ...], got "${raw}"`);
  let depth = 0;
  let endIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx < 0) throw new Error(`Unterminated ${label} array in "${raw}"`);
  return {
    arrRaw: trimmed.slice(0, endIdx + 1),
    restRaw: trimmed.slice(endIdx + 1).trim(),
  };
}

export function assertAllowedKvKeys(
  kv: Readonly<Record<string, string>>,
  allowed: ReadonlySet<string>,
  construct: string,
): void {
  for (const key of Object.keys(kv)) {
    if (!allowed.has(key)) {
      throw new Error(`Unknown option "${key}" on ${construct}`);
    }
  }
}

export function normalizeAngle180(rawDeg: number): number {
  let d = ((rawDeg % 360) + 360) % 360;
  if (d > 180 + 1e-9) d -= 360;
  if (Math.abs(d - 180) <= 1e-9) d = 180;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

export function normalizeHalfPitchDeg(rawDeg: number, teeth: number): number {
  const pitchDeg = 360 / teeth;
  const halfPitch = pitchDeg / 2;
  let d = ((rawDeg % pitchDeg) + pitchDeg) % pitchDeg;
  if (d > halfPitch + 1e-9) d -= pitchDeg;
  if (Math.abs(d - halfPitch) <= 1e-9) d = halfPitch;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

export function normalizeHalfPitchMm(rawMm: number, pitchMm: number): number {
  const halfPitch = pitchMm / 2;
  let d = ((rawMm % pitchMm) + pitchMm) % pitchMm;
  if (d > halfPitch + 1e-9) d -= pitchMm;
  if (Math.abs(d - halfPitch) <= 1e-9) d = halfPitch;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

export function parseQuotedString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

export function parseColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(cleaned) ? cleaned : undefined;
}

export function parseIdent(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(cleaned) ? cleaned : undefined;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12)) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function buildStrutXAxis(u: readonly [number, number, number]): [number, number, number] {
  const xy = Math.hypot(u[0], u[1]);
  if (xy > 1e-6) {
    return [-u[1] / xy, u[0] / xy, 0];
  }
  return [1, 0, 0];
}

export function parseShellOpenTokens(rawOpen: string | undefined): string[] {
  if (rawOpen === undefined) return [];
  const trimmed = rawOpen.trim().replace(/^["']|["']$/g, '').trim();
  if (trimmed.length === 0) {
    throw new Error('shell open cannot be empty');
  }
  const hasLeft = trimmed.startsWith('[');
  const hasRight = trimmed.endsWith(']');
  if (hasLeft !== hasRight) {
    throw new Error(`Invalid shell open list "${rawOpen}" (unbalanced brackets)`);
  }
  const inner = hasLeft ? trimmed.slice(1, -1).trim() : trimmed;
  if (inner.includes('[') || inner.includes(']')) {
    throw new Error(`Invalid shell open list "${rawOpen}"`);
  }
  if (hasLeft && inner.length === 0) {
    return [];
  }
  const tokens = inner
    .split(/[,\s]+/)
    .map((s) => s.replace(/^["']|["']$/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 1 && tokens[0] === 'none' && !hasLeft) {
    return [];
  }
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (tok === 'none') {
      throw new Error(`Invalid shell open="${rawOpen}" ("none" cannot be bracketed or combined with face directions)`);
    }
    if (!SHELL_OPEN_DIRS[tok]) {
      throw new Error(
        `Unknown shell open face "${tok}" (expected top | bottom | front | back | left | right | none)`,
      );
    }
    if (seen.has(tok)) {
      throw new Error(`Duplicate shell open face "${tok}"`);
    }
    seen.add(tok);
  }
  if (tokens.length > 5) {
    throw new Error(`shell open accepts at most 5 distinct face directions (got ${tokens.length})`);
  }
  return tokens;
}

export function rodriguesRotate3(
  v: readonly [number, number, number],
  unitAxis: readonly [number, number, number],
  angleDeg: number,
): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const kCrossV = cross3(unitAxis, v);
  const kDotV = dot3(unitAxis, v);
  return [
    v[0] * c + kCrossV[0] * s + unitAxis[0] * kDotV * (1 - c),
    v[1] * c + kCrossV[1] * s + unitAxis[1] * kDotV * (1 - c),
    v[2] * c + kCrossV[2] * s + unitAxis[2] * kDotV * (1 - c),
  ];
}

export function axisAngleToMat3(unitAxis: readonly [number, number, number], angleDeg: number): Mat3 {
  const c0 = rodriguesRotate3([1, 0, 0], unitAxis, angleDeg);
  const c1 = rodriguesRotate3([0, 1, 0], unitAxis, angleDeg);
  const c2 = rodriguesRotate3([0, 0, 1], unitAxis, angleDeg);
  return [
    c0[0], c1[0], c2[0],
    c0[1], c1[1], c2[1],
    c0[2], c1[2], c2[2],
  ];
}

export function buildOrthonormalPlaneBasis(
  unitNormal: readonly [number, number, number],
): { readonly ex: [number, number, number]; readonly ey: [number, number, number] } {
  const ref: readonly [number, number, number] =
    Math.abs(unitNormal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const proj = dot3(ref, unitNormal);
  const ex = normalize3([
    ref[0] - proj * unitNormal[0],
    ref[1] - proj * unitNormal[1],
    ref[2] - proj * unitNormal[2],
  ]);
  const ey = normalize3(cross3(unitNormal, ex));
  return { ex, ey };
}

export function projectSketchPointTo3D(pt: readonly [number, number], plane: DocPlane): [number, number, number] {
  const yAxis = cross3(plane.normal, plane.xAxis);
  return [
    plane.origin[0] + pt[0] * plane.xAxis[0] + pt[1] * yAxis[0],
    plane.origin[1] + pt[0] * plane.xAxis[1] + pt[1] * yAxis[1],
    plane.origin[2] + pt[0] * plane.xAxis[2] + pt[1] * yAxis[2],
  ];
}

/**
 * Builds a right-handed `DocPlane` (`xAxis × yAxis = normal`) on the specified bounding-box face,
 * shifted along the outward normal by `normalShift` (mm).
 */
export function buildFacePlane(
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  face: BarocadFaceDirection,
  normalShift: number,
): DocPlane {
  const cx = (bounds.min[0] + bounds.max[0]) / 2;
  const cy = (bounds.min[1] + bounds.max[1]) / 2;
  const cz = (bounds.min[2] + bounds.max[2]) / 2;
  switch (face) {
    case 'top':
      return { origin: [cx, cy, bounds.max[2] + normalShift], normal: [0, 0, 1], xAxis: [1, 0, 0] };
    case 'bottom':
      return { origin: [cx, cy, bounds.min[2] - normalShift], normal: [0, 0, -1], xAxis: [1, 0, 0] };
    case 'front':
      return { origin: [bounds.max[0] + normalShift, cy, cz], normal: [1, 0, 0], xAxis: [0, 1, 0] };
    case 'back':
      return { origin: [bounds.min[0] - normalShift, cy, cz], normal: [-1, 0, 0], xAxis: [0, -1, 0] };
    case 'left':
      return { origin: [cx, bounds.max[1] + normalShift, cz], normal: [0, 1, 0], xAxis: [-1, 0, 0] };
    case 'right':
      return { origin: [cx, bounds.min[1] - normalShift, cz], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  }
}

export function eulerXYZToMat3(rotDeg: readonly [number, number, number]): Mat3 {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
    cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
    -sy, sx * cy, cx * cy,
  ];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function mulMat3Vec3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3ToEulerXYZ(m: Mat3): [number, number, number] {
  const sinY = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(m[7], m[8]);
    rz = Math.atan2(m[3], m[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(m[1], m[4]) : Math.atan2(-m[1], m[4]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (d: number): number => (Math.abs(d) < 1e-9 ? 0 : d);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

export function composeAffine(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
): { rot: [number, number, number]; at: [number, number, number] } {
  const mp = eulerXYZToMat3(parentRot);
  const mc = eulerXYZToMat3(childRot);
  const rot = mat3ToEulerXYZ(mulMat3(mp, mc));
  const rotChildAt = mulMat3Vec3(mp, childAt);
  const at: [number, number, number] = [
    parentAt[0] + rotChildAt[0],
    parentAt[1] + rotChildAt[1],
    parentAt[2] + rotChildAt[2],
  ];
  return { rot, at };
}

export function rotateEulerXYZ(
  v: readonly [number, number, number],
  rotDeg: readonly [number, number, number],
): [number, number, number] {
  let [x, y, z] = v;
  if (Math.abs(rotDeg[0]) > 1e-6) {
    const r = (rotDeg[0] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [y, z] = [y * c - z * s, y * s + z * c];
  }
  if (Math.abs(rotDeg[1]) > 1e-6) {
    const r = (rotDeg[1] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [x, z] = [x * c + z * s, -x * s + z * c];
  }
  if (Math.abs(rotDeg[2]) > 1e-6) {
    const r = (rotDeg[2] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  return [x, y, z];
}

export function rotatePrincipalAxis(
  axis: 'x' | 'y' | 'z',
  rotDeg: readonly [number, number, number],
): 'x' | 'y' | 'z' {
  const vec: readonly [number, number, number] =
    axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const r = rotateEulerXYZ(vec, rotDeg);
  const ax = Math.abs(r[0]);
  const ay = Math.abs(r[1]);
  const az = Math.abs(r[2]);
  if (ax >= ay && ax >= az) return 'x';
  if (ay >= az) return 'y';
  return 'z';
}

export function planeFor(name: 'xy' | 'xz' | 'yz', origin: [number, number, number] = [0, 0, 0]): DocPlane {
  if (name === 'xz') return { origin, normal: [0, -1, 0], xAxis: [1, 0, 0] };
  if (name === 'yz') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

export function axisPlane(axis: 'x' | 'y' | 'z', origin: [number, number, number]): DocPlane {
  if (axis === 'x') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  if (axis === 'y') return { origin, normal: [0, 1, 0], xAxis: [1, 0, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

export function revolvePlaneForAxis(axis: 'x' | 'y' | 'z'): DocPlane {
  if (axis === 'x') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, -1, 0] };
  if (axis === 'y') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  return { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
}

export function buildSketchPlane(
  name: 'xy' | 'xz' | 'yz',
  origin: [number, number, number] = [0, 0, 0],
  rot: readonly [number, number, number] = [0, 0, 0],
  tiltDeg = 0,
): DocPlane {
  const base = planeFor(name, origin);
  let normal: [number, number, number] = [...base.normal];
  let xAxis: [number, number, number] = [...base.xAxis];
  if (Math.abs(tiltDeg) > 1e-6) {
    const rad = (tiltDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const kCrossN = cross3(xAxis, normal);
    normal = normalize3([
      normal[0] * c + kCrossN[0] * s,
      normal[1] * c + kCrossN[1] * s,
      normal[2] * c + kCrossN[2] * s,
    ]);
  }
  if (Math.abs(rot[0]) > 1e-6 || Math.abs(rot[1]) > 1e-6 || Math.abs(rot[2]) > 1e-6) {
    normal = normalize3(rotateEulerXYZ(normal, rot));
    xAxis = normalize3(rotateEulerXYZ(xAxis, rot));
    const d = dot3(xAxis, normal);
    xAxis = normalize3([xAxis[0] - d * normal[0], xAxis[1] - d * normal[1], xAxis[2] - d * normal[2]]);
  }
  return { origin, normal, xAxis };
}

export function parseRepeatHeader(text: string, lineNo: number): Omit<RepeatBlock, 'places'> {
  const m = text.match(/^repeat\s+(.+?)\s+(circular|linear)\b(.*):\s*$/i);
  if (!m) {
    throw new Error(
      `Invalid repeat syntax "${text}" (expected "repeat <count> circular [axis=z|x|y] [span=360] [start=0] [center=[cx,cy,cz]]:" or "repeat <count> linear step=[dx,dy,dz]:")`,
    );
  }
  const [, countRaw, modeRaw, restRaw] = m;
  const mode = modeRaw.toLowerCase() as 'circular' | 'linear';
  const kv = parseKvArgs(restRaw);
  const validKeys = mode === 'circular'
    ? new Set(['axis', 'span', 'angle', 'start', 'center'])
    : new Set(['step']);
  for (const key of Object.keys(kv)) {
    if (!validKeys.has(key)) {
      throw new Error(`Unknown option "${key}" on repeat ${mode}`);
    }
  }
  if (mode === 'linear' && kv.step === undefined) {
    throw new Error('repeat linear requires step=[dx,dy,dz]');
  }
  return { kind: 'repeat', lineNo, countRaw: countRaw.trim(), mode, kv };
}

export function collectPlacedPartNames(entries: readonly PlacementEntry[]): PlaceStatement[] {
  const out: PlaceStatement[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') out.push(entry);
    else out.push(...entry.places);
  }
  return out;
}

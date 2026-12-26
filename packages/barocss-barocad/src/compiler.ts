import {
  bodyKey,
  emptyDoc,
  prefixDoc,
  type DocPlane,
  type Hex,
  type LoftSection,
  type LoopSegment,
  type ModelNode,
  type RenderSettings,
  type SectionView,
  type SimulationForceLoad,
  type SimulationLoadDirection,
  type SimulationMaterialId,
  type StudioDoc,
  type SweepCurvePath,
} from '@barocss/cad-model/doc';
import { evaluateDoc, type DisplayMesh } from '@barocss/cad-model/engine';
import { evaluateBarocadExpr } from './expr.js';
import { layoutVectorTextStrokes } from './glyphs.js';
import type {
  BarocadBodyAppearanceSpec,
  BarocadCheckResult,
  BarocadCompileResult,
  BarocadFaceDirection,
  BarocadGearInstanceSpec,
  BarocadGearMeshingPeerSpec,
  BarocadMateKind,
  BarocadMateSpec,
  BarocadMaterialDef,
  BarocadParam,
  BarocadRenderCamera,
  BarocadRenderFormat,
  BarocadRenderLook,
  BarocadRenderOutputSpec,
  BarocadRenderResolution,
  BarocadRenderSectionSpec,
  BarocadRenderSpec,
  BarocadRenderTurntableSpec,
  BarocadStudyLoadSpec,
  BarocadStudyMaterial,
  BarocadStudySpec,
} from './types.js';

const VALID_RENDER_LOOKS: ReadonlySet<BarocadRenderLook> = new Set([
  'dark-rim',
  'studio-white',
  'matte-black',
  'warm-hero',
  'cad-clay',
]);

const VALID_RENDER_CAMERAS: ReadonlySet<BarocadRenderCamera> = new Set([
  'iso',
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'side',
  'hero-low',
]);

const VALID_RENDER_RESOLUTIONS: ReadonlySet<BarocadRenderResolution> = new Set(['1k', '2k', '4k']);
const VALID_RENDER_FORMATS: ReadonlySet<BarocadRenderFormat> = new Set(['png', 'webp', 'mp4']);
const VALID_MATE_KINDS: ReadonlySet<BarocadMateKind> = new Set(['fastened', 'revolute', 'slider', 'cylindrical', 'gear']);
const VALID_STUDY_MATERIALS: ReadonlySet<BarocadStudyMaterial> = new Set([
  'steel',
  'aluminum',
  'pla',
  'abs',
  'titanium',
  'carbon',
]);
const VALID_FACE_DIRECTIONS: ReadonlySet<BarocadFaceDirection> = new Set([
  'top',
  'bottom',
  'front',
  'back',
  'left',
  'right',
]);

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

function stripComment(line: string): string {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '#') return line.slice(0, i);
    else if (!inQuotes && ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function parseKvArgs(raw: string): Record<string, string> {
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
        else if (raw[i] === ']') { depth--; if (depth === 0) { i++; break; } }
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

function splitTopLevelCommas(inner: string): string[] {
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

function parseVec3(raw: string | undefined, env: Readonly<Record<string, number>>, fallback: [number, number, number]): [number, number, number] {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Expected [x,y,z], got "${raw}"`);
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 3) throw new Error(`Expected 3 components in "${raw}"`);
  return [evaluateBarocadExpr(parts[0], env), evaluateBarocadExpr(parts[1], env), evaluateBarocadExpr(parts[2], env)];
}

function parseVec2(raw: string, env: Readonly<Record<string, number>>): [number, number] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Expected [a,b], got "${raw}"`);
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) throw new Error(`Expected 2 components in "${raw}"`);
  return [evaluateBarocadExpr(parts[0], env), evaluateBarocadExpr(parts[1], env)];
}

function extractLeadingArrayAndRest(raw: string, label: string): { arrRaw: string; restRaw: string } {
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

function arcCenterFromBulge2D(
  a: readonly [number, number],
  b: readonly [number, number],
  bulge: number,
): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const c = Math.hypot(dx, dy);
  if (!(c > 0) || !Number.isFinite(bulge) || bulge === 0) {
    throw new Error('Invalid corner arc chord or bulge');
  }
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const nx = -dy / c;
  const ny = dx / c;
  const d = ((c / 2) * (1 - bulge * bulge)) / (2 * bulge);
  return [mx + nx * d, my + ny * d];
}

function buildPolygonSketchNode(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const { arrRaw, restRaw } = extractLeadingArrayAndRest(raw, 'polygon');
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  for (const key of Object.keys(kv)) {
    if (key !== 'corner_r') {
      throw new Error(`Unknown polygon option "${key}" (expected corner_r=<mm>)`);
    }
  }
  const items = splitTopLevelCommas(arrRaw.slice(1, -1));
  if (items.length < 3) throw new Error('Polygon requires at least 3 points');
  const points: [number, number][] = items.map((item) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Expected [x,y] point, got "${item}"`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2) throw new Error(`Expected 2 coordinates in "${item}"`);
    const x = evaluateBarocadExpr(coords[0], env);
    const y = evaluateBarocadExpr(coords[1], env);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('Polygon coordinates must be finite');
    }
    return [x, y];
  });

  if (
    points.length >= 4 &&
    Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]) <= 1e-7
  ) {
    points.pop();
  }
  if (points.length < 3) {
    throw new Error('Polygon requires at least 3 distinct vertices');
  }

  if (kv.corner_r === undefined) {
    return { kind: 'sketch', profile: 'polygon', points, plane };
  }

  const cornerR = evaluateBarocadExpr(kv.corner_r, env);
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`polygon corner_r must be a positive finite number, got "${kv.corner_r}"`);
  }

  const n = points.length;
  const segLens: number[] = new Array(n);
  const segDirs: [number, number][] = new Array(n);
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-6)) {
      throw new Error(`polygon with corner_r requires distinct consecutive vertices (degenerate edge ${i})`);
    }
    segLens[i] = len;
    segDirs[i] = [dx / len, dy / len];
    twiceArea += p0[0] * p1[1] - p1[0] * p0[1];
  }
  if (!(Math.abs(twiceArea) > 1e-6)) {
    throw new Error('polygon with corner_r must enclose non-zero area');
  }

  interface PolygonCornerArcSpec {
    readonly turnAngle: number;
    readonly setback: number;
    readonly bulge: number;
    readonly uIn: [number, number];
    readonly uOut: [number, number];
  }
  const corners: (PolygonCornerArcSpec | null)[] = new Array(n).fill(null);
  const setbacks: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const uIn = segDirs[(i - 1 + n) % n];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    const signedTurn = Math.atan2(crossZ, dotXY);
    const turnAngle = Math.abs(signedTurn);
    if (turnAngle >= Math.PI - 1e-3) {
      throw new Error(`polygon corner_r cannot fillet a 180-degree spike reversal at vertex ${i}`);
    }
    if (turnAngle <= 1e-4) {
      continue;
    }
    const setback = cornerR * Math.tan(turnAngle / 2);
    // Exact DXF/sketch arc bulge = signedSign * tan(turnAngle / 4) = tan(signedTurn / 4)
    const bulge = Math.tan(signedTurn / 4);
    corners[i] = { turnAngle, setback, bulge, uIn, uOut };
    setbacks[i] = setback;
  }

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const needed = setbacks[i] + setbacks[next];
    if (needed > segLens[i] + 1e-6) {
      throw new Error(
        `polygon corner_r=${cornerR} mm is too large for edge ${i} of length ${segLens[i].toFixed(2)} mm (requires >= ${needed.toFixed(2)} mm)`,
      );
    }
  }

  const tIn: [number, number][] = new Array(n);
  const tOut: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    const p = points[i];
    if (c) {
      tIn[i] = [p[0] - c.setback * c.uIn[0], p[1] - c.setback * c.uIn[1]];
      tOut[i] = [p[0] + c.setback * c.uOut[0], p[1] + c.setback * c.uOut[1]];
    } else {
      tIn[i] = [p[0], p[1]];
      tOut[i] = [p[0], p[1]];
    }
  }

  const hasLineAfter: boolean[] = new Array(n).fill(true);
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const remLen = segLens[i] - setbacks[i] - setbacks[next];
    if (remLen <= 1e-6 || Math.hypot(tIn[next][0] - tOut[i][0], tIn[next][1] - tOut[i][1]) <= 1e-6) {
      hasLineAfter[i] = false;
      tIn[next] = [tOut[i][0], tOut[i][1]];
    }
  }

  const segments: LoopSegment[] = [];
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    if (c) {
      const center = arcCenterFromBulge2D(tIn[i], tOut[i], c.bulge);
      segments.push({
        kind: 'arc',
        start: tIn[i],
        center,
        direction: c.bulge > 0 ? 'ccw' : 'cw',
      });
    }
    if (hasLineAfter[i]) {
      segments.push({
        kind: 'line',
        start: tOut[i],
      });
    }
  }
  if (segments.length < 2) {
    throw new Error('polygon corner_r collapsed to fewer than 2 profile segments');
  }
  return { kind: 'sketch', profile: 'loop', segments, plane };
}

function parsePipePathPoints3D(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  requireThreePoints: boolean,
): [number, number, number][] {
  if (!raw) throw new Error('pipe requires path=[[x,y,z], ...]');
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Expected pipe path=[[x,y,z], ...], got "${raw}"`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length < 2) throw new Error('pipe path requires at least 2 points');
  if (requireThreePoints && items.length < 3) {
    throw new Error('pipe path with corner_r requires at least 3 points');
  }
  let arity: 2 | 3 | null = null;
  const pts: [number, number, number][] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Expected [x,y,z] point in pipe path, got "${item}"`);
    }
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2 && coords.length !== 3) {
      throw new Error(`Expected 2 or 3 coordinates in pipe path point "${item}"`);
    }
    if (arity === null) arity = coords.length as 2 | 3;
    else if (arity !== coords.length) {
      throw new Error('pipe path points must all be 2D [x,y] or all 3D [x,y,z]');
    }
    const x = evaluateBarocadExpr(coords[0], env);
    const y = evaluateBarocadExpr(coords[1], env);
    const z = arity === 3 ? evaluateBarocadExpr(coords[2], env) : 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error('pipe path coordinates must be finite');
    }
    pts.push([x, y, z]);
  }
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    if (d <= 1e-6) {
      throw new Error('pipe path requires distinct consecutive points');
    }
  }
  return pts;
}

const VALID_GEAR_KEYS: ReadonlySet<string> = new Set([
  'teeth',
  'n',
  'module',
  'm',
  'h',
  'thickness',
  'height',
  'depth',
  'bore',
  'internal',
  'rim',
  'pressure_angle',
  'phase',
  'at',
  'rot',
  'color',
  'material',
]);

const VALID_RACK_KEYS: ReadonlySet<string> = new Set([
  'teeth',
  'n',
  'module',
  'm',
  'h',
  'thickness',
  'height',
  'depth',
  'base_h',
  'pressure_angle',
  'phase',
  'at',
  'rot',
  'color',
  'material',
]);

const VALID_STRUT_KEYS: ReadonlySet<string> = new Set([
  'from',
  'to',
  'r',
  'radius',
  'size',
  'wall',
  't',
  'thickness',
  'color',
  'material',
]);

const VALID_SHELL_KEYS: ReadonlySet<string> = new Set([
  't',
  'thickness',
  'open',
]);

const VALID_PIPE_KEYS: ReadonlySet<string> = new Set([
  'path',
  'r',
  'radius',
  'wall',
  't',
  'thickness',
  'corner_r',
  'smooth',
  'at',
  'rot',
  'color',
  'material',
]);

const VALID_DOME_KEYS: ReadonlySet<string> = new Set([
  'r',
  'radius',
  'wall',
  't',
  'thickness',
  'angle',
  'at',
  'rot',
  'color',
  'material',
]);

function assertAllowedKvKeys(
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

function normalizeAngle180(rawDeg: number): number {
  let d = ((rawDeg % 360) + 360) % 360;
  if (d > 180 + 1e-9) d -= 360;
  if (Math.abs(d - 180) <= 1e-9) d = 180;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

function normalizeHalfPitchDeg(rawDeg: number, teeth: number): number {
  const pitchDeg = 360 / teeth;
  const halfPitch = pitchDeg / 2;
  let d = ((rawDeg % pitchDeg) + pitchDeg) % pitchDeg;
  if (d > halfPitch + 1e-9) d -= pitchDeg;
  if (Math.abs(d - halfPitch) <= 1e-9) d = halfPitch;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

function normalizeHalfPitchMm(rawMm: number, pitchMm: number): number {
  const halfPitch = pitchMm / 2;
  let d = ((rawMm % pitchMm) + pitchMm) % pitchMm;
  if (d > halfPitch + 1e-9) d -= pitchMm;
  if (Math.abs(d - halfPitch) <= 1e-9) d = halfPitch;
  if (Math.abs(d) <= 1e-12) return 0;
  return d;
}

function buildInternalInvoluteGearHoleSegments(
  teeth: number,
  mod: number,
  pressureAngleDeg: number,
  phaseDeg = 0,
): { segments: LoopSegment[]; pitchR: number; tipInR: number; rootOutR: number } {
  const pitchR = (teeth * mod) / 2;
  const tipInR = pitchR - mod;
  const rootOutR = pitchR + 1.25 * mod;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const baseR = pitchR * Math.cos(alpha);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const invAlpha = inv(alpha);
  const dTheta = (2 * Math.PI) / teeth;
  // Solid inward tooth thickness s_tooth = 0.48 * pi * mod at pitchR gives 0.02 * pi * mod operating backlash
  const psiPitch = (0.48 * Math.PI) / teeth;
  const psiAt = (r: number): number => {
    const rc = Math.max(baseR, r);
    const phi = Math.acos(clamp(baseR / rc, -1, 1));
    return psiPitch - invAlpha + inv(phi);
  };
  const midR = 0.5 * (Math.max(tipInR, baseR) + rootOutR);
  const psiRootOut = clamp(psiAt(rootOutR), 0.16 * dTheta, 0.46 * dTheta);
  const psiMid = clamp(psiAt(midR), 0.08 * dTheta, psiRootOut - 0.015 * dTheta);
  const psiTipIn = clamp(psiAt(tipInR), 0.03 * dTheta, psiMid - 0.015 * dTheta);
  const useMidFlank = teeth <= 170;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const pt = (r: number, ang: number): [number, number] => [r * Math.cos(ang), r * Math.sin(ang)];
  const segments: LoopSegment[] = [];
  for (let k = 0; k < teeth; k++) {
    const tc = phaseRad + k * dTheta;
    segments.push({ kind: 'line', start: pt(rootOutR, tc - psiRootOut) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc - psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(tipInR, tc - psiTipIn), center: [0, 0], direction: 'ccw' });
    segments.push({ kind: 'line', start: pt(tipInR, tc + psiTipIn) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc + psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(rootOutR, tc + psiRootOut), center: [0, 0], direction: 'ccw' });
  }
  return { segments, pitchR, tipInR, rootOutR };
}

function buildInvoluteRackPolygonPoints(
  teeth: number,
  mod: number,
  baseH: number,
  pressureAngleDeg: number,
  phaseMm = 0,
): [number, number][] {
  const p = Math.PI * mod;
  const L = teeth * p;
  const xMin = -L / 2;
  const xMax = L / 2;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const tanA = Math.tan(alpha);
  const halfPitch = 0.24 * p;
  const yTip = mod;
  const halfTip = Math.max(0.01 * p, halfPitch - mod * tanA);
  const yValley = Math.max(-1.25 * mod, -(0.47 * p - halfPitch) / tanA);
  const halfRoot = halfPitch - yValley * tanA;
  const yFloor = -1.25 * mod - baseH;
  const tooth0Origin = xMin + 0.5 * p + phaseMm;

  const yAt = (x: number): number => {
    let u = (((x - tooth0Origin) % p) + p) % p;
    if (u > p / 2) u -= p;
    const au = Math.abs(u);
    if (au <= halfTip) return yTip;
    if (au >= halfRoot) return yValley;
    const t = (au - halfTip) / (halfRoot - halfTip);
    return yTip + t * (yValley - yTip);
  };

  const kStart = Math.floor((xMin - tooth0Origin) / p) - 1;
  const kEnd = Math.ceil((xMax - tooth0Origin) / p) + 1;
  const breaks: [number, number][] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const xc = tooth0Origin + k * p;
    breaks.push(
      [xc - halfRoot, yValley],
      [xc - halfTip, yTip],
      [xc + halfTip, yTip],
      [xc + halfRoot, yValley],
    );
  }
  breaks.sort((a, b) => a[0] - b[0]);
  const upper: [number, number][] = [[xMin, yAt(xMin)]];
  for (const [bx, by] of breaks) {
    if (bx <= xMin + 1e-6 || bx >= xMax - 1e-6) continue;
    if (bx - upper[upper.length - 1][0] <= 1e-6) continue;
    upper.push([bx, by]);
  }
  upper.push([xMax, yAt(xMax)]);

  const pts: [number, number][] = [[xMin, yFloor], [xMax, yFloor]];
  for (let i = upper.length - 1; i >= 0; i--) {
    pts.push(upper[i]);
  }
  return pts;
}

interface BuiltSplineSpec {
  readonly closed: boolean;
  readonly profileNode: Extract<ModelNode, { kind: 'sketch' }>;
  readonly openPoints3D?: [number, number, number][];
  readonly openSweepPath?: SweepCurvePath;
}

function buildSplineSketchSpec(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
): BuiltSplineSpec {
  const { arrRaw, restRaw } = extractLeadingArrayAndRest(raw, 'spline');
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  for (const key of Object.keys(kv)) {
    if (key !== 'closed') {
      throw new Error(`Unknown spline option "${key}" (expected closed=true|false)`);
    }
  }
  let closed = true;
  if (kv.closed !== undefined) {
    const cVal = kv.closed.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (cVal !== 'true' && cVal !== 'false') {
      throw new Error(`Invalid spline closed="${kv.closed}" (expected true | false)`);
    }
    closed = cVal === 'true';
  }

  const items = splitTopLevelCommas(arrRaw.slice(1, -1));
  if (items.length < 2) {
    throw new Error('spline requires at least 2 points');
  }
  const points: [number, number][] = items.map((item) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Expected [x,y] point in spline, got "${item}"`);
    }
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2) {
      throw new Error(`Expected 2 coordinates in spline point "${item}"`);
    }
    const x = evaluateBarocadExpr(coords[0], env);
    const y = evaluateBarocadExpr(coords[1], env);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('spline coordinates must be finite');
    }
    return [x, y];
  });

  if (
    closed &&
    points.length >= 4 &&
    Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]) <= 1e-7
  ) {
    points.pop();
  }
  if (points.length > 256) {
    throw new Error(`spline supports at most 256 points, got ${points.length}`);
  }
  if (closed && points.length < 3) {
    throw new Error('closed spline requires at least 3 distinct points');
  }

  const n = points.length;
  const spanCount = closed ? n : n - 1;
  const dt: number[] = new Array(spanCount);
  for (let i = 0; i < spanCount; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (!(d > 1e-6)) {
      throw new Error(`spline requires distinct consecutive points (degenerate span ${i})`);
    }
    dt[i] = Math.sqrt(d);
  }

  if (closed) {
    let twiceArea = 0;
    let maxCross = 0;
    for (let i = 0; i < n; i++) {
      const pPrev = points[(i - 1 + n) % n];
      const pCur = points[i];
      const pNext = points[(i + 1) % n];
      twiceArea += pCur[0] * pNext[1] - pNext[0] * pCur[1];
      const c = Math.abs(
        (pCur[0] - pPrev[0]) * (pNext[1] - pCur[1]) - (pCur[1] - pPrev[1]) * (pNext[0] - pCur[0]),
      );
      if (c > maxCross) maxCross = c;
    }
    if (!(maxCross > 1e-6 && Math.abs(twiceArea) > 1e-6)) {
      throw new Error('closed spline must enclose non-zero area (points cannot be collinear)');
    }
  }

  // Centripetal Catmull-Rom velocity dP/dtau at waypoints (cusp-free across arbitrary chord-length ratios)
  const vel: [number, number][] = new Array(n);
  const computeInteriorVel = (iPrev: number, iCur: number, iNext: number, tPrev: number, tNext: number): [number, number] => {
    const pPrev = points[iPrev];
    const pCur = points[iCur];
    const pNext = points[iNext];
    const wPrev = tNext / (tPrev + tNext);
    const wNext = tPrev / (tPrev + tNext);
    return [
      wPrev * ((pCur[0] - pPrev[0]) / tPrev) + wNext * ((pNext[0] - pCur[0]) / tNext),
      wPrev * ((pCur[1] - pPrev[1]) / tPrev) + wNext * ((pNext[1] - pCur[1]) / tNext),
    ];
  };

  if (closed) {
    for (let i = 0; i < n; i++) {
      const prev = (i - 1 + n) % n;
      const next = (i + 1) % n;
      vel[i] = computeInteriorVel(prev, i, next, dt[prev], dt[i]);
    }
  } else {
    for (let i = 1; i < n - 1; i++) {
      vel[i] = computeInteriorVel(i - 1, i, i + 1, dt[i - 1], dt[i]);
    }
  }

  const segments: LoopSegment[] = [];
  for (let i = 0; i < spanCount; i++) {
    const next = (i + 1) % n;
    const p0 = points[i];
    const p1 = points[next];
    const tSpan = dt[i];
    let c1: [number, number];
    let c2: [number, number];
    if (!closed && n === 2) {
      c1 = [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3];
      c2 = [p1[0] - (p1[0] - p0[0]) / 3, p1[1] - (p1[1] - p0[1]) / 3];
    } else if (!closed && i === 0) {
      c2 = [p1[0] - (tSpan * vel[1][0]) / 3, p1[1] - (tSpan * vel[1][1]) / 3];
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2];
    } else if (!closed && i === spanCount - 1) {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2];
    } else {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [p1[0] - (tSpan * vel[next][0]) / 3, p1[1] - (tSpan * vel[next][1]) / 3];
    }
    segments.push({
      kind: 'nurbs',
      start: [p0[0], p0[1]],
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[p0[0], p0[1]], c1, c2, [p1[0], p1[1]]],
      weights: [1, 1, 1, 1],
    });
  }

  if (closed) {
    return {
      closed: true,
      profileNode: { kind: 'sketch', profile: 'loop', segments, plane },
    };
  }

  const openPoints3D = points.map((p) => projectSketchPointTo3D(p, plane));
  let totalDt = 0;
  for (const t of dt) totalDt += t;
  const controlPoints3D: [number, number, number][] = [projectSketchPointTo3D(points[0], plane)];
  const weights3D: number[] = [1];
  const knots3D: number[] = [0, 0, 0, 0];
  let accum = 0;
  for (let i = 0; i < spanCount; i++) {
    const seg = segments[i] as Extract<LoopSegment, { kind: 'nurbs' }>;
    const c1 = projectSketchPointTo3D([Number(seg.controlPoints[1][0]), Number(seg.controlPoints[1][1])], plane);
    const c2 = projectSketchPointTo3D([Number(seg.controlPoints[2][0]), Number(seg.controlPoints[2][1])], plane);
    const p1 = projectSketchPointTo3D([Number(seg.controlPoints[3][0]), Number(seg.controlPoints[3][1])], plane);
    controlPoints3D.push(c1, c2, p1);
    weights3D.push(1, 1, 1);
    accum += dt[i];
    if (i === spanCount - 1) {
      knots3D.push(1, 1, 1, 1);
    } else {
      const u = accum / totalDt;
      knots3D.push(u, u, u);
    }
  }

  return {
    closed: false,
    profileNode: {
      kind: 'sketch',
      profile: 'loop',
      segments,
      end: [points[n - 1][0], points[n - 1][1]],
      closed: false,
      plane,
    },
    openPoints3D,
    openSweepPath: {
      degree: 3,
      knots: knots3D,
      controlPoints: controlPoints3D,
      weights: weights3D,
    },
  };
}

function buildStrutXAxis(u: readonly [number, number, number]): [number, number, number] {
  const xy = Math.hypot(u[0], u[1]);
  if (xy > 1e-6) {
    return [-u[1] / xy, u[0] / xy, 0];
  }
  return [1, 0, 0];
}

function parseShellOpenTokens(rawOpen: string | undefined): string[] {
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

function rodriguesRotate3(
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

function axisAngleToMat3(unitAxis: readonly [number, number, number], angleDeg: number): Mat3 {
  const c0 = rodriguesRotate3([1, 0, 0], unitAxis, angleDeg);
  const c1 = rodriguesRotate3([0, 1, 0], unitAxis, angleDeg);
  const c2 = rodriguesRotate3([0, 0, 1], unitAxis, angleDeg);
  return [
    c0[0], c1[0], c2[0],
    c0[1], c1[1], c2[1],
    c0[2], c1[2], c2[2],
  ];
}

function buildOrthonormalPlaneBasis(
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

function buildInvoluteGearLoopSegments(
  teeth: number,
  mod: number,
  pressureAngleDeg: number,
  phaseDeg = 0,
): { segments: LoopSegment[]; pitchR: number; outerR: number; rootR: number } {
  const pitchR = (teeth * mod) / 2;
  const outerR = pitchR + mod;
  const rootR = pitchR - 1.25 * mod;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const baseR = pitchR * Math.cos(alpha);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const invAlpha = inv(alpha);
  const dTheta = (2 * Math.PI) / teeth;
  const psiPitch = Math.PI / (2 * teeth);
  const psiAt = (r: number): number => {
    const rc = Math.max(baseR, r);
    const phi = Math.acos(clamp(baseR / rc, -1, 1));
    return psiPitch + invAlpha - inv(phi);
  };
  const midR = 0.5 * (Math.max(rootR, baseR) + outerR);
  const psiRoot = clamp(psiAt(Math.max(rootR, baseR)), 0.18 * dTheta, 0.38 * dTheta);
  const psiMid = clamp(psiAt(midR), 0.1 * dTheta, psiRoot - 0.02 * dTheta);
  const psiTip = clamp(psiAt(outerR), 0.04 * dTheta, psiMid - 0.02 * dTheta);
  // Keep total segment count strictly <= 1024 (CadPartLimits.points) for all teeth in [6, 200]:
  // 6 segments/tooth when teeth <= 170 (<= 1020), 4 segments/tooth when teeth in [171, 200] (<= 800).
  const useMidFlank = teeth <= 170;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const pt = (r: number, ang: number): [number, number] => [r * Math.cos(ang), r * Math.sin(ang)];
  const segments: LoopSegment[] = [];
  for (let k = 0; k < teeth; k++) {
    const tc = phaseRad + k * dTheta;
    segments.push({ kind: 'line', start: pt(rootR, tc - psiRoot) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc - psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(outerR, tc - psiTip), center: [0, 0], direction: 'ccw' });
    segments.push({ kind: 'line', start: pt(outerR, tc + psiTip) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc + psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(rootR, tc + psiRoot), center: [0, 0], direction: 'ccw' });
  }
  return { segments, pitchR, outerR, rootR };
}

interface ParsedPathSpec {
  readonly is3D: boolean;
  readonly points2D: [number, number][];
  readonly points3D: [number, number, number][];
  readonly smooth: boolean;
  readonly cornerR?: number;
}

function parsePathSpec(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
  sketchRot: readonly [number, number, number],
): ParsedPathSpec {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) throw new Error(`Expected path [[x,y], ...] or [[x,y,z], ...], got "${raw}"`);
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
  if (endIdx < 0) throw new Error(`Unterminated path array in "${raw}"`);
  const arrRaw = trimmed.slice(0, endIdx + 1);
  const restRaw = trimmed.slice(endIdx + 1).trim();
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  let smooth = false;
  if (kv.smooth !== undefined) {
    const s = kv.smooth.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (s !== 'true' && s !== 'false') {
      throw new Error(`Invalid path smooth="${kv.smooth}" (expected true | false)`);
    }
    smooth = s === 'true';
  }
  let cornerR: number | undefined;
  if (kv.corner_r !== undefined) {
    const cr = evaluateBarocadExpr(kv.corner_r, env);
    if (!Number.isFinite(cr) || cr <= 0) {
      throw new Error(`path corner_r must be a positive finite number, got "${kv.corner_r}"`);
    }
    if (smooth) {
      throw new Error('path cannot combine smooth=true with corner_r');
    }
    cornerR = cr;
  }
  const items = splitTopLevelCommas(arrRaw.slice(1, -1));
  if (items.length < 2) throw new Error('path requires at least 2 points');
  if (cornerR !== undefined && items.length < 3) {
    throw new Error('path with corner_r requires at least 3 points');
  }
  let arity: 2 | 3 | null = null;
  const points2D: [number, number][] = [];
  const points3D: [number, number, number][] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Expected [x,y] or [x,y,z] point, got "${item}"`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2 && coords.length !== 3) {
      throw new Error(`Expected 2 or 3 coordinates in "${item}"`);
    }
    if (arity === null) arity = coords.length as 2 | 3;
    else if (arity !== coords.length) {
      throw new Error('path points must all be 2D [x,y] or all 3D [x,y,z]');
    }
    if (arity === 2) {
      const x = evaluateBarocadExpr(coords[0], env);
      const y = evaluateBarocadExpr(coords[1], env);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('path coordinates must be finite');
      points2D.push([x, y]);
      points3D.push(projectSketchPointTo3D([x, y], plane));
    } else {
      const x = evaluateBarocadExpr(coords[0], env);
      const y = evaluateBarocadExpr(coords[1], env);
      const z = evaluateBarocadExpr(coords[2], env);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error('path coordinates must be finite');
      }
      points2D.push([x, y]);
      const r = rotateEulerXYZ([x, y, z], sketchRot);
      points3D.push([plane.origin[0] + r[0], plane.origin[1] + r[1], plane.origin[2] + r[2]]);
    }
  }
  for (let i = 1; i < points3D.length; i++) {
    const d = Math.hypot(
      points3D[i][0] - points3D[i - 1][0],
      points3D[i][1] - points3D[i - 1][1],
      points3D[i][2] - points3D[i - 1][2],
    );
    if (d <= 1e-6) {
      throw new Error('path requires distinct consecutive points');
    }
  }
  return { is3D: arity === 3, points2D, points3D, smooth, ...(cornerR !== undefined ? { cornerR } : {}) };
}

interface RationalCubicSpan3D {
  readonly p0: [number, number, number];
  readonly p1: [number, number, number];
  readonly p2: [number, number, number];
  readonly p3: [number, number, number];
  readonly w1: number;
  readonly w2: number;
  readonly spanWidth: number;
}

/**
 * Builds a G1/C1-continuous exact rational degree-3 NURBS `SweepCurvePath` consisting of exact
 * degree-elevated linear cubic straight legs joined by exact degree-elevated rational quadratic
 * circular corner arcs of radius `cornerR` (split into 2 sub-arcs whenever turn angle `θ > π / 2`).
 *
 * Knot intervals are parameterized proportional to exact endpoint tangent speeds (`L` on straight
 * legs, `2 * cornerR * sin(α / 2)` on circular sub-arcs) so `C'(u)` is C1-continuous in both
 * direction and magnitude across every junction while preserving exact straight lines and circles
 * to machine precision (`~1e-15 mm`).
 */
function buildFilletedPolylineSweepCurvePath(
  points3D: readonly (readonly [number, number, number])[],
  cornerR: number,
): SweepCurvePath {
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`path corner_r must be a positive finite number, got ${cornerR}`);
  }
  const n = points3D.length;
  if (n < 3) {
    throw new Error('path with corner_r requires at least 3 points');
  }
  for (const pt of points3D) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2])) {
      throw new Error('path coordinates must be finite');
    }
  }

  const isClosed =
    Math.hypot(
      points3D[n - 1][0] - points3D[0][0],
      points3D[n - 1][1] - points3D[0][1],
      points3D[n - 1][2] - points3D[0][2],
    ) <= 1e-6;
  if (isClosed && n < 4) {
    throw new Error('closed path with corner_r requires at least 4 points (3 distinct vertices)');
  }

  const segLens: number[] = new Array(n - 1);
  const segDirs: [number, number, number][] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = points3D[i + 1][0] - points3D[i][0];
    const dy = points3D[i + 1][1] - points3D[i][1];
    const dz = points3D[i + 1][2] - points3D[i][2];
    const d = Math.hypot(dx, dy, dz);
    if (!(d > 1e-6)) {
      throw new Error('path requires distinct consecutive points');
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d, dz / d];
  }

  interface CornerFilletSpec {
    readonly theta: number;
    readonly cosTheta: number;
    readonly setback: number;
    readonly uIn: [number, number, number];
    readonly uOut: [number, number, number];
  }
  const computeCornerSpec = (
    uIn: [number, number, number],
    uOut: [number, number, number],
    vertexIdx: number,
  ): CornerFilletSpec | null => {
    const cosTheta = clamp(dot3(uIn, uOut), -1, 1);
    const theta = Math.acos(cosTheta);
    if (theta >= Math.PI - 1e-3) {
      throw new Error(`path corner_r cannot fillet a 180-degree hairpin reversal at vertex ${vertexIdx}`);
    }
    if (theta <= 1e-4) {
      return null;
    }
    const setback = cornerR * Math.tan(theta / 2);
    return { theta, cosTheta, setback, uIn, uOut };
  };

  const corners: (CornerFilletSpec | null)[] = new Array(n).fill(null);
  const setbacks: number[] = new Array(n).fill(0);

  for (let i = 1; i <= n - 2; i++) {
    const c = computeCornerSpec(segDirs[i - 1], segDirs[i], i);
    corners[i] = c;
    setbacks[i] = c?.setback ?? 0;
  }
  if (isClosed) {
    const wrapCorner = computeCornerSpec(segDirs[n - 2], segDirs[0], 0);
    corners[0] = wrapCorner;
    corners[n - 1] = wrapCorner;
    const wrapSetback = wrapCorner?.setback ?? 0;
    setbacks[0] = wrapSetback;
    setbacks[n - 1] = wrapSetback;
  }

  for (let i = 0; i < n - 1; i++) {
    if (setbacks[i] + setbacks[i + 1] > segLens[i] + 1e-6) {
      throw new Error(
        `corner_r=${cornerR} mm is too large for segment ${i} of length ${segLens[i].toFixed(2)} mm`,
      );
    }
  }

  const initialStart: [number, number, number] = [
    points3D[0][0] + setbacks[0] * segDirs[0][0],
    points3D[0][1] + setbacks[0] * segDirs[0][1],
    points3D[0][2] + setbacks[0] * segDirs[0][2],
  ];
  let curPos: [number, number, number] = initialStart;

  const spans: RationalCubicSpan3D[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dir = segDirs[i];
    const pEnd = points3D[i + 1];
    const a: [number, number, number] = curPos;
    const isClosingCollinearLeg = isClosed && i === n - 2 && !corners[0];
    const bRaw: [number, number, number] = isClosingCollinearLeg
      ? initialStart
      : [
          pEnd[0] - setbacks[i + 1] * dir[0],
          pEnd[1] - setbacks[i + 1] * dir[1],
          pEnd[2] - setbacks[i + 1] * dir[2],
        ];
    const remLen = segLens[i] - setbacks[i] - setbacks[i + 1];
    const legLen = remLen > 0 ? Math.hypot(bRaw[0] - a[0], bRaw[1] - a[1], bRaw[2] - a[2]) : 0;
    if (legLen > 1e-5) {
      spans.push({
        p0: a,
        p1: [a[0] + (bRaw[0] - a[0]) / 3, a[1] + (bRaw[1] - a[1]) / 3, a[2] + (bRaw[2] - a[2]) / 3],
        p2: [a[0] + (2 * (bRaw[0] - a[0])) / 3, a[1] + (2 * (bRaw[1] - a[1])) / 3, a[2] + (2 * (bRaw[2] - a[2])) / 3],
        p3: bRaw,
        w1: 1,
        w2: 1,
        spanWidth: legLen,
      });
      curPos = bRaw;
    }

    const isClosingCorner = isClosed && i === n - 2;
    const corner = i + 1 <= n - 2 ? corners[i + 1] : isClosingCorner ? corners[0] : null;
    if (corner) {
      const pCorner = isClosingCorner ? points3D[0] : points3D[i + 1];
      const { theta, cosTheta, setback, uIn, uOut } = corner;
      // Snap tStart bit-exact to curPos (which equals corners[i].tEnd when legLen <= 1e-5),
      // and snap the closing corner's tEnd bit-exact to initialStart so C(0) === C(1).
      const tStart: [number, number, number] = curPos;
      const tEnd: [number, number, number] = isClosingCorner
        ? initialStart
        : [
            pCorner[0] + setback * uOut[0],
            pCorner[1] + setback * uOut[1],
            pCorner[2] + setback * uOut[2],
          ];
      const nIn = normalize3([
        uOut[0] - cosTheta * uIn[0],
        uOut[1] - cosTheta * uIn[1],
        uOut[2] - cosTheta * uIn[2],
      ]);
      const center: [number, number, number] = [
        tStart[0] + cornerR * nIn[0],
        tStart[1] + cornerR * nIn[1],
        tStart[2] + cornerR * nIn[2],
      ];
      const e1: [number, number, number] = [-nIn[0], -nIn[1], -nIn[2]];
      const e2: [number, number, number] = uIn;
      const subCount = theta > Math.PI / 2 ? 2 : 1;
      const alpha = theta / subCount;
      const wq = Math.cos(alpha / 2);
      const denom = 1 + 2 * wq;
      const wElev = denom / 3;
      const rMid = cornerR / wq;
      const arcSpanWidth = 2 * cornerR * Math.sin(alpha / 2);
      const arcPointAt = (phi: number, r: number): [number, number, number] => {
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        return [
          center[0] + r * (c * e1[0] + s * e2[0]),
          center[1] + r * (c * e1[1] + s * e2[1]),
          center[2] + r * (c * e1[2] + s * e2[2]),
        ];
      };
      for (let m = 0; m < subCount; m++) {
        const phi0 = m * alpha;
        const phi1 = (m + 1) * alpha;
        const phiMid = (phi0 + phi1) / 2;
        const q0 = m === 0 ? tStart : arcPointAt(phi0, cornerR);
        const q2 = m === subCount - 1 ? tEnd : arcPointAt(phi1, cornerR);
        const q1 = subCount === 1 ? [pCorner[0], pCorner[1], pCorner[2]] as [number, number, number] : arcPointAt(phiMid, rMid);
        const p1: [number, number, number] = [
          (q0[0] + 2 * wq * q1[0]) / denom,
          (q0[1] + 2 * wq * q1[1]) / denom,
          (q0[2] + 2 * wq * q1[2]) / denom,
        ];
        const p2: [number, number, number] = [
          (q2[0] + 2 * wq * q1[0]) / denom,
          (q2[1] + 2 * wq * q1[1]) / denom,
          (q2[2] + 2 * wq * q1[2]) / denom,
        ];
        spans.push({ p0: q0, p1, p2, p3: q2, w1: wElev, w2: wElev, spanWidth: arcSpanWidth });
      }
      curPos = tEnd;
    }
  }

  let totalWidth = 0;
  for (const sp of spans) totalWidth += sp.spanWidth;
  if (!(totalWidth > 1e-6)) {
    throw new Error('sweep path must have positive length');
  }

  const controlPoints: [number, number, number][] = [[spans[0].p0[0], spans[0].p0[1], spans[0].p0[2]]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];
  let accum = 0;
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(
      [sp.p1[0], sp.p1[1], sp.p1[2]],
      [sp.p2[0], sp.p2[1], sp.p2[2]],
      [sp.p3[0], sp.p3[1], sp.p3[2]],
    );
    weights.push(sp.w1, sp.w2, 1);
    accum += sp.spanWidth;
    if (i === spans.length - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = accum / totalWidth;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function projectSketchPointTo3D(pt: readonly [number, number], plane: DocPlane): [number, number, number] {
  const yAxis = cross3(plane.normal, plane.xAxis);
  return [
    plane.origin[0] + pt[0] * plane.xAxis[0] + pt[1] * yAxis[0],
    plane.origin[1] + pt[0] * plane.xAxis[1] + pt[1] * yAxis[1],
    plane.origin[2] + pt[0] * plane.xAxis[2] + pt[1] * yAxis[2],
  ];
}

function buildPolylineSweepCurvePath(points3D: readonly [number, number, number][]): SweepCurvePath {
  const n = points3D.length;
  const cumLen: number[] = [0];
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(
      points3D[i][0] - points3D[i - 1][0],
      points3D[i][1] - points3D[i - 1][1],
      points3D[i][2] - points3D[i - 1][2],
    );
    cumLen.push(cumLen[i - 1] + d);
  }
  const totalLen = cumLen[n - 1];
  if (!(totalLen > 1e-6)) throw new Error('sweep path must have positive length');
  const knots: number[] = [0, 0];
  for (let i = 1; i < n - 1; i++) {
    knots.push(cumLen[i] / totalLen);
  }
  knots.push(1, 1);
  return {
    degree: 1,
    knots,
    controlPoints: points3D.map((p) => [p[0], p[1], p[2]]),
    weights: points3D.map(() => 1),
  };
}

function buildSmoothSweepCurvePath(points3D: readonly [number, number, number][]): SweepCurvePath {
  const n = points3D.length;
  if (n <= 2) return buildPolylineSweepCurvePath(points3D);
  const segLens: number[] = [];
  const cumLen: number[] = [0];
  for (let i = 0; i < n - 1; i++) {
    const d = Math.hypot(
      points3D[i + 1][0] - points3D[i][0],
      points3D[i + 1][1] - points3D[i][1],
      points3D[i + 1][2] - points3D[i][2],
    );
    if (!(d > 1e-6)) throw new Error('sweep path requires distinct consecutive points');
    segLens.push(d);
    cumLen.push(cumLen[i] + d);
  }
  const totalLen = cumLen[n - 1];
  if (!(totalLen > 1e-6)) throw new Error('sweep path must have positive length');

  // Unit C1 chord-balanced tangents at interior waypoints (Catmull-Rom style, bounded inside convex hull),
  // plus periodic wrap-around C1 tangent when the polyline is a closed loop (`P_{n-1} === P_0`).
  const isClosed =
    n >= 4 &&
    Math.hypot(
      points3D[n - 1][0] - points3D[0][0],
      points3D[n - 1][1] - points3D[0][1],
      points3D[n - 1][2] - points3D[0][2],
    ) <= 1e-6;
  const tangents: [number, number, number][] = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    const dPrev: [number, number, number] = [
      (points3D[i][0] - points3D[i - 1][0]) / segLens[i - 1],
      (points3D[i][1] - points3D[i - 1][1]) / segLens[i - 1],
      (points3D[i][2] - points3D[i - 1][2]) / segLens[i - 1],
    ];
    const dNext: [number, number, number] = [
      (points3D[i + 1][0] - points3D[i][0]) / segLens[i],
      (points3D[i + 1][1] - points3D[i][1]) / segLens[i],
      (points3D[i + 1][2] - points3D[i][2]) / segLens[i],
    ];
    const tx = dPrev[0] + dNext[0];
    const ty = dPrev[1] + dNext[1];
    const tz = dPrev[2] + dNext[2];
    const tLen = Math.hypot(tx, ty, tz);
    tangents[i] = tLen > 1e-9 ? [tx / tLen, ty / tLen, tz / tLen] : dNext;
  }
  if (isClosed) {
    const dPrev: [number, number, number] = [
      (points3D[n - 1][0] - points3D[n - 2][0]) / segLens[n - 2],
      (points3D[n - 1][1] - points3D[n - 2][1]) / segLens[n - 2],
      (points3D[n - 1][2] - points3D[n - 2][2]) / segLens[n - 2],
    ];
    const dNext: [number, number, number] = [
      (points3D[1][0] - points3D[0][0]) / segLens[0],
      (points3D[1][1] - points3D[0][1]) / segLens[0],
      (points3D[1][2] - points3D[0][2]) / segLens[0],
    ];
    const tx = dPrev[0] + dNext[0];
    const ty = dPrev[1] + dNext[1];
    const tz = dPrev[2] + dNext[2];
    const tLen = Math.hypot(tx, ty, tz);
    const wrapTangent: [number, number, number] = tLen > 1e-9 ? [tx / tLen, ty / tLen, tz / tLen] : dNext;
    tangents[0] = wrapTangent;
    tangents[n - 1] = wrapTangent;
  }

  const controlPoints: [number, number, number][] = [[points3D[0][0], points3D[0][1], points3D[0][2]]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];

  for (let i = 0; i < n - 1; i++) {
    const p0 = points3D[i];
    const p1 = isClosed && i === n - 2 ? points3D[0] : points3D[i + 1];
    const len = segLens[i];
    let c1: [number, number, number];
    let c2: [number, number, number];
    if (!isClosed && i === 0) {
      const t1 = tangents[1];
      c2 = [p1[0] - (len / 3) * t1[0], p1[1] - (len / 3) * t1[1], p1[2] - (len / 3) * t1[2]];
      // Natural zero-curvature start handle
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2, (p0[2] + c2[2]) / 2];
    } else if (!isClosed && i === n - 2) {
      const t0 = tangents[i];
      c1 = [p0[0] + (len / 3) * t0[0], p0[1] + (len / 3) * t0[1], p0[2] + (len / 3) * t0[2]];
      // Natural zero-curvature end handle
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2, (p1[2] + c1[2]) / 2];
    } else {
      const t0 = tangents[i];
      const t1 = tangents[i + 1];
      c1 = [p0[0] + (len / 3) * t0[0], p0[1] + (len / 3) * t0[1], p0[2] + (len / 3) * t0[2]];
      c2 = [p1[0] - (len / 3) * t1[0], p1[1] - (len / 3) * t1[1], p1[2] - (len / 3) * t1[2]];
    }
    controlPoints.push(c1, c2, [p1[0], p1[1], p1[2]]);
    weights.push(1, 1, 1);
    if (i === n - 2) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = cumLen[i + 1] / totalLen;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

/**
 * Builds a C1-continuous cubic NURBS 3D helix centered along Z in `[-pitch * turns / 2, +pitch * turns / 2]`.
 * Each segment uses the exact circular arc Bézier tangent factor `(4/3) * tan(dTheta / 4)` in XY
 * and exact linear Z progression (`z0 + dz/3`, `z1 - dz/3`) for constant pitch rate.
 */
function buildHelixSweepCurvePath(
  majorR: number,
  pitch: number,
  turns: number,
  left: boolean,
  segsPerTurn = 6,
): SweepCurvePath {
  const s = left ? -1 : 1;
  const totalAngle = 2 * Math.PI * turns;
  const nSeg = Math.max(4, Math.ceil(turns * segsPerTurn));
  const dTheta = totalAngle / nSeg;
  const alpha = (4 / 3) * Math.tan(dTheta / 4);
  const totalH = pitch * turns;
  const zStart = -totalH / 2;
  const dz = totalH / nSeg;

  const controlPoints: [number, number, number][] = [[majorR, 0, zStart]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];

  for (let i = 0; i < nSeg; i++) {
    const t0 = i * dTheta;
    const t1 = (i + 1) * dTheta;
    const z0 = zStart + i * dz;
    const z1 = zStart + (i + 1) * dz;
    const c0 = Math.cos(s * t0);
    const s0 = Math.sin(s * t0);
    const c1 = Math.cos(s * t1);
    const s1 = Math.sin(s * t1);
    controlPoints.push(
      [majorR * c0 - s * alpha * majorR * s0, majorR * s0 + s * alpha * majorR * c0, z0 + dz / 3],
      [majorR * c1 + s * alpha * majorR * s1, majorR * s1 - s * alpha * majorR * c1, z1 - dz / 3],
      [majorR * c1, majorR * s1, z1],
    );
    weights.push(1, 1, 1);
    if (i === nSeg - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = (i + 1) / nSeg;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

/**
 * Builds a right-handed `DocPlane` (`xAxis × yAxis = normal`) on the specified bounding-box face,
 * shifted along the outward normal by `normalShift` (mm).
 */
function buildFacePlane(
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

function parseQuotedString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function eulerXYZToMat3(rotDeg: readonly [number, number, number]): Mat3 {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz(rz) * Ry(ry) * Rx(rx)
  return [
    cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
    cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
    -sy, sx * cy, cx * cy,
  ];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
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

function mulMat3Vec3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function mat3ToEulerXYZ(m: Mat3): [number, number, number] {
  const sinY = clamp(-m[6], -1, 1);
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
  const clean = (deg: number) => (Math.abs(deg) < 1e-9 ? 0 : deg);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

function composeAffine(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
): { rot: [number, number, number]; at: [number, number, number] } {
  const rp = eulerXYZToMat3(parentRot);
  const rc = eulerXYZToMat3(childRot);
  const r = mulMat3(rp, rc);
  const rotatedChildAt = mulMat3Vec3(rp, childAt);
  return {
    rot: mat3ToEulerXYZ(r),
    at: [
      rotatedChildAt[0] + parentAt[0],
      rotatedChildAt[1] + parentAt[1],
      rotatedChildAt[2] + parentAt[2],
    ],
  };
}

function rotatePrincipalAxis(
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

function buildEllipseSketchNode(
  rx: number,
  ry: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const w = Math.SQRT1_2;
  const segments: LoopSegment[] = [
    {
      kind: 'nurbs',
      start: [cx + rx, cy],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx + rx, cy], [cx + rx, cy + ry], [cx, cy + ry]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx, cy + ry],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx, cy + ry], [cx - rx, cy + ry], [cx - rx, cy]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx - rx, cy],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx - rx, cy], [cx - rx, cy - ry], [cx, cy - ry]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx, cy - ry],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx, cy - ry], [cx + rx, cy - ry], [cx + rx, cy]],
      weights: [1, w, 1],
    },
  ];
  return { kind: 'sketch', profile: 'loop', segments, plane };
}

function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12)) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function buildSketchPlane(
  name: 'xy' | 'xz' | 'yz',
  origin: [number, number, number] = [0, 0, 0],
  rot: readonly [number, number, number] = [0, 0, 0],
  tiltDeg = 0,
): DocPlane {
  const base = planeFor(name, origin);
  let normal: [number, number, number] = [...base.normal];
  let xAxis: [number, number, number] = [...base.xAxis];
  if (Math.abs(tiltDeg) > 1e-6) {
    // Rotate normal around local xAxis by tiltDeg (Rodrigues formula for orthogonal vectors).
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
    // Re-orthogonalize xAxis against normal to eliminate floating-point drift.
    const d = dot3(xAxis, normal);
    xAxis = normalize3([xAxis[0] - d * normal[0], xAxis[1] - d * normal[1], xAxis[2] - d * normal[2]]);
  }
  return { origin, normal, xAxis };
}

type BarocadEdgeFilter = 'all' | 'top' | 'bottom' | 'vertical' | 'outer';
const VALID_EDGE_FILTERS: ReadonlySet<BarocadEdgeFilter> = new Set(['all', 'top', 'bottom', 'vertical', 'outer']);

function filterTargetEdges(mesh: DisplayMesh, filter: BarocadEdgeFilter): string[] {
  const edges = mesh.edges ?? [];
  if (edges.length === 0) return [];
  if (filter === 'all') {
    const out: string[] = [];
    for (const e of edges) {
      const name = e.names?.[0];
      if (name && !out.includes(name)) out.push(name);
    }
    return out;
  }

  const tol = 1e-3;
  const { min, max } = mesh.bounds;
  const minX = min[0];
  const maxX = max[0];
  const minY = min[1];
  const maxY = max[1];
  const minZ = min[2];
  const maxZ = max[2];

  // Lazily index sampled segment points for curved edges so top/bottom/outer checks are exact on circles & arcs.
  let curvedPointsByEdge: Map<number, [number, number, number][]> | null = null;
  const getCurvedPoints = (edgeIndex: number): readonly [number, number, number][] => {
    if (!curvedPointsByEdge) {
      curvedPointsByEdge = new Map();
      const lines = mesh.edgeLines;
      const segOf = mesh.edgeOfSegment;
      const segCount = Math.min(Math.floor(lines.length / 6), Math.floor(segOf.length / 2));
      for (let s = 0; s < segCount; s++) {
        const eIdx = segOf[s * 2];
        let arr = curvedPointsByEdge.get(eIdx);
        if (!arr) {
          arr = [];
          curvedPointsByEdge.set(eIdx, arr);
        }
        const off = s * 6;
        arr.push([lines[off], lines[off + 1], lines[off + 2]]);
        arr.push([lines[off + 3], lines[off + 4], lines[off + 5]]);
      }
    }
    return curvedPointsByEdge.get(edgeIndex) ?? [];
  };

  const onOuterXY = (p: readonly [number, number, number]): boolean =>
    Math.abs(p[0] - minX) <= tol ||
    Math.abs(p[0] - maxX) <= tol ||
    Math.abs(p[1] - minY) <= tol ||
    Math.abs(p[1] - maxY) <= tol;

  const out: string[] = [];
  for (const e of edges) {
    const name = e.names?.[0];
    if (!name) continue;
    const a = e.a;
    const b = e.b;
    let match = false;
    if (filter === 'top') {
      if (a[2] >= maxZ - tol && b[2] >= maxZ - tol) {
        if (e.straight) {
          match = true;
        } else {
          const pts = getCurvedPoints(e.index);
          match = pts.length === 0 || pts.every((p) => p[2] >= maxZ - tol);
        }
      }
    } else if (filter === 'bottom') {
      if (a[2] <= minZ + tol && b[2] <= minZ + tol) {
        if (e.straight) {
          match = true;
        } else {
          const pts = getCurvedPoints(e.index);
          match = pts.length === 0 || pts.every((p) => p[2] <= minZ + tol);
        }
      }
    } else if (filter === 'vertical') {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      match = len > 1e-6 && Math.abs(dz) / len >= 0.985;
    } else if (filter === 'outer') {
      if (e.straight) {
        const mid: [number, number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        match = onOuterXY(a) && onOuterXY(b) && onOuterXY(mid);
      } else {
        if (onOuterXY(a) || onOuterXY(b)) {
          match = true;
        } else {
          const pts = getCurvedPoints(e.index);
          match = pts.some(onOuterXY);
        }
      }
    }
    if (match && !out.includes(name)) out.push(name);
  }
  return out;
}

function getUpstreamNodeRefs(node: ModelNode): number[] {
  const refs: number[] = [];
  const obj = node as Record<string, unknown>;
  if (typeof obj.sketch === 'number') refs.push(obj.sketch);
  if (Array.isArray(obj.sections)) {
    for (const sec of obj.sections) {
      if (sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number') {
        refs.push((sec as { sketch: number }).sketch);
      }
    }
  }
  for (const field of ['parent', 'tool', 'left', 'right'] as const) {
    const val = obj[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      refs.push((val as { node: number }).node);
    }
  }
  return refs;
}

function remapNodeRefs(node: ModelNode, oldToNew: ReadonlyMap<number, number>): ModelNode {
  const mapIdx = (idx: number): number => {
    const mapped = oldToNew.get(idx);
    if (mapped === undefined) throw new Error(`Internal slice remap error: missing node index ${idx}`);
    return mapped;
  };
  const clone: Record<string, unknown> = { ...(node as Record<string, unknown>) };
  if (typeof clone.sketch === 'number') clone.sketch = mapIdx(clone.sketch);
  if (Array.isArray(clone.sections)) {
    clone.sections = clone.sections.map((sec) =>
      sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number'
        ? { ...(sec as Record<string, unknown>), sketch: mapIdx((sec as { sketch: number }).sketch) }
        : sec,
    );
  }
  for (const field of ['parent', 'tool', 'left', 'right'] as const) {
    const val = clone[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      clone[field] = { ...(val as Record<string, unknown>), node: mapIdx((val as { node: number }).node) };
    }
  }
  return clone as ModelNode;
}

type AnalyticSectionSpec =
  | { readonly kind: 'circle'; readonly r: number; readonly cx: number; readonly cy: number }
  | { readonly kind: 'ellipse'; readonly rx: number; readonly ry: number; readonly cx: number; readonly cy: number }
  | { readonly kind: 'rect'; readonly w: number; readonly h: number; readonly cx: number; readonly cy: number }
  | { readonly kind: 'slot'; readonly w: number; readonly h: number; readonly cx: number; readonly cy: number };

interface LoftShellMeta {
  readonly planeName: 'xy' | 'xz' | 'yz';
  readonly smooth: boolean;
  readonly sections: readonly (AnalyticSectionSpec & { readonly z: number })[];
  readonly transforms: readonly { readonly rot: [number, number, number]; readonly at: [number, number, number] }[];
}

function buildOffsetAnalyticSectionSketch(
  sec: AnalyticSectionSpec,
  thickness: number,
): Extract<ModelNode, { kind: 'sketch' }> {
  const xyPlane: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const minHalf = 0.55;
  if (sec.kind === 'circle') {
    const innerR = sec.r - thickness;
    if (!Number.isFinite(innerR) || innerR < minHalf) {
      throw new Error(`shell thickness ${thickness} mm too large for loft circle section (r=${sec.r} mm; inner radius must be >= ${minHalf} mm)`);
    }
    return { kind: 'sketch', profile: 'circle', center: [sec.cx, sec.cy], radius: innerR, plane: xyPlane };
  }
  if (sec.kind === 'ellipse') {
    const innerRx = sec.rx - thickness;
    const innerRy = sec.ry - thickness;
    if (!Number.isFinite(innerRx) || !Number.isFinite(innerRy) || innerRx < minHalf || innerRy < minHalf) {
      throw new Error(`shell thickness ${thickness} mm too large for loft ellipse section (rx=${sec.rx}, ry=${sec.ry} mm; inner radii must be >= ${minHalf} mm)`);
    }
    return buildEllipseSketchNode(innerRx, innerRy, sec.cx, sec.cy, xyPlane);
  }
  const minDim = minHalf * 2;
  const innerW = sec.w - 2 * thickness;
  const innerH = sec.h - 2 * thickness;
  if (!Number.isFinite(innerW) || !Number.isFinite(innerH) || innerW < minDim || innerH < minDim) {
    throw new Error(`shell thickness ${thickness} mm too large for loft ${sec.kind} section (${sec.w}x${sec.h} mm; inner dims must be >= ${minDim} mm)`);
  }
  if (sec.kind === 'rect') {
    return {
      kind: 'sketch',
      profile: 'rectangle',
      min: [sec.cx - innerW / 2, sec.cy - innerH / 2],
      max: [sec.cx + innerW / 2, sec.cy + innerH / 2],
      plane: xyPlane,
    };
  }
  return buildSlotSketchNode(innerW, innerH, sec.cx, sec.cy, xyPlane);
}

function planeFor(name: 'xy' | 'xz' | 'yz', origin: [number, number, number] = [0, 0, 0]): DocPlane {
  if (name === 'xz') return { origin, normal: [0, -1, 0], xAxis: [1, 0, 0] };
  if (name === 'yz') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

function axisPlane(axis: 'x' | 'y' | 'z', origin: [number, number, number]): DocPlane {
  if (axis === 'x') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  if (axis === 'y') return { origin, normal: [0, 1, 0], xAxis: [1, 0, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

function revolvePlaneForAxis(axis: 'x' | 'y' | 'z'): DocPlane {
  if (axis === 'x') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, -1, 0] };
  if (axis === 'y') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  return { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
}

function parseColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(cleaned) ? cleaned : undefined;
}

function parseIdent(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(cleaned) ? cleaned : undefined;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const SHELL_OPEN_DIRS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function rotateEulerXYZ(v: readonly [number, number, number], rotDeg: readonly [number, number, number]): [number, number, number] {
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

function buildSlotSketchNode(
  w: number,
  h: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  if (Math.abs(w - h) < 1e-6) {
    return { kind: 'sketch', profile: 'circle', center: [cx, cy], radius: w / 2, plane };
  }
  if (w > h) {
    const r = h / 2;
    const halfL = (w - h) / 2;
    const ax = cx - halfL;
    const bx = cx + halfL;
    const segments: LoopSegment[] = [
      { kind: 'line', start: [ax, cy - r], end: [bx, cy - r] },
      { kind: 'arc', start: [bx, cy - r], end: [bx, cy + r], center: [bx, cy], direction: 'ccw' },
      { kind: 'line', start: [bx, cy + r], end: [ax, cy + r] },
      { kind: 'arc', start: [ax, cy + r], end: [ax, cy - r], center: [ax, cy], direction: 'ccw' },
    ];
    return { kind: 'sketch', profile: 'loop', segments, slot: { a: [ax, cy], b: [bx, cy], r }, plane };
  }
  const r = w / 2;
  const halfL = (h - w) / 2;
  const ay = cy - halfL;
  const by = cy + halfL;
  const segments: LoopSegment[] = [
    { kind: 'line', start: [cx + r, ay], end: [cx + r, by] },
    { kind: 'arc', start: [cx + r, by], end: [cx - r, by], center: [cx, by], direction: 'ccw' },
    { kind: 'line', start: [cx - r, by], end: [cx - r, ay] },
    { kind: 'arc', start: [cx - r, ay], end: [cx + r, ay], center: [cx, ay], direction: 'ccw' },
  ];
  return { kind: 'sketch', profile: 'loop', segments, slot: { a: [cx, ay], b: [cx, by], r }, plane };
}

function offsetSketchToXYPlane(
  profileNode: Extract<ModelNode, { kind: 'sketch' }>,
  dx: number,
  dy: number,
  forLoft = false,
): Extract<ModelNode, { kind: 'sketch' }> {
  const xyPlane: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  if (profileNode.profile === 'rectangle' && profileNode.min && profileNode.max) {
    return {
      ...profileNode,
      plane: xyPlane,
      min: [Number(profileNode.min[0]) + dx, Number(profileNode.min[1]) + dy],
      max: [Number(profileNode.max[0]) + dx, Number(profileNode.max[1]) + dy],
    };
  }
  if (profileNode.profile === 'circle' && profileNode.center) {
    return {
      ...profileNode,
      plane: xyPlane,
      center: [Number(profileNode.center[0]) + dx, Number(profileNode.center[1]) + dy],
    };
  }
  if (profileNode.profile === 'polygon' && profileNode.points) {
    return {
      ...profileNode,
      plane: xyPlane,
      points: profileNode.points.map(([x, y]) => [Number(x) + dx, Number(y) + dy]),
    };
  }
  if (profileNode.profile === 'loop' && profileNode.segments) {
    const segments: LoopSegment[] = profileNode.segments.flatMap((seg): LoopSegment[] => {
      if (seg.kind === 'line') {
        return [{
          kind: 'line',
          start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
          ...(seg.end ? { end: [Number(seg.end[0]) + dx, Number(seg.end[1]) + dy] as [number, number] } : {}),
        }];
      }
      if (seg.kind === 'arc') {
        return [{
          kind: 'arc',
          start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
          ...(seg.end ? { end: [Number(seg.end[0]) + dx, Number(seg.end[1]) + dy] as [number, number] } : {}),
          center: [Number(seg.center[0]) + dx, Number(seg.center[1]) + dy],
          direction: seg.direction,
        }];
      }
      const shiftedCps = seg.controlPoints.map(([x, y]) => [Number(x) + dx, Number(y) + dy] as [number, number]);
      if (
        forLoft &&
        seg.degree === 3 &&
        shiftedCps.length === 4 &&
        (!seg.weights || seg.weights.every((w) => Math.abs(w - 1) <= 1e-6))
      ) {
        // Exact C1-continuous bi-quadratic Hermite split (hits cubic endpoints + exact cubic midpoint C(1/2) & endpoint tangents)
        const [p0, c1, c2, p1] = shiftedCps;
        const q0: [number, number] = [(p0[0] + 3 * c1[0]) / 4, (p0[1] + 3 * c1[1]) / 4];
        const q1: [number, number] = [(3 * c2[0] + p1[0]) / 4, (3 * c2[1] + p1[1]) / 4];
        const mid: [number, number] = [(q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2];
        return [
          {
            kind: 'nurbs',
            start: p0,
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [p0, q0, mid],
            weights: [1, 1, 1],
          },
          {
            kind: 'nurbs',
            start: mid,
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [mid, q1, p1],
            weights: [1, 1, 1],
          },
        ];
      }
      return [{
        ...seg,
        start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
        controlPoints: shiftedCps,
      }];
    });
    return {
      ...profileNode,
      plane: xyPlane,
      segments,
      ...(profileNode.slot
        ? {
            slot: {
              ...profileNode.slot,
              a: [profileNode.slot.a[0] + dx, profileNode.slot.a[1] + dy],
              b: [profileNode.slot.b[0] + dx, profileNode.slot.b[1] + dy],
            },
          }
        : {}),
    };
  }
  return { ...profileNode, plane: xyPlane };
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

interface SourceLine {
  readonly lineNo: number;
  readonly indent: number;
  readonly text: string;
}

interface PartTemplate {
  readonly name: string;
  readonly lineNo: number;
  readonly color?: string;
  readonly materialName?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly bodyLines: SourceLine[];
}

interface PlaceStatement {
  readonly lineNo: number;
  readonly partName: string;
  readonly alias?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly color?: string;
  readonly materialName?: string;
}

interface RepeatBlock {
  readonly kind: 'repeat';
  readonly lineNo: number;
  readonly countRaw: string;
  readonly mode: 'circular' | 'linear';
  readonly kv: Record<string, string>;
  readonly places: PlaceStatement[];
}

type PlacementEntry = ({ readonly kind: 'place' } & PlaceStatement) | RepeatBlock;

function parseRepeatHeader(text: string, lineNo: number): Omit<RepeatBlock, 'places'> {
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

function collectPlacedPartNames(entries: readonly PlacementEntry[]): PlaceStatement[] {
  const out: PlaceStatement[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') out.push(entry);
    else out.push(...entry.places);
  }
  return out;
}

interface SubassemblyTemplate {
  readonly name: string;
  readonly lineNo: number;
  readonly color?: string;
  readonly materialName?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly entries: PlacementEntry[];
  readonly mates: SourceLine[];
}

interface ScopedMateLine {
  readonly lineNo: number;
  readonly text: string;
  readonly prefix?: string;
  readonly parentRot?: readonly [number, number, number];
  readonly parentAt?: readonly [number, number, number];
}

interface BodyRecord {
  nodeIdx: number;
  rootIdx: number;
  color?: string;
  material?: BarocadMaterialDef;
  consumed?: boolean;
  partCount?: number;
  instanceTransformed?: boolean;
  loftMeta?: LoftShellMeta;
}

const GRAZING_SUBTRACT_ERROR_RE = /touches itself|only touches another|not a manifold solid|non-manifold/i;
const GRAZING_MICRO_SHIFTS_MM: readonly [number, number, number][] = [
  [0.025, 0, 0],
  [-0.025, 0, 0],
  [0, 0.025, 0],
  [0, -0.025, 0],
  [0, 0, 0.025],
  [0, 0, -0.025],
];

interface SketchRecord {
  planeName: 'xy' | 'xz' | 'yz';
  origin: [number, number, number];
  rot: [number, number, number];
  tilt: number;
  plane: DocPlane;
  profileNode: Extract<ModelNode, { kind: 'sketch' }>;
  analyticSpec?: AnalyticSectionSpec;
  isPath?: boolean;
  pathPoints3D?: [number, number, number][];
  pathSmooth?: boolean;
  pathCornerR?: number;
  splineSweepPath?: SweepCurvePath;
}

function computeProfileRadialExtent(profileSk: SketchRecord): number {
  const spec = profileSk.analyticSpec;
  if (spec) {
    if (spec.kind === 'circle') return spec.r;
    if (spec.kind === 'ellipse') return Math.max(spec.rx, spec.ry);
    if (spec.kind === 'rect') return Math.hypot(spec.w / 2, spec.h / 2);
    if (spec.kind === 'slot') return Math.max(spec.w, spec.h) / 2;
  }
  const node = profileSk.profileNode;
  if (node.profile === 'polygon' && node.points && node.points.length >= 3) {
    const pts = node.points.map(([x, y]) => [Number(x), Number(y)] as const);
    let twiceArea = 0;
    let cxAcc = 0;
    let cyAcc = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      const cross = x0 * y1 - x1 * y0;
      twiceArea += cross;
      cxAcc += (x0 + x1) * cross;
      cyAcc += (y0 + y1) * cross;
    }
    let cx: number;
    let cy: number;
    if (Math.abs(twiceArea) > 1e-9) {
      cx = cxAcc / (3 * twiceArea);
      cy = cyAcc / (3 * twiceArea);
    } else {
      cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    }
    let maxR = 0;
    for (const [x, y] of pts) {
      const r = Math.hypot(x - cx, y - cy);
      if (r > maxR) maxR = r;
    }
    return maxR;
  }
  if (node.profile === 'loop' && node.segments && node.segments.length >= 2) {
    const pts: [number, number][] = [];
    for (let i = 0; i < node.segments.length; i++) {
      const seg = node.segments[i];
      const nextSeg = node.segments[(i + 1) % node.segments.length];
      const sx = Number(seg.start[0]);
      const sy = Number(seg.start[1]);
      pts.push([sx, sy]);
      if (seg.kind === 'arc') {
        const cx = Number(seg.center[0]);
        const cy = Number(seg.center[1]);
        const r = Math.hypot(sx - cx, sy - cy);
        const ex = Number(nextSeg.start[0]);
        const ey = Number(nextSeg.start[1]);
        const a0 = Math.atan2(sy - cy, sx - cx);
        let a1 = Math.atan2(ey - cy, ex - cx);
        if (seg.direction === 'ccw' && a1 <= a0) a1 += Math.PI * 2;
        if (seg.direction === 'cw' && a1 >= a0) a1 -= Math.PI * 2;
        const aMid = (a0 + a1) / 2;
        pts.push([cx + r * Math.cos(aMid), cy + r * Math.sin(aMid)]);
      } else if (seg.kind === 'nurbs') {
        for (const cp of seg.controlPoints) {
          pts.push([Number(cp[0]), Number(cp[1])]);
        }
      }
    }
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let maxR = 0;
    for (const [x, y] of pts) {
      const r = Math.hypot(x - cx, y - cy);
      if (r > maxR) maxR = r;
    }
    return maxR;
  }
  return 0;
}

interface StudyBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly bodyLines: SourceLine[];
}

interface PendingGearPrim {
  readonly localGearId: string;
  readonly partPrefix?: string;
  readonly sketchIdx: number;
  readonly extrudeIdx: number;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly bore: number;
  readonly internal: boolean;
  readonly rim: number;
  readonly pressureAngle: number;
  readonly explicitPhase: boolean;
  localPhaseDeg: number;
}

interface PendingRackPrim {
  readonly localRackId: string;
  readonly partPrefix?: string;
  readonly sketchIdx: number;
  readonly extrudeIdx: number;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly baseH: number;
  readonly pressureAngle: number;
  readonly explicitPhase: boolean;
  localPhaseMm: number;
}

/** Compiles a BaroCAD v10 DSL script (`gear` external + `internal=true`, `rack`, `spline`, `strut`, multi-open `shell`, `let`, `pipe`, `dome`, rounded-corner `polygon`, `repeat`, `material`, `render:`, `part`/`subassembly`/`place`, `helix`, `thread`, `emboss`/`engrave`, `sweep`, `draft`, `ellipse`, `mate`, `study:`, `loft`, `mirror`) into a verified `StudioDoc`. */
export function compileBarocad(source: string, _baseDocName?: string): BarocadCompileResult {
  const errors: string[] = [];
  const kernelErrors: string[] = [];
  const warnings: string[] = [];
  const params: BarocadParam[] = [];
  const checks: BarocadCheckResult[] = [];
  const materialsMap = new Map<string, BarocadMaterialDef>();
  const materialsList: BarocadMaterialDef[] = [];
  const matesList: BarocadMateSpec[] = [];
  const studiesList: BarocadStudySpec[] = [];
  const topEnv: Record<string, number> = {};
  const paramEnv: Record<string, number> = {};
  const declaredTopVars = new Set<string>();
  const nodes: ModelNode[] = [];
  const emittedBodies = new Map<string, BodyRecord>();
  const pendingGearsByExtrudeIdx = new Map<number, PendingGearPrim>();
  const pendingRacksByExtrudeIdx = new Map<number, PendingRackPrim>();
  const partsList: string[] = [];
  const partTemplates = new Map<string, PartTemplate>();
  const partOrder: PartTemplate[] = [];
  const subassemblyTemplates = new Map<string, SubassemblyTemplate>();
  const subassemblyOrder: SubassemblyTemplate[] = [];
  const placementEntries: PlacementEntry[] = [];
  const rawMateLines: ScopedMateLine[] = [];
  const studyBlocks: StudyBlock[] = [];
  const renderLines: SourceLine[] = [];
  const topLevelLines: SourceLine[] = [];

  const pushNode = (node: ModelNode): number => { nodes.push(node); return nodes.length - 1; };

  // Incremental minimal dependency-slice evaluator & cache: evaluates ONLY upstream nodes of `targetNodeIdx`
  // so mid-compile probes (draft, shell, hole, fillet, chamfer) are fast and never masked by unrelated bodies.
  type SliceBody = Extract<ReturnType<typeof evaluateDoc>, { ok: true }>['bodies'][number];
  type SliceResult = { readonly ok: true; readonly body: SliceBody } | { readonly ok: false; readonly errorMessage: string };
  const sliceCache = new Map<number, SliceResult>();

  const buildNodeSliceDoc = (
    rootIndices: readonly number[],
    extraNode?: ModelNode,
  ): { subDoc: StudioDoc; targetIdx: number; targetKey: string } => {
    const visited = new Set<number>();
    const stack: number[] = [...rootIndices];
    if (extraNode) {
      for (const ref of getUpstreamNodeRefs(extraNode)) stack.push(ref);
    }
    while (stack.length > 0) {
      const idx = stack.pop()!;
      if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
      visited.add(idx);
      for (const ref of getUpstreamNodeRefs(nodes[idx])) {
        if (!visited.has(ref)) stack.push(ref);
      }
    }
    const sorted = [...visited].sort((a, b) => a - b);
    const oldToNew = new Map<number, number>();
    const subNodes: ModelNode[] = [];
    for (const oldIdx of sorted) {
      oldToNew.set(oldIdx, subNodes.length);
      const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
      // Preserve canonical full-doc node ID (`n${oldIdx}`) so face/edge names in the slice match the full StudioDoc 1:1.
      const id = (nodes[oldIdx] as { id?: string }).id ?? `n${oldIdx}`;
      subNodes.push({ ...(remapped as Record<string, unknown>), id } as ModelNode);
    }
    let targetIdx: number;
    if (extraNode) {
      const remappedExtra = remapNodeRefs(extraNode, oldToNew);
      const id = (extraNode as { id?: string }).id ?? `n${nodes.length}`;
      subNodes.push({ ...(remappedExtra as Record<string, unknown>), id } as ModelNode);
      targetIdx = subNodes.length - 1;
    } else {
      targetIdx = oldToNew.get(rootIndices[0])!;
    }
    const subDoc = prefixDoc({ ...emptyDoc(), parameters: { ...paramEnv }, nodes: subNodes }, subNodes.length);
    const targetKey = bodyKey({ node: targetIdx, side: 'solid' }, subDoc.nodes);
    return { subDoc, targetIdx, targetKey };
  };

  const evaluateTargetSlice = (targetNodeIdx: number): SliceResult => {
    const cached = sliceCache.get(targetNodeIdx);
    if (cached) return cached;
    const { subDoc, targetKey } = buildNodeSliceDoc([targetNodeIdx]);
    const probeEval = evaluateDoc(subDoc, 1);
    let result: SliceResult;
    if (!probeEval.ok) {
      result = { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
    } else {
      const targetBody =
        probeEval.bodies.find((b) => b.key === targetKey) ??
        (probeEval.bodies.length === 1 ? probeEval.bodies[0] : undefined);
      result = targetBody
        ? { ok: true, body: targetBody }
        : { ok: false, errorMessage: 'Target body produced 0 solid bodies' };
    }
    sliceCache.set(targetNodeIdx, result);
    return result;
  };

  const tryExtraNodeSlice = (extraNode: ModelNode): { ok: true; body: SliceBody } | { ok: false; errorMessage: string } => {
    const { subDoc, targetKey } = buildNodeSliceDoc([], extraNode);
    const probeEval = evaluateDoc(subDoc, 1);
    if (!probeEval.ok) {
      return { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
    }
    if (probeEval.bodies.length === 0) {
      return { ok: false, errorMessage: 'Operation produced 0 solid bodies' };
    }
    const targetBody =
      probeEval.bodies.find((b) => b.key === targetKey) ??
      probeEval.bodies[0];
    return { ok: true, body: targetBody };
  };

  const isWatertightSliceBody = (body: SliceBody): boolean =>
    Boolean(
      body.mesh &&
        body.mesh.positions.length > 0 &&
        (body.volume === null || (Number.isFinite(body.volume) && body.volume > 0)) &&
        body.mesh.edges.every((e) => !e.boundary),
    );

  const pushRobustDifferenceNode = (
    parentNodeIdx: number,
    toolNodeIdx: number,
    toolId: string,
  ): number => {
    const baseDiffNode: ModelNode = {
      kind: 'difference',
      parent: { node: parentNodeIdx, side: 'solid' },
      tool: { node: toolNodeIdx, side: 'solid' },
    };
    const baseProbe = tryExtraNodeSlice(baseDiffNode);
    if (baseProbe.ok && isWatertightSliceBody(baseProbe.body)) {
      const diffIdx = pushNode(baseDiffNode);
      sliceCache.set(diffIdx, { ok: true, body: baseProbe.body });
      return diffIdx;
    }
    if (!baseProbe.ok && GRAZING_SUBTRACT_ERROR_RE.test(baseProbe.errorMessage)) {
      const parentSlice = evaluateTargetSlice(parentNodeIdx);
      if (parentSlice.ok) {
        for (const delta of GRAZING_MICRO_SHIFTS_MM) {
          const shiftedToolIdx = pushNode({
            kind: 'translate',
            parent: { node: toolNodeIdx, side: 'solid' },
            offset: [delta[0], delta[1], delta[2]],
          });
          const shiftedDiffNode: ModelNode = {
            kind: 'difference',
            parent: { node: parentNodeIdx, side: 'solid' },
            tool: { node: shiftedToolIdx, side: 'solid' },
          };
          const shiftedProbe = tryExtraNodeSlice(shiftedDiffNode);
          if (shiftedProbe.ok && isWatertightSliceBody(shiftedProbe.body)) {
            const diffIdx = pushNode(shiftedDiffNode);
            sliceCache.set(diffIdx, { ok: true, body: shiftedProbe.body });
            warnings.push(
              `Auto-shifted grazing subtract tool "${toolId}" by 0.025 mm to resolve tangent boundary contact`,
            );
            return diffIdx;
          }
          nodes.pop();
        }
      }
    }
    return pushNode(baseDiffNode);
  };

  const applyTransforms = (startIdx: number, rot: [number, number, number], at: [number, number, number]): number => {
    let cur = startIdx;
    const axes: readonly ['x' | 'y' | 'z', number][] = [['x', rot[0]], ['y', rot[1]], ['z', rot[2]]];
    for (const [axis, angle] of axes) {
      if (Math.abs(angle) > 1e-6) {
        cur = pushNode({ kind: 'rotate', parent: { node: cur, side: 'solid' }, axis, angle, pivot: [0, 0, 0] });
      }
    }
    if (Math.abs(at[0]) > 1e-6 || Math.abs(at[1]) > 1e-6 || Math.abs(at[2]) > 1e-6) {
      cur = pushNode({ kind: 'translate', parent: { node: cur, side: 'solid' }, offset: at });
    }
    return cur;
  };

  const resolveAppearance = (
    kv: Record<string, string>,
    scope: { defaultColor?: string; defaultMaterial?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => {
    const matName = parseIdent(kv.material);
    const mat = matName ? materialsMap.get(matName) : undefined;
    if (matName && !mat) {
      throw new Error(`Unknown material "${matName}"`);
    }
    const explicitColor = parseColor(kv.color);
    const resolvedMat = mat ?? scope.defaultMaterial;
    const color = explicitColor ?? resolvedMat?.base ?? scope.defaultColor;
    return { color, material: resolvedMat };
  };

  // Pass 1: Separate top-level declarations, `render:` block, `study <name>:` blocks, `part <name>:` blocks, `subassembly <name>:` blocks, `repeat` blocks, `mate`, and `place` statements.
  const rawLines = source.split(/\r?\n/);
  let currentPart: PartTemplate | null = null;
  let currentSubassembly: SubassemblyTemplate | null = null;
  let currentSubRepeat: { block: RepeatBlock; indent: number } | null = null;
  let currentTopRepeat: { block: RepeatBlock; indent: number } | null = null;
  let skipRejectedSubRepeatIndent: number | null = null;
  let currentStudy: StudyBlock | null = null;
  let inRenderBlock = false;
  let skipRejectedBlock = false;
  const allRepeatBlocks: RepeatBlock[] = [];

  const parsePlaceLine = (lineNo: number, text: string): PlaceStatement | null => {
    const m = text.match(/^place\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\b(.*)$/i);
    if (!m) return null;
    const [, partName, alias, rest] = m;
    const kv = parseKvArgs(rest);
    return {
      lineNo,
      partName,
      alias,
      atRaw: kv.at,
      rotRaw: kv.rot,
      color: parseColor(kv.color),
      materialName: parseIdent(kv.material),
    };
  };

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const uncommented = stripComment(rawLines[i]);
    const text = uncommented.trim();
    if (!text) continue;
    const indent = uncommented.length - uncommented.trimStart().length;

    if (skipRejectedBlock && indent > 0) continue;
    skipRejectedBlock = false;

    if (inRenderBlock && indent > 0) {
      renderLines.push({ lineNo, indent, text });
      continue;
    }
    inRenderBlock = false;

    if (currentStudy && indent > 0) {
      currentStudy.bodyLines.push({ lineNo, indent, text });
      continue;
    }
    currentStudy = null;

    if (currentPart && indent > 0) {
      currentPart.bodyLines.push({ lineNo, indent, text });
      continue;
    }
    currentPart = null;

    if (currentTopRepeat && indent > currentTopRepeat.indent) {
      const pl = parsePlaceLine(lineNo, text);
      if (pl) {
        currentTopRepeat.block.places.push(pl);
      } else {
        errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside repeat block (expected place ...)`);
      }
      continue;
    }
    currentTopRepeat = null;

    if (currentSubassembly && indent > 0) {
      if (skipRejectedSubRepeatIndent !== null && indent > skipRejectedSubRepeatIndent) {
        continue;
      }
      skipRejectedSubRepeatIndent = null;

      if (currentSubRepeat && indent > currentSubRepeat.indent) {
        const pl = parsePlaceLine(lineNo, text);
        if (pl) {
          currentSubRepeat.block.places.push(pl);
        } else {
          errors.push(
            `Line ${lineNo}: Unrecognized statement "${text}" inside repeat block in subassembly "${currentSubassembly.name}" (expected place ...)`,
          );
        }
        continue;
      }
      currentSubRepeat = null;

      if (/^repeat\b/i.test(text)) {
        try {
          const hdr = parseRepeatHeader(text, lineNo);
          const block: RepeatBlock = { ...hdr, places: [] };
          currentSubassembly.entries.push(block);
          allRepeatBlocks.push(block);
          currentSubRepeat = { block, indent };
        } catch (err) {
          errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          skipRejectedSubRepeatIndent = indent;
        }
        continue;
      }

      const subPl = parsePlaceLine(lineNo, text);
      if (subPl) {
        currentSubassembly.entries.push({ kind: 'place', ...subPl });
        continue;
      }
      if (/^mate\s+/i.test(text)) {
        currentSubassembly.mates.push({ lineNo, indent, text });
        continue;
      }
      errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside subassembly "${currentSubassembly.name}" (expected place, repeat, or mate)`);
      continue;
    }
    currentSubassembly = null;
    currentSubRepeat = null;
    skipRejectedSubRepeatIndent = null;

    if (/^render\s*:$/i.test(text)) {
      inRenderBlock = true;
      continue;
    }

    const studyMatch = text.match(/^study\s+([A-Za-z_][A-Za-z0-9_-]*)\s*:$/i);
    if (studyMatch) {
      currentStudy = { name: studyMatch[1], lineNo, bodyLines: [] };
      studyBlocks.push(currentStudy);
      continue;
    }

    if (/^mate\s+/i.test(text)) {
      rawMateLines.push({ lineNo, text });
      continue;
    }

    if (/^repeat\b/i.test(text)) {
      try {
        const hdr = parseRepeatHeader(text, lineNo);
        const block: RepeatBlock = { ...hdr, places: [] };
        placementEntries.push(block);
        allRepeatBlocks.push(block);
        currentTopRepeat = { block, indent };
      } catch (err) {
        errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
        skipRejectedBlock = true;
      }
      continue;
    }

    const subasmMatch = text.match(/^subassembly\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (subasmMatch) {
      const [, name, restRaw] = subasmMatch;
      if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
        const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
        errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
        skipRejectedBlock = true;
        continue;
      }
      const kv = parseKvArgs(restRaw.replace(/:$/, ''));
      currentSubassembly = {
        name,
        lineNo,
        color: parseColor(kv.color),
        materialName: parseIdent(kv.material),
        atRaw: kv.at,
        rotRaw: kv.rot,
        entries: [],
        mates: [],
      };
      subassemblyTemplates.set(name, currentSubassembly);
      subassemblyOrder.push(currentSubassembly);
      continue;
    }

    const partMatch = text.match(/^part\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (partMatch) {
      const [, name, restRaw] = partMatch;
      if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
        const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
        errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
        skipRejectedBlock = true;
        continue;
      }
      const kv = parseKvArgs(restRaw.replace(/:$/, ''));
      currentPart = {
        name,
        lineNo,
        color: parseColor(kv.color),
        materialName: parseIdent(kv.material),
        atRaw: kv.at,
        rotRaw: kv.rot,
        bodyLines: [],
      };
      partTemplates.set(name, currentPart);
      partOrder.push(currentPart);
      continue;
    }

    const topPl = parsePlaceLine(lineNo, text);
    if (topPl) {
      placementEntries.push({ kind: 'place', ...topPl });
      continue;
    }

    topLevelLines.push({ lineNo, indent, text });
  }

  for (const rb of allRepeatBlocks) {
    if (rb.places.length === 0) {
      errors.push(`Line ${rb.lineNo}: repeat block requires at least one indented place statement`);
    }
  }

  // Helper to emit geometry lines in a local scope (either top-level or inside a `part` / `place` instance).
  const emitGeometryLines = (
    lines: readonly SourceLine[],
    scope: {
      prefix?: string;
      isPartScope?: boolean;
      defaultColor?: string;
      defaultMaterial?: BarocadMaterialDef;
      instanceAt: [number, number, number];
      instanceRot: [number, number, number];
    },
  ) => {
    const env: Record<string, number> = scope.isPartScope ? { ...topEnv } : topEnv;
    const declaredVars: Set<string> = scope.isPartScope ? new Set(declaredTopVars) : declaredTopVars;
    const sketches = new Map<string, SketchRecord>();
    const localBodies = new Map<string, BodyRecord>();
    let activeSketch: {
      id: string;
      planeName: 'xy' | 'xz' | 'yz';
      origin: [number, number, number];
      rot: [number, number, number];
      tilt: number;
      plane: DocPlane;
      indent: number;
    } | null = null;

    for (const { lineNo, indent, text } of lines) {
      try {
        if (activeSketch && indent > activeSketch.indent) {
          const plane = activeSketch.plane;
          if (/^rect\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^rect\b/i, ''));
            const w = evaluateBarocadExpr(kv.w ?? kv.width ?? '', env);
            const h = evaluateBarocadExpr(kv.h ?? kv.height ?? '', env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
            if (w <= 0 || h <= 0) throw new Error('rect requires positive w and h');
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'rect', w, h, cx, cy },
              profileNode: { kind: 'sketch', profile: 'rectangle', min: [cx - w / 2, cy - h / 2], max: [cx + w / 2, cy + h / 2], plane },
            });
          } else if (/^circle\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^circle\b/i, ''));
            const r = kv.r ?? kv.radius ? evaluateBarocadExpr(kv.r ?? kv.radius, env) : kv.d ? evaluateBarocadExpr(kv.d, env) / 2 : NaN;
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
            if (!Number.isFinite(r) || r <= 0) throw new Error('circle requires positive r');
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'circle', r, cx, cy },
              profileNode: { kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r, plane },
            });
          } else if (/^slot\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^slot\b/i, ''));
            const w = evaluateBarocadExpr(kv.w ?? kv.width ?? '', env);
            const h = evaluateBarocadExpr(kv.h ?? kv.height ?? '', env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
            if (w <= 0 || h <= 0) throw new Error('slot requires positive w and h');
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'slot', w, h, cx, cy },
              profileNode: buildSlotSketchNode(w, h, cx, cy, plane),
            });
          } else if (/^ellipse\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^ellipse\b/i, ''));
            const rx = evaluateBarocadExpr(kv.rx ?? kv.a ?? '', env);
            const ry = evaluateBarocadExpr(kv.ry ?? kv.b ?? '', env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
            if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
              throw new Error('ellipse requires positive rx and ry');
            }
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'ellipse', rx, ry, cx, cy },
              profileNode: buildEllipseSketchNode(rx, ry, cx, cy, plane),
            });
          } else if (/^path\b/i.test(text)) {
            const parsedPath = parsePathSpec(text.replace(/^path\b\s*/i, ''), env, plane, activeSketch.rot);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode: { kind: 'sketch', profile: 'polygon', points: parsedPath.points2D, closed: false, plane },
              isPath: true,
              pathPoints3D: parsedPath.points3D,
              pathSmooth: parsedPath.smooth,
              ...(parsedPath.cornerR !== undefined ? { pathCornerR: parsedPath.cornerR } : {}),
            });
          } else if (/^polygon\b/i.test(text)) {
            const profileNode = buildPolygonSketchNode(text.replace(/^polygon\b\s*/i, ''), env, plane);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode,
            });
          } else if (/^spline\b/i.test(text)) {
            const built = buildSplineSketchSpec(text.replace(/^spline\b\s*/i, ''), env, plane);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode: built.profileNode,
              ...(!built.closed
                ? {
                    isPath: true,
                    pathPoints3D: built.openPoints3D,
                    pathSmooth: true,
                    splineSweepPath: built.openSweepPath,
                  }
                : {}),
            });
          } else {
            throw new Error(`Unknown sketch primitive "${text}"`);
          }
          continue;
        }
        activeSketch = null;

        if (/^param\b/i.test(text)) {
          const paramMatch = text.match(/^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
          if (!paramMatch) {
            throw new Error(`Invalid param syntax "${text}" (expected param <name> = <expr>)`);
          }
          if (scope.isPartScope) {
            throw new Error(`param "${paramMatch[1]}" must be declared at top-level (use let inside part blocks)`);
          }
          const [, name, rhsRaw] = paramMatch;
          if (name.toLowerCase() === 'pi') {
            throw new Error(`Cannot declare parameter "${name}" (PI is a reserved math constant)`);
          }
          if (declaredVars.has(name)) {
            throw new Error(`Duplicate parameter or let name "${name}"`);
          }
          const rangeMatch = rhsRaw.match(/\[\s*([+-]?[0-9.]+)\s*\.\.\s*([+-]?[0-9.]+)\s*\]\s*$/);
          const exprStr = (rangeMatch ? rhsRaw.slice(0, rangeMatch.index) : rhsRaw).trim();
          const value = evaluateBarocadExpr(exprStr, env);
          declaredVars.add(name);
          env[name] = value;
          paramEnv[name] = value;
          params.push({ name, value, expr: exprStr, ...(rangeMatch ? { min: Number(rangeMatch[1]), max: Number(rangeMatch[2]) } : {}) });
          continue;
        }

        if (/^let\b/i.test(text)) {
          const letMatch = text.match(/^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
          if (!letMatch) {
            throw new Error(`Invalid let syntax "${text}" (expected let <name> = <expr>)`);
          }
          const [, name, rhsRaw] = letMatch;
          if (name.toLowerCase() === 'pi') {
            throw new Error(`Cannot declare let "${name}" (PI is a reserved math constant)`);
          }
          if (declaredVars.has(name)) {
            throw new Error(`Duplicate let or parameter name "${name}"`);
          }
          const value = evaluateBarocadExpr(rhsRaw.trim(), env);
          declaredVars.add(name);
          env[name] = value;
          continue;
        }

        const matMatch = text.match(/^material\s+([A-Za-z_][A-Za-z0-9_-]*)\b(.*)$/i);
        if (matMatch) {
          const [, name, rest] = matMatch;
          const kv = parseKvArgs(rest);
          const base = parseColor(kv.base ?? kv.color);
          if (!base) throw new Error(`material "${name}" requires base="#hex"`);
          const metalnessRaw = kv.metalness ?? kv.metallic;
          const roughnessRaw = kv.roughness;
          const opacityRaw = kv.opacity;
          const clearcoatRaw = kv.clearcoat;
          const emissiveRaw = kv.emissive;
          let clearcoat: number | undefined;
          if (clearcoatRaw !== undefined) {
            const cc = evaluateBarocadExpr(clearcoatRaw, env);
            if (!Number.isFinite(cc) || cc < 0 || cc > 1) {
              throw new Error(`Invalid material clearcoat "${clearcoatRaw}" (expected 0..1)`);
            }
            clearcoat = cc;
          }
          let emissive: string | undefined;
          if (emissiveRaw !== undefined) {
            emissive = parseColor(emissiveRaw);
            if (!emissive) {
              throw new Error(`Invalid material emissive "${emissiveRaw}" (expected #hex)`);
            }
          }
          const mat: BarocadMaterialDef = {
            name,
            base,
            ...(metalnessRaw !== undefined ? { metalness: clamp(evaluateBarocadExpr(metalnessRaw, env), 0, 1) } : {}),
            ...(roughnessRaw !== undefined ? { roughness: clamp(evaluateBarocadExpr(roughnessRaw, env), 0.02, 1) } : {}),
            ...(opacityRaw !== undefined ? { opacity: clamp(evaluateBarocadExpr(opacityRaw, env), 0.05, 1) } : {}),
            ...(clearcoat !== undefined ? { clearcoat } : {}),
            ...(emissive !== undefined ? { emissive } : {}),
          };
          materialsMap.set(name, mat);
          const existingIdx = materialsList.findIndex((m) => m.name === name);
          if (existingIdx >= 0) materialsList[existingIdx] = mat;
          else materialsList.push(mat);
          continue;
        }

        const checkMatch = text.match(/^check\s+(.+?)\s*(<=|>=|==|!=|<|>)\s*(.+)$/i);
        if (checkMatch) {
          const [, lhsRaw, op, rhsRaw] = checkMatch;
          const lhs = evaluateBarocadExpr(lhsRaw, env);
          const rhs = evaluateBarocadExpr(rhsRaw, env);
          const passed = op === '<' ? lhs < rhs : op === '<=' ? lhs <= rhs : op === '>' ? lhs > rhs : op === '>=' ? lhs >= rhs : op === '==' ? Math.abs(lhs - rhs) < 1e-6 : Math.abs(lhs - rhs) >= 1e-6;
          checks.push({ expr: `${lhsRaw.trim()} ${op} ${rhsRaw.trim()}`, passed, lhs, rhs });
          continue;
        }

        const sketchMatch = text.match(/^sketch\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+(xy|xz|yz)\b(.*)$/i);
        if (sketchMatch) {
          const [, id, planeRaw, restRaw] = sketchMatch;
          const kv = parseKvArgs(restRaw.replace(/:$/, ''));
          const planeName = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
          const origin = parseVec3(kv.at, env, [0, 0, 0]);
          const rot = parseVec3(kv.rot, env, [0, 0, 0]);
          const tilt = kv.tilt !== undefined ? evaluateBarocadExpr(kv.tilt, env) : 0;
          if (!Number.isFinite(tilt)) throw new Error(`Invalid sketch tilt "${kv.tilt}"`);
          const plane = buildSketchPlane(planeName, origin, rot, tilt);
          activeSketch = { id, planeName, origin, rot, tilt, plane, indent };
          continue;
        }

        const extrudeMatch = text.match(/^extrude\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (extrudeMatch) {
          const [, id, sketchId, rest] = extrudeMatch;
          const sk = sketches.get(sketchId);
          if (!sk) throw new Error(`Unknown sketch "${sketchId}"`);
          if (sk.isPath) throw new Error(`Cannot extrude open path sketch "${sketchId}"`);
          const kv = parseKvArgs(rest);
          const depth = evaluateBarocadExpr(kv.depth ?? kv.h ?? kv.height ?? '', env);
          if (depth <= 0) throw new Error('extrude requires positive depth');
          const basePlane = sk.profileNode.plane ?? planeFor(sk.planeName, sk.origin);
          const plane: DocPlane = kv.symmetric === 'true'
            ? { ...basePlane, origin: [basePlane.origin[0] - basePlane.normal[0] * (depth / 2), basePlane.origin[1] - basePlane.normal[1] * (depth / 2), basePlane.origin[2] - basePlane.normal[2] * (depth / 2)] }
            : basePlane;
          const skIdx = pushNode({ ...sk.profileNode, plane });
          const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: depth });
          const finalIdx = applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const revolveMatch = text.match(/^revolve\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (revolveMatch) {
          const [, id, sketchId, rest] = revolveMatch;
          const sk = sketches.get(sketchId);
          if (!sk) throw new Error(`Unknown sketch "${sketchId}"`);
          if (sk.isPath) throw new Error(`Cannot revolve open path sketch "${sketchId}"`);
          const kv = parseKvArgs(rest);
          const axis: 'x' | 'y' = kv.axis?.toLowerCase() === 'x' ? 'x' : 'y';
          const angle = kv.angle ? evaluateBarocadExpr(kv.angle, env) : 360;
          const skIdx = pushNode(sk.profileNode);
          const revIdx = pushNode({ kind: 'revolve', sketch: skIdx, axis, angle });
          const finalIdx = applyTransforms(revIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
          continue;
        }

        const loftMatch = text.match(/^loft\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+\[([^\]]+)\](.*)$/i);
        if (loftMatch) {
          const [, id, listRaw, rest] = loftMatch;
          const sketchIds = listRaw
            .split(/[,\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (sketchIds.length < 2) throw new Error('loft requires at least 2 sketch IDs');
          const records = sketchIds.map((sid) => {
            const rec = sketches.get(sid);
            if (!rec) throw new Error(`Unknown sketch "${sid}" in loft`);
            if (rec.isPath) throw new Error(`Cannot loft open path sketch "${sid}"`);
            return rec;
          });
          const planeName = records[0].planeName;
          const baseRot = records[0].rot;
          const baseTilt = records[0].tilt;
          const isTilted =
            Math.abs(baseTilt) > 1e-6 ||
            Math.abs(baseRot[0]) > 1e-6 ||
            Math.abs(baseRot[1]) > 1e-6 ||
            Math.abs(baseRot[2]) > 1e-6;
          for (const rec of records) {
            if (rec.planeName !== planeName) {
              throw new Error(`loft sketches must share the same plane (${planeName})`);
            }
            if (
              Math.abs(rec.tilt - baseTilt) > 1e-5 ||
              Math.abs(rec.rot[0] - baseRot[0]) > 1e-5 ||
              Math.abs(rec.rot[1] - baseRot[1]) > 1e-5 ||
              Math.abs(rec.rot[2] - baseRot[2]) > 1e-5
            ) {
              throw new Error('loft sketches must share the same orientation (rot/tilt)');
            }
          }
          const kv = parseKvArgs(rest);
          const smooth = kv.smooth !== 'false';
          const sections: LoftSection[] = [];
          const analyticSections: (AnalyticSectionSpec & { readonly z: number })[] = [];
          let allAnalytic = !isTilted;
          const seenZ: number[] = [];
          const refPlane = records[0].plane;
          const refYAxis = cross3(refPlane.normal, refPlane.xAxis);
          for (const rec of records) {
            let dx = 0;
            let dy = 0;
            let zHeight = 0;
            if (isTilted) {
              dx = dot3(rec.origin, refPlane.xAxis);
              dy = dot3(rec.origin, refYAxis);
              zHeight = dot3(rec.origin, refPlane.normal);
            } else if (planeName === 'xy') {
              dx = rec.origin[0];
              dy = rec.origin[1];
              zHeight = rec.origin[2];
            } else if (planeName === 'xz') {
              dx = rec.origin[0];
              dy = rec.origin[2];
              zHeight = -rec.origin[1];
            } else {
              // yz plane: local (u, v) = (Y, Z), loft axis = X
              dx = rec.origin[1];
              dy = rec.origin[2];
              zHeight = rec.origin[0];
            }
            if (seenZ.some((prev) => Math.abs(prev - zHeight) < 1e-4)) {
              throw new Error('loft sections must be placed at distinct offsets along the loft axis');
            }
            seenZ.push(zHeight);
            const skIdx = pushNode(offsetSketchToXYPlane(rec.profileNode, dx, dy, true));
            sections.push({ sketch: skIdx, z: zHeight });
            if (allAnalytic && rec.analyticSpec) {
              analyticSections.push({
                ...rec.analyticSpec,
                cx: rec.analyticSpec.cx + dx,
                cy: rec.analyticSpec.cy + dy,
                z: zHeight,
              });
            } else {
              allAnalytic = false;
            }
          }
          const loftIdx = pushNode({ kind: 'loft', sections, ...(smooth ? { smooth: true } : {}) });
          let orientedIdx = loftIdx;
          if (planeName === 'xz') {
            orientedIdx = applyTransforms(loftIdx, [90, 0, 0], [0, 0, 0]);
          } else if (planeName === 'yz') {
            orientedIdx = applyTransforms(loftIdx, [90, 0, 90], [0, 0, 0]);
          }
          if (Math.abs(baseTilt) > 1e-6) {
            // Tilt rotates around the plane's local xAxis
            const tiltAxis: 'x' | 'y' = planeName === 'yz' ? 'y' : 'x';
            orientedIdx = pushNode({ kind: 'rotate', parent: { node: orientedIdx, side: 'solid' }, axis: tiltAxis, angle: baseTilt, pivot: [0, 0, 0] });
          }
          if (Math.abs(baseRot[0]) > 1e-6 || Math.abs(baseRot[1]) > 1e-6 || Math.abs(baseRot[2]) > 1e-6) {
            orientedIdx = applyTransforms(orientedIdx, baseRot, [0, 0, 0]);
          }
          const loftRot = parseVec3(kv.rot, env, [0, 0, 0]);
          const loftAt = parseVec3(kv.at, env, [0, 0, 0]);
          const finalIdx = applyTransforms(orientedIdx, loftRot, loftAt);
          const look = resolveAppearance(kv, scope);
          const loftMeta: LoftShellMeta | undefined = allAnalytic
            ? {
                planeName,
                smooth,
                sections: analyticSections,
                transforms: [{ rot: loftRot, at: loftAt }],
              }
            : undefined;
          localBodies.set(id, {
            nodeIdx: finalIdx,
            rootIdx: loftIdx,
            color: look.color,
            material: look.material,
            ...(loftMeta ? { loftMeta } : {}),
          });
          continue;
        }

        const sweepMatch = text.match(/^sweep\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (sweepMatch) {
          const [, id, rest] = sweepMatch;
          const kv = parseKvArgs(rest);
          const profileId = parseIdent(kv.profile);
          const pathId = parseIdent(kv.path);
          if (!profileId || !pathId) {
            throw new Error('sweep requires profile=<sketchId> and path=<pathSketchId>');
          }
          const profileSk = sketches.get(profileId);
          if (!profileSk) throw new Error(`Unknown profile sketch "${profileId}" in sweep`);
          if (profileSk.isPath) throw new Error(`sweep profile "${profileId}" must be a closed sketch, not an open path`);
          const pathSk = sketches.get(pathId);
          if (!pathSk) throw new Error(`Unknown path sketch "${pathId}" in sweep`);
          if (!pathSk.isPath || !pathSk.pathPoints3D || pathSk.pathPoints3D.length < 2) {
            throw new Error(`sweep path "${pathId}" must be a sketch containing a path [[x1,y1], ...]`);
          }
          let curvePath: SweepCurvePath;
          if (pathSk.splineSweepPath) {
            curvePath = pathSk.splineSweepPath;
          } else if (pathSk.pathCornerR !== undefined) {
            if (kv.smooth === 'true') {
              throw new Error('sweep cannot combine smooth=true with a corner_r path');
            }
            const profileR = computeProfileRadialExtent(profileSk);
            if (pathSk.pathCornerR <= profileR + 1e-3) {
              throw new Error(
                `corner_r (${pathSk.pathCornerR} mm) must exceed profile radius (${profileR.toFixed(2)} mm) to prevent elbow self-intersection`,
              );
            }
            curvePath = buildFilletedPolylineSweepCurvePath(pathSk.pathPoints3D, pathSk.pathCornerR);
          } else {
            const useSmoothPath = Boolean(pathSk.pathSmooth) || kv.smooth === 'true';
            curvePath = useSmoothPath
              ? buildSmoothSweepCurvePath(pathSk.pathPoints3D)
              : buildPolylineSweepCurvePath(pathSk.pathPoints3D);
          }
          const skIdx = pushNode(profileSk.profileNode);
          const sweepIdx = pushNode({
            kind: 'sweep-curve',
            sketch: skIdx,
            name: id,
            path: curvePath,
          });
          const finalIdx = applyTransforms(sweepIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
          continue;
        }

        const draftMatch = text.match(/^draft\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (draftMatch) {
          const [, targetId, rest] = draftMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in draft`);
          const kv = parseKvArgs(rest);
          const angle = evaluateBarocadExpr(kv.angle ?? '', env);
          if (!Number.isFinite(angle) || Math.abs(angle) <= 1e-6 || angle < -45 || angle > 45) {
            throw new Error('draft requires non-zero angle in [-45, 45] degrees');
          }
          const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
          if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
            throw new Error(`Invalid draft axis "${kv.axis}" (expected x | y | z)`);
          }
          const pullVec: readonly [number, number, number] = axisRaw === 'x'
            ? [1, 0, 0]
            : axisRaw === 'y'
              ? [0, 1, 0]
              : [0, 0, 1];
          const slice = evaluateTargetSlice(target.nodeIdx);
          if (!slice.ok) {
            throw new Error(`Could not evaluate "${targetId}" for draft face selection: ${slice.errorMessage}`);
          }
          const targetBody = slice.body;
          const sideFaces: string[] = [];
          for (const face of targetBody.mesh.faces) {
            if (!face.name || !face.normal) continue;
            if (face.kind !== 'plane') continue;
            if (Math.abs(dot3(face.normal, pullVec)) < 0.15) {
              if (!sideFaces.includes(face.name)) sideFaces.push(face.name);
            }
          }
          if (sideFaces.length === 0) {
            throw new Error(`Could not find side faces on "${targetId}" for draft along ${axisRaw}`);
          }
          const draftIdx = pushNode({
            kind: 'draft',
            parent: { node: target.nodeIdx, side: 'solid' },
            faces: sideFaces,
            angle,
            pull: axisRaw,
          });
          localBodies.set(targetId, { ...target, nodeIdx: draftIdx, loftMeta: undefined });
          continue;
        }

        const mirrorMatch = text.match(/^mirror\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(?:across|plane=)\s*(xy|xz|yz)\b(.*)$/i);
        if (mirrorMatch) {
          const [, id, targetId, planeRaw, rest] = mirrorMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in mirror`);
          const plane = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
          const kv = parseKvArgs(rest);
          const mirrorIdx = pushNode({
            kind: 'mirror',
            parent: { node: target.nodeIdx, side: 'solid' },
            plane,
            keep: true,
          });
          target.consumed = true;
          const finalIdx = applyTransforms(mirrorIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = kv.color || kv.material ? resolveAppearance(kv, scope) : { color: target.color, material: target.material };
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: target.rootIdx, color: look.color, material: look.material });
          continue;
        }

        const boxMatch = text.match(/^box\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (boxMatch) {
          const [, id, rest] = boxMatch;
          const kv = parseKvArgs(rest);
          const [w, d, h] = parseVec3(kv.size, env, [0, 0, 0]);
          if (w <= 0 || d <= 0 || h <= 0) throw new Error('box requires positive size=[w,d,h]');
          const skIdx = pushNode({ kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2], plane: { origin: [0, 0, -h / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
          const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: h });
          const finalIdx = applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const cylMatch = text.match(/^cylinder\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (cylMatch) {
          const [, id, rest] = cylMatch;
          const kv = parseKvArgs(rest);
          const r = kv.r ?? kv.radius ? evaluateBarocadExpr(kv.r ?? kv.radius, env) : kv.d ? evaluateBarocadExpr(kv.d, env) / 2 : NaN;
          const h = evaluateBarocadExpr(kv.h ?? kv.height ?? kv.depth ?? '', env);
          if (!Number.isFinite(r) || r <= 0 || h <= 0) throw new Error('cylinder requires positive r and h');
          const axis = (kv.axis?.toLowerCase() as 'x' | 'y' | 'z') || 'z';
          const origin: [number, number, number] = axis === 'x' ? [-h / 2, 0, 0] : axis === 'y' ? [0, -h / 2, 0] : [0, 0, -h / 2];
          const skIdx = pushNode({ kind: 'sketch', profile: 'circle', center: [0, 0], radius: r, plane: axisPlane(axis, origin) });
          const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: h });
          const finalIdx = applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const sphereMatch = text.match(/^sphere\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (sphereMatch) {
          const [, id, rest] = sphereMatch;
          const kv = parseKvArgs(rest);
          const r = evaluateBarocadExpr(kv.r ?? kv.radius ?? '', env);
          if (r <= 0) throw new Error('sphere requires positive r');
          const pts: [number, number][] = [[0, -r]];
          for (let s = 1; s < 20; s++) {
            const a = -Math.PI / 2 + (Math.PI * s) / 20;
            pts.push([Math.max(1e-3, r * Math.cos(a)), r * Math.sin(a)]);
          }
          pts.push([0, r]);
          const skIdx = pushNode({ kind: 'sketch', profile: 'polygon', points: pts, plane: revolvePlaneForAxis('z') });
          const revIdx = pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
          const finalIdx = applyTransforms(revIdx, [0, 0, 0], parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
          continue;
        }

        const coneMatch = text.match(/^cone\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (coneMatch) {
          const [, id, rest] = coneMatch;
          const kv = parseKvArgs(rest);
          const r1 = evaluateBarocadExpr(kv.r1 ?? kv.r ?? '', env);
          const r2 = kv.r2 ? evaluateBarocadExpr(kv.r2, env) : 0;
          const h = evaluateBarocadExpr(kv.h ?? kv.height ?? '', env);
          if (r1 <= 0 || r2 < 0 || h <= 0) throw new Error('cone requires positive r1, h and non-negative r2');
          const axis = (kv.axis?.toLowerCase() as 'x' | 'y' | 'z') || 'z';
          const pts: [number, number][] = r2 > 1e-4 ? [[0, -h / 2], [r1, -h / 2], [r2, h / 2], [0, h / 2]] : [[0, -h / 2], [r1, -h / 2], [0, h / 2]];
          const skIdx = pushNode({ kind: 'sketch', profile: 'polygon', points: pts, plane: revolvePlaneForAxis(axis) });
          const revIdx = pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
          const finalIdx = applyTransforms(revIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
          continue;
        }

        const torusMatch = text.match(/^torus\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (torusMatch) {
          const [, id, rest] = torusMatch;
          const kv = parseKvArgs(rest);
          const majorR = evaluateBarocadExpr(kv.R ?? kv.major ?? '', env);
          const minorR = evaluateBarocadExpr(kv.r ?? kv.minor ?? '', env);
          if (majorR <= 0 || minorR <= 0 || minorR >= majorR) throw new Error('torus requires 0 < r < R');
          const axis = (kv.axis?.toLowerCase() as 'x' | 'y' | 'z') || 'z';
          const skIdx = pushNode({ kind: 'sketch', profile: 'circle', center: [majorR, 0], radius: minorR, plane: revolvePlaneForAxis(axis) });
          const revIdx = pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
          const finalIdx = applyTransforms(revIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
          continue;
        }

        const gearMatch = text.match(/^gear\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (gearMatch) {
          const [, id, rest] = gearMatch;
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_GEAR_KEYS, 'gear');
          let internal = false;
          if (kv.internal !== undefined) {
            const iv = kv.internal.replace(/^["']|["']$/g, '').trim().toLowerCase();
            if (iv !== 'true' && iv !== 'false') {
              throw new Error(`Invalid gear internal="${kv.internal}" (expected true | false)`);
            }
            internal = iv === 'true';
          }
          const teethRaw = evaluateBarocadExpr(kv.teeth ?? kv.n ?? '', env);
          const teeth = Math.round(teethRaw);
          const minTeeth = internal ? 12 : 6;
          if (!Number.isFinite(teethRaw) || Math.abs(teethRaw - teeth) > 1e-6 || teeth < minTeeth || teeth > 200) {
            throw new Error(
              internal
                ? 'gear with internal=true requires integer teeth in [12, 200]'
                : 'gear requires integer teeth in [6, 200]',
            );
          }
          const mod = evaluateBarocadExpr(kv.module ?? kv.m ?? '', env);
          if (!Number.isFinite(mod) || mod < 0.05) {
            throw new Error('gear requires finite module >= 0.05 mm');
          }
          const h = evaluateBarocadExpr(kv.h ?? kv.thickness ?? kv.height ?? kv.depth ?? '', env);
          if (!Number.isFinite(h) || h <= 0) {
            throw new Error('gear requires positive finite h');
          }
          const pressureAngle = kv.pressure_angle !== undefined
            ? evaluateBarocadExpr(kv.pressure_angle, env)
            : 20;
          if (!Number.isFinite(pressureAngle) || pressureAngle < 5 || pressureAngle > 35) {
            throw new Error('gear pressure_angle must be in [5, 35] degrees');
          }
          const explicitPhase = kv.phase !== undefined;
          let rawPhaseDeg = 0;
          if (explicitPhase) {
            rawPhaseDeg = evaluateBarocadExpr(kv.phase, env);
            if (!Number.isFinite(rawPhaseDeg)) {
              throw new Error('gear phase must be a finite angle in degrees');
            }
          }
          const localPhaseDeg = normalizeAngle180(rawPhaseDeg);

          let bore = 0;
          let rim = 0;
          let skIdx: number;
          if (internal) {
            if (kv.bore !== undefined) {
              throw new Error('gear bore cannot be combined with internal=true (use rim=<mm> for outer housing wall)');
            }
            const minRim = Math.min(0.8, 0.8 * mod);
            rim = kv.rim !== undefined ? evaluateBarocadExpr(kv.rim, env) : Math.max(2.5, 2.5 * mod);
            if (!Number.isFinite(rim) || rim < minRim) {
              throw new Error(`gear rim (${rim} mm) must be >= ${minRim.toFixed(2)} mm`);
            }
            const { segments: holeSegments, rootOutR } = buildInternalInvoluteGearHoleSegments(
              teeth,
              mod,
              pressureAngle,
              localPhaseDeg,
            );
            const outerHousingR = rootOutR + rim;
            skIdx = pushNode({
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: outerHousingR,
              holes: [holeSegments],
              plane: { origin: [0, 0, -h / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
            });
          } else {
            if (kv.rim !== undefined) {
              throw new Error('gear rim is only valid when internal=true');
            }
            const { segments, rootR } = buildInvoluteGearLoopSegments(teeth, mod, pressureAngle, localPhaseDeg);
            if (kv.bore !== undefined) {
              bore = evaluateBarocadExpr(kv.bore, env);
              if (!Number.isFinite(bore) || bore < 0) {
                throw new Error('gear bore must be a non-negative finite diameter');
              }
              const minRimMargin = Math.min(0.8, 0.8 * mod);
              const maxBore = 2 * rootR - minRimMargin;
              if (bore > 0 && bore >= maxBore) {
                throw new Error(
                  `gear bore (${bore} mm) must be strictly less than 2 * Rf - ${minRimMargin.toFixed(2)} (${maxBore.toFixed(2)} mm)`,
                );
              }
            }
            skIdx = pushNode({
              kind: 'sketch',
              profile: 'loop',
              segments,
              ...(bore > 0
                ? { holes: [[{ kind: 'arc', start: [bore / 2, 0], center: [0, 0], direction: 'ccw' }]] }
                : {}),
              plane: { origin: [0, 0, -h / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
            });
          }
          const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: h });
          pendingGearsByExtrudeIdx.set(extIdx, {
            localGearId: id,
            partPrefix: scope.prefix,
            sketchIdx: skIdx,
            extrudeIdx: extIdx,
            teeth,
            module: mod,
            height: h,
            bore,
            internal,
            rim,
            pressureAngle,
            explicitPhase,
            localPhaseDeg,
          });
          const finalIdx = applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const rackMatch = text.match(/^rack\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (rackMatch) {
          const [, id, rest] = rackMatch;
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_RACK_KEYS, 'rack');
          const teethRaw = evaluateBarocadExpr(kv.teeth ?? kv.n ?? '', env);
          const teeth = Math.round(teethRaw);
          if (!Number.isFinite(teethRaw) || Math.abs(teethRaw - teeth) > 1e-6 || teeth < 4 || teeth > 200) {
            throw new Error('rack requires integer teeth in [4, 200]');
          }
          const mod = evaluateBarocadExpr(kv.module ?? kv.m ?? '', env);
          if (!Number.isFinite(mod) || mod < 0.05) {
            throw new Error('rack requires finite module >= 0.05 mm');
          }
          const h = evaluateBarocadExpr(kv.h ?? kv.thickness ?? kv.height ?? kv.depth ?? '', env);
          if (!Number.isFinite(h) || h <= 0) {
            throw new Error('rack requires positive finite h');
          }
          const minBaseH = 0.5 * mod;
          const baseH = kv.base_h !== undefined ? evaluateBarocadExpr(kv.base_h, env) : Math.max(2.0, 2.0 * mod);
          if (!Number.isFinite(baseH) || baseH < minBaseH) {
            throw new Error(`rack base_h (${baseH} mm) must be >= 0.5 * module (${minBaseH.toFixed(2)} mm)`);
          }
          const pressureAngle = kv.pressure_angle !== undefined
            ? evaluateBarocadExpr(kv.pressure_angle, env)
            : 20;
          if (!Number.isFinite(pressureAngle) || pressureAngle < 5 || pressureAngle > 35) {
            throw new Error('rack pressure_angle must be in [5, 35] degrees');
          }
          const explicitPhase = kv.phase !== undefined;
          let rawPhaseMm = 0;
          if (explicitPhase) {
            rawPhaseMm = evaluateBarocadExpr(kv.phase, env);
            if (!Number.isFinite(rawPhaseMm)) {
              throw new Error('rack phase must be a finite linear shift in mm');
            }
          }
          const pitchMm = Math.PI * mod;
          const localPhaseMm = normalizeHalfPitchMm(rawPhaseMm, pitchMm);
          const points = buildInvoluteRackPolygonPoints(teeth, mod, baseH, pressureAngle, localPhaseMm);
          const skIdx = pushNode({
            kind: 'sketch',
            profile: 'polygon',
            points,
            plane: { origin: [0, 0, -h / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          });
          const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: h });
          pendingRacksByExtrudeIdx.set(extIdx, {
            localRackId: id,
            partPrefix: scope.prefix,
            sketchIdx: skIdx,
            extrudeIdx: extIdx,
            teeth,
            module: mod,
            height: h,
            baseH,
            pressureAngle,
            explicitPhase,
            localPhaseMm,
          });
          const finalIdx = applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const strutMatch = text.match(/^strut\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (strutMatch) {
          const [, id, rest] = strutMatch;
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_STRUT_KEYS, 'strut');
          if (!kv.from || !kv.to) {
            throw new Error('strut requires from=[x1,y1,z1] and to=[x2,y2,z2]');
          }
          const fromPt = parseVec3(kv.from, env, [0, 0, 0]);
          const toPt = parseVec3(kv.to, env, [0, 0, 0]);
          if (
            !Number.isFinite(fromPt[0]) || !Number.isFinite(fromPt[1]) || !Number.isFinite(fromPt[2]) ||
            !Number.isFinite(toPt[0]) || !Number.isFinite(toPt[1]) || !Number.isFinite(toPt[2])
          ) {
            throw new Error('strut from and to coordinates must be finite');
          }
          const dx = toPt[0] - fromPt[0];
          const dy = toPt[1] - fromPt[1];
          const dz = toPt[2] - fromPt[2];
          const length = Math.hypot(dx, dy, dz);
          if (!Number.isFinite(length) || length < 1e-3) {
            throw new Error(`strut length |to - from| must be >= 0.001 mm, got ${length}`);
          }
          const hasR = kv.r !== undefined || kv.radius !== undefined;
          const hasSize = kv.size !== undefined;
          if ((hasR && hasSize) || (!hasR && !hasSize)) {
            throw new Error('strut requires either r=<outerR> or size=[w,h] (not both)');
          }
          const wallRaw = kv.wall ?? kv.t ?? kv.thickness;
          let wall: number | undefined;
          if (wallRaw !== undefined) {
            wall = evaluateBarocadExpr(wallRaw, env);
            if (!Number.isFinite(wall) || wall <= 0) {
              throw new Error('strut wall must be a positive finite thickness');
            }
          }
          const u: [number, number, number] = [dx / length, dy / length, dz / length];
          const xAxis = buildStrutXAxis(u);
          const strutPlane: DocPlane = { origin: fromPt, normal: u, xAxis };
          let skIdx: number;
          if (hasR) {
            const outerR = evaluateBarocadExpr(kv.r ?? kv.radius ?? '', env);
            if (!Number.isFinite(outerR) || outerR <= 0) {
              throw new Error('strut requires positive finite outer radius r');
            }
            if (wall !== undefined && wall >= outerR - 0.1) {
              throw new Error(
                `strut wall (${wall} mm) must satisfy 0 < wall < r - 0.1 (${(outerR - 0.1).toFixed(2)} mm)`,
              );
            }
            skIdx = pushNode({
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: outerR,
              ...(wall !== undefined
                ? { holes: [[{ kind: 'arc', start: [outerR - wall, 0], center: [0, 0], direction: 'ccw' }]] }
                : {}),
              plane: strutPlane,
            });
          } else {
            const [w, h] = parseVec2(kv.size!, env);
            if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
              throw new Error('strut size=[w,h] requires positive finite w and h');
            }
            const maxWall = 0.5 * Math.min(w, h) - 0.1;
            if (wall !== undefined && wall >= maxWall) {
              throw new Error(
                `strut wall (${wall} mm) must satisfy 0 < wall < 0.5 * min(w, h) - 0.1 (${maxWall.toFixed(2)} mm)`,
              );
            }
            const hw = w / 2;
            const hh = h / 2;
            skIdx = pushNode({
              kind: 'sketch',
              profile: 'rectangle',
              min: [-hw, -hh],
              max: [hw, hh],
              ...(wall !== undefined
                ? {
                    holes: [[
                      { kind: 'line', start: [-(hw - wall), -(hh - wall)] },
                      { kind: 'line', start: [hw - wall, -(hh - wall)] },
                      { kind: 'line', start: [hw - wall, hh - wall] },
                      { kind: 'line', start: [-(hw - wall), hh - wall] },
                    ]],
                  }
                : {}),
              plane: strutPlane,
            });
          }
          const extIdx = pushNode({
            kind: 'extrude',
            sketch: skIdx,
            height: length,
            made: { command: 'strut', values: {} },
          });
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: extIdx, rootIdx: extIdx, color: look.color, material: look.material });
          continue;
        }

        const pipeMatch = text.match(/^pipe\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (pipeMatch) {
          const [, id, rest] = pipeMatch;
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_PIPE_KEYS, 'pipe');
          const outerR = evaluateBarocadExpr(kv.r ?? kv.radius ?? '', env);
          if (!Number.isFinite(outerR) || outerR <= 0) {
            throw new Error('pipe requires positive finite outer radius r');
          }
          const pipeWallRaw = kv.wall ?? kv.t ?? kv.thickness;
          let wall: number | undefined;
          if (pipeWallRaw !== undefined) {
            wall = evaluateBarocadExpr(pipeWallRaw, env);
            if (!Number.isFinite(wall) || wall <= 0 || wall >= outerR - 0.1) {
              throw new Error(
                `pipe wall (${wall} mm) must satisfy 0 < wall < r - 0.1 (${(outerR - 0.1).toFixed(2)} mm)`,
              );
            }
          }
          let smooth = false;
          if (kv.smooth !== undefined) {
            const sVal = kv.smooth.replace(/^["']|["']$/g, '').trim().toLowerCase();
            if (sVal !== 'true' && sVal !== 'false') {
              throw new Error(`Invalid pipe smooth="${kv.smooth}" (expected true | false)`);
            }
            smooth = sVal === 'true';
          }
          let cornerR: number | undefined;
          if (kv.corner_r !== undefined) {
            cornerR = evaluateBarocadExpr(kv.corner_r, env);
            if (!Number.isFinite(cornerR) || cornerR <= 0) {
              throw new Error(`pipe corner_r must be a positive finite number, got "${kv.corner_r}"`);
            }
            if (smooth) {
              throw new Error('pipe cannot combine smooth=true with corner_r');
            }
            if (cornerR <= outerR + 1e-3) {
              throw new Error(
                `pipe corner_r (${cornerR} mm) must exceed outer radius r (${outerR} mm) to prevent elbow self-intersection`,
              );
            }
          }
          const points3D = parsePipePathPoints3D(kv.path, env, cornerR !== undefined);
          const curvePath: SweepCurvePath = cornerR !== undefined
            ? buildFilletedPolylineSweepCurvePath(points3D, cornerR)
            : smooth
              ? buildSmoothSweepCurvePath(points3D)
              : buildPolylineSweepCurvePath(points3D);
          const innerR = wall !== undefined ? outerR - wall : undefined;
          const skIdx = pushNode({
            kind: 'sketch',
            profile: 'circle',
            center: [0, 0],
            radius: outerR,
            ...(innerR !== undefined
              ? { holes: [[{ kind: 'arc', start: [innerR, 0], center: [0, 0], direction: 'ccw' }]] }
              : {}),
            plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          });
          const sweepIdx = pushNode({
            kind: 'sweep-curve',
            sketch: skIdx,
            name: id,
            path: curvePath,
          });
          const finalIdx = applyTransforms(sweepIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
          continue;
        }

        const domeMatch = text.match(/^dome\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (domeMatch) {
          const [, id, rest] = domeMatch;
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_DOME_KEYS, 'dome');
          const r = evaluateBarocadExpr(kv.r ?? kv.radius ?? '', env);
          if (!Number.isFinite(r) || r <= 0) {
            throw new Error('dome requires positive finite radius r');
          }
          const wallRaw = kv.wall ?? kv.t ?? kv.thickness;
          let wall: number | undefined;
          if (wallRaw !== undefined) {
            wall = evaluateBarocadExpr(wallRaw, env);
            if (!Number.isFinite(wall) || wall <= 0 || wall >= r - 0.2) {
              throw new Error(
                `dome wall (${wall} mm) must satisfy 0 < wall < r - 0.2 (${(r - 0.2).toFixed(2)} mm)`,
              );
            }
          }
          const angle = kv.angle !== undefined ? evaluateBarocadExpr(kv.angle, env) : 360;
          if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
            throw new Error('dome angle must be in (0, 360] degrees');
          }
          const domePlane = revolvePlaneForAxis('z');
          const segments: LoopSegment[] = wall !== undefined
            ? [
                { kind: 'line', start: [r - wall, 0] },
                { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
                { kind: 'line', start: [0, r] },
                { kind: 'arc', start: [0, r - wall], center: [0, 0], direction: 'cw' },
              ]
            : [
                { kind: 'line', start: [0, 0] },
                { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
                { kind: 'line', start: [0, r] },
              ];
          const skIdx = pushNode({
            kind: 'sketch',
            profile: 'loop',
            segments,
            plane: domePlane,
          });
          const revIdx = pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle });
          const finalIdx = applyTransforms(revIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
          continue;
        }

        const helixMatch = text.match(/^helix\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (helixMatch) {
          const [, id, rest] = helixMatch;
          const kv = parseKvArgs(rest);
          const majorR = evaluateBarocadExpr(kv.r ?? kv.R ?? kv.radius ?? '', env);
          const pitch = evaluateBarocadExpr(kv.pitch ?? kv.p ?? '', env);
          const turns = evaluateBarocadExpr(kv.turns ?? kv.n ?? '', env);
          const wireR = evaluateBarocadExpr(kv.wire ?? kv.wire_r ?? '', env);
          if (
            !Number.isFinite(majorR) ||
            !Number.isFinite(pitch) ||
            !Number.isFinite(turns) ||
            !Number.isFinite(wireR)
          ) {
            throw new Error('helix requires finite r, pitch, turns, and wire');
          }
          if (wireR <= 0) throw new Error('helix requires positive wire radius');
          if (turns <= 0) throw new Error('helix requires positive turns');
          if (turns > 50) throw new Error('helix turns must not exceed 50');
          if (majorR <= wireR) {
            throw new Error(`helix major radius r (${majorR}) must be strictly greater than wire radius (${wireR})`);
          }
          if (pitch <= wireR * 2 * 1.02) {
            throw new Error(
              `helix pitch (${pitch}) must exceed 2.04 * wire (${(wireR * 2.04).toFixed(3)}) to prevent adjacent coil self-intersection`,
            );
          }
          let left = false;
          if (kv.left !== undefined) {
            const lVal = kv.left.replace(/^["']|["']$/g, '').trim().toLowerCase();
            if (lVal !== 'true' && lVal !== 'false') {
              throw new Error(`Invalid helix left="${kv.left}" (expected true | false)`);
            }
            left = lVal === 'true';
          }
          const helixPath = buildHelixSweepCurvePath(majorR, pitch, turns, left, 6);
          const skIdx = pushNode({
            kind: 'sketch',
            profile: 'circle',
            center: [0, 0],
            radius: wireR,
            plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          });
          const sweepIdx = pushNode({
            kind: 'sweep-curve',
            sketch: skIdx,
            name: id,
            path: helixPath,
          });
          const finalIdx = applyTransforms(sweepIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
          const look = resolveAppearance(kv, scope);
          localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
          continue;
        }

        const threadMatch = text.match(/^thread\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (threadMatch) {
          const [, targetId, rest] = threadMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in thread`);
          const kv = parseKvArgs(rest);
          const d = evaluateBarocadExpr(kv.d ?? kv.diameter ?? '', env);
          const pitch = evaluateBarocadExpr(kv.pitch ?? kv.p ?? '', env);
          const length = evaluateBarocadExpr(kv.length ?? kv.len ?? kv.l ?? '', env);
          if (!Number.isFinite(d) || !Number.isFinite(pitch) || !Number.isFinite(length)) {
            throw new Error('thread requires finite d, pitch, and length');
          }
          if (d <= 0 || pitch <= 0 || length <= 0) {
            throw new Error('thread requires positive d, pitch, and length');
          }
          if (pitch >= d * 0.5) {
            throw new Error(`thread pitch (${pitch}) must be strictly less than d * 0.5 (${d * 0.5})`);
          }
          if (length < pitch) {
            throw new Error(`thread length (${length}) must be at least one full pitch (${pitch})`);
          }
          const turns = length / pitch;
          if (turns > 40) {
            throw new Error('thread length / pitch must not exceed 40 turns');
          }
          let internal = false;
          if (kv.internal !== undefined) {
            const iv = kv.internal.replace(/^["']|["']$/g, '').trim().toLowerCase();
            if (iv !== 'true' && iv !== 'false') {
              throw new Error(`Invalid thread internal="${kv.internal}" (expected true | false)`);
            }
            internal = iv === 'true';
          }
          const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
          if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
            throw new Error(`Invalid thread axis "${kv.axis}" (expected x | y | z)`);
          }
          const slice = evaluateTargetSlice(target.nodeIdx);
          if (!slice.ok) {
            throw new Error(`Could not evaluate "${targetId}" for thread placement: ${slice.errorMessage}`);
          }
          const b = slice.body.mesh.bounds;
          const at: [number, number, number] = kv.at !== undefined
            ? parseVec3(kv.at, env, [0, 0, 0])
            : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
          const halfX = axisRaw === 'x' ? length / 2 : d / 2;
          const halfY = axisRaw === 'y' ? length / 2 : d / 2;
          const halfZ = axisRaw === 'z' ? length / 2 : d / 2;
          const overlapsTarget =
            at[0] + halfX > b.min[0] + 1e-6 &&
            at[0] - halfX < b.max[0] - 1e-6 &&
            at[1] + halfY > b.min[1] + 1e-6 &&
            at[1] - halfY < b.max[1] - 1e-6 &&
            at[2] + halfZ > b.min[2] + 1e-6 &&
            at[2] - halfZ < b.max[2] - 1e-6;
          if (!overlapsTarget) {
            throw new Error(`thread on "${targetId}" does not intersect target body bounds`);
          }
          const axisRot: [number, number, number] =
            axisRaw === 'x' ? [0, 90, 0] : axisRaw === 'y' ? [-90, 0, 0] : [0, 0, 0];

          let nextIdx: number;
          if (internal) {
            const threadNodeIdx = pushNode({
              kind: 'thread',
              diameter: d,
              pitch,
              center: [0, 0],
              seat: length / 2,
              length,
              form: 'helical',
            });
            const orientedThreadIdx = applyTransforms(threadNodeIdx, axisRot, at);
            nextIdx = pushNode({
              kind: 'difference',
              parent: { node: target.nodeIdx, side: 'solid' },
              tool: { node: orientedThreadIdx, side: 'solid' },
            });
          } else {
            const majorR = d / 2;
            const wireR = Math.min(pitch * 0.28, majorR * 0.45);
            const ridgePath = buildHelixSweepCurvePath(majorR, pitch, turns, false, 4);
            const skIdx = pushNode({
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: wireR,
              plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
            });
            const ridgeIdx = pushNode({
              kind: 'sweep-curve',
              sketch: skIdx,
              name: `${targetId}_thread`,
              path: ridgePath,
            });
            const orientedRidgeIdx = applyTransforms(ridgeIdx, axisRot, at);
            nextIdx = pushNode({
              kind: 'union',
              left: { node: target.nodeIdx, side: 'solid' },
              right: { node: orientedRidgeIdx, side: 'solid' },
            });
          }
          localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
          continue;
        }

        const textOpMatch = text.match(/^(emboss|engrave)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (textOpMatch) {
          const [, opRaw, targetId, rest] = textOpMatch;
          const op = opRaw.toLowerCase() as 'emboss' | 'engrave';
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in ${op}`);
          const kv = parseKvArgs(rest);
          const label = parseQuotedString(kv.text);
          if (!label || label.trim().length === 0) {
            throw new Error(`${op} requires non-empty text="..."`);
          }
          const depth = evaluateBarocadExpr(kv.depth ?? kv.d ?? '', env);
          if (!Number.isFinite(depth) || depth <= 0) {
            throw new Error(`${op} requires positive finite depth`);
          }
          const size = kv.size !== undefined ? evaluateBarocadExpr(kv.size, env) : 6;
          if (!Number.isFinite(size) || size <= 0) {
            throw new Error(`${op} requires positive finite size`);
          }
          const faceRaw = (kv.face ? kv.face.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'top') as BarocadFaceDirection;
          if (!VALID_FACE_DIRECTIONS.has(faceRaw)) {
            throw new Error(`Invalid ${op} face "${kv.face}" (expected top | bottom | front | back | left | right)`);
          }
          const offset2D: [number, number] = kv.at !== undefined ? parseVec2(kv.at, env) : [0, 0];
          const strokes = layoutVectorTextStrokes(label, size, offset2D);
          if (strokes.length === 0) {
            throw new Error(`${op} text "${label}" produced no drawable strokes`);
          }
          const slice = evaluateTargetSlice(target.nodeIdx);
          if (!slice.ok) {
            throw new Error(`Could not evaluate "${targetId}" for ${op} face placement: ${slice.errorMessage}`);
          }
          const bounds = slice.body.mesh.bounds;
          const normalAxisIdx: 0 | 1 | 2 =
            faceRaw === 'front' || faceRaw === 'back' ? 0 : faceRaw === 'left' || faceRaw === 'right' ? 1 : 2;
          const faceSpan = Math.max(1e-6, bounds.max[normalAxisIdx] - bounds.min[normalAxisIdx]);
          const baseMargin = Math.min(0.2, Math.max(0.05, depth * 0.5));
          const margin = op === 'emboss' ? Math.min(baseMargin, faceSpan * 0.45) : baseMargin;
          const plane = op === 'emboss'
            ? buildFacePlane(bounds, faceRaw, -margin)
            : buildFacePlane(bounds, faceRaw, -depth);
          const extHeight = depth + margin;

          let curIdx = target.nodeIdx;
          for (const stroke of strokes) {
            const skNode: Extract<ModelNode, { kind: 'sketch' }> =
              stroke.kind === 'rect'
                ? {
                    kind: 'sketch',
                    profile: 'rectangle',
                    min: [stroke.min[0], stroke.min[1]],
                    max: [stroke.max[0], stroke.max[1]],
                    plane,
                  }
                : {
                    kind: 'sketch',
                    profile: 'polygon',
                    points: stroke.points.map((p) => [p[0], p[1]] as [number, number]),
                    plane,
                  };
            const skIdx = pushNode(skNode);
            const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: extHeight });
            curIdx = op === 'emboss'
              ? pushNode({ kind: 'union', left: { node: curIdx, side: 'solid' }, right: { node: extIdx, side: 'solid' } })
              : pushNode({ kind: 'difference', parent: { node: curIdx, side: 'solid' }, tool: { node: extIdx, side: 'solid' } });
          }
          localBodies.set(targetId, { ...target, nodeIdx: curIdx, loftMeta: undefined });
          continue;
        }

        const boolMatch = text.match(/^(union|subtract|intersect)\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/i);
        if (boolMatch) {
          const [, opRaw, aId, bId, asId] = boolMatch;
          const a = localBodies.get(aId);
          const b = localBodies.get(bId);
          if (!a) throw new Error(`Unknown body "${aId}"`);
          if (!b) throw new Error(`Unknown body "${bId}"`);
          const op = opRaw.toLowerCase();
          const nodeIdx = op === 'subtract'
            ? pushRobustDifferenceNode(a.nodeIdx, b.nodeIdx, bId)
            : pushNode({ kind: op === 'union' ? 'union' : 'intersect', left: { node: a.nodeIdx, side: 'solid' }, right: { node: b.nodeIdx, side: 'solid' } });
          b.consumed = true;
          if (asId && asId !== aId) a.consumed = true;
          localBodies.set(asId ?? aId, { nodeIdx, rootIdx: a.rootIdx, color: a.color, material: a.material });
          continue;
        }

        const shellMatch = text.match(/^shell\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (shellMatch) {
          const [, targetId, rest] = shellMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in shell`);
          const kv = parseKvArgs(rest);
          assertAllowedKvKeys(kv, VALID_SHELL_KEYS, 'shell');
          const thickness = evaluateBarocadExpr(kv.t ?? kv.thickness ?? '', env);
          if (!Number.isFinite(thickness) || thickness <= 0) throw new Error('shell requires positive t');
          const openTokens = parseShellOpenTokens(kv.open);

          // Fast watertight shell path for unrotated XY analytic smooth/linear NURBS lofts (circle/ellipse/rect/slot):
          // compiles directly to an exact offset inner loft + boolean subtract (~47x faster & 100% watertight).
          // Closed hollow cavities (openTokens.length === 0) and non-XY / X/Y-rotated lofts use the native B-Rep shell path.
          const canUseLoftShellFastPath =
            openTokens.length > 0 &&
            target.loftMeta !== undefined &&
            target.loftMeta.planeName === 'xy' &&
            target.loftMeta.transforms.every((tr) => Math.abs(tr.rot[0]) <= 1e-6 && Math.abs(tr.rot[1]) <= 1e-6) &&
            openTokens.every((tok) => tok === 'top' || tok === 'bottom');
          if (canUseLoftShellFastPath && target.loftMeta) {
            const lm = target.loftMeta;
            const sorted = [...lm.sections].sort((a, b) => a.z - b.z);
            const openTop = openTokens.includes('top');
            const openBottom = openTokens.includes('bottom');
            const innerBottomZ = openBottom ? sorted[0].z - 0.5 : sorted[0].z + thickness;
            const innerTopZ = openTop ? sorted[sorted.length - 1].z + 0.5 : sorted[sorted.length - 1].z - thickness;
            if (!(innerTopZ - innerBottomZ > 0.5)) {
              throw new Error(`shell thickness ${thickness} mm exceeds loft height`);
            }
            const innerLoftSections: LoftSection[] = [];
            for (let si = 0; si < sorted.length; si++) {
              const sec = sorted[si];
              let z = sec.z;
              if (si === 0) {
                z = innerBottomZ;
              } else if (si === sorted.length - 1) {
                z = innerTopZ;
              } else {
                const minAllowed = innerBottomZ + 0.25 * si;
                const maxAllowed = innerTopZ - 0.25 * (sorted.length - 1 - si);
                z = clamp(z, minAllowed, maxAllowed);
              }
              const skNode = buildOffsetAnalyticSectionSketch(sec, thickness);
              const skIdx = pushNode(skNode);
              innerLoftSections.push({ sketch: skIdx, z });
            }
            const innerLoftIdx = pushNode({
              kind: 'loft',
              sections: innerLoftSections,
              ...(lm.smooth ? { smooth: true } : {}),
            });
            let innerOrientedIdx = innerLoftIdx;
            if (lm.planeName === 'xz') {
              innerOrientedIdx = applyTransforms(innerLoftIdx, [90, 0, 0], [0, 0, 0]);
            } else if (lm.planeName === 'yz') {
              innerOrientedIdx = applyTransforms(innerLoftIdx, [90, 0, 90], [0, 0, 0]);
            }
            let innerFinalIdx = innerOrientedIdx;
            for (const tr of lm.transforms) {
              innerFinalIdx = applyTransforms(innerFinalIdx, tr.rot, tr.at);
            }
            const diffIdx = pushNode({
              kind: 'difference',
              parent: { node: target.nodeIdx, side: 'solid' },
              tool: { node: innerFinalIdx, side: 'solid' },
            });
            localBodies.set(targetId, { ...target, nodeIdx: diffIdx, loftMeta: undefined });
            continue;
          }

          const openFaces: string[] = [];
          if (openTokens.length > 0) {
            const slice = evaluateTargetSlice(target.nodeIdx);
            if (!slice.ok) {
              throw new Error(`Could not evaluate "${targetId}" for shell face selection: ${slice.errorMessage}`);
            }
            const targetBody = slice.body;
            const distinctBodyFaceNames = new Set<string>();
            for (const face of targetBody.mesh.faces) {
              if (face.name) distinctBodyFaceNames.add(face.name);
            }
            for (const tok of openTokens) {
              const dir = SHELL_OPEN_DIRS[tok];
              let bestFaceName: string | undefined;
              let bestProj = -Infinity;
              for (const face of targetBody.mesh.faces) {
                if (!face.name || !face.normal || !face.centroid) continue;
                if (dot3(face.normal, dir) > 0.85) {
                  const proj = dot3(face.centroid, dir);
                  if (proj > bestProj) {
                    bestProj = proj;
                    bestFaceName = face.name;
                  }
                }
              }
              if (!bestFaceName) {
                let bestFallScore = -Infinity;
                for (const face of targetBody.mesh.faces) {
                  if (!face.name || !face.normal || !face.centroid) continue;
                  const nd = dot3(face.normal, dir);
                  if (nd > 0.55) {
                    const score = nd * 1e4 + dot3(face.centroid, dir);
                    if (score > bestFallScore) {
                      bestFallScore = score;
                      bestFaceName = face.name;
                    }
                  }
                }
              }
              if (!bestFaceName) {
                throw new Error(`Could not find "${tok}" face on "${targetId}" for shell`);
              }
              if (openFaces.includes(bestFaceName)) {
                throw new Error(
                  `shell open face "${tok}" resolved to already-selected face "${bestFaceName}" on "${targetId}"`,
                );
              }
              openFaces.push(bestFaceName);
            }
            if (distinctBodyFaceNames.size > 0 && openFaces.length >= distinctBodyFaceNames.size) {
              throw new Error(
                `shell cannot open all ${distinctBodyFaceNames.size} faces of "${targetId}"`,
              );
            }
          }
          const shellIdx = pushNode({
            kind: 'shell',
            parent: { node: target.nodeIdx, side: 'solid' },
            thickness,
            open: openFaces,
          });
          localBodies.set(targetId, { ...target, nodeIdx: shellIdx, loftMeta: undefined });
          continue;
        }

        const holeMatch = text.match(/^hole\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (holeMatch) {
          const [, targetId, rest] = holeMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in hole`);
          const kv = parseKvArgs(rest);
          const d = kv.d ?? kv.diameter
            ? evaluateBarocadExpr(kv.d ?? kv.diameter, env)
            : kv.r ?? kv.radius
              ? evaluateBarocadExpr(kv.r ?? kv.radius, env) * 2
              : NaN;
          if (!Number.isFinite(d) || d <= 0) throw new Error('hole requires positive d');
          const radius = d / 2;
          const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
          if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
            throw new Error(`Invalid hole axis "${kv.axis}" (expected x | y | z)`);
          }
          const at = parseVec3(kv.at, env, [0, 0, 0]);
          const through = kv.through === 'true' || kv.depth === undefined;
          const depth = kv.depth !== undefined ? evaluateBarocadExpr(kv.depth, env) : undefined;
          if (depth !== undefined && (!Number.isFinite(depth) || depth <= 0)) {
            throw new Error('hole requires positive depth');
          }
          const cbD = kv.cb_d !== undefined ? evaluateBarocadExpr(kv.cb_d, env) : undefined;
          const cbDepth = kv.cb_depth !== undefined ? evaluateBarocadExpr(kv.cb_depth, env) : undefined;
          if ((cbD !== undefined) !== (cbDepth !== undefined)) {
            throw new Error('hole counterbore requires both cb_d and cb_depth');
          }
          if (cbD !== undefined && cbDepth !== undefined && (cbD <= d || cbDepth <= 0)) {
            throw new Error('hole counterbore requires cb_d > d and cb_depth > 0');
          }
          const center: [number, number] = axisRaw === 'x'
            ? [at[1], at[2]]
            : axisRaw === 'y'
              ? [at[0], at[2]]
              : [at[0], at[1]];
          const side = kv.side === 'min' || kv.side === 'max' ? kv.side : undefined;
          const holeNode: ModelNode = {
            kind: 'hole',
            parent: { node: target.nodeIdx, side: 'solid' },
            center,
            radius,
            axis: axisRaw,
            ...(side ? { side } : {}),
            ...(through ? { to: 'through' } : { depth }),
            ...(cbD !== undefined && cbDepth !== undefined ? { counterbore: { diameter: cbD, depth: cbDepth } } : {}),
          };
          const tryHoleRes = tryExtraNodeSlice(holeNode);
          if (tryHoleRes.ok) {
            localBodies.set(targetId, { ...target, nodeIdx: pushNode(holeNode), loftMeta: undefined });
          } else {
            // Exact analytic cylinder subtract fallback verified via incremental slice evaluation
            const slice = evaluateTargetSlice(target.nodeIdx);
            const bounds = slice.ok ? slice.body.mesh.bounds : undefined;
            const axisIdx = axisRaw === 'x' ? 0 : axisRaw === 'y' ? 1 : 2;
            const minBound = bounds ? bounds.min[axisIdx] : at[axisIdx] - 50;
            const maxBound = bounds ? bounds.max[axisIdx] : at[axisIdx] + 50;
            const span = Math.max(1, maxBound - minBound);
            const margin = 2;
            const startCoord = through
              ? minBound - margin
              : side === 'min'
                ? minBound - margin
                : maxBound - (depth ?? span);
            const cylHeight = through ? span + margin * 2 : (depth ?? span) + margin;
            const cylOrigin: [number, number, number] = axisRaw === 'x'
              ? [startCoord, at[1], at[2]]
              : axisRaw === 'y'
                ? [at[0], startCoord, at[2]]
                : [at[0], at[1], startCoord];
            const skIdx = pushNode({
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius,
              plane: axisPlane(axisRaw, cylOrigin),
            });
            const extIdx = pushNode({ kind: 'extrude', sketch: skIdx, height: cylHeight });
            let curIdx = pushRobustDifferenceNode(target.nodeIdx, extIdx, `${targetId}_hole`);
            if (cbD !== undefined && cbDepth !== undefined) {
              const cbStart = side === 'min' ? minBound - margin : maxBound - cbDepth;
              const cbOrigin: [number, number, number] = axisRaw === 'x'
                ? [cbStart, at[1], at[2]]
                : axisRaw === 'y'
                  ? [at[0], cbStart, at[2]]
                  : [at[0], at[1], cbStart];
              const cbSkIdx = pushNode({
                kind: 'sketch',
                profile: 'circle',
                center: [0, 0],
                radius: cbD / 2,
                plane: axisPlane(axisRaw, cbOrigin),
              });
              const cbExtIdx = pushNode({ kind: 'extrude', sketch: cbSkIdx, height: cbDepth + margin });
              curIdx = pushNode({
                kind: 'difference',
                parent: { node: curIdx, side: 'solid' },
                tool: { node: cbExtIdx, side: 'solid' },
              });
            }
            localBodies.set(targetId, { ...target, nodeIdx: curIdx, loftMeta: undefined });
          }
          continue;
        }

        const patternMatch = text.match(/^pattern\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(linear|circular)\b(.*)$/i);
        if (patternMatch) {
          const [, id, targetId, modeRaw, rest] = patternMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in pattern`);
          const kv = parseKvArgs(rest);
          const mode = modeRaw.toLowerCase() as 'linear' | 'circular';
          const countRaw = evaluateBarocadExpr(kv.count ?? '', env);
          const count = Math.round(countRaw);
          if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 2 || count > 64) {
            throw new Error('pattern requires integer count between 2 and 64');
          }
          const localRot = parseVec3(kv.rot, env, [0, 0, 0]);
          const localAt = parseVec3(kv.at, env, [0, 0, 0]);
          let patIdx: number;
          let partCount: number | undefined;
          let instanceTransformed = false;
          if (mode === 'linear') {
            const rawStep = parseVec3(kv.step, env, [0, 0, 0]);
            const separate = kv.separate === 'true';
            let seedNodeIdx = target.nodeIdx;
            let step = rawStep;
            if (separate) {
              // Apply local and enclosing instance transforms to the seed body & rotate step vector
              // so `separate=true` preserves `at=`/`rot=` and `place` transforms across all generated parts.
              seedNodeIdx = applyTransforms(seedNodeIdx, localRot, localAt);
              step = rotateEulerXYZ(step, localRot);
              seedNodeIdx = applyTransforms(seedNodeIdx, scope.instanceRot, scope.instanceAt);
              step = rotateEulerXYZ(step, scope.instanceRot);
              instanceTransformed = true;
            }
            const spacing = Math.hypot(step[0], step[1], step[2]);
            if (!(spacing > 1e-6)) throw new Error('pattern linear requires non-zero step=[dx,dy,dz]');
            const ax = Math.abs(step[0]);
            const ay = Math.abs(step[1]);
            const az = Math.abs(step[2]);
            const axis: 'x' | 'y' | 'z' = ax >= ay && ax >= az ? 'x' : ay >= az ? 'y' : 'z';
            const purePosX = axis === 'x' && step[0] > 0 && ay < 1e-9 && az < 1e-9;
            const purePosY = axis === 'y' && step[1] > 0 && ax < 1e-9 && az < 1e-9;
            const purePosZ = axis === 'z' && step[2] > 0 && ax < 1e-9 && ay < 1e-9;
            patIdx = pushNode({
              kind: 'linear-pattern',
              parent: { node: seedNodeIdx, side: 'solid' },
              axis,
              ...(!(purePosX || purePosY || purePosZ)
                ? { direction: [step[0] / spacing, step[1] / spacing, step[2] / spacing] as [number, number, number] }
                : {}),
              spacing,
              count,
              ...(separate ? { result: 'separate' as const } : {}),
            });
            if (separate) partCount = count;
          } else {
            const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
            if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
              throw new Error(`Invalid pattern circular axis "${kv.axis}" (expected x | y | z)`);
            }
            const span = kv.angle !== undefined ? evaluateBarocadExpr(kv.angle, env) : 360;
            if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
              throw new Error('pattern circular requires angle in (0, 360]');
            }
            const stepAngle = Math.round((Math.abs(span) >= 360 ? (span >= 0 ? 360 : -360) / count : span / (count - 1)) * 1e6) / 1e6;
            const pivot = kv.center ? parseVec3(kv.center, env, [0, 0, 0]) : undefined;
            patIdx = pushNode({
              kind: 'circular-pattern',
              parent: { node: target.nodeIdx, side: 'solid' },
              axis: axisRaw,
              angle: stepAngle,
              count,
              ...(span > 0 ? { span } : {}),
              ...(pivot ? { pivot } : {}),
            });
          }
          target.consumed = true;
          const finalIdx = instanceTransformed ? patIdx : applyTransforms(patIdx, localRot, localAt);
          const look = kv.color || kv.material ? resolveAppearance(kv, scope) : { color: target.color, material: target.material };
          localBodies.set(id, {
            nodeIdx: finalIdx,
            rootIdx: target.rootIdx,
            color: look.color,
            material: look.material,
            ...(partCount ? { partCount } : {}),
            ...(instanceTransformed ? { instanceTransformed: true } : {}),
          });
          continue;
        }

        const transformMatch = text.match(/^(?:transform|move)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (transformMatch) {
          const [, targetId, rest] = transformMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}" in transform`);
          const kv = parseKvArgs(rest);
          const rot = parseVec3(kv.rot, env, [0, 0, 0]);
          const at = parseVec3(kv.at, env, [0, 0, 0]);
          const nextIdx = applyTransforms(target.nodeIdx, rot, at);
          const look = kv.color || kv.material ? resolveAppearance(kv, scope) : { color: target.color, material: target.material };
          localBodies.set(targetId, {
            ...target,
            nodeIdx: nextIdx,
            color: look.color,
            material: look.material,
            ...(target.loftMeta
              ? {
                  loftMeta: {
                    ...target.loftMeta,
                    transforms: [...target.loftMeta.transforms, { rot, at }],
                  },
                }
              : {}),
          });
          continue;
        }

        const edgeOpMatch = text.match(/^(fillet|chamfer)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
        if (edgeOpMatch) {
          const [, opRaw, targetId, rest] = edgeOpMatch;
          const target = localBodies.get(targetId);
          if (!target) throw new Error(`Unknown body "${targetId}"`);
          const kv = parseKvArgs(rest);
          const op = opRaw.toLowerCase();
          const val = evaluateBarocadExpr(op === 'fillet' ? (kv.r ?? kv.radius ?? '') : (kv.d ?? kv.distance ?? ''), env);
          if (val <= 0) throw new Error(`${op} requires positive ${op === 'fillet' ? 'r' : 'd'}`);
          let edgeFilter: BarocadEdgeFilter = 'all';
          if (kv.edges !== undefined) {
            const rawFilter = kv.edges.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadEdgeFilter;
            if (!VALID_EDGE_FILTERS.has(rawFilter)) {
              throw new Error(`Invalid ${op} edges filter "${kv.edges}" (expected all | top | bottom | vertical | outer)`);
            }
            edgeFilter = rawFilter;
          }
          const slice = evaluateTargetSlice(target.nodeIdx);
          if (!slice.ok) {
            warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${slice.errorMessage})`);
            continue;
          }
          const edgeNames = filterTargetEdges(slice.body.mesh, edgeFilter);
          if (edgeNames.length === 0) {
            warnings.push(
              edgeFilter === 'all'
                ? `Line ${lineNo}: skipped ${op} on "${targetId}" (no edges found)`
                : `Line ${lineNo}: skipped ${op} on "${targetId}" (edges=${edgeFilter} matched 0 edges)`,
            );
          } else {
            const edgeNode: ModelNode = op === 'fillet'
              ? { kind: 'fillet', parent: { node: target.nodeIdx, side: 'solid' }, edges: edgeNames, radius: val }
              : { kind: 'chamfer', parent: { node: target.nodeIdx, side: 'solid' }, edges: edgeNames, distance: val };
            const tryRes = tryExtraNodeSlice(edgeNode);
            if (tryRes.ok) {
              localBodies.set(targetId, { ...target, nodeIdx: pushNode(edgeNode), loftMeta: undefined });
            } else {
              warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${tryRes.errorMessage})`);
            }
          }
          continue;
        }

        throw new Error(`Unrecognized statement "${text}"`);
      } catch (err) {
        errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    for (const [childId, rec] of localBodies) {
      if (rec.consumed) continue;
      const finalIdx = rec.instanceTransformed ? rec.nodeIdx : applyTransforms(rec.nodeIdx, scope.instanceRot, scope.instanceAt);
      const fullName = scope.prefix ? `${scope.prefix}.${childId}` : childId;
      emittedBodies.set(fullName, {
        nodeIdx: finalIdx,
        rootIdx: rec.rootIdx,
        color: rec.color,
        material: rec.material,
        ...(rec.partCount ? { partCount: rec.partCount } : {}),
      });
    }
  };

  // Pass 2: Evaluate top-level params/lets/materials/checks/flat geometry first so params, lets & materials are available to all parts, repeats & render.
  emitGeometryLines(topLevelLines, { instanceAt: [0, 0, 0], instanceRot: [0, 0, 0] });
  const env = topEnv;

  // Parse `render:` block after params are evaluated.
  let renderSpec: BarocadRenderSpec | undefined;
  if (renderLines.length > 0) {
    let look: BarocadRenderLook | undefined;
    let exposure: number | undefined;
    let rim: number | undefined;
    let roughness: number | undefined;
    let camera: BarocadRenderCamera | undefined;
    let cameraPos: readonly [number, number, number] | undefined;
    let cameraTarget: readonly [number, number, number] | undefined;
    let background: string | undefined;
    let fov: number | undefined;
    let groundShadow: boolean | undefined;
    let section: BarocadRenderSectionSpec | undefined;
    let turntable: BarocadRenderTurntableSpec | undefined;
    let output: BarocadRenderOutputSpec | undefined;
    for (const { lineNo, text } of renderLines) {
      try {
        const kvMatch = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|\s)\s*(.+)$/);
        if (!kvMatch) throw new Error(`Invalid render directive "${text}"`);
        const key = kvMatch[1].toLowerCase();
        const rawRest = kvMatch[2].trim();
        const rawVal = rawRest.replace(/^["']|["']$/g, '').trim();
        if (key === 'look') {
          const cand = rawVal.toLowerCase() as BarocadRenderLook;
          if (!VALID_RENDER_LOOKS.has(cand)) {
            throw new Error(`Unknown render look "${rawVal}" (expected dark-rim | studio-white | matte-black | warm-hero | cad-clay)`);
          }
          look = cand;
        } else if (key === 'exposure') {
          exposure = clamp(evaluateBarocadExpr(rawVal, env), 0.3, 2.5);
        } else if (key === 'rim') {
          rim = clamp(evaluateBarocadExpr(rawVal, env), 0, 3);
        } else if (key === 'roughness') {
          roughness = clamp(evaluateBarocadExpr(rawVal, env), 0.02, 1);
        } else if (key === 'camera') {
          const camMatch = rawRest.match(/^([A-Za-z_-]+)(.*)$/);
          if (!camMatch) throw new Error(`Invalid render camera "${rawRest}"`);
          const cand = camMatch[1].toLowerCase() as BarocadRenderCamera;
          if (!VALID_RENDER_CAMERAS.has(cand)) {
            throw new Error(`Unknown render camera "${camMatch[1]}" (expected iso | front | back | left | right | top | bottom | side | hero-low)`);
          }
          camera = cand;
          const camKv = parseKvArgs(camMatch[2]);
          if (camKv.pos !== undefined) cameraPos = parseVec3(camKv.pos, env, [0, 0, 0]);
          if (camKv.target !== undefined) cameraTarget = parseVec3(camKv.target, env, [0, 0, 0]);
        } else if (key === 'background') {
          const hex = parseColor(rawVal);
          if (!hex) throw new Error(`Invalid render background "${rawVal}" (expected #hex)`);
          background = hex;
        } else if (key === 'fov') {
          const val = evaluateBarocadExpr(rawVal, env);
          if (!Number.isFinite(val) || val < 10 || val > 120) {
            throw new Error(`Invalid render fov "${rawVal}" (expected 10..120)`);
          }
          fov = val;
        } else if (key === 'ground_shadow' || key === 'groundshadow') {
          const lower = rawVal.toLowerCase();
          if (lower !== 'true' && lower !== 'false') {
            throw new Error(`Invalid render ground_shadow "${rawVal}" (expected true | false)`);
          }
          groundShadow = lower === 'true';
        } else if (key === 'section') {
          const secMatch = rawRest.match(/^([A-Za-z]+)\b(.*)$/);
          if (!secMatch) throw new Error(`Invalid render section "${rawRest}" (expected section <x|y|z> offset=<mm>)`);
          const axis = secMatch[1].toLowerCase() as 'x' | 'y' | 'z';
          if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
            throw new Error(`Invalid render section axis "${secMatch[1]}" (expected x | y | z)`);
          }
          const secKv = parseKvArgs(secMatch[2]);
          if (secKv.offset === undefined) {
            throw new Error('render section requires offset=<mm>');
          }
          const offset = evaluateBarocadExpr(secKv.offset, env);
          if (!Number.isFinite(offset)) {
            throw new Error(`Invalid render section offset "${secKv.offset}"`);
          }
          section = { axis, offset };
        } else if (key === 'turntable') {
          const ttMatch = rawRest.match(/^(true|false)\b(.*)$/i);
          if (!ttMatch) throw new Error(`Invalid render turntable "${rawRest}" (expected true | false [seconds=<1..60>])`);
          const enabled = ttMatch[1].toLowerCase() === 'true';
          const ttKv = parseKvArgs(ttMatch[2]);
          let seconds: number | undefined;
          if (ttKv.seconds !== undefined) {
            const s = evaluateBarocadExpr(ttKv.seconds, env);
            if (!Number.isFinite(s) || s < 1 || s > 60) {
              throw new Error(`Invalid render turntable seconds "${ttKv.seconds}" (expected 1..60)`);
            }
            seconds = s;
          }
          turntable = { enabled, ...(seconds !== undefined ? { seconds } : {}) };
        } else if (key === 'output') {
          const outMatch = rawRest.match(/^([A-Za-z0-9]+)\b(.*)$/);
          if (!outMatch) throw new Error(`Invalid render output "${rawRest}" (expected 1k | 2k | 4k [format=png|webp|mp4])`);
          const res = outMatch[1].toLowerCase() as BarocadRenderResolution;
          if (!VALID_RENDER_RESOLUTIONS.has(res)) {
            throw new Error(`Invalid render output resolution "${outMatch[1]}" (expected 1k | 2k | 4k)`);
          }
          const outKv = parseKvArgs(outMatch[2]);
          let format: BarocadRenderFormat | undefined;
          if (outKv.format !== undefined) {
            const fmt = outKv.format.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadRenderFormat;
            if (!VALID_RENDER_FORMATS.has(fmt)) {
              throw new Error(`Invalid render output format "${outKv.format}" (expected png | webp | mp4)`);
            }
            format = fmt;
          }
          output = { resolution: res, ...(format ? { format } : {}) };
        } else {
          warnings.push(`Line ${lineNo}: ignored unknown render property "${key}"`);
        }
      } catch (err) {
        errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    renderSpec = {
      ...(look ? { look } : {}),
      ...(exposure !== undefined ? { exposure } : {}),
      ...(rim !== undefined ? { rim } : {}),
      ...(roughness !== undefined ? { roughness } : {}),
      ...(camera ? { camera } : {}),
      ...(cameraPos ? { cameraPos } : {}),
      ...(cameraTarget ? { cameraTarget } : {}),
      ...(background ? { background } : {}),
      ...(fov !== undefined ? { fov } : {}),
      ...(groundShadow !== undefined ? { groundShadow } : {}),
      ...(section ? { section } : {}),
      ...(turntable ? { turntable } : {}),
      ...(output ? { output } : {}),
    };
  }

  const resolveTemplateMaterial = (
    spec: { readonly name?: string; readonly color?: string; readonly materialName?: string },
    label: string,
  ): { color?: string; material?: BarocadMaterialDef } => {
    if (spec.materialName) {
      const mat = materialsMap.get(spec.materialName);
      if (!mat) throw new Error(`Unknown material "${spec.materialName}" on ${label}`);
      return { color: spec.color ?? mat.base, material: mat };
    }
    return { color: spec.color };
  };

  const mergeAppearance = (
    overrideLook: { color?: string; material?: BarocadMaterialDef },
    baseLook: { color?: string; material?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => ({
    color: overrideLook.color ?? baseLook.color,
    material: overrideLook.material ?? baseLook.material,
  });

  // Collect all template names referenced by any `place` or `repeat` (top-level or inside any `subassembly`)
  // so referenced parts & subassemblies act as reusable templates rather than emitting at the origin.
  const placedNames = new Set<string>(collectPlacedPartNames(placementEntries).map((p) => p.partName));
  for (const sub of subassemblyOrder) {
    for (const pl of collectPlacedPartNames(sub.entries)) {
      placedNames.add(pl.partName);
    }
  }

  // Upfront DFS cycle detection across all declared subassemblies (catches cycles even when unplaced).
  const cycleVisitState = new Map<string, 'visiting' | 'done'>();
  const detectSubassemblyCycle = (subName: string, stack: string[]): boolean => {
    const state = cycleVisitState.get(subName);
    if (state === 'done') return false;
    const sub = subassemblyTemplates.get(subName);
    if (!sub) return false;
    cycleVisitState.set(subName, 'visiting');
    stack.push(subName);
    for (const pl of collectPlacedPartNames(sub.entries)) {
      if (!subassemblyTemplates.has(pl.partName)) continue;
      const idx = stack.indexOf(pl.partName);
      if (idx >= 0) {
        const cycle = [...stack.slice(idx), pl.partName].join(' -> ');
        errors.push(`Line ${pl.lineNo}: Cyclic subassembly reference detected: ${cycle}`);
        stack.pop();
        cycleVisitState.set(subName, 'done');
        return true;
      }
      if (detectSubassemblyCycle(pl.partName, stack)) {
        stack.pop();
        cycleVisitState.set(subName, 'done');
        return true;
      }
    }
    stack.pop();
    cycleVisitState.set(subName, 'done');
    return false;
  };
  for (const sub of subassemblyOrder) {
    if (!cycleVisitState.has(sub.name)) {
      detectSubassemblyCycle(sub.name, []);
    }
  }
  if (errors.length > 0) return { ok: false, errors, kernelErrors };

  interface UnrolledPlacement {
    readonly lineNo: number;
    readonly partName: string;
    readonly instanceId: string;
    readonly at: [number, number, number];
    readonly rot: [number, number, number];
    readonly color?: string;
    readonly materialName?: string;
  }

  const unrollRepeatBlock = (
    rb: RepeatBlock,
    unaliasedCounts: Map<string, number>,
    usedInstanceIds: Set<string>,
  ): UnrolledPlacement[] => {
    const countRaw = evaluateBarocadExpr(rb.countRaw, env);
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 1 || count > 128) {
      throw new Error(`repeat requires integer count between 1 and 128, got "${rb.countRaw}" (${countRaw})`);
    }

    let axis: 'x' | 'y' | 'z' = 'z';
    let span = 360;
    let start = 0;
    let center: [number, number, number] = [0, 0, 0];
    let step: [number, number, number] = [0, 0, 0];

    if (rb.mode === 'circular') {
      if (rb.kv.axis !== undefined) {
        const a = rb.kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') {
          throw new Error(`Invalid repeat circular axis "${rb.kv.axis}" (expected x | y | z)`);
        }
        axis = a;
      }
      const spanRaw = rb.kv.span ?? rb.kv.angle;
      if (spanRaw !== undefined) {
        span = evaluateBarocadExpr(spanRaw, env);
        if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
          throw new Error('repeat circular span must be non-zero and in [-360, 360]');
        }
      }
      if (rb.kv.start !== undefined) {
        start = evaluateBarocadExpr(rb.kv.start, env);
        if (!Number.isFinite(start)) {
          throw new Error(`Invalid repeat circular start "${rb.kv.start}"`);
        }
      }
      center = parseVec3(rb.kv.center, env, [0, 0, 0]);
    } else {
      step = parseVec3(rb.kv.step, env, [0, 0, 0]);
      if (!(Math.hypot(step[0], step[1], step[2]) > 1e-6)) {
        throw new Error('repeat linear requires non-zero step=[dx,dy,dz]');
      }
    }

    const isFullTurn = Math.abs(Math.abs(span) - 360) <= 1e-6;
    const stepDeg = span / (isFullTurn ? count : Math.max(1, count - 1));
    const out: UnrolledPlacement[] = [];

    for (const pl of rb.places) {
      const plAt = parseVec3(pl.atRaw, env, [0, 0, 0]);
      const plRot = parseVec3(pl.rotRaw, env, [0, 0, 0]);
      const plRotMat = eulerXYZToMat3(plRot);
      const baseOffset = pl.alias ? 0 : (unaliasedCounts.get(pl.partName) ?? 0);
      if (!pl.alias) {
        unaliasedCounts.set(pl.partName, baseOffset + count);
      }
      const baseName = pl.alias ?? pl.partName;

      for (let i = 0; i < count; i++) {
        const instanceId = `${baseName}_${baseOffset + i + 1}`;
        if (usedInstanceIds.has(instanceId)) {
          throw new Error(`Duplicate placement instance ID "${instanceId}"`);
        }
        usedInstanceIds.add(instanceId);

        let instAt: [number, number, number];
        let instRot: [number, number, number];
        if (rb.mode === 'circular') {
          const theta = start + i * stepDeg;
          const axisRotDeg: [number, number, number] =
            axis === 'x' ? [theta, 0, 0] : axis === 'y' ? [0, theta, 0] : [0, 0, theta];
          const axisMat = eulerXYZToMat3(axisRotDeg);
          const relAt: [number, number, number] = [
            plAt[0] - center[0],
            plAt[1] - center[1],
            plAt[2] - center[2],
          ];
          const rotRel = mulMat3Vec3(axisMat, relAt);
          instAt = [center[0] + rotRel[0], center[1] + rotRel[1], center[2] + rotRel[2]];
          instRot = mat3ToEulerXYZ(mulMat3(axisMat, plRotMat));
        } else {
          instAt = [plAt[0] + i * step[0], plAt[1] + i * step[1], plAt[2] + i * step[2]];
          instRot = [plRot[0], plRot[1], plRot[2]];
        }

        out.push({
          lineNo: pl.lineNo,
          partName: pl.partName,
          instanceId,
          at: instAt,
          rot: instRot,
          color: pl.color,
          materialName: pl.materialName,
        });
      }
    }
    return out;
  };

  const instantiateTarget = (
    targetName: string,
    instancePrefix: string,
    parentRot: [number, number, number],
    parentAt: [number, number, number],
    overrideLook: { color?: string; material?: BarocadMaterialDef },
    callStack: readonly string[],
  ): void => {
    const partTpl = partTemplates.get(targetName);
    if (partTpl) {
      const tplAt = parseVec3(partTpl.atRaw, env, [0, 0, 0]);
      const tplRot = parseVec3(partTpl.rotRaw, env, [0, 0, 0]);
      const composed = composeAffine(parentRot, parentAt, tplRot, tplAt);
      const tplLook = resolveTemplateMaterial(partTpl, `part "${partTpl.name}"`);
      const finalLook = mergeAppearance(overrideLook, tplLook);
      partsList.push(instancePrefix);
      emitGeometryLines(partTpl.bodyLines, {
        prefix: instancePrefix,
        isPartScope: true,
        defaultColor: finalLook.color,
        defaultMaterial: finalLook.material,
        instanceAt: composed.at,
        instanceRot: composed.rot,
      });
      return;
    }

    const subTpl = subassemblyTemplates.get(targetName);
    if (subTpl) {
      if (callStack.includes(targetName)) {
        const cycle = [...callStack, targetName].join(' -> ');
        throw new Error(`Cyclic subassembly reference detected: ${cycle}`);
      }
      const subAt = parseVec3(subTpl.atRaw, env, [0, 0, 0]);
      const subRot = parseVec3(subTpl.rotRaw, env, [0, 0, 0]);
      const composedSub = composeAffine(parentRot, parentAt, subRot, subAt);
      const subLook = resolveTemplateMaterial(subTpl, `subassembly "${subTpl.name}"`);
      const inheritedLook = mergeAppearance(overrideLook, subLook);
      partsList.push(instancePrefix);

      // Count direct unaliased `place` occurrences per target name inside this subassembly:
      // single unaliased `place rim` gets local name `rim`; repeated unaliased placements get `rim_1`, `rim_2`.
      const unaliasedTotals = new Map<string, number>();
      for (const entry of subTpl.entries) {
        if (entry.kind === 'place' && !entry.alias) {
          unaliasedTotals.set(entry.partName, (unaliasedTotals.get(entry.partName) ?? 0) + 1);
        } else if (entry.kind === 'repeat') {
          for (const pl of entry.places) {
            if (!pl.alias) {
              unaliasedTotals.set(pl.partName, (unaliasedTotals.get(pl.partName) ?? 0) + 2);
            }
          }
        }
      }
      const unaliasedSeen = new Map<string, number>();
      const subUsedIds = new Set<string>();
      const nextStack = [...callStack, targetName];

      for (const entry of subTpl.entries) {
        if (entry.kind === 'place') {
          let localId: string;
          if (entry.alias) {
            localId = entry.alias;
          } else {
            const total = unaliasedTotals.get(entry.partName) ?? 1;
            const idx = (unaliasedSeen.get(entry.partName) ?? 0) + 1;
            unaliasedSeen.set(entry.partName, idx);
            localId = total === 1 ? entry.partName : `${entry.partName}_${idx}`;
          }
          if (subUsedIds.has(localId)) {
            throw new Error(`Duplicate placement instance ID "${localId}" inside subassembly "${subTpl.name}"`);
          }
          subUsedIds.add(localId);
          const plAt = parseVec3(entry.atRaw, env, [0, 0, 0]);
          const plRot = parseVec3(entry.rotRaw, env, [0, 0, 0]);
          const childAffine = composeAffine(composedSub.rot, composedSub.at, plRot, plAt);
          const plLook = resolveTemplateMaterial(entry, `place "${entry.partName}"`);
          const childLook = mergeAppearance(plLook, inheritedLook);
          instantiateTarget(
            entry.partName,
            `${instancePrefix}.${localId}`,
            childAffine.rot,
            childAffine.at,
            childLook,
            nextStack,
          );
        } else {
          const unrolled = unrollRepeatBlock(entry, unaliasedSeen, subUsedIds);
          for (const up of unrolled) {
            const childAffine = composeAffine(composedSub.rot, composedSub.at, up.rot, up.at);
            const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
            const childLook = mergeAppearance(plLook, inheritedLook);
            instantiateTarget(
              up.partName,
              `${instancePrefix}.${up.instanceId}`,
              childAffine.rot,
              childAffine.at,
              childLook,
              nextStack,
            );
          }
        }
      }

      for (const mateLine of subTpl.mates) {
        rawMateLines.push({
          lineNo: mateLine.lineNo,
          text: mateLine.text,
          prefix: instancePrefix,
          parentRot: composedSub.rot,
          parentAt: composedSub.at,
        });
      }
      return;
    }

    throw new Error(`Unknown part "${targetName}" (no matching part or subassembly) in place statement`);
  };

  for (const part of partOrder) {
    if (placedNames.has(part.name)) continue;
    try {
      instantiateTarget(part.name, part.name, [0, 0, 0], [0, 0, 0], {}, []);
    } catch (err) {
      errors.push(`Line ${part.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const sub of subassemblyOrder) {
    if (placedNames.has(sub.name)) continue;
    try {
      instantiateTarget(sub.name, sub.name, [0, 0, 0], [0, 0, 0], {}, []);
    } catch (err) {
      errors.push(`Line ${sub.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const placeCounts = new Map<string, number>();
  const topUsedIds = new Set<string>(partsList);
  for (const entry of placementEntries) {
    if (entry.kind === 'place') {
      try {
        const n = (placeCounts.get(entry.partName) ?? 0) + 1;
        placeCounts.set(entry.partName, n);
        const instanceId = entry.alias ?? `${entry.partName}_${n}`;
        if (topUsedIds.has(instanceId)) {
          throw new Error(`Duplicate placement instance ID "${instanceId}"`);
        }
        topUsedIds.add(instanceId);
        const plAt = parseVec3(entry.atRaw, env, [0, 0, 0]);
        const plRot = parseVec3(entry.rotRaw, env, [0, 0, 0]);
        const plLook = resolveTemplateMaterial(entry, `place "${entry.partName}"`);
        instantiateTarget(entry.partName, instanceId, plRot, plAt, plLook, []);
      } catch (err) {
        errors.push(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      try {
        const unrolled = unrollRepeatBlock(entry, placeCounts, topUsedIds);
        for (const up of unrolled) {
          try {
            const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
            instantiateTarget(up.partName, up.instanceId, up.rot, up.at, plLook, []);
          } catch (err) {
            errors.push(`Line ${up.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        errors.push(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // Extract all emitted solid gear instances & run Spanning-Tree Contact-Gear Tooth Phase Solver (u_i + u_j ≡ 0.5 mod 1).
  interface ExtractedGearPose {
    readonly prim: PendingGearPrim;
    readonly center: [number, number, number];
    readonly xAxis: [number, number, number];
    readonly yAxis: [number, number, number];
    readonly axis: [number, number, number];
    readonly hasEdgeModifier: boolean;
  }

  interface ResolvedGearInstance {
    readonly id: string;
    readonly partName: string;
    readonly bodyId: string;
    readonly prim: PendingGearPrim;
    readonly teeth: number;
    readonly module: number;
    readonly height: number;
    readonly pitchRadius: number;
    readonly internal: boolean;
    readonly explicitPhase: boolean;
    readonly center: [number, number, number];
    readonly axis: [number, number, number];
    tooth0Dir: [number, number, number];
    readonly canRotateSketchInPlace: boolean;
  }

  interface ExtractedRackPose {
    readonly prim: PendingRackPrim;
    readonly center: [number, number, number];
    readonly pitchDir: [number, number, number];
    readonly toothUpDir: [number, number, number];
    readonly axis: [number, number, number];
    readonly hasEdgeModifier: boolean;
  }

  interface ResolvedRackInstance {
    readonly id: string;
    readonly partName: string;
    readonly bodyId: string;
    readonly prim: PendingRackPrim;
    readonly teeth: number;
    readonly module: number;
    readonly height: number;
    readonly length: number;
    readonly explicitPhase: boolean;
    readonly center: [number, number, number];
    readonly pitchDir: [number, number, number];
    readonly toothUpDir: [number, number, number];
    readonly axis: [number, number, number];
    readonly canRebuildInPlace: boolean;
  }

  const collectBodyGears = (nodeIdx: number, visitedDag = new Set<number>()): ExtractedGearPose[] => {
    if (nodeIdx < 0 || nodeIdx >= nodes.length || visitedDag.has(nodeIdx)) return [];
    const nextVisited = new Set(visitedDag);
    nextVisited.add(nodeIdx);
    const prim = pendingGearsByExtrudeIdx.get(nodeIdx);
    if (prim) {
      return [
        {
          prim,
          center: [0, 0, 0],
          xAxis: [1, 0, 0],
          yAxis: [0, 1, 0],
          axis: [0, 0, 1],
          hasEdgeModifier: false,
        },
      ];
    }
    const node = nodes[nodeIdx];
    if (!node) return [];
    if (node.kind === 'translate') {
      if (node.parent.side !== 'solid') return [];
      const dx = Number(node.offset[0]);
      const dy = Number(node.offset[1]);
      const dz = Number(node.offset[2]);
      return collectBodyGears(node.parent.node, nextVisited).map((g) => ({
        ...g,
        center: [g.center[0] + dx, g.center[1] + dy, g.center[2] + dz],
      }));
    }
    if (node.kind === 'rotate') {
      if (node.parent.side !== 'solid') return [];
      const pivot: [number, number, number] = node.pivot
        ? [Number(node.pivot[0]), Number(node.pivot[1]), Number(node.pivot[2])]
        : [0, 0, 0];
      const unitAxis: [number, number, number] = node.axisVector
        ? normalize3([node.axisVector[0], node.axisVector[1], node.axisVector[2]])
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const angle = node.angle;
      return collectBodyGears(node.parent.node, nextVisited).map((g) => {
        const rel: [number, number, number] = [
          g.center[0] - pivot[0],
          g.center[1] - pivot[1],
          g.center[2] - pivot[2],
        ];
        const rotRel = rodriguesRotate3(rel, unitAxis, angle);
        return {
          ...g,
          center: [pivot[0] + rotRel[0], pivot[1] + rotRel[1], pivot[2] + rotRel[2]],
          xAxis: normalize3(rodriguesRotate3(g.xAxis, unitAxis, angle)),
          yAxis: normalize3(rodriguesRotate3(g.yAxis, unitAxis, angle)),
          axis: normalize3(rodriguesRotate3(g.axis, unitAxis, angle)),
        };
      });
    }
    if (node.kind === 'union') {
      const leftGears = node.left.side === 'solid' ? collectBodyGears(node.left.node, nextVisited) : [];
      const rightGears = node.right.side === 'solid' ? collectBodyGears(node.right.node, nextVisited) : [];
      return [...leftGears, ...rightGears];
    }
    if (node.kind === 'difference') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyGears(node.parent.node, nextVisited);
    }
    if (node.kind === 'hole' || node.kind === 'draft' || node.kind === 'shell') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyGears(node.parent.node, nextVisited);
    }
    if (node.kind === 'fillet' || node.kind === 'chamfer') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyGears(node.parent.node, nextVisited).map((g) => ({
        ...g,
        hasEdgeModifier: true,
      }));
    }
    return [];
  };

  const collectBodyRacks = (nodeIdx: number, visitedDag = new Set<number>()): ExtractedRackPose[] => {
    if (nodeIdx < 0 || nodeIdx >= nodes.length || visitedDag.has(nodeIdx)) return [];
    const nextVisited = new Set(visitedDag);
    nextVisited.add(nodeIdx);
    const prim = pendingRacksByExtrudeIdx.get(nodeIdx);
    if (prim) {
      return [
        {
          prim,
          center: [0, 0, 0],
          pitchDir: [1, 0, 0],
          toothUpDir: [0, 1, 0],
          axis: [0, 0, 1],
          hasEdgeModifier: false,
        },
      ];
    }
    const node = nodes[nodeIdx];
    if (!node) return [];
    if (node.kind === 'translate') {
      if (node.parent.side !== 'solid') return [];
      const dx = Number(node.offset[0]);
      const dy = Number(node.offset[1]);
      const dz = Number(node.offset[2]);
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => ({
        ...r,
        center: [r.center[0] + dx, r.center[1] + dy, r.center[2] + dz],
      }));
    }
    if (node.kind === 'rotate') {
      if (node.parent.side !== 'solid') return [];
      const pivot: [number, number, number] = node.pivot
        ? [Number(node.pivot[0]), Number(node.pivot[1]), Number(node.pivot[2])]
        : [0, 0, 0];
      const unitAxis: [number, number, number] = node.axisVector
        ? normalize3([node.axisVector[0], node.axisVector[1], node.axisVector[2]])
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const angle = node.angle;
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => {
        const rel: [number, number, number] = [
          r.center[0] - pivot[0],
          r.center[1] - pivot[1],
          r.center[2] - pivot[2],
        ];
        const rotRel = rodriguesRotate3(rel, unitAxis, angle);
        return {
          ...r,
          center: [pivot[0] + rotRel[0], pivot[1] + rotRel[1], pivot[2] + rotRel[2]],
          pitchDir: normalize3(rodriguesRotate3(r.pitchDir, unitAxis, angle)),
          toothUpDir: normalize3(rodriguesRotate3(r.toothUpDir, unitAxis, angle)),
          axis: normalize3(rodriguesRotate3(r.axis, unitAxis, angle)),
        };
      });
    }
    if (node.kind === 'union') {
      const leftRacks = node.left.side === 'solid' ? collectBodyRacks(node.left.node, nextVisited) : [];
      const rightRacks = node.right.side === 'solid' ? collectBodyRacks(node.right.node, nextVisited) : [];
      return [...leftRacks, ...rightRacks];
    }
    if (node.kind === 'difference' || node.kind === 'hole' || node.kind === 'draft' || node.kind === 'shell') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyRacks(node.parent.node, nextVisited);
    }
    if (node.kind === 'fillet' || node.kind === 'chamfer') {
      if (node.parent.side !== 'solid') return [];
      return collectBodyRacks(node.parent.node, nextVisited).map((r) => ({
        ...r,
        hasEdgeModifier: true,
      }));
    }
    return [];
  };

  const cleanCoord = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);
  const cleanVec3 = (v: readonly [number, number, number]): [number, number, number] => [
    cleanCoord(v[0]),
    cleanCoord(v[1]),
    cleanCoord(v[2]),
  ];

  const resolvedGears: ResolvedGearInstance[] = [];
  const usedGearIds = new Set<string>();
  if (pendingGearsByExtrudeIdx.size > 0) {
    for (const [bodyId, rec] of emittedBodies) {
      if (rec.partCount && rec.partCount > 1) continue;
      const bodyGears = collectBodyGears(rec.nodeIdx);
      if (bodyGears.length === 0) continue;
      for (const pose of bodyGears) {
        const { prim } = pose;
        const baseId = prim.partPrefix ? `${prim.partPrefix}.${prim.localGearId}` : prim.localGearId;
        let gearId = baseId;
        if (usedGearIds.has(gearId)) {
          let sfx = 2;
          while (usedGearIds.has(`${baseId}_${sfx}`)) sfx++;
          gearId = `${baseId}_${sfx}`;
        }
        usedGearIds.add(gearId);
        const phaseRad = (prim.localPhaseDeg * Math.PI) / 180;
        const c = Math.cos(phaseRad);
        const s = Math.sin(phaseRad);
        const tooth0Dir = normalize3([
          pose.xAxis[0] * c + pose.yAxis[0] * s,
          pose.xAxis[1] * c + pose.yAxis[1] * s,
          pose.xAxis[2] * c + pose.yAxis[2] * s,
        ]);
        resolvedGears.push({
          id: gearId,
          partName: prim.partPrefix ?? bodyId,
          bodyId,
          prim,
          teeth: prim.teeth,
          module: prim.module,
          height: prim.height,
          pitchRadius: 0.5 * prim.teeth * prim.module,
          internal: prim.internal,
          explicitPhase: prim.explicitPhase,
          center: cleanVec3(pose.center),
          axis: cleanVec3(pose.axis),
          tooth0Dir,
          canRotateSketchInPlace: !(bodyGears.length === 1 && pose.hasEdgeModifier),
        });
      }
    }
  }

  const resolvedRacks: ResolvedRackInstance[] = [];
  const usedRackIds = new Set<string>();
  if (pendingRacksByExtrudeIdx.size > 0) {
    for (const [bodyId, rec] of emittedBodies) {
      if (rec.partCount && rec.partCount > 1) continue;
      const bodyRacks = collectBodyRacks(rec.nodeIdx);
      if (bodyRacks.length === 0) continue;
      for (const pose of bodyRacks) {
        const { prim } = pose;
        const baseId = prim.partPrefix ? `${prim.partPrefix}.${prim.localRackId}` : prim.localRackId;
        let rackId = baseId;
        if (usedRackIds.has(rackId)) {
          let sfx = 2;
          while (usedRackIds.has(`${baseId}_${sfx}`)) sfx++;
          rackId = `${baseId}_${sfx}`;
        }
        usedRackIds.add(rackId);
        resolvedRacks.push({
          id: rackId,
          partName: prim.partPrefix ?? bodyId,
          bodyId,
          prim,
          teeth: prim.teeth,
          module: prim.module,
          height: prim.height,
          length: prim.teeth * Math.PI * prim.module,
          explicitPhase: prim.explicitPhase,
          center: cleanVec3(pose.center),
          pitchDir: cleanVec3(pose.pitchDir),
          toothUpDir: cleanVec3(pose.toothUpDir),
          axis: cleanVec3(pose.axis),
          canRebuildInPlace: !(bodyRacks.length === 1 && pose.hasEdgeModifier),
        });
      }
    }
  }

  const gearAdj: number[][] = Array.from({ length: resolvedGears.length }, () => []);
  const meshingPairs: [number, number][] = [];
  for (let i = 0; i < resolvedGears.length; i++) {
    const gi = resolvedGears[i];
    for (let j = i + 1; j < resolvedGears.length; j++) {
      const gj = resolvedGears[j];
      if (gi.internal && gj.internal) continue;
      if (Math.abs(gi.module - gj.module) > 1e-3 * Math.max(1, gi.module)) continue;
      if (Math.abs(dot3(gi.axis, gj.axis)) < 1 - 1e-4) continue;
      const n = gi.axis;
      const cProjI = dot3(gi.center, n);
      const cProjJ = dot3(gj.center, n);
      const zMinI = cProjI - gi.height / 2;
      const zMaxI = cProjI + gi.height / 2;
      const zMinJ = cProjJ - gj.height / 2;
      const zMaxJ = cProjJ + gj.height / 2;
      const axialOverlap = Math.min(zMaxI, zMaxJ) - Math.max(zMinI, zMinJ);
      if (axialOverlap < 0.2 * Math.min(gi.height, gj.height)) continue;
      if (Math.abs(cProjJ - cProjI) > 0.8 * (gi.height + gj.height)) continue;
      const dx = gj.center[0] - gi.center[0];
      const dy = gj.center[1] - gi.center[1];
      const dz = gj.center[2] - gi.center[2];
      const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
      const ipx = dx - axialDelta * n[0];
      const ipy = dy - axialDelta * n[1];
      const ipz = dz - axialDelta * n[2];
      const dPerp = Math.hypot(ipx, ipy, ipz);
      let dNominal: number;
      if (gi.internal !== gj.internal) {
        const rGear = gi.internal ? gi : gj;
        const pGear = gi.internal ? gj : gi;
        if (rGear.teeth <= pGear.teeth + 2) continue;
        dNominal = rGear.pitchRadius - pGear.pitchRadius;
      } else {
        dNominal = gi.pitchRadius + gj.pitchRadius;
      }
      if (dPerp <= 1e-6 || Math.abs(dPerp - dNominal) > 0.22 * Math.max(gi.module, gj.module)) continue;
      gearAdj[i].push(j);
      gearAdj[j].push(i);
      meshingPairs.push([i, j]);
    }
  }

  const meshingGearRackPairs: [number, number][] = [];
  for (let giIdx = 0; giIdx < resolvedGears.length; giIdx++) {
    const g = resolvedGears[giIdx];
    if (g.internal) continue;
    for (let rkIdx = 0; rkIdx < resolvedRacks.length; rkIdx++) {
      const rk = resolvedRacks[rkIdx];
      if (Math.abs(g.module - rk.module) > 1e-3 * Math.max(1, g.module)) continue;
      if (Math.abs(dot3(g.axis, rk.axis)) < 1 - 1e-4) continue;
      const n = rk.axis;
      const cProjG = dot3(g.center, n);
      const cProjR = dot3(rk.center, n);
      const axialOverlap =
        Math.min(cProjG + g.height / 2, cProjR + rk.height / 2) -
        Math.max(cProjG - g.height / 2, cProjR - rk.height / 2);
      if (axialOverlap < 0.2 * Math.min(g.height, rk.height)) continue;
      const rel: [number, number, number] = [
        g.center[0] - rk.center[0],
        g.center[1] - rk.center[1],
        g.center[2] - rk.center[2],
      ];
      const dUp = dot3(rel, rk.toothUpDir);
      if (Math.abs(dUp - g.pitchRadius) > 0.22 * Math.max(g.module, rk.module)) continue;
      const xProj = dot3(rel, rk.pitchDir);
      if (Math.abs(xProj) > rk.length / 2 + 0.25 * g.pitchRadius) continue;
      meshingGearRackPairs.push([giIdx, rkIdx]);
    }
  }

  const pushWorldAxisPivotRotation = (
    startIdx: number,
    unitNormal: readonly [number, number, number],
    angleDeg: number,
    pivot: readonly [number, number, number],
  ): number => {
    if (Math.abs(unitNormal[0]) >= 1 - 1e-6) {
      const sign = unitNormal[0] >= 0 ? 1 : -1;
      return pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'x',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    if (Math.abs(unitNormal[1]) >= 1 - 1e-6) {
      const sign = unitNormal[1] >= 0 ? 1 : -1;
      return pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'y',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    if (Math.abs(unitNormal[2]) >= 1 - 1e-6) {
      const sign = unitNormal[2] >= 0 ? 1 : -1;
      return pushNode({
        kind: 'rotate',
        parent: { node: startIdx, side: 'solid' },
        axis: 'z',
        angle: sign * angleDeg,
        pivot: [pivot[0], pivot[1], pivot[2]],
      });
    }
    const rotMat = axisAngleToMat3(unitNormal, angleDeg);
    const euler = mat3ToEulerXYZ(rotMat);
    const shiftedIdx = applyTransforms(startIdx, [0, 0, 0], [-pivot[0], -pivot[1], -pivot[2]]);
    return applyTransforms(shiftedIdx, euler, [pivot[0], pivot[1], pivot[2]]);
  };

  const applyGearPhaseDelta = (
    gj: ResolvedGearInstance,
    unitNormal: readonly [number, number, number],
    deltaDeg: number,
  ): void => {
    if (Math.abs(deltaDeg) <= 1e-5) return;
    gj.tooth0Dir = normalize3(rodriguesRotate3(gj.tooth0Dir, unitNormal, deltaDeg));
    if (gj.canRotateSketchInPlace) {
      const axisSign = dot3(gj.axis, unitNormal) >= 0 ? 1 : -1;
      gj.prim.localPhaseDeg = normalizeAngle180(gj.prim.localPhaseDeg + axisSign * deltaDeg);
      if (gj.internal) {
        const rebuilt = buildInternalInvoluteGearHoleSegments(
          gj.teeth,
          gj.module,
          gj.prim.pressureAngle,
          gj.prim.localPhaseDeg,
        );
        const skNode = nodes[gj.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'circle' }>;
        nodes[gj.prim.sketchIdx] = { ...skNode, holes: [rebuilt.segments] };
      } else {
        const rebuilt = buildInvoluteGearLoopSegments(
          gj.teeth,
          gj.module,
          gj.prim.pressureAngle,
          gj.prim.localPhaseDeg,
        );
        const skNode = nodes[gj.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>;
        nodes[gj.prim.sketchIdx] = { ...skNode, segments: rebuilt.segments };
      }
    } else {
      const bodyRec = emittedBodies.get(gj.bodyId);
      if (bodyRec) {
        bodyRec.nodeIdx = pushWorldAxisPivotRotation(bodyRec.nodeIdx, unitNormal, deltaDeg, gj.center);
      }
    }
  };

  // Unified Bipartite/General Gear + Rack Spanning-Tree Phase BFS:
  // Nodes 0 .. G-1 are gears (`resolvedGears`); nodes G .. G+R-1 are racks (`resolvedRacks`).
  const G = resolvedGears.length;
  const R = resolvedRacks.length;
  if ((meshingPairs.length > 0 || meshingGearRackPairs.length > 0) && errors.length === 0) {
    const unifiedAdj: number[][] = Array.from({ length: G + R }, () => []);
    for (const [i, j] of meshingPairs) {
      unifiedAdj[i].push(j);
      unifiedAdj[j].push(i);
    }
    for (const [gIdx, rkIdx] of meshingGearRackPairs) {
      const rNode = G + rkIdx;
      unifiedAdj[gIdx].push(rNode);
      unifiedAdj[rNode].push(gIdx);
    }

    const isPinnedNode = (nodeId: number): boolean => {
      if (nodeId < G) {
        return resolvedGears[nodeId].explicitPhase;
      }
      const rk = resolvedRacks[nodeId - G];
      return rk.explicitPhase || !rk.canRebuildInPlace;
    };

    const nodeTeethWeight = (nodeId: number): number =>
      nodeId < G ? resolvedGears[nodeId].teeth : resolvedRacks[nodeId - G].teeth;

    const compVisited = new Uint8Array(G + R);
    const phaseAligned = new Uint8Array(G + R);
    for (let seed = 0; seed < G + R; seed++) {
      if (compVisited[seed] || unifiedAdj[seed].length === 0) continue;
      const comp: number[] = [];
      const cQueue: number[] = [seed];
      compVisited[seed] = 1;
      for (let qh = 0; qh < cQueue.length; qh++) {
        const u = cQueue[qh];
        comp.push(u);
        for (const v of unifiedAdj[u]) {
          if (!compVisited[v]) {
            compVisited[v] = 1;
            cQueue.push(v);
          }
        }
      }

      const pinnedRoots = comp.filter(isPinnedNode);
      const bfsQueue: number[] = [];
      if (pinnedRoots.length > 0) {
        for (const rIdx of pinnedRoots) {
          phaseAligned[rIdx] = 1;
          bfsQueue.push(rIdx);
        }
      } else {
        let bestRoot = comp[0];
        for (let k = 1; k < comp.length; k++) {
          const cand = comp[k];
          const degDiff = unifiedAdj[cand].length - unifiedAdj[bestRoot].length;
          if (degDiff > 0) {
            bestRoot = cand;
          } else if (degDiff === 0) {
            const teethDiff = nodeTeethWeight(cand) - nodeTeethWeight(bestRoot);
            if (teethDiff > 0 || (teethDiff === 0 && cand < bestRoot)) {
              bestRoot = cand;
            }
          }
        }
        phaseAligned[bestRoot] = 1;
        bfsQueue.push(bestRoot);
      }

      for (let qh = 0; qh < bfsQueue.length; qh++) {
        const u = bfsQueue[qh];
        if (u < G) {
          const gi = resolvedGears[u];
          const n = gi.axis;
          const { ex, ey } = buildOrthonormalPlaneBasis(n);
          const phiI = (Math.atan2(dot3(gi.tooth0Dir, ey), dot3(gi.tooth0Dir, ex)) * 180) / Math.PI;
          for (const v of unifiedAdj[u]) {
            if (phaseAligned[v]) continue;
            phaseAligned[v] = 1;
            bfsQueue.push(v);
            if (v < G) {
              // Gear -> Gear
              const gj = resolvedGears[v];
              const phiJ = (Math.atan2(dot3(gj.tooth0Dir, ey), dot3(gj.tooth0Dir, ex)) * 180) / Math.PI;
              let phiJTarget: number;
              if (gi.internal !== gj.internal) {
                const rGear = gi.internal ? gi : gj;
                const pGear = gi.internal ? gj : gi;
                const dxRP = pGear.center[0] - rGear.center[0];
                const dyRP = pGear.center[1] - rGear.center[1];
                const dzRP = pGear.center[2] - rGear.center[2];
                const axialRP = dxRP * n[0] + dyRP * n[1] + dzRP * n[2];
                const inPlaneRP: [number, number, number] = [
                  dxRP - axialRP * n[0],
                  dyRP - axialRP * n[1],
                  dzRP - axialRP * n[2],
                ];
                const thetaRP = (Math.atan2(dot3(inPlaneRP, ey), dot3(inPlaneRP, ex)) * 180) / Math.PI;
                if (gi.internal) {
                  phiJTarget = thetaRP - (gi.teeth / gj.teeth) * (thetaRP - phiI) + 180 / gj.teeth;
                } else {
                  phiJTarget = thetaRP - (gi.teeth / gj.teeth) * (thetaRP - phiI) - 180 / gj.teeth;
                }
              } else {
                const dx = gj.center[0] - gi.center[0];
                const dy = gj.center[1] - gi.center[1];
                const dz = gj.center[2] - gi.center[2];
                const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
                const inPlane: [number, number, number] = [
                  dx - axialDelta * n[0],
                  dy - axialDelta * n[1],
                  dz - axialDelta * n[2],
                ];
                const thetaIJ = (Math.atan2(dot3(inPlane, ey), dot3(inPlane, ex)) * 180) / Math.PI;
                phiJTarget = thetaIJ + 180 + (gi.teeth / gj.teeth) * (thetaIJ - phiI) - 180 / gj.teeth;
              }
              const deltaDeg = normalizeHalfPitchDeg(phiJTarget - phiJ, gj.teeth);
              applyGearPhaseDelta(gj, n, deltaDeg);
            } else {
              // Gear -> Rack (`v >= G`, unvisited so `!rk.explicitPhase && rk.canRebuildInPlace`)
              const rk = resolvedRacks[v - G];
              const contactDir: [number, number, number] = [
                -rk.toothUpDir[0],
                -rk.toothUpDir[1],
                -rk.toothUpDir[2],
              ];
              const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
              const tangentDir = cross3(n, contactDir);
              const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
              const xProj = dot3(
                [gi.center[0] - rk.center[0], gi.center[1] - rk.center[1], gi.center[2] - rk.center[2]],
                rk.pitchDir,
              );
              const p = Math.PI * rk.module;
              const xMin = -rk.length / 2;
              const deltaUG = (phiI - thetaContact) / (360 / gi.teeth);
              const targetPhaseMm = normalizeHalfPitchMm(xProj - xMin + sDir * deltaUG * p, p);
              if (Math.abs(normalizeHalfPitchMm(targetPhaseMm - rk.prim.localPhaseMm, p)) > 1e-5) {
                rk.prim.localPhaseMm = targetPhaseMm;
                const rebuiltPts = buildInvoluteRackPolygonPoints(
                  rk.teeth,
                  rk.module,
                  rk.prim.baseH,
                  rk.prim.pressureAngle,
                  rk.prim.localPhaseMm,
                );
                const skNode = nodes[rk.prim.sketchIdx] as Extract<ModelNode, { kind: 'sketch'; profile: 'polygon' }>;
                nodes[rk.prim.sketchIdx] = { ...skNode, points: rebuiltPts };
              }
            }
          }
        } else {
          // Rack -> Gear (`u >= G`, every neighbor `v` of a rack is an external gear `v < G`)
          const rk = resolvedRacks[u - G];
          const p = Math.PI * rk.module;
          const xMin = -rk.length / 2;
          const contactDir: [number, number, number] = [
            -rk.toothUpDir[0],
            -rk.toothUpDir[1],
            -rk.toothUpDir[2],
          ];
          for (const v of unifiedAdj[u]) {
            if (phaseAligned[v]) continue;
            phaseAligned[v] = 1;
            bfsQueue.push(v);
            const g = resolvedGears[v];
            const n = g.axis;
            const { ex, ey } = buildOrthonormalPlaneBasis(n);
            const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
            const phiG = (Math.atan2(dot3(g.tooth0Dir, ey), dot3(g.tooth0Dir, ex)) * 180) / Math.PI;
            const tangentDir = cross3(n, contactDir);
            const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
            const xProj = dot3(
              [g.center[0] - rk.center[0], g.center[1] - rk.center[1], g.center[2] - rk.center[2]],
              rk.pitchDir,
            );
            const deltaU = sDir * ((xMin + rk.prim.localPhaseMm - xProj) / p);
            const phiGTarget = thetaContact + deltaU * (360 / g.teeth);
            const deltaDeg = normalizeHalfPitchDeg(phiGTarget - phiG, g.teeth);
            applyGearPhaseDelta(g, n, deltaDeg);
          }
        }
      }
    }

    // Verify all gear-gear meshing residuals (emits warnings only on over-constrained cycles or conflicting explicit phases)
    for (const [i, j] of meshingPairs) {
      const gi = resolvedGears[i];
      const gj = resolvedGears[j];
      const n = gi.axis;
      const { ex, ey } = buildOrthonormalPlaneBasis(n);
      const phiI = (Math.atan2(dot3(gi.tooth0Dir, ey), dot3(gi.tooth0Dir, ex)) * 180) / Math.PI;
      const phiJ = (Math.atan2(dot3(gj.tooth0Dir, ey), dot3(gj.tooth0Dir, ex)) * 180) / Math.PI;
      let residual: number;
      if (gi.internal !== gj.internal) {
        const rGear = gi.internal ? gi : gj;
        const pGear = gi.internal ? gj : gi;
        const phiR = gi.internal ? phiI : phiJ;
        const phiP = gi.internal ? phiJ : phiI;
        const dxRP = pGear.center[0] - rGear.center[0];
        const dyRP = pGear.center[1] - rGear.center[1];
        const dzRP = pGear.center[2] - rGear.center[2];
        const axialRP = dxRP * n[0] + dyRP * n[1] + dzRP * n[2];
        const inPlaneRP: [number, number, number] = [
          dxRP - axialRP * n[0],
          dyRP - axialRP * n[1],
          dzRP - axialRP * n[2],
        ];
        const thetaRP = (Math.atan2(dot3(inPlaneRP, ey), dot3(inPlaneRP, ex)) * 180) / Math.PI;
        const uR = (thetaRP - phiR) / (360 / rGear.teeth);
        const uP = (thetaRP - phiP) / (360 / pGear.teeth);
        const diffMinusHalf = uR - uP - 0.5;
        residual = diffMinusHalf - Math.round(diffMinusHalf);
      } else {
        const dx = gj.center[0] - gi.center[0];
        const dy = gj.center[1] - gi.center[1];
        const dz = gj.center[2] - gi.center[2];
        const axialDelta = dx * n[0] + dy * n[1] + dz * n[2];
        const inPlane: [number, number, number] = [
          dx - axialDelta * n[0],
          dy - axialDelta * n[1],
          dz - axialDelta * n[2],
        ];
        const thetaIJ = (Math.atan2(dot3(inPlane, ey), dot3(inPlane, ex)) * 180) / Math.PI;
        const uI = (thetaIJ - phiI) / (360 / gi.teeth);
        const uJ = (thetaIJ + 180 - phiJ) / (360 / gj.teeth);
        const sumMinusHalf = uI + uJ - 0.5;
        residual = sumMinusHalf - Math.round(sumMinusHalf);
      }
      if (Math.abs(residual) > 1e-3) {
        warnings.push(
          `Gear mesh phase mismatch between "${gi.id}" (teeth=${gi.teeth}) and "${gj.id}" (teeth=${gj.teeth}): closed-loop or explicit-phase tooth offset residual is ${(residual * 100).toFixed(1)}% of a pitch.`,
        );
      }
    }

    // Verify all gear-rack meshing residuals
    for (const [gIdx, rkIdx] of meshingGearRackPairs) {
      const g = resolvedGears[gIdx];
      const rk = resolvedRacks[rkIdx];
      const n = g.axis;
      const { ex, ey } = buildOrthonormalPlaneBasis(n);
      const contactDir: [number, number, number] = [-rk.toothUpDir[0], -rk.toothUpDir[1], -rk.toothUpDir[2]];
      const thetaContact = (Math.atan2(dot3(contactDir, ey), dot3(contactDir, ex)) * 180) / Math.PI;
      const phiG = (Math.atan2(dot3(g.tooth0Dir, ey), dot3(g.tooth0Dir, ex)) * 180) / Math.PI;
      const tangentDir = cross3(n, contactDir);
      const sDir = dot3(tangentDir, rk.pitchDir) >= 0 ? 1 : -1;
      const xProj = dot3(
        [g.center[0] - rk.center[0], g.center[1] - rk.center[1], g.center[2] - rk.center[2]],
        rk.pitchDir,
      );
      const p = Math.PI * rk.module;
      const xMin = -rk.length / 2;
      const deltaUG = (phiG - thetaContact) / (360 / g.teeth);
      const targetPhaseMm = normalizeHalfPitchMm(xProj - xMin + sDir * deltaUG * p, p);
      const phaseResidualRatio = normalizeHalfPitchMm(rk.prim.localPhaseMm - targetPhaseMm, p) / p;
      if (Math.abs(phaseResidualRatio) > 1e-3) {
        warnings.push(
          `Gear-rack mesh phase mismatch between "${g.id}" (teeth=${g.teeth}) and "${rk.id}" (teeth=${rk.teeth}): tooth offset residual is ${(phaseResidualRatio * 100).toFixed(1)}% of a pitch.`,
        );
      }
    }
  }

  const findGearForPartRef = (partRef: string): ResolvedGearInstance | undefined =>
    resolvedGears.find((g) => g.id === partRef || g.partName === partRef || g.bodyId === partRef);

  const VALID_MATE_KEYS: ReadonlySet<string> = new Set(['axis', 'at', 'limits', 'ratio']);

  // Validate assembly `mate` declarations (top-level and expanded subassembly mates) against emitted parts & bodies.
  const validPartRefs = new Set<string>([...partsList, ...emittedBodies.keys(), ...resolvedGears.map((g) => g.id)]);
  for (const { lineNo, text, prefix, parentRot, parentAt } of rawMateLines) {
    try {
      const m = text.match(/^mate\s+([A-Za-z_][A-Za-z0-9_-]*)\s+([A-Za-z_][A-Za-z0-9_-]*)\s+([A-Za-z_][A-Za-z0-9_.-]*)\s+([A-Za-z_][A-Za-z0-9_.-]*)\b(.*)$/i);
      if (!m) {
        throw new Error('Invalid mate syntax (expected mate <id> <fastened|revolute|slider|cylindrical|gear> <partA> <partB> [ratio=<expr>] [axis=x|y|z] [at=[x,y,z]] [limits=[min,max]])');
      }
      const [, rawId, kindRaw, rawPartA, rawPartB, rest] = m;
      const id = prefix ? `${prefix}.${rawId}` : rawId;
      const partA = prefix ? `${prefix}.${rawPartA}` : rawPartA;
      const partB = prefix ? `${prefix}.${rawPartB}` : rawPartB;
      const kind = kindRaw.toLowerCase() as BarocadMateKind;
      if (!VALID_MATE_KINDS.has(kind)) {
        throw new Error(`Invalid mate kind "${kindRaw}" (expected fastened | revolute | slider | cylindrical | gear)`);
      }
      if (!validPartRefs.has(partA)) {
        throw new Error(`Unknown part "${partA}" in mate "${id}"`);
      }
      if (!validPartRefs.has(partB)) {
        throw new Error(`Unknown part "${partB}" in mate "${id}"`);
      }
      if (partA === partB) {
        throw new Error(`mate "${id}" cannot connect part "${partA}" to itself`);
      }
      const kv = parseKvArgs(rest);
      assertAllowedKvKeys(kv, VALID_MATE_KEYS, 'mate');
      let axis: 'x' | 'y' | 'z' | undefined;
      if (kv.axis !== undefined) {
        const a = kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') {
          throw new Error(`Invalid mate axis "${kv.axis}" (expected x | y | z)`);
        }
        axis = parentRot ? rotatePrincipalAxis(a, parentRot) : a;
      }
      let at = kv.at !== undefined ? parseVec3(kv.at, env, [0, 0, 0]) : undefined;
      if (at && parentRot && parentAt) {
        const rotatedAt = rotateEulerXYZ(at, parentRot);
        at = [rotatedAt[0] + parentAt[0], rotatedAt[1] + parentAt[1], rotatedAt[2] + parentAt[2]];
      }
      let limits: readonly [number, number] | undefined;
      if (kv.limits !== undefined) {
        if (kind === 'gear') {
          throw new Error('gear mate does not support limits=[min,max]');
        }
        const [minVal, maxVal] = parseVec2(kv.limits, env);
        if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || !(minVal < maxVal)) {
          throw new Error(`Invalid mate limits "${kv.limits}" (expected [min, max] with min < max)`);
        }
        limits = [minVal, maxVal];
      }
      let ratio: number | undefined;
      if (kv.ratio !== undefined) {
        if (kind !== 'gear') {
          throw new Error(`Option "ratio" is only valid on gear mates (got "${kind}")`);
        }
        const rVal = evaluateBarocadExpr(kv.ratio, env);
        if (!Number.isFinite(rVal) || Math.abs(rVal) <= 1e-9) {
          throw new Error(`Invalid gear mate ratio "${kv.ratio}" (expected non-zero finite number)`);
        }
        ratio = rVal;
      } else if (kind === 'gear') {
        const gA = findGearForPartRef(partA);
        const gB = findGearForPartRef(partB);
        if (gA && gB) {
          const axisSign = dot3(gA.axis, gB.axis) >= 0 ? 1 : -1;
          const senseSign = gA.internal !== gB.internal ? 1 : -1;
          ratio = senseSign * axisSign * (gA.teeth / gB.teeth);
        } else {
          ratio = -1;
        }
      }
      matesList.push({
        id,
        kind,
        partA,
        partB,
        ...(axis ? { axis } : {}),
        ...(at ? { at } : {}),
        ...(limits ? { limits } : {}),
        ...(ratio !== undefined ? { ratio } : {}),
      });
    } catch (err) {
      errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Validate simulation `study <name>:` blocks.
  for (const sb of studyBlocks) {
    let material: BarocadStudyMaterial | undefined;
    const fixes: BarocadFaceDirection[] = [];
    const loads: BarocadStudyLoadSpec[] = [];
    for (const { lineNo, text } of sb.bodyLines) {
      try {
        const matMatch = text.match(/^material\s+([A-Za-z_][A-Za-z0-9_-]*)$/i);
        if (matMatch) {
          const cand = matMatch[1].toLowerCase() as BarocadStudyMaterial;
          if (!VALID_STUDY_MATERIALS.has(cand)) {
            throw new Error(`Invalid study material "${matMatch[1]}" (expected steel | aluminum | pla | abs | titanium | carbon)`);
          }
          material = cand;
          continue;
        }
        const fixMatch = text.match(/^fix\s+([A-Za-z]+)$/i);
        if (fixMatch) {
          const face = fixMatch[1].toLowerCase() as BarocadFaceDirection;
          if (!VALID_FACE_DIRECTIONS.has(face)) {
            throw new Error(`Invalid study fix face "${fixMatch[1]}" (expected top | bottom | front | back | left | right)`);
          }
          if (!fixes.includes(face)) fixes.push(face);
          continue;
        }
        const loadMatch = text.match(/^load\s+(.+?)\s+on\s+([A-Za-z]+)\b(.*)$/i);
        if (loadMatch) {
          const [, forceRaw, faceRaw, rest] = loadMatch;
          const forceN = evaluateBarocadExpr(forceRaw.trim(), env);
          if (!Number.isFinite(forceN) || forceN <= 0) {
            throw new Error(`study load requires positive finite forceN, got "${forceRaw.trim()}"`);
          }
          const on = faceRaw.toLowerCase() as BarocadFaceDirection;
          if (!VALID_FACE_DIRECTIONS.has(on)) {
            throw new Error(`Invalid study load face "${faceRaw}" (expected top | bottom | front | back | left | right)`);
          }
          const kv = parseKvArgs(rest);
          let dir: readonly [number, number, number] | undefined;
          if (kv.dir !== undefined) {
            const v = parseVec3(kv.dir, env, [0, 0, 0]);
            if (Math.hypot(v[0], v[1], v[2]) <= 1e-9) {
              throw new Error('study load dir=[dx,dy,dz] must be non-zero');
            }
            dir = v;
          }
          loads.push({ forceN, on, ...(dir ? { dir } : {}) });
          continue;
        }
        throw new Error(`Unrecognized study statement "${text}"`);
      } catch (err) {
        errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    studiesList.push({
      name: sb.name,
      ...(material ? { material } : {}),
      fixes,
      loads,
    });
  }

  if (errors.length > 0) return { ok: false, errors, kernelErrors };
  if (nodes.length === 0) {
    const msg = 'BaroCAD script produced no 3D geometry nodes.';
    return { ok: false, errors: [msg], kernelErrors: [msg] };
  }

  const base = emptyDoc();
  base.parameters = { ...paramEnv };
  base.nodes = nodes;
  const doc = prefixDoc(base, nodes.length);
  const bodyLooks: Record<string, { name: string; color?: string }> = {};
  const bodyAppearances: Record<string, BarocadBodyAppearanceSpec> = {};
  let expectedBodyCount = 0;
  for (const [id, rec] of emittedBodies) {
    const sides: readonly ('solid' | `part${number}`)[] = rec.partCount && rec.partCount > 1
      ? Array.from({ length: rec.partCount }, (_, k) => `part${k}` as const)
      : ['solid'];
    expectedBodyCount += sides.length;
    for (let k = 0; k < sides.length; k++) {
      const side = sides[k];
      const key = bodyKey({ node: rec.nodeIdx, side }, doc.nodes);
      const label = sides.length > 1 ? `${id}_${k + 1}` : id;
      bodyLooks[key] = { name: label, ...(rec.color ? { color: rec.color } : {}) };
      if (rec.material) {
        bodyAppearances[key] = {
          color: rec.color ?? rec.material.base,
          ...(rec.material.metalness !== undefined ? { metallic: rec.material.metalness } : {}),
          ...(rec.material.roughness !== undefined ? { roughness: rec.material.roughness } : {}),
          ...(rec.material.opacity !== undefined ? { opacity: rec.material.opacity } : {}),
          ...(rec.material.clearcoat !== undefined ? { clearcoat: rec.material.clearcoat } : {}),
          ...(rec.material.emissive !== undefined ? { emissive: rec.material.emissive } : {}),
        };
      }
    }
  }
  if (Object.keys(bodyLooks).length > 0) doc.bodies = bodyLooks;

  const gearBodyKeys: string[] = resolvedGears.map((g) => {
    const rec = emittedBodies.get(g.bodyId)!;
    return bodyKey({ node: rec.nodeIdx, side: 'solid' }, doc.nodes);
  });
  const gearsList: BarocadGearInstanceSpec[] = resolvedGears.map((g, i) => {
    const meshingWith: BarocadGearMeshingPeerSpec[] = gearAdj[i].map((j) => {
      const peer = resolvedGears[j];
      const axisSign = dot3(g.axis, peer.axis) >= 0 ? 1 : -1;
      const senseSign = g.internal !== peer.internal ? 1 : -1;
      return {
        id: peer.id,
        bodyKey: gearBodyKeys[j],
        ratio: senseSign * axisSign * (g.teeth / peer.teeth),
      };
    });
    return {
      id: g.id,
      partName: g.partName,
      bodyKey: gearBodyKeys[i],
      teeth: g.teeth,
      module: g.module,
      pitchRadius: g.pitchRadius,
      internal: g.internal,
      center: g.center,
      axis: g.axis,
      meshingWith,
    };
  });

  if (Object.keys(bodyAppearances).length > 0) {
    renderSpec = { ...(renderSpec ?? {}), bodyAppearances };
  }

  // Attach render settings & section views onto StudioDoc so Studio Try It and decompileStudioDocToBarocad stay in sync.
  if (renderSpec) {
    const renderMaterialsMeta: Record<string, string> = {};
    const appearances: RenderSettings['appearances'] = {};
    if (renderSpec.bodyAppearances) {
      for (const [bKey, app] of Object.entries(renderSpec.bodyAppearances)) {
        appearances[bKey] = {
          color: app.color as Hex,
          metallic: app.metallic ?? 0.1,
          roughness: app.roughness ?? 0.35,
          opacity: app.opacity ?? 1,
          ...(app.clearcoat !== undefined ? { clearcoat: app.clearcoat } : {}),
        };
        if (app.emissive) {
          renderMaterialsMeta[`barocad:emissive:${bKey}`] = app.emissive;
        }
      }
    }
    if (renderSpec.look) renderMaterialsMeta['barocad:look'] = renderSpec.look;
    if (renderSpec.rim !== undefined) renderMaterialsMeta['barocad:rim'] = String(renderSpec.rim);
    if (renderSpec.camera) renderMaterialsMeta['barocad:camera'] = renderSpec.camera;
    if (renderSpec.cameraPos) renderMaterialsMeta['barocad:cameraPos'] = renderSpec.cameraPos.join(',');
    if (renderSpec.cameraTarget) renderMaterialsMeta['barocad:cameraTarget'] = renderSpec.cameraTarget.join(',');
    if (renderSpec.turntable) {
      renderMaterialsMeta['barocad:turntable'] = renderSpec.turntable.enabled ? 'true' : 'false';
      if (renderSpec.turntable.seconds !== undefined) {
        renderMaterialsMeta['barocad:turntableSeconds'] = String(renderSpec.turntable.seconds);
      }
    }
    if (renderSpec.output) {
      renderMaterialsMeta['barocad:output'] = renderSpec.output.format
        ? `${renderSpec.output.resolution}:${renderSpec.output.format}`
        : renderSpec.output.resolution;
    }
    const bgHex = (renderSpec.background ?? '#0f172a') as Hex;
    doc.render = {
      version: 1,
      appearances,
      defaultAppearance: {
        color: '#94a3b8',
        metallic: 0.1,
        roughness: renderSpec.roughness ?? 0.35,
        opacity: 1,
      },
      lights: [],
      environment: {
        top: bgHex,
        bottom: '#0f172a',
        ambient: 0.4,
        exposure: renderSpec.exposure ?? 1.0,
        toneMapping: 'aces',
        occlusion: true,
        ground: renderSpec.groundShadow ?? true,
        grid: false,
        edges: false,
      },
      camera: renderSpec.fov !== undefined || renderSpec.cameraTarget !== undefined
        ? {
            target: renderSpec.cameraTarget ? [renderSpec.cameraTarget[0], renderSpec.cameraTarget[1], renderSpec.cameraTarget[2]] : [0, 0, 0],
            distance: 200,
            yaw: 45,
            pitch: 30,
            fovY: renderSpec.fov ?? 45,
            ortho: false,
          }
        : null,
      materials: renderMaterialsMeta,
      scene: renderSpec.look ?? 'studio',
      sceneScale: 1,
      animation: {
        duration: renderSpec.turntable?.seconds ?? 1,
        tracks: {},
        turntable: renderSpec.turntable?.enabled ?? false,
      },
    };
    if (renderSpec.section) {
      const secAxis = renderSpec.section.axis;
      const normal: [number, number, number] = secAxis === 'x' ? [1, 0, 0] : secAxis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const sectionView: SectionView = {
        id: 'barocad-section',
        name: `Section ${secAxis.toUpperCase()}`,
        mode: 'plane',
        active: true,
        planes: [{ axis: secAxis, normal, offset: renderSpec.section.offset }],
      };
      doc.sectionViews = [sectionView];
    }
  }

  // Attach assembly mate metadata onto StudioDoc for direct Studio Try It consumption.
  if (matesList.length > 0) {
    type DocMate = NonNullable<StudioDoc['mates']>[number];
    const docMates: DocMate[] = matesList.map((m) => {
      const mateKind: DocMate['kind'] = m.kind === 'fastened'
        ? 'fastened'
        : m.kind === 'cylindrical'
          ? 'cylindrical'
          : m.kind === 'gear'
            ? 'gear'
            : m.kind === 'revolute'
              ? 'concentric'
              : 'coincident';
      const faceRef = m.axis ? `axis:${m.axis}` : 'origin';
      const expressions: Record<string, string> = { barocadKind: m.kind };
      if (m.limits && m.kind !== 'gear') {
        expressions.limitsMin = String(m.limits[0]);
        expressions.limitsMax = String(m.limits[1]);
      }
      if (m.kind === 'gear' && m.ratio !== undefined) {
        expressions.ratio = String(m.ratio);
      }
      return {
        id: m.id,
        kind: mateKind,
        a: {
          part: m.partA,
          face: faceRef,
          ...(m.at ? { at: { offset: [m.at[0], m.at[1], m.at[2]] } } : {}),
        },
        b: {
          part: m.partB,
          face: faceRef,
        },
        ...(m.kind === 'gear'
          ? {
              ratio: Math.abs(m.ratio ?? 1),
              ...(m.ratio !== undefined && m.ratio > 0 ? { reverse: true } : {}),
            }
          : {}),
        expressions,
      };
    });
    doc.mates = docMates;
  }

  const evalRes = evaluateDoc(doc, 1);
  if (!evalRes.ok || evalRes.bodies.length === 0) {
    const evalErr = !evalRes.ok
      ? formatKernelEvalError(evalRes.error)
      : 'Script evaluated to 0 solid bodies';
    kernelErrors.push(evalErr);
    return { ok: false, errors: [evalErr], kernelErrors };
  }

  // Attach primary simulation study metadata onto StudioDoc when studies are declared.
  if (studiesList.length > 0) {
    const primaryStudy = studiesList[0];
    const primaryBodyKey = evalRes.bodies[0].key;
    const simMaterialMap: Record<BarocadStudyMaterial, SimulationMaterialId> = {
      steel: 'steel-a36',
      aluminum: 'aluminum-6061',
      titanium: 'titanium-ti6al4v',
      abs: 'abs',
      pla: 'abs',
      carbon: 'abs',
    };
    const simDirOf = (dir?: readonly [number, number, number]): SimulationLoadDirection => {
      if (!dir) return 'normal';
      const [dx, dy, dz] = dir;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const az = Math.abs(dz);
      if (ax >= ay && ax >= az) return dx >= 0 ? '+x' : '-x';
      if (ay >= az) return dy >= 0 ? '+y' : '-y';
      return dz >= 0 ? '+z' : '-z';
    };
    const simLoads: SimulationForceLoad[] = primaryStudy.loads.map((ld, idx) => ({
      id: `${primaryStudy.name}_load_${idx + 1}`,
      target: { bodyKey: primaryBodyKey, face: ld.on },
      magnitudeN: ld.forceN,
      direction: simDirOf(ld.dir),
    }));
    doc.simulation = {
      version: 1,
      material: primaryStudy.material ? simMaterialMap[primaryStudy.material] : 'steel-a36',
      fixedFaces: primaryStudy.fixes.map((face) => ({ bodyKey: primaryBodyKey, face })),
      loads: simLoads,
    };
  }

  for (const body of evalRes.bodies) {
    if (!body.mesh || body.mesh.positions.length === 0) {
      kernelErrors.push(`Body "${body.key}" produced an empty tessellated mesh.`);
    } else if (typeof body.volume === 'number' && (!Number.isFinite(body.volume) || body.volume <= 0)) {
      kernelErrors.push(`Body "${body.key}" has non-positive volume (${body.volume}).`);
    }
  }

  if (evalRes.bodies.length < expectedBodyCount) {
    const missing = expectedBodyCount - evalRes.bodies.length;
    const msg = `Expected ${expectedBodyCount} solid bodies but B-Rep kernel produced ${evalRes.bodies.length} (${missing} missing).`;
    kernelErrors.push(msg);
    warnings.push(msg);
  }

  const finalParts = partsList.length > 0 ? partsList : [...emittedBodies.keys()];
  return {
    ok: true,
    doc,
    params,
    parts: finalParts,
    checks,
    materials: materialsList,
    mates: matesList,
    gears: gearsList,
    studies: studiesList,
    ...(renderSpec ? { render: renderSpec } : {}),
    nodeCount: doc.nodes.length,
    evaluatedBodyCount: evalRes.bodies.length,
    warnings,
    kernelErrors,
  };
}

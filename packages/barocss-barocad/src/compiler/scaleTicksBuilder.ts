import { type DocPlane } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  mulMat3Vec3,
  parseKvArgs,
  parseStrictBool,
} from './parseHelpers.js';
import {
  emitPlanarScaleTicks,
  extractHostRotationMatrix,
  mulMat3TransposeVec3,
  type ScaleTicksArcSpec,
} from './scaleTicksPlanarHelper.js';
import {
  buildCurvedCustomLabelIndices,
  computeCustomLabelAnglesDeg,
  formatScaleNumericLabel,
  parseScaleTicksLabelDecimals,
  parseScaleTicksLabelsSpec,
} from './textArcDecalHelper.js';
import {
  VALID_SCALE_TICKS_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

type BrepFace = Brep['faces'][number];

function unquote(raw: string): string {
  const s = raw.trim();
  return (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) ? s.slice(1, -1) : s;
}

function parsePrincipalAxisOpt(raw: string, construct: string): 'x' | 'y' | 'z' {
  const ax = unquote(raw).toLowerCase();
  if (ax === 'x' || ax === 'y' || ax === 'z') return ax;
  throw new Error(`${construct} axis must be x | y | z (got ${raw})`);
}

const MAX_CIRCULAR_COPIES = 512;
const MAX_ENGRAVE_TICKS = 240;
const MIN_TICK_COUNT = 4;
const MAX_TICK_COUNT = 360;
const MAX_SCALE_LABELS = 120;

type GlyphGridPt = readonly [number, number];
interface GlyphContour {
  readonly outer: readonly GlyphGridPt[];
  readonly holes: readonly (readonly GlyphGridPt[])[];
  readonly narrow?: boolean;
}

// Single-contour orthogonal 7-segment glyphs on normalized 4x6 grid (x: 0..3, y: 0..5).
// Outer loops are CCW and holes are CW so each digit emits 1 sketch + 1 extrude + 1 union (instead of 3-7 bar unions).
const GLYPH_CONTOURS: Readonly<Record<string, GlyphContour>> = {
  '0': { outer: [[0, 0], [3, 0], [3, 5], [0, 5]], holes: [[[1, 1], [1, 4], [2, 4], [2, 1]]] },
  '1': { outer: [[2, 0], [3, 0], [3, 5], [2, 5]], holes: [] },
  '2': { outer: [[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [3, 2], [3, 5], [0, 5], [0, 4], [2, 4], [2, 3], [0, 3]], holes: [] },
  '3': { outer: [[0, 0], [3, 0], [3, 5], [0, 5], [0, 4], [2, 4], [2, 3], [0, 3], [0, 2], [2, 2], [2, 1], [0, 1]], holes: [] },
  '4': { outer: [[2, 0], [3, 0], [3, 5], [2, 5], [2, 3], [1, 3], [1, 5], [0, 5], [0, 2], [2, 2]], holes: [] },
  '5': { outer: [[0, 0], [3, 0], [3, 3], [1, 3], [1, 4], [3, 4], [3, 5], [0, 5], [0, 2], [2, 2], [2, 1], [0, 1]], holes: [] },
  '6': { outer: [[0, 0], [3, 0], [3, 3], [1, 3], [1, 4], [3, 4], [3, 5], [0, 5]], holes: [[[1, 1], [1, 2], [2, 2], [2, 1]]] },
  '7': { outer: [[2, 0], [3, 0], [3, 5], [0, 5], [0, 4], [2, 4]], holes: [] },
  '8': { outer: [[0, 0], [3, 0], [3, 5], [0, 5]], holes: [[[1, 1], [1, 2], [2, 2], [2, 1]], [[1, 3], [1, 4], [2, 4], [2, 3]]] },
  '9': { outer: [[0, 0], [3, 0], [3, 5], [0, 5], [0, 2], [2, 2], [2, 1], [0, 1]], holes: [[[1, 3], [1, 4], [2, 4], [2, 3]]] },
  '-': { outer: [[0, 2], [3, 2], [3, 3], [0, 3]], holes: [] },
  '.': { outer: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [], narrow: true },
};

function computeTickAndLabelLayout(
  host: CurvedHostSpec,
  h: number,
  labelSize: number | undefined,
): { tTickStart: number; tLabel?: number; effLabelSize?: number } {
  const cosA = Math.cos(host.halfAngle);
  const slantLen = (host.tMax - host.tMin) / cosA;
  const centeredTickStart = host.tMin + 0.5 * (slantLen - h) * cosA;
  if (labelSize === undefined) {
    return { tTickStart: centeredTickStart };
  }
  const preferredGap = Math.max(0.45, labelSize * 0.30);
  const minGap = 0.20;
  const centeredStartS = 0.5 * (slantLen - h);
  // Keep ticks centered when there is already room for a clean non-overlapping label band on the preferred side.
  if (centeredStartS >= labelSize + preferredGap) {
    return host.kind === 'cone'
      ? {
          tTickStart: centeredTickStart,
          tLabel: host.tMin + (centeredStartS - preferredGap - 0.5 * labelSize) * cosA,
          effLabelSize: labelSize,
        }
      : {
          tTickStart: centeredTickStart,
          tLabel: host.tMin + (centeredStartS + h + preferredGap + 0.5 * labelSize) * cosA,
          effLabelSize: labelSize,
        };
  }
  const avail = slantLen - h;
  // Backward-compatibility fallback for ultra-short full-slant dials (e.g. h=5.2 on slant=5.37).
  if (avail < minGap + 0.6) {
    const sFallback = host.kind === 'cone'
      ? Math.min(slantLen * 0.30, Math.max(0.5 * labelSize, 0.5 * slantLen))
      : slantLen - Math.min(slantLen * 0.30, Math.max(0.5 * labelSize, 0.5 * slantLen));
    const sClamped = Math.max(0.5 * labelSize, Math.min(slantLen - 0.5 * labelSize, sFallback));
    return {
      tTickStart: centeredTickStart,
      tLabel: host.tMin + sClamped * cosA,
      effLabelSize: labelSize,
    };
  }
  const gap = avail >= preferredGap + labelSize ? preferredGap : avail >= minGap + labelSize ? avail - labelSize : minGap;
  const effLabelSize = Math.min(labelSize, Math.max(0.6, avail - gap));
  // Center the combined (tick + gap + label) block inside [tMin, tMax] with strictly disjoint axial spans.
  const margin = Math.max(0, 0.5 * (slantLen - (h + gap + effLabelSize)));
  if (host.kind === 'cone') {
    // Cone: tMin is the smaller-radius upper end (labels), tMax is the wider end (ticks).
    return {
      tTickStart: host.tMin + (margin + effLabelSize + gap) * cosA,
      tLabel: host.tMin + (margin + 0.5 * effLabelSize) * cosA,
      effLabelSize,
    };
  }
  return {
    tTickStart: host.tMin + margin * cosA,
    tLabel: host.tMin + (margin + h + gap + 0.5 * effLabelSize) * cosA,
    effLabelSize,
  };
}

export function defaultScaleTicksMajorEvery(count: number): number {
  if (count % 5 === 0) return 5;
  if (count % 3 === 0) return 3;
  if (count % 4 === 0) return 4;
  if (count % 2 === 0) return 2;
  return Math.min(5, count);
}

function buildLabelDecalIndices(
  ctx: SliceEvaluatorContext,
  host: CurvedHostSpec,
  count: number,
  depth: number,
  labelEvery: number,
  tLabel: number,
  labelSize: number,
  labelMin: number,
  labelMax: number,
  arc: ScaleTicksArcSpec = { startDeg: 0, spanDeg: 360, clockwise: false },
  labelDecimals?: number,
): number[] {
  const { e1, e2 } = host;
  const u = host.axis;
  const c = host.center;
  const cosA = Math.cos(host.halfAngle);
  const sinA = Math.sin(host.halfAngle);
  const tanA = Math.tan(host.halfAngle);
  const isCone = host.kind === 'cone';
  const rLabel = isCone ? host.outerRadius + tLabel * tanA : host.outerRadius;
  const digitW = labelSize * 0.56;
  const charGap = labelSize * 0.22;
  const strokeW = Math.min(Math.max(0.06, labelSize * 0.14), digitW * 0.38, labelSize * 0.24);
  const halfH = 0.5 * labelSize;
  const halfW = 0.5 * digitW;
  const halfS = 0.5 * strokeW;
  const xs = [-halfW, -halfW + strokeW, halfW - strokeW, halfW] as const;
  const ys = [-halfH, -halfH + strokeW, -halfS, halfS, halfH - strokeW, halfH] as const;
  const toLoop = (pts: readonly GlyphGridPt[], xLeft: number, isNarrow: boolean) =>
    pts.map(([gx, gy]) => ({
      kind: 'line' as const,
      start: [xLeft + (isNarrow ? gx * strokeW : xs[gx] + halfW), ys[gy]] as [number, number],
    }));

  const isFullCircle = Math.abs(arc.spanDeg - 360) <= 1e-6;
  const dir = arc.clockwise ? -1 : 1;
  const denom = isFullCircle ? count : count - 1;
  const labelIndices: number[] = [];
  for (let i = 0; i < count; i += labelEvery) labelIndices.push(i);
  if (!isFullCircle && labelIndices.length > 0) {
    const last = labelIndices[labelIndices.length - 1];
    if (last < count - 1 && count - 1 - last >= Math.max(1, Math.ceil(labelEvery * 0.5))) labelIndices.push(count - 1);
  }
  const indices: number[] = [];
  const d0 = 0.02;
  for (const i of labelIndices) {
    const theta = ((arc.startDeg + (dir * arc.spanDeg * i) / denom) * Math.PI) / 180;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * e1.x + sn * e2.x;
    const ry = cs * e1.y + sn * e2.y;
    const rz = cs * e1.z + sn * e2.z;
    const ns = host.normalSign;
    const gx = cosA * u[0] + sinA * rx;
    const gy = cosA * u[1] + sinA * ry;
    const gz = cosA * u[2] + sinA * rz;
    const nx = ns * (cosA * rx - sinA * u[0]);
    const ny = ns * (cosA * ry - sinA * u[1]);
    const nz = ns * (cosA * rz - sinA * u[2]);
    // Vertical cones orient labels upright toward +Z (handling both r1>r2 and reverse-taper r1<r2);
    // horizontal cones (axis=x|y) orient labels radially outward toward the wider rim (+g, upward at 12 o'clock).
    const uRef = host.localAxis ?? u;
    const upSign = isCone ? (Math.abs(uRef[2]) > 0.5 ? (uRef[2] >= 0 ? 1 : -1) : 1) : 1;
    const upVec: Vec3 = { x: gx * upSign, y: gy * upSign, z: gz * upSign };
    const nVec: Vec3 = { x: nx, y: ny, z: nz };
    // Right-reading horizontal axis facing outward normal: cross(upVec, nVec), so yAxis = cross(nVec, xAxis) = upVec.
    const rightVec = normalize3(cross3(upVec, nVec));
    const plane: DocPlane = {
      origin: [
        c[0] + u[0] * tLabel + rx * rLabel + nx * d0,
        c[1] + u[1] * tLabel + ry * rLabel + ny * d0,
        c[2] + u[2] * tLabel + rz * rLabel + nz * d0,
      ],
      normal: [nx, ny, nz],
      xAxis: [rightVec.x, rightVec.y, rightVec.z],
    };
    const text = formatScaleNumericLabel(labelMin + ((labelMax - labelMin) * i) / denom, labelDecimals);
    const widths: number[] = [];
    let totalW = 0;
    for (let ci = 0; ci < text.length; ci++) {
      const glyph = GLYPH_CONTOURS[text[ci]];
      if (!glyph) continue;
      const w = glyph.narrow ? strokeW : digitW;
      widths.push(w);
      totalW += w + (widths.length > 1 ? charGap : 0);
    }
    let cursor = -0.5 * totalW;
    let wi = 0;
    for (let ci = 0; ci < text.length; ci++) {
      const glyph = GLYPH_CONTOURS[text[ci]];
      if (!glyph) continue;
      const w = widths[wi++];
      const segments = toLoop(glyph.outer, cursor, Boolean(glyph.narrow));
      const holes = glyph.holes.map((hl) => toLoop(hl, cursor, Boolean(glyph.narrow)));
      const skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'loop',
        segments,
        ...(holes.length > 0 ? { holes } : {}),
        plane,
      });
      indices.push(ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: depth }));
      cursor += w + charGap;
    }
  }
  return indices;
}

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CurvedHostSpec {
  readonly kind: 'cylinder' | 'cone';
  readonly center: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly localAxis?: readonly [number, number, number];
  readonly e1: Vec3;
  readonly e2: Vec3;
  readonly outerRadius: number;
  readonly halfAngle: number;
  readonly normalSign: 1 | -1;
  readonly minWallThickness?: number;
  readonly tMin: number;
  readonly tMax: number;
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function buildOrthonormalBasis(u: readonly [number, number, number]): { e1: Vec3; e2: Vec3 } {
  const axis: Vec3 = { x: u[0], y: u[1], z: u[2] };
  if (Math.abs(axis.z) < 0.9) {
    // Horizontal/tilted cylinders & cones: anchor 0° (e1) at 12 o'clock (+Z orthogonal to axis), matching emboss face=curved (#6126).
    const e1 = normalize3({ x: -axis.z * axis.x, y: -axis.z * axis.y, z: 1 - axis.z * axis.z });
    return { e1, e2: normalize3(cross3(axis, e1)) };
  }
  const e1 = normalize3(cross3({ x: 1, y: 0, z: 0 }, axis));
  return { e1, e2: normalize3(cross3(axis, e1)) };
}

function factorCopiesWithinLimit(n: number, maxFactor = MAX_CIRCULAR_COPIES): number[] | null {
  if (!Number.isInteger(n) || n < 1) return null;
  if (n === 1) return [];
  if (n <= maxFactor) return [n];
  for (let d = maxFactor; d >= 2; d--) {
    if (n % d === 0) {
      const rest = factorCopiesWithinLimit(n / d, maxFactor);
      if (rest !== null) return [d, ...rest];
    }
  }
  return null;
}

function extractTargetBrep(ctx: SliceEvaluatorContext, targetNodeIdx: number): Brep | null {
  if (targetNodeIdx < 0 || targetNodeIdx >= ctx.nodes.length) return null;
  const cached = ctx.getTargetBrep?.(targetNodeIdx);
  if (cached) return cached;
  const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
  const breps = partBreps(subDoc);
  return breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep ?? null;
}

function collectFaceAxialSpan(
  brep: Brep,
  face: BrepFace,
  origin: Vec3,
  axis: Vec3,
): { tMin: number; tMax: number } | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
      if (!edge) continue;
      for (const vid of edge.vertices) {
        const v = vertexById.get(vid);
        if (!v) continue;
        const t = (v.point[0] - origin.x) * axis.x
          + (v.point[1] - origin.y) * axis.y
          + (v.point[2] - origin.z) * axis.z;
        if (Number.isFinite(t)) {
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
    }
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin <= 1e-6) return null;
  return { tMin, tMax };
}

function principalAxisVec(axis: 'x' | 'y' | 'z'): Vec3 {
  return axis === 'x' ? { x: 1, y: 0, z: 0 } : axis === 'y' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
}

function areAxesCoaxial(aOrigin: Vec3, aAxis: Vec3, bOrigin: Vec3, bAxis: Vec3): boolean {
  if (Math.abs(dot3(aAxis, bAxis)) < 0.999) return false;
  const d: Vec3 = { x: bOrigin.x - aOrigin.x, y: bOrigin.y - aOrigin.y, z: bOrigin.z - aOrigin.z };
  const perp = cross3(d, aAxis);
  return Math.hypot(perp.x, perp.y, perp.z) <= 1e-2;
}

interface RevolutionGroup {
  kind: 'cylinder' | 'cone';
  origin: Vec3;
  axis: Vec3;
  radius: number;
  halfAngle: number;
  outward: 1 | -1;
  tMin: number;
  tMax: number;
  approxArea: number;
}

function radiusAlongGroup(g: RevolutionGroup, t: number): number {
  return g.kind === 'cone' ? g.radius + t * Math.tan(g.halfAngle) : g.radius;
}

export function extractTargetCurvedHost(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  targetId: string,
  faceMode: 'curved' | 'conical',
  explicitAxis?: 'x' | 'y' | 'z',
  coneSide: 'auto' | 'outward' | 'inward' = 'auto',
  opName = 'scale_ticks',
): CurvedHostSpec {
  const brep = extractTargetBrep(ctx, targetNodeIdx);
  if (!brep) {
    throw new Error(`${opName} could not evaluate target "${targetId}"`);
  }
  const outerCylinders: RevolutionGroup[] = [];
  const outerCones: RevolutionGroup[] = [];
  const innerGroups: RevolutionGroup[] = [];
  const wantedVec = explicitAxis ? principalAxisVec(explicitAxis) : undefined;
  const hostRot = extractHostRotationMatrix(ctx.nodes, targetNodeIdx);

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a || (a.kind !== 'cylinder' && a.kind !== 'cone')) continue;
    if (a.kind === 'cylinder' && (!Number.isFinite(a.radius) || a.radius <= 0)) continue;
    if (a.kind === 'cone' && (!Number.isFinite(a.radius) || a.radius < 0 || !Number.isFinite(a.halfAngle) || a.halfAngle <= 0 || a.halfAngle >= Math.PI / 2)) continue;
    const rawAxis = normalize3({ x: a.axis[0], y: a.axis[1], z: a.axis[2] });
    // Keep cone axis pointing toward increasing radius; canonicalize cylinder axis sign in host-local frame (#6124).
    let sign = 1;
    if (wantedVec) {
      const dp = dot3(rawAxis, wantedVec);
      if (Math.abs(dp) < 0.999) continue;
      if (a.kind === 'cylinder' && dp < 0) sign = -1;
    } else if (a.kind === 'cylinder') {
      const loc = hostRot ? mulMat3TransposeVec3(hostRot, [rawAxis.x, rawAxis.y, rawAxis.z]) : [rawAxis.x, rawAxis.y, rawAxis.z];
      if (loc[2] < -1e-6 || (Math.abs(loc[2]) <= 1e-6 && loc[1] < -1e-6) || (Math.abs(loc[2]) <= 1e-6 && Math.abs(loc[1]) <= 1e-6 && loc[0] < 0)) {
        sign = -1;
      }
    }
    const axis: Vec3 = { x: rawAxis.x * sign, y: rawAxis.y * sign, z: rawAxis.z * sign };
    const origin: Vec3 = { x: a.origin[0], y: a.origin[1], z: a.origin[2] };
    const span = collectFaceAxialSpan(brep, face, origin, axis);
    if (!span) continue;
    const halfAngle = a.kind === 'cone' ? a.halfAngle : 0;
    const outerList = a.kind === 'cone' ? outerCones : outerCylinders;
    const list = a.outward === -1 ? innerGroups : outerList;
    const existing = list.find((g) => {
      if (g.kind !== a.kind || !areAxesCoaxial(g.origin, g.axis, origin, axis)) return false;
      if (g.kind === 'cylinder') return Math.abs(g.radius - a.radius) <= 1e-3;
      if (dot3(g.axis, axis) < 0.999 || Math.abs(g.halfAngle - halfAngle) > 1e-4) return false;
      const dt = (origin.x - g.origin.x) * g.axis.x + (origin.y - g.origin.y) * g.axis.y + (origin.z - g.origin.z) * g.axis.z;
      return Math.abs(radiusAlongGroup(g, dt) - a.radius) <= 1e-3;
    });
    const approxAreaOf = (g: RevolutionGroup): number => {
      const r0 = Math.max(0, radiusAlongGroup(g, g.tMin));
      const r1 = Math.max(0, radiusAlongGroup(g, g.tMax));
      const slant = (g.tMax - g.tMin) / Math.cos(g.halfAngle);
      return Math.PI * (r0 + r1) * slant;
    };
    if (existing) {
      const dt = (origin.x - existing.origin.x) * existing.axis.x
        + (origin.y - existing.origin.y) * existing.axis.y
        + (origin.z - existing.origin.z) * existing.axis.z;
      existing.tMin = Math.min(existing.tMin, span.tMin + dt);
      existing.tMax = Math.max(existing.tMax, span.tMax + dt);
      existing.approxArea = approxAreaOf(existing);
    } else {
      const created: RevolutionGroup = {
        kind: a.kind,
        origin,
        axis,
        radius: a.radius,
        halfAngle,
        outward: a.outward,
        tMin: span.tMin,
        tMax: span.tMax,
        approxArea: 0,
      };
      created.approxArea = approxAreaOf(created);
      list.push(created);
    }
  }

  // Prefer external cylinders when face="curved"; for face="conical", allow outward and inward cones (beveled bezels).
  const innerCones = innerGroups.filter((g) => g.kind === 'cone');
  const candidates = faceMode === 'conical'
    ? (coneSide === 'inward'
        ? innerCones
        : coneSide === 'outward'
          ? outerCones
          : (outerCones.length > 0 ? outerCones : innerCones))
    : (outerCylinders.length > 0 ? outerCylinders : outerCones);
  if (candidates.length === 0) {
    const kindLabel = faceMode === 'conical' ? (coneSide === 'inward' ? 'inward conical' : 'conical') : 'cylindrical or conical';
    throw new Error(
      explicitAxis
        ? `${opName} found no ${coneSide === 'inward' ? '' : 'external '}${kindLabel} face aligned with axis=${explicitAxis} on "${targetId}"`
        : `${opName} requires an ${coneSide === 'inward' ? '' : 'external '}${kindLabel} face on "${targetId}"`,
    );
  }
  candidates.sort((x, y) => y.approxArea - x.approxArea || radiusAlongGroup(y, y.tMax) - radiusAlongGroup(x, x.tMax));
  const chosen = candidates[0];
  let minWallThickness: number | undefined;
  const cosA = Math.cos(chosen.halfAngle);
  const opposingGroups = chosen.outward === -1 ? [...outerCylinders, ...outerCones] : innerGroups;
  for (const opp of opposingGroups) {
    if (!areAxesCoaxial(chosen.origin, chosen.axis, opp.origin, opp.axis)) continue;
    const dt = (opp.origin.x - chosen.origin.x) * chosen.axis.x
      + (opp.origin.y - chosen.origin.y) * chosen.axis.y
      + (opp.origin.z - chosen.origin.z) * chosen.axis.z;
    const inAlign = dot3(opp.axis, chosen.axis) >= 0 ? 1 : -1;
    const iMin = Math.min(dt + inAlign * opp.tMin, dt + inAlign * opp.tMax);
    const iMax = Math.max(dt + inAlign * opp.tMin, dt + inAlign * opp.tMax);
    const oLo = Math.max(chosen.tMin, iMin);
    const oHi = Math.min(chosen.tMax, iMax);
    if (oHi <= oLo + 1e-4) continue;
    for (const t of [oLo, oHi]) {
      const rChosen = radiusAlongGroup(chosen, t);
      const rOpp = radiusAlongGroup(opp, inAlign * (t - dt));
      const radialGap = chosen.outward === -1 ? rOpp - rChosen : rChosen - rOpp;
      if (radialGap <= 1e-4) continue;
      const wallT = radialGap * cosA;
      if (minWallThickness === undefined || wallT < minWallThickness) {
        minWallThickness = wallT;
      }
    }
  }
  const axisArr: [number, number, number] = [chosen.axis.x, chosen.axis.y, chosen.axis.z];
  let localAxis: [number, number, number] = axisArr;
  let { e1, e2 } = buildOrthonormalBasis(axisArr);
  if (hostRot) {
    const localAxisRaw = mulMat3TransposeVec3(hostRot, axisArr);
    const localAxisLen = Math.hypot(localAxisRaw[0], localAxisRaw[1], localAxisRaw[2]);
    if (localAxisLen > 1e-6) {
      localAxis = [localAxisRaw[0] / localAxisLen, localAxisRaw[1] / localAxisLen, localAxisRaw[2] / localAxisLen];
      const { e1: e1Local } = buildOrthonormalBasis(localAxis);
      const e1Rot = mulMat3Vec3(hostRot, [e1Local.x, e1Local.y, e1Local.z]);
      const alongAxis = e1Rot[0] * chosen.axis.x + e1Rot[1] * chosen.axis.y + e1Rot[2] * chosen.axis.z;
      const e1Perp: Vec3 = {
        x: e1Rot[0] - alongAxis * chosen.axis.x,
        y: e1Rot[1] - alongAxis * chosen.axis.y,
        z: e1Rot[2] - alongAxis * chosen.axis.z,
      };
      if (Math.hypot(e1Perp.x, e1Perp.y, e1Perp.z) > 1e-6) {
        e1 = normalize3(e1Perp);
        e2 = normalize3(cross3(chosen.axis, e1));
      }
    }
  }
  return {
    kind: chosen.kind,
    center: [chosen.origin.x, chosen.origin.y, chosen.origin.z],
    axis: axisArr,
    localAxis,
    e1,
    e2,
    outerRadius: chosen.radius,
    halfAngle: chosen.halfAngle,
    normalSign: chosen.outward,
    ...(minWallThickness !== undefined ? { minWallThickness } : {}),
    tMin: chosen.tMin,
    tMax: chosen.tMax,
  };
}

function reduceBalancedUnion(ctx: SliceEvaluatorContext, bodyIndices: readonly number[]): number {
  let layer = [...bodyIndices];
  while (layer.length > 1) {
    const next: number[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      if (i + 1 < layer.length) {
        next.push(
          ctx.pushNode({
            kind: 'union',
            left: { node: layer[i], side: 'solid' },
            right: { node: layer[i + 1], side: 'solid' },
          }),
        );
      } else {
        next.push(layer[i]);
      }
    }
    layer = next;
  }
  return layer[0];
}

function buildTickToolIdx(
  ctx: SliceEvaluatorContext,
  host: CurvedHostSpec,
  count: number,
  majorEvery: number,
  h: number,
  width: number,
  depth: number,
  mode: 'decal' | 'engrave',
  tStart: number,
  explicitAxis?: 'x' | 'y' | 'z',
  arc: ScaleTicksArcSpec = { startDeg: 0, spanDeg: 360, clockwise: false },
): number {
  const { e1, e2 } = host;
  const u = host.axis;
  const c = host.center;
  const cosA = Math.cos(host.halfAngle);
  const sinA = Math.sin(host.halfAngle);
  const tanA = Math.tan(host.halfAngle);
  const rStart = host.kind === 'cone' ? host.outerRadius + tStart * tanA : host.outerRadius;
  const d0 = mode === 'decal' ? 0.02 : -depth;
  const d1 = mode === 'decal' ? 0.02 + depth : Math.max(0.05, depth * 0.5);
  const dMid = 0.5 * (d0 + d1);
  const rSpan = d1 - d0;
  const isFullCircle = Math.abs(arc.spanDeg - 360) <= 1e-6;
  const dir = arc.clockwise ? -1 : 1;
  const denom = isFullCircle ? count : count - 1;

  const pushTickAt = (i: number): number => {
    const theta = ((arc.startDeg + (dir * arc.spanDeg * i) / denom) * Math.PI) / 180;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * e1.x + sn * e2.x;
    const ry = cs * e1.y + sn * e2.y;
    const rz = cs * e1.z + sn * e2.z;
    const tx = -sn * e1.x + cs * e2.x;
    const ty = -sn * e1.y + cs * e2.y;
    const tz = -sn * e1.z + cs * e2.z;
    const ns = host.normalSign;
    const gx = cosA * u[0] + sinA * rx;
    const gy = cosA * u[1] + sinA * ry;
    const gz = cosA * u[2] + sinA * rz;
    const nx = ns * (cosA * rx - sinA * u[0]);
    const ny = ns * (cosA * ry - sinA * u[1]);
    const nz = ns * (cosA * rz - sinA * u[2]);
    const isMajor = majorEvery === 0 || i % majorEvery === 0 || (!isFullCircle && i === count - 1);
    const tickH = isMajor ? h : 0.55 * h;
    const plane: DocPlane = {
      origin: [
        c[0] + u[0] * tStart + rx * rStart + nx * dMid,
        c[1] + u[1] * tStart + ry * rStart + ny * dMid,
        c[2] + u[2] * tStart + rz * rStart + nz * dMid,
      ],
      normal: [gx, gy, gz],
      xAxis: [tx, ty, tz],
    };
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'rectangle',
      min: [-width / 2, -rSpan / 2],
      max: [width / 2, rSpan / 2],
      plane,
    });
    return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: tickH });
  };

  const patternAxisFields = explicitAxis
    ? { axis: explicitAxis, pivot: [c[0], c[1], c[2]] as [number, number, number] }
    : { axis: 'z' as const, axisVector: [u[0], u[1], u[2]] as [number, number, number], pivot: [c[0], c[1], c[2]] as [number, number, number] };

  const applyNestedCircularPattern = (clusterIdx: number, groups: number): number | null => {
    const factors = factorCopiesWithinLimit(groups, MAX_CIRCULAR_COPIES);
    if (!factors) return null;
    let cur = clusterIdx;
    let stepAngle = 360 / groups;
    for (const f of factors) {
      cur = ctx.pushNode({
        kind: 'circular-pattern',
        parent: { node: cur, side: 'solid' },
        ...patternAxisFields,
        angle: stepAngle,
        count: f,
        result: 'one',
      });
      stepAngle *= f;
    }
    return cur;
  };

  if (isFullCircle) {
    if (majorEvery === 0 || majorEvery === 1) {
      const patterned = applyNestedCircularPattern(pushTickAt(0), count);
      if (patterned !== null) return patterned;
    } else if (count % majorEvery === 0) {
      const groups = count / majorEvery;
      const cluster = reduceBalancedUnion(ctx, Array.from({ length: majorEvery }, (_, i) => pushTickAt(i)));
      const patterned = applyNestedCircularPattern(cluster, groups);
      if (patterned !== null) return patterned;
    }
  }

  return reduceBalancedUnion(ctx, Array.from({ length: count }, (_, i) => pushTickAt(i)));
}

function allocateUniqueTickId(localBodies: ReadonlyMap<string, BodyRecord>, targetId: string): string {
  const base = `${targetId}_ticks`;
  if (!localBodies.has(base)) return base;
  let k = 2;
  while (localBodies.has(`${base}_${k}`)) k++;
  return `${base}_${k}`;
}

export function tryEmitScaleTicksStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  const m = text.match(/^scale_ticks\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (!m) return false;
  const [, targetId, rest] = m;
  const targetRec = localBodies.get(targetId);
  if (!targetRec) {
    throw new Error(`scale_ticks target "${targetId}" is not defined`);
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SCALE_TICKS_KEYS, 'scale_ticks');
  const faceRaw = kv.face !== undefined ? unquote(kv.face).toLowerCase() : 'curved';
  if (faceRaw !== 'curved' && faceRaw !== 'conical' && faceRaw !== 'planar') {
    throw new Error(`scale_ticks face must be "curved", "conical", or "planar" (got ${kv.face})`);
  }
  const faceMode: 'curved' | 'conical' | 'planar' = faceRaw;
  if (kv.count === undefined) {
    throw new Error('scale_ticks requires count=<4..360>');
  }
  const countRaw = evalScalarExpr(kv.count, env, 'scale_ticks count');
  if (!Number.isFinite(countRaw) || !Number.isInteger(countRaw) || countRaw < MIN_TICK_COUNT || countRaw > MAX_TICK_COUNT) {
    throw new Error(`scale_ticks count must be an integer in [${MIN_TICK_COUNT}, ${MAX_TICK_COUNT}] (got ${kv.count})`);
  }
  const count = countRaw;

  let majorEvery = defaultScaleTicksMajorEvery(count);
  if (kv.major_every !== undefined) {
    const meRaw = evalScalarExpr(kv.major_every, env, 'scale_ticks major_every');
    if (!Number.isFinite(meRaw) || !Number.isInteger(meRaw) || meRaw < 0) {
      throw new Error(`scale_ticks major_every must be an integer >= 0 (got ${kv.major_every})`);
    }
    majorEvery = meRaw;
  }

  const modeRaw = kv.mode !== undefined ? unquote(kv.mode).toLowerCase() : 'decal';
  if (modeRaw !== 'decal' && modeRaw !== 'engrave') {
    throw new Error(`scale_ticks mode must be "decal" or "engrave" (got ${kv.mode})`);
  }
  const mode: 'decal' | 'engrave' = modeRaw;
  if (mode === 'engrave' && count > MAX_ENGRAVE_TICKS) {
    throw new Error(`scale_ticks mode=engrave supports count <= ${MAX_ENGRAVE_TICKS} (got ${count}); use mode=decal for denser scales`);
  }

  const labelsSpec = parseScaleTicksLabelsSpec(kv.labels, MAX_SCALE_LABELS);
  const hasLabels = labelsSpec.mode !== 'none';
  if (labelsSpec.mode === 'deg' && mode === 'engrave') {
    throw new Error('scale_ticks labels=deg is supported only with mode=decal');
  }
  if (labelsSpec.mode === 'custom' && (kv.label_min !== undefined || kv.label_max !== undefined)) {
    throw new Error('Invalid scale_ticks labels "custom" (expected omission of label_min/label_max with custom labels=[...])');
  }
  if (!hasLabels) {
    if (kv.label_every !== undefined) throw new Error('scale_ticks label_every requires labels=deg or labels=[...]');
    if (kv.label_size !== undefined) throw new Error('scale_ticks label_size requires labels=deg or labels=[...]');
    if (kv.label_min !== undefined || kv.label_max !== undefined) throw new Error('scale_ticks label_min/label_max requires labels=deg');
    if (kv.label_orientation !== undefined) throw new Error('scale_ticks label_orientation requires labels=deg or labels=[...]');
  }
  const labelDecimals = parseScaleTicksLabelDecimals(kv.label_decimals, env, labelsSpec.mode);
  const startDeg = kv.start !== undefined ? evalAngleExpr(kv.start, env, 'scale_ticks start') : 0;
  if (!Number.isFinite(startDeg)) throw new Error(`scale_ticks start must be finite (got ${kv.start})`);
  const spanDeg = kv.span !== undefined ? evalAngleExpr(kv.span, env, 'scale_ticks span') : 360;
  if (!Number.isFinite(spanDeg) || spanDeg <= 0 || spanDeg > 360 + 1e-6) {
    throw new Error(`Invalid scale_ticks span "${kv.span}" (expected 0..360 degrees)`);
  }
  const clockwise = kv.clockwise !== undefined ? parseStrictBool(kv.clockwise, 'clockwise', false) : false;
  const arc: ScaleTicksArcSpec = { startDeg, spanDeg: Math.min(360, spanDeg), clockwise };
  let labelOrientation: 'radial' | 'upright' = 'upright';
  const explicitLabelOrientation = kv.label_orientation !== undefined;
  if (explicitLabelOrientation) {
    const lo = unquote(kv.label_orientation).toLowerCase();
    if (lo !== 'radial' && lo !== 'upright') {
      throw new Error(`Invalid scale_ticks label_orientation "${kv.label_orientation}" (expected radial | upright)`);
    }
    if (faceMode !== 'planar' && lo === 'radial') {
      throw new Error('scale_ticks label_orientation=radial is only supported with face=planar');
    }
    labelOrientation = lo;
  }

  if (faceMode === 'planar') {
    const brep = extractTargetBrep(ctx, targetRec.nodeIdx);
    if (!brep) throw new Error(`scale_ticks could not evaluate target "${targetId}"`);
    emitPlanarScaleTicks({
      targetId, targetRec, brep, kv, env, scope, ctx, localBodies,
      count, majorEvery, mode, labelsSpec, labelDecimals, arc, labelOrientation, explicitLabelOrientation,
      maxScaleLabels: MAX_SCALE_LABELS, allocateUniqueTickId, glyphContours: GLYPH_CONTOURS,
    });
    return true;
  }

  if (kv.at !== undefined) {
    throw new Error(`Invalid scale_ticks at "${kv.at}" (at=[u, v] is only supported with face=planar)`);
  }
  if (kv.label_up !== undefined) {
    throw new Error(`Invalid scale_ticks label_up "${kv.label_up}" (expected face=planar with label_orientation=upright)`);
  }
  if (kv.label_r !== undefined) {
    throw new Error(`Invalid scale_ticks label_r "${kv.label_r}" (expected face=planar with labels=deg or labels=[...])`);
  }
  let coneSide: 'auto' | 'outward' | 'inward' = 'auto';
  if (kv.side !== undefined) {
    const sr = unquote(kv.side).toLowerCase();
    if (sr !== 'auto' && sr !== 'outward' && sr !== 'inward') {
      throw new Error(`Invalid scale_ticks side "${kv.side}" (expected auto | outward | inward for face=${faceMode})`);
    }
    coneSide = sr;
  }
  const explicitAxis = kv.axis !== undefined ? parsePrincipalAxisOpt(kv.axis, 'scale_ticks') : undefined;
  const host = extractTargetCurvedHost(ctx, targetRec.nodeIdx, targetId, faceMode, explicitAxis, coneSide);
  const cosA = Math.cos(host.halfAngle);
  const slantLen = (host.tMax - host.tMin) / cosA;
  if (!Number.isFinite(slantLen) || slantLen <= 1e-4) {
    throw new Error(`scale_ticks "${targetId}" has degenerate curved span (${slantLen} mm)`);
  }

  let labelEvery: number | undefined;
  let labelSize: number | undefined;
  let labelMin = 0;
  let labelMax = 360;
  const hasCustomLabelRange = kv.label_min !== undefined || kv.label_max !== undefined;
  if (hasLabels) {
    if (kv.label_every !== undefined) {
      const leRaw = evalScalarExpr(kv.label_every, env, 'scale_ticks label_every');
      if (!Number.isFinite(leRaw) || !Number.isInteger(leRaw) || leRaw < 1 || leRaw > count) {
        throw new Error(`scale_ticks label_every must be an integer in [1, ${count}] (got ${kv.label_every})`);
      }
      labelEvery = leRaw;
    } else {
      labelEvery = majorEvery > 0 ? majorEvery : Math.max(1, Math.round(count / 12));
    }
    const labelCount = Math.ceil(count / labelEvery);
    if (labelsSpec.mode === 'deg' && labelCount > MAX_SCALE_LABELS) {
      throw new Error(`scale_ticks labels=deg produces ${labelCount} labels (max ${MAX_SCALE_LABELS}); increase label_every`);
    }
    if (kv.label_size !== undefined) {
      const lsRaw = evalLengthExpr(kv.label_size, env, 'scale_ticks label_size');
      if (!Number.isFinite(lsRaw) || lsRaw <= 0 || lsRaw > slantLen * 0.65 + 1e-6) {
        throw new Error(`scale_ticks label_size must be in (0, ${(slantLen * 0.65).toFixed(3)}] mm (got ${kv.label_size})`);
      }
      labelSize = Math.min(lsRaw, slantLen * 0.65);
    } else {
      labelSize = Math.min(2.6, Math.max(1.2, slantLen * 0.28));
    }
    if (labelsSpec.mode === 'deg' && hasCustomLabelRange) {
      if (kv.label_min !== undefined) {
        const minRaw = evalScalarExpr(kv.label_min, env, 'scale_ticks label_min');
        if (!Number.isFinite(minRaw)) throw new Error(`scale_ticks label_min must be finite (got ${kv.label_min})`);
        labelMin = minRaw;
      }
      if (kv.label_max !== undefined) {
        const maxRaw = evalScalarExpr(kv.label_max, env, 'scale_ticks label_max');
        if (!Number.isFinite(maxRaw)) throw new Error(`scale_ticks label_max must be finite (got ${kv.label_max})`);
        labelMax = maxRaw;
      }
      if (Math.abs(labelMax - labelMin) <= 1e-9) {
        throw new Error(`scale_ticks label_min (${labelMin}) and label_max (${labelMax}) must differ`);
      }
    }
  }

  let h: number;
  if (kv.h !== undefined) {
    h = evalLengthExpr(kv.h, env, 'scale_ticks h');
    if (!Number.isFinite(h) || h <= 0 || h > slantLen + 1e-6) {
      throw new Error(`scale_ticks h must be in (0, ${slantLen.toFixed(3)}] mm (got ${kv.h})`);
    }
    h = Math.min(h, slantLen);
  } else {
    h = Math.min(slantLen * 0.85, Math.max(1.0, 0.45 * slantLen));
  }

  const bandLayout = computeTickAndLabelLayout(host, h, labelSize);
  const tStart = bandLayout.tTickStart;
  const minTickR = host.kind === 'cone' ? host.outerRadius + tStart * Math.tan(host.halfAngle) : host.outerRadius;
  const arcLen = (arc.spanDeg / 360) * 2 * Math.PI * minTickR;
  let width: number;
  if (kv.width !== undefined) {
    width = evalLengthExpr(kv.width, env, 'scale_ticks width');
    if (!Number.isFinite(width) || width <= 0) {
      throw new Error(`scale_ticks width must be > 0 mm (got ${kv.width})`);
    }
  } else {
    width = Math.min(0.45, (0.28 * arcLen) / count);
  }
  if (width * count >= 0.85 * arcLen) {
    throw new Error(
      `scale_ticks width (${width.toFixed(3)} mm) × count (${count}) overlaps arc length (${arcLen.toFixed(2)} mm)`,
    );
  }

  let depth: number;
  if (kv.depth !== undefined) {
    depth = evalLengthExpr(kv.depth, env, 'scale_ticks depth');
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`scale_ticks depth must be > 0 mm (got ${kv.depth})`);
    }
  } else {
    depth = mode === 'decal' ? 0.12 : 0.25;
  }
  if (mode === 'engrave') {
    if (depth >= minTickR) {
      throw new Error(`scale_ticks engrave depth (${depth} mm) must be < curved face radius (${minTickR.toFixed(3)} mm)`);
    }
    if (host.minWallThickness !== undefined && depth >= host.minWallThickness - 1e-4) {
      throw new Error(
        `scale_ticks engrave depth (${depth} mm) exceeds collar wall thickness (${host.minWallThickness.toFixed(3)} mm)`,
      );
    }
  }

  const ticksBaseIdx = buildTickToolIdx(ctx, host, count, majorEvery, h, width, depth, mode, tStart, explicitAxis, arc);
  const labelIndices = labelsSpec.mode === 'deg'
    ? buildLabelDecalIndices(ctx, host, count, depth, labelEvery!, bandLayout.tLabel!, bandLayout.effLabelSize!, labelMin, labelMax, arc, labelDecimals)
    : labelsSpec.mode === 'custom'
      ? buildCurvedCustomLabelIndices(
          ctx, host,
          computeCustomLabelAnglesDeg(labelsSpec.customLabels!, count, majorEvery, kv.label_every !== undefined ? labelEvery : undefined, arc),
          depth, bandLayout.tLabel!, bandLayout.effLabelSize!, mode,
        )
      : [];
  const ticksIdx = labelIndices.length > 0 ? reduceBalancedUnion(ctx, [ticksBaseIdx, ...labelIndices]) : ticksBaseIdx;
  const arcMeta = {
    ...(Math.abs(arc.startDeg) > 1e-6 ? { start: arc.startDeg } : {}),
    ...(Math.abs(arc.spanDeg - 360) > 1e-6 ? { span: arc.spanDeg } : {}),
    ...(arc.clockwise ? { clockwise: true as const } : {}),
  };

  if (mode === 'decal') {
    const look = ctx.resolveAppearance(kv, scope);
    const tickId = allocateUniqueTickId(localBodies, targetId);
    const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
    const rawMatName = kv.material !== undefined ? unquote(kv.material) : undefined;
    localBodies.set(tickId, {
      nodeIdx: ticksIdx,
      rootIdx: ticksIdx,
      color: look.color,
      material: look.material,
      decalOf: fullTargetId,
      decalTargetNodeIdx: targetRec.nodeIdx,
      decalScaleTicks: {
        ...(faceMode === 'conical' ? { face: 'conical' as const } : {}),
        ...(coneSide !== 'auto' ? { side: coneSide } : {}),
        count,
        majorEvery,
        h,
        width,
        depth,
        ...arcMeta,
        ...(explicitAxis ? { axis: explicitAxis } : {}),
        ...(kv.color !== undefined && look.color ? { color: look.color } : {}),
        ...(rawMatName ? { materialName: rawMatName } : {}),
        ...(labelsSpec.mode === 'deg' ? { labels: 'deg' as const, labelEvery, labelSize, ...(labelDecimals !== undefined ? { labelDecimals } : {}) } : {}),
        ...(labelsSpec.mode === 'custom' ? { customLabels: labelsSpec.customLabels, ...(kv.label_every !== undefined ? { labelEvery } : {}), labelSize } : {}),
        ...(labelsSpec.mode === 'deg' && hasCustomLabelRange ? { labelMin, labelMax } : {}),
      },
    });
    return true;
  }

  if (kv.color !== undefined || kv.material !== undefined) {
    ctx.warnings.push(`scale_ticks mode=engrave on "${targetId}" ignores color/material (host appearance preserved)`);
  }
  const diffIdx = ctx.pushNode({
    kind: 'difference',
    parent: { node: targetRec.nodeIdx, side: 'solid' },
    tool: { node: ticksIdx, side: 'solid' },
    made: {
      command: 'scale_ticks',
      values: {
        ...(faceMode === 'conical' ? { face: 'conical' } : {}),
        ...(coneSide !== 'auto' ? { side: coneSide } : {}),
        count,
        majorEvery,
        h,
        width,
        depth,
        ...(Math.abs(arc.startDeg) > 1e-6 ? { start: arc.startDeg } : {}),
        ...(Math.abs(arc.spanDeg - 360) > 1e-6 ? { span: arc.spanDeg } : {}),
        ...(arc.clockwise ? { clockwise: 1 } : {}),
        ...(labelsSpec.mode === 'custom' ? { labelsJson: JSON.stringify(labelsSpec.customLabels), ...(kv.label_every !== undefined ? { labelEvery } : {}), labelSize } : {}),
        mode: 'engrave',
        ...(explicitAxis ? { axis: explicitAxis } : {}),
      },
    },
  });
  localBodies.set(targetId, { ...targetRec, nodeIdx: diffIdx, loftMeta: undefined });
  return true;
}

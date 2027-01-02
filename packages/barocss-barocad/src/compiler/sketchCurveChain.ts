import { parseCommandHead } from './astDispatch.js';
import type { DocPlane, LoopSegment, ModelNode, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  clamp,
  cross3,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseKvArgs,
  parseStrictBool,
  parseVec2,
} from './parseHelpers.js';
import type { SketchRecord } from './types.js';

const CURVE_CHAIN_CMD_RE = /^(?:move|line|arc|bezier|conic|close)\b/i;
const VALID_MOVE_LINE_KEYS: ReadonlySet<string> = new Set(['to']);
const VALID_ARC_KEYS: ReadonlySet<string> = new Set(['to', 'r', 'radius', 'cw', 'large', 'via', 'center']);
const VALID_BEZIER_KEYS: ReadonlySet<string> = new Set(['c1', 'c2', 'to']);
const VALID_CONIC_KEYS: ReadonlySet<string> = new Set(['to', 'via', 'rho']);

export interface SketchCurveChainState {
  readonly start: [number, number];
  cursor: [number, number];
  readonly segments: LoopSegment[];
  closed: boolean;
}

export interface CurveChainSketchHost {
  readonly id: string;
  readonly planeName: 'xy' | 'xz' | 'yz';
  readonly origin: [number, number, number];
  readonly rot: [number, number, number];
  readonly tilt: number;
  readonly plane: DocPlane;
  readonly planeRef?: number;
  curveChain?: SketchCurveChainState;
}

export function isCurveChainSketchCommand(text: string): boolean {
  return CURVE_CHAIN_CMD_RE.test(text);
}

function parseFiniteVec2(
  raw: string,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number] {
  const pt = parseVec2(raw, env, 'length', label);
  if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
    throw new Error(`${label} must be finite 2D coordinates, got "${raw}"`);
  }
  return [pt[0], pt[1]];
}

function parseTargetArg(
  rest: string,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number] {
  const trimmed = rest.trim();
  if (trimmed.startsWith('[')) {
    return parseFiniteVec2(trimmed, env, label);
  }
  const kv = parseKvArgs(trimmed);
  assertAllowedKvKeys(kv, VALID_MOVE_LINE_KEYS, label);
  if (!kv.to) {
    throw new Error(`${label} requires [x, y] or to=[x, y]`);
  }
  return parseFiniteVec2(kv.to, env, `${label} to`);
}

function solveArcCenterFromRadius(
  p0: readonly [number, number],
  p1: readonly [number, number],
  r: number,
  cw: boolean,
  large: boolean,
): [number, number] {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-6)) {
    throw new Error('arc requires distinct start and end points');
  }
  const halfChord = chord / 2;
  if (r < halfChord - 1e-6) {
    const deltaMm = halfChord - r;
    throw new Error(
      `Arc radius mismatch: arc r (${r} mm) must be >= half chord length (${halfChord.toFixed(4)} mm) ` +
        `(r_start=${r.toFixed(4)} mm, r_end=${halfChord.toFixed(4)} mm, delta_mm=${deltaMm.toFixed(4)} mm; ` +
        `fix: increase r >= ${halfChord.toFixed(4)} mm or move endpoint closer)`,
    );
  }
  const h = Math.sqrt(Math.max(0, r * r - halfChord * halfChord));
  const nx = -dy / chord;
  const ny = dx / chord;
  const sign = (cw ? -1 : 1) * (large ? -1 : 1);
  return [
    (p0[0] + p1[0]) / 2 + sign * h * nx,
    (p0[1] + p1[1]) / 2 + sign * h * ny,
  ];
}

function solveArcFromThreePoints(
  p0: readonly [number, number],
  via: readonly [number, number],
  p2: readonly [number, number],
): { readonly center: [number, number]; readonly direction: 'ccw' | 'cw' } {
  // Shift relative to p0 so large coordinates avoid catastrophic cancellation in the circumcenter solve.
  const ax = via[0] - p0[0];
  const ay = via[1] - p0[1];
  const bx = p2[0] - p0[0];
  const by = p2[1] - p0[1];
  if (Math.hypot(ax, ay) <= 1e-6 || Math.hypot(bx - ax, by - ay) <= 1e-6 || Math.hypot(bx, by) <= 1e-6) {
    throw new Error('arc via= requires three distinct points');
  }
  const cross = ax * by - ay * bx;
  const maxSpan = Math.max(Math.hypot(ax, ay), Math.hypot(bx, by), Math.hypot(bx - ax, by - ay));
  if (Math.abs(cross) <= 1e-7 * Math.max(1, maxSpan * maxSpan)) {
    throw new Error('arc via= points are collinear and cannot define a circle');
  }
  const det = 2 * cross;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const cx = p0[0] + (by * a2 - ay * b2) / det;
  const cy = p0[1] + (ax * b2 - bx * a2) / det;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error('arc via= circumcenter overflowed to non-finite coordinates');
  }
  return { center: [cx, cy], direction: cross > 0 ? 'ccw' : 'cw' };
}

export function applyCurveChainCommand(
  text: string,
  env: Readonly<Record<string, number>>,
  activeSketch: CurveChainSketchHost,
  sketches: Map<string, SketchRecord>,
): void {
  const head = parseCommandHead(text);
  const cmd = head.verb;
  if (cmd !== 'move' && cmd !== 'line' && cmd !== 'arc' && cmd !== 'bezier' && cmd !== 'conic' && cmd !== 'close') {
    throw new Error(`Unknown sketch curve command "${text}"`);
  }
  const rest = text.trimStart().slice(cmd.length).trim();

  if (!activeSketch.curveChain && sketches.has(activeSketch.id)) {
    throw new Error('Cannot mix curve chain commands with single-primitive sketch statements');
  }

  if (cmd === 'move') {
    if (activeSketch.curveChain) {
      throw new Error('Duplicate move in sketch curve chain');
    }
    const pt = parseTargetArg(rest, env, 'move');
    activeSketch.curveChain = { start: pt, cursor: [...pt], segments: [], closed: false };
    return;
  }

  const chain = activeSketch.curveChain;
  if (!chain) {
    throw new Error(`${cmd} requires a preceding move [x, y]`);
  }
  if (chain.closed) {
    throw new Error(`Cannot append "${cmd}" after close in sketch curve chain`);
  }

  if (cmd === 'line') {
    const to = parseTargetArg(rest, env, 'line');
    if (Math.hypot(to[0] - chain.cursor[0], to[1] - chain.cursor[1]) <= 1e-6) {
      throw new Error('line segment length must be > 1e-6 mm');
    }
    chain.segments.push({ kind: 'line', start: [chain.cursor[0], chain.cursor[1]], end: to });
    chain.cursor = to;
    return;
  }

  if (cmd === 'arc') {
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_ARC_KEYS, 'arc');
    if (!kv.to) throw new Error('arc requires to=[x, y]');
    const to = parseFiniteVec2(kv.to, env, 'arc to');
    const hasVia = kv.via !== undefined;
    const hasCenter = kv.center !== undefined;
    const rRaw = kv.r ?? kv.radius;
    const modeCount = (hasVia ? 1 : 0) + (hasCenter ? 1 : 0) + (rRaw !== undefined ? 1 : 0);
    if (modeCount > 1) {
      throw new Error('arc: specify either r=<e> or via=[mx, my] (or center=[cx, cy]), not multiple');
    }
    if (modeCount === 0) {
      throw new Error('arc requires either r=<e> or via=[mx, my] (or center=[cx, cy])');
    }
    if (hasCenter) {
      if (kv.large !== undefined) {
        throw new Error('arc center= determines arc sweep uniquely from start, center, end, and cw; omit large');
      }
      const center = parseFiniteVec2(kv.center!, env, 'arc center');
      const rStart = Math.hypot(chain.cursor[0] - center[0], chain.cursor[1] - center[1]);
      const rEnd = Math.hypot(to[0] - center[0], to[1] - center[1]);
      if (!(rStart > 1e-6) || !(rEnd > 1e-6)) {
        throw new Error('arc center= requires non-zero radius from center to start and end points');
      }
      const deltaMm = Math.abs(rStart - rEnd);
      if (deltaMm > 1e-3) {
        const targetR = (rStart + rEnd) / 2;
        throw new Error(
          `Arc radius mismatch: r_start=${rStart.toFixed(4)} mm, r_end=${rEnd.toFixed(4)} mm, delta_mm=${deltaMm.toFixed(4)} mm ` +
            `(tolerance 0.001 mm; fix: adjust center=[${center[0]}, ${center[1]}] or to=[${to[0]}, ${to[1]}] so both distances equal ${targetR.toFixed(4)} mm, or use r=/via=)`,
        );
      }
      if (Math.hypot(to[0] - chain.cursor[0], to[1] - chain.cursor[1]) <= 1e-6) {
        throw new Error('arc requires distinct start and end points');
      }
      const cw = kv.cw !== undefined ? parseStrictBool(kv.cw, 'arc cw', false) : false;
      chain.segments.push({
        kind: 'arc',
        start: [chain.cursor[0], chain.cursor[1]],
        end: to,
        center,
        direction: cw ? 'cw' : 'ccw',
      });
      chain.cursor = to;
      return;
    }
    if (hasVia) {
      if (kv.cw !== undefined || kv.large !== undefined) {
        throw new Error('arc via= determines direction and sweep uniquely; omit cw/large');
      }
      const via = parseFiniteVec2(kv.via, env, 'arc via');
      const { center, direction } = solveArcFromThreePoints(chain.cursor, via, to);
      chain.segments.push({
        kind: 'arc',
        start: [chain.cursor[0], chain.cursor[1]],
        end: to,
        center,
        direction,
      });
      chain.cursor = to;
      return;
    }
    const r = evalLengthExpr(rRaw!, env, 'arc r');
    if (!Number.isFinite(r) || r <= 0) {
      throw new Error('arc r must be a positive finite length');
    }
    const cw = kv.cw !== undefined ? parseStrictBool(kv.cw, 'arc cw', false) : false;
    const large = kv.large !== undefined ? parseStrictBool(kv.large, 'arc large', false) : false;
    const center = solveArcCenterFromRadius(chain.cursor, to, r, cw, large);
    chain.segments.push({
      kind: 'arc',
      start: [chain.cursor[0], chain.cursor[1]],
      end: to,
      center,
      direction: cw ? 'cw' : 'ccw',
    });
    chain.cursor = to;
    return;
  }

  if (cmd === 'bezier') {
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_BEZIER_KEYS, 'bezier');
    if (!kv.c1 || !kv.c2 || !kv.to) {
      throw new Error('bezier requires c1=[x, y], c2=[x, y], and to=[x, y]');
    }
    const c1 = parseFiniteVec2(kv.c1, env, 'bezier c1');
    const c2 = parseFiniteVec2(kv.c2, env, 'bezier c2');
    const to = parseFiniteVec2(kv.to, env, 'bezier to');
    const p0 = chain.cursor;
    if (
      Math.hypot(to[0] - p0[0], to[1] - p0[1]) <= 1e-6 &&
      Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) <= 1e-6 &&
      Math.hypot(c2[0] - p0[0], c2[1] - p0[1]) <= 1e-6
    ) {
      throw new Error('bezier segment is degenerate (all control points coincide)');
    }
    chain.segments.push({
      kind: 'nurbs',
      start: [p0[0], p0[1]],
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[p0[0], p0[1]], c1, c2, to],
      weights: [1, 1, 1, 1],
    });
    chain.cursor = to;
    return;
  }

  if (cmd === 'conic') {
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CONIC_KEYS, 'conic');
    if (!kv.to || !kv.via || !kv.rho) {
      throw new Error('conic requires to=[x, y], via=[px, py], and rho=<0.05..0.95>');
    }
    const via = parseFiniteVec2(kv.via, env, 'conic via');
    const to = parseFiniteVec2(kv.to, env, 'conic to');
    const rho = evalScalarExpr(kv.rho, env, 'conic rho');
    if (!Number.isFinite(rho) || rho < 0.05 || rho > 0.95) {
      throw new Error(`conic rho must be finite in [0.05, 0.95], got "${kv.rho}"`);
    }
    const p0 = chain.cursor;
    if (Math.hypot(to[0] - p0[0], to[1] - p0[1]) <= 1e-6) {
      throw new Error('conic requires distinct start and end points');
    }
    const cross = (via[0] - p0[0]) * (to[1] - p0[1]) - (via[1] - p0[1]) * (to[0] - p0[0]);
    if (Math.abs(cross) <= 1e-6) {
      throw new Error('conic via=[px, py] must not be collinear with start and end points');
    }
    const w = rho / (1 - rho);
    chain.segments.push({
      kind: 'nurbs',
      start: [p0[0], p0[1]],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[p0[0], p0[1]], via, to],
      weights: [1, w, 1],
    });
    chain.cursor = to;
    return;
  }

  // cmd === 'close'
  if (rest.length > 0) {
    throw new Error(`Unexpected arguments after close: "${rest}"`);
  }
  if (chain.segments.length === 0) {
    throw new Error('close requires at least one segment after move');
  }
  if (Math.hypot(chain.cursor[0] - chain.start[0], chain.cursor[1] - chain.start[1]) > 1e-5) {
    chain.segments.push({
      kind: 'line',
      start: [chain.cursor[0], chain.cursor[1]],
      end: [chain.start[0], chain.start[1]],
    });
    chain.cursor = [chain.start[0], chain.start[1]];
  }
  chain.closed = true;
}

export function flushCurveChainSketch(
  activeSketch: CurveChainSketchHost | null,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
): void {
  if (!activeSketch?.curveChain) return;
  const chain = activeSketch.curveChain;
  activeSketch.curveChain = undefined;
  if (failedSketches.has(activeSketch.id)) return;
  if (chain.segments.length === 0) {
    failedSketches.add(activeSketch.id);
    errors.push(`Sketch "${activeSketch.id}" curve chain requires at least one segment after move`);
    return;
  }
  const isClosed =
    chain.closed || Math.hypot(chain.cursor[0] - chain.start[0], chain.cursor[1] - chain.start[1]) <= 1e-5;
  const profileNode: Extract<ModelNode, { kind: 'sketch' }> = isClosed
    ? { kind: 'sketch', profile: 'loop', segments: chain.segments, plane: activeSketch.plane }
    : {
        kind: 'sketch',
        profile: 'loop',
        segments: chain.segments,
        end: [chain.cursor[0], chain.cursor[1]],
        closed: false,
        plane: activeSketch.plane,
      };
  sketches.set(activeSketch.id, {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    ...(activeSketch.planeRef !== undefined ? { planeRef: activeSketch.planeRef } : {}),
    ...(!isClosed ? { isPath: true } : {}),
    profileNode,
  });
}

/**
 * Extract ordered 2D vertices from an open all-line `loop` profile (`closed === false`),
 * verifying finite coordinates, segment continuity, and absence of extra holes/regions.
 */
export function extractContinuousOpenLinePoints2D(
  profileNode: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>,
  pathId: string,
): [number, number][] {
  if (profileNode.holes?.length) {
    throw new Error(`sweep path "${pathId}" cannot contain inner holes; use a single closed or open path loop`);
  }
  if (profileNode.regions?.length) {
    throw new Error(`sweep path "${pathId}" must be a single loop without extra region blocks`);
  }
  const segs = profileNode.segments;
  if (segs.length < 1) {
    throw new Error(`sweep path "${pathId}" loop must contain at least one segment`);
  }
  const pts2: [number, number][] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'line') {
      throw new Error('sweep cannot combine smooth=true with an open curve chain path');
    }
    const sx = Number(seg.start[0]);
    const sy = Number(seg.start[1]);
    const endRaw = seg.end ?? (i < segs.length - 1 ? segs[i + 1].start : profileNode.end);
    if (!endRaw) {
      throw new Error(`open curve path segment ${i} is missing an end point`);
    }
    const ex = Number(endRaw[0]);
    const ey = Number(endRaw[1]);
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(ex) || !Number.isFinite(ey)) {
      throw new Error(`sweep path "${pathId}" segment ${i} coordinates must be finite`);
    }
    if (i === 0) {
      pts2.push([sx, sy]);
    } else {
      const prev = pts2[pts2.length - 1];
      if (Math.hypot(sx - prev[0], sy - prev[1]) > 1e-6) {
        throw new Error(`sweep path "${pathId}" open line chain is discontinuous between segments ${i - 1} and ${i}`);
      }
    }
    if (!(Math.hypot(ex - sx, ey - sy) > 1e-6)) {
      throw new Error(`sweep path "${pathId}" requires distinct consecutive points`);
    }
    pts2.push([ex, ey]);
  }
  return pts2;
}

/**
 * Lift an open 2D mixed analytic curve chain (`line` / `arc` / cubic or quadratic `nurbs`)
 * on `plane` into a single exact piecewise rational cubic 3D `SweepCurvePath`.
 */
export function buildOpenLoopSweepCurvePath(
  profileNode: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>,
  plane: DocPlane,
): SweepCurvePath {
  const origin = plane.origin.map(Number) as [number, number, number];
  const n = normalize3(plane.normal.map(Number) as [number, number, number]);
  const xRaw = plane.xAxis.map(Number) as [number, number, number];
  const dotXN = xRaw[0] * n[0] + xRaw[1] * n[1] + xRaw[2] * n[2];
  const xAxis = normalize3([xRaw[0] - dotXN * n[0], xRaw[1] - dotXN * n[1], xRaw[2] - dotXN * n[2]]);
  const yAxis = cross3(n, xAxis);
  const to3D = (x: number, y: number): [number, number, number] => [
    origin[0] + x * xAxis[0] + y * yAxis[0],
    origin[1] + x * xAxis[1] + y * yAxis[1],
    origin[2] + x * xAxis[2] + y * yAxis[2],
  ];

  type CubicSpan = {
    pts: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
    ws: [number, number, number, number];
    spanWidth: number;
  };
  const spans: CubicSpan[] = [];
  const segs = profileNode.segments;
  const isClosed = profileNode.closed !== false;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const nextStart = i < segs.length - 1
      ? segs[i + 1].start
      : (isClosed ? segs[0].start : profileNode.end);
    if (seg.kind === 'line') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) throw new Error(`open curve path segment ${i} is missing an end point`);
      const p0x = Number(seg.start[0]);
      const p0y = Number(seg.start[1]);
      const p1x = Number(endPt[0]);
      const p1y = Number(endPt[1]);
      const dx = p1x - p0x;
      const dy = p1y - p0y;
      const segLen = Math.hypot(dx, dy);
      spans.push({
        pts: [
          to3D(p0x, p0y),
          to3D(p0x + dx / 3, p0y + dy / 3),
          to3D(p0x + (2 * dx) / 3, p0y + (2 * dy) / 3),
          to3D(p1x, p1y),
        ],
        ws: [1, 1, 1, 1],
        spanWidth: Math.max(segLen, 1e-6),
      });
    } else if (seg.kind === 'arc') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) throw new Error(`open curve path arc segment ${i} is missing an end point`);
      const sx = Number(seg.start[0]);
      const sy = Number(seg.start[1]);
      const ex = Number(endPt[0]);
      const ey = Number(endPt[1]);
      const cx = Number(seg.center[0]);
      const cy = Number(seg.center[1]);
      const r = Math.hypot(sx - cx, sy - cy);
      if (!(r > 1e-6)) throw new Error(`open curve path arc segment ${i} has zero radius`);
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      const twoPi = Math.PI * 2;
      let sweep = seg.direction === 'cw'
        ? -(((a0 - a1) % twoPi + twoPi) % twoPi)
        : (((a1 - a0) % twoPi + twoPi) % twoPi);
      if (Math.abs(sweep) <= 1e-9) sweep = seg.direction === 'cw' ? -twoPi : twoPi;
      const nArcs = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-5));
      const dTheta = sweep / nArcs;
      const halfAbs = Math.abs(dTheta) * 0.5;
      const w1 = Math.cos(halfAbs);
      const rMid = r / w1;
      const wMid = (1 + 2 * w1) / 3;
      const denom = 1 + 2 * w1;
      // Match exact rational-cubic endpoint speed |C'(u)| = 2 * r * sin(|dTheta|/2) / du = 1
      // so adjacent sub-arcs AND tangent lines share continuous C1 velocity at every join (#5992).
      const arcSpanWidth = Math.max(2 * r * Math.sin(halfAbs), 1e-6);
      const snapZero = (v: number): number => (Math.abs(v) <= 1e-13 * Math.max(1, r) ? 0 : v);
      const pts2: [number, number][] = [];
      for (let k = 0; k <= nArcs; k++) {
        if (k === 0) pts2.push([sx, sy]);
        else if (k === nArcs) pts2.push([ex, ey]);
        else {
          const th = a0 + k * dTheta;
          pts2.push([cx + snapZero(r * Math.cos(th)), cy + snapZero(r * Math.sin(th))]);
        }
      }
      for (let k = 0; k < nArcs; k++) {
        const [q0x, q0y] = pts2[k];
        const [q2x, q2y] = pts2[k + 1];
        const thMid = a0 + (k + 0.5) * dTheta;
        const q1x = cx + snapZero(rMid * Math.cos(thMid));
        const q1y = cy + snapZero(rMid * Math.sin(thMid));
        // Exact degree elevation of rational quadratic [q0(1), q1(w1), q2(1)] to rational cubic.
        const c1x = (q0x + 2 * w1 * q1x) / denom;
        const c1y = (q0y + 2 * w1 * q1y) / denom;
        const c2x = (2 * w1 * q1x + q2x) / denom;
        const c2y = (2 * w1 * q1y + q2y) / denom;
        spans.push({
          pts: [to3D(q0x, q0y), to3D(c1x, c1y), to3D(c2x, c2y), to3D(q2x, q2y)],
          ws: [1, wMid, wMid, 1],
          spanWidth: arcSpanWidth,
        });
      }
    } else if (seg.kind === 'nurbs') {
      const cps = seg.controlPoints.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
      const ws = seg.weights ? seg.weights.map(Number) : cps.map(() => 1);
      if (seg.degree === 3 && cps.length === 4) {
        const p0 = to3D(cps[0][0], cps[0][1]);
        const p3 = to3D(cps[3][0], cps[3][1]);
        const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]);
        spans.push({
          pts: [p0, to3D(cps[1][0], cps[1][1]), to3D(cps[2][0], cps[2][1]), p3],
          ws: [ws[0], ws[1], ws[2], ws[3]],
          spanWidth: Math.max(chord, 1),
        });
      } else if (seg.degree === 2 && cps.length === 3) {
        const denom0 = ws[0] + 2 * ws[1];
        const denom1 = 2 * ws[1] + ws[2];
        const c1x = (ws[0] * cps[0][0] + 2 * ws[1] * cps[1][0]) / denom0;
        const c1y = (ws[0] * cps[0][1] + 2 * ws[1] * cps[1][1]) / denom0;
        const c2x = (2 * ws[1] * cps[1][0] + ws[2] * cps[2][0]) / denom1;
        const c2y = (2 * ws[1] * cps[1][1] + ws[2] * cps[2][1]) / denom1;
        const p0 = to3D(cps[0][0], cps[0][1]);
        const p3 = to3D(cps[2][0], cps[2][1]);
        const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]);
        spans.push({
          pts: [p0, to3D(c1x, c1y), to3D(c2x, c2y), p3],
          ws: [ws[0], denom0 / 3, denom1 / 3, ws[2]],
          spanWidth: Math.max(chord, 1),
        });
      } else {
        throw new Error(`open curve path nurbs segment ${i} must be degree 2 (3 control points) or degree 3 (4 control points)`);
      }
    }
  }
  if (spans.length === 0) {
    throw new Error('open curve path must contain at least one segment');
  }
  // Propagate knot intervals across G1-tangent joins using exact rational cubic endpoint velocities
  // (inVec = 3*(w1/w0)*(P1 - P0), outVec = 3*(w2/w3)*(P3 - P2)) so unequal-chord C1 `bezier + bezier`,
  // tangent `line + bezier`, and `line + arc` chains match exact C1 velocity across joins while
  // genuine kinks keep independent widths and fail `[OPEN_SWEEP_RAIL]` (#5992, #5981).
  const endTangents = spans.map((sp) => {
    const [p0, p1, p2, p3] = sp.pts;
    const [w0, w1, w2, w3] = sp.ws;
    const fIn = w0 > 0 ? 3 * (w1 / w0) : 3;
    const fOut = w3 > 0 ? 3 * (w2 / w3) : 3;
    const inVec: [number, number, number] = [fIn * (p1[0] - p0[0]), fIn * (p1[1] - p0[1]), fIn * (p1[2] - p0[2])];
    const outVec: [number, number, number] = [fOut * (p3[0] - p2[0]), fOut * (p3[1] - p2[1]), fOut * (p3[2] - p2[2])];
    return {
      inVec,
      outVec,
      inSpeed: Math.hypot(inVec[0], inVec[1], inVec[2]),
      outSpeed: Math.hypot(outVec[0], outVec[1], outVec[2]),
    };
  });
  const du: number[] = spans.map((sp) => Math.max(sp.spanWidth, 1e-6));
  for (let s = 1; s < spans.length; s++) {
    const prev = endTangents[s - 1];
    const cur = endTangents[s];
    if (prev.outSpeed > 1e-9 && cur.inSpeed > 1e-9) {
      const cosAngle =
        (prev.outVec[0] * cur.inVec[0] + prev.outVec[1] * cur.inVec[1] + prev.outVec[2] * cur.inVec[2]) /
        (prev.outSpeed * cur.inSpeed);
      if (cosAngle > 1 - 1e-6) {
        const matched = du[s - 1] * (cur.inSpeed / prev.outSpeed);
        if (Number.isFinite(matched) && matched > 1e-9) du[s] = matched;
      }
    }
  }
  let totalWidth = 0;
  for (const d of du) totalWidth += d;
  if (!(totalWidth > 1e-6)) totalWidth = spans.length;
  const controlPoints: [number, number, number][] = [spans[0].pts[0]];
  const weights: number[] = [spans[0].ws[0]];
  const knots: number[] = [0, 0, 0, 0];
  let accum = 0;
  for (let s = 0; s < spans.length; s++) {
    const sp = spans[s];
    controlPoints.push(sp.pts[1], sp.pts[2], sp.pts[3]);
    weights.push(sp.ws[1], sp.ws[2], sp.ws[3]);
    accum += du[s];
    if (s < spans.length - 1) {
      const u = accum / totalWidth;
      knots.push(u, u, u);
    } else {
      knots.push(1, 1, 1, 1);
    }
  }
  return { degree: 3, knots, controlPoints, weights };
}

function distPointSeg2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 > 1e-18 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Rejects sharp closed-polyline sweep paths whose miter setback or non-adjacent segment clearance folds over. */
export function assertClosedPolylineSweepClearance2D(
  pts: readonly (readonly [number, number])[],
  profileR: number,
  pathId: string,
): void {
  const n = pts.length;
  if (n < 3 || !(profileR > 0)) return;
  const lens: number[] = new Array(n);
  const dirs: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(l > 1e-6)) throw new Error(`sweep path "${pathId}" has degenerate zero-length segment ${i}`);
    lens[i] = l;
    dirs[i] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  }
  const setbacks: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const uIn = dirs[(i - 1 + n) % n], uOut = dirs[i];
    const cosA = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    if (cosA <= -0.95) throw new Error(`sweep path "${pathId}": the path bends too tightly at corner ${i} (near-180° reversal)`);
    setbacks[i] = profileR * Math.tan(Math.acos(cosA) * 0.5);
  }
  for (let i = 0; i < n; i++) {
    const sumSetback = setbacks[i] + setbacks[(i + 1) % n];
    if (sumSetback >= lens[i] - 1e-3) {
      throw new Error(`sweep path "${pathId}": the path bends too tightly for this profile (miter setback ${sumSetback.toFixed(2)} mm >= segment ${i} length ${lens[i].toFixed(2)} mm)`);
    }
  }
  const minClr = 2 * profileR - 1e-3;
  for (let i = 0; i < n; i++) {
    const a0 = pts[i], a1 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = pts[j], b1 = pts[(j + 1) % n];
      const d = Math.min(
        distPointSeg2D(a0[0], a0[1], b0[0], b0[1], b1[0], b1[1]),
        distPointSeg2D(a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]),
        distPointSeg2D(b0[0], b0[1], a0[0], a0[1], a1[0], a1[1]),
        distPointSeg2D(b1[0], b1[1], a0[0], a0[1], a1[0], a1[1]),
      );
      if (d <= minClr) {
        throw new Error(`sweep path "${pathId}": the path bends too tightly for this profile (non-adjacent segments ${i} and ${j} are ${d.toFixed(2)} mm apart < 2 * profile radius ${(2 * profileR).toFixed(2)} mm)`);
      }
    }
  }
}

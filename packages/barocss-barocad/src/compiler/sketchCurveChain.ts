import type { DocPlane, LoopSegment, ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  parseKvArgs,
  parseStrictBool,
  parseVec2,
} from './parseHelpers.js';
import type { SketchRecord } from './types.js';

const CURVE_CHAIN_CMD_RE = /^(?:move|line|arc|bezier|close)\b/i;
const VALID_MOVE_LINE_KEYS: ReadonlySet<string> = new Set(['to']);
const VALID_ARC_KEYS: ReadonlySet<string> = new Set(['to', 'r', 'radius', 'cw', 'large', 'via']);
const VALID_BEZIER_KEYS: ReadonlySet<string> = new Set(['c1', 'c2', 'to']);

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
    throw new Error(`arc r (${r} mm) must be >= half chord length (${halfChord.toFixed(4)} mm)`);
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
  const m = text.match(/^(move|line|arc|bezier|close)\b(.*)$/i);
  if (!m) throw new Error(`Unknown sketch curve command "${text}"`);
  const cmd = m[1].toLowerCase();
  const rest = m[2].trim();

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
    const rRaw = kv.r ?? kv.radius;
    if (hasVia && rRaw !== undefined) {
      throw new Error('arc: specify either r=<e> or via=[mx, my], not both');
    }
    if (!hasVia && rRaw === undefined) {
      throw new Error('arc requires either r=<e> or via=[mx, my]');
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
    profileNode,
  });
}

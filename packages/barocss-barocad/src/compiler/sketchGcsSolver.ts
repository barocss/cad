import { parseCommandHead } from './astDispatch.js';
import type { LoopSegment } from '@barocss/cad-model/doc';
import {
  solveGcs2D,
  type GcsCircle2,
  type GcsConstraint2,
  type GcsLine2,
  type GcsPoint2,
} from '@barocss/cad-model/sketch';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  parseKvArgs,
  parseStrictBool,
  parseVec2,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { SketchRecord } from './types.js';
import { validateHolesAgainstOuterLoop2D } from './sketchLoopValidation2d.js';
import type { ActiveSketchHost } from './sketchShapeHelpers.js';

const GCS_CMD_RE = /^(?:pt|seg|circ|constrain)\b/i;
const VALID_PT_KEYS: ReadonlySet<string> = new Set(['at', 'fixed']);
const VALID_CIRC_KEYS: ReadonlySet<string> = new Set(['r', 'radius', 'd', 'fixed']);

export interface SketchGcsState {
  readonly points: GcsPoint2[];
  readonly pointIds: Set<string>;
  readonly lines: GcsLine2[];
  readonly lineIds: Set<string>;
  readonly circles: GcsCircle2[];
  readonly circleIds: Set<string>;
  readonly constraints: GcsConstraint2[];
  constraintSeq: number;
}

export function isGcsSketchCommand(text: string): boolean {
  return GCS_CMD_RE.test(text);
}

function getOrInitGcsState(
  activeSketch: ActiveSketchHost,
  sketches: ReadonlyMap<string, SketchRecord>,
): SketchGcsState {
  if (activeSketch.curveChain) {
    throw new Error('Cannot mix GCS statements (pt/seg/circ/constrain) with curve chain commands');
  }
  if (sketches.has(activeSketch.id)) {
    throw new Error('Cannot mix GCS statements (pt/seg/circ/constrain) with single-primitive sketch statements');
  }
  if (!activeSketch.gcsState) {
    const fresh: SketchGcsState = {
      points: [],
      pointIds: new Set(),
      lines: [],
      lineIds: new Set(),
      circles: [],
      circleIds: new Set(),
      constraints: [],
      constraintSeq: 0,
    };
    activeSketch.gcsState = fresh;
  }
  return activeSketch.gcsState as SketchGcsState;
}

function parseConstraintCall(
  raw: string,
  state: SketchGcsState,
  env: Readonly<Record<string, number>>,
): GcsConstraint2 {
  const m = raw.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (!m) {
    throw new Error(`Invalid constrain syntax "${raw}" (expected e.g. constrain distance(p0, p1, 50))`);
  }
  const fn = m[1].toLowerCase().replace(/-/g, '_');
  const args = m[2].trim() ? splitTopLevelCommas(m[2]).map((s) => s.trim()) : [];
  const id = `c${++state.constraintSeq}`;

  const reqPt = (ref: string | undefined, idx: number): string => {
    if (!ref || !state.pointIds.has(ref)) {
      throw new Error(`constrain ${fn} arg ${idx + 1}: unknown point "${ref ?? ''}"`);
    }
    return ref;
  };
  const reqLine = (ref: string | undefined, idx: number): string => {
    if (!ref || !state.lineIds.has(ref)) {
      throw new Error(`constrain ${fn} arg ${idx + 1}: unknown line segment "${ref ?? ''}"`);
    }
    return ref;
  };
  const reqCirc = (ref: string | undefined, idx: number): string => {
    if (!ref || !state.circleIds.has(ref)) {
      throw new Error(`constrain ${fn} arg ${idx + 1}: unknown circle "${ref ?? ''}"`);
    }
    return ref;
  };
  const expectArity = (n: number): void => {
    if (args.length !== n) {
      throw new Error(`constrain ${fn} expects ${n} argument(s), got ${args.length}`);
    }
  };

  switch (fn) {
    case 'horizontal':
      expectArity(1);
      return { id, kind: 'horizontal', lineId: reqLine(args[0], 0) };
    case 'vertical':
      expectArity(1);
      return { id, kind: 'vertical', lineId: reqLine(args[0], 0) };
    case 'distance': {
      expectArity(3);
      const val = evalLengthExpr(args[2], env, 'constrain distance');
      if (!Number.isFinite(val) || !(val > 0)) throw new Error(`constrain distance requires positive finite value, got "${args[2]}"`);
      return { id, kind: 'distance', pointA: reqPt(args[0], 0), pointB: reqPt(args[1], 1), value: val };
    }
    case 'length': {
      expectArity(2);
      const val = evalLengthExpr(args[1], env, 'constrain length');
      if (!Number.isFinite(val) || !(val > 0)) throw new Error(`constrain length requires positive finite value, got "${args[1]}"`);
      return { id, kind: 'length', lineId: reqLine(args[0], 0), value: val };
    }
    case 'radius': {
      expectArity(2);
      const val = evalLengthExpr(args[1], env, 'constrain radius');
      if (!Number.isFinite(val) || !(val > 0)) throw new Error(`constrain radius requires positive finite value, got "${args[1]}"`);
      return { id, kind: 'radius', circleId: reqCirc(args[0], 0), value: val };
    }
    case 'equal':
    case 'equal_length': {
      expectArity(2);
      if (state.lineIds.has(args[0]) && state.lineIds.has(args[1])) {
        return { id, kind: 'equal-length', lineA: args[0], lineB: args[1] };
      }
      if (fn === 'equal' && state.circleIds.has(args[0]) && state.circleIds.has(args[1])) {
        return { id, kind: 'equal-radius', circleA: args[0], circleB: args[1] };
      }
      throw new Error(`constrain ${fn} expects two line segments (or two circles for equal)`);
    }
    case 'equal_radius':
      expectArity(2);
      return { id, kind: 'equal-radius', circleA: reqCirc(args[0], 0), circleB: reqCirc(args[1], 1) };
    case 'parallel':
      expectArity(2);
      return { id, kind: 'parallel', lineA: reqLine(args[0], 0), lineB: reqLine(args[1], 1) };
    case 'perpendicular':
      expectArity(2);
      return { id, kind: 'perpendicular', lineA: reqLine(args[0], 0), lineB: reqLine(args[1], 1) };
    case 'angle': {
      expectArity(3);
      const val = evalAngleExpr(args[2], env, 'constrain angle');
      if (!Number.isFinite(val) || val <= 0 || val >= 180) {
        throw new Error(`constrain angle requires value strictly in (0, 180) deg, got "${args[2]}"`);
      }
      return { id, kind: 'angle', lineA: reqLine(args[0], 0), lineB: reqLine(args[1], 1), value: val };
    }
    case 'midpoint':
      expectArity(2);
      return { id, kind: 'midpoint', pointId: reqPt(args[0], 0), lineId: reqLine(args[1], 1) };
    case 'point_on_line':
      expectArity(2);
      return { id, kind: 'point-on-line', pointId: reqPt(args[0], 0), lineId: reqLine(args[1], 1) };
    case 'point_on_circle':
      expectArity(2);
      return { id, kind: 'point-on-circle', pointId: reqPt(args[0], 0), circleId: reqCirc(args[1], 1) };
    case 'symmetric':
      expectArity(3);
      return { id, kind: 'symmetric', pointA: reqPt(args[0], 0), pointB: reqPt(args[1], 1), axisLineId: reqLine(args[2], 2) };
    case 'coincident':
      expectArity(2);
      return { id, kind: 'coincident', pointA: reqPt(args[0], 0), pointB: reqPt(args[1], 1) };
    case 'concentric':
      expectArity(2);
      return { id, kind: 'concentric', circleA: reqCirc(args[0], 0), circleB: reqCirc(args[1], 1) };
    case 'tangent': {
      expectArity(2);
      if (state.lineIds.has(args[0]) && state.circleIds.has(args[1])) {
        return { id, kind: 'tangent-line-circle', lineId: args[0], circleId: args[1] };
      }
      if (state.circleIds.has(args[0]) && state.lineIds.has(args[1])) {
        return { id, kind: 'tangent-line-circle', lineId: args[1], circleId: args[0] };
      }
      if (state.circleIds.has(args[0]) && state.circleIds.has(args[1])) {
        return { id, kind: 'tangent-circle-circle', circleA: args[0], circleB: args[1] };
      }
      throw new Error('constrain tangent expects (line, circle), (circle, line), or (circle, circle)');
    }
    default:
      throw new Error(`Unsupported constrain kind "${m[1]}"`);
  }
}

export function applyGcsSketchCommand(
  text: string,
  env: Readonly<Record<string, number>>,
  activeSketch: ActiveSketchHost,
  sketches: ReadonlyMap<string, SketchRecord>,
): boolean {
  if (!isGcsSketchCommand(text)) return false;
  const state = getOrInitGcsState(activeSketch, sketches);
  const head = parseCommandHead(text);
  const cmd = head.verb;
  if (cmd !== 'pt' && cmd !== 'seg' && cmd !== 'circ' && cmd !== 'constrain') return false;
  const rest = text.trimStart().slice(cmd.length).trim();

  if (cmd === 'pt') {
    const pm = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([\s\S]+)$/);
    if (!pm) throw new Error(`Invalid pt syntax "${text}" (expected pt <id> [x, y] [fixed=true])`);
    const [, id, tail] = pm;
    if (state.pointIds.has(id)) throw new Error(`Duplicate GCS point "${id}"`);
    let coordRaw: string | undefined;
    let kvRaw = '';
    if (tail.trim().startsWith('[')) {
      const closeIdx = tail.indexOf(']');
      if (closeIdx < 0) throw new Error(`Unterminated coordinate literal in "${text}"`);
      coordRaw = tail.slice(0, closeIdx + 1).trim();
      kvRaw = tail.slice(closeIdx + 1).trim();
    } else {
      kvRaw = tail;
    }
    const kv = parseKvArgs(kvRaw);
    assertAllowedKvKeys(kv, VALID_PT_KEYS, 'pt');
    const ptStr = coordRaw ?? kv.at;
    if (!ptStr) throw new Error(`pt "${id}" requires [x, y] coordinates`);
    const [x, y] = parseVec2(ptStr, env, 'length', `pt ${id}`);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`pt "${id}" coordinates must be finite`);
    const fixed = kv.fixed !== undefined ? parseStrictBool(kv.fixed, 'pt fixed', false) : false;
    state.points.push({ id, x, y, ...(fixed ? { fixed: true } : {}) });
    state.pointIds.add(id);
    if (fixed) {
      state.constraints.push({ id: `fix_${id}`, kind: 'fixed', pointId: id, x, y });
    }
    return true;
  }

  if (cmd === 'seg') {
    const parts = rest.split(/\s+/).filter(Boolean);
    if (parts.length !== 3) {
      throw new Error(`Invalid seg syntax "${text}" (expected seg <id> <pA> <pB>)`);
    }
    const [id, pA, pB] = parts;
    if (state.lineIds.has(id)) throw new Error(`Duplicate GCS line segment "${id}"`);
    if (!state.pointIds.has(pA)) throw new Error(`seg "${id}": unknown start point "${pA}"`);
    if (!state.pointIds.has(pB)) throw new Error(`seg "${id}": unknown end point "${pB}"`);
    if (pA === pB) throw new Error(`seg "${id}": start and end points must differ`);
    state.lines.push({ id, startPointId: pA, endPointId: pB });
    state.lineIds.add(id);
    return true;
  }

  if (cmd === 'circ') {
    const cm = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
    if (!cm) throw new Error(`Invalid circ syntax "${text}" (expected circ <id> <centerPt> r=<e> [fixed=true])`);
    const [, id, centerId, kvRaw] = cm;
    if (state.circleIds.has(id)) throw new Error(`Duplicate GCS circle "${id}"`);
    if (!state.pointIds.has(centerId)) throw new Error(`circ "${id}": unknown center point "${centerId}"`);
    const kv = parseKvArgs(kvRaw);
    assertAllowedKvKeys(kv, VALID_CIRC_KEYS, 'circ');
    const rRaw = kv.r ?? kv.radius;
    const radius = rRaw !== undefined
      ? evalLengthExpr(rRaw, env, `circ ${id} r`)
      : kv.d !== undefined
        ? evalLengthExpr(kv.d, env, `circ ${id} d`) / 2
        : NaN;
    if (!Number.isFinite(radius) || !(radius > 0)) {
      throw new Error(`circ "${id}" requires a positive finite r=<mm>`);
    }
    const fixedRadius = kv.fixed !== undefined ? parseStrictBool(kv.fixed, 'circ fixed', false) : false;
    state.circles.push({ id, centerPointId: centerId, radius, ...(fixedRadius ? { fixedRadius: true } : {}) });
    state.circleIds.add(id);
    return true;
  }

  // cmd === 'constrain'
  state.constraints.push(parseConstraintCall(rest, state, env));
  return true;
}

function pointInPolygon2D(pt: readonly [number, number], poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > pt[1]) !== (yj > pt[1]))
      && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function signedArea2D(pts: readonly (readonly [number, number])[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * sum;
}

function chainSolvedLines(
  lines: readonly GcsLine2[],
  ptById: ReadonlyMap<string, GcsPoint2>,
): [number, number][] {
  if (lines.length < 3) {
    throw new Error(`GCS sketch requires at least 3 connected line segments to form a closed profile (got ${lines.length})`);
  }
  const used = new Set<number>();
  const ring: [number, number][] = [];
  const p0 = ptById.get(lines[0].startPointId)!;
  const p1 = ptById.get(lines[0].endPointId)!;
  used.add(0);
  ring.push([p0.x, p0.y]);
  let curPtId = lines[0].endPointId;
  let curCoord: [number, number] = [p1.x, p1.y];
  const startCoord: [number, number] = [p0.x, p0.y];

  while (used.size < lines.length) {
    let nextIdx = -1;
    let nextEndId = '';
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue;
      const l = lines[i];
      const lpA = ptById.get(l.startPointId)!;
      const lpB = ptById.get(l.endPointId)!;
      if (l.startPointId === curPtId || Math.hypot(lpA.x - curCoord[0], lpA.y - curCoord[1]) <= 1e-4) {
        nextIdx = i;
        nextEndId = l.endPointId;
        break;
      }
      if (l.endPointId === curPtId || Math.hypot(lpB.x - curCoord[0], lpB.y - curCoord[1]) <= 1e-4) {
        nextIdx = i;
        nextEndId = l.startPointId;
        break;
      }
    }
    if (nextIdx < 0) {
      throw new Error('GCS sketch line segments do not form a single closed loop');
    }
    used.add(nextIdx);
    ring.push([curCoord[0], curCoord[1]]);
    curPtId = nextEndId;
    const np = ptById.get(curPtId)!;
    curCoord = [np.x, np.y];
  }

  if (Math.hypot(curCoord[0] - startCoord[0], curCoord[1] - startCoord[1]) > 1e-3) {
    throw new Error('GCS sketch line loop is open (final endpoint does not meet start vertex)');
  }
  const area = signedArea2D(ring);
  if (Math.abs(area) <= 1e-6) {
    throw new Error('GCS sketch solved to a degenerate zero-area loop');
  }
  if (area < 0) ring.reverse();
  return ring;
}

export function materializeGcsSketch(
  activeSketch: ActiveSketchHost | null,
  sketches: Map<string, SketchRecord>,
): void {
  if (!activeSketch?.gcsState) return;
  const state = activeSketch.gcsState as SketchGcsState;
  activeSketch.gcsState = undefined;

  if (state.points.length === 0) {
    throw new Error(`GCS sketch "${activeSketch.id}" declared no points`);
  }
  const solved = solveGcs2D({
    points: state.points,
    lines: state.lines,
    circles: state.circles,
    constraints: state.constraints,
  });
  if (!solved.converged || solved.status === 'conflicting' || solved.conflictingConstraintIds.length > 0) {
    const conflicts = solved.conflictingConstraintIds.length > 0
      ? ` (conflicting: ${solved.conflictingConstraintIds.join(', ')})`
      : '';
    throw new Error(`GCS solver failed on sketch "${activeSketch.id}" [status=${solved.status}, maxResidual=${solved.maxResidual.toExponential(2)}]${conflicts}`);
  }
  const ptById = new Map(solved.points.map((p) => [p.id, p]));
  if (state.lines.length === 0 && solved.circles.length === 1) {
    const c = solved.circles[0];
    const cp = ptById.get(c.centerPointId)!;
    if (!Number.isFinite(c.radius) || c.radius <= 0) throw new Error(`GCS circle "${c.id}" solved to non-positive radius`);
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      ...(activeSketch.planeRef !== undefined ? { planeRef: activeSketch.planeRef } : {}),
      profileNode: { kind: 'sketch', profile: 'circle', center: [cp.x, cp.y], radius: c.radius, plane: activeSketch.plane },
    });
    return;
  }

  const outerPts = chainSolvedLines(state.lines, ptById);
  const outerSegs: LoopSegment[] = outerPts.map((start, i) => ({
    kind: 'line',
    start,
    end: outerPts[(i + 1) % outerPts.length],
  }));
  const holes: LoopSegment[][] = [];
  for (const c of solved.circles) {
    const cp = ptById.get(c.centerPointId)!;
    if (!Number.isFinite(c.radius) || !(c.radius > 0)) {
      throw new Error(`GCS circle "${c.id}" solved to non-positive radius`);
    }
    if (pointInPolygon2D([cp.x, cp.y], outerPts)) {
      const holeLoop: LoopSegment[] = [
        { kind: 'arc', start: [cp.x + c.radius, cp.y], center: [cp.x, cp.y], direction: 'ccw' },
      ];
      try {
        validateHolesAgainstOuterLoop2D(outerSegs, holes, [holeLoop]);
      } catch (err) {
        throw new Error(`GCS circle "${c.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
      holes.push(holeLoop);
    }
  }
  sketches.set(activeSketch.id, {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    ...(activeSketch.planeRef !== undefined ? { planeRef: activeSketch.planeRef } : {}),
    profileNode: {
      kind: 'sketch',
      profile: 'polygon',
      points: outerPts,
      ...(holes.length > 0 ? { holes } : {}),
      plane: activeSketch.plane,
    },
  });
}

export function flushGcsSketch(
  activeSketch: ActiveSketchHost | null,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
): void {
  if (!activeSketch?.gcsState) return;
  if (failedSketches.has(activeSketch.id)) {
    activeSketch.gcsState = undefined;
    return;
  }
  try {
    materializeGcsSketch(activeSketch, sketches);
  } catch (err) {
    failedSketches.add(activeSketch.id);
    errors.push(err instanceof Error ? err.message : String(err));
  }
}

// External RS-274 / Fanuc / Haas .nc G-code backplotter.
// Parses modal unit (G20/G21), distance (G90/G91), and motion (G0/G1/G2/G3) blocks into
// normalized millimeter segments and flags rapid gouges and holder-vs-fixture collisions.

export const GCODE_BACKPLOTTER_SCHEMA = 'barocss-gcode-backplot-v1' as const;

export type BackplotVec3 = readonly [number, number, number];
export type BackplotMotion = 'rapid' | 'linear' | 'cw-arc' | 'ccw-arc';

export interface BackplotAabb3 {
  readonly id?: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface BackplotMove {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly motion: BackplotMotion;
  readonly from: BackplotVec3;
  readonly to: BackplotVec3;
  readonly feedRateMMPerMin: number;
  readonly spindleRpm: number;
  readonly toolNumber: number;
  readonly lengthMM: number;
}

export interface BackplotViolation {
  readonly code: 'RAPID_GOUGE' | 'FIXTURE_COLLISION' | 'INVALID_LINE';
  readonly severity: 'error' | 'warning';
  readonly lineNumber: number;
  readonly message: string;
  readonly positionMM: BackplotVec3;
  readonly fixtureId?: string;
}

export interface BackplotOptions {
  /** Stock top Z (mm). Rapid moves below this Z inside stock XY bounds trigger RAPID_GOUGE. */
  readonly stockTopZMM?: number;
  /** Optional stock XY footprint to scope rapid-gouge detection. */
  readonly stockBoundsXY?: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  };
  /** Rapid traverse rate (mm/min) used for cycle-time estimation. Defaults to 10000. */
  readonly rapidRateMMPerMin?: number;
  /** Effective tool/holder radius (mm) for fixture collision checks. Defaults to 0. */
  readonly holderRadiusMM?: number;
  /** Fixture keep-out AABBs (mm). */
  readonly fixtureZones?: readonly BackplotAabb3[];
}

export interface BackplotResult {
  readonly schema: typeof GCODE_BACKPLOTTER_SCHEMA;
  readonly ok: boolean;
  readonly moveCount: number;
  readonly moves: readonly BackplotMove[];
  readonly violations: readonly BackplotViolation[];
  readonly rapidGougeCount: number;
  readonly fixtureCollisionCount: number;
  readonly totalRapidDistanceMM: number;
  readonly totalCutDistanceMM: number;
  readonly estimatedCycleTimeSec: number;
  readonly boundsMM: {
    readonly min: BackplotVec3;
    readonly max: BackplotVec3;
  } | null;
}

const MM_PER_INCH = 25.4;

function stripComments(line: string): string {
  // Remove inline parenthetical comments and trailing semicolon comments.
  return line
    .replace(/\([^)]*\)/g, '')
    .split(';')[0]
    .trim();
}

function segmentIntersectsAabb(
  a: BackplotVec3,
  b: BackplotVec3,
  box: BackplotAabb3,
  padXY: number,
): boolean {
  const min: BackplotVec3 = [box.minX - padXY, box.minY - padXY, box.minZ];
  const max: BackplotVec3 = [box.maxX + padXY, box.maxY + padXY, box.maxZ];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-12) {
      if (a[i] < min[i] || a[i] > max[i]) return false;
      continue;
    }
    const inv = 1 / d;
    let tn = (min[i] - a[i]) * inv;
    let tf = (max[i] - a[i]) * inv;
    if (tn > tf) {
      const tmp = tn;
      tn = tf;
      tf = tmp;
    }
    t0 = Math.max(t0, tn);
    t1 = Math.min(t1, tf);
    if (t0 > t1) return false;
  }
  return true;
}

type ArcPlane = 'XY' | 'XZ' | 'YZ';

interface ArcGeometry {
  readonly uAxis: 0 | 1 | 2;
  readonly vAxis: 0 | 1 | 2;
  readonly wAxis: 0 | 1 | 2;
  readonly cu: number;
  readonly cv: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number;
  readonly lengthMM: number;
}

function planeAxes(plane: ArcPlane): readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] {
  if (plane === 'XZ') return [2, 0, 1]; // G18: Z x X = +Y
  if (plane === 'YZ') return [1, 2, 0]; // G19: Y x Z = +X
  return [0, 1, 2]; // G17: X x Y = +Z
}

function buildArcGeometry(
  cur: BackplotVec3,
  to: BackplotVec3,
  motion: 'cw-arc' | 'ccw-arc',
  plane: ArcPlane,
  offsets: { i?: number; j?: number; k?: number; r?: number },
): ArcGeometry | null {
  const [uAxis, vAxis, wAxis] = planeAxes(plane);
  const offArr: readonly [number | undefined, number | undefined, number | undefined] = [
    offsets.i,
    offsets.j,
    offsets.k,
  ];
  const hasIJK = offArr[uAxis] !== undefined || offArr[vAxis] !== undefined;
  let cu: number;
  let cv: number;
  let radius: number;

  if (hasIJK) {
    const offU = offArr[uAxis] ?? 0;
    const offV = offArr[vAxis] ?? 0;
    cu = cur[uAxis] + offU;
    cv = cur[vAxis] + offV;
    radius = Math.hypot(cur[uAxis] - cu, cur[vAxis] - cv);
    if (radius <= 1e-9) return null;
  } else if (offsets.r !== undefined && Math.abs(offsets.r) > 1e-9) {
    const du = to[uAxis] - cur[uAxis];
    const dv = to[vAxis] - cur[vAxis];
    const chord = Math.hypot(du, dv);
    if (chord <= 1e-9) return null;
    radius = Math.max(Math.abs(offsets.r), chord * 0.5);
    const h = Math.sqrt(Math.max(0, radius * radius - chord * chord * 0.25));
    const mu = (cur[uAxis] + to[uAxis]) * 0.5;
    const mv = (cur[vAxis] + to[vAxis]) * 0.5;
    // Left normal to chord (du, dv) is (-dv/chord, du/chord).
    const side = (motion === 'ccw-arc' ? 1 : -1) * (offsets.r >= 0 ? 1 : -1);
    cu = mu + side * h * (-dv / chord);
    cv = mv + side * h * (du / chord);
  } else {
    return null;
  }

  const startAngle = Math.atan2(cur[vAxis] - cv, cur[uAxis] - cu);
  const endAngle = Math.atan2(to[vAxis] - cv, to[uAxis] - cu);
  let sweep = endAngle - startAngle;
  if (motion === 'ccw-arc') {
    if (sweep <= 1e-9) sweep += Math.PI * 2;
  } else {
    if (sweep >= -1e-9) sweep -= Math.PI * 2;
  }
  const arcLen2D = radius * Math.abs(sweep);
  const dw = to[wAxis] - cur[wAxis];
  const lengthMM = Math.hypot(arcLen2D, dw);

  return { uAxis, vAxis, wAxis, cu, cv, radius, startAngle, sweep, lengthMM };
}

function evalArcPoint(
  cur: BackplotVec3,
  to: BackplotVec3,
  arc: ArcGeometry,
  t: number,
): BackplotVec3 {
  const angle = arc.startAngle + arc.sweep * t;
  const p: [number, number, number] = [0, 0, 0];
  p[arc.uAxis] = arc.cu + arc.radius * Math.cos(angle);
  p[arc.vAxis] = arc.cv + arc.radius * Math.sin(angle);
  p[arc.wAxis] = cur[arc.wAxis] + (to[arc.wAxis] - cur[arc.wAxis]) * t;
  return p;
}

function sampleArcSegments(
  cur: BackplotVec3,
  to: BackplotVec3,
  arc: ArcGeometry,
): readonly BackplotVec3[] {
  const stepsByAngle = Math.ceil((Math.abs(arc.sweep) * 180) / (Math.PI * 5));
  const stepsByLen = Math.ceil(arc.lengthMM / 2);
  const steps = Math.max(8, Math.min(360, Math.max(stepsByAngle, stepsByLen)));
  const pts: BackplotVec3[] = [cur];
  for (let s = 1; s < steps; s++) {
    pts.push(evalArcPoint(cur, to, arc, s / steps));
  }
  pts.push(to);
  return pts;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Backplot an external RS-274 / Fanuc / Haas `.nc` G-code string into millimeter moves,
 * flagging rapid gouges into stock and tool/holder collisions against fixture keep-out zones.
 */
export function backplotGCodeProgram(
  gcode: string,
  options: BackplotOptions = {},
): BackplotResult {
  if (typeof gcode !== 'string') {
    throw new TypeError('backplotGCodeProgram: gcode must be a string');
  }

  const rapidRate = options.rapidRateMMPerMin ?? 10_000;
  const holderR = options.holderRadiusMM ?? 0;
  const stockTopZ = options.stockTopZMM;
  const stockXY = options.stockBoundsXY;
  const fixtures = options.fixtureZones ?? [];

  let unitScale = 1; // G21 mm default
  let absolute = true; // G90 default
  let plane: ArcPlane = 'XY'; // G17 default
  let motion: BackplotMotion = 'rapid';
  let cur: BackplotVec3 = [0, 0, 0];
  let feed = 500;
  let spindle = 0;
  let tool = 0;

  const moves: BackplotMove[] = [];
  const violations: BackplotViolation[] = [];
  let totalRapid = 0;
  let totalCut = 0;
  let timeSec = 0;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const expandBounds = (p: BackplotVec3) => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[2] > maxZ) maxZ = p[2];
  };

  const stockBox: BackplotAabb3 | null = stockTopZ !== undefined
    ? {
        minX: stockXY ? stockXY.minX - 1e-6 : Number.NEGATIVE_INFINITY,
        maxX: stockXY ? stockXY.maxX + 1e-6 : Number.POSITIVE_INFINITY,
        minY: stockXY ? stockXY.minY - 1e-6 : Number.NEGATIVE_INFINITY,
        maxY: stockXY ? stockXY.maxY + 1e-6 : Number.POSITIVE_INFINITY,
        minZ: Number.NEGATIVE_INFINITY,
        maxZ: stockTopZ - 1e-6,
      }
    : null;

  const lines = gcode.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const rawLine = lines[i];
    const clean = stripComments(rawLine).toUpperCase();
    if (!clean || clean === '%') continue;

    // Collect all word tokens first so RS-274 modal group words (G20/G21, G90/G91, G17-G19, G0-G3)
    // take effect before axis/offset/feed words regardless of intra-block word order.
    const tokens: Array<{ readonly code: string; readonly val: number }> = [];
    for (const m of clean.matchAll(/([A-Z])([+-]?(?:\d+\.?\d*|\.\d+))/g)) {
      const code = m[1];
      const val = Number(m[2]);
      if (!Number.isFinite(val)) {
        violations.push({
          code: 'INVALID_LINE',
          severity: 'warning',
          lineNumber,
          message: `Non-finite numeric value for word '${code}'`,
          positionMM: cur,
        });
        continue;
      }
      tokens.push({ code, val });
    }

    // Pass 1: Modal group words, spindle, and tool selection.
    for (const { code, val } of tokens) {
      if (code === 'G') {
        const g = Math.round(val);
        if (g === 0) motion = 'rapid';
        else if (g === 1) motion = 'linear';
        else if (g === 2) motion = 'cw-arc';
        else if (g === 3) motion = 'ccw-arc';
        else if (g === 17) plane = 'XY';
        else if (g === 18) plane = 'XZ';
        else if (g === 19) plane = 'YZ';
        else if (g === 20) unitScale = MM_PER_INCH;
        else if (g === 21) unitScale = 1;
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
      } else if (code === 'S') {
        if (val >= 0) spindle = val;
      } else if (code === 'T') {
        if (val >= 0) tool = Math.round(val);
      }
    }

    // Pass 2: Axis, arc offset (I/J/K/R), and feed words using resolved modal state.
    let hasAxisWord = false;
    let hasArcOffset = false;
    let nextX = cur[0];
    let nextY = cur[1];
    let nextZ = cur[2];
    const arcOffsets: { i?: number; j?: number; k?: number; r?: number } = {};

    for (const { code, val } of tokens) {
      switch (code) {
        case 'X':
          nextX = absolute ? val * unitScale : cur[0] + val * unitScale;
          hasAxisWord = true;
          break;
        case 'Y':
          nextY = absolute ? val * unitScale : cur[1] + val * unitScale;
          hasAxisWord = true;
          break;
        case 'Z':
          nextZ = absolute ? val * unitScale : cur[2] + val * unitScale;
          hasAxisWord = true;
          break;
        case 'I':
          arcOffsets.i = val * unitScale;
          hasArcOffset = true;
          break;
        case 'J':
          arcOffsets.j = val * unitScale;
          hasArcOffset = true;
          break;
        case 'K':
          arcOffsets.k = val * unitScale;
          hasArcOffset = true;
          break;
        case 'R':
          arcOffsets.r = val * unitScale;
          hasArcOffset = true;
          break;
        case 'F':
          if (val > 0) feed = val * unitScale;
          break;
        default:
          break;
      }
    }

    const isArcMotion = motion === 'cw-arc' || motion === 'ccw-arc';
    if (!hasAxisWord && !(isArcMotion && hasArcOffset)) continue;

    const to: BackplotVec3 = [round3(nextX), round3(nextY), round3(nextZ)];
    const arc = (motion === 'cw-arc' || motion === 'ccw-arc')
      ? buildArcGeometry(cur, to, motion, plane, arcOffsets)
      : null;
    const len = arc ? arc.lengthMM : Math.hypot(to[0] - cur[0], to[1] - cur[1], to[2] - cur[2]);
    const move: BackplotMove = {
      lineNumber,
      rawLine,
      motion,
      from: cur,
      to,
      feedRateMMPerMin: round3(feed),
      spindleRpm: spindle,
      toolNumber: tool,
      lengthMM: round3(len),
    };
    moves.push(move);
    expandBounds(cur);
    expandBounds(to);

    // Expand exact circular arc extrema (cardinal points inside sweep) and build swept polyline.
    let sweptPts: readonly BackplotVec3[] | null = null;
    if (arc) {
      for (const cardinal of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
        let delta = cardinal - arc.startAngle;
        if (arc.sweep > 0) {
          delta = ((delta % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          if (delta > 1e-9 && delta < arc.sweep - 1e-9) {
            expandBounds(evalArcPoint(cur, to, arc, delta / arc.sweep));
          }
        } else {
          delta = ((delta % (Math.PI * 2)) - Math.PI * 2) % (Math.PI * 2);
          if (delta < -1e-9 && delta > arc.sweep + 1e-9) {
            expandBounds(evalArcPoint(cur, to, arc, delta / arc.sweep));
          }
        }
      }
      if (fixtures.length > 0) {
        sweptPts = sampleArcSegments(cur, to, arc);
      }
    }

    if (motion === 'rapid') {
      totalRapid += len;
      timeSec += rapidRate > 0 ? (len / rapidRate) * 60 : 0;
    } else {
      totalCut += len;
      timeSec += feed > 0 ? (len / feed) * 60 : 0;
    }

    // Check rapid gouge into stock along the full 3D segment (allowing pure vertical retract straight up).
    if (motion === 'rapid' && stockBox !== null && stockTopZ !== undefined) {
      const lateralDist = Math.hypot(to[0] - cur[0], to[1] - cur[1]);
      const isPureVerticalRetract = lateralDist <= 1e-6 && to[2] >= cur[2] - 1e-6;
      if (!isPureVerticalRetract && segmentIntersectsAabb(cur, to, stockBox, 0)) {
        violations.push({
          code: 'RAPID_GOUGE',
          severity: 'error',
          lineNumber,
          message: `Rapid move traverses below stock top Z=${stockTopZ.toFixed(3)} mm (from Z=${cur[2].toFixed(3)} to Z=${to[2].toFixed(3)} mm)`,
          positionMM: to,
        });
      }
    }

    // Check holder/tool collision against fixture keep-out zones (exact swept polyline for arcs).
    for (const zone of fixtures) {
      if (sweptPts) {
        for (let k = 1; k < sweptPts.length; k++) {
          const p0 = sweptPts[k - 1];
          const p1 = sweptPts[k];
          if (segmentIntersectsAabb(p0, p1, zone, holderR)) {
            violations.push({
              code: 'FIXTURE_COLLISION',
              severity: 'error',
              lineNumber,
              message: `Tool/holder arc intersects fixture zone '${zone.id ?? 'fixture'}'`,
              positionMM: [round3((p0[0] + p1[0]) * 0.5), round3((p0[1] + p1[1]) * 0.5), round3((p0[2] + p1[2]) * 0.5)],
              fixtureId: zone.id,
            });
            break;
          }
        }
      } else if (segmentIntersectsAabb(cur, to, zone, holderR)) {
        violations.push({
          code: 'FIXTURE_COLLISION',
          severity: 'error',
          lineNumber,
          message: `Tool/holder segment intersects fixture zone '${zone.id ?? 'fixture'}'`,
          positionMM: to,
          fixtureId: zone.id,
        });
      }
    }

    cur = to;
  }

  const rapidGougeCount = violations.filter(v => v.code === 'RAPID_GOUGE').length;
  const fixtureCollisionCount = violations.filter(v => v.code === 'FIXTURE_COLLISION').length;

  return {
    schema: GCODE_BACKPLOTTER_SCHEMA,
    ok: rapidGougeCount === 0 && fixtureCollisionCount === 0,
    moveCount: moves.length,
    moves,
    violations,
    rapidGougeCount,
    fixtureCollisionCount,
    totalRapidDistanceMM: round3(totalRapid),
    totalCutDistanceMM: round3(totalCut),
    estimatedCycleTimeSec: round3(timeSec),
    boundsMM: moves.length > 0
      ? { min: [round3(minX), round3(minY), round3(minZ)], max: [round3(maxX), round3(maxY), round3(maxZ)] }
      : null,
  };
}

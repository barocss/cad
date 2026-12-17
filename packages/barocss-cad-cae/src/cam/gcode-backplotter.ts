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

  const lines = gcode.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const rawLine = lines[i];
    const clean = stripComments(rawLine).toUpperCase();
    if (!clean || clean === '%') continue;

    // Parse word tokens (letter + optional signed float).
    const matches = clean.matchAll(/([A-Z])([+-]?(?:\d+\.?\d*|\.\d+))/g);
    let hasAxisWord = false;
    let nextX = cur[0];
    let nextY = cur[1];
    let nextZ = cur[2];

    for (const m of matches) {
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
      switch (code) {
        case 'G': {
          const g = Math.round(val);
          if (g === 0) motion = 'rapid';
          else if (g === 1) motion = 'linear';
          else if (g === 2) motion = 'cw-arc';
          else if (g === 3) motion = 'ccw-arc';
          else if (g === 20) unitScale = MM_PER_INCH;
          else if (g === 21) unitScale = 1;
          else if (g === 90) absolute = true;
          else if (g === 91) absolute = false;
          break;
        }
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
        case 'F':
          if (val > 0) feed = val * unitScale;
          break;
        case 'S':
          if (val >= 0) spindle = val;
          break;
        case 'T':
          if (val >= 0) tool = Math.round(val);
          break;
        default:
          break;
      }
    }

    if (!hasAxisWord) continue;

    const to: BackplotVec3 = [round3(nextX), round3(nextY), round3(nextZ)];
    const len = Math.hypot(to[0] - cur[0], to[1] - cur[1], to[2] - cur[2]);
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

    if (motion === 'rapid') {
      totalRapid += len;
      timeSec += rapidRate > 0 ? (len / rapidRate) * 60 : 0;
    } else {
      totalCut += len;
      timeSec += feed > 0 ? (len / feed) * 60 : 0;
    }

    // Check rapid gouge into stock.
    if (motion === 'rapid' && stockTopZ !== undefined) {
      const endBelow = to[2] < stockTopZ - 1e-6;
      const inXY = !stockXY || (
        to[0] >= stockXY.minX - 1e-6 && to[0] <= stockXY.maxX + 1e-6 &&
        to[1] >= stockXY.minY - 1e-6 && to[1] <= stockXY.maxY + 1e-6
      );
      if (endBelow && inXY) {
        violations.push({
          code: 'RAPID_GOUGE',
          severity: 'error',
          lineNumber,
          message: `Rapid move plunges to Z=${to[2].toFixed(3)} mm below stock top Z=${stockTopZ.toFixed(3)} mm`,
          positionMM: to,
        });
      }
    }

    // Check holder/tool collision against fixture keep-out zones.
    for (const zone of fixtures) {
      if (segmentIntersectsAabb(cur, to, zone, holderR)) {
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

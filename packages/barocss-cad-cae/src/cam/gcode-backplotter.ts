// External RS-274 / Fanuc / Haas .nc G-code backplotter.
// Parses modal unit (G20/G21), distance (G90/G91), and motion (G0/G1/G2/G3) blocks into
// normalized millimeter segments and flags rapid gouges and holder-vs-fixture collisions.

import {
  MAX_EXTENDED_WCS_P,
  getEffectiveToolDiameterOffsetMM,
  getEffectiveToolLengthOffsetMM,
  inspectCamOffsetUsage,
  normalizeWcsCode,
  resolveToolOffsetByDiameterRegister,
  resolveToolOffsetByLengthRegister,
  resolveToolOffsetByToolNumber,
  resolveWorkOffset,
  type CamOffsetAssumption,
  type CamOffsetDeclaration,
  type CamOffsetInspectionReport,
  type CamOffsetVec3,
  type CamWcsCode,
} from './cam-offset-tables.js';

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
  /** Active WCS modal on this block (if declared/selected in program). */
  readonly activeWcs?: CamWcsCode;
  /** Active tool length offset register (`H#`) when G43/G44 is active, or `null` when G49/inactive. */
  readonly activeHRegister?: number | null;
  /** Active tool diameter offset register (`D#`) when G41/G42 is active, or `null` when G40/inactive. */
  readonly activeDRegister?: number | null;
  /** Machine-space start point computed from declared WCS origin + active H/D offsets (#4945). */
  readonly machineFrom?: BackplotVec3;
  /** Machine-space end point computed from declared WCS origin + active H/D offsets (#4945). */
  readonly machineTo?: BackplotVec3;
  /** Declared WCS origin applied to this move (present only when WCS is declared). */
  readonly appliedWcsOriginMM?: CamOffsetVec3;
  /** Signed effective tool length offset (mm) applied on Z when G43/G44 is active and H# is declared. */
  readonly appliedLengthOffsetMM?: number;
  /** Effective tool diameter offset (mm) applied when G41/G42 is active and D# is declared. */
  readonly appliedDiameterOffsetMM?: number;
}

export interface BackplotViolation {
  readonly code: 'RAPID_GOUGE' | 'FIXTURE_COLLISION' | 'INVALID_LINE' | 'OFFSET_MODAL_MISMATCH';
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
  /** Optional declarative WCS & tool offset table (#4945) used to compute machine coordinates and audit modal consistency. */
  readonly offsets?: CamOffsetDeclaration;
  /** Coordinate space of `fixtureZones` ('part' default, or 'machine' when checking in machine coordinates). */
  readonly fixtureCoordinateSpace?: 'part' | 'machine';
}

export interface BackplotResult {
  readonly schema: typeof GCODE_BACKPLOTTER_SCHEMA;
  readonly ok: boolean;
  readonly moveCount: number;
  readonly moves: readonly BackplotMove[];
  readonly violations: readonly BackplotViolation[];
  readonly rapidGougeCount: number;
  readonly fixtureCollisionCount: number;
  readonly modalMismatchCount: number;
  readonly totalRapidDistanceMM: number;
  readonly totalCutDistanceMM: number;
  readonly estimatedCycleTimeSec: number;
  readonly boundsMM: {
    readonly min: BackplotVec3;
    readonly max: BackplotVec3;
  } | null;
  /** Machine-space bounds computed by applying declared WCS + tool offsets (#4945). */
  readonly machineBoundsMM: {
    readonly min: BackplotVec3;
    readonly max: BackplotVec3;
  } | null;
  /** WCS & tool offset inspection summary for the backplotted program (#4945). */
  readonly offsetInspection?: CamOffsetInspectionReport;
  /** Explicit undeclared offset assumptions recorded during backplot (#4945). */
  readonly undeclaredAssumptions: readonly CamOffsetAssumption[];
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
  const offsetsDecl = options.offsets;
  const fixtureSpace = options.fixtureCoordinateSpace ?? 'part';

  let unitScale = 1; // G21 mm default
  let absolute = true; // G90 default
  let plane: ArcPlane = 'XY'; // G17 default
  let motion: BackplotMotion = 'rapid';
  let cur: BackplotVec3 = [0, 0, 0];
  let feed = 500;
  let spindle = 0;
  let tool = 0;
  let stagedTool = 0;
  let activeWcs: CamWcsCode | undefined = undefined;
  let activeHRegister: number | null = null;
  let lengthCompSign: 0 | 1 | -1 = 0;
  let activeDRegister: number | null = null;
  let cutterCompMode: 'off' | 'left' | 'right' = 'off';
  let reportedMissingDeclaredWcs = false;
  const seenToolUsage = new Map<number, { usesLengthComp: boolean; usesDiameterComp: boolean }>();
  const recordToolUsage = (tNum: number, lenComp: boolean, diamComp: boolean) => {
    if (tNum < 1) return;
    const prev = seenToolUsage.get(tNum);
    seenToolUsage.set(tNum, {
      usesLengthComp: (prev?.usesLengthComp ?? false) || lenComp,
      usesDiameterComp: (prev?.usesDiameterComp ?? false) || diamComp,
    });
  };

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

  let mMinX = Number.POSITIVE_INFINITY;
  let mMaxX = Number.NEGATIVE_INFINITY;
  let mMinY = Number.POSITIVE_INFINITY;
  let mMaxY = Number.NEGATIVE_INFINITY;
  let mMinZ = Number.POSITIVE_INFINITY;
  let mMaxZ = Number.NEGATIVE_INFINITY;
  let hasMachineBounds = false;

  const expandBounds = (p: BackplotVec3) => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[2] > maxZ) maxZ = p[2];
  };

  const expandMachineBounds = (p: BackplotVec3) => {
    if (p[0] < mMinX) mMinX = p[0];
    if (p[0] > mMaxX) mMaxX = p[0];
    if (p[1] < mMinY) mMinY = p[1];
    if (p[1] > mMaxY) mMaxY = p[1];
    if (p[2] < mMinZ) mMinZ = p[2];
    if (p[2] > mMaxZ) mMaxZ = p[2];
    hasMachineBounds = true;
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
  // Detect ATC M6/M06 usage across program so Fanuc T# carousel pre-staging does not prematurely
  // overwrite the active spindle tool before M06 executes, while preserving direct T# switching on non-ATC programs.
  const hasToolChangeM6 = lines.some(raw => /\bM0*6\b/.test(stripComments(raw).toUpperCase()));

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

    // Pass 1: Modal group words, WCS/offset registers, spindle, and tool selection.
    let sawG54Dot1 = false;
    let blockP: number | null = null;
    let blockStdWcs: CamWcsCode | null = null;
    let sawG43 = false;
    let sawG44 = false;
    let sawG49 = false;
    let blockCutterComp: 'G40' | 'G41' | 'G42' | null = null;
    let blockH: number | null = null;
    let blockD: number | null = null;
    let sawM6 = false;

    for (const { code, val } of tokens) {
      if (code === 'G') {
        if (Math.abs(val - 54.1) < 1e-6) {
          sawG54Dot1 = true;
          continue;
        }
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
        else if (g === 40) blockCutterComp = 'G40';
        else if (g === 41) blockCutterComp = 'G41';
        else if (g === 42) blockCutterComp = 'G42';
        else if (g === 43) sawG43 = true;
        else if (g === 44) sawG44 = true;
        else if (g === 49) sawG49 = true;
        else if (g >= 54 && g <= 59 && Math.abs(val - g) < 1e-6) blockStdWcs = `G${g}` as CamWcsCode;
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
      } else if (code === 'M') {
        if (Math.round(val) === 6 && Math.abs(val - 6) < 1e-6) {
          sawM6 = true;
        }
      } else if (code === 'P') {
        blockP = val;
      } else if (code === 'H') {
        blockH = val;
      } else if (code === 'D') {
        blockD = val;
      } else if (code === 'S') {
        if (val >= 0) spindle = val;
      } else if (code === 'T') {
        if (val >= 0) {
          stagedTool = Math.round(val);
          if (!hasToolChangeM6) {
            tool = stagedTool;
            recordToolUsage(tool, false, false);
          }
        }
      }
    }
    if (sawM6 && stagedTool >= 0) {
      tool = stagedTool;
      recordToolUsage(tool, false, false);
    }

    if (sawG54Dot1) {
      if (blockP === null || !Number.isInteger(blockP) || blockP < 1 || blockP > MAX_EXTENDED_WCS_P) {
        violations.push({
          code: 'OFFSET_MODAL_MISMATCH',
          severity: 'error',
          lineNumber,
          message: `G54.1 extended WCS requires integer P1..P${MAX_EXTENDED_WCS_P} (got P=${String(blockP)})`,
          positionMM: cur,
        });
      } else {
        activeWcs = normalizeWcsCode(`G54.1 P${blockP}`);
      }
    } else if (blockStdWcs) {
      activeWcs = blockStdWcs;
    }

    if ((sawG54Dot1 || blockStdWcs) && activeWcs && offsetsDecl) {
      if (offsetsDecl.workOffsets.activeWcs && activeWcs !== offsetsDecl.workOffsets.activeWcs) {
        violations.push({
          code: 'OFFSET_MODAL_MISMATCH',
          severity: 'error',
          lineNumber,
          message: `WCS modal ${activeWcs} does not match declared activeWcs ${offsetsDecl.workOffsets.activeWcs}`,
          positionMM: cur,
        });
      }
      const wEntry = resolveWorkOffset(offsetsDecl, activeWcs);
      if (!wEntry || !wEntry.declared || !wEntry.originMM) {
        violations.push({
          code: 'OFFSET_MODAL_MISMATCH',
          severity: 'error',
          lineNumber,
          message: `WCS modal ${activeWcs} references undeclared work offset in WorkOffsetTable`,
          positionMM: cur,
        });
      }
    }

    if (sawG49) {
      lengthCompSign = 0;
      activeHRegister = null;
    }
    if (sawG43 || sawG44) {
      const lenCode = sawG44 ? 'G44' : 'G43';
      const hReg = blockH !== null && Number.isInteger(blockH) && blockH >= 1 ? blockH : null;
      lengthCompSign = sawG44 ? -1 : 1;
      activeHRegister = hReg;
      if (tool >= 1) recordToolUsage(tool, true, false);
      if (offsetsDecl) {
        const declaredTool = tool >= 1 ? resolveToolOffsetByToolNumber(offsetsDecl, tool) : undefined;
        const expectedH = declaredTool?.lengthOffsetRegister ?? (tool >= 1 ? tool : null);
        if (hReg === null) {
          violations.push({
            code: 'OFFSET_MODAL_MISMATCH',
            severity: 'error',
            lineNumber,
            message: `${lenCode} tool-length compensation requires a positive integer H-register (got H=${String(blockH)})`,
            positionMM: cur,
          });
        } else if (expectedH !== null && hReg !== expectedH) {
          violations.push({
            code: 'OFFSET_MODAL_MISMATCH',
            severity: 'error',
            lineNumber,
            message: `${lenCode} H${hReg} does not match declared lengthOffsetRegister H${expectedH} for active tool T${tool}`,
            positionMM: cur,
          });
        } else {
          const hEntry = resolveToolOffsetByLengthRegister(offsetsDecl, hReg);
          if (!hEntry || !hEntry.lengthDeclared || hEntry.lengthOffsetMM === undefined) {
            violations.push({
              code: 'OFFSET_MODAL_MISMATCH',
              severity: 'error',
              lineNumber,
              message: `${lenCode} H${hReg} references undeclared tool length offset in ToolOffsetTable`,
              positionMM: cur,
            });
          }
        }
      }
    }

    if (blockCutterComp === 'G40') {
      cutterCompMode = 'off';
      activeDRegister = null;
    } else if (blockCutterComp === 'G41' || blockCutterComp === 'G42') {
      const dReg = blockD !== null && Number.isInteger(blockD) && blockD >= 1 ? blockD : null;
      cutterCompMode = blockCutterComp === 'G41' ? 'left' : 'right';
      activeDRegister = dReg;
      if (tool >= 1) recordToolUsage(tool, false, true);
      if (offsetsDecl) {
        const declaredTool = tool >= 1 ? resolveToolOffsetByToolNumber(offsetsDecl, tool) : undefined;
        const expectedD = declaredTool?.diameterOffsetRegister ?? (tool >= 1 ? tool : null);
        if (dReg === null) {
          violations.push({
            code: 'OFFSET_MODAL_MISMATCH',
            severity: 'error',
            lineNumber,
            message: `${blockCutterComp} cutter compensation requires a positive integer D-register (got D=${String(blockD)})`,
            positionMM: cur,
          });
        } else if (expectedD !== null && dReg !== expectedD) {
          violations.push({
            code: 'OFFSET_MODAL_MISMATCH',
            severity: 'error',
            lineNumber,
            message: `${blockCutterComp} D${dReg} does not match declared diameterOffsetRegister D${expectedD} for active tool T${tool}`,
            positionMM: cur,
          });
        } else {
          const dEntry = resolveToolOffsetByDiameterRegister(offsetsDecl, dReg);
          if (!dEntry || !dEntry.diameterDeclared || dEntry.diameterOffsetMM === undefined) {
            violations.push({
              code: 'OFFSET_MODAL_MISMATCH',
              severity: 'error',
              lineNumber,
              message: `${blockCutterComp} D${dReg} references undeclared tool diameter offset in ToolOffsetTable`,
              positionMM: cur,
            });
          }
        }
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

    if (
      offsetsDecl
      && !activeWcs
      && (offsetsDecl.workOffsets.activeWcs || offsetsDecl.workOffsets.entries.length > 0)
      && !reportedMissingDeclaredWcs
    ) {
      reportedMissingDeclaredWcs = true;
      const expectedLabel = offsetsDecl.workOffsets.activeWcs
        ? `declared WCS ${offsetsDecl.workOffsets.activeWcs}`
        : 'any declared WCS from WorkOffsetTable';
      violations.push({
        code: 'OFFSET_MODAL_MISMATCH',
        severity: 'error',
        lineNumber,
        message: `Motion issued before activating ${expectedLabel}`,
        positionMM: to,
      });
    }

    const wcsEntry = activeWcs ? resolveWorkOffset(offsetsDecl, activeWcs) : undefined;
    const appliedWcsOriginMM = wcsEntry?.declared && wcsEntry.originMM ? wcsEntry.originMM : undefined;
    const hEntry = lengthCompSign !== 0 && activeHRegister !== null
      ? resolveToolOffsetByLengthRegister(offsetsDecl, activeHRegister)
      : undefined;
    const hEffRaw = lengthCompSign !== 0 ? getEffectiveToolLengthOffsetMM(hEntry) : undefined;
    const appliedLengthOffsetMM = hEffRaw !== undefined ? round3(lengthCompSign * hEffRaw) : undefined;
    const dEntry = cutterCompMode !== 'off' && activeDRegister !== null
      ? resolveToolOffsetByDiameterRegister(offsetsDecl, activeDRegister)
      : undefined;
    const appliedDiameterOffsetMM = cutterCompMode !== 'off' ? getEffectiveToolDiameterOffsetMM(dEntry) : undefined;

    let compDx = 0;
    let compDy = 0;
    if (appliedDiameterOffsetMM !== undefined && appliedDiameterOffsetMM > 0 && cutterCompMode !== 'off') {
      const dx = to[0] - cur[0];
      const dy = to[1] - cur[1];
      const xyLen = Math.hypot(dx, dy);
      if (xyLen > 1e-9) {
        const compR = appliedDiameterOffsetMM * 0.5;
        const sign = cutterCompMode === 'left' ? 1 : -1;
        compDx = sign * (-dy / xyLen) * compR;
        compDy = sign * (dx / xyLen) * compR;
      }
    }

    const toMachinePoint = (pt: BackplotVec3): BackplotVec3 | undefined => {
      if (!appliedWcsOriginMM) return undefined;
      const zOff = appliedLengthOffsetMM ?? 0;
      return [
        round3(appliedWcsOriginMM[0] + pt[0] + compDx),
        round3(appliedWcsOriginMM[1] + pt[1] + compDy),
        round3(appliedWcsOriginMM[2] + pt[2] + zOff),
      ];
    };

    const machineFrom = toMachinePoint(cur);
    const machineTo = toMachinePoint(to);
    if (machineFrom && machineTo) {
      expandMachineBounds(machineFrom);
      expandMachineBounds(machineTo);
    }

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
      ...(activeWcs ? { activeWcs } : {}),
      ...(offsetsDecl !== undefined || activeHRegister !== null ? { activeHRegister } : {}),
      ...(offsetsDecl !== undefined || activeDRegister !== null ? { activeDRegister } : {}),
      ...(machineFrom ? { machineFrom } : {}),
      ...(machineTo ? { machineTo } : {}),
      ...(appliedWcsOriginMM ? { appliedWcsOriginMM } : {}),
      ...(appliedLengthOffsetMM !== undefined ? { appliedLengthOffsetMM } : {}),
      ...(appliedDiameterOffsetMM !== undefined ? { appliedDiameterOffsetMM } : {}),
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
            const pt = evalArcPoint(cur, to, arc, delta / arc.sweep);
            expandBounds(pt);
            const mPt = toMachinePoint(pt);
            if (mPt) expandMachineBounds(mPt);
          }
        } else {
          delta = ((delta % (Math.PI * 2)) - Math.PI * 2) % (Math.PI * 2);
          if (delta < -1e-9 && delta > arc.sweep + 1e-9) {
            const pt = evalArcPoint(cur, to, arc, delta / arc.sweep);
            expandBounds(pt);
            const mPt = toMachinePoint(pt);
            if (mPt) expandMachineBounds(mPt);
          }
        }
      }
      if (fixtures.length > 0) {
        const partArcPts = sampleArcSegments(cur, to, arc);
        sweptPts = fixtureSpace === 'machine' && appliedWcsOriginMM
          ? partArcPts.map(p => toMachinePoint(p)!)
          : partArcPts;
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
    const effectivePadR = Math.max(holderR, appliedDiameterOffsetMM !== undefined ? appliedDiameterOffsetMM * 0.5 : 0);
    const segFrom = fixtureSpace === 'machine' && machineFrom ? machineFrom : cur;
    const segTo = fixtureSpace === 'machine' && machineTo ? machineTo : to;
    for (const zone of fixtures) {
      if (sweptPts) {
        for (let k = 1; k < sweptPts.length; k++) {
          const p0 = sweptPts[k - 1];
          const p1 = sweptPts[k];
          if (segmentIntersectsAabb(p0, p1, zone, effectivePadR)) {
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
      } else if (segmentIntersectsAabb(segFrom, segTo, zone, effectivePadR)) {
        violations.push({
          code: 'FIXTURE_COLLISION',
          severity: 'error',
          lineNumber,
          message: `Tool/holder segment intersects fixture zone '${zone.id ?? 'fixture'}'`,
          positionMM: segTo,
          fixtureId: zone.id,
        });
      }
    }

    cur = to;
  }

  const rapidGougeCount = violations.filter(v => v.code === 'RAPID_GOUGE').length;
  const fixtureCollisionCount = violations.filter(v => v.code === 'FIXTURE_COLLISION').length;
  const modalMismatchCount = violations.filter(v => v.code === 'OFFSET_MODAL_MISMATCH').length;

  const inspectionWcs: CamWcsCode | undefined = activeWcs ?? offsetsDecl?.workOffsets.activeWcs;
  const offsetInspection = inspectionWcs
    ? inspectCamOffsetUsage(offsetsDecl, {
        activeWcs: inspectionWcs,
        tools: [...seenToolUsage.entries()].map(([toolNumber, flags]) => ({
          toolNumber,
          usesLengthComp: flags.usesLengthComp,
          usesDiameterComp: flags.usesDiameterComp,
        })),
      })
    : undefined;

  return {
    schema: GCODE_BACKPLOTTER_SCHEMA,
    ok: rapidGougeCount === 0 && fixtureCollisionCount === 0 && modalMismatchCount === 0,
    moveCount: moves.length,
    moves,
    violations,
    rapidGougeCount,
    fixtureCollisionCount,
    modalMismatchCount,
    totalRapidDistanceMM: round3(totalRapid),
    totalCutDistanceMM: round3(totalCut),
    estimatedCycleTimeSec: round3(timeSec),
    boundsMM: moves.length > 0
      ? { min: [round3(minX), round3(minY), round3(minZ)], max: [round3(maxX), round3(maxY), round3(maxZ)] }
      : null,
    machineBoundsMM: hasMachineBounds
      ? { min: [round3(mMinX), round3(mMinY), round3(mMinZ)], max: [round3(mMaxX), round3(mMaxY), round3(mMaxZ)] }
      : null,
    ...(offsetInspection ? { offsetInspection } : {}),
    undeclaredAssumptions: offsetInspection?.undeclaredAssumptions ?? Object.freeze([]),
  };
}

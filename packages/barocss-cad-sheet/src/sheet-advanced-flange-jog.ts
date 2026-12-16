// Interior sketch-line Jog (`sheetJogOnFace`) and multi-segment Edge Flange with automatic
// junction relief slits (`sheetSegmentedFlange`) for `@barocss/cad-sheet` (#3868).
import {
  add,
  affine,
  boolean,
  brepOf,
  cross,
  dot,
  exactVolume,
  faceGeometry,
  faceVertices,
  len,
  prismaticFromProfile,
  scale,
  sub,
  type Brep,
  type BrepAffine,
  type Part,
  type Point,
  type ProfileSegmentInput,
  type Result,
  type Solid,
  type Tools,
} from '@barocss/cad/plugin';
import {
  bendAllowance,
  bendDeduction,
  classifyBendDin6935,
  DIN_6935_ROLL_RATIO_THRESHOLD,
  flangeSection,
  jogSection,
  outsideSetback,
  sheetMetalError,
  type BendTableUse,
  type SheetBendReport,
  type SheetJogMeasure,
  type SheetJogPosition,
  type SheetReport,
} from './sheet-metal.js';

const baseName = (s: string): string => s.split('/')[0];

/** Convert a user-specified jog offset in `measure` ('outside' | 'inside' | 'faces') to the center/skin-to-skin step H. */
export function resolveJogStepHeight(
  offset: number,
  thickness: number,
  radius: number,
  angleRad: number,
  measure: SheetJogMeasure,
): { readonly stepHeight: number; readonly minStepHeight: number; readonly minFeasibleOffset: number } {
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) {
    throw sheetMetalError('PARAMETER', `resolveJogStepHeight requires finite non-negative offset (got ${String(offset)})`);
  }
  if (typeof thickness !== 'number' || !Number.isFinite(thickness) || !(thickness > 0)) {
    throw sheetMetalError('PARAMETER', `resolveJogStepHeight requires finite positive thickness (got ${String(thickness)})`);
  }
  if (typeof radius !== 'number' || !Number.isFinite(radius) || !(radius >= 0)) {
    throw sheetMetalError('PARAMETER', `resolveJogStepHeight requires finite non-negative radius (got ${String(radius)})`);
  }
  if (typeof angleRad !== 'number' || !Number.isFinite(angleRad) || !(angleRad > 1e-9 && angleRad < Math.PI - 1e-9)) {
    throw sheetMetalError('PARAMETER', `resolveJogStepHeight requires finite angleRad strictly in (0, π) (got ${String(angleRad)})`);
  }
  if (measure !== 'outside' && measure !== 'inside' && measure !== 'faces') {
    throw sheetMetalError('PARAMETER', `resolveJogStepHeight measure must be "outside", "inside", or "faces" (got "${String(measure)}")`);
  }
  const minStepHeight = (2 * radius + thickness) * (1 - Math.cos(angleRad));
  const stepHeight =
    measure === 'outside' ? offset - thickness :
    measure === 'inside' ? offset + thickness :
    offset;
  const minFeasibleOffset =
    measure === 'outside' ? minStepHeight + thickness + 0.05 :
    measure === 'inside' ? Math.max(0, minStepHeight - thickness + 0.05) :
    minStepHeight + 0.05;
  return { stepHeight, minStepHeight, minFeasibleOffset };
}

export interface SheetJogOnFaceInput {
  readonly part: Part;
  readonly sheet: SheetReport;
  readonly at: string;
  readonly faceName: string;
  /** Two distinct points defining the jog bend line (projected onto the target skin plane). */
  readonly line: readonly [Point, Point];
  readonly T: number;
  readonly K: { readonly kFactor: number; readonly use?: BendTableUse };
  readonly R: number;
  readonly th: number;
  readonly offset: number;
  readonly measure: SheetJogMeasure;
  readonly position: SheetJogPosition;
  /** Fixed side of the jog line: `'left'`, `'right'`, or a 3D reference point lying on the fixed side. */
  readonly fixedSide: 'left' | 'right' | Point;
  readonly flip: boolean;
  readonly fail: Tools['fail'];
}

/**
 * Single-feature interior plate Jog (`sheet.jog` sketch-line mode, #3868):
 * splits a planar sheet plate along a straight jog line, creates two opposite bends of angle `th`
 * and inner radius `R` shifting the moving side parallel by `offset` (`outside` | `inside` | `faces`),
 * honors `position` (`start` | `middle` | `end`) and `fixed`/`stays` side, and strictly preserves
 * the developed flat blank length (`L_flat_after === L_flat_before`).
 */
export function sheetJogOnFace(o: SheetJogOnFaceInput): Result {
  const { part, sheet, at, faceName, line, T, K, R, th, offset, measure, position, fixedSide, flip, fail } = o;
  const brep = brepOf(part, 'target');

  const faceMatches = brep.faces.filter(f => f.name === faceName || baseName(f.name ?? f.id) === faceName);
  if (!faceMatches.length) fail('REFERENCE', `no face named ${faceName}`);
  if (faceMatches.length > 1) fail('REFERENCE', `face name ${faceName} is ambiguous (${faceMatches.length} pieces)`);
  const face = faceMatches[0];
  const g = faceGeometry(face);
  if (g.kind !== 'plane') {
    return fail('GEOMETRY', `[EDGE_NOT_SHEET] jog face ${faceName} must be a planar skin face`);
  }

  const skinN = scale(g.n, 1 / len(g.n));
  // Verify an opposing parallel skin face exists at thickness T behind `face`.
  const hasOppSkin = brep.faces.some(f => {
    if (f.id === face.id) return false;
    const fg = faceGeometry(f);
    if (fg.kind !== 'plane') return false;
    const fn = scale(fg.n, 1 / len(fg.n));
    if (dot(fn, skinN) > -0.9995) return false;
    const sep = dot(sub(g.o, fg.o), skinN);
    return Math.abs(sep - T) <= Math.max(1e-2, 2e-2 * T);
  });
  if (!hasOppSkin) {
    fail('PARAMETER', `[EDGE_NOT_SHEET] ${faceName} is not a planar skin face of the ${T} mm sheet`);
  }

  // Project line endpoints onto the target skin plane.
  const projectOntoFace = (pt: Point): Point => {
    const d = dot(sub(pt, g.o), skinN);
    return sub(pt, scale(skinN, d));
  };
  const p0 = projectOntoFace(line[0]);
  const p1 = projectOntoFace(line[1]);
  const lineVec = sub(p1, p0);
  const lineLen = len(lineVec);
  if (!(lineLen > 1e-6)) {
    fail('PARAMETER', 'jog line endpoints must be distinct points on the target skin face');
  }
  const u = scale(lineVec, 1 / lineLen);
  const leftDir = cross(skinN, u);

  // Resolve moving direction `m` (pointing from fixed side into moving side).
  if (position !== 'start' && position !== 'middle' && position !== 'end') {
    fail('PARAMETER', `jog position must be "start", "middle", or "end" (got ${String(position)})`);
  }
  let m: Point;
  if (fixedSide === 'left') {
    m = scale(leftDir, -1);
  } else if (fixedSide === 'right') {
    m = leftDir;
  } else {
    if (
      !Array.isArray(fixedSide)
      || fixedSide.length !== 3
      || !fixedSide.every(v => typeof v === 'number' && Number.isFinite(v))
    ) {
      fail('PARAMETER', 'fixedSide must be "left", "right", or a finite 3D point [x, y, z]');
    }
    const q = projectOntoFace(fixedSide);
    const signed = dot(sub(q, p0), leftDir);
    if (!Number.isFinite(signed) || Math.abs(signed) <= 1e-6) {
      fail('PARAMETER', 'fixed/stays reference point lies on the jog line; pick a point clearly on one side');
    }
    m = signed > 0 ? scale(leftDir, -1) : leftDir;
  }

  const deg = (th * 180) / Math.PI;
  const { stepHeight: H, minStepHeight, minFeasibleOffset } = resolveJogStepHeight(offset, T, R, th, measure);
  if (!(H > minStepHeight + 0.05)) {
    fail(
      'PARAMETER',
      `[BEND_DOES_NOT_FIT] jog offset ${offset} mm (measure=${measure}) is too small for T=${T} mm, R=${R} mm at ${+deg.toFixed(4)}° (minimum feasible offset: ${+minFeasibleOffset.toFixed(3)} mm)`,
    );
  }

  // Right-handed jog frame (m, nJog, wJog) with base material lying in y ∈ [-T, 0].
  const nJog = flip ? scale(skinN, -1) : skinN;
  const wJog = cross(m, nJog);
  const ALine = flip ? add(p0, scale(skinN, -T)) : p0;

  // Measure target skin face bounds in (m, wJog) relative to ALine.
  const verts = faceVertices(brep, face.id);
  let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (const v of verts) {
    const rel = sub(v, p0);
    const xv = dot(rel, m);
    const zv = dot(rel, wJog);
    if (xv < xMin) xMin = xv;
    if (xv > xMax) xMax = xv;
    if (zv < zMin) zMin = zv;
    if (zv > zMax) zMax = zv;
  }
  if (!(xMin < -0.05 && xMax > 0.05)) {
    fail('PARAMETER', `[BEND_DOES_NOT_FIT] jog line must cross the interior of face ${faceName} (spans [${+xMin.toFixed(3)}, ${+xMax.toFixed(3)}] mm across line)`);
  }

  const riser = (H - minStepHeight) / Math.sin(th);
  const xJogSpan = (2 * R + T) * Math.sin(th) + riser * Math.cos(th);
  const xStart =
    position === 'start' ? 0 :
    position === 'middle' ? -0.5 * xJogSpan :
    -xJogSpan;

  if (!(xStart > xMin + 0.05)) {
    fail(
      'PARAMETER',
      `[BEND_DOES_NOT_FIT] fixed side of ${faceName} (${+(-xMin).toFixed(3)} mm behind jog line) is too short for position="${position}" (requires > ${+(-xStart + 0.05).toFixed(3)} mm)`,
    );
  }

  const ba = bendAllowance(th, R, T, K.kFactor);
  const flatJogDeveloped = 2 * ba + riser;
  const movingBlankLen = xMax - xStart;
  const returnLegLen = movingBlankLen - flatJogDeveloped;
  if (!(returnLegLen > 0.05)) {
    fail(
      'PARAMETER',
      `[BEND_DOES_NOT_FIT] moving side length ${+movingBlankLen.toFixed(3)} mm behind jog start cannot accommodate developed jog length ${+flatJogDeveloped.toFixed(3)} mm`,
    );
  }

  // Cut the moving side [xStart, xMax + 1] × [zMin - 1, zMax + 1] cleanly through the plate.
  const cutLoop: ProfileSegmentInput[] = [
    { kind: 'line', start: [xMax + 1, zMin - 1] },
    { kind: 'line', start: [xMax + 1, zMax + 1] },
    { kind: 'line', start: [xStart, zMax + 1] },
    { kind: 'line', start: [xStart, zMin - 1] },
  ];
  const G: BrepAffine['matrix'] = [m[0], wJog[0], -nJog[0], m[1], wJog[1], -nJog[1], m[2], wJog[2], -nJog[2]];
  const cutOrigin = add(ALine, scale(nJog, 1));
  const cutter: Solid = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer: cutLoop, height: T + 2, from: 0, tag: `${at}.trim` }) },
    G,
    cutOrigin,
  );

  let plate: Solid;
  try {
    plate = boolean(part.solid, cutter, 'difference', at);
  } catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the jog on ${faceName} intersects another bend or wall of the sheet`);
    }
    throw cause;
  }

  const platePieces = plate.kind === 'brep' ? plate.brep.bodies.length : 1;
  const origVol = exactVolume(part.solid);
  const trimVol = exactVolume(plate);
  const expectedRemovedVol = movingBlankLen * (zMax - zMin) * T;
  if (
    platePieces !== 1
    || !(trimVol > 1e-4)
    || Math.abs((origVol - trimVol) - expectedRemovedVol) > 1e-4 * Math.max(expectedRemovedVol, origVol)
  ) {
    fail(
      'GEOMETRY',
      `[BEND_DOES_NOT_FIT] jog cut on ${faceName} crossed an existing feature or non-rectangular boundary on the moving side`,
    );
  }

  // Build exact 2-bend jog section anchored at x = xStart, spanning [zMin, zMax].
  const F: BrepAffine['matrix'] = [m[0], nJog[0], wJog[0], m[1], nJog[1], wJog[1], m[2], nJog[2], wJog[2]];
  const AJog = add(ALine, scale(m, xStart));
  const sec = jogSection(at, T, R, th, H, returnLegLen);
  const piece: Solid = affine(
    {
      kind: 'upright',
      solid: prismaticFromProfile({
        outer: [...sec.segments],
        height: zMax - zMin,
        from: zMin,
        tag: at,
        names: { outer: [...sec.names], bottom: `${at}.start`, top: `${at}.end` },
      }),
    },
    F,
    AJog,
  );

  let out: Solid;
  try {
    out = boolean(plate, piece, 'union', at);
  } catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the jog on ${faceName} collides with another wall or flange of the sheet`);
    }
    throw cause;
  }

  const pieces = out.kind === 'brep' ? out.brep.bodies.length : 1;
  if (pieces > 1) fail('GEOMETRY', `[SHEET_IN_PIECES] the jog on ${faceName} left the sheet in ${pieces} pieces`);
  const vp = exactVolume(plate), vf = exactVolume(piece), vu = exactVolume(out);
  if (vp + vf - vu > 1e-8 * (vp + vf)) {
    fail('GEOMETRY', `[FLANGES_COLLIDE] the jog on ${faceName} overlaps the sheet by ${+(vp + vf - vu).toPrecision(6)} mm³`);
  }

  const c1 = add(AJog, add(scale(m, sec.center1[0]), scale(nJog, sec.center1[1])));
  const c2 = add(AJog, add(scale(m, sec.center2[0]), scale(nJog, sec.center2[1])));
  const setback = outsideSetback(th, R, T);
  const deduction = bendDeduction(th, R, T, K.kFactor);
  const rollThreshold = sheet.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
  const classification = classifyBendDin6935(R, T, rollThreshold);
  const bend1: SheetBendReport = {
    authoredFlange: { featureId: at },
    name: `${at}.bend1`,
    inner: `${at}.bend1.inner`,
    outer: `${at}.bend1.outer`,
    radius: R,
    angle: deg,
    angleDeg: deg,
    includedAngleDeg: 180 - deg,
    classification,
    axis: { origin: c1, direction: wJog },
    allowance: ba,
    setback,
    deduction,
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };
  const bend2: SheetBendReport = {
    authoredFlange: { featureId: at },
    name: `${at}.bend2`,
    inner: `${at}.bend2.inner`,
    outer: `${at}.bend2.outer`,
    radius: R,
    angle: deg,
    angleDeg: deg,
    includedAngleDeg: 180 - deg,
    classification,
    axis: { origin: c2, direction: scale(wJog, -1) },
    allowance: ba,
    setback,
    deduction,
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };

  return { kind: 'solid', parts: [{ solid: out, sheet: { ...sheet, bends: [...sheet.bends, bend1, bend2] } }] };
}

// ---- Segmented Edge Flange with Automatic Junction Relief Slits (#3868) --------------------------------

export interface ResolvedFlangeSegment {
  readonly index: number;
  readonly from: number;
  readonly to: number;
  readonly R: number;
  readonly th: number;
  readonly deg: number;
  readonly trim: number;
  readonly straight: number;
  readonly flip: boolean;
  readonly K: { readonly kFactor: number; readonly use?: BendTableUse };
}

export interface SheetSegmentedFlangeInput {
  readonly part: Part;
  readonly sheet: SheetReport;
  readonly at: string;
  readonly edge: string;
  readonly T: number;
  readonly segments: readonly ResolvedFlangeSegment[];
  readonly relief: { readonly kind: 'rectangular' | 'obround'; readonly width: number; readonly depth: number } | null | undefined;
  readonly junctionSlitWidth?: number;
  readonly junctionSlitDepth?: number;
  readonly edgeNamed: (brep: Brep, name: string, fail: Tools['fail']) => Brep['edges'][number];
  readonly hasEdgeBelow: (brep: Brep, face: string, A: Point, u: Point, Le: number, n: Point, T: number) => boolean;
  readonly fail: Tools['fail'];
}

interface CutInterval {
  za: number;
  zb: number;
  depth: number;
}

function buildSteppedCutPolygons(intervals: readonly CutInterval[]): ProfileSegmentInput[][] {
  const valid = intervals.filter(iv => iv.zb - iv.za > 1e-7 && iv.depth > 1e-7);
  if (!valid.length) return [];

  // Exact 1D sweep-line over unique sorted z breakpoints: takes max cut depth on every elementary span,
  // guaranteeing non-overlapping, strictly simple CCW stepped polygons even when reliefs/slits overlap.
  const rawZs: number[] = [];
  for (const iv of valid) {
    rawZs.push(iv.za, iv.zb);
  }
  rawZs.sort((a, b) => a - b);
  const zs: number[] = [rawZs[0]];
  for (let i = 1; i < rawZs.length; i++) {
    if (rawZs[i] - zs[zs.length - 1] > 1e-7) zs.push(rawZs[i]);
  }

  const runs: CutInterval[][] = [];
  let currentRun: CutInterval[] | null = null;
  for (let i = 0; i + 1 < zs.length; i++) {
    const za = zs[i], zb = zs[i + 1], mid = 0.5 * (za + zb);
    let maxD = 0;
    for (const iv of valid) {
      if (mid > iv.za && mid < iv.zb && iv.depth > maxD) maxD = iv.depth;
    }
    if (maxD > 1e-7) {
      if (!currentRun) {
        currentRun = [{ za, zb, depth: maxD }];
        runs.push(currentRun);
      } else {
        const prev = currentRun[currentRun.length - 1];
        if (Math.abs(prev.depth - maxD) <= 1e-7) {
          prev.zb = zb;
        } else {
          currentRun.push({ za, zb, depth: maxD });
        }
      }
    } else {
      currentRun = null;
    }
  }

  const loops: ProfileSegmentInput[][] = [];
  for (const run of runs) {
    const zStart = run[0].za;
    const zEnd = run[run.length - 1].zb;
    const poly: ProfileSegmentInput[] = [
      { kind: 'line', start: [1, zStart] },
      { kind: 'line', start: [1, zEnd] },
    ];
    for (let j = run.length - 1; j >= 0; j--) {
      const iv = run[j];
      const pTop: [number, number] = [-iv.depth, iv.zb];
      const pBot: [number, number] = [-iv.depth, iv.za];
      const last = poly[poly.length - 1].start;
      if (Math.hypot(pTop[0] - last[0], pTop[1] - last[1]) > 1e-8) {
        poly.push({ kind: 'line', start: pTop });
      }
      poly.push({ kind: 'line', start: pBot });
    }
    loops.push(poly);
  }
  return loops;
}

/**
 * Multi-segment edge flange along a single straight sheet edge (#3868):
 * - Partitions the edge by normalized `[from, to]` intervals with independent `angle`, `height`/`length`,
 *   `flip`, `bendRadius`, `measure`, and `position` per segment.
 * - Automatically inserts clean through-thickness junction relief slits whenever adjacent segments fold in
 *   opposite directions or have differing bend angles/radii/setbacks, producing strict watertight B-Rep
 *   geometry (`checkBrep({ strict: true })`) and crisp junction cuts in the unfolded flat pattern & DXF.
 */
export function sheetSegmentedFlange(o: SheetSegmentedFlangeInput): Result {
  const { part, sheet, at, T, segments, relief, junctionSlitWidth, junctionSlitDepth, edgeNamed, hasEdgeBelow, fail } = o;
  const brep = brepOf(part, 'target');
  const e = edgeNamed(brep, o.edge, fail);
  const ends = e.curve.controlPoints, rawA = ends[0], rawB = ends[ends.length - 1], Le = len(sub(rawB, rawA));
  const tol = 1e-9 * Math.max(1, ...rawA.map(Math.abs), ...rawB.map(Math.abs));
  if (!(e.curve.degree === 1 && ends.length === 2 && Le > tol)) {
    fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not straight: a flange goes on a straight edge`);
  }

  const u = scale(sub(rawB, rawA), 1 / Le);
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const coedges = brep.coedges.filter(c => c.edge === e.id);
  const faces = coedges.map(c => brep.faces.find(x => x.id === loopFace.get(c.loop)!)!);
  const geos = faces.map(x => faceGeometry(x));
  let frame: { n: Point; m: Point; S: number } | null = null;
  for (const [s, k] of [[0, 1], [1, 0]] as const) {
    const gs = geos[s], ge = geos[k];
    if (
      faces.length !== 2 || gs.kind !== 'plane' || ge.kind !== 'plane'
      || Math.abs(dot(gs.n, ge.n)) > 1e-9 || Math.abs(dot(gs.n, u)) > 1e-9 || Math.abs(dot(ge.n, u)) > 1e-9
    ) continue;
    // Exact local dihedral convexity check (#4438) for non-convex L/U/notched/holed blanks.
    const tS = coedges[s].sense === 'forward' ? u : scale(u, -1);
    const inwardS = cross(gs.n, tS);
    if (dot(inwardS, ge.n) < -0.5 && hasEdgeBelow(brep, faces[k].id, rawA, u, Le, gs.n, T)) {
      frame = { n: gs.n, m: ge.n, S: s };
      break;
    }
  }
  if (!frame) {
    return fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not an edge between the sheet's skin and its ${T} mm thickness`);
  }

  const m = frame.m;
  const nBase = frame.n;
  const wBase = cross(m, nBase);
  const zB = dot(sub(rawB, rawA), wBase);
  const zlo = Math.min(0, zB);
  const zhi = Math.max(0, zB);

  // Depth of the sheet plate behind this edge.
  const plateDepth = -Math.min(...faceVertices(brep, faces[frame.S].id).map(q => dot(sub(q, rawA), m)));

  const slitW = junctionSlitWidth ?? relief?.width ?? Math.max(0.2, Math.min(0.5 * T, 1.0));
  const slitExtraDepth = junctionSlitDepth ?? relief?.depth ?? Math.max(0.5 * T, 0.5);
  if (!Number.isFinite(slitW) || !(slitW > 1e-4)) {
    fail('PARAMETER', `junctionSlitWidth must be finite and positive (got ${slitW})`);
  }
  if (!Number.isFinite(slitExtraDepth) || !(slitExtraDepth > 1e-4)) {
    fail('PARAMETER', `junctionSlitDepth must be finite and positive (got ${slitExtraDepth})`);
  }

  // Map each normalized [from, to] segment into edge-frame wBase coordinates [z0, z1] (sorted ascending).
  interface PlacedSeg extends ResolvedFlangeSegment {
    z0: number;
    z1: number;
    junctionAtStart: boolean;
    junctionAtEnd: boolean;
  }
  const rawPlaced: PlacedSeg[] = segments.map(seg => {
    const z0 = zB >= 0 ? zlo + seg.from * Le : zhi - seg.to * Le;
    const z1 = zB >= 0 ? zlo + seg.to * Le : zhi - seg.from * Le;
    return { ...seg, z0, z1, junctionAtStart: false, junctionAtEnd: false };
  }).sort((a, b) => a.z0 - b.z0);

  // Merge flush-touching (gap <= 1e-6) identical-geometry segments into one continuous span so they
  // form a clean uninterrupted flange without spurious interior relief slits under adjacent attachments (#4015).
  const placed: PlacedSeg[] = [];
  for (const seg of rawPlaced) {
    const prev = placed[placed.length - 1];
    if (
      prev
      && seg.z0 - prev.z1 <= 1e-6
      && prev.flip === seg.flip
      && Math.abs(prev.deg - seg.deg) <= 1e-4
      && Math.abs(prev.R - seg.R) <= 1e-6
      && Math.abs(prev.trim - seg.trim) <= 1e-6
      && Math.abs(prev.straight - seg.straight) <= 1e-6
    ) {
      placed[placed.length - 1] = {
        ...prev,
        z1: Math.max(prev.z1, seg.z1),
        from: Math.min(prev.from, seg.from),
        to: Math.max(prev.to, seg.to),
      };
    } else {
      placed.push(seg);
    }
  }

  // Detect adjacent segment junctions needing automatic relief slits (opposite fold direction,
  // differing angle, differing radius, or differing trim/setback).
  const cutIntervals: CutInterval[] = [];
  for (let i = 0; i + 1 < placed.length; i++) {
    const a = placed[i];
    const b = placed[i + 1];
    const gap = b.z0 - a.z1;
    const diverges =
      a.flip !== b.flip
      || Math.abs(a.deg - b.deg) > 1e-4
      || Math.abs(a.R - b.R) > 1e-6
      || Math.abs(a.trim - b.trim) > 1e-6;
    if (diverges && gap < slitW - 1e-6) {
      const expand = 0.5 * (slitW - Math.max(0, gap));
      a.z1 -= expand;
      b.z0 += expand;
      a.junctionAtEnd = true;
      b.junctionAtStart = true;
      const slitDepth = Math.max(a.trim, b.trim) + slitExtraDepth;
      if (!(plateDepth > slitDepth + tol)) {
        fail('PARAMETER', `[BEND_DOES_NOT_FIT] plate depth ${+plateDepth.toFixed(4)} mm behind ${e.name} cannot fit junction slit depth ${+slitDepth.toFixed(4)} mm`);
      }
      cutIntervals.push({ za: a.z1, zb: b.z0, depth: slitDepth });
    } else if (!diverges && gap < 1e-6) {
      // Adjacent identical-fold segments with different heights need clean separation
      // to avoid coplanar touching bend cylinders during separate unions.
      const heightDiffers = Math.abs(a.straight - b.straight) > 1e-6;
      if (heightDiffers) {
        const expand = 0.5 * slitW;
        a.z1 -= expand;
        b.z0 += expand;
        a.junctionAtEnd = true;
        b.junctionAtStart = true;
        const slitDepth = Math.max(a.trim, b.trim) + slitExtraDepth;
        if (!(plateDepth > slitDepth + tol)) {
          fail('PARAMETER', `[BEND_DOES_NOT_FIT] plate depth ${+plateDepth.toFixed(4)} mm behind ${e.name} cannot fit junction slit depth ${+slitDepth.toFixed(4)} mm`);
        }
        cutIntervals.push({ za: a.z1, zb: b.z0, depth: slitDepth });
      }
    }
  }

  for (let idx = 0; idx < placed.length; idx++) {
    const seg = placed[idx];
    const prev = idx > 0 ? placed[idx - 1] : null;
    const next = idx + 1 < placed.length ? placed[idx + 1] : null;
    if (!(seg.z1 - seg.z0 > 1e-3)) {
      fail('PARAMETER', `[BEND_DOES_NOT_FIT] segment ${seg.index} [${seg.from}, ${seg.to}] on ${e.name} is too narrow after junction relief slits`);
    }
    if (seg.trim > 0 && !(plateDepth > seg.trim + tol)) {
      fail('PARAMETER', `[BEND_DOES_NOT_FIT] the sheet is ${+plateDepth.toFixed(6)} mm deep behind ${e.name}; segment ${seg.index} takes ${+seg.trim.toFixed(6)} mm of it`);
    }
    // Trim interval for this segment (pad outer boundary ends to cleanly clear edge corners)
    if (seg.trim > 0) {
      const padLo = !seg.junctionAtStart && Math.abs(seg.z0 - zlo) <= 1e-5 ? 1 : 0;
      const padHi = !seg.junctionAtEnd && Math.abs(seg.z1 - zhi) <= 1e-5 ? 1 : 0;
      cutIntervals.push({ za: seg.z0 - padLo, zb: seg.z1 + padHi, depth: seg.trim });
    }
    // Automatic relief cuts at free interior ends (unless explicitly relief: null / 'none').
    // Always clamp free-end relief cuts strictly to adjacent segment boundaries (prev.z1 / next.z0)
    // so a relief cut can NEVER intrude under a neighboring segment's attachment base (#4015).
    if (relief !== null) {
      const insideStart = !seg.junctionAtStart && seg.z0 > zlo + 1e-5;
      const insideEnd = !seg.junctionAtEnd && seg.z1 < zhi - 1e-5;
      const rW = relief ? relief.width : slitW;
      const rD = relief ? relief.depth : slitExtraDepth;
      const reliefTotalDepth = seg.trim + rD;
      const startFloor = prev ? prev.z1 : zlo - 1;
      const endCeil = next ? next.z0 : zhi + 1;
      const za = insideStart ? Math.max(startFloor, seg.z0 - rW) : seg.z0;
      const zb = insideEnd ? Math.min(endCeil, seg.z1 + rW) : seg.z1;
      const hasStartCut = insideStart && seg.z0 - za > 1e-6;
      const hasEndCut = insideEnd && zb - seg.z1 > 1e-6;
      if ((hasStartCut || hasEndCut) && !(plateDepth > reliefTotalDepth + tol)) {
        fail('PARAMETER', `[BEND_DOES_NOT_FIT] plate depth ${+plateDepth.toFixed(4)} mm behind ${e.name} cannot fit segment ${seg.index} relief depth ${+reliefTotalDepth.toFixed(4)} mm`);
      }
      if (hasStartCut) {
        cutIntervals.push({ za, zb: seg.z0, depth: reliefTotalDepth });
      }
      if (hasEndCut) {
        cutIntervals.push({ za: seg.z1, zb, depth: reliefTotalDepth });
      }
    }
  }

  // Execute unified stepped trim + junction slit cuts on the base plate in one clean Boolean pass.
  const cutLoops = buildSteppedCutPolygons(cutIntervals);
  const G: BrepAffine['matrix'] = [m[0], wBase[0], -nBase[0], m[1], wBase[1], -nBase[1], m[2], wBase[2], -nBase[2]];
  const topOrigin = add(rawA, scale(nBase, 1));
  let plate: Solid = part.solid;
  const collide = (cause: unknown): never => {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] segmented flange on ${e.name} or its junction slits intersect another bend or wall of the sheet`);
    }
    throw cause;
  };
  try {
    cutLoops.forEach((outer, idx) => {
      const cutter = affine(
        { kind: 'upright', solid: prismaticFromProfile({ outer, height: T + 2, from: 0, tag: `${at}.trim${idx}` }) },
        G,
        topOrigin,
      );
      plate = boolean(plate, cutter, 'difference', at);
    });
  } catch (cause) {
    collide(cause);
  }

  // Extrude and union each segment flange in its own flip-aware edge frame.
  let out: Solid = plate;
  const newBends: SheetBendReport[] = [];
  const rollThreshold = sheet.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;

  for (const seg of placed) {
    const segTag = `${at}.seg${seg.index}`;
    const segBoolId = `${at}_seg${seg.index}`;
    const nSeg = seg.flip ? scale(nBase, -1) : nBase;
    const ASeg = seg.flip ? add(rawA, scale(nBase, -T)) : rawA;
    const wSeg = cross(m, nSeg); // equals +wBase when !flip, -wBase when flip
    const FSeg: BrepAffine['matrix'] = [m[0], nSeg[0], wSeg[0], m[1], nSeg[1], wSeg[1], m[2], nSeg[2], wSeg[2]];
    const zFrom = seg.flip ? -seg.z1 : seg.z0;
    const zSpan = seg.z1 - seg.z0;

    const sec = flangeSection(segTag, T, seg.R, seg.th, seg.trim, seg.straight);
    const piece: Solid = affine(
      {
        kind: 'upright',
        solid: prismaticFromProfile({
          outer: [...sec.segments],
          height: zSpan,
          from: zFrom,
          tag: segTag,
          names: { outer: [...sec.names], bottom: `${segTag}.start`, top: `${segTag}.end` },
        }),
      },
      FSeg,
      ASeg,
    );

    const prevVol = exactVolume(out);
    const pieceVol = exactVolume(piece);
    try {
      out = boolean(out, piece, 'union', segBoolId);
    } catch (cause) {
      collide(cause);
    }
    const nextPieces = out.kind === 'brep' ? out.brep.bodies.length : 1;
    if (nextPieces > 1) {
      fail('GEOMETRY', `[SHEET_IN_PIECES] segment ${seg.index} on ${e.name} left the sheet in ${nextPieces} pieces`);
    }
    const nextVol = exactVolume(out);
    if (prevVol + pieceVol - nextVol > 1e-8 * (prevVol + pieceVol)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] segment ${seg.index} on ${e.name} overlaps the sheet by ${+(prevVol + pieceVol - nextVol).toPrecision(6)} mm³`);
    }

    const c = add(ASeg, add(scale(m, sec.center[0]), scale(nSeg, sec.center[1])));
    newBends.push({
      authoredFlange: { featureId: at },
      name: `${segTag}.bend`,
      inner: `${segTag}.bend.inner`,
      outer: `${segTag}.bend.outer`,
      radius: seg.R,
      angle: seg.deg,
      angleDeg: seg.deg,
      includedAngleDeg: 180 - seg.deg,
      classification: classifyBendDin6935(seg.R, T, rollThreshold),
      axis: { origin: c, direction: wSeg },
      allowance: bendAllowance(seg.th, seg.R, T, seg.K.kFactor),
      setback: outsideSetback(seg.th, seg.R, T),
      deduction: bendDeduction(seg.th, seg.R, T, seg.K.kFactor),
      kFactor: seg.K.kFactor,
      ...(seg.K.use ? { table: seg.K.use } : {}),
    });
  }

  return { kind: 'solid', parts: [{ solid: out, sheet: { ...sheet, bends: [...sheet.bends, ...newBends] } }] };
}

import { surfaceD1Into, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { analyticCone, analyticCylinder, analyticPlane, type AnalyticSurfaceDescriptor } from '../brep/analytic-descriptor.js';
import { readFaceGeometry, type FaceGeometry } from '../brep/analytic-surface.js';
import { isFacetFace, lineCurve, type Brep, type BrepFace } from '../brep/brep-core.js';
import { segAt, segReverse, segStart, type CurveRegion2 } from '../brep/curved-arrangement.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildInsetClipDomain, extractPlanarFaceRegion2D, loopBounds2D, offsetMixedLoopInward1to1, polygonConstraintToCurveRegion, type LineOrArcSeg2 } from './cell-grid-custom.js';
import { type CellGridBoundaryRegion, type CellGridInput, type CellGridResult, MIN_WALL_WIDTH_MM, MIN_CORE_RADIUS_MM, BASE_SAFETY_INSET_MM, TWO_PI, type XY, type ResolvedCellGridConfig, failCellGrid, ringSignedArea2D, orientRing2D, type BoundaryLoopConstraint, buildBoundaryChecker2D, type PlacedCell2D, usesExtendedCellGridPath } from './cell-grid-profiles.js';
import { resolveCellGridConfig, ringMidpoint, cellFitsChecker, generateCellsInChecker, buildRectPlaneSurface, placedCellLoops, buildArcCurve3D, interpolateClampedCubicCurve } from './cell-grid-clip-and-walls.js';
import { wallCoedgesOf, buildPlanarQuadWall, finalizeCellGrid, ruledWallSurface, wireCellLoopEdges, forwardLoopCoedges, DirectBrepEditor, resolvePlanarFaceFrame, frame3DToPoint, sampleFaceLoopSamples3D, sampleFaceLoopsInPlane, makeBoundaryRegionConstraints, type ThroughExitPlanar, findPlanarThroughExit } from './cell-grid-assembly.js';
export { CELL_GRID_ERROR_CODES, type CellGridErrorCode, CellGridError, type CellGridMode, type CellGridShape, type CellGridClipMode, type CellGridBoundaryRegion, type CellGridInput, type CellGridReport, type CellGridResult, CELL_GRID_DEFAULT_MAX_CELLS } from './cell-grid-profiles.js';
export { type PlanarFrame3D, resolvePlanarFaceFrame, pointToFrame2D } from './cell-grid-assembly.js';

function buildPlanarCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'plane' }>,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  const frame = resolvePlanarFaceFrame(targetFace, geom);
  const { outer, holes } = sampleFaceLoopsInPlane(brep, targetFace, frame);
  if (outer.length < 3) {
    failCellGrid('CELL_GRID_GEOMETRY', `target planar face "${targetFace.id}" has degenerate boundary`);
  }

  const reg = makeBoundaryRegionConstraints(boundary, ringMidpoint(outer), outer);
  const constraints: BoundaryLoopConstraint[] = [{ outer, holes }, ...reg.constraints];
  const maxR = Math.max(cfg.cellSize, cfg.pitch) * 2;
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, maxR);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const faceRegion = extractPlanarFaceRegion2D(brep, targetFace, frame)
      ?? polygonConstraintToCurveRegion(outer, holes);
    if (faceRegion) {
      clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, cfg.margin + BASE_SAFETY_INSET_MM);
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  const taperRad = (cfg.draftDeg * Math.PI) / 180;
  let throughExit: ThroughExitPlanar | null = null;
  if (cfg.through) {
    throughExit = findPlanarThroughExit(brep, targetFace, frame, cells, scaleMM, taperRad);
  }

  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];
    const dirSign = cfg.mode === 'raised' ? 1 : -1;
    const isRaised = cfg.mode === 'raised';
    const { baseSegs, capSegs: defaultCapSegs } = placedCellLoops(cell, cfg.cellShape);
    const m = baseSegs.length;
    const hasArcs = baseSegs.some(s => s.kind === 'arc');

    let capSegs: readonly LineOrArcSeg2[];
    let zCap = dirSign * cfg.depth;
    let obliqueBack = false;
    const basePts3D: Point[] = [];
    const capPts3D: Point[] = [];

    if (throughExit) {
      const den = dot(frame.n, throughExit.backNormal);
      const isParallelBack = Math.abs(den + 1) <= 1e-4;
      if (hasArcs && !isParallelBack) {
        failCellGrid(
          'CELL_GRID_GEOMETRY',
          'curved or circular through cut on oblique back wall is unsupported; use polygon cells or parallel back face',
        );
      }
      const pCenter = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
      const tCenter = dot(sub(pCenter, throughExit.backOrigin), throughExit.backNormal) / den;
      if (taperRad === 0) {
        capSegs = baseSegs;
      } else {
        const off = offsetMixedLoopInward1to1(baseSegs, tCenter * Math.tan(taperRad), MIN_CORE_RADIUS_MM);
        if (!off) {
          failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses through cell perforation before exit');
        }
        capSegs = off;
      }
      if (isParallelBack) {
        zCap = -tCenter;
        for (let k = 0; k < m; k++) {
          const sb = segStart(baseSegs[k]);
          const sc = segStart(capSegs[k]);
          basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
          capPts3D.push(frame3DToPoint(frame, sc[0], sc[1], zCap));
        }
      } else {
        obliqueBack = true;
        for (let k = 0; k < m; k++) {
          const sb = segStart(baseSegs[k]);
          const sc = segStart(capSegs[k]);
          basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
          const pcBase = frame3DToPoint(frame, sc[0], sc[1], 0);
          const t = dot(sub(pcBase, throughExit.backOrigin), throughExit.backNormal) / den;
          capPts3D.push(add(pcBase, scale(frame.n, -t)));
        }
      }
    } else {
      capSegs = defaultCapSegs;
      for (let k = 0; k < m; k++) {
        const sb = segStart(baseSegs[k]);
        const sc = segStart(capSegs[k]);
        basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
        capPts3D.push(frame3DToPoint(frame, sc[0], sc[1], zCap));
      }
    }

    const cBaseCurves: Curve[] = [];
    const cCapCurves: Curve[] = [];
    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const bSeg = baseSegs[k];
      const cSeg = capSegs[k];
      if (bSeg.kind === 'arc' && cSeg.kind === 'arc' && !obliqueBack) {
        const spans = Math.max(1, Math.ceil(Math.max(Math.abs(bSeg.sweep), Math.abs(cSeg.sweep)) / (Math.PI * 0.5)));
        cBaseCurves.push(buildArcCurve3D(
          ed.nextGeomId('mb'), frame3DToPoint(frame, bSeg.c[0], bSeg.c[1], 0), frame.e1, frame.e2, bSeg.r, bSeg.t0, bSeg.sweep, spans, basePts3D[k], basePts3D[next],
        ));
        cCapCurves.push(buildArcCurve3D(
          ed.nextGeomId('mc'), frame3DToPoint(frame, cSeg.c[0], cSeg.c[1], zCap), frame.e1, frame.e2, cSeg.r, cSeg.t0, cSeg.sweep, spans, capPts3D[k], capPts3D[next],
        ));
      } else {
        cBaseCurves.push(lineCurve(ed.nextGeomId('eb'), basePts3D[k], basePts3D[next]));
        cCapCurves.push(lineCurve(ed.nextGeomId('ec'), capPts3D[k], capPts3D[next]));
      }
    }
    const { eBase, eCap, eVert } = wireCellLoopEdges(ed, targetFace.id, basePts3D, capPts3D, cBaseCurves, cCapCurves, isRaised);

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const bSeg = baseSegs[k];
      const coedges = wallCoedgesOf(eBase[k], eCap[k], eVert[k], eVert[next], isRaised);
      let surface: Surface;
      let analytic: AnalyticSurfaceDescriptor;
      if (bSeg.kind === 'arc') {
        surface = ruledWallSurface(ed, 'ws', cBaseCurves[k], cCapCurves[k], isRaised);
        const convex = bSeg.sweep >= 0;
        const wallOutward: 1 | -1 = (isRaised === convex) ? 1 : -1;
        const coneAxis: Point = (isRaised === convex) ? scale(frame.n, -1) : frame.n;
        const arcOrigin3 = frame3DToPoint(frame, bSeg.c[0], bSeg.c[1], 0);
        analytic = taperRad === 0
          ? analyticCylinder(arcOrigin3, frame.n, bSeg.r, wallOutward)
          : analyticCone(arcOrigin3, coneAxis, bSeg.r, taperRad, wallOutward);
      } else {
        const built = buildPlanarQuadWall(ed, 'wp', basePts3D[k], basePts3D[next], capPts3D[k], capPts3D[next], isRaised, 0.02);
        surface = built.surface;
        analytic = built.analytic;
      }
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface,
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        analytic,
        loops: [{ kind: 'outer', uses: coedges }],
      });
    }

    const capCoedges = forwardLoopCoedges(eCap);
    if (throughExit) {
      ed.appendInnerLoop(throughExit.backFace.id, capCoedges);
    } else {
      const bCap = loopBounds2D(capSegs);
      const pCapMid = frame3DToPoint(frame, 0.5 * (bCap.minX + bCap.maxX), 0.5 * (bCap.minY + bCap.maxY), zCap);
      const halfW = 0.5 * (bCap.maxX - bCap.minX) + 0.05;
      const halfH = 0.5 * (bCap.maxY - bCap.minY) + 0.05;
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: buildRectPlaneSurface(ed.nextGeomId('cp'), pCapMid, frame.e1, frame.e2, -halfW, halfW, -halfH, halfH),
        sense: 'forward',
        name: ed.faceName('cap', ci),
        analytic: analyticPlane(pCapMid, frame.n, frame.e1, frame.e2),
        loops: [{ kind: 'outer', uses: capCoedges }],
      });
    }
  }

  return finalizeCellGrid(ed, 'plane', cfg, cells, throughExit ? throughExit.avgThicknessMM : cfg.depth, throughExit ? throughExit.avgThicknessMM : null);
}

// ----------------------------------------------------------------------------------------------------
// Cylindrical Face Conformal Cell Grid Builder
// ----------------------------------------------------------------------------------------------------

interface CylinderFrame3D {
  readonly c: Point;
  readonly a: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly r: number;
  readonly out: 1 | -1;
}

function makeCylinderFrame(geom: Extract<FaceGeometry, { kind: 'cylinder' }>): CylinderFrame3D {
  const a = unit(geom.a);
  const ref: Point = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, a));
  const e2 = unit(cross(a, e1));
  return { c: geom.c, a, e1, e2, r: geom.r, out: geom.out };
}

function wrapDeltaAngle(d: number): number {
  let x = d;
  while (x > Math.PI) x -= TWO_PI;
  while (x <= -Math.PI) x += TWO_PI;
  return x;
}

function cylPoint(cf: CylinderFrame3D, r: number, theta: number, z: number): Point {
  const cosT = Math.cos(theta), sinT = Math.sin(theta);
  return [
    cf.c[0] + z * cf.a[0] + r * (cosT * cf.e1[0] + sinT * cf.e2[0]),
    cf.c[1] + z * cf.a[1] + r * (cosT * cf.e1[1] + sinT * cf.e2[1]),
    cf.c[2] + z * cf.a[2] + r * (cosT * cf.e1[2] + sinT * cf.e2[2]),
  ];
}

function buildCylinderPatchSurface(
  id: string,
  cf: CylinderFrame3D,
  r: number,
  theta0: number,
  theta1: number,
  z0: number,
  z1: number,
  outward: 1 | -1,
): { surface: Surface; sense: 'forward' | 'reversed' } {
  const dTheta = theta1 - theta0;
  const spans = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const step = dTheta / spans;
  const half = step * 0.5;
  const wMid = Math.cos(half);

  const cps: Point[][] = [];
  const ws: number[][] = [];
  const knotsU: number[] = [0, 0, 0];

  const pushThetaCol = (th: number, rScale: number, w: number) => {
    cps.push([cylPoint(cf, r * rScale, th, z0), cylPoint(cf, r * rScale, th, z1)]);
    ws.push([w, w]);
  };

  pushThetaCol(theta0, 1, 1);
  for (let s = 0; s < spans; s++) {
    const a = theta0 + s * step;
    const mid = a + half;
    const b = a + step;
    pushThetaCol(mid, 1 / wMid, wMid);
    pushThetaCol(b, 1, 1);
    const k = (s + 1) / spans;
    if (s < spans - 1) knotsU.push(k, k);
    else knotsU.push(1, 1, 1);
  }

  // dS/du points along +e_theta, dS/dv points along +a => dS/du x dS/dv = +e_r.
  // Desired outward normal is outward * e_r.
  const sense: 'forward' | 'reversed' = outward === 1 ? 'forward' : 'reversed';
  return {
    surface: {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU,
      knotsV: [0, 0, 1, 1],
      controlPoints: cps,
      weights: ws,
    },
    sense,
  };
}

function buildCylindricalEdgeCurve(
  id: string,
  cf: CylinderFrame3D,
  r0: number,
  th0: number,
  z0: number,
  r1: number,
  th1: number,
  z1: number,
  fixedPointsCount = 8,
): Curve {
  const sameR = Math.abs(r1 - r0) < 1e-10;
  const sameTh = Math.abs(th1 - th0) < 1e-10;
  const sameZ = Math.abs(z1 - z0) < 1e-10;

  if (sameTh) {
    return lineCurve(id, cylPoint(cf, r0, th0, z0), cylPoint(cf, r1, th1, z1));
  }
  if (sameR && sameZ) {
    return buildArcCurve3D(id, add(cf.c, scale(cf.a, z0)), cf.e1, cf.e2, r0, th0, th1 - th0);
  }
  // Smooth helix / tilted edge interpolated with exact shared parameter count so ruled wall pairs match!
  const pts: Point[] = [];
  for (let k = 0; k < fixedPointsCount; k++) {
    const t = k / (fixedPointsCount - 1);
    pts.push(cylPoint(cf, r0 + (r1 - r0) * t, th0 + (th1 - th0) * t, z0 + (z1 - z0) * t));
  }
  return interpolateClampedCubicCurve(id, pts);
}

function sampleCylinderLoops(
  brep: Brep,
  face: BrepFace,
  cf: CylinderFrame3D,
): {
  outer: XY[];
  outerSegMinClearance: number[] | undefined;
  holes: XY[][];
  isFullWrap: boolean;
  zMin: number;
  zMax: number;
  thetaSeamOrMid: number;
} {
  let outerRaw: { x: number; y: number; th: number; isSeam: boolean }[] = [];
  const rawHolePts: { th: number; z: number }[][] = [];
  let hasSeam = false;
  let zMin = Infinity, zMax = -Infinity;

  for (const lp of sampleFaceLoopSamples3D(brep, face, 24)) {
    let prevTh = 0;
    const mapped = lp.items.map((item, idx) => {
      if (item.isSeam) hasSeam = true;
      const d = sub(item.p3, cf.c);
      const z = dot(d, cf.a);
      if (lp.kind === 'outer') {
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
      const rad = sub(d, scale(cf.a, z));
      const thRaw = Math.atan2(dot(rad, cf.e2), dot(rad, cf.e1));
      const th = idx === 0 ? thRaw : prevTh + wrapDeltaAngle(thRaw - prevTh);
      prevTh = th;
      return { x: cf.out * cf.r * th, y: z, th, z, isSeam: item.isSeam };
    });
    if (lp.kind === 'outer') outerRaw = mapped;
    else if (mapped.length >= 3) rawHolePts.push(mapped);
  }

  if (outerRaw.length < 3) {
    // Handle case of seam-free cylinder face represented only by two circular loops (outer + outer/inner? Wait: checkbrep requires 1 outer loop or seam loop).
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cylindrical face "${face.id}" does not expose an unwrap-able outer loop`);
  }

  const ths = outerRaw.map(p => p.th);
  const thMin = Math.min(...ths);
  const thMax = Math.max(...ths);
  const thSpan = thMax - thMin;
  const isFullWrap = hasSeam || Math.abs(thSpan - TWO_PI) < 0.05;
  const thCenter = 0.5 * (thMin + thMax);

  // Align outer polygon orientation CCW while keeping seam annotations paired with segments.
  const pts2D: XY[] = outerRaw.map(p => [p.x, p.y]);
  const area = ringSignedArea2D(pts2D);
  if (Math.abs(area) <= 1e-9) {
    failCellGrid('CELL_GRID_GEOMETRY', `cylindrical face "${face.id}" outer boundary has zero area`);
  }

  let orderedPoints = outerRaw;
  if (area < 0) {
    // Reversing vertex order reverses segment ownership: segment [k -> k+1] becomes [n-1-k -> n-2-k].
    const rev: typeof outerRaw = [];
    for (let i = outerRaw.length - 1; i >= 0; i--) {
      const prevIdx = (i - 1 + outerRaw.length) % outerRaw.length;
      rev.push({ ...outerRaw[i], isSeam: outerRaw[prevIdx].isSeam });
    }
    orderedPoints = rev;
  }

  const outer: XY[] = orderedPoints.map(p => [p.x, p.y]);
  const outerSegMinClearance = isFullWrap
    ? orderedPoints.map(p => (p.isSeam ? MIN_WALL_WIDTH_MM * 0.5 + BASE_SAFETY_INSET_MM : Number.POSITIVE_INFINITY))
    : undefined;

  const holes: XY[][] = [];
  for (const hSeq of rawHolePts) {
    const hCenterTh = hSeq.reduce((s, p) => s + p.th, 0) / hSeq.length;
    const shift = TWO_PI * Math.round((thCenter - hCenterTh) / TWO_PI);
    const poly = orientRing2D(hSeq.map(p => [cf.out * cf.r * (p.th + shift), p.z]), true);
    if (poly.length >= 3) holes.push(poly);
  }

  return { outer, outerSegMinClearance, holes, isFullWrap, zMin, zMax, thetaSeamOrMid: thCenter };
}

function findCylinderThroughExit(
  brep: Brep,
  hostFace: BrepFace,
  cf: CylinderFrame3D,
  hostMidTheta: number,
  cells: readonly PlacedCell2D[],
  taperRad: number,
  scaleMM: number,
): { backFace: BrepFace; rExit: number } {
  const hostShell = brep.shells.find(s => s.faces.includes(hostFace.id));
  if (!hostShell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const candidates: { face: BrepFace; rExit: number; gap: number }[] = [];
  for (const fid of hostShell.faces) {
    if (fid === hostFace.id) continue;
    const f = brep.faces.find(x => x.id === fid);
    if (!f) continue;
    const g = readFaceGeometry(f, scaleMM);
    if (g.kind !== 'cylinder') continue;
    if (g.out === cf.out) continue;
    if (Math.abs(Math.abs(dot(unit(g.a), cf.a)) - 1) > 1e-4) continue;
    const dAxis = sub(g.c, cf.c);
    const perpAxis = sub(dAxis, scale(cf.a, dot(dAxis, cf.a)));
    if (len(perpAxis) > 1e-4) continue;

    // For outward hostFace (cf.out === 1), exit must be coaxial inner bore (r < cf.r);
    // for inward bore (cf.out === -1), exit must be outer sleeve (r > cf.r).
    if (cf.out === 1 && !(g.r < cf.r - 0.05)) continue;
    if (cf.out === -1 && !(g.r > cf.r + 0.05)) continue;

    candidates.push({ face: f, rExit: g.r, gap: Math.abs(cf.r - g.r) });
  }

  if (candidates.length === 0) {
    failCellGrid(
      'CELL_GRID_UNSUPPORTED_FACE',
      'through cut on cylindrical face requires a coaxial opposing cylindrical wall (hollow sleeve or tube)',
    );
  }
  candidates.sort((a, b) => a.gap - b.gap);

  let chosen: { face: BrepFace; rExit: number; gap: number } | null = null;
  for (const cand of candidates) {
    const loopInfo = sampleCylinderLoops(brep, cand.face, cf);
    const shiftTh = TWO_PI * Math.round((hostMidTheta - loopInfo.thetaSeamOrMid) / TWO_PI);
    const shiftX = cf.out * cf.r * shiftTh;
    const shiftRing = (ring: readonly XY[]): XY[] => (shiftX === 0 ? ring.slice() : ring.map(p => [p[0] + shiftX, p[1]]));

    const exitChecker = buildBoundaryChecker2D(
      [{
        outer: shiftRing(loopInfo.outer),
        holes: loopInfo.holes.map(shiftRing),
        ...(loopInfo.outerSegMinClearance
          ? { outerSegMinClearance: loopInfo.outerSegMinClearance.map(() => BASE_SAFETY_INSET_MM) }
          : {}),
      }],
      BASE_SAFETY_INSET_MM,
      0,
    );

    const allInside = cells.every(cell => cellFitsChecker(exitChecker, cell, BASE_SAFETY_INSET_MM));
    if (allInside) {
      chosen = cand;
      break;
    }
  }

  if (!chosen) {
    failCellGrid('CELL_GRID_GEOMETRY', 'through cut cells extend past the opposing coaxial cylindrical wall boundary');
  }

  const exitInset = chosen.gap * Math.tan(taperRad);
  for (const cell of cells) {
    if (cell.baseSegs && cell.baseSegs.length > 0) {
      if (taperRad > 0 && !offsetMixedLoopInward1to1(cell.baseSegs, exitInset, MIN_CORE_RADIUS_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
      }
    } else if (cell.baseRadius - exitInset < MIN_CORE_RADIUS_MM) {
      failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
    }
  }

  return { backFace: chosen.face, rExit: chosen.rExit };
}

function buildCylindricalCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'cylinder' }>,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  const cf = makeCylinderFrame(geom);
  const loopInfo = sampleCylinderLoops(brep, targetFace, cf);
  const isRaised = cfg.mode === 'raised';
  const dirOut = isRaised ? cf.out : -cf.out;

  let rCap = cf.r + dirOut * cfg.depth;
  if (!cfg.through && !(rCap >= 0.05)) {
    failCellGrid('CELL_GRID_PARAMETER', `depth (${cfg.depth} mm) inward exceeds cylinder radius (${cf.r.toFixed(2)} mm)`);
  }

  const resolvedClearance = loopInfo.outerSegMinClearance
    ? loopInfo.outerSegMinClearance.map(v => (Number.isFinite(v) ? Math.max(v, cfg.wallWidth * 0.5 + BASE_SAFETY_INSET_MM) : cfg.margin + BASE_SAFETY_INSET_MM))
    : undefined;

  const faceMidX = cf.out * cf.r * loopInfo.thetaSeamOrMid;
  const faceMidY = 0.5 * (loopInfo.zMin + loopInfo.zMax);
  const reg = makeBoundaryRegionConstraints(boundary, [faceMidX, faceMidY], loopInfo.outer);
  const constraints: BoundaryLoopConstraint[] = [
    {
      outer: loopInfo.outer,
      holes: loopInfo.holes,
      ...(resolvedClearance ? { outerSegMinClearance: resolvedClearance } : {}),
    },
    ...reg.constraints,
  ];
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, Math.max(cfg.cellSize, cfg.pitch) * 2);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const zInset = cfg.margin + BASE_SAFETY_INSET_MM;
    if (loopInfo.isFullWrap) {
      const xInset = Math.max(MIN_WALL_WIDTH_MM * 0.5, cfg.wallWidth * 0.5) + BASE_SAFETY_INSET_MM;
      const xs = loopInfo.outer.map(p => p[0]);
      const xMin = Math.min(...xs);
      const xMax = Math.max(...xs);
      const rectMinX = xMin + xInset;
      const rectMaxX = xMax - xInset;
      const rectMinY = loopInfo.zMin + zInset;
      const rectMaxY = loopInfo.zMax - zInset;
      if (rectMaxX > rectMinX + 1e-4 && rectMaxY > rectMinY + 1e-4) {
        const rectReg = polygonConstraintToCurveRegion(
          [[rectMinX, rectMinY], [rectMaxX, rectMinY], [rectMaxX, rectMaxY], [rectMinX, rectMaxY]],
          [],
        );
        if (rectReg) {
          const extras: CurveRegion2[] = [];
          if (loopInfo.holes.length > 0) {
            const pad = zInset + 10;
            const holeHost = polygonConstraintToCurveRegion(
              [[xMin - pad, loopInfo.zMin - pad], [xMax + pad, loopInfo.zMin - pad], [xMax + pad, loopInfo.zMax + pad], [xMin - pad, loopInfo.zMax + pad]],
              loopInfo.holes,
            );
            if (holeHost) {
              const erodedHoles = buildInsetClipDomain(holeHost, [], zInset);
              extras.push(...erodedHoles);
            }
          }
          for (const er of reg.curveRegions) {
            const erodedExtra = buildInsetClipDomain(er, [], zInset);
            if (erodedExtra.length === 0) {
              clipDomain = [];
              break;
            }
            extras.push(...erodedExtra);
          }
          if (clipDomain === null) {
            clipDomain = extras.length === 0
              ? [rectReg]
              : buildInsetClipDomain(rectReg, extras, 0);
          }
        }
      } else {
        clipDomain = [];
      }
    } else {
      const faceRegion = polygonConstraintToCurveRegion(loopInfo.outer, loopInfo.holes);
      if (faceRegion) {
        clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, zInset);
      }
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  const taperRad = (cfg.draftDeg * Math.PI) / 180;
  let cylExit: { backFace: BrepFace; rExit: number } | null = null;
  if (cfg.through) {
    cylExit = findCylinderThroughExit(brep, targetFace, cf, loopInfo.thetaSeamOrMid, cells, taperRad, scaleMM);
    rCap = cylExit.rExit;
  }

  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);

  const xyToThetaZ = (xy: XY): [number, number] => [xy[0] / (cf.out * cf.r), xy[1]];

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];

    const baseSegsTZ: { th0: number; z0: number; th1: number; z1: number; arcPoints?: readonly XY[] }[] = [];
    const capSegsTZ: { th0: number; z0: number; th1: number; z1: number; arcPoints?: readonly XY[] }[] = [];
    const { baseSegs: cylBaseSegs, capSegs: cylDefaultCapSegs } = placedCellLoops(cell, cfg.cellShape);
    const radialThickness = Math.abs(rCap - cf.r);
    let cylCapSegs: readonly LineOrArcSeg2[];
    if (cylExit) {
      if (taperRad === 0) {
        cylCapSegs = cylBaseSegs;
      } else {
        const off = offsetMixedLoopInward1to1(cylBaseSegs, radialThickness * Math.tan(taperRad), MIN_CORE_RADIUS_MM);
        if (!off) failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
        cylCapSegs = off;
      }
    } else {
      cylCapSegs = cylDefaultCapSegs;
    }

    for (let k = 0; k < cylBaseSegs.length; k++) {
      const bSeg = cylBaseSegs[k];
      const cSeg = cylCapSegs[k];
      if (bSeg.kind === 'line' && cSeg.kind === 'line') {
        const [thB0, zB0] = xyToThetaZ(bSeg.a);
        const [thB1, zB1] = xyToThetaZ(bSeg.b);
        const [thC0, zC0] = xyToThetaZ(cSeg.a);
        const [thC1, zC1] = xyToThetaZ(cSeg.b);
        baseSegsTZ.push({ th0: thB0, z0: zB0, th1: thB1, z1: zB1 });
        capSegsTZ.push({ th0: thC0, z0: zC0, th1: thC1, z1: zC1 });
      } else {
        const sweepAbs = bSeg.kind === 'arc' ? Math.abs(bSeg.sweep) : Math.PI * 0.5;
        const nSamples = Math.max(7, Math.min(13, 5 + Math.ceil(sweepAbs / (Math.PI / 6))));
        const bPts: XY[] = [];
        const cPts: XY[] = [];
        for (let s = 0; s < nSamples; s++) {
          const u = s / (nSamples - 1);
          bPts.push(xyToThetaZ(segAt(bSeg, u)));
          cPts.push(xyToThetaZ(segAt(cSeg, u)));
        }
        baseSegsTZ.push({
          th0: bPts[0][0], z0: bPts[0][1],
          th1: bPts[nSamples - 1][0], z1: bPts[nSamples - 1][1],
          arcPoints: bPts,
        });
        capSegsTZ.push({
          th0: cPts[0][0], z0: cPts[0][1],
          th1: cPts[nSamples - 1][0], z1: cPts[nSamples - 1][1],
          arcPoints: cPts,
        });
      }
    }

    const m = baseSegsTZ.length;
    const basePts3D: Point[] = [];
    const capPts3D: Point[] = [];
    let thMin = Infinity, thMax = -Infinity, zCapMin = Infinity, zCapMax = -Infinity;

    for (let k = 0; k < m; k++) {
      basePts3D.push(cylPoint(cf, cf.r, baseSegsTZ[k].th0, baseSegsTZ[k].z0));
      capPts3D.push(cylPoint(cf, rCap, capSegsTZ[k].th0, capSegsTZ[k].z0));
      const s = capSegsTZ[k];
      if (s.arcPoints) {
        for (const [th, zz] of s.arcPoints) {
          if (th < thMin) thMin = th; if (th > thMax) thMax = th;
          if (zz < zCapMin) zCapMin = zz; if (zz > zCapMax) zCapMax = zz;
        }
      } else {
        if (s.th0 < thMin) thMin = s.th0; if (s.th0 > thMax) thMax = s.th0;
        if (s.z0 < zCapMin) zCapMin = s.z0; if (s.z0 > zCapMax) zCapMax = s.z0;
      }
    }

    const cBaseCurves: Curve[] = [];
    const cCapCurves: Curve[] = [];
    for (let k = 0; k < m; k++) {
      const bSeg = baseSegsTZ[k];
      const cSeg = capSegsTZ[k];
      if (bSeg.arcPoints && cSeg.arcPoints) {
        cBaseCurves.push(interpolateClampedCubicCurve(ed.nextGeomId('hb'), bSeg.arcPoints.map(([th, z]) => cylPoint(cf, cf.r, th, z))));
        cCapCurves.push(interpolateClampedCubicCurve(ed.nextGeomId('hc'), cSeg.arcPoints.map(([th, z]) => cylPoint(cf, rCap, th, z))));
      } else {
        const spanCount = Math.max(4, Math.min(12, 4 + Math.ceil(Math.abs(bSeg.th1 - bSeg.th0) / 0.08)));
        cBaseCurves.push(buildCylindricalEdgeCurve(ed.nextGeomId('eb'), cf, cf.r, bSeg.th0, bSeg.z0, cf.r, bSeg.th1, bSeg.z1, spanCount));
        cCapCurves.push(buildCylindricalEdgeCurve(ed.nextGeomId('ec'), cf, rCap, cSeg.th0, cSeg.z0, rCap, cSeg.th1, cSeg.z1, spanCount));
      }
    }
    const { eBase, eCap, eVert } = wireCellLoopEdges(ed, targetFace.id, basePts3D, capPts3D, cBaseCurves, cCapCurves, isRaised);

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const bSeg = baseSegsTZ[k];
      const cSeg = capSegsTZ[k];
      const flatAxial = !bSeg.arcPoints && Math.abs(bSeg.th1 - bSeg.th0) < 1e-10 && Math.abs(cSeg.th1 - cSeg.th0) < 1e-10 && Math.abs(bSeg.th0 - cSeg.th0) < 1e-10;
      const flatZRing = !bSeg.arcPoints && Math.abs(bSeg.z1 - bSeg.z0) < 1e-10 && Math.abs(cSeg.z1 - cSeg.z0) < 1e-10 && Math.abs(bSeg.z0 - cSeg.z0) < 1e-10;

      let surf: Surface;
      let analyticWall: AnalyticSurfaceDescriptor | undefined;
      if (flatAxial || flatZRing) {
        const arcSagitta = flatZRing
          ? Math.max(cf.r, rCap) * (1 - Math.cos(Math.abs(bSeg.th1 - bSeg.th0) * 0.5)) + 0.1
          : 0.02;
        const built = buildPlanarQuadWall(
          ed, flatAxial ? 'cwa' : 'cwz', basePts3D[k], basePts3D[next], capPts3D[k], capPts3D[next], isRaised, arcSagitta,
        );
        surf = built.surface;
        analyticWall = built.analytic;
      } else {
        surf = ruledWallSurface(ed, 'cwr', cBaseCurves[k], cCapCurves[k], isRaised);
      }

      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: surf,
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        ...(analyticWall ? { analytic: analyticWall } : {}),
        loops: [{ kind: 'outer', uses: wallCoedgesOf(eBase[k], eCap[k], eVert[k], eVert[next], isRaised) }],
      });
    }

    const capCoedges = forwardLoopCoedges(eCap);
    if (cylExit) {
      ed.appendInnerLoop(cylExit.backFace.id, capCoedges);
    } else {
      const capPadTh = Math.max(0.02, 0.02 / rCap);
      const { surface: capSurf, sense: capSense } = buildCylinderPatchSurface(
        ed.nextGeomId('ccs'), cf, rCap, thMin - capPadTh, thMax + capPadTh, zCapMin - 0.05, zCapMax + 0.05, cf.out,
      );
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: capSurf,
        sense: capSense,
        name: ed.faceName('cap', ci),
        analytic: analyticCylinder(cf.c, cf.a, rCap, cf.out),
        loops: [{ kind: 'outer', uses: capCoedges }],
      });
    }
  }

  return finalizeCellGrid(ed, 'cylinder', cfg, cells, cylExit ? Math.abs(cf.r - cylExit.rExit) : cfg.depth, cylExit ? Math.abs(cf.r - cylExit.rExit) : null);
}

// ----------------------------------------------------------------------------------------------------
// Smooth General Curved NURBS Face Conformal Cell Grid Builder
// ----------------------------------------------------------------------------------------------------

function buildCurvedNurbsCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  if (isFacetFace(targetFace)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cell-grid does not support faceted mesh face "${targetFace.id}"`);
  }
  if (cfg.through) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', 'through cut is supported only on planar walls or coaxial cylindrical sleeves');
  }

  const S = targetFace.surface as Surface;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const dU = u1 - u0;
  const dV = v1 - v0;
  const senseSign: 1 | -1 = targetFace.sense === 'forward' ? 1 : -1;
  const dirSign = (cfg.mode === 'raised' ? 1 : -1) * senseSign;
  const signedDepth = dirSign * cfg.depth;

  const ev = surfaceEvaluator(S);
  const d1Into = surfaceD1Into(S);
  const d1Buf = new Float64Array(9);

  // Check surface regularity, absence of collapsed poles/periodic seam inside active loops, and estimate metric lengths.
  const gridN = 16;
  const pGrid: Point[][] = Array.from({ length: gridN + 1 }, () => new Array(gridN + 1));
  const nGrid: Point[][] = Array.from({ length: gridN + 1 }, () => new Array(gridN + 1));

  for (let i = 0; i <= gridN; i++) {
    const u = u0 + (dU * i) / gridN;
    for (let j = 0; j <= gridN; j++) {
      const v = v0 + (dV * j) / gridN;
      d1Into(u, v, d1Buf);
      pGrid[i][j] = [d1Buf[0], d1Buf[1], d1Buf[2]];
      const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
      const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
      const cr = cross(Su, Sv);
      const crLen = len(cr);
      if (!(crLen > 1e-10)) {
        // Could be boundary pole or singularity. Check only inside interior trimmed UV domain later, or fail if whole surface singular.
        nGrid[i][j] = [0, 0, 0];
      } else {
        nGrid[i][j] = scale(cr, 1 / crLen);
      }
    }
  }

  // Build monotone arc-length lookup along middle V and middle U curves.
  const midJ = gridN >> 1;
  const midI = gridN >> 1;
  const sU: number[] = [0];
  for (let i = 1; i <= gridN; i++) sU.push(sU[i - 1] + dist(pGrid[i - 1][midJ], pGrid[i][midJ]));
  const sV: number[] = [0];
  for (let j = 1; j <= gridN; j++) sV.push(sV[j - 1] + dist(pGrid[midI][j - 1], pGrid[midI][j]));
  const totalU = sU[gridN];
  const totalV = sV[gridN];
  if (!(totalU > 0.1 && totalV > 0.1)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `curved face "${targetFace.id}" has degenerate arc length along u or v`);
  }

  // Reject closed/periodic seams if endpoints coincide.
  let closesU = true;
  for (let k = 0; k <= 2; k++) {
    const j = Math.floor((gridN * k) / 2);
    if (dist(pGrid[0][j], pGrid[gridN][j]) > 1e-4 * Math.max(1, totalU)) closesU = false;
  }
  let closesV = true;
  for (let k = 0; k <= 2; k++) {
    const i = Math.floor((gridN * k) / 2);
    if (dist(pGrid[i][0], pGrid[i][gridN]) > 1e-4 * Math.max(1, totalV)) closesV = false;
  }
  if (closesU || closesV) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `general closed-seam non-cylindrical face "${targetFace.id}" is unsupported for cell-grid`);
  }

  // Verify interior surface normals exist cleanly everywhere.
  for (let i = 1; i < gridN; i++) {
    for (let j = 1; j < gridN; j++) {
      if (len(nGrid[i][j]) < 0.5) {
        failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `curved face "${targetFace.id}" contains degenerate or polar interior geometry`);
      }
    }
  }

  const toMetric = (val: number, start: number, span: number, table: readonly number[]): number => {
    const frac = Math.max(0, Math.min(1, (val - start) / span)) * gridN;
    const idx = Math.min(gridN - 1, Math.floor(frac));
    return table[idx] + (frac - idx) * (table[idx + 1] - table[idx]);
  };
  const fromMetric = (sv: number, start: number, span: number, table: readonly number[], total: number): number => {
    const clamped = Math.max(0, Math.min(total, sv));
    let lo = 0;
    while (lo < gridN - 1 && table[lo + 1] < clamped) lo++;
    const denom = table[lo + 1] - table[lo];
    const t = denom > 1e-12 ? (clamped - table[lo]) / denom : 0;
    return start + span * ((lo + t) / gridN);
  };
  const uToMetric = (u: number) => toMetric(u, u0, dU, sU);
  const vToMetric = (v: number) => toMetric(v, v0, dV, sV);
  const metricToU = (su: number) => fromMetric(su, u0, dU, sU, totalU);
  const metricToV = (sv: number) => fromMetric(sv, v0, dV, sV, totalV);

  // Sample outer/inner loops in (u, v) by projecting 3D curve samples onto S via LM descent!
  const projectPointUV = (p: Point, hintUV: XY | null): XY => {
    let bestU = hintUV ? hintUV[0] : u0 + 0.5 * dU;
    let bestV = hintUV ? hintUV[1] : v0 + 0.5 * dV;
    if (!hintUV) {
      let bestD2 = Infinity;
      for (let i = 0; i <= gridN; i++) {
        for (let j = 0; j <= gridN; j++) {
          const gp = pGrid[i][j];
          const d2 = (gp[0] - p[0]) ** 2 + (gp[1] - p[1]) ** 2 + (gp[2] - p[2]) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestU = u0 + (dU * i) / gridN;
            bestV = v0 + (dV * j) / gridN;
          }
        }
      }
    }
    let lambda = 1e-6;
    let q = ev(bestU, bestV);
    let f = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
    for (let it = 0; it < 30 && f > 1e-22; it++) {
      d1Into(bestU, bestV, d1Buf);
      const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
      const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
      const r = sub(p, q);
      const g11 = dot(Su, Su), g12 = dot(Su, Sv), g22 = dot(Sv, Sv);
      const r1 = dot(r, Su), r2 = dot(r, Sv);
      const scl = g11 + g22 || 1;
      const d11 = g11 + lambda * scl, d22 = g22 + lambda * scl;
      const det = d11 * d22 - g12 * g12;
      if (Math.abs(det) <= 1e-30) { lambda *= 10; continue; }
      const nu = Math.max(u0, Math.min(u1, bestU + (r1 * d22 - r2 * g12) / det));
      const nv = Math.max(v0, Math.min(v1, bestV + (d11 * r2 - g12 * r1) / det));
      const nq = ev(nu, nv);
      const nf = (nq[0] - p[0]) ** 2 + (nq[1] - p[1]) ** 2 + (nq[2] - p[2]) ** 2;
      if (nf < f) {
        bestU = nu; bestV = nv; q = nq; f = nf;
        lambda = Math.max(1e-12, lambda * 0.1);
      } else {
        lambda *= 10;
      }
    }
    return [bestU, bestV];
  };

  let outerMetric: XY[] = [];
  const holesMetric: XY[][] = [];

  for (const lp of sampleFaceLoopSamples3D(brep, targetFace, 16, true)) {
    let hint: XY | null = null;
    const rawM = lp.items.map(it => {
      const uv = projectPointUV(it.p3, hint);
      hint = uv;
      return [uToMetric(uv[0]), vToMetric(uv[1])] as XY;
    });
    const oriented = orientRing2D(rawM, true);
    if (lp.kind === 'outer') outerMetric = oriented;
    else if (oriented.length >= 3) holesMetric.push(oriented);
  }

  if (outerMetric.length < 3) {
    failCellGrid('CELL_GRID_GEOMETRY', `curved face "${targetFace.id}" has degenerate UV outer loop`);
  }

  const reg = makeBoundaryRegionConstraints(boundary, ringMidpoint(outerMetric), outerMetric);
  const constraints: BoundaryLoopConstraint[] = [{ outer: outerMetric, holes: holesMetric }, ...reg.constraints];
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, Math.max(cfg.cellSize, cfg.pitch) * 2);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const faceRegion = polygonConstraintToCurveRegion(outerMetric, holesMetric);
    if (faceRegion) {
      clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, cfg.margin + BASE_SAFETY_INSET_MM);
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  // Check curvature fold bound: neighboring offset grid points shouldn't flip order!
  for (let i = 0; i < gridN; i++) {
    for (let j = 0; j < gridN; j++) {
      if (len(nGrid[i][j]) < 0.5 || len(nGrid[i + 1][j]) < 0.5 || len(nGrid[i][j + 1]) < 0.5) continue;
      const o00 = add(pGrid[i][j], scale(nGrid[i][j], signedDepth));
      const o10 = add(pGrid[i + 1][j], scale(nGrid[i + 1][j], signedDepth));
      const o01 = add(pGrid[i][j + 1], scale(nGrid[i][j + 1], signedDepth));
      const duOrig = sub(pGrid[i + 1][j], pGrid[i][j]);
      const dvOrig = sub(pGrid[i][j + 1], pGrid[i][j]);
      const duOff = sub(o10, o00);
      const dvOff = sub(o01, o00);
      if (dot(duOrig, duOff) <= 0 || dot(dvOrig, dvOff) <= 0) {
        failCellGrid(
          'CELL_GRID_GEOMETRY',
          `offset depth (${cfg.depth} mm) causes curved surface to fold/self-intersect on face "${targetFace.id}"`,
        );
      }
    }
  }

  const evalOffsetPoint = (u: number, v: number): Point => {
    d1Into(u, v, d1Buf);
    const p: Point = [d1Buf[0], d1Buf[1], d1Buf[2]];
    const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
    const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
    const cr = cross(Su, Sv);
    const l = len(cr);
    if (!(l > 1e-12)) failCellGrid('CELL_GRID_GEOMETRY', `singular normal encountered on curved face "${targetFace.id}"`);
    return add(p, scale(cr, signedDepth / l));
  };

  // Remember: loop winding on S must satisfy targetFace.sense * (dS/du x dS/dv):
  // In metric (su, sv) frame, clockwise around S's local outward normal depends on senseSign!
  // Wait: if senseSign === 1, dS/du x dS/dv points OUTWARD, so CCW in (u, v) is outward-CCW and CW is inner-hole!
  // If senseSign === -1, dS/du x dS/dv points INWARD, so CW in (u, v) is outward-CCW and CCW in (u, v) is inner-hole!
  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);
  const isRaised = cfg.mode === 'raised';

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];

    const baseSegMetrics: XY[][] = [];
    const capSegMetrics: XY[][] = [];
    const { baseSegs: rawCurvedBase, capSegs: rawCurvedCap } = placedCellLoops(cell, cfg.cellShape);
    let bLoop: readonly LineOrArcSeg2[] = rawCurvedBase;
    let cLoop: readonly LineOrArcSeg2[] = rawCurvedCap;
    if (senseSign === -1) {
      bLoop = bLoop.slice().reverse().map(s => segReverse(s) as LineOrArcSeg2);
      cLoop = cLoop.slice().reverse().map(s => segReverse(s) as LineOrArcSeg2);
    }
    for (let k = 0; k < bLoop.length; k++) {
      const bSeg = bLoop[k];
      const cSeg = cLoop[k];
      const nSamples = bSeg.kind === 'arc'
        ? Math.max(7, Math.min(13, 5 + Math.ceil(Math.abs(bSeg.sweep) / (Math.PI / 6))))
        : 6;
      const bPts: XY[] = [];
      const cPts: XY[] = [];
      for (let s = 0; s < nSamples; s++) {
        const u = s / (nSamples - 1);
        bPts.push(segAt(bSeg, u));
        cPts.push(segAt(cSeg, u));
      }
      baseSegMetrics.push(bPts);
      capSegMetrics.push(cPts);
    }

    const m = baseSegMetrics.length;
    const basePts3D = baseSegMetrics.map(seg => {
      const u = metricToU(seg[0][0]);
      const v = metricToV(seg[0][1]);
      return ev(u, v);
    });
    const capPts3D = capSegMetrics.map(seg => {
      const u = metricToU(seg[0][0]);
      const v = metricToV(seg[0][1]);
      return evalOffsetPoint(u, v);
    });

    // Local tight 4x4 clamped bicubic offset patch spanning this cell's UV bounding box!
    let cUMin = Infinity, cUMax = -Infinity, cVMin = Infinity, cVMax = -Infinity;
    for (const seg of capSegMetrics) {
      for (const [sx, sy] of seg) {
        const uu = metricToU(sx), vv = metricToV(sy);
        if (uu < cUMin) cUMin = uu; if (uu > cUMax) cUMax = uu;
        if (vv < cVMin) cVMin = vv; if (vv > cVMax) cVMax = vv;
      }
    }
    const uMargin = Math.max(0.01 * dU, 0.05 * (cUMax - cUMin));
    const vMargin = Math.max(0.01 * dV, 0.05 * (cVMax - cVMin));
    cUMin = Math.max(u0, cUMin - uMargin);
    cUMax = Math.min(u1, cUMax + uMargin);
    cVMin = Math.max(v0, cVMin - vMargin);
    cVMax = Math.min(v1, cVMax + vMargin);

    // 4x4 tensor-product Bezier patch of exact offset points inside [cUMin, cUMax] x [cVMin, cVMax]:
    const offSurf = buildBicubicOffsetPatch(
      ed.nextGeomId('os'),
      cUMin,
      cUMax,
      cVMin,
      cVMax,
      evalOffsetPoint,
    );

    const cBaseCurves = baseSegMetrics.map(seg =>
      interpolateClampedCubicCurve(ed.nextGeomId('nb'), seg.map(([sx, sy]) => ev(metricToU(sx), metricToV(sy)))),
    );
    const cCapCurves = capSegMetrics.map(seg =>
      interpolateClampedCubicCurve(ed.nextGeomId('nc'), seg.map(([sx, sy]) => evalOffsetPoint(metricToU(sx), metricToV(sy)))),
    );
    const { eBase, eCap, eVert } = wireCellLoopEdges(ed, targetFace.id, basePts3D, capPts3D, cBaseCurves, cCapCurves, isRaised);

    for (let k = 0; k < m; k++) {
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: ruledWallSurface(ed, 'nws', cBaseCurves[k], cCapCurves[k], isRaised),
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        loops: [{ kind: 'outer', uses: wallCoedgesOf(eBase[k], eCap[k], eVert[k], eVert[(k + 1) % m], isRaised) }],
      });
    }

    ed.addFace(shell.id, {
      id: ed.nextFaceId(),
      surface: offSurf,
      sense: targetFace.sense,
      name: ed.faceName('cap', ci),
      loops: [{ kind: 'outer', uses: forwardLoopCoedges(eCap) }],
    });
  }

  return finalizeCellGrid(ed, 'curved', cfg, cells, cfg.depth, null);
}

/**
 * Exact 4x4 Lagrange-interpolated clamped bicubic Bezier patch [0, 1]^2 over [uMin, uMax] x [vMin, vMax]
 * interpolating exact offset sample points P(u_i, v_j) at t = {0, 1/3, 2/3, 1}.
 */
function buildBicubicOffsetPatch(
  id: string,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  evalOffset: (u: number, v: number) => Point,
): Surface {
  // Inverse Bernstein matrix M^{-1} for uniform parameters t = [0, 1/3, 2/3, 1] -> cubic Bezier control points!
  // Computed exactly for cubic Bernstein evaluated at 0, 1/3, 2/3, 1:
  const INV_B: readonly (readonly [number, number, number, number])[] = [
    [1, 0, 0, 0],
    [-5 / 6, 3, -3 / 2, 1 / 3],
    [1 / 3, -3 / 2, 3, -5 / 6],
    [0, 0, 0, 1],
  ];
  const pts: Point[][] = Array.from({ length: 4 }, (_, i) => {
    const u = uMin + ((uMax - uMin) * i) / 3;
    return Array.from({ length: 4 }, (__, j) => {
      const v = vMin + ((vMax - vMin) * j) / 3;
      return evalOffset(u, v);
    });
  });

  // First invert along u per column j, then along v per row i!
  const mid: Point[][] = Array.from({ length: 4 }, () => new Array(4));
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const w = INV_B[i][k];
        x += w * pts[k][j][0];
        y += w * pts[k][j][1];
        z += w * pts[k][j][2];
      }
      mid[i][j] = [x, y, z];
    }
  }
  const cps: Point[][] = Array.from({ length: 4 }, () => new Array(4));
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const w = INV_B[j][k];
        x += w * mid[i][k][0];
        y += w * mid[i][k][1];
        z += w * mid[i][k][2];
      }
      cps[i][j] = [x, y, z];
    }
  }

  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: cps,
    weights: Array.from({ length: 4 }, () => [1, 1, 1, 1]),
  };
}

// ----------------------------------------------------------------------------------------------------
// Public Entry Point
// ----------------------------------------------------------------------------------------------------

export function cellGridOperation(
  brep: Brep,
  face: BrepFace | string,
  input: CellGridInput,
  scaleMM = 1,
): CellGridResult {
  if (!brep || brep.format !== 'barocss-brep') {
    failCellGrid('CELL_GRID_INPUT', 'target body must be a valid barocss-brep solid');
  }
  const resolvedFace = typeof face === 'string'
    ? brep.faces.find(f => f.name === face || f.id === face)
    : brep.faces.find(f => f.id === face.id);
  if (!resolvedFace) {
    failCellGrid(
      'CELL_GRID_FACES',
      `target face "${typeof face === 'string' ? face : face.id}" was not found on body`,
    );
  }
  const body = brep.bodies.find(b => b.shells.some(sid => brep.shells.find(sh => sh.id === sid)?.faces.includes(resolvedFace.id)));
  if (!body || body.kind !== 'solid') {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', 'cell-grid requires a solid body target');
  }
  if (isFacetFace(resolvedFace)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cell-grid does not support faceted mesh face "${resolvedFace.name ?? resolvedFace.id}"`);
  }

  const cfg = resolveCellGridConfig(input);
  const geom = readFaceGeometry(resolvedFace, scaleMM);

  if (geom.kind === 'plane') {
    return buildPlanarCellGrid(brep, resolvedFace, geom, cfg, input.boundary, scaleMM);
  }
  if (geom.kind === 'cylinder') {
    return buildCylindricalCellGrid(brep, resolvedFace, geom, cfg, input.boundary, scaleMM);
  }
  return buildCurvedNurbsCellGrid(brep, resolvedFace, cfg, input.boundary, scaleMM);
}

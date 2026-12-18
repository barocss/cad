import { curveDomain, curveEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { analyticPlane, type AnalyticSurfaceDescriptor } from '../brep/analytic-descriptor.js';
import { readFaceGeometry, type FaceGeometry } from '../brep/analytic-surface.js';
import { buildBrep, checkBrep, lineCurve, type Brep, type BrepBuildInput, type BrepFace, type BrepFaceInput, type BrepLoopInput, type BrepShellInput } from '../brep/brep-core.js';
import type { CurveRegion2 } from '../brep/curved-arrangement.js';
import type { Curve, Point, Surface } from '../types.js';
import { loopBounds2D, offsetMixedLoopInward1to1, polygonConstraintToCurveRegion, sampleMixedLoop2D } from './cell-grid-custom.js';
import { type CellGridBoundaryRegion, type CellGridReport, type CellGridResult, MIN_CORE_RADIUS_MM, BASE_SAFETY_INSET_MM, TWO_PI, type XY, type ResolvedCellGridConfig, failCellGrid, type BoundaryChecker2D, orientRing2D, type BoundaryLoopConstraint, buildBoundaryChecker2D, type PlacedCell2D } from './cell-grid-profiles.js';
import { cellFitsChecker, buildRectPlaneSurface, buildRuledWallSurface } from './cell-grid-clip-and-walls.js';

export function wallCoedgesOf(eBaseK: string, eCapK: string, eVertK: string, eVertNext: string, isRaised: boolean): BrepCoedgeUse[] {
  return isRaised
    ? [
        { edge: eBaseK, sense: 'forward' },
        { edge: eVertNext, sense: 'forward' },
        { edge: eCapK, sense: 'reversed' },
        { edge: eVertK, sense: 'reversed' },
      ]
    : [
        { edge: eCapK, sense: 'reversed' },
        { edge: eVertK, sense: 'forward' },
        { edge: eBaseK, sense: 'forward' },
        { edge: eVertNext, sense: 'reversed' },
      ];
}

export function buildPlanarQuadWall(
  ed: DirectBrepEditor,
  prefix: string,
  pB0: Point,
  pB1: Point,
  pC0: Point,
  pC1: Point,
  isRaised: boolean,
  pad: number,
): { surface: Surface; analytic: AnalyticSurfaceDescriptor } {
  const origin = isRaised ? pB0 : pC1;
  const uAxis = isRaised ? unit(sub(pB1, pB0)) : unit(sub(pC0, pC1));
  const diag = isRaised ? sub(pC0, pB0) : sub(pB0, pC0);
  const wallNormal = unit(cross(uAxis, diag));
  const vAxis = unit(cross(wallNormal, uAxis));
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const q of [pB0, pB1, pC1, pC0]) {
    const d = sub(q, origin);
    const uu = dot(d, uAxis), vv = dot(d, vAxis);
    if (uu < uMin) uMin = uu; if (uu > uMax) uMax = uu;
    if (vv < vMin) vMin = vv; if (vv > vMax) vMax = vv;
  }
  return {
    surface: buildRectPlaneSurface(ed.nextGeomId(prefix), origin, uAxis, vAxis, uMin - pad, uMax + pad, vMin - pad, vMax + pad),
    analytic: analyticPlane(origin, wallNormal, uAxis, vAxis),
  };
}

export function finalizeCellGrid(
  ed: DirectBrepEditor,
  surfaceKind: CellGridReport['surfaceKind'],
  cfg: ResolvedCellGridConfig,
  cells: readonly PlacedCell2D[],
  depthMM: number,
  throughThicknessMM: number | null,
): CellGridResult {
  const { brep, addedFaceCount } = ed.build();
  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    failCellGrid('CELL_GRID_GEOMETRY', `strict B-rep check failed after ${surfaceKind} cell grid: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }
  const clippedCellCount = cells.reduce((acc, c) => acc + (c.clipped ? 1 : 0), 0);
  return {
    brep,
    report: {
      surfaceKind,
      mode: cfg.mode,
      cellShape: cfg.cellShape,
      cellCount: cells.length,
      pitchMM: cfg.pitch,
      cellSizeMM: cfg.cellSize,
      wallWidthMM: cfg.wallWidth,
      depthMM,
      through: surfaceKind === 'curved' ? false : cfg.through,
      draftDeg: cfg.draftDeg,
      marginMM: cfg.margin,
      angleDeg: cfg.angleDeg,
      throughThicknessMM,
      addedFaceCount,
      ...(cfg.pitchX !== undefined ? { pitchXMM: cfg.pitchX } : {}),
      ...(cfg.pitchY !== undefined ? { pitchYMM: cfg.pitchY } : {}),
      stagger: cfg.stagger,
      cellAngleDeg: cfg.cellAngleDeg,
      flip: cfg.flip,
      clip: cfg.clip,
      clippedCellCount,
      ...(cfg.minWebClearanceMM !== null ? { minWebClearanceMM: cfg.minWebClearanceMM } : {}),
    },
  };
}

export function ruledWallSurface(ed: DirectBrepEditor, prefix: string, baseCurve: Curve, capCurve: Curve, isRaised: boolean): Surface {
  return isRaised
    ? buildRuledWallSurface(ed.nextGeomId(prefix), baseCurve, capCurve)
    : buildRuledWallSurface(
        ed.nextGeomId(prefix),
        reverseCurveDirection(ed.nextGeomId('rc'), capCurve),
        reverseCurveDirection(ed.nextGeomId('rb'), baseCurve),
      );
}

export function wireCellLoopEdges(
  ed: DirectBrepEditor,
  targetFaceId: string,
  basePts3D: readonly Point[],
  capPts3D: readonly Point[],
  cBaseCurves: readonly Curve[],
  cCapCurves: readonly Curve[],
  isRaised: boolean,
): { eBase: string[]; eCap: string[]; eVert: string[] } {
  const m = basePts3D.length;
  const vBase = basePts3D.map(p => ed.addVertex(p));
  const vCap = capPts3D.map(p => ed.addVertex(p));
  const eBase: string[] = [];
  const eCap: string[] = [];
  const eVert: string[] = [];
  for (let k = 0; k < m; k++) {
    const next = (k + 1) % m;
    eBase.push(ed.addEdge(cBaseCurves[k], vBase[k], vBase[next]));
    eCap.push(ed.addEdge(cCapCurves[k], vCap[k], vCap[next]));
    eVert.push(
      isRaised
        ? ed.addEdge(lineCurve(ed.nextGeomId('ev'), basePts3D[k], capPts3D[k]), vBase[k], vCap[k])
        : ed.addEdge(lineCurve(ed.nextGeomId('ev'), capPts3D[k], basePts3D[k]), vCap[k], vBase[k]),
    );
  }
  const hostHole: BrepCoedgeUse[] = [];
  for (let k = m - 1; k >= 0; k--) hostHole.push({ edge: eBase[k], sense: 'reversed' });
  ed.appendInnerLoop(targetFaceId, hostHole);
  return { eBase, eCap, eVert };
}

export function forwardLoopCoedges(edges: readonly string[]): BrepCoedgeUse[] {
  return edges.map(edge => ({ edge, sense: 'forward' }));
}

function reverseCurveDirection(id: string, c: Curve): Curve {
  const k0 = c.knots[0];
  const k1 = c.knots[c.knots.length - 1];
  return {
    kind: 'curve',
    id,
    degree: c.degree,
    knots: c.knots.slice().reverse().map(k => k0 + k1 - k),
    controlPoints: c.controlPoints.slice().reverse(),
    weights: c.weights.slice().reverse(),
  };
}

// ----------------------------------------------------------------------------------------------------
// Shared Direct B-rep Splice Builder
// ----------------------------------------------------------------------------------------------------

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type BrepVertexEntry = Mutable<BrepBuildInput['vertices'][number]>;
type BrepEdgeEntry = Mutable<BrepBuildInput['edges'][number]>;
type BrepCoedgeUse = BrepLoopInput['uses'][number];

export class DirectBrepEditor {
  readonly brep: Brep;
  readonly vertices: BrepVertexEntry[] = [];
  readonly edges: BrepEdgeEntry[] = [];
  readonly extraFacesByTargetFaceShell = new Map<string, BrepFaceInput[]>();
  readonly addedInnerLoopsByFaceId = new Map<string, BrepLoopInput[]>();
  private tag: string;
  private vSeq = 0;
  private eSeq = 0;
  private fSeq = 0;
  private gSeq = 0;
  readonly tol: number;

  constructor(brep: Brep, tol: number) {
    this.brep = brep;
    this.tol = tol;

    const usedIds = new Set<string>();
    for (const v of brep.vertices) usedIds.add(v.id);
    for (const e of brep.edges) usedIds.add(e.id);
    for (const l of brep.loops) usedIds.add(l.id);
    for (const f of brep.faces) usedIds.add(f.id);

    let pass = 0;
    let candidate = `cg${pass}`;
    while (
      usedIds.has(`${candidate}_v0`) ||
      usedIds.has(`${candidate}_e0`) ||
      usedIds.has(`${candidate}_f0`) ||
      brep.faces.some(f => f.id.startsWith(`${candidate}_`))
    ) {
      pass++;
      candidate = `cg${pass}`;
    }
    this.tag = candidate;

    for (const v of brep.vertices) {
      this.vertices.push({ id: v.id, point: v.point, tolerance: v.tolerance });
    }
    for (const e of brep.edges) {
      this.edges.push({
        id: e.id,
        curve: e.curve,
        vertices: e.vertices,
        tolerance: e.tolerance,
        ...(e.name ? { name: e.name } : {}),
      });
    }
  }

  addVertex(point: Point): string {
    const id = `${this.tag}_v${this.vSeq++}`;
    this.vertices.push({ id, point, tolerance: this.tol });
    return id;
  }

  addEdge(curve: Curve, v0: string, v1: string, name?: string): string {
    const id = `${this.tag}_e${this.eSeq++}`;
    this.edges.push({ id, curve, vertices: [v0, v1], tolerance: this.tol, ...(name ? { name } : {}) });
    return id;
  }

  nextFaceId(): string { return `${this.tag}_f${this.fSeq++}`; }
  nextGeomId(prefix: string): string { return `${this.tag}_${prefix}${this.gSeq++}`; }
  faceName(role: 'wall' | 'cap', cellIndex: number, edgeIndex?: number): string {
    return edgeIndex === undefined
      ? `cell-grid.${this.tag}.${role}#${cellIndex}`
      : `cell-grid.${this.tag}.${role}#${cellIndex}_${edgeIndex}`;
  }

  appendInnerLoop(faceId: string, uses: readonly BrepCoedgeUse[]): void {
    let arr = this.addedInnerLoopsByFaceId.get(faceId);
    if (!arr) {
      arr = [];
      this.addedInnerLoopsByFaceId.set(faceId, arr);
    }
    arr.push({ kind: 'inner', uses });
  }

  addFace(shellId: string, face: BrepFaceInput): void {
    let arr = this.extraFacesByTargetFaceShell.get(shellId);
    if (!arr) {
      arr = [];
      this.extraFacesByTargetFaceShell.set(shellId, arr);
    }
    arr.push(face);
  }

  build(): { brep: Brep; addedFaceCount: number } {
    const loopsById = new Map(this.brep.loops.map(l => [l.id, l]));
    const coedgesById = new Map(this.brep.coedges.map(c => [c.id, c]));
    const facesById = new Map(this.brep.faces.map(f => [f.id, f]));
    const shellsById = new Map(this.brep.shells.map(s => [s.id, s]));

    let addedFaceCount = 0;
    const bodies: BrepBuildInput['bodies'][number][] = this.brep.bodies.map(body => {
      const shells: BrepShellInput[] = body.shells.map(shellId => {
        const sh = shellsById.get(shellId)!;
        const faces: BrepFaceInput[] = [];
        for (const fid of sh.faces) {
          const origFace = facesById.get(fid)!;
          const origLoops: BrepLoopInput[] = origFace.loops.map(lid => {
            const lp = loopsById.get(lid)!;
            return {
              kind: lp.kind,
              uses: lp.coedges.map(cid => {
                const ce = coedgesById.get(cid)!;
                return { edge: ce.edge, sense: ce.sense, ...(ce.pcurve ? { pcurve: ce.pcurve } : {}) };
              }),
            };
          });
          const extraInner = this.addedInnerLoopsByFaceId.get(fid);
          if (extraInner && extraInner.length > 0) origLoops.push(...extraInner);
          faces.push({
            id: origFace.id,
            surface: origFace.surface,
            sense: origFace.sense,
            loops: origLoops,
            ...(origFace.name ? { name: origFace.name } : {}),
            ...(origFace.analytic ? { analytic: origFace.analytic } : {}),
          });
        }
        const added = this.extraFacesByTargetFaceShell.get(shellId);
        if (added && added.length > 0) {
          faces.push(...added);
          addedFaceCount += added.length;
        }
        return { id: sh.id, closed: sh.closed, faces };
      });
      return { id: body.id, kind: body.kind, shells };
    });

    const out = buildBrep({
      source: this.brep.source,
      vertices: this.vertices,
      edges: this.edges,
      bodies,
      tolerance: this.tol,
      ...(this.brep.lineage ? { lineage: this.brep.lineage } : {}),
    });
    return { brep: out, addedFaceCount };
  }
}

// ----------------------------------------------------------------------------------------------------
// Planar Cell Grid Builder (Direct Bilinear & Half-Cylinder/Cone Faces)
// ----------------------------------------------------------------------------------------------------

export interface PlanarFrame3D {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly n: Point;
}

export function resolvePlanarFaceFrame(
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'plane' }>,
): PlanarFrame3D {
  let xHint: Point | undefined;
  if (targetFace.surface.kind === 'surface') {
    const cps = targetFace.surface.controlPoints;
    if (cps.length >= 2 && cps[0].length >= 1) {
      xHint = sub(cps[1][0], cps[0][0]);
    }
  }
  return makePlanarFrameFromPlane(geom.o, geom.n, xHint);
}

function makePlanarFrameFromPlane(origin: Point, normal: Point, xHint?: Point): PlanarFrame3D {
  const n = unit(normal);
  let e1: Point;
  if (xHint && len(sub(xHint, scale(n, dot(xHint, n)))) > 1e-6) {
    e1 = unit(sub(xHint, scale(n, dot(xHint, n))));
  } else {
    const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    e1 = unit(cross(ref, n));
  }
  const e2 = unit(cross(n, e1));
  return { origin, e1, e2, n };
}

export function frame3DToPoint(f: PlanarFrame3D, x: number, y: number, z = 0): Point {
  return [
    f.origin[0] + x * f.e1[0] + y * f.e2[0] + z * f.n[0],
    f.origin[1] + x * f.e1[1] + y * f.e2[1] + z * f.n[1],
    f.origin[2] + x * f.e1[2] + y * f.e2[2] + z * f.n[2],
  ];
}

export function pointToFrame2D(f: PlanarFrame3D, p: Point): XY {
  const d = sub(p, f.origin);
  return [dot(d, f.e1), dot(d, f.e2)];
}

export function sampleFaceLoopSamples3D(
  brep: Brep,
  face: BrepFace,
  curveSteps: number,
  fixedSteps = false,
): { kind: 'outer' | 'inner'; items: { p3: Point; isSeam: boolean }[] }[] {
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));
  const faceByLoop = new Map<string, string>();
  for (const f of brep.faces) for (const l of f.loops) faceByLoop.set(l, f.id);
  const out: { kind: 'outer' | 'inner'; items: { p3: Point; isSeam: boolean }[] }[] = [];
  for (const lid of face.loops) {
    const lp = loopsById.get(lid);
    if (!lp) continue;
    const items: { p3: Point; isSeam: boolean }[] = [];
    for (const cid of lp.coedges) {
      const ce = coedgesById.get(cid);
      const ed = ce ? edgesById.get(ce.edge) : undefined;
      if (!ce || !ed) continue;
      const twinCe = ce.twin ? coedgesById.get(ce.twin) : undefined;
      const isSeam = twinCe ? faceByLoop.get(twinCe.loop) === face.id : false;
      const isLine = !fixedSteps && ed.curve.degree === 1 && ed.curve.controlPoints.length === 2;
      const count = isLine ? 1 : curveSteps;
      const [t0, t1] = curveDomain(ed.curve);
      const ev = curveEvaluator(ed.curve);
      for (let k = 0; k < count; k++) {
        const s = ce.sense === 'forward' ? k / count : 1 - k / count;
        items.push({ p3: ev(t0 + (t1 - t0) * s), isSeam });
      }
    }
    out.push({ kind: lp.kind, items });
  }
  return out;
}

export function sampleFaceLoopsInPlane(brep: Brep, face: BrepFace, frame: PlanarFrame3D): { outer: XY[]; holes: XY[][] } {
  let outer: XY[] = [];
  const holes: XY[][] = [];
  for (const lp of sampleFaceLoopSamples3D(brep, face, 24)) {
    const oriented = orientRing2D(lp.items.map(it => pointToFrame2D(frame, it.p3)), true);
    if (lp.kind === 'outer') outer = oriented;
    else if (oriented.length >= 3) holes.push(oriented);
  }
  return { outer, holes };
}

export function makeBoundaryRegionConstraints(
  boundary: CellGridBoundaryRegion | undefined,
  faceCenter: XY,
  defaultOuter: readonly XY[],
): { constraints: BoundaryLoopConstraint[]; curveRegions: CurveRegion2[]; centerHint: XY } {
  if (!boundary) return { constraints: [], curveRegions: [], centerHint: faceCenter };

  if (boundary.sketchCurveRings && boundary.sketchCurveRings.length > 0) {
    const outerSegs = boundary.sketchCurveRings[0];
    const holeSegs = boundary.sketchCurveRings.slice(1).filter(r => r.length > 0);
    const outerPoly = orientRing2D(sampleMixedLoop2D(outerSegs, 8), true);
    if (outerPoly.length < 3) {
      failCellGrid('CELL_GRID_BOUNDS', 'boundary sketch outer loop is degenerate');
    }
    const holePolys: XY[][] = [];
    for (const hr of holeSegs) {
      const hp = orientRing2D(sampleMixedLoop2D(hr, 8), true);
      if (hp.length >= 3) holePolys.push(hp);
    }
    const b = loopBounds2D(outerSegs);
    const cx = 0.5 * (b.minX + b.maxX);
    const cy = 0.5 * (b.minY + b.maxY);
    const curveReg: CurveRegion2 = { outer: outerSegs, holes: holeSegs };
    return { constraints: [{ outer: outerPoly, holes: holePolys }], curveRegions: [curveReg], centerHint: [cx, cy] };
  }

  if (boundary.sketchRings && boundary.sketchRings.length > 0) {
    const outer = orientRing2D(boundary.sketchRings[0], true);
    if (outer.length < 3) {
      failCellGrid('CELL_GRID_BOUNDS', 'boundary sketch outer loop is degenerate');
    }
    const holes: XY[][] = [];
    for (let i = 1; i < boundary.sketchRings.length; i++) {
      const h = orientRing2D(boundary.sketchRings[i], true);
      if (h.length >= 3) holes.push(h);
    }
    const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
    const cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;
    const curveReg = polygonConstraintToCurveRegion(outer, holes);
    return {
      constraints: [{ outer, holes }],
      curveRegions: curveReg ? [curveReg] : [],
      centerHint: [cx, cy],
    };
  }

  const hasExplicitSize = boundary.width !== undefined || boundary.height !== undefined;
  if (boundary.kind || hasExplicitSize) {
    const kind = boundary.kind ?? 'rectangle';
    const c: XY = boundary.center ? [boundary.center[0], boundary.center[1]] : faceCenter;
    let w = boundary.width;
    let h = boundary.height;
    if (w === undefined && h === undefined) {
      const xs = defaultOuter.map(p => p[0]);
      const ys = defaultOuter.map(p => p[1]);
      const fw = Math.max(...xs) - Math.min(...xs);
      const fh = Math.max(...ys) - Math.min(...ys);
      w = kind === 'circle' ? Math.min(fw, fh) : fw;
      h = kind === 'circle' ? w : fh;
    } else if (kind === 'circle' && w !== undefined && h === undefined) {
      h = w;
    } else if (kind === 'rectangle' && (w === undefined || h === undefined)) {
      failCellGrid('CELL_GRID_PARAMETER', 'explicit rectangle boundary requires both width and height');
    }
    if (!(w! > 0 && h! > 0)) {
      failCellGrid('CELL_GRID_PARAMETER', 'boundary width and height must be positive');
    }
    if (kind === 'circle') {
      const rx = w! * 0.5;
      const segs = 48;
      const ring: XY[] = [];
      for (let i = 0; i < segs; i++) {
        const a = (TWO_PI * i) / segs;
        ring.push([c[0] + rx * Math.cos(a), c[1] + rx * Math.sin(a)]);
      }
      const curveReg: CurveRegion2 = {
        outer: [
          { kind: 'arc', c: [c[0], c[1]], r: rx, t0: 0, sweep: Math.PI },
          { kind: 'arc', c: [c[0], c[1]], r: rx, t0: Math.PI, sweep: Math.PI },
        ],
        holes: [],
      };
      return { constraints: [{ outer: ring, holes: [] }], curveRegions: [curveReg], centerHint: c };
    }
    const hw = w! * 0.5;
    const hh = h! * 0.5;
    const ring: XY[] = [
      [c[0] - hw, c[1] - hh],
      [c[0] + hw, c[1] - hh],
      [c[0] + hw, c[1] + hh],
      [c[0] - hw, c[1] + hh],
    ];
    const curveReg = polygonConstraintToCurveRegion(ring, []);
    return {
      constraints: [{ outer: ring, holes: [] }],
      curveRegions: curveReg ? [curveReg] : [],
      centerHint: c,
    };
  }

  return { constraints: [], curveRegions: [], centerHint: faceCenter };
}

export interface ThroughExitPlanar {
  readonly backFace: BrepFace;
  readonly backOrigin: Point;
  readonly backNormal: Point;
  readonly avgThicknessMM: number;
}

export function findPlanarThroughExit(
  brep: Brep,
  hostFace: BrepFace,
  frame: PlanarFrame3D,
  cells: readonly PlacedCell2D[],
  scaleMM: number,
  taperRad: number,
): ThroughExitPlanar {
  // Collect candidate opposing planar faces in the same shell whose normal opposes hostFrame.n.
  const hostShell = brep.shells.find(s => s.faces.includes(hostFace.id));
  if (!hostShell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const planarBodies: {
    face: BrepFace;
    origin: Point;
    normal: Point;
    minD: number;
    checker: BoundaryChecker2D;
  }[] = [];

  for (const fid of hostShell.faces) {
    if (fid === hostFace.id) continue;
    const f = brep.faces.find(x => x.id === fid);
    if (!f) continue;
    const geom = readFaceGeometry(f, scaleMM);
    if (geom.kind !== 'plane') continue;
    const nDot = dot(geom.n, frame.n);
    if (!(nDot < -0.15)) continue;
    const { outer, holes } = sampleFaceLoopsInPlane(brep, f, frame);
    if (outer.length < 3) continue;
    // Distance along -frame.n at origin of face:
    const chk = buildBoundaryChecker2D([{ outer, holes }], BASE_SAFETY_INSET_MM, 0);
    // Estimate distance along -frame.n from host origin to geom.origin
    const tCenter = dot(sub(frame.origin, geom.o), geom.n) / dot(frame.n, geom.n);
    planarBodies.push({ face: f, origin: geom.o, normal: geom.n, minD: tCenter, checker: chk });
  }

  // Filter faces that enclose ALL cells when projected along -frame.n!
  const candidates: typeof planarBodies = [];
  for (const cand of planarBodies) {
    const den = dot(frame.n, cand.normal);
    let ok = true;
    let maxT = -Infinity;
    let minT = Infinity;
    for (const cell of cells) {
      if (!cellFitsChecker(cand.checker, cell, BASE_SAFETY_INSET_MM)) { ok = false; break; }
      const pts: readonly XY[] = (cell.baseSegs && cell.baseSegs.length > 0)
        ? sampleMixedLoop2D(cell.baseSegs, 6)
        : cell.basePoly.length > 0
          ? cell.basePoly
          : [cell.center];
      for (const p of pts) {
        const pw = frame3DToPoint(frame, p[0], p[1], 0);
        const t = dot(sub(pw, cand.origin), cand.normal) / den;
        if (!(t > 0.01)) { ok = false; break; }
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
      }
      if (!ok) break;
    }
    if (!ok) continue;
    // Also verify no OTHER planar/curved face sits STRICTLY in front of cand between z=0 and z=-minT at sample center!
    candidates.push({ ...cand, minD: 0.5 * (minT + maxT) });
  }

  if (candidates.length === 0) {
    failCellGrid(
      'CELL_GRID_GEOMETRY',
      'through cut requires an unbroken opposing back face enclosing all cells behind the target face',
    );
  }
  candidates.sort((a, b) => a.minD - b.minD);
  const chosen = candidates[0];

  // Check draft doesn't collapse exit face ring across full thickness.
  if (taperRad > 0) {
    const den = dot(frame.n, chosen.normal);
    for (const cell of cells) {
      const pw = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
      const t = dot(sub(pw, chosen.origin), chosen.normal) / den;
      const exitInset = t * Math.tan(taperRad);
      if (cell.baseSegs && cell.baseSegs.length > 0) {
        if (!offsetMixedLoopInward1to1(cell.baseSegs, exitInset, MIN_CORE_RADIUS_MM)) {
          failCellGrid(
            'CELL_GRID_PARAMETER',
            `draft angle at through-wall thickness (${t.toFixed(2)} mm) collapses cell perforation before exit`,
          );
        }
      } else if (cell.baseRadius - exitInset < MIN_CORE_RADIUS_MM) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `draft angle at through-wall thickness (${t.toFixed(2)} mm) collapses cell perforation before exit`,
        );
      }
    }
  }

  // Also check if an intermediate obstacle face blocks any cell center ray between 0 and chosen distance.
  const denChosen = dot(frame.n, chosen.normal);
  for (const cand of planarBodies) {
    if (cand.face === chosen.face) continue;
    const denOther = dot(frame.n, cand.normal);
    for (let i = 0; i < cells.length; i += Math.max(1, Math.floor(cells.length / 16))) {
      const cell = cells[i];
      if (!cand.checker.containsCircle(cell.center[0], cell.center[1], 0, -1)) continue;
      const pw = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
      const tOther = dot(sub(pw, cand.origin), cand.normal) / denOther;
      const tCh = dot(sub(pw, chosen.origin), chosen.normal) / denChosen;
      if (tOther > 0.01 && tOther < tCh - 1e-4) {
        failCellGrid('CELL_GRID_GEOMETRY', 'through cut encounters an interior cavity or step before the exit face');
      }
    }
  }

  return {
    backFace: chosen.face,
    backOrigin: chosen.origin,
    backNormal: chosen.normal,
    avgThicknessMM: chosen.minD,
  };
}

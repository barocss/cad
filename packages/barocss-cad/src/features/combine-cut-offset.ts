// Analytic Combine Cut Clearance Offset (#3867).
// Offsets a tool body's faces along their outward normals (positive = outward clearance,
// negative = inward press-fit) without mutating the original tool body, optionally
// rounding sharp edges shared between offset faces with exact analytic fillets.
import { finishBrepEdges } from '../blend/edge-finish.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry, type NonManifoldMode } from '../brep/analytic-boolean.js';
import {
  BrepError,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepEdge,
  type BrepFace,
} from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { assignBrepEdgeNames } from '../brep/edge-names.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { kernelDiagnosticOf, type KernelDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled } from '../core/vec3.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';
import {
  buildFaceVertexAdjacency,
  projectCurveAlongConeToPlane as projectCurveAlongConeToPlaneShared,
  projectCurveAlongCylinderToPlane as projectCurveAlongCylinderToPlaneShared,
  rebuildAnalyticEditedFacesAndCoedges,
  solveAnalyticPlanarVertex,
  solveAnalyticPlaneConeVertex,
  solveAnalyticPlaneCylinderVertex,
  type FaceEditFailFn,
} from './analytic-face-edit-solvers.js';
import { bodyScaleMM, readConeGeometry } from './transform-face.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export type CombineCutOffsetFaces = 'all' | 'selected';
export type CombineCutOffsetEdges = 'sharp' | 'round';

export interface CombineCutClearanceOptions {
  /** Signed normal offset in mm: > 0 expands tool outward (clearance), < 0 shrinks tool inward (press-fit). */
  readonly offset?: number;
  /** Which faces of each tool body to offset. Default: `'all'`. */
  readonly offsetFaces?: CombineCutOffsetFaces;
  /** Face names (exact or base name before `#`) to offset when `offsetFaces === 'selected'`. */
  readonly facesToOffset?: readonly string[];
  /** Edge treatment between two offset faces: `'sharp'` (default) or `'round'`. */
  readonly offsetEdges?: CombineCutOffsetEdges;
  /** Fillet radius in mm when `offsetEdges === 'round'`. Default: `Math.abs(offset)`. */
  readonly roundRadius?: number;
}

export interface OffsetToolBodyResult {
  readonly brep: Brep;
  readonly modified: boolean;
  readonly offsetFaceNames: readonly string[];
  readonly roundedEdgeNames: readonly string[];
}

export type CombineOffsetRefusalCode =
  | 'COMBINE_OFFSET_INVALID_INPUT'
  | 'COMBINE_OFFSET_UNSUPPORTED'
  | 'COMBINE_OFFSET_TOOL_COLLAPSED'
  | 'COMBINE_OFFSET_ROUND_FAILED';

type PlaneEq = { readonly o: Point; readonly n: Point; readonly selected: boolean };
type CylEq = {
  readonly c: Point;
  readonly a: Point;
  readonly r: number;
  readonly origR: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};
type ConeEq = {
  readonly apex: Point;
  readonly origApex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};

const SMOOTH_NORMAL_DOT = 1 - 1e-4;

function refuse(
  brepCode: 'INPUT' | 'GEOMETRY',
  category: 'PARAMETER' | 'CAPABILITY' | 'GEOMETRY',
  diagnosticCode: CombineOffsetRefusalCode,
  detail: string,
  extra?: Partial<KernelDiagnostic>,
): never {
  throw new BrepError(brepCode, `${category}: [${diagnosticCode}] ${detail}`, undefined, undefined, {
    diagnosticCode,
    ...extra,
  });
}

const failCollapsed: FaceEditFailFn = (_kind, detail) =>
  refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', detail);

function sameCylinderSupport(a: Pick<CylEq, 'c' | 'a' | 'r' | 'out'>, b: Pick<CylEq, 'c' | 'a' | 'r' | 'out'>, tol: number): boolean {
  return (
    a.out === b.out
    && len(cross(a.a, b.a)) < 1e-9
    && Math.abs(a.r - b.r) <= 10 * tol
    && len(cross(sub(a.c, b.c), b.a)) <= 10 * tol
  );
}

function dedupeCylinders(list: readonly CylEq[], tol: number): CylEq[] {
  const out: CylEq[] = [];
  for (const cy of list) {
    const dup = out.some(q => sameCylinderSupport(q, cy, tol));
    if (!dup) out.push(cy);
  }
  return out;
}

function sameConeSupport(
  a: Pick<ConeEq, 'apex' | 'a' | 'slope' | 'out'>,
  b: Pick<ConeEq, 'apex' | 'a' | 'slope' | 'out'>,
  tol: number,
): boolean {
  return (
    a.out === b.out
    && len(cross(a.a, b.a)) < 1e-9
    && dot(a.a, b.a) > 0
    && Math.abs(a.slope - b.slope) < 1e-7
    && dist(a.apex, b.apex) <= 10 * tol
  );
}

function dedupeCones(list: readonly ConeEq[], tol: number): ConeEq[] {
  const out: ConeEq[] = [];
  for (const cn of list) {
    const dup = out.some(q => sameConeSupport(q, cn, tol));
    if (!dup) out.push(cn);
  }
  return out;
}

function solvePlanarVertex(planes: readonly PlaneEq[], tol: number, vertexId: string, refPoint: Point): Point {
  return solveAnalyticPlanarVertex(planes, tol, vertexId, refPoint, failCollapsed, false);
}

function solveMixedPlaneCylinderVertex(
  planes: readonly PlaneEq[],
  cyl: CylEq,
  origPoint: Point,
  tol: number,
  scaleMM: number,
  vertexId: string,
): Point {
  return solveAnalyticPlaneCylinderVertex(planes, cyl, origPoint, tol, vertexId, failCollapsed, scaleMM);
}

function solveMixedPlaneConeVertex(
  planes: readonly PlaneEq[],
  cone: ConeEq,
  origPoint: Point,
  tol: number,
  vertexId: string,
): Point {
  return solveAnalyticPlaneConeVertex(planes, cone, origPoint, tol, vertexId, failCollapsed, false);
}

function projectCurveAlongCylinderToPlane(curve: Curve, cyl: CylEq, plane: PlaneEq): Curve {
  return projectCurveAlongCylinderToPlaneShared(curve, cyl, plane, failCollapsed);
}

function projectCurveAlongConeToPlane(curve: Curve, cone: ConeEq, plane: PlaneEq, tol: number): Curve {
  return projectCurveAlongConeToPlaneShared(curve, cone, plane, tol, failCollapsed);
}

function faceOutwardNormalAt(
  face: BrepFace,
  geo: FaceGeometry,
  cone: ConeEq | undefined,
  pt: Point,
): Point | null {
  if (geo.kind === 'plane') return geo.n;
  if (geo.kind === 'cylinder') {
    const d = sub(pt, geo.c);
    const rad = subScaled(d, geo.a, dot(d, geo.a));
    const rLen = len(rad);
    return rLen > 1e-12 ? scale(rad, geo.out / rLen) : null;
  }
  if (cone) {
    const d = sub(pt, cone.apex);
    const rad = subScaled(d, cone.a, dot(d, cone.a));
    const rLen = len(rad);
    if (rLen <= 1e-12) return null;
    const radDir = scale(rad, 1 / rLen);
    return unit(scale(subScaled(scale(radDir, Math.cos(cone.halfAngle)), cone.a, Math.sin(cone.halfAngle)), cone.out));
  }
  return null;
}

/** Validate Combine Cut clearance options upfront before geometry evaluation. */
export function validateCombineCutClearanceOptions(options: CombineCutClearanceOptions): {
  readonly offset: number;
  readonly offsetFaces: CombineCutOffsetFaces;
  readonly facesToOffset: readonly string[];
  readonly offsetEdges: CombineCutOffsetEdges;
  readonly roundRadius: number | undefined;
} {
  const offset = options.offset ?? 0;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > CadNumericPolicy.coordinateAbs) {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offset must be a finite number within the modeling range.');
  }
  const offsetFaces = options.offsetFaces ?? 'all';
  if (offsetFaces !== 'all' && offsetFaces !== 'selected') {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offsetFaces must be "all" or "selected".');
  }
  let facesToOffset: readonly string[] = [];
  if (options.facesToOffset !== undefined) {
    if (!Array.isArray(options.facesToOffset) || !options.facesToOffset.every(s => typeof s === 'string' && s.trim().length > 0)) {
      refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut facesToOffset must be an array of non-empty face names.');
    }
    facesToOffset = options.facesToOffset;
  }
  const offsetEdges = options.offsetEdges ?? 'sharp';
  if (offsetEdges !== 'sharp' && offsetEdges !== 'round') {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offsetEdges must be "sharp" or "round".');
  }
  let roundRadius: number | undefined;
  if (options.roundRadius !== undefined) {
    if (
      typeof options.roundRadius !== 'number'
      || !Number.isFinite(options.roundRadius)
      || !(options.roundRadius > 0)
      || options.roundRadius > CadNumericPolicy.coordinateAbs
    ) {
      refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut roundRadius must be a finite positive number within the modeling range.');
    }
    roundRadius = options.roundRadius;
  }
  return { offset, offsetFaces, facesToOffset, offsetEdges, roundRadius };
}

/**
 * Analytically offsets a closed solid tool body for a Combine Cut operation without mutating
 * the input B-Rep. Positive `offset` expands selected faces outward (clearance); negative
 * `offset` shrinks them inward (press-fit). When `offsetEdges === 'round'`, sharp edges
 * shared by two offset faces are analytically filleted with `roundRadius ?? Math.abs(offset)`.
 */
export function offsetToolBodyForCut(
  tool: Brep,
  options: CombineCutClearanceOptions,
  id = 'combine-cut-offset',
): OffsetToolBodyResult {
  const validated = validateCombineCutClearanceOptions(options);
  const { offset, offsetFaces, facesToOffset, offsetEdges } = validated;

  if (offset === 0) {
    return { brep: tool, modified: false, offsetFaceNames: [], roundedEdgeNames: [] };
  }

  if (tool.bodies.length !== 1 || tool.bodies[0].kind !== 'solid' || tool.shells.length !== 1 || !tool.shells[0].closed) {
    refuse('GEOMETRY', 'CAPABILITY', 'COMBINE_OFFSET_UNSUPPORTED', 'Combine Cut clearance offset requires a closed single-shell solid tool body.');
  }

  const inputScaleMM = bodyScaleMM(tool);
  const inputTol = linearToleranceMM(inputScaleMM);

  // Classify every face's analytic geometry up front.
  const origGeo = new Map<string, FaceGeometry>();
  const origCone = new Map<string, Omit<ConeEq, 'selected' | 'origApex'>>();
  for (const f of tool.faces) {
    const g = faceGeometry(f, inputScaleMM);
    origGeo.set(f.id, g);
    if (g.kind !== 'plane' && g.kind !== 'cylinder') {
      const cone = readConeGeometry(f, inputScaleMM);
      if (cone) origCone.set(f.id, cone);
    }
  }

  // Resolve target faces on this tool body.
  const selectedIds = new Set<string>();
  if (offsetFaces === 'all') {
    for (const f of tool.faces) selectedIds.add(f.id);
  } else {
    const wanted = new Set(facesToOffset);
    for (const f of tool.faces) {
      const fullName = f.name ?? '';
      const baseName = fullName.split('#')[0];
      if ((fullName && wanted.has(fullName)) || (baseName && wanted.has(baseName))) {
        selectedIds.add(f.id);
      }
    }
    // Expand coaxial cylindrical and conical half-face twins so selecting one patch of a full
    // cylinder or cone cleanly offsets the complete revolved carrier without introducing a seam step.
    for (const f of tool.faces) {
      if (!selectedIds.has(f.id)) continue;
      const g = origGeo.get(f.id);
      if (g?.kind === 'cylinder') {
        for (const other of tool.faces) {
          if (selectedIds.has(other.id)) continue;
          const og = origGeo.get(other.id);
          if (og?.kind === 'cylinder' && sameCylinderSupport(g, og, inputTol)) {
            selectedIds.add(other.id);
          }
        }
        continue;
      }
      const cn = origCone.get(f.id);
      if (cn) {
        for (const other of tool.faces) {
          if (selectedIds.has(other.id)) continue;
          const ocn = origCone.get(other.id);
          if (ocn && sameConeSupport(cn, ocn, inputTol)) {
            selectedIds.add(other.id);
          }
        }
      }
    }
  }

  // Requirement #2: if offsetFaces === 'selected' and no faces on this tool match, cut with unmodified tool.
  if (selectedIds.size === 0) {
    return { brep: tool, modified: false, offsetFaceNames: [], roundedEdgeNames: [] };
  }

  // Validate supported analytic surface kinds and compute shifted analytic equations.
  const updatedPlane = new Map<string, PlaneEq>();
  const updatedCyl = new Map<string, CylEq>();
  const updatedCone = new Map<string, ConeEq>();

  for (const f of tool.faces) {
    const g = origGeo.get(f.id)!;
    const selected = selectedIds.has(f.id);
    if (g.kind === 'plane') {
      const o = selected ? addScaled(g.o, g.n, offset) : g.o;
      updatedPlane.set(f.id, { o, n: g.n, selected });
    } else if (g.kind === 'cylinder') {
      const nextR = selected ? g.r + g.out * offset : g.r;
      if (!(nextR > Math.max(1e-6, 10 * inputTol))) {
        const dirLabel = offset < 0 ? 'negative' : 'positive';
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_TOOL_COLLAPSED',
          `${dirLabel} offset (${offset} mm) collapsed cylindrical face ${f.name ?? f.id} (radius ${g.r} mm -> ${nextR} mm)`,
        );
      }
      updatedCyl.set(f.id, { c: g.c, a: g.a, r: nextR, origR: g.r, out: g.out, selected });
    } else if (origCone.has(f.id)) {
      const cn = origCone.get(f.id)!;
      const sinHalf = Math.sin(cn.halfAngle);
      const apexShift = selected ? scale(cn.a, (-cn.out * offset) / sinHalf) : ([0, 0, 0] as Point);
      const nextApex = add(cn.apex, apexShift);
      updatedCone.set(f.id, { ...cn, apex: nextApex, origApex: cn.apex, selected });
    } else if (selected) {
      refuse(
        'GEOMETRY',
        'CAPABILITY',
        'COMBINE_OFFSET_UNSUPPORTED',
        `face ${f.name ?? f.id} has unsupported geometry kind "${g.kind}" for Combine Cut clearance offset`,
      );
    }
  }

  let origVolume = 0;
  try {
    origVolume = brepMassProperties(tool, 1).volume;
  } catch {
    origVolume = 0;
  }

  const loopById = indexById(tool.loops);
  const coedgeById = indexById(tool.coedges);
  const edgeById = indexById(tool.edges);
  const vertexById = indexById(tool.vertices);
  const { edgeFaces, vertexFaces } = buildFaceVertexAdjacency(tool, loopById, coedgeById, edgeById);

  const coordScaleMM = Math.max(inputScaleMM, inputScaleMM + Math.abs(offset));
  const tol = linearToleranceMM(coordScaleMM);

  // Solve updated vertex positions.
  const newVertexPoint = new Map<string, Point>();
  const vertexMoved = new Set<string>();
  for (const v of tool.vertices) {
    const incFaces = [...(vertexFaces.get(v.id) ?? [])];
    const anyMoved = incFaces.some(f => selectedIds.has(f.id));
    if (!anyMoved) {
      newVertexPoint.set(v.id, v.point);
      continue;
    }
    vertexMoved.add(v.id);

    const planes: PlaneEq[] = [];
    const cyls: CylEq[] = [];
    const cones: ConeEq[] = [];
    for (const f of incFaces) {
      const g = origGeo.get(f.id)!;
      if (g.kind === 'plane') planes.push(updatedPlane.get(f.id)!);
      else if (g.kind === 'cylinder') cyls.push(updatedCyl.get(f.id)!);
      else if (updatedCone.has(f.id)) cones.push(updatedCone.get(f.id)!);
      else {
        refuse(
          'GEOMETRY',
          'CAPABILITY',
          'COMBINE_OFFSET_UNSUPPORTED',
          `adjacent face ${f.name ?? f.id} (${g.kind}) cannot be re-intersected during Combine Cut offset`,
        );
      }
    }

    const uniqCyls = dedupeCylinders(cyls, tol);
    const uniqCones = dedupeCones(cones, tol);
    if (uniqCyls.length === 0 && uniqCones.length === 0) {
      newVertexPoint.set(v.id, solvePlanarVertex(planes, tol, v.id, v.point));
    } else if (uniqCyls.length === 1 && uniqCones.length === 0) {
      newVertexPoint.set(v.id, solveMixedPlaneCylinderVertex(planes, uniqCyls[0], v.point, tol, coordScaleMM, v.id));
    } else if (uniqCyls.length === 0 && uniqCones.length === 1) {
      newVertexPoint.set(v.id, solveMixedPlaneConeVertex(planes, uniqCones[0], v.point, tol, v.id));
    } else {
      refuse(
        'GEOMETRY',
        'CAPABILITY',
        'COMBINE_OFFSET_UNSUPPORTED',
        `re-intersecting multiple distinct curved surfaces at vertex ${v.id} is not supported`,
      );
    }
  }

  // Update edges and reject collapsed or direction-inverted edges.
  const newEdges: BrepEdge[] = [];
  const newEdgeMap = new Map<string, BrepEdge>();
  const changedEdgeIds = new Set<string>();

  for (const e of tool.edges) {
    const oldP0 = vertexById.get(e.vertices[0])!.point;
    const oldP1 = vertexById.get(e.vertices[1])!.point;
    const p0 = newVertexPoint.get(e.vertices[0]) ?? oldP0;
    const p1 = newVertexPoint.get(e.vertices[1]) ?? oldP1;
    const vChanged = vertexMoved.has(e.vertices[0]) || vertexMoved.has(e.vertices[1]);
    const inc = edgeFaces.get(e.id) ?? [];
    const anyFaceMoved = inc.some(f => selectedIds.has(f.id));

    if (!vChanged && !anyFaceMoved) {
      newEdges.push(e);
      newEdgeMap.set(e.id, e);
      continue;
    }

    changedEdgeIds.add(e.id);
    const straight = e.curve.degree === 1 && e.curve.controlPoints.length === 2;
    if (straight) {
      const oldDir = sub(oldP1, oldP0);
      const newDir = sub(p1, p0);
      const newLength = len(newDir);
      if (!(newLength > Math.max(1e-6, 10 * tol, e.tolerance))) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `edge ${e.name ?? e.id} collapsed to zero length after offset`);
      }
      if (len(oldDir) > 1e-12 && dot(newDir, oldDir) <= 0) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `edge ${e.name ?? e.id} inverted direction after offset`);
      }
      const updated: BrepEdge = { ...e, curve: lineCurve(e.curve.id, p0, p1) };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    const planeFace = inc.find(f => origGeo.get(f.id)?.kind === 'plane');
    const cylFace = inc.find(f => origGeo.get(f.id)?.kind === 'cylinder');
    const coneFace = inc.find(f => updatedCone.has(f.id));
    if (planeFace && cylFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cy = updatedCyl.get(cylFace.id)!;
      const projCurve = projectCurveAlongCylinderToPlane(e.curve, cy, pe);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (dist(evaluateCurve(projCurve, t0), p0) > epTol || dist(evaluateCurve(projCurve, t1), p1) > epTol) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `curved edge ${e.name ?? e.id} detached from endpoints after offset`);
      }
      const updated: BrepEdge = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    if (planeFace && coneFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cn = updatedCone.get(coneFace.id)!;
      const projCurve = projectCurveAlongConeToPlane(e.curve, cn, pe, tol);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (dist(evaluateCurve(projCurve, t0), p0) > epTol || dist(evaluateCurve(projCurve, t1), p1) > epTol) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `curved edge ${e.name ?? e.id} detached from cone endpoints after offset`);
      }
      const updated: BrepEdge = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    refuse('GEOMETRY', 'CAPABILITY', 'COMBINE_OFFSET_UNSUPPORTED', `curved edge ${e.name ?? e.id} cannot be re-intersected for Combine Cut offset`);
  }

  const newVertices = tool.vertices.map(v => ({
    ...v,
    point: newVertexPoint.get(v.id) ?? v.point,
  }));

  // Update face surfaces, analytic descriptors, and coedge pcurves.
  const { newFaces, newCoedges } = rebuildAnalyticEditedFacesAndCoedges({
    brep: tool,
    selectedIds,
    changedEdgeIds,
    loopById,
    coedgeById,
    newEdgeMap,
    faceGeo: origGeo,
    updatedPlane,
    updatedCyl,
    updatedCone,
    tol,
    curvedSteps: 16,
    checkSelfAndHoleContainment: true,
    requireAxialCylSpan: true,
    requireAxialConeSpan: true,
    onCollapse: detail => refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `${detail} after offset`),
  });

  const rebuiltRaw: Brep = {
    ...tool,
    faces: newFaces,
    coedges: newCoedges,
    edges: newEdges,
    vertices: newVertices,
  };
  let resultBrep = rebuiltRaw.edges.some(e => !e.name) ? assignBrepEdgeNames(rebuiltRaw) : rebuiltRaw;

  const check = checkBrep(resultBrep, { strict: true });
  if (!check.valid) {
    refuse(
      'GEOMETRY',
      'GEOMETRY',
      'COMBINE_OFFSET_TOOL_COLLAPSED',
      `offset tool body failed strict B-Rep validation: ${check.issues[0] ?? 'unknown issue'}`,
    );
  }

  let newVolume = 0;
  try {
    newVolume = brepMassProperties(resultBrep, 1).volume;
  } catch {
    newVolume = 0;
  }
  if (!(newVolume > 1e-12)) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'offset tool body collapsed to zero or negative volume');
  }
  if (origVolume > 1e-12) {
    const volTol = Math.max(1e-9, origVolume * 1e-9);
    if (offset < 0 && !(newVolume < origVolume - volTol)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'negative offset did not shrink tool body cleanly (possible inversion)');
    }
    if (offset > 0 && !(newVolume > origVolume + volTol)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'positive offset did not expand tool body cleanly');
    }
  }

  const offsetFaceNames = resultBrep.faces
    .filter(f => selectedIds.has(f.id))
    .map(f => f.name ?? f.id);

  let roundedEdgeNames: string[] = [];
  if (offsetEdges === 'round') {
    const radius = validated.roundRadius ?? Math.abs(offset);
    const postScale = bodyScaleMM(resultBrep);
    const postGeo = new Map<string, FaceGeometry>(resultBrep.faces.map(f => [f.id, faceGeometry(f, postScale)]));
    const postLoopById = indexById(resultBrep.loops);
    const postCoedgeById = indexById(resultBrep.coedges);
    const postEdgeFaces = new Map<string, BrepFace[]>();
    for (const f of resultBrep.faces) {
      for (const lid of f.loops) {
        for (const cid of postLoopById.get(lid)!.coedges) {
          const eid = postCoedgeById.get(cid)!.edge;
          let arr = postEdgeFaces.get(eid);
          if (!arr) { arr = []; postEdgeFaces.set(eid, arr); }
          if (!arr.includes(f)) arr.push(f);
        }
      }
    }

    const candidates: string[] = [];
    for (const e of resultBrep.edges) {
      const inc = postEdgeFaces.get(e.id) ?? [];
      if (inc.length !== 2) continue;
      if (!selectedIds.has(inc[0].id) || !selectedIds.has(inc[1].id)) continue;
      const [t0, t1] = curveDomain(e.curve);
      const mid = evaluateCurve(e.curve, 0.5 * (t0 + t1));
      const nA = faceOutwardNormalAt(inc[0], postGeo.get(inc[0].id)!, updatedCone.get(inc[0].id), mid);
      const nB = faceOutwardNormalAt(inc[1], postGeo.get(inc[1].id)!, updatedCone.get(inc[1].id), mid);
      if (nA && nB && dot(nA, nB) > SMOOTH_NORMAL_DOT) continue; // skip tangent/seam edges
      if (e.name) candidates.push(e.name);
    }

    if (candidates.length > 0) {
      try {
        resultBrep = finishBrepEdges(resultBrep, candidates, radius, 'fillet', `${id}_round`);
      } catch (cause) {
        const innerDiag = kernelDiagnosticOf(cause);
        const detail = cause instanceof Error ? cause.message.replace(/^B-rep:\s*/, '') : String(cause);
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_ROUND_FAILED',
          `failed to round offset edges (radius ${radius} mm): ${detail}`,
          innerDiag ? { recoveryHint: innerDiag.recoveryHint } : undefined,
        );
      }
      const roundCheck = checkBrep(resultBrep, { strict: true });
      if (!roundCheck.valid) {
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_ROUND_FAILED',
          `rounded offset tool failed strict B-Rep validation: ${roundCheck.issues[0] ?? 'unknown issue'}`,
        );
      }
      roundedEdgeNames = candidates;
    }
  }

  return {
    brep: attachOperationLineage(resultBrep, [tool], id, 'combine-cut-offset'),
    modified: true,
    offsetFaceNames,
    roundedEdgeNames,
  };
}

/**
 * Direct B-Rep Combine Cut with optional signed clearance offset (`offset > 0` for clearance,
 * `offset < 0` for press-fit), per-face selection (`offsetFaces: 'selected'`), and automatic
 * rounding of edges shared between offset faces (`offsetEdges: 'round'`).
 * Never mutates `target` or any tool body in `tools`.
 */
export function booleanCutWithClearance(
  target: Brep,
  tools: Brep | readonly Brep[],
  options: CombineCutClearanceOptions & {
    readonly id?: string;
    readonly nonManifold?: NonManifoldMode;
  } = {},
): Brep {
  validateCombineCutClearanceOptions(options);
  const toolList = Array.isArray(tools) ? tools : [tools];
  const baseId = options.id ?? 'combine-cut';
  let current = target;
  for (let i = 0; i < toolList.length; i++) {
    const tool = toolList[i];
    const stepId = toolList.length === 1 ? baseId : `${baseId}_${i}`;
    const prepared = offsetToolBodyForCut(tool, options, `${stepId}_offset`);
    current = booleanAnalytic(current, prepared.brep, 'difference', {
      id: stepId,
      ...(options.nonManifold !== undefined ? { nonManifold: options.nonManifold } : {}),
    });
  }
  return current;
}

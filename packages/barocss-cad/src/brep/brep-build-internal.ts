// B-rep builder, tolerance growth helpers, and merge helper.
import { CadNumericPolicy } from '../numeric-policy.js';
import { bilinearSurface } from '../core/math.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { mergeLineageTables, type BrepLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord, ToleranceLedger } from '../exact-proof/certified-predicates.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import {
  BrepError,
  brepEdgeMaps,
  coedgeEndVertex,
  coedgeStartVertex,
  isForward,
  isLineCurve,
  isNurbsFace,
  orientSense,
  setPreindexedBrepTopology,
  type Brep,
  type BrepBody,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepErrorReason,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-types-internal.js';
import { appendToMapArray, indexById } from '../core/kernel-ssot-utils.js';

// ---- Builder ---------------------------------------------------------------------------------
// Adapters describe faces as loops of directed edge uses; the builder assigns ids, links next/prev,
// pairs twins by edge and fills tolerances.

export interface BrepLoopInput { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly edgeIndex?: number; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] }
export interface BrepFaceInput { readonly color?: string; readonly id: string; readonly surface: Surface | FacetPatch; readonly sense: 'forward' | 'reversed'; readonly loops: readonly BrepLoopInput[]; readonly name?: string; readonly analytic?: AnalyticSurfaceDescriptor }
export interface BrepShellInput { readonly id: string; readonly faces: readonly BrepFaceInput[]; readonly closed: boolean }
export interface BrepBuildInput {
  readonly source: Brep['source'];
  /** (`tolerance` on a vertex or an edge: its own, for one that is tolerant — a fitted offset's, D110; else the B-rep's.) */
  readonly vertices: readonly { readonly id: string; readonly point: Point; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly edges: readonly { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly name?: string; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly bodies: readonly { readonly id: string; readonly color?: string; readonly kind: 'solid' | 'sheet' | 'general'; readonly shells: readonly BrepShellInput[] }[];
  /** Entity tolerance; defaults to CadNumericPolicy.linearTolerance at the geometry's scale. */
  readonly tolerance?: number;
  readonly lineage?: BrepLineageTable;
  readonly toleranceLedger?: readonly ToleranceGrowthRecord[];
  /** Optional internal pre-indexed `[v0_0, v1_0, v0_1, v1_1, ...]` vertex indices for `edges` (#5148). */
  readonly edgeVertexIndices?: Int32Array;
  /** True when caller minted sequential unique vertex/edge/face IDs and supplied `edgeIndex` on every loop use (#5148). */
  readonly uniqueIdsCertified?: boolean;
  /** True when caller already allocated normalized `BrepVertex[]` and `BrepEdge[]` records with `tolerance` (#5148). */
  readonly entitiesPreNormalized?: boolean;
}

export function buildBrep(input: BrepBuildInput): Brep {
  let scale = 0;
  let hasNonFiniteOrOutOfRangeVert = false;
  const maxAbs = CadNumericPolicy.geometryCoordinateAbs;
  for (let vi = 0; vi < input.vertices.length; vi++) {
    const pt = input.vertices[vi].point;
    if (
      !Array.isArray(pt) ||
      pt.length !== 3 ||
      !(Math.abs(pt[0]) <= maxAbs && Math.abs(pt[1]) <= maxAbs && Math.abs(pt[2]) <= maxAbs)
    ) {
      hasNonFiniteOrOutOfRangeVert = true;
      continue;
    }
    if (Math.abs(pt[0]) > scale) scale = Math.abs(pt[0]);
    if (Math.abs(pt[1]) > scale) scale = Math.abs(pt[1]);
    if (Math.abs(pt[2]) > scale) scale = Math.abs(pt[2]);
  }
  // (A facet body has few vertices: its patches' extent counts too.)
  for (const b of input.bodies) for (const s of b.shells) for (const f of s.faces) if (f.surface.kind === 'facets') for (const x of f.surface.bounds) scale = Math.max(scale, Math.abs(x));
  const tol = input.tolerance ?? Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * scale);

  const nEdges = input.edges.length, nVerts = input.vertices.length;
  const preV = input.edgeVertexIndices;
  const useCertifiedPreindex = Boolean(input.uniqueIdsCertified && preV && preV.length === nEdges * 2);
  let edgeIdxById: Map<string, number> | null = null;
  let uniqueIdsOk = true;
  const eV0Idx = new Int32Array(nEdges);
  const eV1Idx = new Int32Array(nEdges);
  if (useCertifiedPreindex) {
    for (let ei = 0; ei < nEdges; ei++) {
      const v0 = preV![ei * 2], v1 = preV![ei * 2 + 1];
      eV0Idx[ei] = v0;
      eV1Idx[ei] = v1;
      if (v0 < 0 || v0 >= nVerts || v1 < 0 || v1 >= nVerts) uniqueIdsOk = false;
    }
  } else {
    edgeIdxById = new Map<string, number>();
    for (let ei = 0; ei < nEdges; ei++) {
      const id = input.edges[ei].id;
      if (edgeIdxById.has(id)) uniqueIdsOk = false;
      edgeIdxById.set(id, ei);
    }
    const vertIdxById = new Map<string, number>();
    for (let vi = 0; vi < nVerts; vi++) {
      const id = input.vertices[vi].id;
      if (vertIdxById.has(id)) uniqueIdsOk = false;
      vertIdxById.set(id, vi);
    }
    for (let ei = 0; ei < nEdges; ei++) {
      const ev = input.edges[ei].vertices;
      const v0 = vertIdxById.get(ev[0]), v1 = vertIdxById.get(ev[1]);
      if (v0 === undefined || v1 === undefined) {
        eV0Idx[ei] = v0 ?? -1;
        eV1Idx[ei] = v1 ?? -1;
        uniqueIdsOk = false;
      } else {
        eV0Idx[ei] = v0;
        eV1Idx[ei] = v1;
      }
    }
  }

  let totalFaces = 0, totalLoops = 0, totalCoedges = 0;
  for (let bi = 0; bi < input.bodies.length; bi++) {
    const b = input.bodies[bi];
    for (let si = 0; si < b.shells.length; si++) {
      const s = b.shells[si];
      totalFaces += s.faces.length;
      for (let fi = 0; fi < s.faces.length; fi++) {
        const f = s.faces[fi];
        totalLoops += f.loops.length;
        for (let li = 0; li < f.loops.length; li++) totalCoedges += f.loops[li].uses.length;
      }
    }
  }

  const bodies: BrepBody[] = [], shells: BrepShell[] = [];
  const faces: BrepFace[] = new Array(totalFaces);
  const loops: BrepLoop[] = new Array(totalLoops);
  const fLoopStart = new Int32Array(totalFaces);
  const fLoopLen = new Int32Array(totalFaces);
  const lCoedgeStart = new Int32Array(totalLoops);
  const lCoedgeLen = new Int32Array(totalLoops);
  const mutable: { -readonly [K in keyof BrepCoedge]: BrepCoedge[K] }[] = new Array(totalCoedges);
  const cEdgeIdx = new Int32Array(totalCoedges);
  const cLoopIdx = new Int32Array(totalCoedges);
  const cFaceIdx = new Int32Array(totalCoedges);
  const cShellIdx = new Int32Array(totalCoedges);
  const cNextIdx = new Int32Array(totalCoedges);
  const cPrevIdx = new Int32Array(totalCoedges);
  const cTwinIdx = new Int32Array(totalCoedges).fill(-1);
  const eUseCount = new Int32Array(nEdges);
  const eFirstCoedge = new Int32Array(nEdges).fill(-1);
  const eSecondCoedge = new Int32Array(nEdges).fill(-1);
  let hasMultiUseEdge = false;
  let hasCoedgePcurve = false;
  let allLoopsValid = uniqueIdsOk;
  let faceCursor = 0, loopCursor = 0, coedgeCursor = 0;

  if (!useCertifiedPreindex && input.bodies.length > 1) {
    const seenB = new Set<string>();
    for (let bi = 0; bi < input.bodies.length; bi++) {
      if (seenB.has(input.bodies[bi].id)) allLoopsValid = false;
      seenB.add(input.bodies[bi].id);
    }
  }

  for (let bi = 0; bi < input.bodies.length; bi++) {
    const b = input.bodies[bi];
    const shellIds: string[] = new Array(b.shells.length);
    if (!useCertifiedPreindex && b.shells.length > 1) {
      const seenS = new Set<string>();
      for (let si = 0; si < b.shells.length; si++) {
        if (seenS.has(b.shells[si].id)) allLoopsValid = false;
        seenS.add(b.shells[si].id);
      }
    }
    for (let si = 0; si < b.shells.length; si++) {
      const s = b.shells[si];
      const shellIndex = shells.length;
      const shellId = `${b.id}/${s.id}`;
      shellIds[si] = shellId;
      const faceIds: string[] = new Array(s.faces.length);
      if (!useCertifiedPreindex && s.faces.length > 1) {
        const seenF = new Set<string>();
        for (let fi = 0; fi < s.faces.length; fi++) {
          if (seenF.has(s.faces[fi].id)) allLoopsValid = false;
          seenF.add(s.faces[fi].id);
        }
      }
      for (let fi = 0; fi < s.faces.length; fi++) {
        const f = s.faces[fi];
        const faceIndex = faceCursor++;
        const faceId = `${shellId}/${f.id}`;
        faceIds[fi] = faceId;
        const nFaceLoops = f.loops.length;
        const loopIds: string[] = new Array(nFaceLoops);
        fLoopStart[faceIndex] = loopCursor;
        fLoopLen[faceIndex] = nFaceLoops;
        let outerCount = 0;
        for (let li = 0; li < nFaceLoops; li++) {
          const l = f.loops[li];
          if (l.kind === 'outer') outerCount++;
          const loopIndex = loopCursor++;
          const loopId = `${faceId}/l${li}`;
          loopIds[li] = loopId;
          const uLen = l.uses.length;
          if (uLen === 0) allLoopsValid = false;
          const ids: string[] = new Array(uLen);
          for (let ci = 0; ci < uLen; ci++) ids[ci] = `${loopId}/c${ci}`;
          const baseCursor = coedgeCursor;
          lCoedgeStart[loopIndex] = baseCursor;
          lCoedgeLen[loopIndex] = uLen;
          for (let ci = 0; ci < uLen; ci++) {
            const u = l.uses[ci];
            const myIdx = baseCursor + ci;
            const nextLocal = ci + 1 < uLen ? ci + 1 : 0;
            const prevLocal = ci > 0 ? ci - 1 : uLen - 1;
            const pcurve = u.pcurve ?? null;
            if (pcurve !== null) hasCoedgePcurve = true;
            mutable[myIdx] = {
              id: ids[ci],
              edge: u.edge,
              sense: u.sense,
              loop: loopId,
              next: ids[nextLocal],
              prev: ids[prevLocal],
              twin: null,
              pcurve,
            };
            let ei: number | undefined = u.edgeIndex;
            if (ei === undefined || ei < 0 || ei >= nEdges) {
              if (!edgeIdxById) {
                edgeIdxById = new Map<string, number>();
                for (let k = 0; k < nEdges; k++) edgeIdxById.set(input.edges[k].id, k);
              }
              ei = edgeIdxById.get(u.edge);
            }
            if (ei === undefined) {
              cEdgeIdx[myIdx] = -1;
              allLoopsValid = false;
            } else {
              cEdgeIdx[myIdx] = ei;
              const cnt = eUseCount[ei];
              if (cnt === 0) eFirstCoedge[ei] = myIdx;
              else if (cnt === 1) eSecondCoedge[ei] = myIdx;
              else hasMultiUseEdge = true;
              eUseCount[ei] = cnt + 1;
            }
            cLoopIdx[myIdx] = loopIndex;
            cFaceIdx[myIdx] = faceIndex;
            cShellIdx[myIdx] = shellIndex;
            cNextIdx[myIdx] = baseCursor + nextLocal;
            cPrevIdx[myIdx] = baseCursor + prevLocal;
          }
          if (allLoopsValid && uLen > 0) {
            for (let ci = 0; ci < uLen; ci++) {
              const curCi = baseCursor + ci;
              const nxtCi = cNextIdx[curCi];
              const curEi = cEdgeIdx[curCi], nxtEi = cEdgeIdx[nxtCi];
              const endVi = mutable[curCi].sense === 'forward' ? eV1Idx[curEi] : eV0Idx[curEi];
              const startVi = mutable[nxtCi].sense === 'forward' ? eV0Idx[nxtEi] : eV1Idx[nxtEi];
              if (endVi !== startVi || endVi < 0) { allLoopsValid = false; break; }
            }
          }
          coedgeCursor += uLen;
          loops[loopIndex] = { id: loopId, face: faceId, kind: l.kind, coedges: ids };
        }
        if (outerCount !== 1) allLoopsValid = false;
        const builtFace: { -readonly [K in keyof BrepFace]: BrepFace[K] } = {
          id: faceId,
          shell: shellId,
          surface: f.surface,
          sense: f.sense,
          loops: loopIds,
        };
        if (f.name !== undefined) builtFace.name = f.name;
        if (f.analytic !== undefined) builtFace.analytic = f.analytic;
        if (f.color) builtFace.color = f.color;
        faces[faceIndex] = builtFace;
      }
      shells.push({ id: shellId, body: b.id, faces: faceIds, closed: s.closed });
    }
    bodies.push({ ...(b.color ? { color: b.color } : {}), id: b.id, kind: b.kind, shells: shellIds });
  }

  // Twins: the two uses of each edge (zero per-edge array allocations in the common 2-manifold case, #5148).
  for (let ei = 0; ei < nEdges; ei++) {
    if (eUseCount[ei] === 2) {
      const c0 = eFirstCoedge[ei], c1 = eSecondCoedge[ei];
      if (mutable[c0].sense !== mutable[c1].sense) {
        mutable[c0].twin = mutable[c1].id;
        mutable[c1].twin = mutable[c0].id;
        cTwinIdx[c0] = c1;
        cTwinIdx[c1] = c0;
      }
    }
  }
  if (hasMultiUseEdge) {
    const multiByEdge = new Map<number, number[]>();
    for (let ci = 0; ci < totalCoedges; ci++) {
      const ei = cEdgeIdx[ci];
      if (ei >= 0 && eUseCount[ei] >= 4 && eUseCount[ei] % 2 === 0) {
        appendToMapArray(multiByEdge, ei, ci);
      }
    }
    for (const list of multiByEdge.values()) {
      const byShell = new Map<number, number[]>();
      for (let k = 0; k < list.length; k++) {
        const ci = list[k];
        appendToMapArray(byShell, cShellIdx[ci], ci);
      }
      for (const shUses of byShell.values()) {
        if (shUses.length === 2) {
          const c0 = shUses[0], c1 = shUses[1];
          if (mutable[c0].sense !== mutable[c1].sense) {
            mutable[c0].twin = mutable[c1].id;
            mutable[c1].twin = mutable[c0].id;
            cTwinIdx[c0] = c1;
            cTwinIdx[c1] = c0;
          }
        }
      }
    }
  }

  let hasTolGrowthOrInvalidTol = hasNonFiniteOrOutOfRangeVert || !(Number.isFinite(tol) && tol > 0);
  let edgesOut: readonly BrepEdge[];
  let vertsOut: readonly BrepVertex[];
  if (input.entitiesPreNormalized && useCertifiedPreindex) {
    edgesOut = input.edges as readonly BrepEdge[];
    vertsOut = input.vertices as readonly BrepVertex[];
    if (!hasTolGrowthOrInvalidTol) {
      for (let ei = 0; ei < nEdges; ei++) {
        const e = edgesOut[ei];
        if (e.toleranceGrowth !== undefined || !(Number.isFinite(e.tolerance) && e.tolerance > 0)) {
          hasTolGrowthOrInvalidTol = true;
          break;
        }
      }
    }
  } else {
    const eo: BrepEdge[] = new Array(nEdges);
    for (let ei = 0; ei < nEdges; ei++) {
      const e = input.edges[ei];
      const eTol = Math.max(tol, e.tolerance ?? 0);
      if (e.toleranceGrowth !== undefined || !(Number.isFinite(eTol) && eTol > 0)) hasTolGrowthOrInvalidTol = true;
      eo[ei] = {
        id: e.id,
        curve: e.curve,
        vertices: [e.vertices[0], e.vertices[1]] as const,
        tolerance: eTol,
        ...(e.name === undefined ? {} : { name: e.name }),
        ...(e.toleranceGrowth === undefined ? {} : { toleranceGrowth: e.toleranceGrowth }),
      };
    }
    const vo: BrepVertex[] = new Array(nVerts);
    for (let vi = 0; vi < nVerts; vi++) {
      const v = input.vertices[vi];
      const vTol = Math.max(tol, v.tolerance ?? 0);
      if (v.toleranceGrowth !== undefined || !(Number.isFinite(vTol) && vTol > 0)) hasTolGrowthOrInvalidTol = true;
      vo[vi] = {
        id: v.id,
        point: [v.point[0], v.point[1], v.point[2]] as Point,
        tolerance: vTol,
        ...(v.toleranceGrowth === undefined ? {} : { toleranceGrowth: v.toleranceGrowth }),
      };
    }
    edgesOut = eo;
    vertsOut = vo;
  }
  const outBrep: Brep = {
    format: 'barocss-brep', version: 0, lengthUnit: 'mm', source: input.source,
    bodies, shells, faces, loops, coedges: mutable,
    edges: edgesOut,
    vertices: vertsOut,
    ...(input.lineage === undefined ? {} : { lineage: input.lineage }),
    ...(input.toleranceLedger === undefined ? {} : { toleranceLedger: input.toleranceLedger }),
  };
  setPreindexedBrepTopology(outBrep, {
    bodiesRef: bodies,
    shellsRef: shells,
    facesRef: faces,
    loopsRef: loops,
    coedgesRef: mutable,
    edgesRef: edgesOut,
    verticesRef: vertsOut,
    bodiesCount: bodies.length,
    shellsCount: shells.length,
    verticesCount: vertsOut.length,
    fLoopStart,
    fLoopLen,
    lCoedgeStart,
    lCoedgeLen,
    cEdgeIdx,
    cLoopIdx,
    cFaceIdx,
    cNextIdx,
    cPrevIdx,
    cTwinIdx,
    eV0Idx,
    eV1Idx,
    allBackpointersAndLoopsValid: allLoopsValid,
    hasCoedgePcurve,
    hasTolGrowthOrInvalidTol,
    maxVertexCoordAbs: scale,
  });
  return outBrep;
}

function growEntityTolerance<T extends { readonly id: string; readonly tolerance: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }>(
  entity: T,
  entityKind: 'vertex' | 'edge',
  fnName: string,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): T {
  if (!Number.isFinite(newTolMM) || newTolMM < entity.tolerance) {
    throw new BrepError('INPUT', `${fnName}(${entity.id}): newTolMM (${newTolMM}) must be >= current tolerance (${entity.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `${fnName}(${entity.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind,
    entityId: entity.id,
    previousTolMM: entity.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: entity.tolerance > 0 ? newTolMM / entity.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...entity,
    tolerance: newTolMM,
    toleranceGrowth: [...(entity.toleranceGrowth ?? []), rec],
  };
}

/**
 * Grow a B-rep vertex's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growVertexTolerance(
  vertex: BrepVertex,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepVertex {
  return growEntityTolerance(vertex, 'vertex', 'growVertexTolerance', newTolMM, info, ledger);
}

/**
 * Grow a B-rep edge's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growEdgeTolerance(
  edge: BrepEdge,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepEdge {
  return growEntityTolerance(edge, 'edge', 'growEdgeTolerance', newTolMM, info, ledger);
}

/** A straight edge curve between two points, domain [0, 1]. */
export const lineCurve = (id: string, a: Point, b: Point): Curve => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[...a] as Point, [...b] as Point], weights: [1, 1] });

function brepHasAnySeenId(b: Brep, seen: ReadonlySet<string>): boolean {
  for (let i = 0; i < b.bodies.length; i++) if (seen.has(b.bodies[i].id)) return true;
  for (let i = 0; i < b.shells.length; i++) if (seen.has(b.shells[i].id)) return true;
  for (let i = 0; i < b.faces.length; i++) if (seen.has(b.faces[i].id)) return true;
  for (let i = 0; i < b.loops.length; i++) if (seen.has(b.loops[i].id)) return true;
  for (let i = 0; i < b.coedges.length; i++) if (seen.has(b.coedges[i].id)) return true;
  for (let i = 0; i < b.edges.length; i++) if (seen.has(b.edges[i].id)) return true;
  for (let i = 0; i < b.vertices.length; i++) if (seen.has(b.vertices[i].id)) return true;
  return false;
}

function registerBrepIds(b: Brep, seen: Set<string>): void {
  for (let i = 0; i < b.bodies.length; i++) seen.add(b.bodies[i].id);
  for (let i = 0; i < b.shells.length; i++) seen.add(b.shells[i].id);
  for (let i = 0; i < b.faces.length; i++) seen.add(b.faces[i].id);
  for (let i = 0; i < b.loops.length; i++) seen.add(b.loops[i].id);
  for (let i = 0; i < b.coedges.length; i++) seen.add(b.coedges[i].id);
  for (let i = 0; i < b.edges.length; i++) seen.add(b.edges[i].id);
  for (let i = 0; i < b.vertices.length; i++) seen.add(b.vertices[i].id);
}

function prefixCollidingBrepIds(b: Brep, prefix: string): Brep {
  const ownIds = new Set<string>();
  registerBrepIds(b, ownIds);
  const mapRef = (id: string): string => (ownIds.has(id) ? prefix + id : id);
  const lineage: BrepLineageTable | undefined = b.lineage
    ? {
        ...b.lineage,
        entries: b.lineage.entries.map(e => ({
          ...e,
          sourceEntityIds: e.sourceEntityIds.map(mapRef),
          targetEntityIds: e.targetEntityIds.map(mapRef),
        })),
      }
    : undefined;
  return {
    ...b,
    bodies: b.bodies.map(bd => ({ ...bd, id: prefix + bd.id, shells: bd.shells.map(s => prefix + s) })),
    shells: b.shells.map(sh => ({ ...sh, id: prefix + sh.id, body: prefix + sh.body, faces: sh.faces.map(f => prefix + f) })),
    faces: b.faces.map(fc => ({ ...fc, id: prefix + fc.id, shell: prefix + fc.shell, loops: fc.loops.map(l => prefix + l) })),
    loops: b.loops.map(lp => ({ ...lp, id: prefix + lp.id, face: prefix + lp.face, coedges: lp.coedges.map(c => prefix + c) })),
    coedges: b.coedges.map(ce => ({
      ...ce,
      id: prefix + ce.id,
      edge: prefix + ce.edge,
      loop: prefix + ce.loop,
      next: prefix + ce.next,
      prev: prefix + ce.prev,
      twin: ce.twin === null ? null : prefix + ce.twin,
    })),
    edges: b.edges.map(ed => ({ ...ed, id: prefix + ed.id, vertices: [prefix + ed.vertices[0], prefix + ed.vertices[1]] as const })),
    vertices: b.vertices.map(vx => ({ ...vx, id: prefix + vx.id })),
    ...(lineage ? { lineage } : {}),
  };
}

/**
 * Several B-reps merged into one B-rep holding all of their bodies.
 * Automatically re-namespaces colliding topology IDs (while preserving semantic `.name` labels and
 * allocating fresh `BrepFace` records so WeakMap caches such as `frozenFaceCache` never alias across inputs).
 */
export function mergeBreps(breps: readonly Brep[], source: Brep['source']): Brep {
  let normalized: readonly Brep[] = breps;
  if (breps.length > 1) {
    const seen = new Set<string>();
    const baseTag = typeof source === 'object' && source !== null && 'id' in source && typeof source.id === 'string' && source.id.length > 0
      ? source.id
      : 'merged';
    let cloned: Brep[] | null = null;
    for (let bi = 0; bi < breps.length; bi++) {
      const cur = breps[bi];
      if (bi > 0 && brepHasAnySeenId(cur, seen)) {
        if (!cloned) cloned = breps.slice(0, bi);
        let attempt = 0;
        let pfx = `${baseTag}_m${bi}:`;
        while (
          (cur.bodies.length > 0 && seen.has(pfx + cur.bodies[0].id)) ||
          (cur.faces.length > 0 && seen.has(pfx + cur.faces[0].id)) ||
          (cur.vertices.length > 0 && seen.has(pfx + cur.vertices[0].id))
        ) {
          attempt++;
          pfx = `${baseTag}_m${bi}_${attempt}:`;
        }
        const renamed = prefixCollidingBrepIds(cur, pfx);
        registerBrepIds(renamed, seen);
        cloned.push(renamed);
      } else {
        registerBrepIds(cur, seen);
        if (cloned) cloned.push(cur);
      }
    }
    if (cloned) normalized = cloned;
  }
  const lineage = mergeLineageTables(...normalized.map(b => b.lineage));
  return { format: 'barocss-brep', version: 0, lengthUnit: 'mm', source,
    bodies: normalized.flatMap(b => b.bodies), shells: normalized.flatMap(b => b.shells), faces: normalized.flatMap(b => b.faces), loops: normalized.flatMap(b => b.loops),
    coedges: normalized.flatMap(b => b.coedges), edges: normalized.flatMap(b => b.edges), vertices: normalized.flatMap(b => b.vertices),
    ...(lineage ? { lineage } : {}) };
}

/** Assert that `brep` has the required B-rep container shape, throwing `BrepError('INPUT', errMsg)` otherwise. */
export function assertBrepShape(brep: unknown, errMsg: string): asserts brep is Brep {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.bodies)
    || !Array.isArray(b.shells)
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    throw new BrepError('INPUT', errMsg);
  }
}

/** Flip topological sense `'forward' <-> 'reversed'`. */
export const flipSense = (s: 'forward' | 'reversed'): 'forward' | 'reversed' =>
  s === 'forward' ? 'reversed' : 'forward';

export { bilinearSurface, isLineCurve, brepEdgeMaps, orientSense, coedgeStartVertex, coedgeEndVertex, isNurbsFace, isForward };

/** Visit every coedge on `face` using pre-indexed `loops` and `coedges` maps. */
export function forEachFaceCoedge(
  face: BrepFace,
  loops: ReadonlyMap<string, BrepLoop>,
  coedges: ReadonlyMap<string, BrepCoedge>,
  fn: (coedge: BrepCoedge, loop: BrepLoop) => void,
): void {
  for (const lid of face.loops) {
    const lp = loops.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const ce = coedges.get(cid);
      if (ce) fn(ce, lp);
    }
  }
}

/** True when `brep` is a single closed solid body with one closed shell. */
export const isSingleClosedSolid = (brep: Brep): boolean =>
  brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && brep.shells.length === 1 && brep.shells[0].closed;

/** Build `{ faces, loops, coedges, edges, vertices }` id lookup maps for a B-rep. */
export const brepMaps = (brep: Brep) => ({
  faces: indexById(brep.faces),
  loops: indexById(brep.loops),
  coedges: indexById(brep.coedges),
  edges: indexById(brep.edges),
  vertices: indexById(brep.vertices),
});

/** Signed orientation multiplier (`1` for `'forward'`, `-1` for `'reversed'`). */
export const senseSign = (s: 'forward' | 'reversed'): 1 | -1 => (s === 'forward' ? 1 : -1);

/** Throw a typed `BrepError('INPUT', ...)` refusal. */
export function brepInput(detail: string, report?: BrepCheckReport, reason?: BrepErrorReason, diagnostic?: KernelDiagnostic): never {
  throw new BrepError('INPUT', detail, report, reason, diagnostic);
}

/** Throw a typed `BrepError('GEOMETRY', ...)` refusal. */
export function brepGeometry(detail: string, report?: BrepCheckReport, reason?: BrepErrorReason, diagnostic?: KernelDiagnostic): never {
  throw new BrepError('GEOMETRY', detail, report, reason, diagnostic);
}

/** Map every loop id in `brep` to its owning `BrepFace`. */
export function brepLoopToFace(brep: Brep): Map<string, BrepFace> {
  const map = new Map<string, BrepFace>();
  for (const f of brep.faces) for (const lid of f.loops) map.set(lid, f);
  return map;
}

/** Group all coedges in `brep` by their `edge` id. */
export function brepEdgeCoedges(brep: Brep): Map<string, BrepCoedge[]> {
  const map = new Map<string, BrepCoedge[]>();
  for (const ce of brep.coedges) appendToMapArray(map, ce.edge, ce);
  return map;
}

/** Axis-aligned bounding box of all vertices in `brep`. */
export function brepVertexBounds(brep: Brep): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    const p = v.point;
    if (p[0] < min[0]) min[0] = p[0];
    if (p[1] < min[1]) min[1] = p[1];
    if (p[2] < min[2]) min[2] = p[2];
    if (p[0] > max[0]) max[0] = p[0];
    if (p[1] > max[1]) max[1] = p[1];
    if (p[2] > max[2]) max[2] = p[2];
  }
  return { min, max };
}

/** Construct a `BrepLoopInput` outer loop preserving the exact `uses` array type. */
export const brepOuterLoop = <U>(uses: U): { kind: 'outer'; uses: U } => ({ kind: 'outer', uses });

/** Construct a `BrepLoopInput` inner loop preserving the exact `uses` array type. */
export const brepInnerLoop = <U>(uses: U): { kind: 'inner'; uses: U } => ({ kind: 'inner', uses });

/** Construct a `BrepLoopInput` coedge use entry preserving exact `edge`/`sense`/`pcurve` types. */
export function brepUse<E, S extends 'forward' | 'reversed'>(edge: E, sense: S): { edge: E; sense: S };
export function brepUse<E, S extends 'forward' | 'reversed', P>(edge: E, sense: S, pcurve: P): { edge: E; sense: S; pcurve: P };
export function brepUse<E, S extends 'forward' | 'reversed', P>(edge: E, sense: S, pcurve?: P) {
  return pcurve === undefined ? { edge, sense } : { edge, sense, pcurve };
}

/** Construct a solid `BrepBuildInput` body entry. */
export const brepSolidBody = <S>(id: string, shells: S): { id: string; kind: 'solid'; shells: S } =>
  ({ id, kind: 'solid', shells });

export { appendToMapArray };

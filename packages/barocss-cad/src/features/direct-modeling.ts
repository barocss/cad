// #1558: Direct Modeling — Feature Recognition, Unblend / Defeature (Delete Face & Heal),
// Cylindrical Hole/Boss Direct Resize, and History-Free Face Move/Offset.
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { transformBrep } from '../brep/brep-transform.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { revolveProfile } from './revolve.js';
import {
  BrepError,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
} from '../brep/brep-core.js';
import { pointInPolygon, type XY } from '../brep/curved-arrangement.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import {
  affinePcurveOnBilinearPlane,
  buildAdjacencyIndex,
  deleteFacesAndHeal,
  faceOutwardNormalAt,
  isStraightLineCurve,
  rebuildBilinearPlaneSurface,
  recognizeDirectFeatures,
  resolveFaceSelection,
  safeVolume,
  sameCylinderCarrier,
  stableFaceName,
  surfaceNormalNearPoint,
  type BrepAdjacencyIndex,
  type DeleteFaceHealOptions,
  type DirectFeatureKind,
  type DirectFeatureRecognitionResult,
  type DirectModelingResult,
  type RecognizedDirectFeature,
} from '../brep/direct-heal.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';
import { finishBrepEdges } from '../blend/edge-finish.js';
import { readConeGeometry as readDirectConeGeometry, transformFaceBrep } from './transform-face.js';

export {
  deleteFacesAndHeal,
  recognizeDirectFeatures,
  type DeleteFaceHealOptions,
  type DirectFeatureKind,
  type DirectFeatureRecognitionResult,
  type DirectModelingResult,
  type RecognizedDirectFeature,
};

export type DirectMoveFaceSpec =
  | {
      readonly faces: readonly string[];
      readonly mode: 'offset';
      /** Signed offset distance along outward face normal in mm. */
      readonly distanceMM: number;
    }
  | {
      readonly faces: readonly string[];
      readonly mode: 'translate';
      readonly offset: Point;
      readonly expandCoaxial?: boolean;
    }
  | {
      readonly faces: readonly string[];
      readonly mode: 'rotate';
      readonly pivot: Point;
      readonly axis: Point;
      readonly angleDeg: number;
      readonly expandCoaxial?: boolean;
    };

export interface ReblendBlendRecord {
  readonly featureId: string;
  readonly kind: 'fillet' | 'chamfer';
  readonly continuity: 'G1' | 'G2';
  readonly sizeMM: number;
  readonly supportFaceNames: readonly [string, string];
  readonly supportNormals: readonly [Point, Point];
  readonly faceNames: readonly string[];
  readonly convexity?: 'convex' | 'concave';
}

export interface DirectAutoReblendOptions {
  readonly id?: string;
  /** Override continuity when restoring fillets ('G1' circular vs 'G2' curvature-continuous). */
  readonly continuityOverride?: 'G1' | 'G2';
  /** Tension in (0, 1) for G2 rolling-ball fillet restoration (default: 0.5). */
  readonly g2Tension?: number;
  /** Optional explicit recognized blend IDs to unblend/reblend; defaults to all blends touching moved faces. */
  readonly blendFeatureIds?: readonly string[];
}

export interface DirectAutoReblendResult {
  readonly brep: Brep;
  readonly operation: 'move-face-auto-reblend';
  readonly unblendedBlends: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames: readonly string[];
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly sharpIntermediateCheck: BrepCheckReport;
  readonly movedSharpCheck: BrepCheckReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export type EdgeDragIntent = 'fillet' | 'chamfer' | 'slide-face' | 'tilt-face';

export interface ClassifyEdgeDragOptions {
  /** When dragging along the inward bisector, classify as 'chamfer' instead of 'fillet' (e.g. Shift-drag toggle). */
  readonly preferChamfer?: boolean;
  /** Normalized curve sample fraction in (0, 1) along the edge (default: 0.5). */
  readonly sampleFraction?: number;
}

export interface EdgeDragClassification {
  readonly intent: EdgeDragIntent;
  /** Adjacent face directly translated/tilted for 'slide-face' or 'tilt-face'; null for 'fillet' or 'chamfer'. */
  readonly targetFace: string | null;
  /** Stationary host face along which the edge slides for 'slide-face'; null otherwise. */
  readonly hostFace: string | null;
  /** Both incident face names on the classified edge. */
  readonly adjacentFaces: readonly [string, string];
  /** Unit world axis of the classified action (slide axis, bisector, or tilt normal). */
  readonly slideAxis: Point;
  /** Conservative positive distance bound in mm before face collapse, hole encroachment, or cone apex pinch. */
  readonly maxSafeDistance: number;
  /** Interior dihedral angle in degrees: (0, 180) convex, 180 smooth, (180, 360) concave. */
  readonly dihedralDeg: number;
  /** Local convexity at the sampled edge point. */
  readonly convexity: 'convex' | 'concave' | 'smooth';
  /** Sampled point on the edge in world mm. */
  readonly midpoint: Point;
  /** Unit tangent along the edge at the sampled point. */
  readonly edgeTangent: Point;
}

export type EdgeSelectionPropagation = 'none' | 'tangent-chain' | 'face-loop';

export type DirectMoveEdgeSpec =
  | {
      readonly edges: readonly string[];
      readonly mode: 'translate';
      /** World-space displacement vector [dx, dy, dz] in mm. */
      readonly offset: Point;
      /** Optional explicit adjacent face name to translate; when omitted, affected faces are inferred from offset. */
      readonly targetFace?: string;
      /** Optional seed propagation: 'none' (default), 'tangent-chain', or 'face-loop'. */
      readonly propagation?: EdgeSelectionPropagation;
      /** Automatically unblend and reblend adjacent G1/G2 fillets & chamfers touching moved faces (default: false). */
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'slide';
      /** Signed slide distance along the resolved host face in mm. */
      readonly distanceMM: number;
      /** Optional explicit adjacent face to move; inferred from `along` or first movable adjacent face if omitted. */
      readonly targetFace?: string;
      /** Optional world direction hint selecting the host face and slide orientation. */
      readonly along?: Point;
      readonly propagation?: EdgeSelectionPropagation;
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'tilt';
      /** Signed tilt angle in degrees around the hinge axis. */
      readonly angleDeg: number;
      /** Optional explicit adjacent planar face to tilt; defaults to the first planar incident face. */
      readonly targetFace?: string;
      /** Optional explicit pivot point; defaults to the opposing boundary of `targetFace` farthest from the edge(s). */
      readonly pivot?: Point;
      /** Optional explicit rotation axis; defaults to the edge tangent oriented by right-hand rule. */
      readonly axis?: Point;
      readonly propagation?: EdgeSelectionPropagation;
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'fillet';
      /** Fillet radius in mm. */
      readonly radiusMM: number;
      readonly propagation?: EdgeSelectionPropagation;
      readonly shape?: { readonly kind: 'g2'; readonly tension?: number };
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'chamfer';
      /** Chamfer leg distance in mm. */
      readonly distanceMM: number;
      readonly distance2MM?: number;
      readonly propagation?: EdgeSelectionPropagation;
    };

export interface DirectMoveEdgeResult {
  readonly brep: Brep;
  readonly operation: 'move-edge' | 'move-edge-auto-reblend' | 'edge-fillet' | 'edge-chamfer';
  readonly resolvedEdgeNames: readonly string[];
  readonly movedFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
  readonly unblendedBlends?: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames?: readonly string[];
  readonly restoredContinuities?: readonly ('G1' | 'G2' | 'chamfer')[];
}

// ---- 3. Direct Cylindrical Feature Resize (Hole / Boss Radius Edit) ----

function scalePointRadially(pt: Point, origin: Point, axis: Point, ratio: number): Point {
  const d = sub(pt, origin);
  const axial = scale(axis, dot(d, axis));
  const radial = sub(d, axial);
  return add(origin, add(axial, scale(radial, ratio)));
}

function projectAlongAxisOntoPlane(pt: Point, axis: Point, planeOrigin: Point, planeNormal: Point): Point {
  const denom = dot(axis, planeNormal);
  const t = dot(sub(planeOrigin, pt), planeNormal) / denom;
  return add(pt, scale(axis, t));
}

function extendCylinderSurfaceAxially(surf: Surface, origin: Point, axis: Point, targetZMin: number, targetZMax: number): Surface {
  const rows = surf.controlPoints.length;
  const cols = surf.controlPoints[0]?.length ?? 0;
  const extendPair = (p0: Point, p1: Point): [Point, Point] => {
    const h0 = dot(sub(p0, origin), axis);
    const h1 = dot(sub(p1, origin), axis);
    if (h0 <= h1) {
      return [
        h0 > targetZMin ? add(p0, scale(axis, targetZMin - h0)) : p0,
        h1 < targetZMax ? add(p1, scale(axis, targetZMax - h1)) : p1,
      ];
    }
    return [
      h0 < targetZMax ? add(p0, scale(axis, targetZMax - h0)) : p0,
      h1 > targetZMin ? add(p1, scale(axis, targetZMin - h1)) : p1,
    ];
  };
  if (surf.degreeV === 1 && cols === 2) {
    return {
      ...surf,
      controlPoints: surf.controlPoints.map(row => extendPair(row[0], row[1])),
    };
  }
  if (surf.degreeU === 1 && rows === 2) {
    const r0: Point[] = [];
    const r1: Point[] = [];
    for (let j = 0; j < cols; j++) {
      const [p0, p1] = extendPair(surf.controlPoints[0][j], surf.controlPoints[1][j]);
      r0.push(p0);
      r1.push(p1);
    }
    return { ...surf, controlPoints: [r0, r1] };
  }
  return surf;
}

function placeLocalYOnAxis(localBrep: Brep, origin: Point, axis: Point): Brep {
  const a = unit(axis);
  const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
  const e2 = cross(e1, a);
  return transformBrep(localBrep, {
    matrix: [e1[0], a[0], e2[0], e1[1], a[1], e2[1], e1[2], a[2], e2[2]],
    offset: [origin[0], origin[1], origin[2]],
  });
}

function makeAxialCylinderSolid(
  origin: Point,
  axis: Point,
  rOuter: number,
  z0: number,
  z1: number,
  cid: string,
  rInner = 0,
): Brep {
  const profile: { kind: 'line'; start: XY }[] = rInner > 0
    ? [
        { kind: 'line', start: [rInner, z0] },
        { kind: 'line', start: [rOuter, z0] },
        { kind: 'line', start: [rOuter, z1] },
        { kind: 'line', start: [rInner, z1] },
      ]
    : [
        { kind: 'line', start: [0, z0] },
        { kind: 'line', start: [rOuter, z0] },
        { kind: 'line', start: [rOuter, z1] },
        { kind: 'line', start: [0, z1] },
      ];
  return placeLocalYOnAxis(
    revolveProfile({ id: cid, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }),
    origin,
    axis,
  );
}

function makeHostCarrierSolid(
  face: BrepFace,
  geo: FaceGeometry | undefined,
  brep: Brep,
  scaleMM: number,
  hid: string,
): { readonly solid: Brep; readonly key: string; readonly hostRadius?: number } | null {
  if (geo?.kind === 'cylinder' && geo.out > 0) {
    const a = unit(geo.a);
    let hz0 = Infinity, hz1 = -Infinity;
    for (const v of brep.vertices) {
      const h = dot(sub(v.point, geo.c), a);
      if (h < hz0) hz0 = h;
      if (h > hz1) hz1 = h;
    }
    const pad = Math.max(10, 0.5 * scaleMM);
    const key = `cyl:${geo.r.toFixed(6)}:${a.map(x => Math.abs(x).toFixed(5)).join(',')}`;
    return {
      solid: makeAxialCylinderSolid(geo.c, a, geo.r, hz0 - pad, hz1 + pad, hid),
      key,
      hostRadius: geo.r,
    };
  }
  if (face.surface.kind === 'surface') {
    const rev = revolutionOf(face.surface, scaleMM);
    if (rev && rev.profile.kind === 'arc' && Math.abs(rev.profile.c[0]) < 1e-5 * scaleMM) {
      const sc = add(rev.c, scale(rev.a, rev.profile.c[1]));
      const sr = rev.profile.r;
      const sphere = transformBrep(
        revolveProfile({
          id: hid,
          profile: [
            { kind: 'arc', start: [0, -sr], center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: [0, sr] },
          ],
          axis: { origin: [0, 0], direction: [0, 1] },
          angle: 360,
        }),
        { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [sc[0], sc[1], sc[2]] },
      );
      return {
        solid: sphere,
        key: `sph:${sr.toFixed(6)}:${sc.map(x => x.toFixed(5)).join(',')}`,
        hostRadius: sr,
      };
    }
  }
  return null;
}

function resizeCylindricalFeatureBoolean(
  brep: Brep,
  idx: BrepAdjacencyIndex,
  cylFaceIds: ReadonlySet<string>,
  cylEdgeIds: ReadonlySet<string>,
  cylVertexIds: ReadonlySet<string>,
  firstGeo: Extract<FaceGeometry, { kind: 'cylinder' }>,
  newRadiusMM: number,
  id: string,
  volBefore: number,
): DirectModelingResult {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const a = unit(firstGeo.a);
  let zLo = Infinity, zHi = -Infinity;
  for (const vid of cylVertexIds) {
    const v = idx.vertexById.get(vid);
    if (!v) continue;
    const h = dot(sub(v.point, firstGeo.c), a);
    if (h < zLo) zLo = h;
    if (h > zHi) zHi = h;
  }
  if (!(zHi > zLo + idx.tol)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: cylindrical feature has degenerate axial extent');
  }

  // Detect orthogonal planar end caps belonging exclusively to this cylinder (e.g. boss top or blind-hole floor).
  let capLo: number | null = null;
  let capHi: number | null = null;
  const hostSolids = new Map<string, { readonly solid: Brep; readonly hostRadius?: number }>();
  for (const fid of cylFaceIds) {
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (cylFaceIds.has(nbId)) continue;
      const nbFace = idx.faceById.get(nbId)!;
      const ng = idx.faceGeo.get(nbId);
      if (ng?.kind === 'plane' && Math.abs(dot(ng.n, a)) >= 0.99) {
        const nbEdges = idx.faceEdges.get(nbId) ?? [];
        const isExclusiveCap = nbEdges.length > 0 && nbEdges.every(ed => cylEdgeIds.has(ed.id));
        if (isExclusiveCap) {
          const zPlane = dot(sub(ng.o, firstGeo.c), a);
          if (Math.abs(zPlane - zLo) <= Math.abs(zPlane - zHi)) capLo = zPlane;
          else capHi = zPlane;
          continue;
        }
      }
      const host = makeHostCarrierSolid(nbFace, ng, brep, idx.scaleMM, `${safeId}_host_${hostSolids.size}`);
      if (host && !hostSolids.has(host.key)) hostSolids.set(host.key, { solid: host.solid, hostRadius: host.hostRadius });
    }
  }

  const dr = Math.abs(newRadiusMM - firstGeo.r);
  const minHostR = [...hostSolids.values()].reduce((m, h) => h.hostRadius ? Math.min(m, h.hostRadius) : m, Infinity);
  const growPad = Math.max(2, 2 * dr + 2);
  const bossEmbed = Number.isFinite(minHostR) ? Math.min(0.6 * minHostR, growPad) : growPad;
  const sleeveOuter = firstGeo.r + Math.max(0.5, 0.1 * firstGeo.r);

  let rebuilt: Brep;
  if (firstGeo.out < 0) {
    // Cylindrical hole / bore
    const tLo = capLo !== null ? capLo : zLo - growPad;
    const tHi = capHi !== null ? capHi : zHi + growPad;
    if (newRadiusMM > firstGeo.r) {
      const tool = makeAxialCylinderSolid(firstGeo.c, a, newRadiusMM, tLo, tHi, `${safeId}_cyl`);
      rebuilt = booleanAnalytic(brep, tool, 'difference', { id: safeId });
    } else {
      if (hostSolids.size === 0) {
        throw new BrepError('GEOMETRY', 'CAPABILITY: shrinking cylinder meeting unsupported curved face is not supported yet');
      }
      let plug = makeAxialCylinderSolid(firstGeo.c, a, sleeveOuter, tLo, tHi, `${safeId}_sleeve`, newRadiusMM);
      let step = 0;
      for (const h of hostSolids.values()) {
        plug = booleanAnalytic(plug, h.solid, 'intersection', { id: `${safeId}_plug_${step++}` });
      }
      rebuilt = booleanAnalytic(brep, plug, 'union', { id: safeId });
    }
  } else {
    // Cylindrical boss
    if (newRadiusMM > firstGeo.r) {
      const tLo = capLo !== null ? capLo : zLo - bossEmbed;
      const tHi = capHi !== null ? capHi : zHi + bossEmbed;
      const tool = makeAxialCylinderSolid(firstGeo.c, a, newRadiusMM, tLo, tHi, `${safeId}_cyl`);
      rebuilt = booleanAnalytic(brep, tool, 'union', { id: safeId });
    } else {
      if (hostSolids.size === 0) {
        throw new BrepError('GEOMETRY', 'CAPABILITY: shrinking boss meeting unsupported curved face is not supported yet');
      }
      const tLo = capLo !== null ? capLo - 1 : zLo - bossEmbed;
      const tHi = capHi !== null ? capHi + 1 : zHi + bossEmbed;
      let cutTool = makeAxialCylinderSolid(firstGeo.c, a, sleeveOuter, tLo, tHi, `${safeId}_sleeve`, newRadiusMM);
      let step = 0;
      for (const h of hostSolids.values()) {
        cutTool = booleanAnalytic(cutTool, h.solid, 'difference', { id: `${safeId}_cut_${step++}` });
      }
      rebuilt = booleanAnalytic(brep, cutTool, 'difference', { id: safeId });
    }
  }

  const check = checkBrep(rebuilt, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `GEOMETRY: resized cylinder failed strict validation: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const volAfter = safeVolume(rebuilt);
  if (!(volAfter > 1e-12)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: resized cylinder resulted in invalid or negative solid volume');
  }
  const withLineage = attachOperationLineage(rebuilt, [brep], id, 'resize-cylinder');
  return {
    brep: withLineage,
    operation: 'resize-cylinder',
    removedFaceNames: [],
    modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

/**
 * Directly resizes the radius of a cylindrical hole or boss in-place on a history-free B-rep
 * without requiring the original parametric sketch or feature tree.
 * Supports orthogonal planar neighbors, oblique (sloped) planar neighbors via exact axial-plane projection,
 * and curved adjacent host faces (cylinders, spheres) via analytic Boolean reconstruction.
 */
export function resizeCylindricalFeature(
  brep: Brep,
  faceNames: readonly string[],
  newRadiusMM: number,
  id = 'direct_resize_cyl',
): DirectModelingResult {
  if (!(Number.isFinite(newRadiusMM) && newRadiusMM > 1e-4)) {
    throw new BrepError('INPUT', `PARAMETER: newRadiusMM must be a positive finite number (got ${newRadiusMM})`);
  }
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    throw new BrepError('GEOMETRY', 'CAPABILITY: resizeCylindricalFeature requires a single closed solid body');
  }

  const idx = buildAdjacencyIndex(brep);
  const cylFaceIds = resolveFaceSelection(brep, faceNames, true, idx);
  if (cylFaceIds.size === 0) {
    throw new BrepError('INPUT', 'SELECTION: no matching cylindrical face found');
  }

  const firstGeo = idx.faceGeo.get([...cylFaceIds][0]);
  if (!firstGeo || firstGeo.kind !== 'cylinder') {
    throw new BrepError('GEOMETRY', 'CAPABILITY: resizeCylindricalFeature requires a cylindrical face');
  }
  for (const fid of cylFaceIds) {
    const g = idx.faceGeo.get(fid);
    if (!g || g.kind !== 'cylinder' || !sameCylinderCarrier(firstGeo, g, idx.tol)) {
      throw new BrepError('GEOMETRY', 'CAPABILITY: all selected faces must share the same cylindrical carrier');
    }
  }

  const ratio = newRadiusMM / firstGeo.r;
  const volBefore = safeVolume(brep);

  // Collect all edges and vertices belonging to the cylindrical face(s), and classify adjacent faces.
  const cylEdgeIds = new Set<string>();
  const cylVertexIds = new Set<string>();
  const adjPlanarFaceIds = new Set<string>();
  const adjNonPlanarFaceIds = new Set<string>();
  let hasObliquePlane = false;

  for (const fid of cylFaceIds) {
    for (const ed of idx.faceEdges.get(fid) ?? []) {
      cylEdgeIds.add(ed.id);
      cylVertexIds.add(ed.vertices[0]);
      cylVertexIds.add(ed.vertices[1]);
    }
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (cylFaceIds.has(nbId)) continue;
      const ng = idx.faceGeo.get(nbId);
      if (ng && ng.kind === 'plane' && Math.abs(dot(ng.n, firstGeo.a)) > 1e-4) {
        adjPlanarFaceIds.add(nbId);
        if (Math.abs(dot(ng.n, firstGeo.a)) < 0.99) hasObliquePlane = true;
      } else {
        adjNonPlanarFaceIds.add(nbId);
      }
    }
  }

  if (Math.abs(newRadiusMM - firstGeo.r) <= idx.tol) {
    const check = checkBrep(brep, { strict: true });
    return {
      brep,
      operation: 'resize-cylinder',
      removedFaceNames: [],
      modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volBefore,
      volumeDeltaMM3: 0,
      check,
    };
  }

  if (adjNonPlanarFaceIds.size > 0) {
    return resizeCylindricalFeatureBoolean(
      brep, idx, cylFaceIds, cylEdgeIds, cylVertexIds, firstGeo, newRadiusMM, id, volBefore,
    );
  }

  const scalePt = (p: Point): Point => scalePointRadially(p, firstGeo.c, firstGeo.a, ratio);

  if (!hasObliquePlane) {
    // Fast exact path: all adjacent faces are orthogonal planes.
    const newVertices = brep.vertices.map(v =>
      cylVertexIds.has(v.id) ? { ...v, point: scalePt(v.point) } : v,
    );
    const oldVertexMap = new Map(brep.vertices.map(v => [v.id, v.point]));
    const newVertexMap = new Map(newVertices.map(v => [v.id, v.point]));

    const newEdgeMap = new Map<string, BrepEdge>();
    const updatedAdjEdgeIds = new Set<string>();
    const newEdges = brep.edges.map(e => {
      if (cylEdgeIds.has(e.id)) {
        const updated: BrepEdge = {
          ...e,
          curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(scalePt) },
        };
        newEdgeMap.set(e.id, updated);
        return updated;
      }
      // Sync adjacent non-cylinder edges (e.g., radial split/seam edges on annular caps) whose
      // endpoints lie in cylVertexIds so they remain attached to the moved vertices (#4583).
      const move0 = cylVertexIds.has(e.vertices[0]);
      const move1 = cylVertexIds.has(e.vertices[1]);
      if (!move0 && !move1) {
        newEdgeMap.set(e.id, e);
        return e;
      }
      const p0 = newVertexMap.get(e.vertices[0])!;
      const p1 = newVertexMap.get(e.vertices[1])!;
      const dp0 = sub(p0, oldVertexMap.get(e.vertices[0])!);
      const dp1 = sub(p1, oldVertexMap.get(e.vertices[1])!);
      const cps = e.curve.controlPoints;
      const n = cps.length;
      const newCps: Point[] = n <= 2
        ? [p0, p1]
        : cps.map((cp, k) => {
            const t = k / (n - 1);
            return add(cp, add(scale(dp0, 1 - t), scale(dp1, t)));
          });
      const updated: BrepEdge = {
        ...e,
        curve: { ...e.curve, controlPoints: newCps },
      };
      updatedAdjEdgeIds.add(e.id);
      newEdgeMap.set(e.id, updated);
      return updated;
    });

    const rebuiltAdjPlanes = new Map<string, Surface>();
    const newFaces = brep.faces.map(f => {
      if (cylFaceIds.has(f.id)) {
        const raw = f.surface as Surface;
        const scaledSurf: Surface = {
          ...raw,
          controlPoints: raw.controlPoints.map(row => row.map(scalePt)),
        };
        return {
          ...f,
          surface: scaledSurf,
          analytic: analyticCylinder(firstGeo.c, firstGeo.a, newRadiusMM, firstGeo.out),
        };
      }
      if (adjPlanarFaceIds.has(f.id)) {
        const pg = idx.faceGeo.get(f.id);
        if (pg?.kind === 'plane') {
          const raw = f.surface as Surface;
          const pts: Point[] = [];
          let needsExpand = false;
          for (const lid of f.loops) {
            const lp = idx.loopById.get(lid)!;
            for (const cid of lp.coedges) {
              const co = idx.coedgeById.get(cid)!;
              const ed = newEdgeMap.get(co.edge)!;
              for (const cp of ed.curve.controlPoints) pts.push(cp);
              if (!needsExpand && (cylEdgeIds.has(co.edge) || updatedAdjEdgeIds.has(co.edge)) && raw.degreeU === 1 && raw.degreeV === 1) {
                const pc = affinePcurveOnBilinearPlane(ed.curve, raw, 'tmp');
                for (const uv of pc.controlPoints) {
                  if (uv[0] < 1e-4 || uv[0] > 1 - 1e-4 || uv[1] < 1e-4 || uv[1] > 1 - 1e-4) {
                    needsExpand = true;
                    break;
                  }
                }
              }
            }
          }
          if (needsExpand) {
            const xHint = f.analytic?.kind === 'plane' ? f.analytic.xAxis : undefined;
            const expandedSurf = rebuildBilinearPlaneSurface(raw.id, pts, pg.o, pg.n, xHint);
            rebuiltAdjPlanes.set(f.id, expandedSurf);
            return {
              ...f,
              surface: expandedSurf,
              sense: 'forward' as const,
              analytic: planeDescriptorFromBilinear(expandedSurf, 'forward'),
            };
          }
        }
      }
      return f;
    });

    const newCoedges = brep.coedges.map(co => {
      const lp = idx.loopById.get(co.loop)!;
      if (cylFaceIds.has(lp.face)) {
        return co.pcurve ? { ...co, pcurve: null } : co;
      }
      const rebuiltSurf = rebuiltAdjPlanes.get(lp.face);
      if (rebuiltSurf) {
        const ed = newEdgeMap.get(co.edge)!;
        return co.pcurve
          ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, rebuiltSurf, co.pcurve.id) }
          : co;
      }
      if (adjPlanarFaceIds.has(lp.face) && (cylEdgeIds.has(co.edge) || updatedAdjEdgeIds.has(co.edge))) {
        const face = idx.faceById.get(lp.face)!;
        const surf = face.surface as Surface;
        const ed = newEdgeMap.get(co.edge)!;
        return co.pcurve
          ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) }
          : co;
      }
      return co;
    });

    const rebuilt: Brep = {
      ...brep,
      vertices: newVertices,
      edges: newEdges,
      faces: newFaces,
      coedges: newCoedges,
    };

    const check = checkBrep(rebuilt, { strict: true });
    if (!check.valid) {
      throw new BrepError('GEOMETRY', `GEOMETRY: resized cylinder failed strict validation: ${check.issues[0] ?? 'unknown issue'}`);
    }
    const volAfter = safeVolume(rebuilt);
    if (!(volAfter > 1e-12)) {
      throw new BrepError('GEOMETRY', 'GEOMETRY: resized cylinder resulted in invalid or negative solid volume');
    }

    const withLineage = attachOperationLineage(rebuilt, [brep], id, 'resize-cylinder');
    return {
      brep: withLineage,
      operation: 'resize-cylinder',
      removedFaceNames: [],
      modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check,
    };
  }

  // Exact affine axial-plane projection path for oblique (sloped) planar adjacent faces:
  // Each intersection ellipse on plane P maps via T_P(q) = proj_P(scalePointRadially(q, c, a, ratio)),
  // which is an affine map of R^3 preserving exact rational NURBS geometry on both the resized cylinder and plane P.
  type PlaneGeo = Extract<FaceGeometry, { kind: 'plane' }>;
  const edgePlane = new Map<string, PlaneGeo>();
  const vertexPlanes = new Map<string, PlaneGeo[]>();
  const axis = unit(firstGeo.a);

  for (const eid of cylEdgeIds) {
    const cos = idx.edgeCoedges.get(eid) ?? [];
    for (const co of cos) {
      const lp = idx.loopById.get(co.loop);
      if (!lp || !adjPlanarFaceIds.has(lp.face)) continue;
      const ng = idx.faceGeo.get(lp.face);
      if (ng?.kind !== 'plane') continue;
      edgePlane.set(eid, ng);
      const ed = idx.edgeById.get(eid)!;
      for (const vid of ed.vertices) {
        let list = vertexPlanes.get(vid);
        if (!list) { list = []; vertexPlanes.set(vid, list); }
        list.push(ng);
      }
      break;
    }
  }

  const newVertexPos = new Map<string, Point>();
  for (const vid of cylVertexIds) {
    const v = idx.vertexById.get(vid)!;
    const scaled = scalePt(v.point);
    const pls = vertexPlanes.get(vid);
    if (!pls || pls.length === 0) {
      newVertexPos.set(vid, scaled);
      continue;
    }
    const mapped = projectAlongAxisOntoPlane(scaled, axis, pls[0].o, pls[0].n);
    // Verify consistency if a vertex touches multiple adjacent planes (e.g. dihedral crease).
    const consistent = pls.every(pl => Math.abs(dot(sub(mapped, pl.o), pl.n)) <= 1e-6 * idx.scaleMM);
    if (!consistent) {
      return resizeCylindricalFeatureBoolean(
        brep, idx, cylFaceIds, cylEdgeIds, cylVertexIds, firstGeo, newRadiusMM, id, volBefore,
      );
    }
    newVertexPos.set(vid, mapped);
  }

  let newZMin = Infinity, newZMax = -Infinity;
  const trackZ = (pt: Point) => {
    const h = dot(sub(pt, firstGeo.c), axis);
    if (h < newZMin) newZMin = h;
    if (h > newZMax) newZMax = h;
  };
  for (const pt of newVertexPos.values()) trackZ(pt);

  const newVertices = brep.vertices.map(v =>
    newVertexPos.has(v.id) ? { ...v, point: newVertexPos.get(v.id)! } : v,
  );
  const oldVertexMapOblique = new Map(brep.vertices.map(v => [v.id, v.point]));
  const newVertexMapOblique = new Map(newVertices.map(v => [v.id, v.point]));

  const newEdgeMap = new Map<string, BrepEdge>();
  const updatedAdjEdgeIdsOblique = new Set<string>();
  const newEdges = brep.edges.map(e => {
    if (!cylEdgeIds.has(e.id)) {
      const move0 = newVertexPos.has(e.vertices[0]);
      const move1 = newVertexPos.has(e.vertices[1]);
      if (!move0 && !move1) {
        newEdgeMap.set(e.id, e);
        return e;
      }
      const p0 = newVertexMapOblique.get(e.vertices[0])!;
      const p1 = newVertexMapOblique.get(e.vertices[1])!;
      const dp0 = sub(p0, oldVertexMapOblique.get(e.vertices[0])!);
      const dp1 = sub(p1, oldVertexMapOblique.get(e.vertices[1])!);
      const cps = e.curve.controlPoints;
      const n = cps.length;
      const newCps: Point[] = n <= 2
        ? [p0, p1]
        : cps.map((cp, k) => {
            const t = k / (n - 1);
            return add(cp, add(scale(dp0, 1 - t), scale(dp1, t)));
          });
      const updated: BrepEdge = {
        ...e,
        curve: { ...e.curve, controlPoints: newCps },
      };
      updatedAdjEdgeIdsOblique.add(e.id);
      newEdgeMap.set(e.id, updated);
      return updated;
    }
    const pl = edgePlane.get(e.id);
    let newPts: Point[];
    if (pl) {
      newPts = e.curve.controlPoints.map(q => projectAlongAxisOntoPlane(scalePt(q), axis, pl.o, pl.n));
    } else {
      // Seam / ruling edge between two halves of the cylinder: interpolate linearly between updated endpoints.
      const p0 = newVertexPos.get(e.vertices[0]) ?? scalePt(e.curve.controlPoints[0]);
      const p1 = newVertexPos.get(e.vertices[1]) ?? scalePt(e.curve.controlPoints[e.curve.controlPoints.length - 1]);
      const n = e.curve.controlPoints.length;
      newPts = n <= 2
        ? [p0, p1]
        : Array.from({ length: n }, (_, k) => add(scale(p0, 1 - k / (n - 1)), scale(p1, k / (n - 1))));
    }
    for (const pt of newPts) trackZ(pt);
    const updated: BrepEdge = {
      ...e,
      curve: { ...e.curve, controlPoints: newPts },
    };
    newEdgeMap.set(e.id, updated);
    return updated;
  });

  const zMargin = Math.max(0.5, 0.1 * Math.max(1, newZMax - newZMin));
  const newFaces = brep.faces.map(f => {
    if (!cylFaceIds.has(f.id)) return f;
    const raw = f.surface as Surface;
    const scaledSurf: Surface = {
      ...raw,
      controlPoints: raw.controlPoints.map(row => row.map(scalePt)),
    };
    const extendedSurf = extendCylinderSurfaceAxially(
      scaledSurf,
      firstGeo.c,
      axis,
      newZMin - zMargin,
      newZMax + zMargin,
    );
    return {
      ...f,
      surface: extendedSurf,
      analytic: analyticCylinder(firstGeo.c, firstGeo.a, newRadiusMM, firstGeo.out),
    };
  });

  const newCoedges = brep.coedges.map(co => {
    const lp = idx.loopById.get(co.loop)!;
    if (cylFaceIds.has(lp.face)) {
      return co.pcurve ? { ...co, pcurve: null } : co;
    }
    if (adjPlanarFaceIds.has(lp.face) && (cylEdgeIds.has(co.edge) || updatedAdjEdgeIdsOblique.has(co.edge))) {
      const face = idx.faceById.get(lp.face)!;
      const surf = face.surface as Surface;
      const ed = newEdgeMap.get(co.edge)!;
      return co.pcurve
        ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) }
        : co;
    }
    return co;
  });

  const rebuilt: Brep = {
    ...brep,
    vertices: newVertices,
    edges: newEdges,
    faces: newFaces,
    coedges: newCoedges,
  };

  const check = checkDirectPlanarTrim(rebuilt);
  const volAfter = safeVolume(rebuilt);
  if (!(volAfter > 1e-12)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: resized cylinder resulted in invalid or negative solid volume');
  }

  const withLineage = attachOperationLineage(rebuilt, [brep], id, 'resize-cylinder');
  return {
    brep: withLineage,
    operation: 'resize-cylinder',
    removedFaceNames: [],
    modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

/**
 * Loop crossing alone misses a disconnected ring that has jumped entirely past its host.
 * For planar hosts, require an interior witness from every inner rim on the final trimmed
 * face. A rim may touch the boundary at a qualified pinch; do not require every point inside.
 */
function checkDirectPlanarTrim(brep: Brep): BrepCheckReport {
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) throw new BrepError('GEOMETRY', `Direct edit failed strict validation: ${check.issues[0] ?? 'unknown issue'}`);
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  for (const face of brep.faces) {
    if (face.loops.length < 2) continue;
    const geo = faceGeometry(face);
    if (geo?.kind !== 'plane') continue;
    const u = unit(cross(geo.n, Math.abs(geo.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(geo.n, u);
    const rings = face.loops.map(id => loops.get(id)!);
    const outline = rings.find(r => r.kind === 'outer')!;
    const samples = (ring: BrepLoop): XY[] => ring.coedges.flatMap(cid => {
      const co = coedges.get(cid)!, { curve } = edges.get(co.edge)!;
      const [a, b] = curveDomain(curve);
      const steps = curve.degree === 1 && curve.controlPoints.length === 2 ? 2 : 64;
      return Array.from({ length: steps }, (_, k): XY => {
        const f = k / steps;
        const p = sub(evaluateCurve(curve, co.sense === 'forward' ? a + (b - a) * f : b - (b - a) * f), geo.o);
        return [dot(p, u), dot(p, v)];
      });
    });
    const outer = samples(outline);
    for (const rim of rings.filter(r => r.kind === 'inner')) {
      if (!samples(rim).some(p => pointInPolygon(p, outer))) {
        throw new BrepError('GEOMETRY', `Direct edit left inner loop ${rim.id} outside its supporting face ${face.name ?? face.id}`);
      }
    }
  }
  return check;
}

// ---- 4. Unified Direct Move / Offset / Rotate Faces ----

/**
 * Direct-modeling face manipulation entry point supporting:
 * - `'offset'`: outward normal offset on planar faces or radial offset on cylindrical holes/bosses.
 * - `'translate'`: direct translation of planar faces or full cylindrical features (with optional coaxial expansion).
 * - `'rotate'`: direct rotation of selected faces around a pivot and axis.
 */
export function directMoveFaces(
  brep: Brep,
  spec: DirectMoveFaceSpec,
  id = 'direct_move_face',
): DirectModelingResult {
  const idx = buildAdjacencyIndex(brep);
  const volBefore = safeVolume(brep);

  if (spec.mode === 'offset') {
    const selectedIds = resolveFaceSelection(brep, spec.faces, true, idx);
    if (selectedIds.size === 0) {
      throw new BrepError('INPUT', 'SELECTION: select at least one face to offset');
    }
    const geos = [...selectedIds].map(fid => idx.faceGeo.get(fid));
    if (geos.every(g => g?.kind === 'cylinder')) {
      const c0 = geos[0] as Extract<FaceGeometry, { kind: 'cylinder' }>;
      // Outward normal offset: for boss (out=+1), positive offset increases radius; for hole (out=-1), positive outward normal shrinks bore radius.
      const targetR = c0.r + c0.out * spec.distanceMM;
      return resizeCylindricalFeature(brep, spec.faces, targetR, id);
    }
    if (geos.every(g => g?.kind === 'plane')) {
      const p0 = geos[0] as Extract<FaceGeometry, { kind: 'plane' }>;
      const allCoplanar = geos.every(g => g?.kind === 'plane' && dot(g.n, p0.n) > 0.999);
      const moved = allCoplanar
        ? transformFaceBrep(brep, { faces: spec.faces, mode: 'translate', offset: scale(p0.n, spec.distanceMM) }, id)
        : transformFaceBrep(brep, { faces: spec.faces, mode: 'normal-offset', distance: spec.distanceMM }, id);
      const volAfter = safeVolume(moved);
      return {
        brep: moved,
        operation: 'move-face',
        removedFaceNames: [],
        modifiedFaceNames: [...selectedIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
        volumeBeforeMM3: volBefore,
        volumeAfterMM3: volAfter,
        volumeDeltaMM3: volAfter - volBefore,
        check: checkDirectPlanarTrim(moved),
      };
    }
    throw new BrepError('GEOMETRY', 'CAPABILITY: offset requires uniformly planar or cylindrical faces');
  }

  const expand = spec.expandCoaxial ?? true;
  const selectedIds = resolveFaceSelection(brep, spec.faces, expand, idx);
  const resolvedNames = [...selectedIds].map(fid => idx.faceById.get(fid)!.name ?? fid);

  const moved = spec.mode === 'translate'
    ? transformFaceBrep(brep, { faces: resolvedNames, mode: 'translate', offset: spec.offset }, id)
    : transformFaceBrep(brep, { faces: resolvedNames, mode: 'rotate', pivot: spec.pivot, axis: spec.axis, angle: spec.angleDeg }, id);

  const volAfter = safeVolume(moved);
  return {
    brep: moved,
    operation: 'move-face',
    removedFaceNames: [],
    modifiedFaceNames: resolvedNames,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: checkDirectPlanarTrim(moved),
  };
}

// ---- 5. Unblend -> Move/Offset -> Auto-Reblend Pipeline ----

function ensureNamedFacesAndEdges(brep: Brep): Brep {
  const needsFaceNames = brep.faces.some(f => !f.name);
  const needsEdgeNames = brep.edges.some(e => !e.name);
  if (!needsFaceNames && !needsEdgeNames) return brep;
  return {
    ...brep,
    faces: needsFaceNames
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `face_${i}` }))
      : brep.faces,
    edges: needsEdgeNames
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `edge_${i}` }))
      : brep.edges,
  };
}

function findSharedSharpEdgeBetweenSupports(
  brep: Brep,
  supportFaceNames: readonly [string, string],
  supportNormals: readonly [Point, Point],
): string | null {
  const idx = buildAdjacencyIndex(brep);
  const findFaceByNameOrNormal = (targetName: string, targetNormal: Point, excludeId?: string): BrepFace | null => {
    const byName = brep.faces.find(
      f => f.id !== excludeId && (f.name === targetName || f.id === targetName || stableFaceName(f) === targetName),
    );
    if (byName) return byName;
    // Geometric normal fallback for history-free solids after topological rebuilds
    let best: BrepFace | null = null;
    let bestDot = 0.995;
    for (const f of brep.faces) {
      if (f.id === excludeId) continue;
      const g = idx.faceGeo.get(f.id);
      if (g?.kind === 'plane') {
        const d = dot(g.n, targetNormal);
        if (d > bestDot) {
          bestDot = d;
          best = f;
        }
      }
    }
    return best;
  };

  const faceA = findFaceByNameOrNormal(supportFaceNames[0], supportNormals[0]);
  if (!faceA) return null;
  const faceB = findFaceByNameOrNormal(supportFaceNames[1], supportNormals[1], faceA.id);
  if (!faceB) return null;

  const faceAEdges = new Set((idx.faceEdges.get(faceA.id) ?? []).map(e => e.id));
  for (const ed of idx.faceEdges.get(faceB.id) ?? []) {
    if (faceAEdges.has(ed.id)) {
      return ed.name ?? ed.id;
    }
  }
  return null;
}

/**
 * Full history-free direct-modeling loop:
 * 1. Recognizes adjacent G1/G2 edge fillets and chamfers touching the moved face(s) via AAG.
 * 2. Records each blend's radius/width, support faces, normals, and G1/G2 continuity.
 * 3. Unblends all affected fillets/chamfers back to a valid sharp manifold (`checkBrep().valid === true`).
 * 4. Applies the direct face offset/translate/rotate edit on the sharp solid.
 * 5. Automatically reblends the moved sharp edge(s) with the recorded G1/G2 continuity and size.
 */
export function directMoveFacesWithAutoReblend(
  brep: Brep,
  spec: DirectMoveFaceSpec,
  options: DirectAutoReblendOptions = {},
): DirectAutoReblendResult {
  const opId = options.id ?? 'direct_auto_reblend';
  const g2Tension = options.g2Tension ?? 0.5;
  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    throw new BrepError('INPUT', `PARAMETER: g2Tension must lie in (0, 1) (got ${g2Tension})`);
  }

  const working = ensureNamedFacesAndEdges(brep);
  const volBefore = safeVolume(working);
  const idx0 = buildAdjacencyIndex(working);
  const movedIds0 = resolveFaceSelection(working, spec.faces, true, idx0);
  const movedNames0 = new Set([...movedIds0].map(fid => stableFaceName(idx0.faceById.get(fid)!)));

  const rec = recognizeDirectFeatures(working);
  const explicitSet = options.blendFeatureIds ? new Set(options.blendFeatureIds) : null;

  const affectedBlends: ReblendBlendRecord[] = [];
  for (const feat of rec.features) {
    if (feat.kind !== 'fillet' && feat.kind !== 'chamfer') continue;
    if (feat.supportFaceNames.length !== 2) continue;
    // Check if blend touches any moved face (either as a support face or as an end-cap face)
    const neighborFaceNames = new Set<string>(feat.supportFaceNames);
    for (const fid of feat.faceIds) {
      for (const nbId of idx0.faceNeighbors.get(fid) ?? []) {
        neighborFaceNames.add(stableFaceName(idx0.faceById.get(nbId)!));
      }
    }
    const touchesMoved = [...movedNames0].some(mn => neighborFaceNames.has(mn));
    if (explicitSet ? !explicitSet.has(feat.id) : !touchesMoved) continue;

    const supFace0 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[0] || f.id === feat.supportFaceNames[0]);
    const supFace1 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[1] || f.id === feat.supportFaceNames[1]);
    const g0 = supFace0 ? idx0.faceGeo.get(supFace0.id) : undefined;
    const g1 = supFace1 ? idx0.faceGeo.get(supFace1.id) : undefined;
    if (!g0 || g0.kind !== 'plane' || !g1 || g1.kind !== 'plane') continue;

    const sizeMM = feat.kind === 'fillet' ? (feat.radiusMM ?? 0) : (feat.widthMM ?? 0);
    if (!(sizeMM > 1e-4)) continue;

    affectedBlends.push({
      featureId: feat.id,
      kind: feat.kind,
      continuity: feat.kind === 'fillet' ? (options.continuityOverride ?? feat.continuity ?? 'G1') : 'G1',
      sizeMM,
      supportFaceNames: [feat.supportFaceNames[0], feat.supportFaceNames[1]],
      supportNormals: [g0.n, g1.n],
      faceNames: [...feat.faceNames],
      ...(feat.convexity ? { convexity: feat.convexity } : {}),
    });
  }

  // Step 1: Unblend connected groups of affected blends atomically to recover a sharp closed manifold
  const loopById0 = new Map(working.loops.map(l => [l.id, l]));
  const coedgeById0 = new Map(working.coedges.map(c => [c.id, c]));
  const edgeById0 = new Map(working.edges.map(e => [e.id, e]));
  const faceVerts0 = new Map<string, Set<string>>();
  for (const f of working.faces) {
    const vSet = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById0.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById0.get(cid);
        const edge = co ? edgeById0.get(co.edge) : undefined;
        if (edge) {
          vSet.add(edge.vertices[0]);
          vSet.add(edge.vertices[1]);
        }
      }
    }
    faceVerts0.set(f.id, vSet);
  }
  const faceIdByStable0 = new Map(working.faces.map(f => [stableFaceName(f), f.id]));
  const blendVertSets0 = affectedBlends.map(b => {
    const verts = new Set<string>();
    for (const fn of b.faceNames) {
      const fid = faceIdByStable0.get(fn) ?? fn;
      for (const v of faceVerts0.get(fid) ?? []) verts.add(v);
    }
    return verts;
  });
  const unblendParent = affectedBlends.map((_, idx) => idx);
  const findUnblendRoot = (x: number): number => {
    while (unblendParent[x] !== x) {
      unblendParent[x] = unblendParent[unblendParent[x]];
      x = unblendParent[x];
    }
    return x;
  };
  for (let i = 0; i < affectedBlends.length; i++) {
    for (let j = i + 1; j < affectedBlends.length; j++) {
      let shares = false;
      for (const v of blendVertSets0[i]) {
        if (blendVertSets0[j].has(v)) { shares = true; break; }
      }
      if (shares) {
        const ri = findUnblendRoot(i), rj = findUnblendRoot(j);
        if (ri !== rj) unblendParent[rj] = ri;
      }
    }
  }
  const unblendGroups = new Map<number, ReblendBlendRecord[]>();
  for (let i = 0; i < affectedBlends.length; i++) {
    const r = findUnblendRoot(i);
    let grp = unblendGroups.get(r);
    if (!grp) { grp = []; unblendGroups.set(r, grp); }
    grp.push(affectedBlends[i]);
  }

  let sharpBrep = working;
  let unblendSeq = 0;
  for (const grp of unblendGroups.values()) {
    const grpFaceNames = [...new Set(grp.flatMap(b => b.faceNames))];
    const unb = deleteFacesAndHeal(sharpBrep, grpFaceNames, {
      id: `${opId}_unblend_${unblendSeq++}`,
      expandCoaxial: false,
    });
    sharpBrep = ensureNamedFacesAndEdges(unb.brep);
  }
  const sharpIntermediateCheck = checkBrep(sharpBrep, { strict: true });
  if (!sharpIntermediateCheck.valid) {
    throw new BrepError('GEOMETRY', `Direct auto-reblend sharp intermediate failed strict check: ${sharpIntermediateCheck.issues[0] ?? 'unknown'}`);
  }

  // Step 2: Move / offset / rotate the target face(s) on the sharp healed B-rep
  const movedSpec: DirectMoveFaceSpec = {
    ...spec,
    faces: [...movedNames0],
  };
  const movedRes = directMoveFaces(sharpBrep, movedSpec, `${opId}_move`);
  const movedSharpCheck = movedRes.check;
  let currentBrep = ensureNamedFacesAndEdges(movedRes.brep);

  // Step 3: Auto-reblend recorded blends grouped by matching (kind, sizeMM, continuity) so
  // adjacent corners and closed loops re-fillet/re-chamfer cleanly in one pass.
  const reblendedEdgeNames: string[] = [];
  const restoredContinuities: ('G1' | 'G2' | 'chamfer')[] = [];

  const reblendGroups: {
    readonly key: string;
    readonly kind: 'fillet' | 'chamfer';
    readonly sizeMM: number;
    readonly continuity: 'G1' | 'G2';
    readonly items: ReblendBlendRecord[];
  }[] = [];
  const reblendByKey = new Map<string, (typeof reblendGroups)[number]>();
  for (const b of affectedBlends) {
    const key = `${b.kind}:${b.sizeMM.toFixed(6)}:${b.continuity}`;
    let grp = reblendByKey.get(key);
    if (!grp) {
      grp = { key, kind: b.kind, sizeMM: b.sizeMM, continuity: b.continuity, items: [] };
      reblendByKey.set(key, grp);
      reblendGroups.push(grp);
    }
    grp.items.push(b);
  }

  let reblendSeq = 0;
  for (const grp of reblendGroups) {
    const finishOpts = grp.kind === 'fillet' && grp.continuity === 'G2'
      ? { shape: { kind: 'g2' as const, tension: g2Tension } }
      : {};
    const resolvedEdges: string[] = [];
    for (const b of grp.items) {
      const edgeName = findSharedSharpEdgeBetweenSupports(currentBrep, b.supportFaceNames, b.supportNormals);
      if (!edgeName) {
        throw new BrepError(
          'GEOMETRY',
          `AUTO_REBLEND: support faces [${b.supportFaceNames.join(', ')}] no longer share a sharp edge after face move`,
        );
      }
      if (!resolvedEdges.includes(edgeName)) resolvedEdges.push(edgeName);
    }
    try {
      currentBrep = ensureNamedFacesAndEdges(
        finishBrepEdges(currentBrep, resolvedEdges, grp.sizeMM, grp.kind, `${opId}_reblend_${reblendSeq++}`, finishOpts),
      );
      for (let k = 0; k < grp.items.length; k++) {
        reblendedEdgeNames.push(resolvedEdges[Math.min(k, resolvedEdges.length - 1)]);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    } catch (batchErr) {
      if (grp.items.length <= 1) throw batchErr;
      for (const b of grp.items) {
        const edgeName = findSharedSharpEdgeBetweenSupports(currentBrep, b.supportFaceNames, b.supportNormals);
        if (!edgeName) {
          throw new BrepError(
            'GEOMETRY',
            `AUTO_REBLEND: support faces [${b.supportFaceNames.join(', ')}] no longer share a sharp edge after face move`,
          );
        }
        currentBrep = ensureNamedFacesAndEdges(
          finishBrepEdges(currentBrep, [edgeName], grp.sizeMM, grp.kind, `${opId}_reblend_${reblendSeq++}`, finishOpts),
        );
        reblendedEdgeNames.push(edgeName);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    }
  }

  const finalCheck = checkBrep(currentBrep, { strict: true });
  if (!finalCheck.valid) {
    throw new BrepError('GEOMETRY', `Direct auto-reblend final solid failed strict check: ${finalCheck.issues[0] ?? 'unknown'}`);
  }
  const finalBrep = attachOperationLineage(currentBrep, [brep], opId, 'move-face-auto-reblend');
  const volAfter = safeVolume(finalBrep);

  return {
    brep: finalBrep,
    operation: 'move-face-auto-reblend',
    unblendedBlends: affectedBlends,
    reblendedEdgeNames,
    restoredContinuities,
    sharpIntermediateCheck,
    movedSharpCheck,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: finalCheck,
  };
}

// ---- 6. Direct Edge Drag Classification & Direct Edge Manipulation ----

interface DirectConeGeometry {
  readonly apex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
}

const SLIDE_CONE_MAX_RAD = (18 * Math.PI) / 180;
const TANGENT_CHAIN_COS_MIN = Math.cos((2 * Math.PI) / 180);
const REACH_SAMPLE_FRACTIONS: readonly number[] = Object.freeze([0.1, 0.5, 0.9]);

function sameConeCarrier(a: DirectConeGeometry, b: DirectConeGeometry, tol: number): boolean {
  return a.out === b.out
    && len(cross(a.a, b.a)) < 1e-5
    && dot(a.a, b.a) > 0
    && Math.abs(a.slope - b.slope) < 1e-5
    && len(sub(a.apex, b.apex)) <= Math.max(1e-4, 10 * tol);
}

function faceOutwardNormalEx(face: BrepFace, g: FaceGeometry, cone: DirectConeGeometry | null, pt: Point): Point | null {
  const analytic = faceOutwardNormalAt(g, pt);
  if (analytic) return analytic;
  if (cone) {
    const d = sub(pt, cone.apex);
    const rad = sub(d, scale(cone.a, dot(d, cone.a)));
    const rl = len(rad);
    if (rl > 1e-12) {
      const er = scale(rad, 1 / rl);
      const n = sub(scale(er, Math.cos(cone.halfAngle)), scale(cone.a, Math.sin(cone.halfAngle)));
      return scale(unit(n), cone.out);
    }
  }
  return surfaceNormalNearPoint(face, pt);
}

function stableEdgeName(e: BrepEdge): string {
  return e.name ?? (e.id.split('/').pop() ?? e.id);
}

function resolveEdgeByName(brep: Brep, edgeName: string): BrepEdge {
  if (typeof edgeName !== 'string' || !edgeName.trim()) {
    throw new BrepError('INPUT', 'SELECTION: [DIRECT_EDGE_INPUT] edgeName must be a non-empty string');
  }
  const exact = brep.edges.filter(e => e.name === edgeName || e.id === edgeName);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_AMBIGUOUS] edge name "${edgeName}" matched ${exact.length} edges`);
  }
  const bySuffix = brep.edges.filter(e => (e.id.split('/').pop() ?? e.id) === edgeName);
  if (bySuffix.length === 1) return bySuffix[0];
  const byBase = brep.edges.filter(e => (e.name ?? '').split('#')[0] === edgeName);
  if (byBase.length === 1) return byBase[0];
  throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_NOT_FOUND] no unique edge named "${edgeName}"`);
}

function sampleEdgePointAndTangent(edge: BrepEdge, frac = 0.5): { readonly point: Point; readonly tangent: Point } {
  const [t0, t1] = curveDomain(edge.curve);
  const clamped = Math.min(0.99, Math.max(0.01, frac));
  const t = t0 + (t1 - t0) * clamped;
  const point = evaluateCurve(edge.curve, t);
  if (edge.curve.degree === 1 && edge.curve.controlPoints.length === 2) {
    const chord = sub(edge.curve.controlPoints[1], edge.curve.controlPoints[0]);
    const l = len(chord);
    if (l > 1e-12) return { point, tangent: scale(chord, 1 / l) };
  }
  const h = Math.max(1e-6 * (t1 - t0), 1e-7);
  const ta = Math.max(t0, t - h);
  const tb = Math.min(t1, t + h);
  const diff = sub(evaluateCurve(edge.curve, tb), evaluateCurve(edge.curve, ta));
  const dLen = len(diff);
  if (!(dLen > 1e-12)) {
    throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] edge "${stableEdgeName(edge)}" has zero tangent length`);
  }
  return { point, tangent: scale(diff, 1 / dLen) };
}

function edgeEndpointTangentOutward(edge: BrepEdge, vertexId: string): Point | null {
  const [t0, t1] = curveDomain(edge.curve);
  const h = Math.max(1e-5 * (t1 - t0), 1e-6);
  if (edge.vertices[0] === vertexId) {
    const d = sub(evaluateCurve(edge.curve, Math.min(t1, t0 + h)), evaluateCurve(edge.curve, t0));
    return len(d) > 1e-12 ? unit(d) : null;
  }
  if (edge.vertices[1] === vertexId) {
    const d = sub(evaluateCurve(edge.curve, Math.max(t0, t1 - h)), evaluateCurve(edge.curve, t1));
    return len(d) > 1e-12 ? unit(d) : null;
  }
  return null;
}

interface IncidentEdgeFaceInfo {
  readonly face: BrepFace;
  readonly name: string;
  readonly geo: FaceGeometry;
  readonly cone: DirectConeGeometry | null;
  readonly normal: Point;
  /** Unit tangent lying in `face`, perpendicular to edge tangent, pointing into the interior of `face`. */
  readonly inward: Point;
  readonly coedge: BrepCoedge;
}

function incidentFacesOnEdge(
  edge: BrepEdge,
  point: Point,
  tangent: Point,
  idx: BrepAdjacencyIndex,
): readonly [IncidentEdgeFaceInfo, IncidentEdgeFaceInfo] {
  const coedges = idx.edgeCoedges.get(edge.id) ?? [];
  const infos: IncidentEdgeFaceInfo[] = [];
  const seenFaceIds = new Set<string>();
  for (const co of coedges) {
    const lp = idx.loopById.get(co.loop);
    if (!lp || seenFaceIds.has(lp.face)) continue;
    const face = idx.faceById.get(lp.face);
    if (!face) continue;
    seenFaceIds.add(face.id);
    const geo = idx.faceGeo.get(face.id) ?? { kind: 'other' };
    const cone = geo.kind === 'other' ? readDirectConeGeometry(face, idx.scaleMM) : null;
    const normal = faceOutwardNormalEx(face, geo, cone, point);
    if (!normal) {
      throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_NORMAL] unable to evaluate outward normal on face "${stableFaceName(face)}"`);
    }
    const tCo = co.sense === 'forward' ? tangent : scale(tangent, -1);
    const rawW = cross(normal, tCo);
    const wLen = len(rawW);
    if (!(wLen > 1e-9)) {
      throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] degenerate coedge frame on face "${stableFaceName(face)}"`);
    }
    infos.push({
      face,
      name: stableFaceName(face),
      geo,
      cone,
      normal,
      inward: scale(rawW, 1 / wLen),
      coedge: co,
    });
  }
  if (infos.length !== 2) {
    throw new BrepError(
      'GEOMETRY',
      `SELECTION: [DIRECT_EDGE_NONMANIFOLD] edge "${stableEdgeName(edge)}" has ${infos.length} distinct incident faces (expected 2)`,
    );
  }
  return [infos[0], infos[1]];
}

/**
 * Estimate how far `edge` can advance across `face` along unit direction `dir` (pointing into `face`)
 * before colliding with an opposing boundary edge, inner hole loop, or curved surface limit.
 */
function estimateEdgeFaceReach(
  face: BrepFace,
  geo: FaceGeometry,
  cone: DirectConeGeometry | null,
  edge: BrepEdge,
  midpoint: Point,
  edgeTangent: Point,
  dir: Point,
  idx: BrepAdjacencyIndex,
): number {
  const ownVerts = new Set(edge.vertices);
  const tol = Math.max(1e-5, 10 * idx.tol);

  if (geo.kind === 'cylinder') {
    if (Math.abs(dot(dir, geo.a)) > 0.7) {
      let maxAxial = 0;
      for (const ed of idx.faceEdges.get(face.id) ?? []) {
        if (ed.id === edge.id) continue;
        const [t0, t1] = curveDomain(ed.curve);
        for (const f of REACH_SAMPLE_FRACTIONS) {
          const d = dot(sub(evaluateCurve(ed.curve, t0 + (t1 - t0) * f), midpoint), dir);
          if (d > maxAxial) maxAxial = d;
        }
      }
      return maxAxial > tol ? maxAxial : geo.r;
    }
    return geo.r;
  }

  if (cone) {
    let minReach = Infinity;
    const axialDir = dot(dir, cone.a);
    const curZ = dot(sub(midpoint, cone.apex), cone.a);
    if (axialDir < -1e-6 && curZ > tol) {
      // Moving toward the cone apex along the ruling: distance until apex pinch.
      minReach = Math.min(minReach, curZ / (-axialDir));
    }
    for (const ed of idx.faceEdges.get(face.id) ?? []) {
      if (ed.id === edge.id || ed.vertices.some(v => ownVerts.has(v))) continue;
      const [t0, t1] = curveDomain(ed.curve);
      for (const f of REACH_SAMPLE_FRACTIONS) {
        const d = dot(sub(evaluateCurve(ed.curve, t0 + (t1 - t0) * f), midpoint), dir);
        if (d > tol) minReach = Math.min(minReach, d);
      }
    }
    return Number.isFinite(minReach) ? minReach : Math.max(1, curZ);
  }

  // Planar or general face: measure minimum positive distance along `dir` to opposing outer & inner loop edges.
  const straight = isStraightLineCurve(edge.curve, Math.max(1e-3, 10 * idx.tol));
  const tMin = straight ? Math.min(dot(sub(straight.p0, midpoint), edgeTangent), dot(sub(straight.p1, midpoint), edgeTangent)) : -Infinity;
  const tMax = straight ? Math.max(dot(sub(straight.p0, midpoint), edgeTangent), dot(sub(straight.p1, midpoint), edgeTangent)) : Infinity;

  let minDist = Infinity;
  let maxDist = 0;
  for (const lid of face.loops) {
    const lp = idx.loopById.get(lid);
    if (!lp) continue;
    const isInner = lp.kind === 'inner';
    for (const cid of lp.coedges) {
      const co = idx.coedgeById.get(cid);
      if (!co) continue;
      const other = idx.edgeById.get(co.edge);
      if (!other || other.id === edge.id) continue;
      const sharesEndpoint = !isInner && other.vertices.some(v => ownVerts.has(v));
      const [t0, t1] = curveDomain(other.curve);
      const steps = other.curve.degree === 1 && other.curve.controlPoints.length === 2 ? 4 : 16;
      for (let s = 0; s <= steps; s++) {
        const pt = evaluateCurve(other.curve, t0 + ((t1 - t0) * s) / steps);
        const rel = sub(pt, midpoint);
        const along = dot(rel, dir);
        if (along <= tol) continue;
        if (along > maxDist) maxDist = along;
        if (sharesEndpoint) continue;
        if (straight) {
          const lateral = dot(rel, edgeTangent);
          if (lateral < tMin - tol || lateral > tMax + tol) continue;
        }
        if (along < minDist) minDist = along;
      }
    }
  }
  if (Number.isFinite(minDist)) return minDist;
  if (maxDist > tol) return maxDist;
  return Math.max(1, idx.scaleMM);
}

/** Check whether sliding `targetFace` in direction `slideAxis` converges onto an adjacent cone's apex. */
function coneApexPinchLimit(
  targetFaceId: string,
  slideAxis: Point,
  midpoint: Point,
  idx: BrepAdjacencyIndex,
): number {
  let limit = Infinity;
  const tol = Math.max(1e-5, 10 * idx.tol);
  const candidates = new Set<string>([targetFaceId, ...(idx.faceNeighbors.get(targetFaceId) ?? [])]);
  for (const fid of candidates) {
    const face = idx.faceById.get(fid);
    if (!face) continue;
    const g = idx.faceGeo.get(fid);
    if (g && g.kind !== 'other') continue;
    const cone = readDirectConeGeometry(face, idx.scaleMM);
    if (!cone) continue;
    const axialStep = dot(slideAxis, cone.a);
    const curZ = dot(sub(midpoint, cone.apex), cone.a);
    if (axialStep < -1e-6 && curZ > tol) {
      limit = Math.min(limit, curZ / (-axialStep));
    }
  }
  return limit;
}

/**
 * Pure geometric classifier for interactive 3D edge dragging:
 * maps `(brep, edgeName, dragVec)` to `'fillet'` (inward bisector), `'chamfer'` (outward/bevel bisector),
 * `'slide-face'` (parallel translation of opposing adjacent face along host face), or `'tilt-face'`
 * (pivoted planar/angled face move), returning `{ intent, targetFace, slideAxis, maxSafeDistance, dihedralDeg }`
 * plus local frame metadata.
 */
export function classifyEdgeDrag(
  brep: Brep,
  edgeName: string,
  dragVec: Point,
  options: ClassifyEdgeDragOptions = {},
): EdgeDragClassification {
  if (!Array.isArray(dragVec) || dragVec.length !== 3 || dragVec.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] dragVec must be a finite 3D vector [dx, dy, dz]');
  }
  const dragLen = len(dragVec);
  if (!(dragLen > 1e-12)) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] dragVec must be nonzero');
  }

  const idx = buildAdjacencyIndex(brep);
  const edge = resolveEdgeByName(brep, edgeName);
  const { point: midpoint, tangent: edgeTangent } = sampleEdgePointAndTangent(edge, options.sampleFraction ?? 0.5);
  const [infoA, infoB] = incidentFacesOnEdge(edge, midpoint, edgeTangent, idx);
  const adjacentFaces: readonly [string, string] = [infoA.name, infoB.name];

  // Interior dihedral angle & convexity
  const cosNormal = Math.max(-1, Math.min(1, dot(infoA.normal, infoB.normal)));
  const normalAngleDeg = (Math.acos(cosNormal) * 180) / Math.PI;
  const convexityScore = 0.5 * (dot(infoA.inward, infoB.normal) + dot(infoB.inward, infoA.normal));
  let convexity: 'convex' | 'concave' | 'smooth';
  let dihedralDeg: number;
  if (normalAngleDeg < 0.5 || Math.abs(convexityScore) < 1e-4) {
    convexity = 'smooth';
    dihedralDeg = 180;
  } else if (convexityScore < 0) {
    convexity = 'convex';
    dihedralDeg = 180 - normalAngleDeg;
  } else {
    convexity = 'concave';
    dihedralDeg = 180 + normalAngleDeg;
  }

  // Project drag vector into the plane perpendicular to the edge tangent.
  const dPerp = sub(dragVec, scale(edgeTangent, dot(dragVec, edgeTangent)));
  const perpLen = len(dPerp);
  const reachA = estimateEdgeFaceReach(infoA.face, infoA.geo, infoA.cone, edge, midpoint, edgeTangent, infoA.inward, idx);
  const reachB = estimateEdgeFaceReach(infoB.face, infoB.geo, infoB.cone, edge, midpoint, edgeTangent, infoB.inward, idx);
  const outwardBound = Math.max(100, 10 * idx.scaleMM);

  // Degenerate drag nearly parallel to edge tangent -> fall back to sliding along the first host face.
  if (perpLen <= 1e-6 * dragLen) {
    const slideAxis = infoA.inward;
    const maxSafe = Math.min(reachA, coneApexPinchLimit(infoB.face.id, slideAxis, midpoint, idx));
    return {
      intent: 'slide-face',
      targetFace: infoB.name,
      hostFace: infoA.name,
      adjacentFaces,
      slideAxis,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  const uDrag = scale(dPerp, 1 / perpLen);

  // Smooth tangent edge: cannot fillet/chamfer; classify into slide-face vs tilt-face.
  if (convexity === 'smooth') {
    const alignW = Math.abs(dot(uDrag, infoA.inward));
    if (alignW >= Math.cos((30 * Math.PI) / 180)) {
      const sign = dot(uDrag, infoA.inward) >= 0 ? 1 : -1;
      const slideAxis = scale(infoA.inward, sign);
      const target = infoB;
      const host = infoA;
      const baseMax = sign > 0 ? reachA : (infoB.geo.kind === 'plane' ? reachB : outwardBound);
      const maxSafe = Math.min(baseMax, coneApexPinchLimit(target.face.id, slideAxis, midpoint, idx));
      return {
        intent: 'slide-face',
        targetFace: target.name,
        hostFace: host.name,
        adjacentFaces,
        slideAxis,
        maxSafeDistance: Math.max(1e-4, maxSafe),
        dihedralDeg,
        convexity,
        midpoint,
        edgeTangent,
      };
    }
    const target = infoA.geo.kind === 'plane' ? infoA : infoB;
    const other = target === infoA ? infoB : infoA;
    const maxSafe = Math.min(
      target === infoA ? reachA : reachB,
      other === infoA ? reachA : reachB,
    );
    return {
      intent: 'tilt-face',
      targetFace: target.name,
      hostFace: null,
      adjacentFaces,
      slideAxis: uDrag,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Non-smooth edge: wA and wB span the 2D cross-section plane perpendicular to edgeTangent.
  const wA = infoA.inward;
  const wB = infoB.inward;
  const wedgeAngleRad = Math.acos(Math.max(-1, Math.min(1, dot(wA, wB))));
  const slideConeRad = Math.min(SLIDE_CONE_MAX_RAD, 0.35 * Math.min(wedgeAngleRad, Math.PI - wedgeAngleRad));
  const cosSlideCone = Math.cos(slideConeRad);

  const absDotA = Math.abs(dot(uDrag, wA));
  const absDotB = Math.abs(dot(uDrag, wB));
  if (absDotA >= cosSlideCone || absDotB >= cosSlideCone) {
    const alongA = absDotA >= absDotB;
    const host = alongA ? infoA : infoB;
    const target = alongA ? infoB : infoA;
    const hostW = host.inward;
    const sign = dot(uDrag, hostW) >= 0 ? 1 : -1;
    const slideAxis = scale(hostW, sign);
    const hostReach = alongA ? reachA : reachB;
    let maxSafe = sign > 0 ? hostReach : outwardBound;
    // If target is a cylinder and we slide radially inward toward its axis, cap by its radius.
    if (target.geo.kind === 'cylinder' && Math.abs(dot(slideAxis, target.geo.a)) < 0.3) {
      const radialToAxis = sub(target.geo.c, midpoint);
      const radialPerp = sub(radialToAxis, scale(target.geo.a, dot(radialToAxis, target.geo.a)));
      if (len(radialPerp) > 1e-9 && dot(slideAxis, unit(radialPerp)) > 0.5) {
        maxSafe = Math.min(maxSafe, target.geo.r * 0.95);
      }
    }
    maxSafe = Math.min(maxSafe, coneApexPinchLimit(target.face.id, slideAxis, midpoint, idx));
    return {
      intent: 'slide-face',
      targetFace: target.name,
      hostFace: host.name,
      adjacentFaces,
      slideAxis,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  const bSum = add(wA, wB);
  const inwardBisector = len(bSum) > 1e-9 ? unit(bSum) : unit(add(infoA.normal, infoB.normal));

  // On non-orthogonal edges (e.g. conical frustum rim or drafted prism), dragging straight along a planar face's
  // outward normal slides that planar face axially along the adjacent sloped/conical wall.
  if (Math.abs(dot(infoA.normal, infoB.normal)) > 0.05) {
    const cosNormalCone = Math.cos((12 * Math.PI) / 180);
    const bisectorAlign = Math.abs(dot(uDrag, inwardBisector));
    const planarCandidates = ([
      { target: infoA, host: infoB, hostReach: reachB },
      { target: infoB, host: infoA, hostReach: reachA },
    ] as const).filter(c => c.target.geo.kind === 'plane');
    let bestNormalMatch: (typeof planarCandidates)[number] | null = null;
    let bestNormalDot = cosNormalCone;
    for (const cand of planarCandidates) {
      const nd = Math.abs(dot(uDrag, cand.target.normal));
      if (nd >= bestNormalDot && nd > bisectorAlign + 1e-3) {
        bestNormalDot = nd;
        bestNormalMatch = cand;
      }
    }
    if (bestNormalMatch) {
      const sign = dot(uDrag, bestNormalMatch.target.normal) >= 0 ? 1 : -1;
      const slideAxis = scale(bestNormalMatch.target.normal, sign);
      const inwardAlongHost = dot(slideAxis, bestNormalMatch.host.inward) > 0;
      let maxSafe = inwardAlongHost
        ? bestNormalMatch.hostReach / Math.max(0.1, dot(slideAxis, bestNormalMatch.host.inward))
        : outwardBound;
      maxSafe = Math.min(maxSafe, coneApexPinchLimit(bestNormalMatch.target.face.id, slideAxis, midpoint, idx));
      return {
        intent: 'slide-face',
        targetFace: bestNormalMatch.target.name,
        hostFace: bestNormalMatch.host.name,
        adjacentFaces,
        slideAxis,
        maxSafeDistance: Math.max(1e-4, maxSafe),
        dihedralDeg,
        convexity,
        midpoint,
        edgeTangent,
      };
    }
  }

  // Solve uDrag = alpha * wA + beta * wB in the cross-section plane.
  const gAB = dot(wA, wB);
  const det = 1 - gAB * gAB;
  const rA = dot(uDrag, wA);
  const rB = dot(uDrag, wB);
  const alpha = det > 1e-12 ? (rA - gAB * rB) / det : rA;
  const beta = det > 1e-12 ? (rB - gAB * rA) / det : rB;

  const minLeg = Math.min(reachA, reachB);

  // Inward bisector quadrant (alpha > 0 && beta > 0) -> fillet (or chamfer when preferChamfer is set).
  if (alpha > 0 && beta > 0) {
    const intent: EdgeDragIntent = options.preferChamfer ? 'chamfer' : 'fillet';
    const halfInteriorRad = (Math.min(dihedralDeg, 360 - dihedralDeg) * Math.PI) / 360;
    let maxSafe = intent === 'fillet' ? minLeg * Math.tan(halfInteriorRad) : minLeg;
    for (const info of [infoA, infoB]) {
      if (info.geo.kind === 'cylinder') {
        maxSafe = Math.min(maxSafe, info.geo.r * 0.95);
      } else if (info.cone) {
        const rHere = info.cone.slope * Math.max(0, dot(sub(midpoint, info.cone.apex), info.cone.a));
        if (rHere > 1e-4) maxSafe = Math.min(maxSafe, rHere * 0.95);
      }
    }
    return {
      intent,
      targetFace: null,
      hostFace: null,
      adjacentFaces,
      slideAxis: inwardBisector,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Outward/bevel bisector quadrant (alpha < 0 && beta < 0) -> chamfer.
  if (alpha < 0 && beta < 0) {
    return {
      intent: 'chamfer',
      targetFace: null,
      hostFace: null,
      adjacentFaces,
      slideAxis: scale(inwardBisector, -1),
      maxSafeDistance: Math.max(1e-4, minLeg),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Cross-quadrants (alpha * beta < 0): oblique drag pivoting/tilting one adjacent face.
  const aPlanar = infoA.geo.kind === 'plane';
  const bPlanar = infoB.geo.kind === 'plane';
  let target: IncidentEdgeFaceInfo;
  if (aPlanar !== bPlanar) {
    target = aPlanar ? infoA : infoB;
  } else {
    const nScoreA = Math.abs(dot(uDrag, infoA.normal));
    const nScoreB = Math.abs(dot(uDrag, infoB.normal));
    if (Math.abs(nScoreA - nScoreB) > 1e-6) {
      target = nScoreA >= nScoreB ? infoA : infoB;
    } else {
      target = infoA.name <= infoB.name ? infoA : infoB;
    }
  }
  const maxSafe = Math.min(reachA, reachB, coneApexPinchLimit(target.face.id, uDrag, midpoint, idx));
  return {
    intent: 'tilt-face',
    targetFace: target.name,
    hostFace: null,
    adjacentFaces,
    slideAxis: uDrag,
    maxSafeDistance: Math.max(1e-4, maxSafe),
    dihedralDeg,
    convexity,
    midpoint,
    edgeTangent,
  };
}

function expandEdgeSelection(
  brep: Brep,
  seedEdges: readonly BrepEdge[],
  propagation: EdgeSelectionPropagation,
  idx: BrepAdjacencyIndex,
  hints: { readonly targetFace?: string; readonly directionHint?: Point },
): readonly BrepEdge[] {
  if (propagation === 'none') return seedEdges;

  if (propagation === 'face-loop') {
    const seedIds = new Set(seedEdges.map(e => e.id));
    // Collect loops containing at least one seed edge.
    interface CandidateLoop {
      readonly face: BrepFace;
      readonly loop: BrepLoop;
      readonly matchCount: number;
      readonly normalAlign: number;
      readonly perimeter: number;
    }
    const candidates: CandidateLoop[] = [];
    const targetFaceIds = hints.targetFace ? resolveFaceSelection(brep, [hints.targetFace], false, idx) : null;
    const hintUnit = hints.directionHint && len(hints.directionHint) > 1e-12 ? unit(hints.directionHint) : null;

    for (const f of brep.faces) {
      if (targetFaceIds && !targetFaceIds.has(f.id)) continue;
      const g = idx.faceGeo.get(f.id);
      const normalAlign = hintUnit && g?.kind === 'plane' ? Math.abs(dot(hintUnit, g.n)) : 0;
      for (const lid of f.loops) {
        const lp = idx.loopById.get(lid);
        if (!lp) continue;
        let matchCount = 0;
        let perimeter = 0;
        for (const cid of lp.coedges) {
          const co = idx.coedgeById.get(cid);
          if (!co) continue;
          const ed = idx.edgeById.get(co.edge);
          if (!ed) continue;
          if (seedIds.has(ed.id)) matchCount++;
          const [t0, t1] = curveDomain(ed.curve);
          perimeter += len(sub(evaluateCurve(ed.curve, t1), evaluateCurve(ed.curve, t0)));
        }
        if (matchCount > 0) {
          candidates.push({ face: f, loop: lp, matchCount, normalAlign, perimeter });
        }
      }
    }
    if (!candidates.length) return seedEdges;
    candidates.sort((a, b) => {
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      if (Math.abs(b.normalAlign - a.normalAlign) > 1e-4) return b.normalAlign - a.normalAlign;
      const aPlanar = idx.faceGeo.get(a.face.id)?.kind === 'plane' ? 1 : 0;
      const bPlanar = idx.faceGeo.get(b.face.id)?.kind === 'plane' ? 1 : 0;
      if (bPlanar !== aPlanar) return bPlanar - aPlanar;
      return a.perimeter - b.perimeter;
    });
    const bestLoop = candidates[0].loop;
    const result: BrepEdge[] = [];
    const seen = new Set<string>();
    for (const cid of bestLoop.coedges) {
      const co = idx.coedgeById.get(cid);
      if (!co) continue;
      const ed = idx.edgeById.get(co.edge);
      if (ed && !seen.has(ed.id)) {
        seen.add(ed.id);
        result.push(ed);
      }
    }
    return result.length > 0 ? result : seedEdges;
  }

  // propagation === 'tangent-chain'
  const vertexEdges = new Map<string, BrepEdge[]>();
  const edgeFaceSet = new Map<string, Set<string>>();
  for (const e of brep.edges) {
    for (const vid of e.vertices) {
      let list = vertexEdges.get(vid);
      if (!list) { list = []; vertexEdges.set(vid, list); }
      if (!list.includes(e)) list.push(e);
    }
    const fSet = new Set<string>();
    for (const co of idx.edgeCoedges.get(e.id) ?? []) {
      const lp = idx.loopById.get(co.loop);
      if (lp) fSet.add(lp.face);
    }
    edgeFaceSet.set(e.id, fSet);
  }

  const visited = new Set<string>(seedEdges.map(e => e.id));
  const ordered: BrepEdge[] = [...seedEdges];
  const queue: BrepEdge[] = [...seedEdges];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curFaces = edgeFaceSet.get(cur.id) ?? new Set<string>();
    for (const vid of cur.vertices) {
      const tCurOut = edgeEndpointTangentOutward(cur, vid);
      if (!tCurOut) continue;
      // Incoming tangent into `vid` along `cur` is `-tCurOut`.
      const tCurIn = scale(tCurOut, -1);
      for (const nb of vertexEdges.get(vid) ?? []) {
        if (visited.has(nb.id)) continue;
        const nbFaces = edgeFaceSet.get(nb.id) ?? new Set<string>();
        let sharesFace = false;
        for (const fid of curFaces) {
          if (nbFaces.has(fid)) { sharesFace = true; break; }
        }
        if (!sharesFace) continue;
        const tNbOut = edgeEndpointTangentOutward(nb, vid);
        if (!tNbOut) continue;
        if (dot(tCurIn, tNbOut) >= TANGENT_CHAIN_COS_MIN) {
          visited.add(nb.id);
          ordered.push(nb);
          queue.push(nb);
        }
      }
    }
  }
  return ordered;
}

function expandCoplanarAndCoaxialSiblings(brep: Brep, faceIds: ReadonlySet<string>, idx: BrepAdjacencyIndex): Set<string> {
  const expanded = new Set<string>(faceIds);
  const planeTol = Math.max(1e-4, 10 * idx.tol);
  const queue = [...faceIds];
  while (queue.length > 0) {
    const fid = queue.shift()!;
    const f = idx.faceById.get(fid);
    if (!f) continue;
    const g = idx.faceGeo.get(fid);
    if (g?.kind === 'plane') {
      for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
        if (expanded.has(nbId)) continue;
        const ng = idx.faceGeo.get(nbId);
        if (ng?.kind === 'plane' && dot(g.n, ng.n) > 0.99999 && Math.abs(dot(g.n, sub(ng.o, g.o))) <= planeTol) {
          expanded.add(nbId);
          queue.push(nbId);
        }
      }
    } else if (g?.kind === 'cylinder') {
      for (const other of brep.faces) {
        if (expanded.has(other.id)) continue;
        const og = idx.faceGeo.get(other.id);
        if (og?.kind === 'cylinder' && sameCylinderCarrier(g, og, idx.tol)) {
          expanded.add(other.id);
          queue.push(other.id);
        }
      }
    } else if (g?.kind === 'other') {
      const cn = readDirectConeGeometry(f, idx.scaleMM);
      if (cn) {
        for (const other of brep.faces) {
          if (expanded.has(other.id)) continue;
          const og = idx.faceGeo.get(other.id);
          if (og?.kind === 'other') {
            const ocn = readDirectConeGeometry(other, idx.scaleMM);
            if (ocn && sameConeCarrier(cn, ocn, idx.tol)) {
              expanded.add(other.id);
              queue.push(other.id);
            }
          }
        }
      }
    }
  }
  return expanded;
}

function segTouch2D(a: XY, b: XY, c: XY, d: XY, eps: number): boolean {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - eps || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - eps
    || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - eps || Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - eps) {
    return false;
  }
  const cr = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = cr(a, b, c), o2 = cr(a, b, d), o3 = cr(c, d, a), o4 = cr(c, d, b);
  return (o1 * o2 <= eps * eps) && (o3 * o4 <= eps * eps);
}

function rotatePointAroundAxis(p: Point, pivot: Point, axis: Point, angleDeg: number): Point {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const v = sub(p, pivot);
  const k = unit(axis);
  return add(pivot, add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c))));
}

function isCoplanarSplitEdge(
  edge: BrepEdge,
  infoA: IncidentEdgeFaceInfo,
  infoB: IncidentEdgeFaceInfo,
  tol: number,
): boolean {
  return edge.curve.degree === 1
    && edge.curve.controlPoints.length === 2
    && edge.vertices[0] !== edge.vertices[1]
    && infoA.geo.kind === 'plane'
    && infoB.geo.kind === 'plane'
    && dot(infoA.geo.n, infoB.geo.n) > 1 - 1e-6
    && Math.abs(dot(infoA.geo.n, sub(infoB.geo.o, infoA.geo.o))) <= Math.max(1e-4, 10 * tol);
}

function deformCoplanarSplitEdge(
  origBrep: Brep,
  working: Brep,
  edge: BrepEdge,
  infoA: IncidentEdgeFaceInfo,
  infoB: IncidentEdgeFaceInfo,
  rawP0: Point,
  rawP1: Point,
  resolvedEdgeNames: readonly string[],
  idx: BrepAdjacencyIndex,
  volBefore: number,
  id: string,
): DirectMoveEdgeResult {
  const [v0, v1] = edge.vertices;
  const newDirRaw = sub(rawP1, rawP0);
  if (!(len(newDirRaw) > 1e-9)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: [DIRECT_EDGE_DEGENERATE] split edge collapsed to zero length');
  }
  const newDir = unit(newDirRaw);
  const planeTol = Math.max(1e-5, 1e3 * idx.tol);
  const vById = new Map(working.vertices.map(v => [v.id, v]));

  // Map moved endpoints -> incident faces.
  const endpointFaces = new Map<string, BrepFace[]>([[v0, []], [v1, []]]);
  for (const f of working.faces) {
    let h0 = false;
    let h1 = false;
    for (const ed of idx.faceEdges.get(f.id) ?? []) {
      if (ed.vertices[0] === v0 || ed.vertices[1] === v0) h0 = true;
      if (ed.vertices[0] === v1 || ed.vertices[1] === v1) h1 = true;
    }
    if (h0) endpointFaces.get(v0)!.push(f);
    if (h1) endpointFaces.get(v1)!.push(f);
  }

  const movedPos = new Map<string, Point>();
  for (const [vid, rawP] of [[v0, rawP0], [v1, rawP1]] as const) {
    const sidePlanes: { o: Point; n: Point }[] = [];
    for (const f of endpointFaces.get(vid) ?? []) {
      if (f.id === infoA.face.id || f.id === infoB.face.id) continue;
      const g = idx.faceGeo.get(f.id);
      if (g?.kind !== 'plane') {
        throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] split-edge endpoint touches non-planar face "${stableFaceName(f)}"`);
      }
      if (!sidePlanes.some(q => len(sub(q.n, g.n)) < 1e-6 && Math.abs(dot(q.n, sub(q.o, g.o))) <= planeTol)) {
        sidePlanes.push({ o: g.o, n: g.n });
      }
    }
    let pt = rawP;
    if (sidePlanes.length === 1) {
      const s = sidePlanes[0];
      const d = dot(s.n, sub(rawP, s.o));
      if (Math.abs(d) > 1e-9) {
        const denom = dot(s.n, newDir);
        if (Math.abs(denom) < 1e-8) {
          throw new BrepError('GEOMETRY', 'PARAMETER: [DIRECT_EDGE_PARALLEL] split-edge move runs parallel to adjacent side wall');
        }
        pt = add(rawP, scale(newDir, -d / denom));
      }
    } else if (sidePlanes.length >= 2) {
      for (const s of sidePlanes) {
        if (Math.abs(dot(s.n, sub(rawP, s.o))) > planeTol) {
          throw new BrepError('GEOMETRY', 'CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] split-edge endpoint is constrained by multiple side walls');
        }
      }
    }
    movedPos.set(vid, pt);
  }

  const p0 = movedPos.get(v0)!;
  const p1 = movedPos.get(v1)!;
  const minEdgeLen = Math.max(1e-6, 10 * idx.tol, edge.tolerance);
  if (!(len(sub(p1, p0)) > minEdgeLen)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: [DIRECT_EDGE_DEGENERATE] split edge collapsed to zero length');
  }

  const newEdges: BrepEdge[] = [];
  const newEdgeMap = new Map<string, BrepEdge>();
  const changedEdgeIds = new Set<string>();
  for (const e of working.edges) {
    const m0 = movedPos.get(e.vertices[0]);
    const m1 = movedPos.get(e.vertices[1]);
    if (!m0 && !m1) {
      newEdges.push(e);
      newEdgeMap.set(e.id, e);
      continue;
    }
    if (e.curve.degree !== 1 || e.curve.controlPoints.length !== 2) {
      throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] split-edge endpoint touches curved edge "${stableEdgeName(e)}"`);
    }
    const ep0 = m0 ?? vById.get(e.vertices[0])!.point;
    const ep1 = m1 ?? vById.get(e.vertices[1])!.point;
    if (!(len(sub(ep1, ep0)) > Math.max(1e-6, 10 * idx.tol, e.tolerance))) {
      throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] edge "${stableEdgeName(e)}" collapsed to zero length`);
    }
    const updated: BrepEdge = { ...e, curve: lineCurve(e.curve.id, ep0, ep1) };
    changedEdgeIds.add(e.id);
    newEdges.push(updated);
    newEdgeMap.set(e.id, updated);
  }

  const newVertices = working.vertices.map(v => {
    const mp = movedPos.get(v.id);
    return mp ? { ...v, point: mp } : v;
  });

  const newFaces: BrepFace[] = [];
  const rebuiltSurf = new Map<string, Surface>();
  for (const f of working.faces) {
    const touched = (idx.faceEdges.get(f.id) ?? []).some(e => changedEdgeIds.has(e.id));
    if (!touched) {
      newFaces.push(f);
      continue;
    }
    const g = idx.faceGeo.get(f.id);
    if (g?.kind !== 'plane') {
      throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] adjacent face "${stableFaceName(f)}" is not planar`);
    }
    const loopPts: Point[] = [];
    for (const lid of f.loops) {
      for (const cid of idx.loopById.get(lid)!.coedges) {
        const ed = newEdgeMap.get(idx.coedgeById.get(cid)!.edge)!;
        for (const cp of ed.curve.controlPoints) loopPts.push(cp);
      }
    }

    let nPlane = g.n;
    let oPlane = g.o;
    const isSplitFace = f.id === infoA.face.id || f.id === infoB.face.id;
    if (isSplitFace && (Math.abs(dot(g.n, sub(p0, g.o))) > idx.tol * 10 || Math.abs(dot(g.n, sub(p1, g.o))) > idx.tol * 10)) {
      const eVec = sub(p1, p0);
      let bestCross: Point = [0, 0, 0];
      let bestLen = 0;
      for (const pt of loopPts) {
        const cr = cross(eVec, sub(pt, p0));
        const cl = len(cr);
        if (cl > bestLen) { bestLen = cl; bestCross = cr; }
      }
      if (!(bestLen > 1e-10)) {
        throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" collapsed after split-edge move`);
      }
      nPlane = dot(bestCross, g.n) >= 0 ? unit(bestCross) : scale(unit(bestCross), -1);
      oPlane = p0;
    }

    for (const pt of loopPts) {
      if (Math.abs(dot(nPlane, sub(pt, oPlane))) > planeTol) {
        throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] moving split edge would warp face "${stableFaceName(f)}" out of a plane`);
      }
    }

    // Validate 2D loop orientation, non-degeneracy, non-self-intersection, and hole containment.
    const e1 = unit(Math.abs(nPlane[0]) < 0.9 ? cross([1, 0, 0], nPlane) : cross([0, 1, 0], nPlane));
    const e2 = unit(cross(nPlane, e1));
    const ref3D = loopPts[0];
    let outer2D: XY[] | null = null;
    const holes2D: XY[][] = [];
    for (const lid of f.loops) {
      const lp = idx.loopById.get(lid)!;
      const pts: XY[] = [];
      for (const cid of lp.coedges) {
        const co = idx.coedgeById.get(cid)!;
        const ed = newEdgeMap.get(co.edge)!;
        const [t0, t1] = curveDomain(ed.curve);
        const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 1 : 8;
        for (let s = 0; s < steps; s++) {
          const u = co.sense === 'forward' ? t0 + ((t1 - t0) * s) / steps : t1 - ((t1 - t0) * s) / steps;
          const d = sub(evaluateCurve(ed.curve, u), ref3D);
          pts.push([dot(d, e1), dot(d, e2)]);
        }
      }
      if (pts.length < 3) {
        throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" loop became degenerate`);
      }
      let area2 = 0;
      let perim = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        area2 += a[0] * b[1] - b[0] * a[1];
        perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
      const orientedArea = lp.kind === 'outer' ? 0.5 * area2 : -0.5 * area2;
      if (!(perim > 0) || !(orientedArea > Math.max(1e-10, 0.5 * perim * Math.max(1e-6, 2 * idx.tol)))) {
        throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" became inverted or degenerate`);
      }
      const segEps = Math.max(1e-7, idx.tol);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        for (let j = i + 2; j < pts.length; j++) {
          if (i === 0 && j === pts.length - 1) continue;
          if (segTouch2D(a, b, pts[j], pts[(j + 1) % pts.length], segEps)) {
            throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" became self-intersecting`);
          }
        }
      }
      if (lp.kind === 'outer') outer2D = pts;
      else holes2D.push(pts);
    }
    if (outer2D && holes2D.length > 0) {
      const segEps = Math.max(1e-7, idx.tol);
      for (const h of holes2D) {
        for (let i = 0; i < h.length; i++) {
          if (!pointInPolygon(h[i], outer2D)) {
            throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" inner hole crossed outer boundary`);
          }
          const a = h[i];
          const b = h[(i + 1) % h.length];
          for (let j = 0; j < outer2D.length; j++) {
            if (segTouch2D(a, b, outer2D[j], outer2D[(j + 1) % outer2D.length], segEps)) {
              throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] face "${stableFaceName(f)}" inner hole touched outer boundary`);
            }
          }
        }
      }
    }

    const rawSurf = f.surface as Surface;
    const xHint = f.analytic?.kind === 'plane' ? f.analytic.xAxis : undefined;
    const surface = rebuildBilinearPlaneSurface(rawSurf.id, loopPts, oPlane, nPlane, xHint);
    const analytic = planeDescriptorFromBilinear(surface, 'forward');
    rebuiltSurf.set(f.id, surface);
    newFaces.push({ ...f, surface, sense: 'forward', analytic });
  }

  const newCoedges: BrepCoedge[] = working.coedges.map(co => {
    const faceId = idx.loopById.get(co.loop)!.face;
    const surf = rebuiltSurf.get(faceId);
    if (!surf) return co;
    const ed = newEdgeMap.get(co.edge)!;
    if (!co.pcurve && ed.curve.degree === 1 && ed.curve.controlPoints.length === 2) {
      return { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, `pc_${co.id.replace(/[^A-Za-z0-9_-]/g, '_')}`) };
    }
    return co.pcurve ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) } : co;
  });

  const rebuilt: Brep = { ...working, faces: newFaces, coedges: newCoedges, edges: newEdges, vertices: newVertices };
  const check = checkDirectPlanarTrim(rebuilt);
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] split-edge move produced invalid solid: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const volAfter = safeVolume(rebuilt);
  if (!(volAfter > 1e-12)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: [DIRECT_EDGE_DEGENERATE] split-edge move resulted in non-positive volume');
  }
  return {
    brep: attachOperationLineage(rebuilt, [origBrep], id, 'move-edge'),
    operation: 'move-edge',
    resolvedEdgeNames,
    movedFaceNames: [infoA.name, infoB.name],
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

function executeFaceMoveForEdges(
  brep: Brep,
  faceSpec: DirectMoveFaceSpec,
  resolvedEdgeNames: readonly string[],
  autoReblend: boolean,
  autoReblendOptions: DirectAutoReblendOptions | undefined,
  id: string,
): DirectMoveEdgeResult {
  if (autoReblend) {
    const res = directMoveFacesWithAutoReblend(brep, faceSpec, { ...autoReblendOptions, id });
    return {
      brep: res.brep,
      operation: 'move-edge-auto-reblend',
      resolvedEdgeNames,
      movedFaceNames: [...faceSpec.faces],
      volumeBeforeMM3: res.volumeBeforeMM3,
      volumeAfterMM3: res.volumeAfterMM3,
      volumeDeltaMM3: res.volumeDeltaMM3,
      check: res.check,
      unblendedBlends: res.unblendedBlends,
      reblendedEdgeNames: res.reblendedEdgeNames,
      restoredContinuities: res.restoredContinuities,
    };
  }

  const moved = directMoveFaces(brep, faceSpec, id);
  const tagged = attachOperationLineage(moved.brep, [brep], id, 'move-edge');
  return {
    brep: tagged,
    operation: 'move-edge',
    resolvedEdgeNames,
    movedFaceNames: moved.modifiedFaceNames,
    volumeBeforeMM3: moved.volumeBeforeMM3,
    volumeAfterMM3: moved.volumeAfterMM3,
    volumeDeltaMM3: moved.volumeDeltaMM3,
    check: moved.check,
  };
}

/**
 * Exact B-Rep direct edge manipulation translating, sliding, tilting, filleting, or chamfering
 * single edges, tangent chains, or multi-edge loops via `directMoveFaces` / `transformFaceBrep`
 * (supporting planar, cylindrical, and conical adjacent faces plus optional auto-reblend).
 */
export function directMoveEdges(
  brep: Brep,
  spec: DirectMoveEdgeSpec,
  id = 'direct_move_edge',
): DirectMoveEdgeResult {
  if (!Array.isArray(spec.edges) || spec.edges.length === 0) {
    throw new BrepError('INPUT', 'SELECTION: [DIRECT_EDGE_INPUT] directMoveEdges requires at least one edge name');
  }
  const working = ensureNamedFacesAndEdges(brep);
  const idx = buildAdjacencyIndex(working);
  const volBefore = safeVolume(working);

  // Resolve unique seed edges preserving caller order.
  const seedEdges: BrepEdge[] = [];
  const seenSeed = new Set<string>();
  for (const name of spec.edges) {
    const ed = resolveEdgeByName(working, name);
    if (!seenSeed.has(ed.id)) {
      seenSeed.add(ed.id);
      seedEdges.push(ed);
    }
  }

  const propagation: EdgeSelectionPropagation = spec.propagation ?? 'none';
  const directionHint: Point | undefined = spec.mode === 'translate'
    ? spec.offset
    : spec.mode === 'slide'
      ? spec.along
      : undefined;
  const targetFaceHint = spec.mode === 'translate' || spec.mode === 'slide' || spec.mode === 'tilt'
    ? spec.targetFace
    : undefined;

  const resolvedEdges = expandEdgeSelection(working, seedEdges, propagation, idx, {
    targetFace: targetFaceHint,
    directionHint,
  });
  const resolvedEdgeNames = resolvedEdges.map(stableEdgeName);

  // Modes 'fillet' and 'chamfer': delegate cleanly to exact B-Rep edge finisher.
  if (spec.mode === 'fillet' || spec.mode === 'chamfer') {
    const size = spec.mode === 'fillet' ? spec.radiusMM : spec.distanceMM;
    if (!Number.isFinite(size) || !(size > 0)) {
      throw new BrepError('INPUT', `PARAMETER: [DIRECT_EDGE_INPUT] ${spec.mode} size must be a finite positive number`);
    }
    const opts = spec.mode === 'fillet'
      ? (spec.shape ? { shape: { kind: 'g2' as const, tension: spec.shape.tension ?? 0.5 } } : {})
      : (spec.distance2MM !== undefined ? { distance2: spec.distance2MM } : {});
    const out = attachOperationLineage(
      finishBrepEdges(working, resolvedEdgeNames, size, spec.mode, id, opts),
      [brep],
      id,
      spec.mode === 'fillet' ? 'edge-fillet' : 'edge-chamfer',
    );
    const check = checkDirectPlanarTrim(out);
    const volAfter = safeVolume(out);
    const affectedFaces = new Set<string>();
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (lp) affectedFaces.add(stableFaceName(idx.faceById.get(lp.face)!));
      }
    }
    return {
      brep: out,
      operation: spec.mode === 'fillet' ? 'edge-fillet' : 'edge-chamfer',
      resolvedEdgeNames,
      movedFaceNames: [...affectedFaces],
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check,
    };
  }

  // Mode 'slide': resolve host face & opposing target face and translate target face (or radially resize cylinder).
  if (spec.mode === 'slide') {
    if (!Number.isFinite(spec.distanceMM) || spec.distanceMM === 0) {
      throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] slide distanceMM must be a finite nonzero number');
    }
    const primary = resolvedEdges[0];
    const { point: mid, tangent: tang } = sampleEdgePointAndTangent(primary, 0.5);
    const [infoA, infoB] = incidentFacesOnEdge(primary, mid, tang, idx);

    if (resolvedEdges.length === 1 && isCoplanarSplitEdge(primary, infoA, infoB, idx.tol)) {
      let slideAxis = infoA.inward;
      if (spec.targetFace) {
        const targetIds = resolveFaceSelection(working, [spec.targetFace], true, idx);
        const hostFace = targetIds.has(infoA.face.id) && !targetIds.has(infoB.face.id)
          ? infoB
          : targetIds.has(infoB.face.id) && !targetIds.has(infoA.face.id)
            ? infoA
            : null;
        if (!hostFace) {
          throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_INPUT] targetFace "${spec.targetFace}" is not uniquely incident to edge "${resolvedEdgeNames[0]}"`);
        }
        const sign = spec.along && len(spec.along) > 1e-12 && dot(spec.along, hostFace.inward) < 0 ? -1 : 1;
        slideAxis = scale(hostFace.inward, sign);
      } else if (spec.along && len(spec.along) > 1e-12) {
        const sign = dot(spec.along, infoA.inward) >= 0 ? 1 : -1;
        slideAxis = scale(infoA.inward, sign);
      }
      const delta = scale(slideAxis, spec.distanceMM);
      const [p0, p1] = primary.curve.controlPoints;
      return deformCoplanarSplitEdge(brep, working, primary, infoA, infoB, add(p0, delta), add(p1, delta), resolvedEdgeNames, idx, volBefore, id);
    }

    let host: IncidentEdgeFaceInfo;
    let target: IncidentEdgeFaceInfo;
    let slideAxis: Point;

    if (spec.targetFace) {
      const targetIds = resolveFaceSelection(working, [spec.targetFace], true, idx);
      if (targetIds.has(infoA.face.id) && !targetIds.has(infoB.face.id)) {
        target = infoA;
        host = infoB;
      } else if (targetIds.has(infoB.face.id) && !targetIds.has(infoA.face.id)) {
        target = infoB;
        host = infoA;
      } else {
        throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_INPUT] targetFace "${spec.targetFace}" is not uniquely incident to edge "${resolvedEdgeNames[0]}"`);
      }
      const sign = spec.along && len(spec.along) > 1e-12 && dot(spec.along, host.inward) < 0 ? -1 : 1;
      slideAxis = scale(host.inward, sign);
    } else if (spec.along && len(spec.along) > 1e-12) {
      const alongUnit = unit(spec.along);
      const aScore = Math.abs(dot(alongUnit, infoA.inward));
      const bScore = Math.abs(dot(alongUnit, infoB.inward));
      host = aScore >= bScore ? infoA : infoB;
      target = aScore >= bScore ? infoB : infoA;
      const sign = dot(alongUnit, host.inward) >= 0 ? 1 : -1;
      slideAxis = scale(host.inward, sign);
    } else {
      // Default: slide the first movable adjacent face along the other host face's inward direction.
      host = infoA.geo.kind === 'plane' ? infoA : infoB;
      target = host === infoA ? infoB : infoA;
      slideAxis = host.inward;
    }

    const offset = scale(slideAxis, spec.distanceMM);
    // If sliding a cylindrical wall radially along its planar cap, route to exact radial resize.
    if (target.geo.kind === 'cylinder' && Math.abs(dot(slideAxis, target.geo.a)) < 0.3 && resolvedEdges.length === 1) {
      const radVec = sub(mid, target.geo.c);
      const radPerp = sub(radVec, scale(target.geo.a, dot(radVec, target.geo.a)));
      if (len(radPerp) > 1e-9) {
        const dr = dot(offset, unit(radPerp));
        const newR = target.geo.r + dr;
        const resized = resizeCylindricalFeature(working, [target.name], newR, id);
        return {
          brep: attachOperationLineage(resized.brep, [brep], id, 'move-edge'),
          operation: 'move-edge',
          resolvedEdgeNames,
          movedFaceNames: resized.modifiedFaceNames,
          volumeBeforeMM3: resized.volumeBeforeMM3,
          volumeAfterMM3: resized.volumeAfterMM3,
          volumeDeltaMM3: resized.volumeDeltaMM3,
          check: resized.check,
        };
      }
    }

    // Collect all faces across the resolved edge chain that move with `target` (e.g. tangent chain walls).
    const faceIdsToMove = new Set<string>([target.face.id]);
    const hostPlane = host.geo.kind === 'plane' ? host.geo : null;
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (!lp || lp.face === host.face.id) continue;
        const g = idx.faceGeo.get(lp.face);
        if (hostPlane && g?.kind === 'plane' && Math.abs(dot(offset, g.n)) <= 1e-7 * len(offset)) continue;
        if (g?.kind === 'cylinder' && len(cross(offset, g.a)) <= 1e-7 * len(offset)) continue;
        faceIdsToMove.add(lp.face);
      }
    }
    const expanded = expandCoplanarAndCoaxialSiblings(working, faceIdsToMove, idx);
    const movedFaceNames = [...expanded].map(fid => stableFaceName(idx.faceById.get(fid)!));
    return executeFaceMoveForEdges(
      working,
      { faces: movedFaceNames, mode: 'translate', offset, expandCoaxial: true },
      resolvedEdgeNames,
      spec.autoReblend ?? false,
      spec.autoReblendOptions,
      id,
    );
  }

  // Mode 'tilt': rotate the target planar face about the hinge axis (defaulting to its far opposing boundary).
  if (spec.mode === 'tilt') {
    if (!Number.isFinite(spec.angleDeg) || spec.angleDeg === 0) {
      throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] tilt angleDeg must be a finite nonzero number');
    }
    const primary = resolvedEdges[0];
    const { point: mid, tangent: tang } = sampleEdgePointAndTangent(primary, 0.5);
    const [infoA, infoB] = incidentFacesOnEdge(primary, mid, tang, idx);

    let target: IncidentEdgeFaceInfo;
    if (spec.targetFace) {
      const targetIds = resolveFaceSelection(working, [spec.targetFace], false, idx);
      if (targetIds.has(infoA.face.id)) target = infoA;
      else if (targetIds.has(infoB.face.id)) target = infoB;
      else {
        throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_INPUT] targetFace "${spec.targetFace}" is not incident to edge "${resolvedEdgeNames[0]}"`);
      }
    } else if (infoA.geo.kind === 'plane') {
      target = infoA;
    } else if (infoB.geo.kind === 'plane') {
      target = infoB;
    } else {
      throw new BrepError('GEOMETRY', 'CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] tilt requires an incident planar face');
    }

    if (target.geo.kind !== 'plane') {
      throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] tilt targetFace "${target.name}" must be planar`);
    }

    // Hinge axis: oriented so positive angleDeg raises the dragged edge along target.normal.
    const defaultAxisRaw = cross(target.normal, target.inward);
    const axis = spec.axis
      ? unit(spec.axis)
      : (len(defaultAxisRaw) > 1e-9 ? unit(defaultAxisRaw) : tang);

    // Hinge pivot: farthest point on targetFace in direction `target.inward` from `mid` (opposite edge).
    let pivot: Point;
    if (spec.pivot) {
      pivot = spec.pivot;
    } else {
      let bestPt: Point = mid;
      let bestProj = -Infinity;
      for (const ed of idx.faceEdges.get(target.face.id) ?? []) {
        const [t0, t1] = curveDomain(ed.curve);
        const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 2 : 8;
        for (let s = 0; s <= steps; s++) {
          const pt = evaluateCurve(ed.curve, t0 + ((t1 - t0) * s) / steps);
          const proj = dot(sub(pt, mid), target.inward);
          if (proj > bestProj) {
            bestProj = proj;
            bestPt = pt;
          }
        }
      }
      // If `target` is a circular cap (closed rim edge), pivot across the cap center along axis.
      if (resolvedEdges.length === 1 && primary.vertices[0] === primary.vertices[1]) {
        pivot = add(mid, scale(target.inward, 0.5 * Math.max(0, bestProj)));
      } else {
        pivot = bestPt;
      }
    }

    if (resolvedEdges.length === 1 && isCoplanarSplitEdge(primary, infoA, infoB, idx.tol)) {
      const [p0, p1] = primary.curve.controlPoints;
      const eDir = unit(sub(p1, p0));
      const pv = sub(p0, pivot);
      const perpDist = len(sub(pv, scale(eDir, dot(pv, eDir))));
      if (perpDist > Math.max(1e-4, 10 * idx.tol)) {
        const r0 = rotatePointAroundAxis(p0, pivot, axis, spec.angleDeg);
        const r1 = rotatePointAroundAxis(p1, pivot, axis, spec.angleDeg);
        return deformCoplanarSplitEdge(brep, working, primary, infoA, infoB, r0, r1, resolvedEdgeNames, idx, volBefore, id);
      }
      // Explicit pivot on the split edge itself: hinge only `target` without expanding coplanar siblings.
      return executeFaceMoveForEdges(
        working,
        { faces: [target.name], mode: 'rotate', pivot, axis, angleDeg: spec.angleDeg, expandCoaxial: false },
        resolvedEdgeNames,
        spec.autoReblend ?? false,
        spec.autoReblendOptions,
        id,
      );
    }

    const tiltExpanded = expandCoplanarAndCoaxialSiblings(working, new Set([target.face.id]), idx);
    const tiltFaceNames = [...tiltExpanded].map(fid => stableFaceName(idx.faceById.get(fid)!));
    return executeFaceMoveForEdges(
      working,
      {
        faces: tiltFaceNames,
        mode: 'rotate',
        pivot,
        axis,
        angleDeg: spec.angleDeg,
        expandCoaxial: false,
      },
      resolvedEdgeNames,
      spec.autoReblend ?? false,
      spec.autoReblendOptions,
      id,
    );
  }

  // Mode 'translate': infer all incident faces with nonzero motion along `offset` (or use explicit `targetFace`).
  const offset = spec.offset;
  if (!Array.isArray(offset) || offset.length !== 3 || offset.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] translate offset must be a finite 3D vector [dx, dy, dz]');
  }
  const offsetLen = len(offset);
  if (!(offsetLen > 1e-12)) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] translate offset must be nonzero');
  }

  if (resolvedEdges.length === 1) {
    const primary = resolvedEdges[0];
    const { point: mid, tangent: tang } = sampleEdgePointAndTangent(primary, 0.5);
    const [infoA, infoB] = incidentFacesOnEdge(primary, mid, tang, idx);
    if (isCoplanarSplitEdge(primary, infoA, infoB, idx.tol)) {
      const [p0, p1] = primary.curve.controlPoints;
      return deformCoplanarSplitEdge(brep, working, primary, infoA, infoB, add(p0, offset), add(p1, offset), resolvedEdgeNames, idx, volBefore, id);
    }
    if (
      !spec.targetFace
      && !spec.autoReblend
      && primary.curve.degree === 1
      && primary.curve.controlPoints.length === 2
      && infoA.geo.kind === 'plane'
      && infoB.geo.kind === 'plane'
    ) {
      const movesA = Math.abs(dot(offset, infoA.geo.n)) > 1e-7 * offsetLen;
      const movesB = Math.abs(dot(offset, infoB.geo.n)) > 1e-7 * offsetLen;
      if (!movesA && !movesB) {
        throw new BrepError(
          'INPUT',
          'PARAMETER: [DIRECT_EDGE_PARALLEL] translate offset is parallel to all faces incident to the selected edge(s)',
        );
      }
      const [p0, p1] = primary.curve.controlPoints;
      try {
        return deformCoplanarSplitEdge(
          brep, working, primary, infoA, infoB, add(p0, offset), add(p1, offset), resolvedEdgeNames, idx, volBefore, id,
        );
      } catch (err) {
        if (!(err instanceof BrepError) || !err.message.includes('[DIRECT_EDGE_UNSUPPORTED]')) {
          throw err;
        }
      }
    }
  }

  let faceIdsToMove: Set<string>;
  if (spec.targetFace) {
    faceIdsToMove = resolveFaceSelection(working, [spec.targetFace], true, idx);
  } else {
    const incidentIds = new Set<string>();
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (lp) incidentIds.add(lp.face);
      }
    }

    const movingPlanes = new Set<string>();
    const movingCyls = new Set<string>();
    const axialCones = new Set<string>();
    const transverseCones = new Set<string>();

    for (const fid of incidentIds) {
      const face = idx.faceById.get(fid)!;
      const g = idx.faceGeo.get(fid) ?? { kind: 'other' };
      if (g.kind === 'plane') {
        if (Math.abs(dot(offset, g.n)) > 1e-7 * offsetLen) {
          movingPlanes.add(fid);
        }
      } else if (g.kind === 'cylinder') {
        if (len(cross(offset, g.a)) > 1e-7 * offsetLen) {
          movingCyls.add(fid);
        }
      } else {
        const cn = readDirectConeGeometry(face, idx.scaleMM);
        if (cn) {
          if (len(cross(offset, cn.a)) > 1e-7 * offsetLen) {
            transverseCones.add(fid);
          } else {
            axialCones.add(fid);
          }
        }
      }
    }

    faceIdsToMove = new Set<string>([...movingPlanes, ...movingCyls, ...transverseCones]);
    if (faceIdsToMove.size === 0 && axialCones.size > 0) {
      for (const fid of axialCones) faceIdsToMove.add(fid);
    }
  }

  if (faceIdsToMove.size === 0) {
    throw new BrepError(
      'INPUT',
      'PARAMETER: [DIRECT_EDGE_PARALLEL] translate offset is parallel to all faces incident to the selected edge(s)',
    );
  }

  const expandedIds = expandCoplanarAndCoaxialSiblings(working, faceIdsToMove, idx);
  const movedFaceNames = [...expandedIds].map(fid => stableFaceName(idx.faceById.get(fid)!));

  return executeFaceMoveForEdges(
    working,
    { faces: movedFaceNames, mode: 'translate', offset, expandCoaxial: true },
    resolvedEdgeNames,
    spec.autoReblend ?? false,
    spec.autoReblendOptions,
    id,
  );
}

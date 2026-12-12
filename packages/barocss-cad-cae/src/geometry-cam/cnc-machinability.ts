// Siemens NX Feature-Based Machining (FBM) / Fusion 360 / SolidWorks Costing (#2261 Item 3):
// Automatic CNC 3-Axis & 3+2-Axis Machinable Feature Recognition (through/blind holes, closed/open pockets,
// internal corner end-mill accessibility, deep-hole L/D) + Minimum-Setup Greedy Set-Cover Planner.
import type { Point } from '@barocss/cad';
import type { Brep, BrepFace } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepMesh } from '@barocss/cad';
import { brepMassProperties } from '@barocss/cad/brep';
import { rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';

export type CncFeatureKind = 'through-hole' | 'blind-hole' | 'closed-pocket' | 'open-pocket';

export interface CncMachinableFeature {
  readonly id: string;
  readonly kind: CncFeatureKind;
  readonly faceIds: readonly string[];
  /** Primary feature axis / spindle approach normal (unit vector). */
  readonly axis: Point;
  /** Valid spindle approach directions (unit vectors pointing FROM part TOWARD spindle). */
  readonly accessibleDirections: readonly Point[];
  readonly depthMM: number;
  readonly diameterMM?: number;
  readonly aspectRatioLD?: number;
  readonly floorAreaMM2?: number;
  readonly minInternalCornerRadiusMM?: number | null;
  readonly sharpInternalCornerCount?: number;
}

export type CncDfmCode =
  | 'DEEP_HOLE_LD'
  | 'SHARP_INTERNAL_CORNER'
  | 'INTERNAL_CORNER_TOO_TIGHT'
  | 'DEEP_POCKET'
  | 'UNREACHABLE_FEATURE';

export interface CncDfmIssue {
  readonly severity: 'error' | 'warning';
  readonly code: CncDfmCode;
  readonly featureId: string;
  readonly message: string;
}

export interface CncMachiningSetup {
  readonly index: number;
  /** Spindle approach direction (unit vector pointing toward the tool holder / spindle). */
  readonly spindleDirection: Point;
  readonly label: string;
  readonly isCanonicalAxis: boolean;
  readonly featureIds: readonly string[];
}

export type CncMachineClass =
  | '3-axis-single-setup'
  | '3-axis-two-setup-flip'
  | '3-axis-multi-setup'
  | '3+2-indexed-5-axis'
  | 'unmachinable-requires-edm-or-am';

export interface CncMachinabilityOptions {
  /** Maximum recommended standard drill depth/diameter ratio L/D (default 5.0). */
  readonly maxHoleAspectRatio?: number;
  /** Minimum available end-mill radius in mm for internal pocket corners (default 1.5 mm = 3 mm end mill). */
  readonly minToolRadiusMM?: number;
  /** Maximum pocket depth / (2 * cornerRadius) ratio before chatter warning (default 4.0). */
  readonly maxPocketDepthRatio?: number;
}

export interface CncMachinabilityReport {
  readonly features: readonly CncMachinableFeature[];
  readonly setups: readonly CncMachiningSetup[];
  readonly setupCount: number;
  readonly machineClass: CncMachineClass;
  readonly unreachableFeatureIds: readonly string[];
  readonly issues: readonly CncDfmIssue[];
  readonly billetVolumeMM3: number;
  readonly partVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly buyToFlyRatio: number;
}

interface FaceStats {
  readonly face: BrepFace;
  readonly areaMM2: number;
  readonly centroid: Point;
  readonly meanNormal: Point;
  readonly triIndices: readonly number[];
  readonly vertices: readonly Point[];
}

function unitVec(v: Point): Point {
  const l = len(v);
  return l > 1e-12 ? scale(v, 1 / l) : [0, 0, 1];
}

function labelForDirection(d: Point): string {
  const axes: [Point, string][] = [
    [[0, 0, 1], '+Z (Top)'],
    [[0, 0, -1], '-Z (Bottom)'],
    [[1, 0, 0], '+X (Right)'],
    [[-1, 0, 0], '-X (Left)'],
    [[0, 1, 0], '+Y (Back)'],
    [[0, -1, 0], '-Y (Front)'],
  ];
  for (const [a, lbl] of axes) {
    if (dot(d, a) > 0.999) return lbl;
  }
  return `Indexed [${d[0].toFixed(2)}, ${d[1].toFixed(2)}, ${d[2].toFixed(2)}]`;
}

function isCanonical(d: Point): boolean {
  return Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])) > 0.999;
}

function directionPriority(d: Point): number {
  if (dot(d, [0, 0, 1]) > 0.999) return 0;
  if (dot(d, [0, 0, -1]) > 0.999) return 1;
  if (dot(d, [1, 0, 0]) > 0.999) return 2;
  if (dot(d, [-1, 0, 0]) > 0.999) return 3;
  if (dot(d, [0, 1, 0]) > 0.999) return 4;
  if (dot(d, [0, -1, 0]) > 0.999) return 5;
  return 10;
}

function buildFaceStats(brep: Brep, mesh: BrepMesh): Map<string, FaceStats> {
  const faceById = new Map(brep.faces.map((f) => [f.id, f]));
  const map = new Map<string, FaceStats>();
  const P = mesh.positions;
  const I = mesh.indices;

  for (const mf of mesh.faces) {
    const face = faceById.get(mf.faceId);
    if (!face) continue;
    const triStart = Math.floor(mf.indexOffset / 3);
    const triCount = Math.floor(mf.indexCount / 3);
    const triIndices: number[] = [];
    const verts: Point[] = [];
    let area = 0;
    let cx = 0, cy = 0, cz = 0;
    let nx = 0, ny = 0, nz = 0;

    for (let k = 0; k < triCount; k++) {
      const ti = triStart + k;
      triIndices.push(ti);
      const i0 = I[3 * ti] * 3;
      const i1 = I[3 * ti + 1] * 3;
      const i2 = I[3 * ti + 2] * 3;
      const a: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
      const b: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
      const c: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
      verts.push(a, b, c);
      const cr = cross(sub(b, a), sub(c, a));
      const cl = len(cr);
      if (!(cl > 1e-14)) continue;
      const tArea = 0.5 * cl;
      area += tArea;
      cx += ((a[0] + b[0] + c[0]) / 3) * tArea;
      cy += ((a[1] + b[1] + c[1]) / 3) * tArea;
      cz += ((a[2] + b[2] + c[2]) / 3) * tArea;
      nx += (cr[0] / cl) * tArea;
      ny += (cr[1] / cl) * tArea;
      nz += (cr[2] / cl) * tArea;
    }
    if (!(area > 1e-12)) continue;
    map.set(face.id, {
      face,
      areaMM2: area,
      centroid: [cx / area, cy / area, cz / area],
      meanNormal: unitVec([nx, ny, nz]),
      triIndices,
      vertices: verts,
    });
  }
  return map;
}

function buildAdjacencyAndEdges(brep: Brep): {
  readonly adj: Map<string, Set<string>>;
  readonly pairEdges: Map<string, string[]>;
} {
  const loopToFace = new Map<string, string>();
  for (const f of brep.faces) {
    for (const lid of f.loops) loopToFace.set(lid, f.id);
  }
  const edgeToFaces = new Map<string, string[]>();
  for (const c of brep.coedges) {
    const fid = loopToFace.get(c.loop);
    if (!fid) continue;
    let list = edgeToFaces.get(c.edge);
    if (!list) {
      list = [];
      edgeToFaces.set(c.edge, list);
    }
    if (!list.includes(fid)) list.push(fid);
  }
  const adj = new Map<string, Set<string>>();
  for (const f of brep.faces) adj.set(f.id, new Set());
  const pairEdges = new Map<string, string[]>();

  for (const [eid, fids] of edgeToFaces) {
    if (fids.length !== 2) continue;
    const [a, b] = fids;
    adj.get(a)?.add(b);
    adj.get(b)?.add(a);
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    let list = pairEdges.get(key);
    if (!list) {
      list = [];
      pairEdges.set(key, list);
    }
    list.push(eid);
  }
  return { adj, pairEdges };
}

/** Check whether a concave cylindrical face is an internal bore (normal points toward cylinder axis). */
function isConcaveCylinder(stat: FaceStats): boolean {
  const a = stat.face.analytic;
  if (!a || a.kind !== 'cylinder') return false;
  const rel = sub(stat.centroid, a.origin);
  const radialOut = sub(rel, scale(a.axis, dot(rel, a.axis)));
  if (len(radialOut) <= 1e-9) return false;
  return dot(stat.meanNormal, unitVec(radialOut)) < -0.5;
}

/** Test if a spindle ray from `point` along `dir` escapes to infinity without hitting any triangle of the part. */
function rayClearsToInfinity(bvh: TriangleBvh, origin: Point, dir: Point, skipTri = -1): boolean {
  const hit = rayHit(bvh, origin, dir, 1e-3, skipTri);
  return !Number.isFinite(hit);
}

/**
 * Analyze a B-rep solid for 3-axis / 3+2-axis CNC machinability:
 * recognizes cylindrical holes (through & blind), closed/open pockets, internal corner radii & sharp corners,
 * audits DFM limits, and plans the minimum number of CNC spindle setups via Greedy Set-Cover.
 */
export function analyzeCncMachinability(
  brep: Brep,
  options: CncMachinabilityOptions = {},
): CncMachinabilityReport {
  const maxHoleLD = options.maxHoleAspectRatio ?? 5.0;
  const minToolR = options.minToolRadiusMM ?? 1.5;
  const maxPocketRatio = options.maxPocketDepthRatio ?? 4.0;

  const mesh = tessellateBrep(brep);
  const bvh = triangleBvh(mesh.positions, mesh.indices);
  const statsMap = buildFaceStats(brep, mesh);
  const { adj } = buildAdjacencyAndEdges(brep);

  // Stock billet & part volume
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const billetVolumeMM3 = Math.max(0, (maxX - minX) * (maxY - minY) * (maxZ - minZ));
  const partVolumeMM3 = brepMassProperties(brep, 1.0).volume;
  const removedVolumeMM3 = Math.max(0, billetVolumeMM3 - partVolumeMM3);
  const buyToFlyRatio = partVolumeMM3 > 1e-9 ? billetVolumeMM3 / partVolumeMM3 : 1;

  const features: CncMachinableFeature[] = [];
  const issues: CncDfmIssue[] = [];

  // =========================================================================
  // 1. RECOGNIZE CYLINDRICAL HOLES (GROUP COAXIAL CONCAVE CYLINDER FACES)
  // =========================================================================
  const concaveCylFaces = [...statsMap.values()].filter(isConcaveCylinder);
  const visitedCyl = new Set<string>();
  let holeSeq = 1;

  // Distinguish full cylindrical bores (>= ~180° arc coverage) from corner fillet cylinders (< 120° arc)
  const filletFaceIds = new Set<string>();

  for (const seed of concaveCylFaces) {
    if (visitedCyl.has(seed.face.id)) continue;
    const a0 = seed.face.analytic!;
    if (a0.kind !== 'cylinder') continue;

    // Collect all coaxial concave cylinder faces of matching radius
    const group: FaceStats[] = [seed];
    visitedCyl.add(seed.face.id);
    for (const other of concaveCylFaces) {
      if (visitedCyl.has(other.face.id)) continue;
      const ao = other.face.analytic!;
      if (ao.kind !== 'cylinder') continue;
      if (Math.abs(ao.radius - a0.radius) > 1e-2) continue;
      if (Math.abs(dot(ao.axis, a0.axis)) < 0.999) continue;
      // Distance between axes
      const diff = sub(ao.origin, a0.origin);
      const perp = sub(diff, scale(a0.axis, dot(diff, a0.axis)));
      if (len(perp) > 1e-2) continue;
      group.push(other);
      visitedCyl.add(other.face.id);
    }

    // Compute axial span & angular coverage around cylinder axis
    const axis = unitVec(a0.axis);
    let minT = Infinity;
    let maxT = -Infinity;
    let totalCylArea = 0;
    for (const s of group) {
      totalCylArea += s.areaMM2;
      for (const p of s.vertices) {
        const t = dot(sub(p, a0.origin), axis);
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
      }
    }
    const depthMM = Math.max(0, maxT - minT);
    const fullCylArea = 2 * Math.PI * a0.radius * Math.max(depthMM, 1e-6);
    const arcCoverage = totalCylArea / fullCylArea;

    // Arc coverage < 0.55 => concave fillet blend cylinder, NOT a drilled hole!
    if (arcCoverage < 0.55) {
      for (const s of group) filletFaceIds.add(s.face.id);
      continue;
    }

    const diameterMM = 2 * a0.radius;
    const aspectRatioLD = diameterMM > 1e-9 ? depthMM / diameterMM : 0;
    const fid = `hole_${holeSeq++}`;

    // Test spindle accessibility along +axis and -axis from center of the bore!
    const midT = 0.5 * (minT + maxT);
    const boreCenter = add(a0.origin, scale(axis, midT));
    const axisNeg: Point = [-axis[0], -axis[1], -axis[2]];
    const clearPos = rayClearsToInfinity(bvh, boreCenter, axis);
    const clearNeg = rayClearsToInfinity(bvh, boreCenter, axisNeg);

    const accessibleDirections: Point[] = [];
    if (clearPos) accessibleDirections.push(axis);
    if (clearNeg) accessibleDirections.push(axisNeg);

    const kind: CncFeatureKind = clearPos && clearNeg ? 'through-hole' : 'blind-hole';
    features.push({
      id: fid,
      kind,
      faceIds: group.map((g) => g.face.id),
      axis,
      accessibleDirections,
      depthMM,
      diameterMM,
      aspectRatioLD,
    });

    if (accessibleDirections.length === 0) {
      issues.push({
        severity: 'error',
        code: 'UNREACHABLE_FEATURE',
        featureId: fid,
        message: `hole ${fid} (Ø${diameterMM.toFixed(1)} mm) is occluded from both axial spindle directions`,
      });
    }
    if (aspectRatioLD > maxHoleLD) {
      issues.push({
        severity: 'warning',
        code: 'DEEP_HOLE_LD',
        featureId: fid,
        message: `hole ${fid} has L/D = ${aspectRatioLD.toFixed(1)} (depth ${depthMM.toFixed(1)} / Ø${diameterMM.toFixed(1)} mm) exceeding ${maxHoleLD.toFixed(1)}`,
      });
    }
  }

  // =========================================================================
  // 2. RECOGNIZE PLANAR POCKETS & INTERNAL CORNER ACCESSIBILITY
  // =========================================================================
  const holeFaceIds = new Set<string>(features.flatMap((f) => f.faceIds));
  const claimedPocketFaceIds = new Set<string>();

  interface PocketCandidate {
    readonly stat: FaceStats;
    readonly n: Point;
    readonly risingWalls: FaceStats[];
    readonly wallFillets: FaceStats[];
    readonly nonRisingNeighbors: string[];
    readonly depthMM: number;
    readonly clear: boolean;
  }

  const pocketCandidates: PocketCandidate[] = [];
  for (const stat of statsMap.values()) {
    if (stat.face.analytic?.kind !== 'plane') continue;
    const n = stat.meanNormal;
    const floorD = dot(stat.centroid, n);

    const neighbors = [...(adj.get(stat.face.id) ?? [])];
    const risingWalls: FaceStats[] = [];
    const wallFillets: FaceStats[] = [];

    for (const nbId of neighbors) {
      const nb = statsMap.get(nbId);
      if (!nb) continue;
      const nbHeight = dot(nb.centroid, n) - floorD;
      if (nbHeight <= 0.1) continue;
      if (Math.abs(dot(nb.meanNormal, n)) > 0.25) continue;
      if (filletFaceIds.has(nb.face.id)) {
        wallFillets.push(nb);
      } else {
        risingWalls.push(nb);
      }
    }

    if (risingWalls.length === 0) continue;
    // Skip planar bottom caps of already-recognized blind cylindrical holes!
    if (wallFillets.length === 0 && risingWalls.every((w) => holeFaceIds.has(w.face.id))) continue;

    let depthMM = 0;
    for (const w of [...risingWalls, ...wallFillets]) {
      for (const p of w.vertices) {
        const h = dot(p, n) - floorD;
        if (h > depthMM) depthMM = h;
      }
    }
    if (depthMM < 0.1) continue;

    const nonRisingNeighbors = neighbors.filter((nbId) => {
      const nb = statsMap.get(nbId);
      return nb && dot(nb.centroid, n) - floorD <= 0.1;
    });
    const probeOrigin = add(stat.centroid, scale(n, 0.05));
    const clear = rayClearsToInfinity(bvh, probeOrigin, n);

    pocketCandidates.push({
      stat,
      n,
      risingWalls,
      wallFillets,
      nonRisingNeighbors,
      depthMM,
      clear,
    });
  }

  // Prioritize accessible pocket floors first (and larger floor area) so vertical sidewalls
  // of an accessible pocket are claimed as walls rather than misclassified as occluded pockets!
  pocketCandidates.sort((a, b) => {
    if (a.clear !== b.clear) return a.clear ? -1 : 1;
    return b.stat.areaMM2 - a.stat.areaMM2;
  });

  let pocketSeq = 1;
  for (const cand of pocketCandidates) {
    const { stat, n, risingWalls, wallFillets, nonRisingNeighbors, depthMM, clear } = cand;
    if (claimedPocketFaceIds.has(stat.face.id)) continue;
    // If an inaccessible candidate's rising neighbors include an already-claimed pocket floor, it is a sidewall!
    if (!clear && risingWalls.some((w) => claimedPocketFaceIds.has(w.face.id))) continue;

    const kind: CncFeatureKind =
      nonRisingNeighbors.length === 0 && risingWalls.length + wallFillets.length >= 3
        ? 'closed-pocket'
        : 'open-pocket';

    // Detect sharp internal corners between pairs of adjacent rising planar walls
    let sharpInternalCornerCount = 0;
    const wallSet = new Set(risingWalls.map((w) => w.face.id));
    for (let i = 0; i < risingWalls.length; i++) {
      for (let j = i + 1; j < risingWalls.length; j++) {
        const wa = risingWalls[i];
        const wb = risingWalls[j];
        if (!adj.get(wa.face.id)?.has(wb.face.id)) continue;
        const rel = sub(wb.centroid, wa.centroid);
        if (dot(rel, wa.meanNormal) > 1e-2 && wallSet.has(wb.face.id)) {
          sharpInternalCornerCount++;
        }
      }
    }

    let minInternalCornerRadiusMM: number | null = null;
    for (const f of wallFillets) {
      if (f.face.analytic?.kind === 'cylinder') {
        minInternalCornerRadiusMM =
          minInternalCornerRadiusMM === null
            ? f.face.analytic.radius
            : Math.min(minInternalCornerRadiusMM, f.face.analytic.radius);
      }
    }

    const fid = `pocket_${pocketSeq++}`;
    const faceIds = [stat.face.id, ...risingWalls.map((w) => w.face.id), ...wallFillets.map((w) => w.face.id)];
    for (const id of faceIds) claimedPocketFaceIds.add(id);

    features.push({
      id: fid,
      kind,
      faceIds,
      axis: n,
      accessibleDirections: clear ? [n] : [],
      depthMM,
      floorAreaMM2: stat.areaMM2,
      minInternalCornerRadiusMM,
      sharpInternalCornerCount,
    });

    if (!clear) {
      issues.push({
        severity: 'error',
        code: 'UNREACHABLE_FEATURE',
        featureId: fid,
        message: `${kind} ${fid} floor is occluded along spindle normal [${n.map((x) => x.toFixed(2)).join(', ')}]`,
      });
    }
    if (sharpInternalCornerCount > 0) {
      issues.push({
        severity: 'warning',
        code: 'SHARP_INTERNAL_CORNER',
        featureId: fid,
        message: `${kind} ${fid} has ${sharpInternalCornerCount} sharp internal vertical corner(s) requiring internal fillets (R >= ${minToolR} mm) or EDM`,
      });
    }
    if (minInternalCornerRadiusMM !== null) {
      if (minInternalCornerRadiusMM < minToolR - 1e-4) {
        issues.push({
          severity: 'warning',
          code: 'INTERNAL_CORNER_TOO_TIGHT',
          featureId: fid,
          message: `${kind} ${fid} internal corner radius R=${minInternalCornerRadiusMM.toFixed(2)} mm is smaller than min end-mill radius ${minToolR} mm`,
        });
      }
      if (depthMM / (2 * minInternalCornerRadiusMM) > maxPocketRatio) {
        issues.push({
          severity: 'warning',
          code: 'DEEP_POCKET',
          featureId: fid,
          message: `${kind} ${fid} depth/tool-diameter ratio ${(depthMM / (2 * minInternalCornerRadiusMM)).toFixed(1)} exceeds ${maxPocketRatio.toFixed(1)}`,
        });
      }
    }
  }

  // =========================================================================
  // 3. MINIMUM-SETUP ACCESSIBILITY PLANNER (GREEDY SET-COVER)
  // =========================================================================
  const unreachableFeatureIds = features
    .filter((f) => f.accessibleDirections.length === 0)
    .map((f) => f.id);
  const uncovered = new Set(
    features.filter((f) => f.accessibleDirections.length > 0).map((f) => f.id),
  );

  // Deduplicate candidate spindle directions from all accessible features
  const candidateDirs: Point[] = [];
  for (const f of features) {
    for (const dir of f.accessibleDirections) {
      if (!candidateDirs.some((ex) => dot(ex, dir) > 0.999)) {
        candidateDirs.push(dir);
      }
    }
  }

  const setups: CncMachiningSetup[] = [];
  while (uncovered.size > 0 && candidateDirs.length > 0) {
    let bestDir: Point | null = null;
    let bestCovered: string[] = [];
    let bestPri = Number.POSITIVE_INFINITY;

    for (const dir of candidateDirs) {
      const covered: string[] = [];
      for (const f of features) {
        if (!uncovered.has(f.id)) continue;
        if (f.accessibleDirections.some((ad) => dot(ad, dir) > 0.999)) {
          covered.push(f.id);
        }
      }
      if (covered.length === 0) continue;
      const pri = directionPriority(dir);
      if (covered.length > bestCovered.length || (covered.length === bestCovered.length && pri < bestPri)) {
        bestDir = dir;
        bestCovered = covered;
        bestPri = pri;
      }
    }

    if (!bestDir || bestCovered.length === 0) break;
    for (const id of bestCovered) uncovered.delete(id);
    setups.push({
      index: setups.length + 1,
      spindleDirection: bestDir,
      label: labelForDirection(bestDir),
      isCanonicalAxis: isCanonical(bestDir),
      featureIds: bestCovered,
    });
  }

  // If a part has no recognized internal pockets/holes (e.g., simple prismatic block), it takes 1 top-down setup
  if (setups.length === 0 && unreachableFeatureIds.length === 0) {
    setups.push({
      index: 1,
      spindleDirection: [0, 0, 1],
      label: '+Z (Top)',
      isCanonicalAxis: true,
      featureIds: [],
    });
  }

  let machineClass: CncMachineClass;
  if (unreachableFeatureIds.length > 0) {
    machineClass = 'unmachinable-requires-edm-or-am';
  } else if (setups.some((s) => !s.isCanonicalAxis)) {
    machineClass = '3+2-indexed-5-axis';
  } else if (setups.length <= 1) {
    machineClass = '3-axis-single-setup';
  } else if (setups.length === 2 && dot(setups[0].spindleDirection, setups[1].spindleDirection) < -0.999) {
    machineClass = '3-axis-two-setup-flip';
  } else {
    machineClass = '3-axis-multi-setup';
  }

  return {
    features,
    setups,
    setupCount: setups.length,
    machineClass,
    unreachableFeatureIds,
    issues,
    billetVolumeMM3,
    partVolumeMM3,
    removedVolumeMM3,
    buyToFlyRatio,
  };
}

// Per-face Shell construction and neighbour reintersection beyond cardinal boxes (#800).
// Reuses #11 exact analytic/section/curvature offsets and #6 surface-intersection/analytic Booleans
// across revolved, convex polyhedral, arbitrary-pose extruded prism, and general analytic B-rep families.
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { analyticPlane } from '../brep/analytic-descriptor.js';
import { BrepError, buildBrep, isFacetFace, lineCurve, type Brep, type BrepEdge, type BrepFace, brepEdgeMaps, flipSense, isSingleClosedSolid, isForward, brepLoopToFace, checkBrepStrict, brepSolidBody } from '../brep/brep-core.js';
import { withCavities } from '../brep/brep-glue.js';
import { transformBrep } from '../brep/brep-transform.js';
import {
  booleanCurveRegions,
  curveTolerance,
  intersectSegments,
  regionArea,
  segEnd,
  segReverse,
  segStart,
  type CurveSegment2,
  type XY,
} from '../brep/curved-arrangement.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, dist2, dir3, neg, triCross, unitCross, dot2, cross2, lenSq, lineSeg2 } from '../core/vec3.js';
import { evaluateCurve, curveDomain, makeSurface } from '../core/math.js';
import { ExtrudedProfileLimits, type ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { affineChart, uvPoint } from '../brep/prism-wall-offset.js';
import {
  booleanPrismatic,
  brepFromPrismatic,
  prismaticExtrude,
  prismaticFromProfile,
  type PrismaticSolid,
} from '../brep/prismatic-solid.js';
import { revolveMassProperties, revolveProfile, type RevolveInput } from '../brep/revolve.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { crossBoreShell } from './cross-bore-shell.js';
import type { ShellJoin } from './general-shell.js';
import { shiftShellStations, solvePlaneTriple, type ShellPlane } from './shell-plane-stations.js';
import { indexById, indexFieldById, incMapCount } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

export interface PerFaceShellOptions {
  readonly id?: string;
  readonly join?: ShellJoin;
  readonly minimumThicknessMM?: number;
  /** Original closed-form revolve recipe when called from an unplaced or rigid-moved Revolve part. */
  readonly revolved?: RevolveInput;
}

export interface PerFaceShellResult {
  readonly brep: Brep;
  readonly mass?: (density: number) => MassProperties;
}

export interface LogicalFaceGroup {
  readonly name: string;
  readonly faces: readonly BrepFace[];
  readonly seamSplit: boolean;
}

const MIN_THICKNESS_DEFAULT = ExtrudedProfileLimits.minimumLengthMM;
const NEAR_RADIUS_MM = 0.01;
const EPS_DIR = 1 - 1e-8;

type PerFaceCategory = 'INPUT' | 'PARAMETER' | 'SELECTION' | 'REFERENCE' | 'CAPABILITY' | 'GEOMETRY';

function failShell(category: PerFaceCategory, message: string): never {
  const brepCode: BrepError['code'] = category === 'INPUT' || category === 'PARAMETER' || category === 'SELECTION' ? 'INPUT' : 'GEOMETRY';
  const bracket = /^\[([A-Z0-9_]+)\]/.exec(message)?.[1];
  throw new BrepError(brepCode, message, undefined, undefined, makeDiagnostic(bracket ?? category, undefined, undefined, undefined, undefined, undefined, undefined, { category }));
}

const stripSeamSuffix = (name: string): string => name.replace(/#\d+$/, '');
const faceKey = (face: BrepFace): string => {
  const trimmed = face.name?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : face.id;
};
function ensureFaceNames(brep: Brep): Brep {
  if (brep.faces.every(f => f.name && f.name.trim())) return brep;
  return {
    ...brep,
    faces: brep.faces.map(f => {
      const trimmed = f.name?.trim();
      return trimmed ? f : { ...f, name: f.id };
    }),
  };
}
const safeId = (raw: string): string => {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '');
  return cleaned.length > 0 ? cleaned : 's';
};

type SupportKey = string;

function faceSupportKey(face: BrepFace, extent: number): SupportKey | null {
  try {
    const g = faceGeometry(face);
    const scaleRound = (x: number) => Math.round(x / Math.max(1e-7, 1e-6 * extent));
    if (g.kind === 'plane') {
      const d = dot(g.o, g.n);
      return `plane:${g.n.map(v => Math.round(v * 1e6)).join(',')}:${scaleRound(d)}`;
    }
    if (g.kind === 'cylinder') {
      // Canonicalize point on axis nearest origin so two halves agree identically.
      const proj = dot(g.c, g.a);
      const q = subScaled(g.c, g.a, proj);
      const a = g.a[2] < -1e-6 || (Math.abs(g.a[2]) <= 1e-6 && (g.a[1] < -1e-6 || (Math.abs(g.a[1]) <= 1e-6 && g.a[0] < 0))) ? neg(g.a) : g.a;
      return `cyl:${a.map(v => Math.round(v * 1e6)).join(',')}:${q.map(scaleRound).join(',')}:${scaleRound(g.r)}:${g.out}`;
    }
  } catch { /* fall through to analytic descriptor */ }
  const a = face.analytic;
  if (!a) return null;
  const r = (x: number) => Math.round(x * 1e6);
  switch (a.kind) {
    case 'sphere': return `sph:${a.center.map(r).join(',')}:${r(a.radius)}:${a.outward}`;
    case 'cone': return `cone:${a.origin.map(r).join(',')}:${a.axis.map(r).join(',')}:${r(a.radius)}:${r(a.halfAngle)}:${a.outward}`;
    case 'torus': return `torus:${a.center.map(r).join(',')}:${a.axis.map(r).join(',')}:${r(a.majorRadius)}:${r(a.minorRadius)}:${a.outward}`;
    default: return null;
  }
}

/**
 * Group native B-rep faces into logical faces matching Studio's face naming:
 * seam-split halves (`foo#1`, `foo#2`) sharing the same smooth surface and touching across edges
 * belong to one logical face `foo`, while distinct/disconnected `#k` faces keep exact native names.
 */
export function groupLogicalFaces(brep: Brep): {
  readonly groups: readonly LogicalFaceGroup[];
  readonly faceToGroup: ReadonlyMap<string, LogicalFaceGroup>;
  readonly adjacency: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const extent = geometryScaleMM(brep.vertices.map(v => v.point));
  const loopToFace = new Map<string, BrepFace>();
  for (const face of brep.faces) {
    const key = faceKey(face);
    if (!key) failShell('REFERENCE', 'Per-face Shell requires every face of the body to carry a persistent name or id.');
    for (const lid of face.loops) loopToFace.set(lid, face);
  }
  const edgeIncidentFaces = new Map<string, BrepFace[]>();
  const coedges = indexById(brep.coedges);
  for (const loop of brep.loops) {
    const face = loopToFace.get(loop.id);
    if (!face) continue;
    for (const cid of loop.coedges) {
      const c = coedges.get(cid);
      if (!c) continue;
      const list = edgeIncidentFaces.get(c.edge) ?? [];
      if (!list.includes(face)) list.push(face);
      edgeIncidentFaces.set(c.edge, list);
    }
  }

  const byBase = new Map<string, BrepFace[]>();
  for (const face of brep.faces) {
    const base = stripSeamSuffix(faceKey(face));
    const list = byBase.get(base) ?? [];
    list.push(face);
    byBase.set(base, list);
  }

  const groups: LogicalFaceGroup[] = [];
  const faceToGroup = new Map<string, LogicalFaceGroup>();
  const register = (group: LogicalFaceGroup) => {
    if (groups.some(g => g.name === group.name)) {
      failShell('REFERENCE', `Per-face Shell found duplicate logical face name "${group.name}".`);
    }
    groups.push(group);
    for (const f of group.faces) faceToGroup.set(f.id, group);
  };

  for (const [base, list] of byBase) {
    if (list.length === 1) {
      register({ name: faceKey(list[0]), faces: list, seamSplit: false });
      continue;
    }
    const keys = list.map(f => faceSupportKey(f, extent));
    const sameSupport = (keys[0] !== null && keys.every(k => k === keys[0])) || keys.every(k => k === null);
    let connected = false;
    if (sameSupport) {
      const ids = new Set(list.map(f => f.id));
      const adj = new Map<string, Set<string>>([...ids].map(id => [id, new Set()]));
      for (const inc of edgeIncidentFaces.values()) {
        for (let i = 0; i < inc.length; i++) for (let j = i + 1; j < inc.length; j++) {
          if (ids.has(inc[i].id) && ids.has(inc[j].id)) {
            adj.get(inc[i].id)!.add(inc[j].id);
            adj.get(inc[j].id)!.add(inc[i].id);
          }
        }
      }
      const seen = new Set<string>([list[0].id]), queue = [list[0].id];
      while (queue.length) for (const nextId of adj.get(queue.shift()!)!) if (!seen.has(nextId)) { seen.add(nextId); queue.push(nextId); }
      connected = seen.size === list.length;
    }
    if (sameSupport && connected && list.every(f => { const fn = faceKey(f); return fn !== base && /^#\d+$/.test(fn.slice(base.length)); })) {
      register({ name: base, faces: list, seamSplit: true });
    } else {
      for (const face of list) register({ name: faceKey(face), faces: [face], seamSplit: false });
    }
  }

  const adjacency = new Map<string, Set<string>>();
  for (const g of groups) adjacency.set(g.name, new Set());
  for (const inc of edgeIncidentFaces.values()) {
    for (let i = 0; i < inc.length; i++) {
      for (let j = i + 1; j < inc.length; j++) {
        const a = faceToGroup.get(inc[i].id)!.name;
        const b = faceToGroup.get(inc[j].id)!.name;
        if (a !== b) {
          adjacency.get(a)!.add(b);
          adjacency.get(b)!.add(a);
        }
      }
    }
  }

  return { groups, faceToGroup, adjacency };
}

interface ResolvedInput {
  readonly groups: readonly LogicalFaceGroup[];
  readonly faceToGroup: ReadonlyMap<string, LogicalFaceGroup>;
  readonly adjacency: ReadonlyMap<string, ReadonlySet<string>>;
  readonly openSet: ReadonlySet<string>;
  readonly wallMap: ReadonlyMap<string, number>;
  readonly extent: number;
  readonly tol: number;
}

function resolveAndValidateInput(
  brep: Brep,
  walls: Readonly<Record<string, number>>,
  openInput: ReadonlySet<string> | readonly string[],
  minT: number,
): ResolvedInput {
  const inputReport = checkBrepStrict(brep);
  if (!inputReport.valid) {
    failShell('GEOMETRY', `[SHELL_NOT_CLOSED] per-face Shell needs one strictly valid source solid (${inputReport.issues[0] ?? 'invalid B-rep'}).`);
  }
  if (!isSingleClosedSolid(brep)) {
    failShell('CAPABILITY', 'Per-face Shell requires a single closed solid body.');
  }
  if (brep.faces.some(isFacetFace)) {
    failShell('CAPABILITY', 'Per-face Shell requires exact analytic or NURBS faces, not a facet mesh.');
  }

  const { groups, faceToGroup, adjacency } = groupLogicalFaces(brep);
  const byName = new Map(groups.map(g => [g.name, g]));
  const halfNameToGroup = new Map<string, LogicalFaceGroup>();
  for (const g of groups) {
    if (g.seamSplit) {
      for (const f of g.faces) halfNameToGroup.set(faceKey(f), g);
    }
  }

  const openList = Array.isArray(openInput) ? openInput : [...openInput];
  const openSet = new Set<string>();
  for (const name of openList) {
    if (halfNameToGroup.has(name)) {
      failShell('SELECTION', `Select full face "${halfNameToGroup.get(name)!.name}" rather than seam half "${name}".`);
    }
    if (!byName.has(name)) {
      failShell('SELECTION', `no face named ${name} to open; faces: ${groups.map(g => g.name).slice(0, 12).join(', ')}`);
    }
    if (openSet.has(name)) {
      failShell('INPUT', `Open face "${name}" is listed more than once.`);
    }
    openSet.add(name);
  }

  const wallMap = new Map<string, number>();
  for (const [name, raw] of Object.entries(walls)) {
    if (halfNameToGroup.has(name)) {
      failShell('SELECTION', `Assign thickness to full face "${halfNameToGroup.get(name)!.name}" rather than seam half "${name}".`);
    }
    if (!byName.has(name)) {
      failShell('SELECTION', `Per-face Shell thickness refers to unknown face "${name}".`);
    }
    if (openSet.has(name)) {
      failShell('INPUT', `Face "${name}" cannot be both opened and given a wall thickness.`);
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < minT) {
      failShell('PARAMETER', `Wall thickness for "${name}" must be a finite number of at least ${minT} mm.`);
    }
    wallMap.set(name, raw);
  }

  for (const g of groups) {
    if (!openSet.has(g.name) && !wallMap.has(g.name)) {
      failShell('INPUT', `Missing wall thickness for kept face "${g.name}".`);
    }
  }

  const keptGroups = groups.filter(g => !openSet.has(g.name));
  if (!keptGroups.length) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Cannot open every face of the solid; at least one wall must remain.');
  }

  // Kept-face connectivity guard (prevents disjoint solid pieces, e.g. opening only the cylinder barrel or capsule side1).
  if (keptGroups.length > 1) {
    const keptNames = new Set(keptGroups.map(g => g.name));
    const visited = new Set<string>([keptGroups[0].name]);
    const queue = [keptGroups[0].name];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const next of adjacency.get(cur) ?? []) {
        if (keptNames.has(next) && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (visited.size !== keptGroups.length) {
      failShell('CAPABILITY', '[SHELL_DISCONNECTED] Opening these faces would disconnect the remaining walls into separate bodies.');
    }
  }

  // Alternating open/kept boundary check around every vertex (more than 2 rim edges at a vertex pinches non-manifoldly).
  if (openSet.size > 0) {
    const loopFace = brepLoopToFace(brep);
    const edgeFaces = new Map<string, BrepFace[]>();
    const coedges = indexById(brep.coedges);
    for (const loop of brep.loops) {
      const face = loopFace.get(loop.id);
      if (!face) continue;
      for (const cid of loop.coedges) {
        const c = coedges.get(cid);
        if (!c) continue;
        const list = edgeFaces.get(c.edge) ?? [];
        if (!list.includes(face)) list.push(face);
        edgeFaces.set(c.edge, list);
      }
    }
    const rimAt = new Map<string, number>();
    for (const edge of brep.edges) {
      const inc = edgeFaces.get(edge.id) ?? [];
      if (inc.length !== 2) continue;
      const openA = openSet.has(faceToGroup.get(inc[0].id)!.name);
      const openB = openSet.has(faceToGroup.get(inc[1].id)!.name);
      if (openA !== openB) {
        for (const vid of edge.vertices) incMapCount(rimAt, vid);
      }
    }
    for (const [vid, count] of rimAt) {
      if (count > 2) {
        const pt = brep.vertices.find(v => v.id === vid)?.point ?? [0, 0, 0];
        failShell('CAPABILITY', `[OPENING_AT_A_VERTEX] the opened faces meet the kept ones ${count / 2} times round the vertex at (${pt.map(x => +x.toFixed(6)).join(', ')}): the wall's ends would touch there.`);
      }
    }
  }

  // Curvature fold guard for analytic curved surfaces before expensive construction.
  for (const g of keptGroups) {
    const t = wallMap.get(g.name)!;
    for (const f of g.faces) {
      let radius: number | undefined;
      let label = f.name ?? g.name;
      try {
        const fg = faceGeometry(f);
        if (fg.kind === 'cylinder' && fg.out === 1) {
          radius = fg.r;
          label = `${g.name} (cylinder)`;
        }
      } catch { /* check analytic */ }
      if (radius === undefined && f.analytic) {
        const a = f.analytic;
        if (a.kind === 'cylinder' && a.outward === 1) {
          radius = a.radius;
          label = `${g.name} (cylinder)`;
        } else if (a.kind === 'sphere' && a.outward === 1) {
          radius = a.radius;
          label = `${g.name} (sphere)`;
        } else if (a.kind === 'torus' && a.outward === 1) {
          radius = a.minorRadius;
          label = `${g.name} (torus)`;
        } else if (a.kind === 'cone' && a.outward === 1) {
          // Verify cone max radius doesn't invert inward offset past axis.
          const vSet = new Set<string>();
          const loopsById = indexById(brep.loops);
          const coedgesById = indexById(brep.coedges);
          const edgesById = indexById(brep.edges);
          for (const lid of f.loops) {
            for (const cid of loopsById.get(lid)!.coedges) {
              const e = edgesById.get(coedgesById.get(cid)!.edge)!;
              vSet.add(e.vertices[0]);
              vSet.add(e.vertices[1]);
            }
          }
          const maxR = Math.max(0, ...brep.vertices.filter(v => vSet.has(v.id)).map(v => {
            const d = sub(v.point, a.origin);
            return dist(d, scale(a.axis, dot(d, a.axis)));
          }));
          const effectiveR = maxR * Math.cos(a.halfAngle);
          if (t >= effectiveR) {
            failShell('PARAMETER', `[OFFSET_FOLDS] face ${g.name} (cone) curves more tightly than the wall ${t} mm — the offset turns over.`);
          }
        }
      }
      if (radius !== undefined) {
        if (t >= radius) {
          failShell('PARAMETER', `[OFFSET_FOLDS] face ${label} curves more tightly than the wall: its radius there ${+radius.toPrecision(6)} mm, the wall ${t} mm — the offset turns over.`);
        }
        if (radius - t < NEAR_RADIUS_MM) {
          failShell('PARAMETER', `[WALL_NEAR_RADIUS] a wall of ${t} mm on ${g.name} (radius ${+radius.toFixed(6)} mm) leaves a core ${+(radius - t).toExponential(2)} mm across its offset: use a wall at least ${NEAR_RADIUS_MM} mm less than the radius.`);
        }
      }
    }
  }

  const extent = geometryScaleMM(brep.vertices.map(v => v.point));
  const tol = linearToleranceMM(extent);
  return { groups, faceToGroup, adjacency, openSet, wallMap, extent, tol };
}

// ============================================================================================================
// Route 1: Revolved Solids (Cylinders, Capsules, Cones, Spheres, Tori — unplaced & arbitrary 3D placement)
// ============================================================================================================

type MeridianSeg =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY; readonly group: string; readonly open: boolean; readonly axial?: true }
  | { readonly kind: 'arc'; readonly c: XY; readonly r: number; readonly t0: number; readonly sweep: number; readonly a: XY; readonly b: XY; readonly group: string; readonly open: boolean; readonly outward: 1 | -1 };

interface DetectedRevolveFrame {
  readonly A0: Point;
  readonly D: Point;
  readonly S: Point;
  readonly Z: Point;
  readonly segments: readonly MeridianSeg[];
  readonly totalWallCount: number;
}

const mStart = (s: MeridianSeg): XY => s.a;
const mEnd = (s: MeridianSeg): XY => s.b;
const sameXY = (p: XY, q: XY, tol: number): boolean => dist2(p, q) <= tol;

function tangentAtXY(s: { readonly kind: 'line'; readonly a: XY; readonly b: XY } | { readonly kind: 'arc'; readonly t0: number; readonly sweep: number }, end: 0 | 1): XY {
  if (s.kind === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  }
  const ang = end === 0 ? s.t0 : s.t0 + s.sweep;
  const dir = s.sweep >= 0 ? 1 : -1;
  return [-dir * Math.sin(ang), dir * Math.cos(ang)];
}

/** Outward normal from solid in (h, r) plane assuming CCW loop with interior on the left (`right = [ty, -tx]`). */
function outwardNormalXY(s: MeridianSeg, end: 0 | 1): XY {
  const [tx, ty] = tangentAtXY(s, end);
  return [ty, -tx];
}

function segmentToCurve2(s: MeridianSeg): CurveSegment2 {
  return s.kind === 'line'
    ? { kind: 'line', a: s.a, b: s.b, tag: s.group }
    : { kind: 'arc', c: s.c, r: s.r, t0: s.t0, sweep: s.sweep, tag: s.group };
}

function curve2ToProfileInputs(seg: CurveSegment2): ProfileSegmentInput[] {
  if (seg.kind === 'line') return [{ kind: 'line', start: [seg.a[1], seg.a[0]] }]; // note swapped: x=r, y=h!
  if (seg.kind !== 'arc') failShell('CAPABILITY', 'Revolved per-face Shell supports line and circular arc meridian segments.');
  // For revolveProfile about Y axis, profile point [x=r, y=h]: split arcs > 90° so endpoint rays never degenerate.
  const n = Math.max(1, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 2) - 1e-12));
  const out: ProfileSegmentInput[] = [];
  for (let k = 0; k < n; k++) {
    const tStart = seg.t0 + (seg.sweep * k) / n;
    const h = seg.c[0] + seg.r * Math.cos(tStart);
    const r = Math.max(0, seg.c[1] + seg.r * Math.sin(tStart));
    // Swapping (h, r) -> (x=r, y=h) reflects orientation: CCW in (h, r) becomes CW in (r, h)!
    out.push({
      kind: 'arc',
      start: [Math.abs(r) < 1e-12 ? 0 : r, h],
      center: [Math.abs(seg.c[1]) < 1e-12 ? 0 : seg.c[1], seg.c[0]],
      direction: seg.sweep >= 0 ? 'cw' : 'ccw',
    });
  }
  return out;
}

function detectRevolveFrameFromBrep(brep: Brep, resolved: ResolvedInput): DetectedRevolveFrame | null {
  // Check whether all faces carry coaxial descriptors (cylinder/cone/torus/sphere/plane) with 1 full-turn axis.
  if (resolved.groups.some(g => g.seamSplit ? g.faces.length < 2 : false)) return null;
  let axisOrigin: Point | null = null;
  let axisDir: Point | null = null;
  const tol = resolved.tol;

  const checkAxis = (origin: Point, dir: Point): boolean => {
    const u = unit(dir);
    if (!axisDir) {
      axisOrigin = origin;
      axisDir = u;
      return true;
    }
    const cos = dot(axisDir, u);
    if (Math.abs(Math.abs(cos) - 1) > 1e-6) return false;
    const d = sub(origin, axisOrigin!);
    const radial = dist(d, scale(axisDir, dot(d, axisDir)));
    return radial <= 1e-4 * Math.max(1, resolved.extent);
  };

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a) return null;
    if (a.kind === 'cylinder' || a.kind === 'cone') {
      if (!checkAxis(a.origin, a.axis)) return null;
    } else if (a.kind === 'torus') {
      if (!checkAxis(a.center, a.axis)) return null;
    }
  }
  if (!axisDir || !axisOrigin) {
    // Pure sphere or pure plane-sphere check: if every face is sphere centered at same C, pick Z.
    const spheres = brep.faces.map(f => f.analytic).filter(a => a?.kind === 'sphere');
    if (spheres.length === brep.faces.length && spheres.length > 0 && spheres[0]?.kind === 'sphere') {
      axisOrigin = spheres[0].center;
      axisDir = [0, 0, 1];
    } else {
      return null;
    }
  }
  const A0 = axisOrigin;
  const D = axisDir;
  for (const face of brep.faces) {
    const a = face.analytic!;
    if (a.kind === 'plane') {
      if (Math.abs(Math.abs(dot(a.normal, D)) - 1) > 1e-6) return null;
    } else if (a.kind === 'sphere') {
      const d = sub(a.center, A0);
      if (dist(d, scale(D, dot(d, D))) > 1e-4 * Math.max(1, resolved.extent)) return null;
    }
  }

  // Pick right-handed orthogonal frame (S, D, Z) so det([S, D, Z]) = +1 (matches revolveProfile orientation).
  const refVec: Point = Math.abs(D[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const S = unitCross(D, refVec);
  const Z = unitCross(S, D);
  const toHR = (p: Point): XY => {
    const q = sub(p, A0);
    const h = dot(q, D);
    const rx = dot(q, S);
    const ry = dot(q, Z);
    return [h, Math.hypot(rx, ry)];
  };

  const { loops, coedges, edges } = brepEdgeMaps(brep);
  const vertices = indexById(brep.vertices);

  // Verify this is a closed 360° revolve (each group either has seam-split meridian edge or axisymmetric edges only).
  // Extract one undirected meridian segment per LogicalFaceGroup in (h, r), then orient consistently CCW.
  const rawSegs: { a: XY; b: XY; group: string; open: boolean; kind: 'line' | 'arc'; center?: XY; r?: number; t0?: number; sweep?: number; outward?: 1 | -1; expectOut?: XY }[] = [];

  for (const g of resolved.groups) {
    const face = g.faces[0];
    const an = face.analytic!;
    if (face.loops.length !== 1) return null; // complex face loops (e.g. off-axis holes) fall through to prism/general.
    const loop = loops.get(face.loops[0])!;
    // Collect points & edges on this face mapped to (h, r).
    const facePts: XY[] = [];
    const meridianEdges: BrepEdge[] = [];
    for (const cid of loop.coedges) {
      const c = coedges.get(cid)!;
      const e = edges.get(c.edge)!;
      const v0 = vertices.get(e.vertices[0])!.point;
      const v1 = vertices.get(e.vertices[1])!.point;
      facePts.push(toHR(v0), toHR(v1));
      // Seam meridian edge has constant azimuth phi along its curve!
      const [u0, u1] = curveDomain(e.curve);
      const pm = evaluateCurve(e.curve, 0.5 * (u0 + u1));
      const ang = (p: Point) => Math.atan2(dotSub(p, A0, Z), dotSub(p, A0, S));
      const r0 = Math.hypot(dotSub(v0, A0, S), dotSub(v0, A0, Z));
      const r1 = Math.hypot(dotSub(v1, A0, S), dotSub(v1, A0, Z));
      const rm = Math.hypot(dotSub(pm, A0, S), dotSub(pm, A0, Z));
      const samePhi = (r0 <= tol || r1 <= tol || rm <= tol)
        ? Math.abs(Math.abs(dot(dir3(v1, v0), D))) < 1 // might be pole-to-rim
        : (Math.abs(Math.sin(ang(v0) - ang(pm))) < 1e-4 && Math.abs(Math.sin(ang(v1) - ang(pm))) < 1e-4);
      if (samePhi && (e.curve.degree === 1 ? Math.hypot(toHR(v1)[0] - toHR(v0)[0], toHR(v1)[1] - toHR(v0)[1]) > tol : true)) {
        // Check mid-chord doesn't deviate in azimuth for curved meridian segments (spheres/tori).
        const vm = sub(pm, A0), vx = dot(vm, S), vy = dot(vm, Z);
        const v0m = sub(v0, A0);
        const checkMid = (p: Point) => {
          const d = sub(p, A0);
          return Math.hypot(dot(d, S), dot(d, Z));
        };
        if (checkMid(v0) <= tol || checkMid(v1) <= tol || Math.abs(vx * dot(v0m, Z) - vy * dot(v0m, S)) <= 1e-4 * Math.max(1, resolved.extent) * rm) {
          if (Math.hypot(toHR(v1)[0] - toHR(v0)[0], toHR(v1)[1] - toHR(v0)[1]) > tol || rm > tol) {
            meridianEdges.push(e);
          }
        }
      }
    }
    const hs = facePts.map(p => p[0]), rs = facePts.map(p => p[1]);
    const hMin = Math.min(...hs), hMax = Math.max(...hs), rMin = Math.min(...rs), rMax = Math.max(...rs);
    const isOpen = resolved.openSet.has(g.name);

    if (an.kind === 'plane') {
      if (Math.abs(hMax - hMin) > 1e-4 * Math.max(1, resolved.extent)) return null;
      const h = (hMin + hMax) / 2;
      const nH = dot(an.normal, D) >= 0 ? 1 : -1;
      rawSegs.push({
        a: [h, Math.abs(rMin) <= tol ? 0 : rMin],
        b: [h, Math.abs(rMax) <= tol ? 0 : rMax],
        group: g.name,
        open: isOpen,
        kind: 'line',
        expectOut: [nH, 0],
      });
    } else if (an.kind === 'cylinder') {
      rawSegs.push({
        a: [hMin, an.radius],
        b: [hMax, an.radius],
        group: g.name,
        open: isOpen,
        kind: 'line',
        expectOut: [0, an.outward],
      });
    } else if (an.kind === 'cone') {
      const ha = dotSub(an.origin, A0, D);
      const slopeSign = dot(an.axis, D) >= 0 ? 1 : -1;
      const rAt = (h: number) => an.radius + slopeSign * (h - ha) * Math.tan(an.halfAngle);
      const nh = -an.outward * slopeSign * Math.sin(an.halfAngle);
      const nr = an.outward * Math.cos(an.halfAngle);
      rawSegs.push({
        a: [hMin, Math.max(0, rAt(hMin))],
        b: [hMax, Math.max(0, rAt(hMax))],
        group: g.name,
        open: isOpen,
        kind: 'line',
        expectOut: [nh, nr],
      });
    } else if (an.kind === 'sphere' || an.kind === 'torus') {
      // Find meridian curve endpoints on this face.
      const centerHR: XY = an.kind === 'sphere'
        ? [dotSub(an.center, A0, D), 0]
        : [dotSub(an.center, A0, D), an.majorRadius];
      const rad = an.kind === 'sphere' ? an.radius : an.minorRadius;
      // Distinct HR vertices of the meridian arc (deduplicate points at same (h, r)).
      const uniqueHR: XY[] = [];
      for (const p of facePts) {
        if (!uniqueHR.some(q => sameXY(p, q, 1e-4 * Math.max(1, resolved.extent)))) uniqueHR.push(p);
      }
      if (uniqueHR.length < 2) return null;
      // Pick the two endpoints across the arc (if 2 halves split, both have same 2 unique endpoints in (h,r)!).
      const p0 = uniqueHR[0], p1 = uniqueHR[uniqueHR.length - 1];
      const a0 = Math.atan2(p0[1] - centerHR[1], p0[0] - centerHR[0]);
      const a1 = Math.atan2(p1[1] - centerHR[1], p1[0] - centerHR[0]);
      // Test midpoint on candidate meridian edge (or face points) to pick the shorter vs longer arc lying in r >= 0.
      const sampleHR = meridianEdges.length
        ? toHR(evaluateCurve(meridianEdges[0].curve, 0.5 * (curveDomain(meridianEdges[0].curve)[0] + curveDomain(meridianEdges[0].curve)[1])))
        : (() => {
          const midA = a0 + (((a1 - a0 + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) * 0.5;
          return [centerHR[0] + rad * Math.cos(midA), centerHR[1] + rad * Math.sin(midA)] as XY;
        })();
      let sw = a1 - a0;
      while (sw <= -Math.PI) sw += 2 * Math.PI;
      while (sw > Math.PI) sw -= 2 * Math.PI;
      const alt = sw >= 0 ? sw - 2 * Math.PI : sw + 2 * Math.PI;
      const distAt = (s: number) => {
        const am = a0 + 0.5 * s;
        return Math.hypot(centerHR[0] + rad * Math.cos(am) - sampleHR[0], centerHR[1] + rad * Math.sin(am) - sampleHR[1]);
      };
      const sweep = distAt(sw) <= distAt(alt) ? sw : alt;
      const midA = a0 + 0.5 * sweep;
      const eOut: XY = [an.outward * Math.cos(midA), an.outward * Math.sin(midA)];
      rawSegs.push({
        a: [Math.abs(p0[0]) < 1e-12 ? 0 : p0[0], p0[1] <= tol ? 0 : p0[1]],
        b: [Math.abs(p1[0]) < 1e-12 ? 0 : p1[0], p1[1] <= tol ? 0 : p1[1]],
        group: g.name,
        open: isOpen,
        kind: 'arc',
        center: centerHR,
        r: rad,
        t0: a0,
        sweep,
        outward: an.outward,
        expectOut: eOut,
      });
    } else {
      return null;
    }
  }

  if (rawSegs.length < 2) return null;
  const snapTol = Math.max(1e-5, tol * 10);

  // Orient rawSeg0 so its right normal matches expectOut0 (`CCW` in (h, r)).
  const orientedSeg = (seg: typeof rawSegs[number], reverse: boolean): MeridianSeg => {
    const a = reverse ? seg.b : seg.a, b = reverse ? seg.a : seg.b;
    if (seg.kind === 'line') return { kind: 'line', a, b, group: seg.group, open: seg.open };
    const t0 = reverse ? seg.t0! + seg.sweep! : seg.t0!;
    const sweep = reverse ? -seg.sweep! : seg.sweep!;
    return { kind: 'arc', c: seg.center!, r: seg.r!, t0, sweep, a, b, group: seg.group, open: seg.open, outward: seg.outward! };
  };

  const rightMatches = (s: MeridianSeg, expect: XY): boolean => {
    const n = outwardNormalXY(s, 0);
    // Use mid-tangent for curved arcs.
    if (s.kind === 'arc') {
      const am = s.t0 + 0.5 * s.sweep, dir = s.sweep >= 0 ? 1 : -1;
      const tx = -dir * Math.sin(am), ty = dir * Math.cos(am);
      return ty * expect[0] - tx * expect[1] > 0;
    }
    return dot2(n, expect) > 0;
  };

  // Chain segments around meridian contour (joining across pole axis segments where r = 0 if needed).
  const orientedAll = rawSegs.map(s => {
    const fwd = orientedSeg(s, false);
    return rightMatches(fwd, s.expectOut!) ? fwd : orientedSeg(s, true);
  });

  // Sort orientedAll into contiguous chain(s) matching endpoints.
  const unused = [...orientedAll];
  // Prefer starting at a r=0 pole segment if one exists so open chains run startPole -> endPole cleanly.
  const poleIdx = unused.findIndex(s => s.a[1] <= snapTol);
  const ordered: MeridianSeg[] = [unused.splice(poleIdx >= 0 ? poleIdx : 0, 1)[0]];
  while (unused.length) {
    const tail = mEnd(ordered[ordered.length - 1]);
    const idx = unused.findIndex(s => sameXY(mStart(s), tail, snapTol));
    if (idx < 0) {
      // Closed ring reached axis pole at tail (`r=0`), check if remaining begins at pole `r=0` -> connect via axis!
      const nextPole = unused.findIndex(s => tail[1] <= snapTol && mStart(s)[1] <= snapTol);
      if (nextPole >= 0) {
        ordered.push(unused.splice(nextPole, 1)[0]);
        continue;
      }
      return null;
    }
    ordered.push(unused.splice(idx, 1)[0]);
  }
  return { A0, D, S, Z, segments: ordered, totalWallCount: ordered.length };
}

function offsetMeridianSeg(s: MeridianSeg, t: number, sign: 1 | -1 = -1): MeridianSeg {
  // sign = -1 moves INWARD (opposite to outwardNormal).
  if (s.kind === 'line') {
    const n = outwardNormalXY(s, 0);
    const shift: XY = [sign * t * n[0], sign * t * n[1]];
    return { ...s, a: [s.a[0] + shift[0], s.a[1] + shift[1]], b: [s.b[0] + shift[0], s.b[1] + shift[1]] };
  }
  // Arc: outward === +1 -> radius shrinks by t inward; outward === -1 -> radius grows by t inward.
  const nextR = s.r + sign * s.outward * t;
  if (!(nextR > 0)) failShell('PARAMETER', `[OFFSET_FOLDS] face ${s.group} curves more tightly than the wall ${t} mm — the offset turns over.`);
  if (s.outward === 1 && nextR < NEAR_RADIUS_MM) failShell('PARAMETER', `[WALL_NEAR_RADIUS] a wall of ${t} mm on ${s.group} leaves a core below ${NEAR_RADIUS_MM} mm.`);
  const a: XY = [s.c[0] + nextR * Math.cos(s.t0), s.c[1] + nextR * Math.sin(s.t0)];
  const b: XY = [s.c[0] + nextR * Math.cos(s.t0 + s.sweep), s.c[1] + nextR * Math.sin(s.t0 + s.sweep)];
  return { ...s, r: nextR, a, b };
}

function intersectLines2D(a0: XY, a1: XY, b0: XY, b1: XY): XY | null {
  const dax = a1[0] - a0[0], day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
  const det = dax * dby - day * dbx;
  if (Math.abs(det) <= 1e-12 * Math.hypot(dax, day) * Math.hypot(dbx, dby)) return null;
  const rx = b0[0] - a0[0], ry = b0[1] - a0[1];
  const s = (rx * dby - ry * dbx) / det;
  return [a0[0] + s * dax, a0[1] + s * day];
}

function intersectLineCircle2D(a0: XY, a1: XY, c: XY, r: number, near: XY): XY | null {
  const dx = a1[0] - a0[0], dy = a1[1] - a0[1];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) return null;
  const fx = a0[0] - c[0], fy = a0[1] - c[1];
  const B = fx * dx + fy * dy;
  const C = fx * fx + fy * fy - r * r;
  const disc = B * B - l2 * C;
  if (disc < -1e-9 * l2 * Math.max(1, r * r)) return null;
  const sd = Math.sqrt(Math.max(0, disc));
  const cands: XY[] = [(-B - sd) / l2, (-B + sd) / l2].map(u => [a0[0] + u * dx, a0[1] + u * dy] as XY);
  return Math.hypot(cands[0][0] - near[0], cands[0][1] - near[1]) <= Math.hypot(cands[1][0] - near[0], cands[1][1] - near[1])
    ? cands[0] : cands[1];
}

function intersectCircleCircle2D(c0: XY, r0: number, c1: XY, r1: number, near: XY): XY | null {
  const dx = c1[0] - c0[0], dy = c1[1] - c0[1], d = Math.hypot(dx, dy);
  if (!(d > 1e-12) || d > r0 + r1 + 1e-9 || d < Math.abs(r0 - r1) - 1e-9) return null;
  const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r0 * r0 - a * a));
  const ux = dx / d, uy = dy / d;
  const px = c0[0] + a * ux, py = c0[1] + a * uy;
  const q1: XY = [px - h * uy, py + h * ux], q2: XY = [px + h * uy, py - h * ux];
  return dist2(q1, near) <= dist2(q2, near) ? q1 : q2;
}

function wrapArcSweep(raw: number, sign: 1 | -1): number {
  let sw = raw;
  while (sign > 0 && sw < 0) sw += 2 * Math.PI;
  while (sign > 0 && sw > 2 * Math.PI) sw -= 2 * Math.PI;
  while (sign < 0 && sw > 0) sw -= 2 * Math.PI;
  while (sign < 0 && sw < -2 * Math.PI) sw += 2 * Math.PI;
  return sw;
}

function intersectSeg2Supports(
  a: { readonly kind: string; readonly a?: XY; readonly b?: XY; readonly c?: XY; readonly r?: number },
  b: { readonly kind: string; readonly a?: XY; readonly b?: XY; readonly c?: XY; readonly r?: number },
  near: XY,
): XY | null {
  if (a.kind === 'line' && b.kind === 'line') return intersectLines2D(a.a!, a.b!, b.a!, b.b!);
  if (a.kind === 'line' && b.kind === 'arc') return intersectLineCircle2D(a.a!, a.b!, b.c!, b.r!, near);
  if (a.kind === 'arc' && b.kind === 'line') return intersectLineCircle2D(b.a!, b.b!, a.c!, a.r!, near);
  if (a.kind === 'arc' && b.kind === 'arc') return intersectCircleCircle2D(a.c!, a.r!, b.c!, b.r!, near);
  return null;
}

function intersectMeridianSupports(a: MeridianSeg, b: MeridianSeg, near: XY): XY | null {
  return intersectSeg2Supports(a, b, near);
}

function retrimMeridianPair(a: MeridianSeg, b: MeridianSeg, pt: XY): [MeridianSeg, MeridianSeg] {
  const trimEnd = (s: MeridianSeg, p: XY): MeridianSeg => {
    if (s.kind === 'line') return { ...s, b: p };
    const sw = wrapArcSweep(Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.t0, s.sweep >= 0 ? 1 : -1);
    return { ...s, sweep: sw, b: p };
  };
  const trimStart = (s: MeridianSeg, p: XY): MeridianSeg => {
    if (s.kind === 'line') return { ...s, a: p };
    const startAng = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]);
    const sw = wrapArcSweep(s.t0 + s.sweep - startAng, s.sweep >= 0 ? 1 : -1);
    return { ...s, t0: startAng, sweep: sw, a: p };
  };
  return [trimEnd(a, pt), trimStart(b, pt)];
}

function validMeridianLength(orig: MeridianSeg, moved: MeridianSeg, tol: number): boolean {
  if (moved.kind === 'line') {
    const ox = orig.b[0] - orig.a[0], oy = orig.b[1] - orig.a[1];
    const nx = moved.b[0] - moved.a[0], ny = moved.b[1] - moved.a[1];
    const olen = Math.hypot(ox, oy) || 1, nlen = Math.hypot(nx, ny);
    return nlen > tol && (nx * ox + ny * oy) / olen > tol;
  }
  return moved.r > tol && moved.r * Math.abs(moved.sweep) > tol && (moved.sweep >= 0) === (orig.kind === 'arc' && orig.sweep >= 0);
}

function orientProfileCCWWithTags(
  segs: readonly CurveSegment2[],
  tags: readonly string[],
): { profile: ProfileSegmentInput[]; faceTags: string[] } {
  const expanded = segs.flatMap((s, idx) =>
    curve2ToProfileInputs(s).map(seg => ({ seg, faceTag: tags[idx] })),
  );
  // Compute signed area in (x = r, y = h) polygon approximation (including arc chord/sagitta check):
  const ringPts = expanded.map(e => e.seg.start);
  let signedArea2 = 0;
  for (let i = 0; i < ringPts.length; i++) {
    const a = ringPts[i], b = ringPts[(i + 1) % ringPts.length];
    signedArea2 += a[0] * b[1] - b[0] * a[1];
  }
  if (signedArea2 >= 0) {
    return { profile: expanded.map(e => e.seg), faceTags: expanded.map(e => e.faceTag) };
  }
  // Reverse segment order cleanly while preserving each segment's own faceTag and flipping arc direction.
  const n = expanded.length;
  const profile: ProfileSegmentInput[] = [];
  const faceTags: string[] = [];
  for (let k = n - 1; k >= 0; k--) {
    const cur = expanded[k], nextStart = expanded[(k + 1) % n].seg.start;
    if (cur.seg.kind === 'line') {
      profile.push({ kind: 'line', start: nextStart });
    } else if (cur.seg.kind === 'arc') {
      profile.push({
        kind: 'arc',
        start: nextStart,
        center: cur.seg.center,
        direction: cur.seg.direction === 'ccw' ? 'cw' : 'ccw',
      });
    }
    faceTags.push(cur.faceTag);
  }
  return { profile, faceTags };
}

function tryPerFaceRevolvedShell(
  brep: Brep,
  resolved: ResolvedInput,
  at: string,
  revolved?: RevolveInput,
): PerFaceShellResult | null {
  const detected = detectRevolveFrameFromBrep(brep, resolved);
  if (!detected && !revolved) return null;
  if (!detected) return null; // partial revolve or multi-region falls back cleanly

  const { A0, D, S, Z, segments } = detected;
  const tol = resolved.tol;
  const snapTol = Math.max(1e-5, tol * 10);
  const segCount = segments.length;

  // Separate closed loop (no axis segments, e.g. torus/tube) from pole-terminated chain (`r=0` at ends).
  const isPoleChain = segments[0].a[1] <= snapTol || segments[segCount - 1].b[1] <= snapTol;
  const keptFlags = segments.map(s => !s.open);

  // Rotate meridian if closed ring and opened segment exists so kept block is one contiguous array.
  let chain = [...segments];
  if (!isPoleChain && keptFlags.includes(false)) {
    const firstOpen = chain.findIndex(s => s.open);
    chain = [...chain.slice(firstOpen + 1), ...chain.slice(0, firstOpen + 1)];
  }
  const firstKept = chain.findIndex(s => !s.open);
  const lastKept = chain.length - 1 - [...chain].reverse().findIndex(s => !s.open);
  const keptOrig = chain.slice(firstKept, lastKept + 1);
  if (keptOrig.some(s => s.open)) {
    failShell('CAPABILITY', '[SHELL_DISCONNECTED] Opening those revolved faces leaves disconnected wall sections.');
  }

  // Offset every kept meridian segment inward by its wall thickness.
  const offsetSegs = keptOrig.map(s => offsetMeridianSeg(s, resolved.wallMap.get(s.group)!, -1));

  // Connect consecutive kept segments: smooth tangent steps vs non-tangent corner reintersection.
  const innerSegs: MeridianSeg[] = [];
  const stepTags: { index: number; tag: string }[] = [];
  const innerTag = (group: string) => `${at}.in.${group}`;

  let current = offsetSegs[0];
  for (let i = 0; i + 1 < offsetSegs.length; i++) {
    const origA = keptOrig[i], origB = keptOrig[i + 1];
    let nextSeg = offsetSegs[i + 1];
    const tA = tangentAtXY(origA, 1), tB = tangentAtXY(origB, 0);
    const tangentDot = dot2(tA, tB);
    if (tangentDot > EPS_DIR) {
      // G1 tangent junction (e.g. capsule equator): direct match or explicit step line across normal discontinuity.
      const gap = dist2(current.b, nextSeg.a);
      innerSegs.push(current);
      if (gap > snapTol) {
        const tag = `${at}.step${stepTags.length}`;
        stepTags.push({ index: innerSegs.length, tag });
        innerSegs.push({ kind: 'line', a: current.b, b: nextSeg.a, group: tag, open: false });
      }
      current = nextSeg;
    } else {
      const hit = intersectMeridianSupports(current, nextSeg, mEnd(origA));
      if (!hit || hit[1] < -snapTol) {
        failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse or fold a revolved corner.');
      }
      const clamped: XY = [hit[0], Math.abs(hit[1]) <= snapTol ? 0 : hit[1]];
      [current, nextSeg] = retrimMeridianPair(current, nextSeg, clamped);
      if (!validMeridianLength(origA, current, tol)) {
        failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thicknesses collapse revolved face "${origA.group}".`);
      }
      innerSegs.push(current);
      current = nextSeg;
    }
  }
  innerSegs.push(current);

  const lastInner = innerSegs[innerSegs.length - 1], lastOrig = keptOrig[keptOrig.length - 1];
  if (!validMeridianLength(lastOrig, lastInner, tol)) {
    failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thicknesses collapse revolved face "${lastOrig.group}".`);
  }

  // Clamp pole intersections on closed ends to exact axis (r = 0).
  const trimPoleEnd = (seg: MeridianSeg, atEnd: 0 | 1): MeridianSeg => {
    const pt = atEnd === 0 ? seg.a : seg.b;
    if (seg.kind === 'line') {
      // Horizontal line at r=const has dir along h (`a[1] === b[1]`): cannot hit r=0 unless line ends on axis already!
      const dh = seg.b[0] - seg.a[0], dr = seg.b[1] - seg.a[1];
      if (Math.abs(dr) <= 1e-12 * Math.max(1, Math.abs(dh))) {
        if (Math.abs(pt[1]) <= snapTol) return atEnd === 0 ? { ...seg, a: [pt[0], 0] } : { ...seg, b: [pt[0], 0] };
        failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thickness prevents closed pole termination.');
      }
      const uAxis = (0 - seg.a[1]) / dr;
      const hHit = seg.a[0] + uAxis * dh;
      return atEnd === 0 ? { ...seg, a: [hHit, 0] } : { ...seg, b: [hHit, 0] };
    }
    const dy = 0 - seg.c[1];
    if (Math.abs(dy) > seg.r + snapTol) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Spherical/toroidal wall offset cannot close on the revolution axis.');
    }
    const dx = Math.sqrt(Math.max(0, seg.r * seg.r - dy * dy));
    const cand1: XY = [seg.c[0] - dx, 0], cand2: XY = [seg.c[0] + dx, 0];
    const polePt = Math.hypot(cand1[0] - pt[0], cand1[1]) <= Math.hypot(cand2[0] - pt[0], cand2[1]) ? cand1 : cand2;
    return atEnd === 0 ? retrimMeridianPair(seg, seg, polePt)[1] : retrimMeridianPair(seg, seg, polePt)[0];
  };

  // Validate rim boundary intersections when end faces are opened.
  const openedStart = keptOrig[0].a[1] > snapTol && isPoleChain;
  const openedEnd = keptOrig[keptOrig.length - 1].b[1] > snapTol && isPoleChain;
  const allOpen = resolved.openSet.size > 0;

  if (!allOpen) {
    // Closed revolved solid -> inner cavity trimmed to axis at both poles (if pole chain) + withCavities.
    if (isPoleChain) {
      innerSegs[0] = trimPoleEnd(innerSegs[0], 0);
      innerSegs[innerSegs.length - 1] = trimPoleEnd(innerSegs[innerSegs.length - 1], 1);
      if (!validMeridianLength(keptOrig[0], innerSegs[0], tol) || !validMeridianLength(lastOrig, innerSegs[innerSegs.length - 1], tol)) {
        failShell('PARAMETER', '[SHELL_NO_HOLLOW] Closed wall thicknesses leave no cavity inside this revolved body.');
      }
    }
    // Check inner chain lies strictly inside outer chain (`area > tol^2`, no crossing against outer segments).
    const innerCurveSegs = innerSegs.map(s => segmentToCurve2(s));
    const innerClosedRing: CurveSegment2[] = [...innerCurveSegs];
    const hEnd = innerSegs[innerSegs.length - 1].b, hStart = innerSegs[0].a;
    if (!sameXY(hEnd, hStart, snapTol)) {
      innerClosedRing.push({ kind: 'line', a: hEnd, b: hStart, tag: '__axis' });
    }
    const outerCurveSegs = chain.map(s => segmentToCurve2(s));
    if (!sameXY(mEnd(chain[chain.length - 1]), mStart(chain[0]), snapTol)) {
      outerCurveSegs.push({ kind: 'line', a: mEnd(chain[chain.length - 1]), b: mStart(chain[0]), tag: '__axis' });
    }
    const cavityArea = regionArea({ outer: innerClosedRing, holes: [] });
    if (!(cavityArea > tol * tol)) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses leave no cavity inside this revolved body.');
    }
    // Check non-crossing between inner cavity boundary and outer boundary (`difference(cavity, outer) === empty`).
    const cTol = curveTolerance([outerCurveSegs, innerClosedRing]);
    const diffOutside = booleanCurveRegions([innerClosedRing], [outerCurveSegs], 'difference', cTol);
    if (diffOutside.some(r => regionArea(r) > cTol * cTol)) {
      failShell('PARAMETER', '[WALL_TOO_THIN] Inward wall offset crosses the outer boundary of this revolved body.');
    }

    const rawTags = innerClosedRing.map(seg =>
      seg.tag === '__axis' ? '__axis' : stepTags.some(st => st.tag === seg.tag) ? seg.tag! : innerTag(seg.tag!),
    );
    const orderedCav = orientProfileCCWWithTags(innerClosedRing, rawTags);
    const revInput: RevolveInput = {
      id: `${at}_in`,
      profile: orderedCav.profile,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    };
    const cavityLocal = revolveProfile(revInput);
    const renameCavity = (name: string): string => {
      const m = new RegExp(`^${at}_in\\.side(\\d+)(?:#(\\d+))?$`).exec(name);
      if (!m) return name;
      const idx = Number(m[1]), targetBase = orderedCav.faceTags[idx] ?? name;
      return m[2] ? `${targetBase}#${m[2]}` : targetBase;
    };
    const cavityWorld = transformBrep(cavityLocal, {
      // Map (x=r, y=h, z) -> A0 + h*D + x*S + y_z*Z (`D` along Z-axis of revolve? No, `revolve.ts` turns X around Y!).
      // In revolveProfile with axis Y (`origin=[0,0], direction=[0,1]`):
      // `(x_prof, y_prof, z_prof)` -> `d = [0,1,0], s = [-1,0,0]` (`side` flips to keep r>0 so `S=[1,0,0], D=[0,1,0], Z=[0,0,1]`!).
      // Thus point `(r, h, 0)` turns by phi into `X = r cos(phi), Y = h, Z = r sin(phi)`!
      // Matrix maps `(X, Y, Z)` -> `A0 + X*S + Y*D + Z*Z`: columns are `[S, D, Z]`!
      matrix: [S[0], D[0], Z[0], S[1], D[1], Z[1], S[2], D[2], Z[2]],
      offset: A0,
    }, renameCavity);
    const result = withCavities(brep, cavityWorld, { family: 'shell', id: at });
    const innerVolume = revolveMassProperties(revInput, 1).volume;
    return {
      brep: result,
      mass: density => {
        const outerMass = brepMassProperties(brep, density);
        const cavMassLocal = revolveMassProperties(revInput, density);
        const R = [S, D, Z];
        const rotateInertia = (tensor: readonly (readonly number[])[]) => [0, 1, 2].map(i => [0, 1, 2].map(j => {
          let sum = 0;
          for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) sum += R[p][i] * tensor[p][q] * R[q][j];
          return sum;
        }));
        const [cx, cy, cz] = cavMassLocal.centroid;
        const cavCentroid = add(A0, add(scale(S, cx), addScaled(scale(D, cy), Z, cz)));
        const cavInertiaC = rotateInertia(cavMassLocal.inertia);
        const V = outerMass.volume - innerVolume;
        const mOut = outerMass.mass, mCav = cavMassLocal.mass;
        const M = mOut - mCav;
        const centroid = scale(subScaled(scale(outerMass.centroid, mOut), cavCentroid, mCav), 1 / M);
        const steiner = (m: number, dc: Point) => {
          const d2 = lenSq(dc);
          return (i: number, j: number) => m * ((i === j ? d2 : 0) - dc[i] * dc[j]);
        };
        const dOut = sub(outerMass.centroid, centroid), dCav = sub(cavCentroid, centroid);
        const sOut = steiner(mOut, dOut), sCav = steiner(mCav, dCav);
        const I = [0, 1, 2].map(i => [0, 1, 2].map(j =>
          outerMass.inertia[i][j] + sOut(i, j) - (cavInertiaC[i][j] + sCav(i, j)),
        )) as unknown as MassProperties['inertia'];
        return { volume: V, mass: M, centroid, inertia: I, method: 'closed-form', siInertia: outerMass.siInertia };
      },
    };
  }

  // Open revolved body: build the solid wall cross-section loop directly (`outer[kept] + rim + rev(inner) + rim`).
  if (openedStart) {
    // At start open boundary, rim cuts along perpendicular radial/cap direction from outer `keptOrig[0].a` to `innerSegs[0]`.
    const openPrev = chain[firstKept - 1];
    if (openPrev && openPrev.kind === 'line' && Math.abs(openPrev.b[0] - openPrev.a[0]) <= snapTol) {
      // Opened planar cap at h = const -> intersect first inner line/arc against h = openPrev.b[0].
      const hRim = keptOrig[0].a[0];
      const rimLine: MeridianSeg = { kind: 'line', a: [hRim, 0], b: [hRim, Math.max(1, resolved.extent) * 2], group: '__rim', open: false };
      const hit = intersectMeridianSupports(innerSegs[0], rimLine, keptOrig[0].a);
      if (hit && hit[1] > tol) innerSegs[0] = retrimMeridianPair(rimLine, innerSegs[0], hit)[1];
    }
  } else if (isPoleChain) {
    innerSegs[0] = trimPoleEnd(innerSegs[0], 0);
  }
  if (openedEnd) {
    const openNext = chain[lastKept + 1];
    if (openNext && openNext.kind === 'line' && Math.abs(openNext.b[0] - openNext.a[0]) <= snapTol) {
      const hRim = keptOrig[keptOrig.length - 1].b[0];
      const rimLine: MeridianSeg = { kind: 'line', a: [hRim, 0], b: [hRim, Math.max(1, resolved.extent) * 2], group: '__rim', open: false };
      const hit = intersectMeridianSupports(innerSegs[innerSegs.length - 1], rimLine, keptOrig[keptOrig.length - 1].b);
      if (hit && hit[1] > tol) innerSegs[innerSegs.length - 1] = retrimMeridianPair(innerSegs[innerSegs.length - 1], rimLine, hit)[0];
    }
  } else if (isPoleChain) {
    innerSegs[innerSegs.length - 1] = trimPoleEnd(innerSegs[innerSegs.length - 1], 1);
  }

  for (let i = 0; i < keptOrig.length; i++) {
    // Verify inner segment corresponding to orig `keptOrig[i]` wasn't inverted/collapsed by rim cut.
    const innerMatch = innerSegs.find(s => s.group === keptOrig[i].group);
    if (!innerMatch || !validMeridianLength(keptOrig[i], innerMatch, tol)) {
      failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thicknesses leave no valid revolved wall for "${keptOrig[i].group}".`);
    }
  }

  // Assemble single closed CCW wall loop in (h, r) half-plane: outer(kept) -> rimEnd -> rev(inner) -> rimStart.
  const wallLoop: CurveSegment2[] = [];
  const rawWallTags: string[] = [];
  const pushCurve = (c: CurveSegment2, faceName: string) => {
    wallLoop.push(c);
    rawWallTags.push(faceName);
  };

  for (const s of keptOrig) pushCurve(segmentToCurve2(s), s.group);
  const endOuterPt = mEnd(keptOrig[keptOrig.length - 1]);
  const endInnerPt = mEnd(innerSegs[innerSegs.length - 1]);
  if (!sameXY(endOuterPt, endInnerPt, snapTol)) {
    const endOpenName = chain[lastKept + 1]?.group ?? (chain[0]?.open ? chain[0].group : 'open');
    const isAxisEnd = endOuterPt[1] <= snapTol && endInnerPt[1] <= snapTol;
    pushCurve(lineSeg2(endOuterPt, endInnerPt), isAxisEnd ? '__axis' : `${at}.rim.${endOpenName}`);
  }
  for (let i = innerSegs.length - 1; i >= 0; i--) {
    const s = innerSegs[i];
    const name = stepTags.some(st => st.tag === s.group) ? s.group : innerTag(s.group);
    pushCurve(segReverse(segmentToCurve2(s)), name);
  }
  const startInnerPt = mStart(innerSegs[0]);
  const startOuterPt = mStart(keptOrig[0]);
  if (!sameXY(startInnerPt, startOuterPt, snapTol)) {
    const startOpenName = chain[firstKept - 1]?.group ?? (chain[chain.length - 1]?.open ? chain[chain.length - 1].group : 'open');
    const isAxisStart = startOuterPt[1] <= snapTol && startInnerPt[1] <= snapTol;
    pushCurve(lineSeg2(startInnerPt, startOuterPt), isAxisStart ? '__axis' : `${at}.rim.${startOpenName}`);
  }

  // Verify the assembled wall meridian loop is positive area, simple, and free of self-intersections!
  const wallTol = curveTolerance([wallLoop]);
  const area = regionArea({ outer: wallLoop, holes: [] });
  if (!(area > wallTol * wallTol)) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse this open revolved shell.');
  }
  for (let i = 0; i < wallLoop.length; i++) {
    for (let j = i + 2; j < wallLoop.length; j++) {
      if (i === 0 && j === wallLoop.length - 1) continue;
      if (intersectSegments(wallLoop[i], wallLoop[j], wallTol).length > 0) {
        failShell('PARAMETER', '[WALL_TOO_THIN] Opposite or adjacent walls cross inside this revolved body.');
      }
    }
  }

  const orderedWall = orientProfileCCWWithTags(wallLoop, rawWallTags);
  const solidInput: RevolveInput = {
    id: `${at}_rev`,
    profile: orderedWall.profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  };
  const wallLocal = revolveProfile(solidInput);
  const renameWall = (name: string): string => {
    const m = new RegExp(`^${at}_rev\\.side(\\d+)(?:#(\\d+))?$`).exec(name);
    if (!m) return name;
    const idx = Number(m[1]);
    const targetBase = orderedWall.faceTags[idx] ?? name;
    return m[2] ? `${targetBase}#${m[2]}` : targetBase;
  };
  const wallWorld = transformBrep(wallLocal, {
    matrix: [S[0], D[0], Z[0], S[1], D[1], Z[1], S[2], D[2], Z[2]],
    offset: A0,
  }, renameWall);
  return {
    brep: wallWorld,
    mass: density => {
      const mLocal = revolveMassProperties(solidInput, density);
      const R = [S, D, Z];
      const movedInertia = [0, 1, 2].map(i => [0, 1, 2].map(j => {
        let sum = 0;
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) sum += R[p][i] * mLocal.inertia[p][q] * R[q][j];
        return sum;
      })) as unknown as MassProperties['inertia'];
      const [cx, cy, cz] = mLocal.centroid;
      const centroid = add(A0, add(scale(S, cx), addScaled(scale(D, cy), Z, cz)));
      return { ...mLocal, centroid, inertia: movedInertia };
    },
  };
}

// ============================================================================================================
// Route 2: Convex Trivalent Polyhedra and Solids with Three Ordered Plane Families
// ============================================================================================================

function makePlanarFaceSurface(id: string, face: BrepFace, pts: readonly Point[], normal: Point): { surface: Surface; chart: NonNullable<ReturnType<typeof affineChart>> } {
  const c0 = affineChart(face.surface, face.sense);
  let uDir: Point, vDir: Point, origin: Point;
  if (c0) {
    uDir = unit(c0.u);
    vDir = unitCross(normal, uDir);
    if (dot(cross(uDir, vDir), normal) < 0) vDir = neg(vDir);
    origin = pts[0];
  } else {
    const ref: Point = Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    uDir = unitCross(normal, ref);
    vDir = unitCross(normal, uDir);
    origin = pts[0];
  }
  const us = pts.map(p => dotSub(p, origin, uDir));
  const vs = pts.map(p => dotSub(p, origin, vDir));
  const pad = Math.max(0.1, 0.05 * Math.max(1, Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)));
  const u0 = Math.min(...us) - pad, u1 = Math.max(...us) + pad;
  const v0 = Math.min(...vs) - pad, v1 = Math.max(...vs) + pad;
  const pAt = (u: number, v: number): Point => add(origin, addScaled(scale(uDir, u), vDir, v));
  const surface: Surface = makeSurface(id, 1, 1, [0, 0, 1, 1], [0, 0, 1, 1], [[pAt(u0, v0), pAt(u0, v1)], [pAt(u1, v0), pAt(u1, v1)]], [[1, 1], [1, 1]]);
  const chart = affineChart(surface, 'forward')!;
  return { surface, chart };
}

function intersectShiftedFaces(faces: readonly BrepFace[], planes: ReadonlyMap<string, ShellPlane>): Point | null {
  const [a, b, c] = faces.map(f => planes.get(f.id)!);
  return solvePlaneTriple(a.n, a.d - a.shift, b.n, b.d - b.shift, c.n, c.d - c.shift);
}

function tryPerFacePolyhedralShell(
  brep: Brep,
  resolved: ResolvedInput,
  at: string,
): PerFaceShellResult | null {
  // The cavity builder retains the source incidence and one outer loop per planar face.
  if (brep.faces.some(f => f.loops.length !== 1)) return null;
  const planes = new Map<string, ShellPlane>();
  const groupName = (face: BrepFace) => resolved.faceToGroup.get(face.id)!.name;
  for (const face of brep.faces) {
    try {
      const g = faceGeometry(face);
      if (g.kind !== 'plane') return null;
      const name = groupName(face);
      const shift = resolved.openSet.has(name) ? 0 : resolved.wallMap.get(name)!;
      planes.set(face.id, { face, n: g.n, d: dot(g.o, g.n), shift });
    } catch { return null; }
  }
  if (brep.edges.some(e => e.curve.degree !== 1)) return null;

  const loops = indexById(brep.loops);
  const coedges = indexById(brep.coedges);
  const vertices = indexById(brep.vertices);
  const loopToFace = brepLoopToFace(brep);

  // Convexity check: every vertex lies on negative/zero side of every face plane.
  const tol = resolved.tol;
  const convexSlack = Math.max(1e-5, 64 * Number.EPSILON * Math.max(1, resolved.extent));
  const convex = !brep.faces.some(f => {
    const p = planes.get(f.id)!;
    return brep.vertices.some(v => dot(p.n, v.point) - p.d > convexSlack);
  });


  // Vertex -> incident faces (`== 3`).
  const vertFaces = new Map<string, BrepFace[]>();
  const edgeFacePair = new Map<string, [BrepFace, BrepFace]>();
  for (const v of brep.vertices) vertFaces.set(v.id, []);
  for (const edge of brep.edges) {
    const uses = brep.coedges.filter(c => c.edge === edge.id);
    if (uses.length !== 2) return null;
    const f0 = loopToFace.get(uses[0].loop)!, f1 = loopToFace.get(uses[1].loop)!;
    edgeFacePair.set(edge.id, [f0, f1]);
    for (const vid of edge.vertices) {
      const list = vertFaces.get(vid)!;
      if (!list.includes(f0)) list.push(f0);
      if (!list.includes(f1)) list.push(f1);
    }
  }
  if (convex && [...vertFaces.values()].some(list => list.length !== 3)) return null;
  let stationVertices: ReadonlyMap<string, Point> | undefined;

  if (!convex) {
    // Preserve the profile-based construction for single-slab extrusions.
    const prism = tryPerFaceExtrudedPrismShell(brep, resolved, 'sharp', at);
    if (prism) return prism;
    // A rim with an inner loop is valid on a supporting plane. An opening on a
    // reentrant step would instead need separate patches around the cut.
    for (const p of planes.values()) {
      if (resolved.openSet.has(groupName(p.face)) && brep.vertices.some(v => dot(p.n, v.point) - p.d > tol)) return null;
    }
    const order = shiftShellStations(brep, planes, vertFaces, resolved.extent, tol);
    if (order === 'unsupported') return null;
    if (order === 'ambiguous') failShell('CAPABILITY', 'Per-face Shell cannot move indistinguishable plane stations independently.');
    if (order === 'collapsed') failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse or cross parallel face planes.');
    stationVertices = order;
  }

  // For closed shells or open shells where NO two opened faces share an edge (1 opening or opposite pair of openings),
  // solve exact 3x3 vertex reintersection directly without Booleans!
  const openEdgeExists = brep.edges.some(e => {
    const [f0, f1] = edgeFacePair.get(e.id)!;
    return resolved.openSet.has(groupName(f0)) && resolved.openSet.has(groupName(f1));
  });
  if (openEdgeExists) return null; // Adjacent multiple openings fall cleanly to Route 3 (prisms) or Route 4 (general slabs)!

  // Compute exact reintersected inner/rim position for every original vertex v.
  const shiftedVertex = new Map<string, Point>();
  for (const v of brep.vertices) {
    const inc = vertFaces.get(v.id)!;
    const pt = stationVertices ? stationVertices.get(v.id) : intersectShiftedFaces(inc, planes);
    if (!pt || pt.some(x => !Number.isFinite(x)) || geometryScaleMM([pt]) > CadNumericPolicy.coordinateAbs) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses produce degenerate or unbounded face reintersection.');
    }
    // For convex solids all shifted vertices must also lie inside every other half-space.
    if (convex) {
      for (const p of planes.values()) {
        if (!inc.includes(p.face) && dot(p.n, pt) - (p.d - p.shift) >= -tol) {
          failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thicknesses cross or collapse face "${p.face.name}" inside this polyhedron.`);
        }
      }
    }
    shiftedVertex.set(v.id, pt);
  }

  // Every edge must retain positive direction (`dot(newVec, oldVec) > tol * oldLen`) and positive length.
  for (const edge of brep.edges) {
    const [v0, v1] = edge.vertices;
    const o0 = vertices.get(v0)!.point, o1 = vertices.get(v1)!.point;
    const n0 = shiftedVertex.get(v0)!, n1 = shiftedVertex.get(v1)!;
    const ov = sub(o1, o0), nv = sub(n1, n0), ol = len(ov), nl = len(nv);
    if (!(nl > tol) || !(dot(nv, ov) / (ol || 1) > tol)) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse an edge of the polyhedron after neighbour reintersection.');
    }
  }

  const sat = safeId(at);
  const vKey = new Map(brep.vertices.map((v, idx) => [v.id, String(idx)]));
  const eKey = new Map(brep.edges.map((e, idx) => [e.id, String(idx)]));
  const fKey = new Map(brep.faces.map((f, idx) => [f.id, String(idx)]));
  const cKey = new Map(brep.coedges.map((c, idx) => [c.id, String(idx)]));

  // Build exact cavity (if closed) or single closed solid (if open caps are disjoint).
  if (resolved.openSet.size === 0) {
    const vertsInput = brep.vertices.map(v => ({ id: `${sat}_iv_${vKey.get(v.id)}`, point: shiftedVertex.get(v.id)! }));
    const edgesInput = brep.edges.map(e => {
      const ek = eKey.get(e.id)!;
      const a = shiftedVertex.get(e.vertices[0])!, b = shiftedVertex.get(e.vertices[1])!;
      return { id: `${sat}_ie_${ek}`, curve: lineCurve(`${sat}_ic_${ek}`, a, b), vertices: [`${sat}_iv_${vKey.get(e.vertices[0])}`, `${sat}_iv_${vKey.get(e.vertices[1])}`] as [string, string] };
    });
    const edgeVerts = indexFieldById(brep.edges, 'vertices');
  const facesInput = brep.faces.map(f => {
      const fk = fKey.get(f.id)!;
      const p = planes.get(f.id)!;
      const origLoop = loops.get(f.loops[0])!;
      const loopPoints = (loop: typeof origLoop, mapPt: (vid: string) => Point) => loop.coedges.map(cid => {
        const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
        return mapPt(isForward(c) ? vs[0] : vs[1]);
      });
      const corners = loopPoints(origLoop, vid => shiftedVertex.get(vid)!);
      const { surface, chart } = makePlanarFaceSurface(`${sat}_is_${fk}`, f, corners, p.n);
      const uses = origLoop.coedges.map(cid => {
        const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
        const pa = shiftedVertex.get(vs[0])!, pb = shiftedVertex.get(vs[1])!;
        const u0 = uvPoint(chart, pa), u1 = uvPoint(chart, pb);
        return { edge: `${sat}_ie_${eKey.get(c.edge)}`, sense: c.sense, pcurve: lineCurve(`${sat}_ip_${cKey.get(cid)}`, u0, u1) };
      });
      return {
        id: `${sat}_if_${fk}`,
        name: `${at}.in.${f.name}`,
        surface,
        sense: 'forward' as const,
        analytic: analyticPlane(corners[0], p.n),
        loops: [{ kind: 'outer' as const, uses }],
      };
    });
    const innerCavity = buildBrep({
      source: { family: 'shell', id: `${sat}_in` },
      vertices: vertsInput,
      edges: edgesInput,
      bodies: [brepSolidBody(`${sat}_in_body`, [{ id: `${sat}_in_s`, closed: true, faces: facesInput }])],
    });
    // Populate outer pcurves safely through withCavities; ensure inner cavity flipped cleanly with pcurves!
    const flipped = withCavities(brep, innerCavity, { family: 'shell', id: sat });
    return { brep: flipped };
  }

  // Open polyhedron with non-adjacent opened face(s): assemble one manifold closed solid shell directly!
  // Vertices: keep original vertices (on outer + opened rim corners) plus shiftedVertex for all inner corners.
  const vertsInput: { id: string; point: Point }[] = [
    ...brep.vertices.map(v => ({ id: `${sat}_ov_${vKey.get(v.id)}`, point: v.point })),
    ...brep.vertices.map(v => ({ id: `${sat}_iv_${vKey.get(v.id)}`, point: shiftedVertex.get(v.id)! })),
  ];
  const edgesInput: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  const edgeVerts = indexFieldById(brep.edges, 'vertices');

  for (const e of brep.edges) {
    const ek = eKey.get(e.id)!;
    edgesInput.push({ id: `${sat}_oe_${ek}`, curve: e.curve, vertices: [`${sat}_ov_${vKey.get(e.vertices[0])}`, `${sat}_ov_${vKey.get(e.vertices[1])}`], ...(e.name ? { name: e.name } : {}) });
  }
  for (const e of brep.edges) {
    const ek = eKey.get(e.id)!;
    const a = shiftedVertex.get(e.vertices[0])!, b = shiftedVertex.get(e.vertices[1])!;
    edgesInput.push({ id: `${sat}_ie_${ek}`, curve: lineCurve(`${sat}_ic_${ek}`, a, b), vertices: [`${sat}_iv_${vKey.get(e.vertices[0])}`, `${sat}_iv_${vKey.get(e.vertices[1])}`] });
  }

  const makeInnerUses = (origLoop: { readonly coedges: readonly string[] }, chart: Parameters<typeof uvPoint>[0], tag: string) =>
    [...origLoop.coedges].reverse().map(cid => {
      const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
      return {
        edge: `${sat}_ie_${eKey.get(c.edge)}`,
        sense: flipSense(c.sense) as 'forward' | 'reversed',
        pcurve: lineCurve(`${sat}_${tag}_${cKey.get(cid)}`, uvPoint(chart, shiftedVertex.get(vs[0])!), uvPoint(chart, shiftedVertex.get(vs[1])!)),
      };
    });
  const facesInput = brep.faces.map(f => {
    const fk = fKey.get(f.id)!;
    const origLoop = loops.get(f.loops[0])!;
    const p = planes.get(f.id)!;
    if (resolved.openSet.has(groupName(f))) {
      // Opened face: keeps original outer loop + adds reversed inner rim hole loop on the SAME planar surface!
      const outerCorners = origLoop.coedges.map(cid => {
        const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
        return vertices.get(isForward(c) ? vs[0] : vs[1])!.point;
      });
      const innerCorners = origLoop.coedges.map(cid => {
        const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
        return shiftedVertex.get(isForward(c) ? vs[0] : vs[1])!;
      });
      const { surface, chart } = makePlanarFaceSurface(`${sat}_os_${fk}`, f, [...outerCorners, ...innerCorners], p.n);
      const outerUses = origLoop.coedges.map(cid => {
        const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
        const pa = vertices.get(vs[0])!.point, pb = vertices.get(vs[1])!.point;
        return { edge: `${sat}_oe_${eKey.get(c.edge)}`, sense: c.sense, pcurve: lineCurve(`${sat}_op_${cKey.get(cid)}`, uvPoint(chart, pa), uvPoint(chart, pb)) };
      });
      const innerUses = makeInnerUses(origLoop, chart, 'ip');
      return {
        id: `${sat}_of_${fk}`,
        name: f.name,
        surface,
        sense: 'forward' as const,
        analytic: analyticPlane(outerCorners[0], p.n),
        loops: [{ kind: 'outer' as const, uses: outerUses }, { kind: 'inner' as const, uses: innerUses }],
      };
    }
    return {
      id: `${sat}_of_${fk}`,
      name: f.name,
      surface: f.surface,
      sense: f.sense,
      ...(f.analytic ? { analytic: f.analytic } : {}),
      loops: [{
        kind: 'outer' as const,
        uses: origLoop.coedges.map(cid => {
          const c = coedges.get(cid)!;
          return { edge: `${sat}_oe_${eKey.get(c.edge)}`, sense: c.sense, pcurve: c.pcurve };
        }),
      }],
    };
  });

  for (const f of brep.faces) {
    if (resolved.openSet.has(groupName(f))) continue;
    const fk = fKey.get(f.id)!;
    const origLoop = loops.get(f.loops[0])!;
    const p = planes.get(f.id)!;
    const invN = neg(p.n);
    const corners = origLoop.coedges.map(cid => {
      const c = coedges.get(cid)!, vs = edgeVerts.get(c.edge)!;
      return shiftedVertex.get(isForward(c) ? vs[0] : vs[1])!;
    });
    const { surface, chart } = makePlanarFaceSurface(`${sat}_is_${fk}`, f, corners, invN);
    const uses = makeInnerUses(origLoop, chart, 'ipk');
    facesInput.push({
      id: `${sat}_if_${fk}`,
      name: `${at}.in.${f.name}`,
      surface,
      sense: 'forward' as const,
      analytic: analyticPlane(corners[0], invN),
      loops: [{ kind: 'outer' as const, uses }],
    });
  }

  const result = buildBrep({
    source: { family: 'shell', id: sat },
    vertices: vertsInput,
    edges: edgesInput,
    bodies: [brepSolidBody(sat, [{ id: `${sat}_s`, closed: true, faces: facesInput }])],
  });
  return { brep: result };
}

// ============================================================================================================
// Route 3: Arbitrary-Pose Extruded Section Prisms (Polygons, Hexagons, L-Prisms, Line+Arc Slots, Holed Plates)
// ============================================================================================================

interface ExtrudedPrismFrame {
  readonly e1: Point;
  readonly e2: Point;
  readonly u: Point;
  readonly origin: Point;
  readonly z0: number;
  readonly z1: number;
  readonly bottomTag: string;
  readonly topTag: string;
  readonly stock: PrismaticSolid;
}

function detectExtrudedPrismFrame(brep: Brep, resolved: ResolvedInput): ExtrudedPrismFrame | null {
  if (brep.faces.length < 3) return null;
  // Find candidate planar cap pairs with parallel opposite normals and identical projected bounds.
  const planarFaces: { face: BrepFace; o: Point; n: Point; h: number }[] = [];
  for (const face of brep.faces) {
    try {
      const g = faceGeometry(face);
      if (g.kind === 'plane') planarFaces.push({ face, o: g.o, n: g.n, h: dot(g.o, g.n) });
    } catch { return null; }
  }
  // Find a pair of parallel planar caps `bottom` (-u) and `top` (+u) such that EVERY non-cap face is parallel to `u`.
  const { loops, coedges, edges } = brepEdgeMaps(brep);
  const vertices = indexById(brep.vertices);
  const loopToFace = brepLoopToFace(brep);

  for (let i = 0; i < planarFaces.length; i++) {
    for (let j = i + 1; j < planarFaces.length; j++) {
      const a = planarFaces[i], b = planarFaces[j];
      if (dot(a.n, b.n) > -EPS_DIR) continue;
      const u = unit(b.n);
      const za = dot(a.o, u), zb = dot(b.o, u);
      const [bot, top] = za < zb ? [a, b] : [b, a];
      const z0 = dot(bot.o, u), z1 = dot(top.o, u);
      if (!(z1 - z0 > resolved.tol)) continue;
      if (bot.face.loops.length !== top.face.loops.length) continue;

      // Check all non-cap faces are vertical walls (planes perp to u, or cylinders with axis parallel to u) spanning [z0, z1].
      let valid = true;
      for (const f of brep.faces) {
        if (f === bot.face || f === top.face) continue;
        try {
          const g = faceGeometry(f);
          if (g.kind === 'plane') {
            if (Math.abs(dot(g.n, u)) > 1e-6) { valid = false; break; }
          } else if (g.kind === 'cylinder') {
            if (Math.abs(Math.abs(dot(g.a, u)) - 1) > 1e-6) { valid = false; break; }
          } else {
            valid = false; break;
          }
        } catch { valid = false; break; }
      }
      if (!valid) continue;

      // Verify every vertex lies on z0 or z1 (single-slab extrude).
      if (!brep.vertices.every(v => {
        const z = dot(v.point, u);
        return Math.abs(z - z0) <= Math.max(1e-5, resolved.tol * 10) || Math.abs(z - z1) <= Math.max(1e-5, resolved.tol * 10);
      })) continue;

      // Build right-handed orthonormal basis (e1, e2, u) rooted at origin `bot.o` projected onto z=0 along u.
      const ref: Point = Math.abs(u[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
      const e1 = unitCross(ref, u), e2 = unitCross(u, e1);
      const origin: Point = [0, 0, 0];
      const toXY = (p: Point): XY => [dotSub(p, origin, e1), dotSub(p, origin, e2)];

      // Build tagged 2D outer + hole rings from top cap's edges (each edge shares top face & 1 side wall).
      const edgeToWallGroup = new Map<string, string>();
      for (const e of brep.edges) {
        const uses = brep.coedges.filter(c => c.edge === e.id);
        if (uses.length !== 2) continue;
        const f0 = loopToFace.get(uses[0].loop)!, f1 = loopToFace.get(uses[1].loop)!;
        const wall = f0 === top.face ? f1 : f1 === top.face ? f0 : null;
        if (wall) edgeToWallGroup.set(e.id, resolved.faceToGroup.get(wall.id)!.name);
      }

      const ringFromLoop = (lid: string): CurveSegment2[] | null => {
        const l = loops.get(lid)!;
        const segs: CurveSegment2[] = [];
        for (const cid of l.coedges) {
          const c = coedges.get(cid)!, e = edges.get(c.edge)!;
          const wallName = edgeToWallGroup.get(e.id);
          if (!wallName) return null;
          const vs = e.vertices;
          const pa = toXY(vertices.get(isForward(c) ? vs[0] : vs[1])!.point);
          const pb = toXY(vertices.get(isForward(c) ? vs[1] : vs[0])!.point);
          if (e.curve.degree === 1) {
            segs.push({ kind: 'line', a: pa, b: pb, tag: wallName });
          } else if (e.curve.degree === 2) {
            const wallFace = brep.faces.find(f => resolved.faceToGroup.get(f.id)!.name === wallName && f !== top.face && f !== bot.face);
            const g = wallFace && faceGeometry(wallFace);
            if (!g || g.kind !== 'cylinder') return null;
            const ctr = toXY(g.c);
            const a0 = Math.atan2(pa[1] - ctr[1], pa[0] - ctr[0]);
            const a1 = Math.atan2(pb[1] - ctr[1], pb[0] - ctr[0]);
            const [u0, u1] = curveDomain(e.curve);
            const pm = toXY(evaluateCurve(e.curve, 0.5 * (u0 + u1)));
            let sw = a1 - a0;
            while (sw <= -Math.PI) sw += 2 * Math.PI;
            while (sw > Math.PI) sw -= 2 * Math.PI;
            const alt = sw >= 0 ? sw - 2 * Math.PI : sw + 2 * Math.PI;
            const dAt = (s: number) => {
              const am = a0 + 0.5 * s;
              return Math.hypot(ctr[0] + g.r * Math.cos(am) - pm[0], ctr[1] + g.r * Math.sin(am) - pm[1]);
            };
            const sweep = dAt(sw) <= dAt(alt) ? sw : alt;
            segs.push({ kind: 'arc', c: ctr, r: g.r, t0: a0, sweep, tag: wallName });
          } else {
            return null;
          }
        }
        return segs;
      };

      const outerSegs: CurveSegment2[] = [];
      const holesSegs: CurveSegment2[][] = [];
      for (const lid of top.face.loops) {
        const l = loops.get(lid)!;
        const r = ringFromLoop(lid);
        if (!r) { valid = false; break; }
        if (l.kind === 'outer') outerSegs.push(...r);
        else holesSegs.push(r);
      }
      if (!valid || !outerSegs.length) continue;
      // Merge consecutive segments sharing the same seam-split cylinder group ONLY? No, keeping each half arc tagged cleanly works natively with booleanPrismatic!
      const stockRings = [outerSegs, ...holesSegs];
      const tol = curveTolerance(stockRings);
      const baseRegions = booleanCurveRegions(stockRings, [], 'union', tol);
      if (baseRegions.length !== 1) continue;
      const stock: PrismaticSolid = {
        kind: 'prismatic-solid',
        slabs: [{ z0, z1, regions: baseRegions }],
        caps: [
          { z: z0, regions: baseRegions, tag: resolved.faceToGroup.get(bot.face.id)!.name },
          { z: z1, regions: baseRegions, tag: resolved.faceToGroup.get(top.face.id)!.name },
        ],
      };
      return { e1, e2, u, origin, z0, z1, bottomTag: bot.face.name!, topTag: top.face.name!, stock };
    }
  }
  return null;
}

function offsetCurveSegment2(seg: CurveSegment2, distInward: number): CurveSegment2 {
  // Assumes CCW loop where left is inward (for holes wound CW, left of CW edge STILL points into solid material!).
  if (seg.kind === 'line') {
    const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1], l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l, ny = dx / l; // left normal
    return { ...seg, a: [seg.a[0] + distInward * nx, seg.a[1] + distInward * ny], b: [seg.b[0] + distInward * nx, seg.b[1] + distInward * ny] };
  }
  if (seg.kind !== 'arc') failShell('CAPABILITY', 'Extruded per-face Shell supports line and circular arc section edges.');
  // CCW arc: left normal points radially inward -> r' = r - d; CW arc: left normal points radially outward -> r' = r + d!
  const newR = seg.sweep >= 0 ? seg.r - distInward : seg.r + distInward;
  if (!(newR > 0)) failShell('PARAMETER', `[OFFSET_FOLDS] face ${seg.tag ?? 'arc'} curves more tightly than the wall ${Math.abs(distInward)} mm.`);
  if (seg.sweep >= 0 && distInward > 0 && newR < NEAR_RADIUS_MM) {
    failShell('PARAMETER', `[WALL_NEAR_RADIUS] a wall of ${distInward} mm on ${seg.tag ?? 'arc'} leaves a core below ${NEAR_RADIUS_MM} mm.`);
  }
  return { ...seg, r: newR };
}

function segTangent2(s: CurveSegment2, end: 0 | 1): XY {
  if (s.kind !== 'line' && s.kind !== 'arc') failShell('CAPABILITY', 'Extruded per-face Shell supports line and circular arc section edges.');
  return tangentAtXY(s, end);
}

const intersectCurve2D = intersectSeg2Supports;

function retrimCurvePair2D(a: CurveSegment2, b: CurveSegment2, pt: XY): [CurveSegment2, CurveSegment2] {
  const trim = (s: CurveSegment2, isEnd: boolean): CurveSegment2 => {
    if (s.kind === 'line') return isEnd ? { ...s, b: pt } : { ...s, a: pt };
    if (s.kind !== 'arc') return s;
    const ang = Math.atan2(pt[1] - s.c[1], pt[0] - s.c[0]), sg = s.sweep >= 0 ? 1 : -1;
    return isEnd ? { ...s, sweep: wrapArcSweep(ang - s.t0, sg) } : { ...s, t0: ang, sweep: wrapArcSweep(s.t0 + s.sweep - ang, sg) };
  };
  return [trim(a, true), trim(b, false)];
}

function buildErodedRingClean(
  ring: readonly CurveSegment2[],
  resolved: ResolvedInput,
  join: ShellJoin,
  at: string,
  tol: number,
  isHole: boolean,
): CurveSegment2[] {
  const n = ring.length;
  const maxT = Math.max(1, ...resolved.wallMap.values());
  const openMargin = Math.max(2, maxT);
  const shifts = ring.map(s => (resolved.openSet.has(s.tag!) ? -openMargin : resolved.wallMap.get(s.tag!)!));
  const work: CurveSegment2[] = ring.map((s, i) => ({
    ...offsetCurveSegment2(s, shifts[i]),
    tag: resolved.openSet.has(s.tag!) ? `${at}.open.${s.tag}` : `${at}.in.${s.tag}`,
  }));
  const corners: CurveSegment2[][] = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const origA = ring[i], origB = ring[next];
    const tA = segTangent2(origA, 1), tB = segTangent2(origB, 0);
    const tangentDot = dot2(tA, tB);
    const crossTurn = cross2(tA, tB);
    const isConcave = isHole ? crossTurn > 1e-6 : crossTurn < -1e-6;

    if (tangentDot > EPS_DIR) {
      const endA = segEnd(work[i]), startB = segStart(work[next]);
      if (dist2(endA, startB) > Math.max(1e-6, tol)) {
        corners[i].push({ kind: 'line', a: endA, b: startB, tag: `${at}.step_${i}` });
      }
      continue;
    }

    if (isConcave && join === 'arc' && !resolved.openSet.has(origA.tag!) && !resolved.openSet.has(origB.tag!)) {
      if (Math.abs(shifts[i] - shifts[next]) > Math.max(1e-6, tol)) {
        failShell('CAPABILITY', 'Round inner corner requires equal wall thickness across concave neighbour faces; use Sharp join instead.');
      }
      const radius = shifts[i], vtx = segEnd(origA);
      const pA = segEnd(work[i]), pB = segStart(work[next]);
      const a0 = Math.atan2(pA[1] - vtx[1], pA[0] - vtx[0]);
      const a1 = Math.atan2(pB[1] - vtx[1], pB[0] - vtx[0]);
      let sw = a1 - a0;
      const wantCW = !isHole;
      while (wantCW && sw > 0) sw -= 2 * Math.PI;
      while (wantCW && sw < -2 * Math.PI) sw += 2 * Math.PI;
      while (!wantCW && sw < 0) sw += 2 * Math.PI;
      while (!wantCW && sw > 2 * Math.PI) sw -= 2 * Math.PI;
      corners[i].push({ kind: 'arc', c: vtx, r: radius, t0: a0, sweep: sw, tag: `${at}.corner_${i}` });
      continue;
    }

    const hit = intersectCurve2D(work[i], work[next], segEnd(origA));
    if (!hit) {
      failShell('PARAMETER', `[SHELL_NO_HOLLOW] Offset supports for "${origA.tag}" and "${origB.tag}" do not intersect.`);
    }
    const [pA, pB] = retrimCurvePair2D(work[i], work[next], hit);
    work[i] = pA;
    work[next] = pB;
  }

  // Verify every offset segment kept positive forward direction matching its original segment.
  const assembled: CurveSegment2[] = [];
  for (let i = 0; i < n; i++) {
    const s = work[i], o = ring[i];
    if (s.kind === 'line' && o.kind === 'line') {
      const ox = o.b[0] - o.a[0], oy = o.b[1] - o.a[1], ol = Math.hypot(ox, oy) || 1;
      const nx = s.b[0] - s.a[0], ny = s.b[1] - s.a[1];
      if ((nx * ox + ny * oy) / ol <= tol) {
        failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thickness collapses face "${o.tag}" after neighbour reintersection.`);
      }
    } else if (s.kind === 'arc' && o.kind === 'arc') {
      if (!(s.r * Math.abs(s.sweep) > tol) || (s.sweep >= 0) !== (o.sweep >= 0)) {
        failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thickness collapses curved face "${o.tag}" after neighbour reintersection.`);
      }
    }
    assembled.push(s, ...corners[i]);
  }
  return assembled;
}

function tryPerFaceExtrudedPrismShell(
  brep: Brep,
  resolved: ResolvedInput,
  join: ShellJoin,
  at: string,
): PerFaceShellResult | null {
  const frame = detectExtrudedPrismFrame(brep, resolved);
  if (!frame) return null;

  const { e1, e2, u, origin, z0, z1, bottomTag, topTag, stock } = frame;
  const region = stock.slabs[0].regions[0];
  const openBot = resolved.openSet.has(bottomTag);
  const openTop = resolved.openSet.has(topTag);
  const tBot = openBot ? 0 : resolved.wallMap.get(bottomTag)!;
  const tTop = openTop ? 0 : resolved.wallMap.get(topTag)!;
  const lo = openBot ? z0 - 1 : z0 + tBot;
  const hi = openTop ? z1 + 1 : z1 - tTop;
  if (!(hi > lo + resolved.tol)) {
    failShell('PARAMETER', `[SHELL_NO_HOLLOW] Floor and ceiling thicknesses (${tBot} + ${tTop} mm) leave no cavity inside height ${+(z1 - z0).toFixed(4)} mm.`);
  }

  const rings = [region.outer, ...region.holes];
  const cTol = curveTolerance(rings);
  const erodedOuter = buildErodedRingClean(region.outer, resolved, join, at, cTol, false);
  const erodedHoles = region.holes.map(h => buildErodedRingClean(h, resolved, join, at, cTol, true));

  // Verify self-intersection free on eroded outer loop and positive area cleanly inside stock when closed.
  const allEroded = [erodedOuter, ...erodedHoles];
  for (const r of allEroded) {
    for (let i = 0; i < r.length; i++) {
      for (let j = i + 2; j < r.length; j++) {
        if (i === 0 && j === r.length - 1) continue;
        if (intersectSegments(r[i], r[j], cTol).length > 0) {
          failShell('PARAMETER', '[WALL_TOO_THIN] Opposite or adjacent wall offsets self-intersect inside this section.');
        }
      }
    }
  }
  // Boolean subtraction would trim intersecting offset rings and accept a locally closed cavity.
  // Opening extensions are construction geometry. Only compare retained wall offsets.
  const wallPrefix = `${at}.in.`;
  for (let i = 1; i < allEroded.length; i++) {
    for (const a of allEroded[i]) {
      if (!a.tag?.startsWith(wallPrefix)) continue;
      for (let j = 0; j < i; j++) {
        const b = allEroded[j].find(s => s.tag?.startsWith(wallPrefix) && intersectSegments(a, s, cTol).length > 0);
        if (b) {
          failShell('PARAMETER', `[WALL_TOO_THIN] Wall offsets for "${a.tag.slice(wallPrefix.length)}" and "${b.tag!.slice(wallPrefix.length)}" touch or cross between section boundaries.`);
        }
      }
    }
  }
  const hollow2D = booleanCurveRegions([erodedOuter], erodedHoles, erodedHoles.length ? 'difference' : 'union', cTol);
  if (hollow2D.length !== 1 || !(regionArea(hollow2D[0]) > cTol * cTol)) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse or split the section cavity.');
  }

  // Check shell region (stock \ hollow2D) has no collapsed kept walls and no inner cross into other walls!
  const anySideOpen = rings.some(r => r.some(s => resolved.openSet.has(s.tag!)));
  if (!anySideOpen) {
    const outside = booleanCurveRegions(allEroded, [region.outer], 'difference', cTol);
    if (outside.some(r => regionArea(r) > cTol * cTol)) {
      failShell('PARAMETER', '[WALL_TOO_THIN] Inward wall offset crosses outside the section boundary.');
    }
  }
  // Check at midpoint of every kept segment that a tiny step inward (`0.5 * min(t_i, cTol * 100)`? Better: inside original stock and outside hollow!).
  const shell2D = booleanCurveRegions([region.outer, ...region.holes], allEroded, 'difference', cTol);
  if (!shell2D.length || shell2D.reduce((s, r) => s + regionArea(r), 0) <= cTol * cTol) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses consume the entire cross section.');
  }
  // Every kept wall tag MUST survive on the resulting 2D shell boundary (`outside` outer face & `inside` hollow face)!
  const survivingTags = new Set(shell2D.flatMap(r => [r.outer, ...r.holes].flat().map(s => s.tag).filter(Boolean)));
  for (const r of rings) {
    for (const s of r) {
      if (resolved.openSet.has(s.tag!)) continue;
      if (!survivingTags.has(s.tag!) || !survivingTags.has(`${at}.in.${s.tag!}`)) {
        failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thickness collapses kept face "${s.tag}" or crosses into an adjacent opening.`);
      }
    }
  }

  // Extrude hollow and build closed-cavity or boolean-subtracted PrismaticSolid!
  const hollowRings = hollow2D.flatMap(r => [r.outer, ...r.holes]);
  const hollowBase = prismaticExtrude(hollowRings, lo, hi);
  const hollowSolid: PrismaticSolid = {
    ...hollowBase,
    caps: [
      { z: lo, regions: hollow2D, tag: `${at}.in.${bottomTag}` },
      { z: hi, regions: hollow2D, tag: `${at}.in.${topTag}` },
    ],
  };

  let localBrep: Brep;
  if (!openBot && !openTop && !anySideOpen) {
    const outerLocal = brepFromPrismatic(stock, { id: `${at}_out` });
    const innerLocal = brepFromPrismatic(hollowSolid, { id: `${at}_in` });
    localBrep = withCavities(outerLocal, innerLocal, { family: 'shell', id: at });
  } else {
    const shellSolid = booleanPrismatic(stock, hollowSolid, 'difference');
    if (shellSolid.slabs.length === 0) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Shell thicknesses leave zero material remaining.');
    }
    localBrep = brepFromPrismatic(shellSolid, { id: at });
  }

  // Transform back to world coordinates `(e1, e2, u)` from origin.
  const isIdentity = e1[0] === 1 && e1[1] === 0 && e1[2] === 0
    && e2[0] === 0 && e2[1] === 1 && e2[2] === 0
    && u[0] === 0 && u[1] === 0 && u[2] === 1
    && origin[0] === 0 && origin[1] === 0 && origin[2] === 0;
  const result = isIdentity ? localBrep : transformBrep(localBrep, {
    matrix: [e1[0], e2[0], u[0], e1[1], e2[1], u[1], e1[2], e2[2], u[2]],
    offset: origin,
  });
  return { brep: result };
}

/**
 * Builds the exact world-space inner cavity B-rep for a single-slab extruded base prism under per-face
 * wall thicknesses, used when a post-extrude convex fillet body (`part.history`) has fillets absorbed
 * (`r <= wall`) or uniform-thickness edges on an uneven floor/ceiling shell (#6506).
 */
export function perFaceExtrudedPrismHollowBrep(
  baseBrep: Brep,
  walls: Readonly<Record<string, number>>,
  open: readonly string[],
  options: PerFaceShellOptions = {},
): { readonly hollowBrep: Brep; readonly closed: boolean; readonly bottomTag: string; readonly topTag: string } | null {
  const id = options.id ?? 'shell';
  const join: ShellJoin = options.join ?? 'sharp';
  const minT = options.minimumThicknessMM ?? MIN_THICKNESS_DEFAULT;
  const namedBody = ensureFaceNames(baseBrep);
  const resolved = resolveAndValidateInput(namedBody, walls, open, minT);
  const frame = detectExtrudedPrismFrame(namedBody, resolved);
  if (!frame) return null;
  const { e1, e2, u, origin, z0, z1, bottomTag, topTag, stock } = frame;
  const region = stock.slabs[0].regions[0];
  const openBot = resolved.openSet.has(bottomTag);
  const openTop = resolved.openSet.has(topTag);
  const tBot = openBot ? 0 : resolved.wallMap.get(bottomTag)!;
  const tTop = openTop ? 0 : resolved.wallMap.get(topTag)!;
  const lo = openBot ? z0 - 1 : z0 + tBot;
  const hi = openTop ? z1 + 1 : z1 - tTop;
  if (!(hi > lo + resolved.tol)) {
    failShell('PARAMETER', `[SHELL_NO_HOLLOW] Floor and ceiling thicknesses (${tBot} + ${tTop} mm) leave no cavity inside height ${+(z1 - z0).toFixed(4)} mm.`);
  }
  const rings = [region.outer, ...region.holes];
  const cTol = curveTolerance(rings);
  const erodedOuter = buildErodedRingClean(region.outer, resolved, join, id, cTol, false);
  const erodedHoles = region.holes.map(h => buildErodedRingClean(h, resolved, join, id, cTol, true));
  const allEroded = [erodedOuter, ...erodedHoles];
  for (const r of allEroded) {
    for (let i = 0; i < r.length; i++) {
      for (let j = i + 2; j < r.length; j++) {
        if (i === 0 && j === r.length - 1) continue;
        if (intersectSegments(r[i], r[j], cTol).length > 0) {
          failShell('PARAMETER', '[WALL_TOO_THIN] Opposite or adjacent wall offsets self-intersect inside this section.');
        }
      }
    }
  }
  const wallPrefix = `${id}.in.`;
  for (let i = 1; i < allEroded.length; i++) {
    for (const a of allEroded[i]) {
      if (!a.tag?.startsWith(wallPrefix)) continue;
      for (let j = 0; j < i; j++) {
        const b = allEroded[j].find(s => s.tag?.startsWith(wallPrefix) && intersectSegments(a, s, cTol).length > 0);
        if (b) {
          failShell('PARAMETER', `[WALL_TOO_THIN] Wall offsets for "${a.tag.slice(wallPrefix.length)}" and "${b.tag!.slice(wallPrefix.length)}" touch or cross between section boundaries.`);
        }
      }
    }
  }
  const hollow2D = booleanCurveRegions([erodedOuter], erodedHoles, erodedHoles.length ? 'difference' : 'union', cTol);
  if (hollow2D.length !== 1 || !(regionArea(hollow2D[0]) > cTol * cTol)) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses collapse or split the section cavity.');
  }
  const anySideOpen = rings.some(r => r.some(s => resolved.openSet.has(s.tag!)));
  if (!anySideOpen) {
    const outside = booleanCurveRegions(allEroded, [region.outer], 'difference', cTol);
    if (outside.some(r => regionArea(r) > cTol * cTol)) {
      failShell('PARAMETER', '[WALL_TOO_THIN] Inward wall offset crosses outside the section boundary.');
    }
  }
  const shell2D = booleanCurveRegions([region.outer, ...region.holes], allEroded, 'difference', cTol);
  if (!shell2D.length || shell2D.reduce((s, r) => s + regionArea(r), 0) <= cTol * cTol) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses consume the entire cross section.');
  }
  const hollowRings = hollow2D.flatMap(r => [r.outer, ...r.holes]);
  const hollowBase = prismaticExtrude(hollowRings, lo, hi);
  const hollowSolid: PrismaticSolid = {
    ...hollowBase,
    caps: [
      { z: lo, regions: hollow2D, tag: `${id}.floor` },
      { z: hi, regions: hollow2D, tag: `${id}.ceiling` },
    ],
  };
  const localHollow = brepFromPrismatic(hollowSolid, { id: `${id}_in` });
  const isIdentity = e1[0] === 1 && e1[1] === 0 && e1[2] === 0
    && e2[0] === 0 && e2[1] === 1 && e2[2] === 0
    && u[0] === 0 && u[1] === 0 && u[2] === 1
    && origin[0] === 0 && origin[1] === 0 && origin[2] === 0;
  const hollowBrep = isIdentity ? localHollow : transformBrep(localHollow, {
    matrix: [e1[0], e2[0], u[0], e1[1], e2[1], u[1], e1[2], e2[2], u[2]],
    offset: origin,
  });
  return { hollowBrep, closed: !openBot && !openTop && !anySideOpen, bottomTag, topTag };
}

// ============================================================================================================
// Route 4: Wall Slab Union for Remaining Analytic Faces (#11 + #6)
// ============================================================================================================

function slabForPlanarFace(face: BrepFace, brep: Brep, t: number, growOut: number, openMargin: number, isOpenEdge: (edgeId: string) => boolean, id: string): Brep | null {
  let geom;
  try { geom = faceGeometry(face); } catch { return null; }
  if (geom.kind !== 'plane' || face.loops.length !== 1) return null;
  const n = geom.n, orig = geom.o;
  const ref: Point = Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unitCross(ref, n), e2 = unitCross(n, e1);
  const to2 = (p: Point): XY => [dotSub(p, orig, e1), dotSub(p, orig, e2)];

  const { loops, coedges, edges } = brepEdgeMaps(brep);
  const vertices = indexById(brep.vertices);
  const l = loops.get(face.loops[0])!;

  type Line2 = Extract<CurveSegment2, { kind: 'line' }>;
  const segs: { seg: Line2; grow: number }[] = [];
  let hasCurvedEdge = false;
  const samplePts2: XY[] = [];
  const openLines: { a: XY; b: XY }[] = [];
  for (const cid of l.coedges) {
    const c = coedges.get(cid)!, e = edges.get(c.edge)!;
    const vs = e.vertices;
    const pa = to2(vertices.get(isForward(c) ? vs[0] : vs[1])!.point);
    const pb = to2(vertices.get(isForward(c) ? vs[1] : vs[0])!.point);
    const open = isOpenEdge(e.id);
    if (open) openLines.push({ a: pa, b: pb });
    samplePts2.push(pa, pb);
    if (e.curve.degree !== 1) {
      hasCurvedEdge = true;
      const [t0, t1] = curveDomain(e.curve);
      for (let k = 1; k <= 7; k++) {
        samplePts2.push(to2(evaluateCurve(e.curve, t0 + ((t1 - t0) * k) / 8)));
      }
      continue;
    }
    segs.push({ seg: lineSeg2(pa, pb), grow: open ? 0 : growOut });
  }

  let poly: ProfileSegmentInput[];
  if (!hasCurvedEdge) {
    if (segs.length < 3) return null;
    // Offset each boundary segment OUTWARD in local XY (right normal for CCW loop!) by `segs[i].grow` and intersect adjacent lines.
    const shifted: Line2[] = segs.map(({ seg, grow }) => {
      const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1], len2 = Math.hypot(dx, dy) || 1;
      const rightX = dy / len2, rightY = -dx / len2;
      return lineSeg2([seg.a[0] + grow * rightX, seg.a[1] + grow * rightY] as XY, [seg.b[0] + grow * rightX, seg.b[1] + grow * rightY] as XY);
    });
    for (let i = 0; i < shifted.length; i++) {
      const next = (i + 1) % shifted.length;
      const hit = intersectLines2D(shifted[i].a, shifted[i].b, shifted[next].a, shifted[next].b);
      if (!hit) continue;
      shifted[i] = { ...shifted[i], b: hit };
      shifted[next] = { ...shifted[next], a: hit };
    }
    poly = shifted.map(s => ({ kind: 'line', start: s.a }));
  } else {
    // Planar face with curved edges (e.g. side face adjacent to a fillet, #4433):
    // align a 2D bounding rectangle with the first open edge (if any) and pad non-open sides by
    // `growOut` while keeping any side lying on an open edge flush (pad 0). A 4-sided rectangle
    // never self-intersects and covers the entire curved planar face cleanly.
    let rx = 1, ry = 0;
    if (openLines.length > 0) {
      const ol = openLines[0];
      const dx = ol.b[0] - ol.a[0], dy = ol.b[1] - ol.a[1], l = Math.hypot(dx, dy);
      if (l > 1e-9) { rx = dx / l; ry = dy / l; }
    }
    const sx = -ry, sy = rx;
    const toBox = (p: XY): XY => [p[0] * rx + p[1] * ry, p[0] * sx + p[1] * sy];
    const fromBox = (u: number, v: number): XY => [u * rx + v * sx, u * ry + v * sy];
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const p of samplePts2) {
      const [u, v] = toBox(p);
      if (u < uMin) uMin = u; if (u > uMax) uMax = u;
      if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    }
    if (!(uMax > uMin + 1e-7 && vMax > vMin + 1e-7)) return null;
    let padU0 = growOut, padU1 = growOut, padV0 = growOut, padV1 = growOut;
    for (const ol of openLines) {
      const a = toBox(ol.a), b = toBox(ol.b);
      if (Math.abs(a[0] - uMin) <= 1e-4 && Math.abs(b[0] - uMin) <= 1e-4) padU0 = 0;
      if (Math.abs(a[0] - uMax) <= 1e-4 && Math.abs(b[0] - uMax) <= 1e-4) padU1 = 0;
      if (Math.abs(a[1] - vMin) <= 1e-4 && Math.abs(b[1] - vMin) <= 1e-4) padV0 = 0;
      if (Math.abs(a[1] - vMax) <= 1e-4 && Math.abs(b[1] - vMax) <= 1e-4) padV1 = 0;
    }
    const a0 = uMin - padU0, a1 = uMax + padU1, b0 = vMin - padV0, b1 = vMax + padV1;
    poly = [
      { kind: 'line', start: fromBox(a0, b0) },
      { kind: 'line', start: fromBox(a1, b0) },
      { kind: 'line', start: fromBox(a1, b1) },
      { kind: 'line', start: fromBox(a0, b1) },
    ];
  }
  const localSlab = brepFromPrismatic(
    prismaticFromProfile({ outer: poly, from: -t, height: t + openMargin }),
    { id },
  );
  return transformBrep(localSlab, {
    matrix: [e1[0], e2[0], n[0], e1[1], e2[1], n[1], e1[2], e2[2], n[2]],
    offset: orig,
  });
}

function perFaceGeneralShell(
  brep: Brep,
  resolved: ResolvedInput,
  join: ShellJoin,
  at: string,
): PerFaceShellResult {
  const maxT = Math.max(...resolved.wallMap.values());
  const openMargin = Math.max(0.5, 1.37 * maxT);
  const growOut = 2.2 * maxT + 0.5;
  const loops = indexById(brep.loops);
  const coedges = indexById(brep.coedges);
  const vertices = indexById(brep.vertices);
  const loopToFace = brepLoopToFace(brep);

  const edgeIncident = new Map<string, { f: BrepFace; sense: 'forward' | 'reversed' }[]>();
  for (const c of brep.coedges) {
    const f = loopToFace.get(c.loop);
    if (!f) continue;
    const list = edgeIncident.get(c.edge) ?? [];
    list.push({ f, sense: c.sense });
    edgeIncident.set(c.edge, list);
  }
  const isOpenEdge = (edgeId: string): boolean => {
    const inc = edgeIncident.get(edgeId) ?? [];
    return inc.some(item => resolved.openSet.has(resolved.faceToGroup.get(item.f.id)!.name));
  };

  // Extending convex wall slabs across a reentrant edge adds material inside the cavity.
  let hasReentrantEdge = false;
  for (const edge of brep.edges) {
    const inc = edgeIncident.get(edge.id) ?? [];
    if (inc.length !== 2) continue;
    const fA = inc[0].f, fB = inc[1].f;
    const gA = resolved.faceToGroup.get(fA.id)!, gB = resolved.faceToGroup.get(fB.id)!;
    if (gA.name === gB.name) continue;
    let pA, pB;
    try {
      pA = faceGeometry(fA);
      pB = faceGeometry(fB);
    } catch { continue; }
    if (pA.kind !== 'plane' || pB.kind !== 'plane') continue;
    const p0 = vertices.get(edge.vertices[0])!.point, p1 = vertices.get(edge.vertices[1])!.point;
    const eTan = inc[0].sense === 'forward' ? dir3(p1, p0) : dir3(p0, p1);
    // The tangent into face A points to the positive side of plane B at a concave edge.
    if (dot(cross(pA.n, eTan), pB.n) > 1e-6) {
      const tA = resolved.wallMap.get(gA.name)!, tB = resolved.wallMap.get(gB.name)!;
      if (join === 'arc' && tA !== undefined && tB !== undefined && Math.abs(tA - tB) > resolved.tol) {
        failShell('CAPABILITY', 'Round inner corner requires equal wall thickness across concave edges; use Sharp join instead.');
      }
      hasReentrantEdge = true;
    }
  }

  if (hasReentrantEdge) failShell('CAPABILITY', 'Per-face Shell cannot construct this reentrant wall junction.');

  const slabs: Brep[] = [];
  for (const g of resolved.groups) {
    if (resolved.openSet.has(g.name)) continue;
    const t = resolved.wallMap.get(g.name)!;
    for (const face of g.faces) {
      let slab = slabForPlanarFace(face, brep, t, growOut, openMargin, isOpenEdge, `${at}_sl_${slabs.length}`);
      if (!slab) {
        try {
          const fg = faceGeometry(face);
          if (fg.kind === 'cylinder') {
            const samplePts: Point[] = [];
            for (const lid of face.loops) {
              for (const cid of loops.get(lid)!.coedges) {
                const c = coedges.get(cid)!;
                const e = brep.edges.find(ed => ed.id === c.edge)!;
                samplePts.push(vertices.get(e.vertices[0])!.point, vertices.get(e.vertices[1])!.point);
                const [t0, t1] = curveDomain(e.curve);
                for (let sk = 1; sk <= 7; sk++) {
                  samplePts.push(evaluateCurve(e.curve, t0 + ((t1 - t0) * sk) / 8));
                }
              }
            }
            const zs = samplePts.map(pt => dotSub(pt, fg.c, fg.a));
            const zLo = Math.min(...zs) - growOut, zHi = Math.max(...zs) + growOut;
            const innerR = fg.out === 1 ? fg.r - t : Math.max(NEAR_RADIUS_MM, fg.r - openMargin);
            const outerR = fg.out === 1 ? fg.r + openMargin : fg.r + t;
            const ref: Point = Math.abs(fg.a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
            const e1 = unitCross(ref, fg.a), e2 = unitCross(fg.a, e1);

            // Compute minimal angular arc [thetaLo, thetaHi] covered by this cylindrical face so
            // partial fillet cylinders build an annular sector rather than a 360-degree full tube
            // whose unused backside intrudes into the interior cavity (#4433).
            const angles: number[] = [];
            for (const pt of samplePts) {
              const rel = sub(pt, fg.c);
              const px = dot(rel, e1), py = dot(rel, e2);
              if (Math.hypot(px, py) > 1e-6) {
                const a = Math.atan2(py, px);
                angles.push(a < 0 ? a + 2 * Math.PI : a);
              }
            }
            angles.sort((a, b) => a - b);
            let maxGap = 0;
            let gapAfterIdx = 0;
            for (let ai = 0; ai < angles.length; ai++) {
              const nextA = ai + 1 < angles.length ? angles[ai + 1] : angles[0] + 2 * Math.PI;
              const gap = nextA - angles[ai];
              if (gap > maxGap) { maxGap = gap; gapAfterIdx = ai; }
            }
            const sweep = 2 * Math.PI - maxGap;

            let cylLocal: Brep;
            if (angles.length >= 2 && sweep > 1e-4 && sweep < 2 * Math.PI - 0.15) {
              const thetaLo = angles[(gapAfterIdx + 1) % angles.length];
              const thetaHi = thetaLo + sweep;
              const arcPt = (rad: number, th: number): XY => [rad * Math.cos(th), rad * Math.sin(th)];
              const outerSegs: ProfileSegmentInput[] = [];
              const nArcs = Math.max(1, Math.ceil(sweep / (Math.PI * 0.75)));
              for (let k = 0; k < nArcs; k++) {
                outerSegs.push({ kind: 'arc', start: arcPt(outerR, thetaLo + (sweep * k) / nArcs), center: [0, 0], direction: 'ccw' });
              }
              if (innerR > 1e-3) {
                outerSegs.push({ kind: 'line', start: arcPt(outerR, thetaHi) });
                for (let k = 0; k < nArcs; k++) {
                  outerSegs.push({ kind: 'arc', start: arcPt(innerR, thetaHi - (sweep * k) / nArcs), center: [0, 0], direction: 'cw' });
                }
                outerSegs.push({ kind: 'line', start: arcPt(innerR, thetaLo) });
              } else {
                outerSegs.push({ kind: 'line', start: arcPt(outerR, thetaHi) });
                outerSegs.push({ kind: 'line', start: [0, 0] });
              }
              cylLocal = brepFromPrismatic(
                prismaticFromProfile({ outer: outerSegs, from: zLo, height: zHi - zLo }),
                { id: `${at}_sl_${slabs.length}` },
              );
            } else {
              cylLocal = brepFromPrismatic(
                prismaticFromProfile({
                  outer: [{ kind: 'arc', start: [outerR, 0], center: [0, 0], direction: 'ccw' }],
                  holes: innerR > 1e-3 ? [[{ kind: 'arc', start: [innerR, 0], center: [0, 0], direction: 'cw' }]] : [],
                  from: zLo,
                  height: zHi - zLo,
                }),
                { id: `${at}_sl_${slabs.length}` },
              );
            }
            slab = transformBrep(cylLocal, {
              matrix: [e1[0], e2[0], fg.a[0], e1[1], e2[1], fg.a[1], e1[2], e2[2], fg.a[2]],
              offset: fg.c,
            });
          }
        } catch { /* fall through */ }
      }
      if (!slab) {
        failShell(
          'CAPABILITY',
          `[SHELL_GENERAL_FACE_UNSUPPORTED] Per-face Shell could not offset general face "${g.name}" in this configuration yet. Multi-thickness shell supports planar and constant-radius cylindrical faces only; use a uniform shell thickness, replace variable fillet(r1/r2) with constant-radius fillet(r=...), or apply the variable fillet after shelling.`,
        );
      }
      slabs.push(slab);
    }
  }

  if (!slabs.length) failShell('PARAMETER', '[SHELL_NO_HOLLOW] No wall slabs could be formed.');
  // Union slabs incrementally via #6 analytic Boolean.
  let wallUnion = slabs[0];
  const remaining = slabs.slice(1);
  while (remaining.length) {
    let merged = false;
    let lastError: unknown;
    for (let i = 0; i < remaining.length; i++) {
      try {
        wallUnion = booleanAnalytic(wallUnion, remaining[i], 'union', { id: `${at}_u` });
        remaining.splice(i, 1);
        merged = true;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (!merged) {
      failShell('GEOMETRY', `[SHELL_WALL_UNION] the wall's ${slabs.length} slabs do not join: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
    }
  }

  let result: Brep;
  try {
    result = booleanAnalytic(brep, wallUnion, 'intersection', { id: at, exactEdges: true });
  } catch (err) {
    failShell('GEOMETRY', `[SHELL_NOT_CLOSED] per-face walls cannot close on this body: ${err instanceof Error ? err.message.replace(/^B-rep: /, '') : String(err)}`);
  }
  return { brep: result };
}

// ============================================================================================================
// Independent Verification Oracle (`verifyPerFaceShellResult` & `measureFaceWallThickness`)
// ============================================================================================================

/** Independent ray-based inward wall thickness probe at interior points of each kept face. */
export function measureFaceWallThicknesses(
  original: Brep,
  shelled: Brep,
  walls: Readonly<Record<string, number>>,
  open: ReadonlySet<string> | readonly string[],
): Readonly<Record<string, { measured: number; target: number; error: number }>> {
  const openSet = new Set(Array.isArray(open) ? open : [...open]);
  const mesh = tessellateBrep(shelled, { segmentsPerQuarter: 16 });
  const P = mesh.positions, I = mesh.indices;
  const origGroups = groupLogicalFaces(original).groups;
  const report: Record<string, { measured: number; target: number; error: number }> = {};

  const rayTriangleHit = (ro: Point, rd: Point, i: number): number | null => {
    const i0 = 3 * I[3 * i], i1 = 3 * I[3 * i + 1], i2 = 3 * I[3 * i + 2];
    const v0: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
    const v1: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
    const v2: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
    const e1 = sub(v1, v0), e2 = sub(v2, v0);
    const h = cross(rd, e2), a = dot(e1, h);
    if (Math.abs(a) < 1e-12) return null;
    const f = 1 / a, s = sub(ro, v0), u = f * dot(s, h);
    if (u < -1e-6 || u > 1 + 1e-6) return null;
    const q = cross(s, e1), v = f * dot(rd, q);
    if (v < -1e-6 || u + v > 1 + 1e-6) return null;
    const tHit = f * dot(e2, q);
    return tHit > 1e-5 ? tHit : null;
  };

  for (const g of origGroups) {
    if (openSet.has(g.name)) continue;
    const target = walls[g.name];
    // Find face triangles belonging to this original face on `shelled` (`f.name === face.name`), pick interior centroid of largest triangle.
    const candidates: { center: Point; normal: Point; area: number }[] = [];
    const origFaceNames = new Set(g.faces.map(f => faceKey(f)));
    for (const mf of mesh.faces) {
      const bf = shelled.faces.find(f => f.id === mf.faceId);
      if (!bf || !origFaceNames.has(faceKey(bf))) continue;
      for (let tIdx = mf.indexOffset / 3; tIdx < (mf.indexOffset + mf.indexCount) / 3; tIdx++) {
        const i0 = 3 * I[3 * tIdx], i1 = 3 * I[3 * tIdx + 1], i2 = 3 * I[3 * tIdx + 2];
        const v0: Point = [P[i0], P[i0 + 1], P[i0 + 2]], v1: Point = [P[i1], P[i1 + 1], P[i1 + 2]], v2: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
        const cr = triCross(v0, v1, v2);
        const area = 0.5 * len(cr);
        if (area <= 1e-8) continue;
        const center: Point = [(v0[0] + v1[0] + v2[0]) / 3, (v0[1] + v1[1] + v2[1]) / 3, (v0[2] + v1[2] + v2[2]) / 3];
        let normal = unit(cr);
        // Align normal strictly with surface outward normal (`bf.surface`, `bf.sense`).
        try {
          const fg = faceGeometry(bf);
          if (fg.kind === 'plane') normal = fg.n;
          else if (fg.kind === 'cylinder') {
            const d = sub(center, fg.c);
            normal = scale(unit(subScaled(d, fg.a, dot(d, fg.a))), fg.out);
          }
        } catch {
          if (bf.analytic?.kind === 'sphere') normal = scale(dir3(center, bf.analytic.center), bf.analytic.outward);
        }
        candidates.push({ center, normal, area });
      }
    }
    if (!candidates.length) {
      report[g.name] = { measured: NaN, target, error: Infinity };
      continue;
    }
    candidates.sort((a, b) => b.area - a.area);
    let bestHit = Infinity;
    const sample = candidates[0];
    const inward = neg(sample.normal);
    for (let i = 0; i < I.length / 3; i++) {
      const hit = rayTriangleHit(sample.center, inward, i);
      if (hit !== null && hit < bestHit) bestHit = hit;
    }
    report[g.name] = {
      measured: Number.isFinite(bestHit) ? bestHit : NaN,
      target,
      error: Number.isFinite(bestHit) ? Math.abs(bestHit - target) : Infinity,
    };
  }
  return report;
}

function verifyPerFaceShellResult(
  original: Brep,
  result: PerFaceShellResult,
  resolved: ResolvedInput,
): void {
  const { brep } = result;
  const check = checkBrepStrict(brep);
  if (!check.valid || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
    failShell('GEOMETRY', `[SHELL_NOT_CLOSED] per-face Shell produced invalid B-rep: ${check.issues[0] ?? 'non-manifold geometry'}.`);
  }
  const wantShells = resolved.openSet.size === 0 ? 2 : 1;
  if (brep.shells.length !== wantShells || !brep.shells.every(s => s.closed)) {
    if (resolved.openSet.size === 0 && brep.shells.length === 1) {
      failShell('PARAMETER', '[SHELL_NO_HOLLOW] Wall thicknesses leave no internal cavity inside this closed body.');
    }
    failShell('CAPABILITY', `[SHELL_DISCONNECTED] Resulting solid has ${brep.shells.length} shells (expected ${wantShells}).`);
  }
  const vOrig = brepMassProperties(original, 1).volume;
  const vShell = result.mass ? result.mass(1).volume : brepMassProperties(brep, 1).volume;
  const vTol = Math.max(1e-6, resolved.tol ** 2);
  if (!Number.isFinite(vShell) || !(vShell > vTol) || !(vShell < vOrig - vTol)) {
    failShell('PARAMETER', '[SHELL_NO_HOLLOW] Per-face wall thicknesses leave no valid solid material volume.');
  }
  // Ensure every kept face name keeps surviving exterior surface on result.
  const resultFaceNames = new Set(brep.faces.map(f => faceKey(f)));
  for (const g of resolved.groups) {
    if (resolved.openSet.has(g.name)) continue;
    if (!g.faces.some(f => resultFaceNames.has(faceKey(f)))) {
      failShell('PARAMETER', `[SHELL_NO_HOLLOW] Wall thicknesses eliminate outer face "${g.name}".`);
    }
  }
}

/**
 * Per-face Shell with robust neighbour reintersection beyond cardinal boxes (#800).
 * Supports closed and open revolved solids (capsules, cylinders, cones, spheres, tori),
 * convex polyhedra (placed/rotated boxes, drafted frusta, wedges, convex prisms),
 * arbitrary-pose single-slab extrusions (polygons, hexagons, L-prisms, line+arc profiles, holed plates),
 * and general mixed analytic solids via slab union and #6 surface intersection.
 */
export function perFaceShell(
  body: Brep,
  walls: Readonly<Record<string, number>>,
  open: ReadonlySet<string> | readonly string[],
  options: PerFaceShellOptions = {},
): PerFaceShellResult {
  const id = options.id ?? 'shell';
  const join: ShellJoin = options.join ?? 'sharp';
  const minT = options.minimumThicknessMM ?? MIN_THICKNESS_DEFAULT;
  const namedBody = ensureFaceNames(body);
  const resolved = resolveAndValidateInput(namedBody, walls, open, minT);

  let result: PerFaceShellResult | null = null;
  if (join === 'sharp') {
    result = tryPerFaceRevolvedShell(namedBody, resolved, id, options.revolved);
    if (!result) result = tryPerFacePolyhedralShell(namedBody, resolved, id);
  }
  if (!result) result = tryPerFaceExtrudedPrismShell(namedBody, resolved, join, id);
  if (!result && join === 'sharp') {
    // Allow closed/single-open revolved solids after explicit 'sharp' join as well.
    result = tryPerFaceRevolvedShell(namedBody, resolved, id, options.revolved);
  }
  if (!result && join === 'sharp') {
    const drilled = crossBoreShell(namedBody, resolved.groups, resolved.wallMap, resolved.openSet, resolved.tol, id);
    if (drilled) result = { brep: drilled };
  }
  if (!result) result = perFaceGeneralShell(namedBody, resolved, join, id);

  verifyPerFaceShellResult(namedBody, result, resolved);
  return result;
}

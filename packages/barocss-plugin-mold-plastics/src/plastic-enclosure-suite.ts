// Parametric injection-molded plastic enclosure feature suite (#3442):
//   1. plasticRibNetwork   — Open 2D sketch lines extruded up to planar/curved shell interior with draft & root fillets
//   2. plasticMountingBoss — Screw / heat-set insert (M2–M5) boss with outer draft & 4 cruciform anti-sink gussets
//   3. plasticSnapFit      — Cantilever & axisymmetric annular snap-fit hooks with mating undercut catch builder
//   4. plasticLipGroove    — Perimeter interlock lip/groove step along housing split rims
//
// All operations enforce strict B-Rep manifoldness (`checkBrep({ strict: true })`) and emit structured
// `KernelDiagnostic` refusals (`BarocssError`) when wall-thickness, draft, or geometric constraints are violated.
import type { Point } from '@barocss/cad';
import {
  add,
  booleanAnalytic,
  brepBounds,
  brepFromPrismatic,
  buildLipGrooveTool,
  buildMountingBossTools,
  buildSnapFitTool,
  buildSnapGrooveTools,
  checkBrep,
  cross,
  dot,
  draftedExtrusion,
  frameAffine,
  frameToWorld,
  kernelRefusal,
  measureWallThickness,
  prismaticFromProfile,
  rayHit,
  resolveEnclosureFaceFrame,
  revolveProfile,
  scale,
  sub,
  tessellateBrep,
  transformBrep,
  triangleBvh,
  unit,
  type Brep,
  type BrepAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
  type KernelDiagnostic,
  type LipGrooveMode,
  type LipGrooveSide,
  type ProfileSegmentInput,
  type SnapGrooveStyle,
  type TriangleBvh,
  type XY,
} from '@barocss/cad/plugin';

const SOURCE = 'plastic-enclosure';
const DEG2RAD = Math.PI / 180;
const MAX_MOUNTING_BOSS_GUSSETS = 16;

const fmtP = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : '[object]';

function plasticFail(
  code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY',
  message: string,
  diagnostic: KernelDiagnostic,
): never {
  const sanitized: KernelDiagnostic = {
    ...diagnostic,
    ...(diagnostic.measured !== undefined && !Number.isFinite(diagnostic.measured) ? { measured: undefined } : {}),
    ...(diagnostic.limit !== undefined && !Number.isFinite(diagnostic.limit) ? { limit: undefined } : {}),
  };
  throw kernelRefusal(SOURCE, code, `[${code}] ${message}`, undefined, sanitized);
}

function makeDiagnosticFail(featureLabel: string): EnclosureFail {
  return (code, detail) => {
    const diagCode = detail.includes('draft')
      ? 'PLASTIC_DRAFT_COLLAPSE'
      : detail.includes('wall') || detail.includes('thickness') || detail.includes('rim')
        ? 'PLASTIC_WALL_THICKNESS_VIOLATION'
        : code === 'GEOMETRY'
          ? 'PLASTIC_GEOMETRY_INVALID'
          : 'PLASTIC_INVALID_PARAMETER';
    plasticFail(code, `${featureLabel}: ${detail}`, {
      diagnosticCode: diagCode,
      recoveryHint: `Adjust ${featureLabel} dimensions to satisfy injection-molding wall thickness and draft limits.`,
    });
  };
}

function isPlasticBrepLike(value: unknown): value is Brep {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  return (
    Array.isArray(b.bodies)
    && Array.isArray(b.shells)
    && Array.isArray(b.faces)
    && Array.isArray(b.loops)
    && Array.isArray(b.coedges)
    && Array.isArray(b.edges)
    && Array.isArray(b.vertices)
    && b.faces.length > 0
  );
}

function assertPlasticEntryArgs<T extends object>(
  target: unknown,
  options: unknown,
  label: string,
): asserts options is T {
  if (!isPlasticBrepLike(target)) {
    plasticFail('INPUT', `${label}: target must be a valid non-empty B-Rep`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Pass a valid closed or shelled host enclosure B-Rep as `target`.',
    });
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    plasticFail('INPUT', `${label}: options must be an object`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: `Pass a valid options object to ${label}.`,
    });
  }
  const opts = options as { id?: unknown; face?: unknown; plane?: unknown };
  if (opts.id !== undefined && typeof opts.id !== 'string') {
    plasticFail('INPUT', `${label}: options.id must be a string`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Pass a string feature ID or omit `id`.',
    });
  }
  if (opts.face !== undefined && typeof opts.face !== 'string') {
    plasticFail('INPUT', `${label}: options.face must be a string face name`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Pass a named planar host face string or omit `face`.',
    });
  }
  if (opts.plane !== undefined && (!opts.plane || typeof opts.plane !== 'object' || Array.isArray(opts.plane))) {
    plasticFail('INPUT', `${label}: options.plane must be an object with origin and normal`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Pass `plane: { origin: [x, y, z], normal: [nx, ny, nz] }` or omit `plane`.',
    });
  }
}

function verifyStrictPlasticBrep(brep: Brep, label: string): Brep {
  const report = checkBrep(brep, { strict: true });
  if (!report.valid || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
    plasticFail('GEOMETRY', `${label}: result failed strict manifold B-Rep check (${report.issues[0] ?? 'non-manifold'})`, {
      diagnosticCode: 'PLASTIC_GEOMETRY_INVALID',
      recoveryHint: `Ensure ${label} overlaps the host enclosure cleanly without grazing coplanar tangencies.`,
    });
  }
  return brep;
}

/** Explicit placement plane for curved-shell or non-face-anchored plastic features. */
export interface PlasticPlacementPlane {
  readonly origin: Point;
  readonly normal: Point;
  readonly uAxis?: Point;
}

function isFinitePoint3(pt: Point | undefined): pt is Point {
  return (
    Array.isArray(pt)
    && pt.length === 3
    && Number.isFinite(pt[0])
    && Number.isFinite(pt[1])
    && Number.isFinite(pt[2])
  );
}

function frameFromPlane(plane: PlasticPlacementPlane): EnclosureFaceFrame {
  if (!isFinitePoint3(plane.origin)) {
    plasticFail('PARAMETER', 'placement plane origin must be a finite 3D point', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide finite [x, y, z] coordinates for plane.origin.',
    });
  }
  if (!isFinitePoint3(plane.normal) || Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) <= 1e-9) {
    plasticFail('PARAMETER', 'placement plane normal must be a finite non-zero 3D vector', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide a non-zero finite [nx, ny, nz] vector for plane.normal.',
    });
  }
  const n = unit(plane.normal);
  let u: Point;
  if (plane.uAxis !== undefined) {
    if (!isFinitePoint3(plane.uAxis)) {
      plasticFail('PARAMETER', 'placement plane uAxis must be a finite 3D vector', {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: 'Provide finite [ux, uy, uz] coordinates for plane.uAxis or omit it.',
      });
    }
    const proj = sub(plane.uAxis, scale(n, dot(plane.uAxis, n)));
    if (Math.hypot(proj[0], proj[1], proj[2]) > 1e-9) {
      u = unit(proj);
    } else {
      const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
      u = unit(cross(ref, n));
    }
  } else {
    const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    u = unit(cross(ref, n));
  }
  const v = unit(cross(n, u));
  const cardinalAxis = Math.abs(Math.abs(n[2]) - 1) < 1e-9
    ? 'z'
    : Math.abs(Math.abs(n[0]) - 1) < 1e-9
      ? 'x'
      : Math.abs(Math.abs(n[1]) - 1) < 1e-9
        ? 'y'
        : null;
  const cardinalSign = cardinalAxis === 'z'
    ? (n[2] > 0 ? 1 : -1)
    : cardinalAxis === 'x'
      ? (n[0] > 0 ? 1 : -1)
      : cardinalAxis === 'y'
        ? (n[1] > 0 ? 1 : -1)
        : 0;
  return {
    origin: plane.origin,
    normal: n,
    uAxis: u,
    vAxis: v,
    basisX: u,
    basisY: v,
    vSign: 1,
    cardinalAxis,
    cardinalSign: cardinalSign as 1 | -1 | 0,
    faces: [],
  };
}

function resolvePlasticFrame(
  target: Brep,
  face: string | undefined,
  plane: PlasticPlacementPlane | undefined,
  label: string,
): EnclosureFaceFrame {
  if (face && face.trim().length > 0) {
    return resolveEnclosureFaceFrame(target, face, makeDiagnosticFail(label));
  }
  if (plane) {
    return frameFromPlane(plane);
  }
  plasticFail('INPUT', `${label}: specify either a planar host face name or an explicit placement plane`, {
    diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
    recoveryHint: 'Provide `face` (named planar face) or `plane` ({ origin, normal, uAxis? }).',
  });
}

// ====================================================================================================
// 1. Rib Network (Open 2D Sketch Lines -> Drafted + Root-Filleted Ribs up to Planar/Curved Shell)
// ====================================================================================================

export interface PlasticRibNetworkOptions {
  /** Named planar host face on `target` (mutually exclusive with `plane`). */
  readonly face?: string;
  /** Explicit 3D sketch plane inside a planar or curved shell enclosure. */
  readonly plane?: PlasticPlacementPlane;
  /** Open 2D sketch line segments `[[u0, v0], [u1, v1]]` in the sketch plane. */
  readonly lines: readonly (readonly [XY, XY])[];
  /** Nominal rib top thickness in mm (default 1.2 mm). */
  readonly thickness: number;
  /** Explicit rib height in mm; omit or set `upToNext: true` to extrude to the next shell wall. */
  readonly height?: number;
  /** Extrude along `-normal` (or `+normal` when `direction: 'positive'`) up to the interior shell surface. */
  readonly upToNext?: boolean;
  /** Extrusion direction relative to frame normal (default `'positive'`). */
  readonly direction?: 'positive' | 'negative';
  /** Mold draft angle per side in degrees (default `1.5°`). */
  readonly draftDeg?: number;
  /** Optional tangent cylindrical root fillet radius at the rib base in mm (default `0`). */
  readonly rootFilletRadius?: number;
  /** Maximum allowed `ribThickness / hostWallThickness` ratio when `enforceDfm` is true (default `0.75`). */
  readonly maxWallRatio?: number;
  /** Enforce injection-molding wall-thickness ratio check and refuse with `PLASTIC_WALL_THICKNESS_VIOLATION` (default `true`). */
  readonly enforceDfm?: boolean;
  /** Optional feature ID prefix (default `'rib_net'`). */
  readonly id?: string;
}

export interface PlasticRibNetworkResult {
  readonly brep: Brep;
  readonly ribCount: number;
  readonly measuredWallThickness: number | null;
  readonly resolvedHeights: readonly number[];
}

interface UpToNextSpan {
  readonly minHit: number;
  readonly maxHit: number;
  readonly minWallSpan: number;
  readonly maxWallSpan: number;
  readonly hits: readonly { readonly t: number; readonly dist: number }[];
}

function measureUpToNextSpan(
  bvh: TriangleBvh,
  frame: EnclosureFaceFrame,
  a: XY,
  b: XY,
  dirSign: 1 | -1,
  maxDist: number,
): UpToNextSpan {
  const dir = scale(frame.normal, dirSign);
  let minHit = Infinity;
  let maxHit = -Infinity;
  let minWallSpan = Infinity;
  let maxWallSpan = -Infinity;
  const hits: { readonly t: number; readonly dist: number }[] = [];
  const sampleCount = 21; // Includes exact endpoints t = 0.0 and t = 1.0 (#3721)
  for (let i = 0; i < sampleCount; i++) {
    const t = i / (sampleCount - 1);
    const u = a[0] + (b[0] - a[0]) * t;
    const v = a[1] + (b[1] - a[1]) * t;
    const start = add(frameToWorld(frame, u, v, 0), scale(dir, 1e-3));
    const hit1 = rayHit(bvh, start, dir, 1e-5);
    if (Number.isFinite(hit1) && hit1 > 1e-4 && hit1 < maxDist) {
      const dist = hit1 + 1e-3;
      if (dist < minHit) minHit = dist;
      if (dist > maxHit) maxHit = dist;
      hits.push({ t, dist });
      const wallStart = add(start, scale(dir, hit1 + 1e-3));
      const hit2 = rayHit(bvh, wallStart, dir, 1e-5);
      if (Number.isFinite(hit2) && hit2 > 1e-3 && hit2 < maxDist) {
        if (hit2 < minWallSpan) minWallSpan = hit2;
        if (hit2 > maxWallSpan) maxWallSpan = hit2;
      }
    }
  }
  return { minHit, maxHit, minWallSpan, maxWallSpan, hits };
}

function extractSingleBodyBrep(brep: Brep, body: Brep['bodies'][number]): Brep {
  const shellIds = new Set(body.shells);
  const shells = brep.shells.filter(s => shellIds.has(s.id));
  const faceIds = new Set(shells.flatMap(s => s.faces));
  const faces = brep.faces.filter(f => faceIds.has(f.id));
  const loopIds = new Set(faces.flatMap(f => f.loops));
  const loops = brep.loops.filter(l => loopIds.has(l.id));
  const coedgeIds = new Set(loops.flatMap(l => l.coedges));
  const coedges = brep.coedges.filter(c => coedgeIds.has(c.id));
  const edgeIds = new Set(coedges.map(c => c.edge));
  const edges = brep.edges.filter(e => edgeIds.has(e.id));
  const vertexIds = new Set(edges.flatMap(e => e.vertices));
  const vertices = brep.vertices.filter(v => vertexIds.has(v.id));
  return {
    ...brep,
    bodies: [body],
    shells,
    faces,
    loops,
    coedges,
    edges,
    vertices,
  };
}

function selectInteriorRibBodies(
  diff: Brep,
  frame: EnclosureFaceFrame,
  a: XY,
  b: XY,
  dirSign: 1 | -1,
  bx: Point,
  hits: readonly { readonly t: number; readonly dist: number }[],
  zCutMin: number,
  maxSideDist: number,
): Brep[] {
  const negBx = scale(bx, -1);
  const selected: Brep[] = [];
  for (let bi = 0; bi < diff.bodies.length; bi++) {
    const subBrep = extractSingleBodyBrep(diff, diff.bodies[bi]);
    const mesh = tessellateBrep(subBrep, { segmentsPerQuarter: 8 });
    const subBvh = triangleBvh(mesh.positions, mesh.indices);
    let inside = false;
    for (let hi = 0; hi < hits.length; hi++) {
      const { t, dist } = hits[hi];
      const u = a[0] + (b[0] - a[0]) * t;
      const v = a[1] + (b[1] - a[1]) * t;
      const seedZ = Math.min(dist * 0.5, zCutMin * 0.8);
      const seedPt = frameToWorld(frame, u, v, dirSign * seedZ);
      const dPos = rayHit(subBvh, seedPt, bx, 1e-6);
      const dNeg = rayHit(subBvh, seedPt, negBx, 1e-6);
      if (
        Number.isFinite(dPos) && dPos > 1e-6 && dPos <= maxSideDist
        && Number.isFinite(dNeg) && dNeg > 1e-6 && dNeg <= maxSideDist
      ) {
        inside = true;
        break;
      }
    }
    if (inside) selected.push(subBrep);
  }
  return selected;
}

function buildDraftedFilletedRibCrossSection(
  halfBase: number,
  halfTop: number,
  height: number,
  embed: number,
  rootFilletRadius: number,
  trimHeight = height,
): ProfileSegmentInput[] {
  const capTop = trimHeight > height + 1e-4 ? trimHeight : height;
  const topCapPts = ((): ProfileSegmentInput[] => (
    capTop > height + 1e-4
      ? [
          { kind: 'line', start: [halfTop, height] },
          { kind: 'line', start: [halfTop, capTop] },
          { kind: 'line', start: [-halfTop, capTop] },
          { kind: 'line', start: [-halfTop, height] },
        ]
      : [
          { kind: 'line', start: [halfTop, height] },
          { kind: 'line', start: [-halfTop, height] },
        ]
  ))();
  const r = rootFilletRadius;
  if (!(r > 1e-4)) {
    return [
      { kind: 'line', start: [-halfBase, -embed] },
      { kind: 'line', start: [halfBase, -embed] },
      ...topCapPts,
    ];
  }
  // Exact tangent circular-arc root fillet transitioning from floor (y = 0) into the drafted side wall.
  const dx = halfBase - halfTop;
  const wallLen = Math.hypot(dx, height);
  const sinA = dx / wallLen;
  const cosA = height / wallLen;
  // Exact tangent distance along horizontal from corner (halfBase, 0) for interior corner angle (90° + draft):
  const tanHalf = (1 - sinA) / cosA;
  const tRun = r * tanHalf;
  const cxR = halfBase + tRun;
  const cy = r;
  // Tangent point on the right drafted wall:
  const txR = cxR - r * cosA;
  const ty = cy - r * sinA;
  if (!(ty < height - 0.05 && txR > halfTop - 1e-6)) {
    // Fillet exceeds rib height — fall back cleanly to straight drafted profile (caller validates radius earlier).
    return [
      { kind: 'line', start: [-halfBase, -embed] },
      { kind: 'line', start: [halfBase, -embed] },
      ...topCapPts,
    ];
  }
  return [
    { kind: 'line', start: [-cxR, -embed] },
    { kind: 'line', start: [cxR, -embed] },
    { kind: 'arc', start: [cxR, 0], center: [cxR, cy], direction: 'cw' },
    { kind: 'line', start: [txR, ty] },
    ...topCapPts,
    { kind: 'arc', start: [-txR, ty], center: [-cxR, cy], direction: 'cw' },
    { kind: 'line', start: [-cxR, 0] },
  ];
}

function buildSingleRibBrep(
  frame: EnclosureFaceFrame,
  a: XY,
  b: XY,
  thickness: number,
  height: number,
  embed: number,
  draftDeg: number,
  rootFilletRadius: number,
  dirSign: 1 | -1,
  id: string,
  trimHeight = height,
): { readonly brep: Brep; readonly affine: BrepAffine; readonly bx: Point; readonly segLen: number; readonly halfBase: number } {
  const du = b[0] - a[0];
  const dv = b[1] - a[1];
  const segLen = Math.hypot(du, dv);
  const tanDraft = Math.tan(draftDeg * DEG2RAD);
  // Thickness is specified at the top of the rib; base widens by draft so the rib never collapses below `thickness`.
  const halfTop = thickness / 2;
  const halfBase = halfTop + height * tanDraft;
  const halfEmbedBase = halfBase + embed * tanDraft;

  const profile = buildDraftedFilletedRibCrossSection(
    rootFilletRadius > 1e-4 ? halfBase : halfEmbedBase,
    halfTop,
    height,
    embed,
    rootFilletRadius,
    trimHeight,
  );
  const prism = prismaticFromProfile({
    outer: profile,
    from: 0,
    height: segLen,
    tag: id,
  });
  const raw = brepFromPrismatic(prism, { id: `${id}_raw` });

  // Local prism axes:
  //   X = across rib thickness (perp in sketch plane)
  //   Y = rib height along `dirSign * frame.normal`
  //   Z = along rib line `a -> b`
  // Build right-handed world basis (bx, by, bz) with det = +1.
  const worldA = frameToWorld(frame, a[0], a[1], 0);
  const worldB = frameToWorld(frame, b[0], b[1], 0);
  const bz = unit(sub(worldB, worldA));
  const by = scale(frame.normal, dirSign);
  const bx = unit(cross(by, bz));
  const affine: BrepAffine = {
    matrix: [bx[0], by[0], bz[0], bx[1], by[1], bz[1], bx[2], by[2], bz[2]],
    offset: worldA,
  };
  return { brep: transformBrep(raw, affine), affine, bx, segLen, halfBase };
}

/**
 * Extrude open 2D sketch lines into a drafted, optionally root-filleted rib network on a planar or curved shell enclosure.
 */
export function plasticRibNetwork(
  target: Brep,
  options: PlasticRibNetworkOptions,
): PlasticRibNetworkResult {
  assertPlasticEntryArgs<PlasticRibNetworkOptions>(target, options, 'rib-network');
  const id = options.id ?? 'rib_net';
  const { lines, thickness } = options;
  const draftDeg = options.draftDeg ?? 1.5;
  const rootFilletRadius = options.rootFilletRadius ?? 0;
  const maxWallRatio = options.maxWallRatio ?? 0.75;
  const enforceDfm = options.enforceDfm ?? true;
  if (options.direction !== undefined && options.direction !== 'positive' && options.direction !== 'negative') {
    plasticFail('PARAMETER', `rib-network direction ("${fmtP(options.direction)}") must be 'positive' or 'negative'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use direction: 'positive' or 'negative'.",
    });
  }
  const dirSign: 1 | -1 = options.direction === 'negative' ? -1 : 1;

  if (!Array.isArray(lines) || lines.length === 0) {
    plasticFail('INPUT', 'rib-network requires at least one open 2D sketch line segment', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Pass one or more [[u0, v0], [u1, v1]] line segments in `lines`.',
    });
  }
  if (!(Number.isFinite(thickness) && thickness >= 0.25)) {
    plasticFail('PARAMETER', `rib-network thickness (${fmtP(thickness)} mm) must be at least 0.25 mm`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: thickness,
      limit: 0.25,
      unit: 'mm',
      recoveryHint: 'Increase rib thickness to at least 0.25 mm.',
    });
  }
  if (!(Number.isFinite(draftDeg) && draftDeg >= 0 && draftDeg <= 15)) {
    plasticFail('PARAMETER', `rib-network draftDeg (${fmtP(draftDeg)}°) must be between 0° and 15°`, {
      diagnosticCode: 'PLASTIC_DRAFT_COLLAPSE',
      measured: draftDeg,
      limit: 15,
      unit: 'deg',
      recoveryHint: 'Use a standard injection-molding rib draft angle between 0.5° and 3°.',
    });
  }
  if (!(Number.isFinite(rootFilletRadius) && rootFilletRadius >= 0)) {
    plasticFail('PARAMETER', `rib-network rootFilletRadius (${fmtP(rootFilletRadius)} mm) must be non-negative`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: rootFilletRadius,
      limit: 0,
      unit: 'mm',
      recoveryHint: 'Set rootFilletRadius to 0 or a positive value <= 0.5 * ribHeight.',
    });
  }
  if (!(Number.isFinite(maxWallRatio) && maxWallRatio > 0)) {
    plasticFail('PARAMETER', `rib-network maxWallRatio (${fmtP(maxWallRatio)}) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: maxWallRatio,
      recoveryHint: 'Set maxWallRatio to a positive value such as 0.5–0.75.',
    });
  }
  for (let i = 0; i < lines.length; i++) {
    const seg = lines[i];
    if (
      !Array.isArray(seg) || seg.length !== 2
      || !Array.isArray(seg[0]) || !Array.isArray(seg[1])
      || !Number.isFinite(seg[0][0]) || !Number.isFinite(seg[0][1])
      || !Number.isFinite(seg[1][0]) || !Number.isFinite(seg[1][1])
    ) {
      plasticFail('PARAMETER', `rib-network line #${i} must have finite 2D start and end coordinates`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: 'Ensure every rib sketch line has finite [[u0, v0], [u1, v1]] coordinates.',
      });
    }
    const segLen = Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]);
    if (!(segLen >= 0.5)) {
      plasticFail('PARAMETER', `rib-network line #${i} length (${segLen.toFixed(3)} mm) must be at least 0.5 mm`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: segLen,
        limit: 0.5,
        unit: 'mm',
        recoveryHint: 'Remove degenerate or sub-0.5 mm rib sketch segments.',
      });
    }
  }

  const frame = resolvePlasticFrame(target, options.face, options.plane, 'rib-network');
  const firstMid: XY = [
    (lines[0][0][0] + lines[0][1][0]) * 0.5,
    (lines[0][0][1] + lines[0][1][1]) * 0.5,
  ];
  const probePoints: Point[] = lines.slice(0, 6).map(([a, b]) =>
    frameToWorld(frame, (a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, 0),
  );
  const rawWallT = measureWallThickness(target, frameToWorld(frame, firstMid[0], firstMid[1], 0), scale(frame.normal, dirSign), probePoints);
  const measuredWallThickness = Number.isFinite(rawWallT) && rawWallT > 0.05 ? rawWallT : null;

  if (enforceDfm && measuredWallThickness !== null) {
    const maxAllowed = measuredWallThickness * maxWallRatio;
    if (thickness > maxAllowed + 1e-6) {
      plasticFail(
        'PARAMETER',
        `rib-network thickness (${thickness.toFixed(2)} mm) exceeds ${(maxWallRatio * 100).toFixed(0)}% of host wall thickness (${measuredWallThickness.toFixed(2)} mm, max ${maxAllowed.toFixed(2)} mm)`,
        {
          diagnosticCode: 'PLASTIC_WALL_THICKNESS_VIOLATION',
          measured: thickness,
          limit: maxAllowed,
          unit: 'mm',
          location: probePoints[0],
          recoveryHint: `Reduce rib thickness to <= ${maxAllowed.toFixed(2)} mm (50–65% of nominal wall) to prevent molding sink marks.`,
        },
      );
    }
  }

  const useUpToNext = options.upToNext === true || options.height === undefined;
  let bvh: TriangleBvh | null = null;
  let maxDiag = 500;
  if (useUpToNext) {
    const mesh = tessellateBrep(target, { segmentsPerQuarter: 12 });
    bvh = triangleBvh(mesh.positions, mesh.indices);
    const bounds = brepBounds(target);
    maxDiag = Math.hypot(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2],
    ) + 1;
  }

  const embed = measuredWallThickness !== null ? Math.min(0.4, measuredWallThickness * 0.35) : 0.3;
  let acc = target;
  const resolvedHeights: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const [a, b] = lines[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(segLen >= 0.5)) {
      plasticFail('PARAMETER', `rib-network line #${i} length (${segLen.toFixed(3)} mm) must be at least 0.5 mm`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: segLen,
        limit: 0.5,
        unit: 'mm',
        recoveryHint: 'Remove degenerate or sub-0.5 mm rib sketch segments.',
      });
    }
    let h: number;
    let span: UpToNextSpan | null = null;
    let wallEmbed = Math.min(0.35, embed);
    let effectiveMaxWall = measuredWallThickness ?? 1.5;
    let needsCurvedTrim = false;
    if (useUpToNext && bvh) {
      span = measureUpToNextSpan(bvh, frame, a, b, dirSign, maxDiag);
      if (!Number.isFinite(span.minHit) || !Number.isFinite(span.maxHit) || !(span.minHit >= 0.2)) {
        plasticFail('GEOMETRY', `rib-network line #${i} could not hit an interior shell wall along extrusion direction`, {
          diagnosticCode: 'PLASTIC_GEOMETRY_INVALID',
          recoveryHint: 'Verify the sketch plane lies inside the enclosure cavity or specify an explicit `height`.',
        });
      }
      const effectiveMinWall = Number.isFinite(span.minWallSpan)
        ? span.minWallSpan
        : (measuredWallThickness ?? 1.5);
      effectiveMaxWall = Number.isFinite(span.maxWallSpan) ? span.maxWallSpan : effectiveMinWall;
      wallEmbed = Math.max(0.05, Math.min(0.35, embed, effectiveMinWall * 0.35, span.minHit * 0.25));
      // Trim analytically against the shifted interior shell wall whenever the shell wall varies along the rib
      // or a flat-top extrusion would risk piercing the outer skin (#3721).
      needsCurvedTrim = (span.maxHit - span.minHit) > 0.05
        || (span.maxHit + wallEmbed >= span.minHit + effectiveMinWall * 0.85);
      h = span.maxHit + wallEmbed;
    } else {
      h = options.height!;
      if (!(Number.isFinite(h) && h >= 0.2)) {
        plasticFail('PARAMETER', `rib-network height (${h} mm) must be at least 0.2 mm`, {
          diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
          measured: h,
          limit: 0.2,
          unit: 'mm',
          recoveryHint: 'Specify a positive rib height >= 0.2 mm.',
        });
      }
    }
    const minEffectiveHeight = needsCurvedTrim && span ? span.minHit : h;
    if (rootFilletRadius > 0 && rootFilletRadius >= minEffectiveHeight * 0.5) {
      plasticFail('PARAMETER', `rib-network rootFilletRadius (${rootFilletRadius} mm) must be less than half of rib height (${minEffectiveHeight.toFixed(2)} mm)`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: rootFilletRadius,
        limit: minEffectiveHeight * 0.5,
        unit: 'mm',
        recoveryHint: `Reduce rootFilletRadius below ${(minEffectiveHeight * 0.5).toFixed(2)} mm.`,
      });
    }
    resolvedHeights.push(h);

    if (needsCurvedTrim && span) {
      const trimHeight = h + effectiveMaxWall + 2.0;
      const built = buildSingleRibBrep(frame, a, b, thickness, h, embed, draftDeg, rootFilletRadius, dirSign, `${id}_${i}`, trimHeight);
      const shiftVec = scale(frame.normal, dirSign * wallEmbed);
      const shiftedTarget = transformBrep(target, {
        matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        offset: shiftVec,
      });
      // Restrict trim wall to the rib's local envelope strictly above the base floor / root fillet so floor embed stays intact (#3721).
      const zCutMin = Math.max(wallEmbed + 0.05, span.minHit * 0.5);
      const padX = built.halfBase + rootFilletRadius + 3.0;
      const boxRaw = brepFromPrismatic(
        prismaticFromProfile({
          outer: [
            { kind: 'line', start: [-padX, zCutMin] },
            { kind: 'line', start: [padX, zCutMin] },
            { kind: 'line', start: [padX, trimHeight + 4.0] },
            { kind: 'line', start: [-padX, trimHeight + 4.0] },
          ],
          from: -3.0,
          height: built.segLen + 6.0,
          tag: `${id}_${i}_trimbox`,
        }),
        { id: `${id}_${i}_trimbox` },
      );
      const cutterBox = transformBrep(boxRaw, built.affine);
      const trimWall = booleanAnalytic(shiftedTarget, cutterBox, 'intersection');
      const diff = booleanAnalytic(built.brep, trimWall, 'difference');
      const interiorPieces = selectInteriorRibBodies(
        diff,
        frame,
        a,
        b,
        dirSign,
        built.bx,
        span.hits,
        zCutMin,
        built.halfBase + rootFilletRadius + 0.5,
      );
      if (interiorPieces.length === 0) {
        plasticFail('GEOMETRY', `rib-network line #${i} failed to isolate an interior rib solid against curved shell wall`, {
          diagnosticCode: 'PLASTIC_GEOMETRY_INVALID',
          recoveryHint: 'Verify the rib sketch segment lies strictly inside the curved shell cavity.',
        });
      }
      for (let pi = 0; pi < interiorPieces.length; pi++) {
        acc = booleanAnalytic(acc, interiorPieces[pi], 'union');
      }
    } else {
      const built = buildSingleRibBrep(frame, a, b, thickness, h, embed, draftDeg, rootFilletRadius, dirSign, `${id}_${i}`);
      acc = booleanAnalytic(acc, built.brep, 'union');
    }
  }

  return {
    brep: verifyStrictPlasticBrep(acc, 'rib-network'),
    ribCount: lines.length,
    measuredWallThickness,
    resolvedHeights,
  };
}

// ====================================================================================================
// 2. Mounting Boss (Screw / Brass Heat-Set Insert Bore + Outer Draft + 4 Cruciform Anti-Sink Gussets)
// ====================================================================================================

export type HeatSetInsertSize = 'M2' | 'M2.5' | 'M3' | 'M4' | 'M5';

export interface HeatSetInsertSpec {
  readonly boreDiameter: number;
  readonly leadInDiameter: number;
  readonly leadInDepth: number;
  readonly minBoreDepth: number;
  readonly recommendedOuterDiameter: number;
}

/** Standard tapered brass heat-set insert sizing presets (Ruthex / CNC Kitchen / McMaster-Carr). */
export const HEAT_SET_INSERT_PRESETS: Readonly<Record<HeatSetInsertSize, HeatSetInsertSpec>> = Object.freeze({
  M2:   { boreDiameter: 3.2, leadInDiameter: 3.6, leadInDepth: 0.8, minBoreDepth: 4.5, recommendedOuterDiameter: 6.4 },
  'M2.5': { boreDiameter: 4.0, leadInDiameter: 4.4, leadInDepth: 0.9, minBoreDepth: 5.0, recommendedOuterDiameter: 7.8 },
  M3:   { boreDiameter: 4.6, leadInDiameter: 5.1, leadInDepth: 1.0, minBoreDepth: 6.0, recommendedOuterDiameter: 9.0 },
  M4:   { boreDiameter: 5.6, leadInDiameter: 6.2, leadInDepth: 1.2, minBoreDepth: 8.5, recommendedOuterDiameter: 11.2 },
  M5:   { boreDiameter: 6.4, leadInDiameter: 7.0, leadInDepth: 1.4, minBoreDepth: 10.0, recommendedOuterDiameter: 13.0 },
});

export interface PlasticMountingBossOptions {
  readonly face?: string;
  readonly plane?: PlasticPlacementPlane;
  readonly center: XY;
  /** `'screw'` (straight pilot bore) or `'heat-set'` (stepped lead-in bore for brass heat-set inserts). */
  readonly boreMode?: 'screw' | 'heat-set';
  /** Optional standard heat-set insert size preset (`M2`, `M2.5`, `M3`, `M4`, `M5`). */
  readonly insertSize?: HeatSetInsertSize;
  /** Boss base outer diameter in mm (defaults to preset recommendation when `insertSize` is set). */
  readonly outerDiameter?: number;
  /** Boss height above host face in mm. */
  readonly height: number;
  /** Pilot / insert bore diameter in mm (defaults to preset when `insertSize` is set). */
  readonly holeDiameter?: number;
  /** Pilot / insert bore depth in mm (default `min(height - 0.5, preset.minBoreDepth)`). */
  readonly holeDepth?: number;
  /** Outer mold draft angle in degrees (default `1.5°`). */
  readonly draftDeg?: number;
  /** Number of anti-sink stiffening gussets (default `4` cruciform). */
  readonly gussetCount?: number;
  /** Gusset thickness in mm (default `Math.max(0.8, outerDiameter * 0.16)`). */
  readonly gussetThickness?: number;
  /** Gusset height in mm (default `height * 0.7`). */
  readonly gussetHeight?: number;
  /** Gusset radial projection past boss OD in mm (default `outerDiameter * 0.45`). */
  readonly gussetLength?: number;
  /** Gusset orientation offset in degrees (default `0°` = cruciform along ±U, ±V). */
  readonly gussetAngleDeg?: number;
  /** Enforce DFM gusset/wall ratio check (default `true`). */
  readonly enforceDfm?: boolean;
  readonly maxWallRatio?: number;
  readonly id?: string;
}

export interface PlasticMountingBossResult {
  readonly brep: Brep;
  readonly outerDiameter: number;
  readonly topOuterDiameter: number;
  readonly holeDiameter: number;
  readonly gussetCount: number;
  readonly measuredWallThickness: number | null;
}

/**
 * Add a parametric injection-molded mounting boss (screw or stepped heat-set insert bore)
 * with outer draft and 4 cruciform anti-sink gussets onto a planar or curved enclosure wall.
 */
export function plasticMountingBoss(
  target: Brep,
  options: PlasticMountingBossOptions,
): PlasticMountingBossResult {
  assertPlasticEntryArgs<PlasticMountingBossOptions>(target, options, 'mounting-boss');
  const id = options.id ?? 'mounting_boss';
  if (
    options.insertSize !== undefined
    && (typeof options.insertSize !== 'string' || !Object.prototype.hasOwnProperty.call(HEAT_SET_INSERT_PRESETS, options.insertSize))
  ) {
    plasticFail(
      'PARAMETER',
      `mounting-boss insertSize ("${fmtP(options.insertSize)}") is not a supported preset (${Object.keys(HEAT_SET_INSERT_PRESETS).join(', ')})`,
      {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: `Use one of ${Object.keys(HEAT_SET_INSERT_PRESETS).join(', ')}, or omit insertSize for a custom boss.`,
      },
    );
  }
  if (options.boreMode !== undefined && options.boreMode !== 'screw' && options.boreMode !== 'heat-set') {
    plasticFail('PARAMETER', `mounting-boss boreMode ("${fmtP(options.boreMode)}") must be 'screw' or 'heat-set'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use boreMode: 'screw' or 'heat-set'.",
    });
  }
  const boreMode = options.boreMode ?? (options.insertSize ? 'heat-set' : 'screw');
  const preset = options.insertSize ? HEAT_SET_INSERT_PRESETS[options.insertSize] : null;
  const outerDiameter = options.outerDiameter ?? preset?.recommendedOuterDiameter ?? 8.0;
  const height = options.height;
  const holeDiameter = options.holeDiameter ?? preset?.boreDiameter ?? 3.0;
  const draftDeg = options.draftDeg ?? 1.5;
  const gussetCount = options.gussetCount ?? 4;
  const gussetAngleDeg = options.gussetAngleDeg ?? 0;
  const enforceDfm = options.enforceDfm ?? true;
  const maxWallRatio = options.maxWallRatio ?? 0.75;

  if (!Array.isArray(options.center) || options.center.length !== 2 || !Number.isFinite(options.center[0]) || !Number.isFinite(options.center[1])) {
    plasticFail('PARAMETER', 'mounting-boss center must be a finite 2D point', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide finite [u, v] coordinates for center.',
    });
  }
  if (!(Number.isFinite(height) && height > 0)) {
    plasticFail('PARAMETER', `mounting-boss height (${fmtP(height)} mm) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: height,
      unit: 'mm',
      recoveryHint: 'Specify a positive boss height.',
    });
  }
  if (preset) {
    const minRequiredHeight = preset.minBoreDepth + 0.4;
    if (height < minRequiredHeight - 1e-9) {
      plasticFail(
        'PARAMETER',
        `mounting-boss height (${height.toFixed(2)} mm) is too short for ${options.insertSize} heat-set insert holeDepth (minimum ${minRequiredHeight.toFixed(2)} mm = ${preset.minBoreDepth.toFixed(1)} mm minBoreDepth + 0.4 mm floor clearance)`,
        {
          diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
          measured: height,
          limit: minRequiredHeight,
          unit: 'mm',
          recoveryHint: `Increase boss height to at least ${minRequiredHeight.toFixed(2)} mm for ${options.insertSize} inserts, or omit insertSize for a custom screw boss.`,
        },
      );
    }
  }
  const holeDepth = options.holeDepth ?? (preset ? preset.minBoreDepth : height * 0.85);
  if (!(Number.isFinite(outerDiameter) && outerDiameter > 0)) {
    plasticFail('PARAMETER', `mounting-boss outerDiameter (${fmtP(outerDiameter)} mm) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: outerDiameter,
      unit: 'mm',
      recoveryHint: 'Specify a positive boss outerDiameter.',
    });
  }
  const gussetThickness = options.gussetThickness ?? Math.max(0.8, Math.min(outerDiameter * 0.16, 1.5));
  const gussetHeight = options.gussetHeight ?? height * 0.7;
  const gussetLength = options.gussetLength ?? outerDiameter * 0.45;
  if (!(Number.isFinite(holeDiameter) && holeDiameter > 0)) {
    plasticFail('PARAMETER', `mounting-boss holeDiameter (${fmtP(holeDiameter)} mm) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: holeDiameter,
      unit: 'mm',
      recoveryHint: 'Specify a positive boss holeDiameter.',
    });
  }
  if (!(Number.isFinite(holeDepth) && holeDepth > 0)) {
    plasticFail('PARAMETER', `mounting-boss holeDepth (${fmtP(holeDepth)} mm) must be positive (increase boss height or specify positive holeDepth)`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: holeDepth,
      unit: 'mm',
      recoveryHint: 'Increase boss height above insert clearance or pass a positive holeDepth.',
    });
  }
  if (preset && holeDepth < preset.minBoreDepth - 1e-9) {
    plasticFail(
      'PARAMETER',
      `mounting-boss holeDepth (${holeDepth.toFixed(2)} mm) is shallower than ${options.insertSize} heat-set insert minBoreDepth (${preset.minBoreDepth.toFixed(1)} mm)`,
      {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: holeDepth,
        limit: preset.minBoreDepth,
        unit: 'mm',
        recoveryHint: `Set holeDepth >= ${preset.minBoreDepth.toFixed(1)} mm for ${options.insertSize} inserts or omit insertSize.`,
      },
    );
  }
  if (!(Number.isFinite(draftDeg) && draftDeg >= 0 && draftDeg <= 15)) {
    plasticFail('PARAMETER', `mounting-boss draftDeg (${fmtP(draftDeg)}°) must be finite and in [0, 15]`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: draftDeg,
      limit: 15,
      unit: 'deg',
      recoveryHint: 'Use a non-negative injection-molding boss draft angle between 0° and 15°.',
    });
  }
  if (!Number.isInteger(gussetCount) || gussetCount < 0 || gussetCount > MAX_MOUNTING_BOSS_GUSSETS) {
    plasticFail('PARAMETER', `mounting-boss gussetCount (${fmtP(gussetCount)}) must be an integer between 0 and ${MAX_MOUNTING_BOSS_GUSSETS}`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: gussetCount,
      limit: MAX_MOUNTING_BOSS_GUSSETS,
      unit: 'count',
      recoveryHint: `Pass an integer between 0 and ${MAX_MOUNTING_BOSS_GUSSETS} for gussetCount.`,
    });
  }
  if (!(Number.isFinite(gussetThickness) && gussetThickness > 0)) {
    plasticFail('PARAMETER', `mounting-boss gussetThickness (${fmtP(gussetThickness)} mm) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: gussetThickness,
      unit: 'mm',
      recoveryHint: 'Specify a positive gussetThickness.',
    });
  }
  if (!(Number.isFinite(gussetHeight) && gussetHeight > 0) || !(Number.isFinite(gussetLength) && gussetLength > 0) || !Number.isFinite(gussetAngleDeg)) {
    plasticFail('PARAMETER', 'mounting-boss gusset dimensions and angle must be valid finite numbers', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Specify positive finite gussetHeight/gussetLength and finite gussetAngleDeg.',
    });
  }
  if (!(Number.isFinite(maxWallRatio) && maxWallRatio > 0)) {
    plasticFail('PARAMETER', `mounting-boss maxWallRatio (${fmtP(maxWallRatio)}) must be a positive finite number`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: maxWallRatio,
      recoveryHint: 'Set maxWallRatio to a positive value such as 0.5–0.75.',
    });
  }

  const frame = resolvePlasticFrame(target, options.face, options.plane, 'mounting-boss');
  const center3D = frameToWorld(frame, options.center[0], options.center[1], 0);
  const rawWallT = measureWallThickness(target, center3D, frame.normal);
  const measuredWallThickness = Number.isFinite(rawWallT) && rawWallT > 0.05 ? rawWallT : null;

  const topOuterDiameter = outerDiameter - 2 * height * Math.tan(draftDeg * DEG2RAD);
  if (!(topOuterDiameter >= holeDiameter + 0.6)) {
    plasticFail(
      'PARAMETER',
      `mounting-boss top OD (${topOuterDiameter.toFixed(2)} mm) after ${draftDeg}° draft leaves insufficient wall around ${holeDiameter.toFixed(2)} mm bore`,
      {
        diagnosticCode: 'PLASTIC_DRAFT_COLLAPSE',
        measured: topOuterDiameter,
        limit: holeDiameter + 0.6,
        unit: 'mm',
        location: center3D,
        recoveryHint: `Increase outerDiameter or reduce draftDeg so top OD >= ${(holeDiameter + 0.6).toFixed(2)} mm.`,
      },
    );
  }

  if (enforceDfm && measuredWallThickness !== null && gussetCount > 0) {
    const maxGusset = measuredWallThickness * maxWallRatio;
    if (gussetThickness > maxGusset + 1e-6) {
      plasticFail(
        'PARAMETER',
        `mounting-boss gussetThickness (${gussetThickness.toFixed(2)} mm) exceeds ${(maxWallRatio * 100).toFixed(0)}% of host wall (${measuredWallThickness.toFixed(2)} mm, max ${maxGusset.toFixed(2)} mm)`,
        {
          diagnosticCode: 'PLASTIC_WALL_THICKNESS_VIOLATION',
          measured: gussetThickness,
          limit: maxGusset,
          unit: 'mm',
          location: center3D,
          recoveryHint: `Reduce gussetThickness to <= ${maxGusset.toFixed(2)} mm to prevent sink marks opposite the boss.`,
        },
      );
    }
  }

  const tools = buildMountingBossTools(
    target,
    false,
    frame,
    {
      center: options.center,
      outerDiameter,
      height,
      holeDiameter,
      holeDepth,
      draftDeg,
      ribCount: gussetCount,
      ribThickness: gussetThickness,
      ribHeight: gussetHeight,
      ribLength: gussetLength,
      ribAngleDeg: gussetAngleDeg,
    },
    id,
    makeDiagnosticFail('mounting-boss'),
  );
  const gen = tools.general!;

  let bossUnit = gen.boss;
  for (let i = 0; i < gen.ribs.length; i++) {
    bossUnit = booleanAnalytic(bossUnit, gen.ribs[i], 'union');
  }
  const holeInsideBoss = gen.hole !== null && holeDepth <= height - 0.1;
  if (gen.hole && holeInsideBoss) {
    bossUnit = booleanAnalytic(bossUnit, gen.hole, 'difference');
  }

  // Heat-set insert stepped lead-in counterbore at boss top for alignment & molten plastic displacement.
  if (boreMode === 'heat-set' && holeDiameter > 0) {
    const leadInDia = preset?.leadInDiameter ?? Math.min(topOuterDiameter - 0.4, holeDiameter + 0.5);
    const leadInDepth = preset?.leadInDepth ?? Math.min(1.0, holeDepth * 0.25);
    if (leadInDia > holeDiameter + 0.1 && leadInDia < topOuterDiameter - 0.25 && leadInDepth >= 0.2) {
      const rLead = leadInDia / 2;
      const leadProfile: ProfileSegmentInput[] = [
        { kind: 'arc', start: [rLead, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-rLead, 0], center: [0, 0], direction: 'ccw' },
      ];
      const leadCutterLocal = draftedExtrusion({
        profile: leadProfile,
        z0: height - leadInDepth,
        z1: height + 0.4,
        draft: 0,
        tag: `${id}.leadin`,
        id: `${id}_leadin`,
      });
      const leadCutter = transformBrep(leadCutterLocal, frameAffine(frame, options.center[0], options.center[1], 0));
      bossUnit = booleanAnalytic(bossUnit, leadCutter, 'difference');
    }
  }

  let acc = booleanAnalytic(target, bossUnit, 'union');
  if (gen.hole && !holeInsideBoss) {
    acc = booleanAnalytic(acc, gen.hole, 'difference');
  }

  return {
    brep: verifyStrictPlasticBrep(acc, 'mounting-boss'),
    outerDiameter,
    topOuterDiameter,
    holeDiameter,
    gussetCount,
    measuredWallThickness,
  };
}

// ====================================================================================================
// 3. Snap-Fit Hook & Catch (Cantilever & Axisymmetric Annular Snap-Fit + Mating Undercut Catch)
// ====================================================================================================

export interface PlasticCantileverSnapFitOptions {
  readonly style: 'cantilever';
  readonly face?: string;
  readonly plane?: PlasticPlacementPlane;
  readonly position: XY;
  readonly directionDeg?: number;
  readonly baseThickness: number;
  readonly tipThickness: number;
  readonly beamLength: number;
  readonly width: number;
  readonly hookUndercut: number;
  readonly entryAngleDeg?: number;
  readonly retentionAngleDeg?: number;
  /** Optional mating catch specification to build alongside the hook. */
  readonly catchStyle?: SnapGrooveStyle;
  readonly catchClearance?: number;
  readonly id?: string;
}

export interface PlasticAnnularSnapFitOptions {
  readonly style: 'annular';
  readonly face?: string;
  readonly plane?: PlasticPlacementPlane;
  readonly center: XY;
  /** Nominal inner radius of the annular snap cylinder in mm. */
  readonly innerRadius: number;
  /** Cylindrical wall thickness of the annular snap ring in mm. */
  readonly wallThickness: number;
  /** Axial length from host face to retention ledge in mm. */
  readonly beamLength: number;
  /** Radial barb overhang past outer wall in mm. */
  readonly hookUndercut: number;
  /** Lead-in entry chamfer angle in degrees (default `30°`). */
  readonly entryAngleDeg?: number;
  /** Retention locking angle in degrees (default `60°`, `<= 85°` for separable annular snaps). */
  readonly retentionAngleDeg?: number;
  /** Optional axial flexure relief slots cut evenly around the ring (0 = continuous 360° ring, default `0`). */
  readonly reliefSlotCount?: number;
  readonly reliefSlotWidth?: number;
  readonly id?: string;
}

export type PlasticSnapFitOptions = PlasticCantileverSnapFitOptions | PlasticAnnularSnapFitOptions;

export interface PlasticSnapFitResult {
  readonly brep: Brep;
  readonly style: 'cantilever' | 'annular';
  readonly hookSolid: Brep;
  /** Mating catch tool & clearance-adjusted dimensions when `catchStyle` or `catchClearance` is requested on a cantilever snap-fit (#3721). */
  readonly matingCatch?: {
    readonly style: SnapGrooveStyle;
    readonly clearance: number;
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly wallThickness: number;
    readonly leadIn: number;
    readonly operation: 'union' | 'difference';
    readonly tool: Brep;
  };
}

function buildAnnularSnapHookBrep(
  target: Brep,
  frame: EnclosureFaceFrame,
  options: PlasticAnnularSnapFitOptions,
  id: string,
): Brep {
  const { innerRadius, wallThickness, beamLength, hookUndercut } = options;
  const entryAngleDeg = options.entryAngleDeg ?? 30;
  const retentionAngleDeg = options.retentionAngleDeg ?? 60;
  const reliefSlotCount = options.reliefSlotCount ?? 0;

  if (
    !Array.isArray(options.center)
    || options.center.length !== 2
    || !Number.isFinite(options.center[0])
    || !Number.isFinite(options.center[1])
  ) {
    plasticFail('PARAMETER', 'annular snap-fit center must be a finite 2D point', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide finite [u, v] coordinates for center.',
    });
  }

  if (!(Number.isFinite(innerRadius) && innerRadius >= 1.5)) {
    plasticFail('PARAMETER', `annular snap-fit innerRadius (${fmtP(innerRadius)} mm) must be finite and at least 1.5 mm`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      measured: innerRadius,
      limit: 1.5,
      unit: 'mm',
      recoveryHint: 'Increase innerRadius to at least 1.5 mm.',
    });
  }
  if (!(Number.isFinite(wallThickness) && wallThickness >= 0.4)) {
    plasticFail('PARAMETER', `annular snap-fit wallThickness (${fmtP(wallThickness)} mm) must be finite and at least 0.4 mm`, {
      diagnosticCode: 'PLASTIC_WALL_THICKNESS_VIOLATION',
      measured: wallThickness,
      limit: 0.4,
      unit: 'mm',
      recoveryHint: 'Increase annular snap wallThickness to at least 0.4 mm.',
    });
  }
  const reliefSlotWidth = options.reliefSlotWidth ?? Math.max(1.0, wallThickness * 0.8);
  if (!(Number.isFinite(beamLength) && beamLength >= 1.0 && Number.isFinite(hookUndercut) && hookUndercut >= 0.15)) {
    plasticFail('PARAMETER', 'annular snap-fit requires finite beamLength >= 1.0 mm and hookUndercut >= 0.15 mm', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Use beamLength >= 1.0 mm and hookUndercut >= 0.15 mm.',
    });
  }
  if (
    !(Number.isFinite(entryAngleDeg) && entryAngleDeg >= 10 && entryAngleDeg <= 75)
    || !(Number.isFinite(retentionAngleDeg) && retentionAngleDeg >= 20 && retentionAngleDeg <= 89)
  ) {
    plasticFail('PARAMETER', 'annular snap-fit angles must satisfy entryAngleDeg in [10, 75] and retentionAngleDeg in [20, 89]', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Keep entryAngleDeg around 25–45° and retentionAngleDeg around 45–80°.',
    });
  }
  if (!(Number.isInteger(reliefSlotCount) && (reliefSlotCount === 0 || (reliefSlotCount >= 2 && reliefSlotCount <= 12)))) {
    plasticFail(
      'PARAMETER',
      `annular snap-fit reliefSlotCount (${fmtP(reliefSlotCount)}) must be 0 or an integer between 2 and 12`,
      {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: reliefSlotCount,
        limit: 12,
        unit: 'count',
        recoveryHint: 'Use 0 (continuous ring) or an integer between 2 and 12 axial relief slots.',
      },
    );
  }
  if (reliefSlotCount > 0) {
    if (!(Number.isFinite(reliefSlotWidth) && reliefSlotWidth > 0.2)) {
      plasticFail('PARAMETER', `annular snap-fit reliefSlotWidth (${fmtP(reliefSlotWidth)} mm) must be finite and greater than 0.2 mm`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: reliefSlotWidth,
        limit: 0.2,
        unit: 'mm',
        recoveryHint: 'Specify a moldable reliefSlotWidth > 0.2 mm.',
      });
    }
    const maxTotalSlotWidth = 0.7 * 2 * Math.PI * innerRadius;
    const totalSlotWidth = reliefSlotCount * reliefSlotWidth;
    if (!(totalSlotWidth <= maxTotalSlotWidth)) {
      plasticFail(
        'PARAMETER',
        `annular snap-fit total slot width (${totalSlotWidth.toFixed(2)} mm) exceeds 70% of inner circumference (${maxTotalSlotWidth.toFixed(2)} mm max) leaving insufficient cantilever fingers`,
        {
          diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
          measured: totalSlotWidth,
          limit: maxTotalSlotWidth,
          unit: 'mm',
          recoveryHint: 'Reduce reliefSlotCount or reliefSlotWidth so at least 30% of inner circumference remains intact.',
        },
      );
    }
  }

  const center3D = frameToWorld(frame, options.center[0], options.center[1], 0);
  const wallT = measureWallThickness(target, center3D, frame.normal);
  const embed = Number.isFinite(wallT) && wallT > 0.2 ? Math.min(0.45, wallT * 0.35) : 0.3;

  const rIn = innerRadius;
  const rOut = innerRadius + wallThickness;
  const rBarb = rOut + hookUndercut;
  const dzRet = hookUndercut / Math.tan(retentionAngleDeg * DEG2RAD);
  const barbFlat = Math.min(0.4, Math.max(0.15, wallThickness * 0.25));
  const dzEntry = hookUndercut / Math.tan(entryAngleDeg * DEG2RAD);

  const zRetStart = beamLength;
  const zBarbLo = zRetStart + dzRet;
  const zBarbHi = zBarbLo + barbFlat;
  const zTop = zBarbHi + dzEntry;

  // Axisymmetric 2D meridian profile in XY (X = axial height z, Y = radial distance r > 0), revolved 360° about X-axis.
  const meridian: ProfileSegmentInput[] = [
    { kind: 'line', start: [-embed, rIn] },
    { kind: 'line', start: [zTop, rIn] },
    { kind: 'line', start: [zTop, rOut] },
    { kind: 'line', start: [zBarbHi, rBarb] },
    { kind: 'line', start: [zBarbLo, rBarb] },
    { kind: 'line', start: [zRetStart, rOut] },
    { kind: 'line', start: [-embed, rOut] },
  ];

  const revolved = revolveProfile({
    id: `${id}_revolve`,
    profile: meridian,
    axis: { origin: [0, 0], direction: [1, 0] },
    angle: 360,
  });

  // Map revolve local (X=axial, Y=radial, Z=radial) -> frame local (X=radial, Y=radial, Z=axial), det = +1.
  let localRing = transformBrep(revolved, {
    matrix: [0, 1, 0, 0, 0, 1, 1, 0, 0],
    offset: [0, 0, 0],
  });

  if (reliefSlotCount > 0) {
    const slotLen = rBarb + 2;
    const hw = reliefSlotWidth / 2;
    for (let k = 0; k < reliefSlotCount; k++) {
      const ang = (2 * Math.PI * k) / reliefSlotCount;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const px = -sa, py = ca;
      const pt = (s: number, t: number): XY => [ca * s + px * t, sa * s + py * t];
      const slotPrism = prismaticFromProfile({
        outer: [
          { kind: 'line', start: pt(rIn - 1, -hw) },
          { kind: 'line', start: pt(slotLen, -hw) },
          { kind: 'line', start: pt(slotLen, hw) },
          { kind: 'line', start: pt(rIn - 1, hw) },
        ],
        from: 0.35,
        height: zTop + 0.5,
        tag: `${id}.slot${k}`,
      });
      const slotBrep = brepFromPrismatic(slotPrism, { id: `${id}_slot_${k}` });
      localRing = booleanAnalytic(localRing, slotBrep, 'difference');
    }
  }

  return transformBrep(localRing, frameAffine(frame, options.center[0], options.center[1], 0));
}

/**
 * Add a cantilever or axisymmetric annular snap-fit hook to a plastic enclosure.
 */
export function plasticSnapFit(
  target: Brep,
  options: PlasticSnapFitOptions,
): PlasticSnapFitResult {
  assertPlasticEntryArgs<PlasticSnapFitOptions>(target, options, 'snap-fit');
  const id = options.id ?? 'snap_fit';
  if (options.style !== 'cantilever' && options.style !== 'annular') {
    plasticFail('PARAMETER', `snap-fit style ("${fmtP((options as { style?: unknown }).style)}") must be 'cantilever' or 'annular'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use style: 'cantilever' or 'annular'.",
    });
  }
  const frame = resolvePlasticFrame(target, options.face, options.plane, 'snap-fit');

  let hookSolid: Brep;
  let matingCatch: PlasticSnapFitResult['matingCatch'];
  if (options.style === 'cantilever') {
    if (
      !Array.isArray(options.position)
      || options.position.length !== 2
      || !Number.isFinite(options.position[0])
      || !Number.isFinite(options.position[1])
    ) {
      plasticFail('PARAMETER', 'cantilever snap-fit position must be a finite 2D point', {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: 'Provide finite [u, v] coordinates for position.',
      });
    }
    if (
      options.catchStyle !== undefined
      && options.catchStyle !== 'pocket'
      && options.catchStyle !== 'window'
      && options.catchStyle !== 'loop'
    ) {
      plasticFail('PARAMETER', `snap-fit catchStyle ("${fmtP(options.catchStyle)}") must be 'pocket', 'window', or 'loop'`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: "Use catchStyle: 'pocket', 'window', or 'loop'.",
      });
    }
    if (
      options.catchClearance !== undefined
      && !(Number.isFinite(options.catchClearance) && options.catchClearance >= 0 && options.catchClearance <= 5.0)
    ) {
      plasticFail('PARAMETER', `snap-fit catchClearance (${fmtP(options.catchClearance)} mm) must be finite and in [0, 5.0] mm`, {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        measured: options.catchClearance,
        limit: 5.0,
        unit: 'mm',
        recoveryHint: 'Specify a non-negative catchClearance (typically 0.1–0.3 mm).',
      });
    }
    const directionDeg = options.directionDeg ?? 0;
    const entryAngleDeg = options.entryAngleDeg ?? 30;
    const retentionAngleDeg = options.retentionAngleDeg ?? 85;
    if (
      !Number.isFinite(directionDeg)
      || !Number.isFinite(entryAngleDeg)
      || !Number.isFinite(retentionAngleDeg)
      || !Number.isFinite(options.baseThickness)
      || !Number.isFinite(options.tipThickness)
      || !Number.isFinite(options.beamLength)
      || !Number.isFinite(options.width)
      || !Number.isFinite(options.hookUndercut)
    ) {
      plasticFail('PARAMETER', 'cantilever snap-fit numeric dimensions and angles must be finite numbers', {
        diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
        recoveryHint: 'Provide finite numbers for baseThickness, tipThickness, beamLength, width, hookUndercut, and angles.',
      });
    }
    hookSolid = buildSnapFitTool(
      target,
      frame,
      {
        position: options.position,
        directionDeg,
        baseThickness: options.baseThickness,
        tipThickness: options.tipThickness,
        beamLength: options.beamLength,
        width: options.width,
        hookUndercut: options.hookUndercut,
        entryAngleDeg,
        retentionAngleDeg,
      },
      id,
      makeDiagnosticFail('snap-fit'),
    );
    if (options.catchStyle !== undefined || options.catchClearance !== undefined) {
      const catchStyle: SnapGrooveStyle = options.catchStyle ?? 'pocket';
      const clearance = options.catchClearance ?? 0.2;
      const dzRet = retentionAngleDeg >= 89.99 ? 0 : options.hookUndercut / Math.tan(retentionAngleDeg * DEG2RAD);
      const barbFlat = Math.min(0.35, Math.max(0.1, options.tipThickness * 0.25));
      const dzEntry = options.hookUndercut / Math.tan(entryAngleDeg * DEG2RAD);
      const zRetStart = options.beamLength;
      const zTop = zRetStart + dzRet + barbFlat + dzEntry;
      const zMid = 0.5 * (zRetStart + zTop);
      const xNeckFront = -options.baseThickness / 2 + options.tipThickness;

      const catchWidth = Math.max(0.8, options.width + 2 * clearance);
      const catchHeight = Math.max(0.8, (zTop - zRetStart) + 2 * clearance);
      const catchDepth = Math.max(0.2, options.hookUndercut + clearance);
      const catchWallThickness = Math.max(0.8, options.baseThickness);
      const catchLeadIn = Math.max(0.4, dzEntry * 0.5);

      const angleRad = (directionDeg * DEG2RAD) * frame.vSign;
      const c = Math.cos(angleRad);
      const s = Math.sin(angleRad);
      const overhangDir = unit(add(scale(frame.basisX, c), scale(frame.basisY, s)));
      const catchNormal = scale(overhangDir, -1);
      const catchU = unit(cross(frame.normal, catchNormal));
      const pos3D = frameToWorld(frame, options.position[0], options.position[1], 0);
      const catchOrigin = add(add(pos3D, scale(overhangDir, xNeckFront)), scale(frame.normal, zMid));
      const catchFrame = frameFromPlane({
        origin: catchOrigin,
        normal: catchNormal,
        uAxis: catchU,
      });

      const builtCatch = buildSnapGrooveTools(
        target,
        catchFrame,
        {
          center: [0, 0],
          style: catchStyle,
          width: catchWidth,
          height: catchHeight,
          depth: catchDepth,
          wallThickness: catchWallThickness,
          leadIn: catchLeadIn,
          angleDeg: 0,
        },
        `${id}_catch`,
        makeDiagnosticFail('snap-fit-catch'),
      );
      matingCatch = {
        style: catchStyle,
        clearance,
        width: catchWidth,
        height: catchHeight,
        depth: catchDepth,
        wallThickness: catchWallThickness,
        leadIn: catchLeadIn,
        operation: builtCatch.operation,
        tool: verifyStrictPlasticBrep(builtCatch.tool, 'snap-fit-catch'),
      };
    }
  } else {
    hookSolid = buildAnnularSnapHookBrep(target, frame, options, id);
  }

  const united = booleanAnalytic(target, hookSolid, 'union');
  return {
    brep: verifyStrictPlasticBrep(united, 'snap-fit'),
    style: options.style,
    hookSolid,
    ...(matingCatch ? { matingCatch } : {}),
  };
}

export interface PlasticSnapCatchOptions {
  readonly face?: string;
  readonly plane?: PlasticPlacementPlane;
  readonly center: XY;
  readonly style?: SnapGrooveStyle;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly wallThickness?: number;
  readonly leadIn?: number;
  readonly angleDeg?: number;
  readonly id?: string;
}

/**
 * Add a mating undercut catch (pocket, through-window, or raised bridge loop) on the mating housing half.
 */
export function plasticSnapCatch(
  target: Brep,
  options: PlasticSnapCatchOptions,
): Brep {
  assertPlasticEntryArgs<PlasticSnapCatchOptions>(target, options, 'snap-catch');
  const id = options.id ?? 'snap_catch';
  const catchStyle = options.style ?? 'pocket';
  if (catchStyle !== 'pocket' && catchStyle !== 'window' && catchStyle !== 'loop') {
    plasticFail('PARAMETER', `snap-catch style ("${fmtP(options.style)}") must be 'pocket', 'window', or 'loop'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use style: 'pocket', 'window', or 'loop'.",
    });
  }
  const wallThickness = options.wallThickness ?? 2.0;
  const leadIn = options.leadIn ?? 1.2;
  const angleDeg = options.angleDeg ?? 0;
  if (
    !Array.isArray(options.center)
    || options.center.length !== 2
    || !Number.isFinite(options.center[0])
    || !Number.isFinite(options.center[1])
    || !Number.isFinite(options.width)
    || !Number.isFinite(options.height)
    || !Number.isFinite(options.depth)
    || !Number.isFinite(wallThickness)
    || !Number.isFinite(leadIn)
    || !Number.isFinite(angleDeg)
  ) {
    plasticFail('PARAMETER', 'snap-catch center and dimensions must be finite numbers', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide finite [u, v] center and finite width, height, depth, wallThickness, leadIn, and angleDeg.',
    });
  }
  const frame = resolvePlasticFrame(target, options.face, options.plane, 'snap-catch');
  const built = buildSnapGrooveTools(
    target,
    frame,
    {
      center: options.center,
      style: catchStyle,
      width: options.width,
      height: options.height,
      depth: options.depth,
      wallThickness,
      leadIn,
      angleDeg,
    },
    id,
    makeDiagnosticFail('snap-catch'),
  );
  const out = booleanAnalytic(target, built.tool, built.operation);
  return verifyStrictPlasticBrep(out, 'snap-catch');
}

// ====================================================================================================
// 4. Lip & Groove (Perimeter Interlock Step Along Housing Split Rims)
// ====================================================================================================

export interface PlasticLipGrooveOptions {
  readonly face: string;
  readonly mode: LipGrooveMode;
  readonly side?: LipGrooveSide;
  readonly lipHeight: number;
  readonly lipThickness: number;
  readonly clearance?: number;
  readonly id?: string;
}

export interface PlasticLipGrooveResult {
  readonly brep: Brep;
  readonly mode: LipGrooveMode;
  readonly side: LipGrooveSide;
  readonly effectiveWidth: number;
}

/**
 * Add a perimeter interlock lip or mating rabbet groove along an open shelled housing split rim.
 */
export function plasticLipGroove(
  target: Brep,
  options: PlasticLipGrooveOptions,
): PlasticLipGrooveResult {
  assertPlasticEntryArgs<PlasticLipGrooveOptions>(target, options, 'lip-groove');
  const id = options.id ?? 'lip_groove';
  const side = options.side ?? 'inner';
  const clearance = options.clearance ?? 0.15;
  if (options.mode !== 'lip' && options.mode !== 'groove') {
    plasticFail('PARAMETER', `lip-groove mode ("${fmtP(options.mode)}") must be 'lip' or 'groove'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use mode: 'lip' or 'groove'.",
    });
  }
  if (side !== 'inner' && side !== 'outer') {
    plasticFail('PARAMETER', `lip-groove side ("${fmtP(side)}") must be 'inner' or 'outer'`, {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: "Use side: 'inner' or 'outer'.",
    });
  }
  if (!Number.isFinite(options.lipHeight) || !Number.isFinite(options.lipThickness) || !Number.isFinite(clearance)) {
    plasticFail('PARAMETER', 'lip-groove lipHeight, lipThickness, and clearance must be finite numbers', {
      diagnosticCode: 'PLASTIC_INVALID_PARAMETER',
      recoveryHint: 'Provide finite positive lipHeight/lipThickness and finite clearance.',
    });
  }
  const frame = resolvePlasticFrame(target, options.face, undefined, 'lip-groove');
  const built = buildLipGrooveTool(
    target,
    false,
    frame,
    {
      lipHeight: options.lipHeight,
      lipThickness: options.lipThickness,
      clearance,
      side,
      mode: options.mode,
    },
    id,
    makeDiagnosticFail('lip-groove'),
  );
  const out = booleanAnalytic(target, built.general!, built.operation);
  const effectiveWidth = options.mode === 'lip'
    ? options.lipThickness - clearance
    : options.lipThickness + clearance;
  return {
    brep: verifyStrictPlasticBrep(out, 'lip-groove'),
    mode: options.mode,
    side,
    effectiveWidth,
  };
}

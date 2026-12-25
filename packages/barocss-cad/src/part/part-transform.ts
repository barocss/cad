import { planarScaleSliver } from '../brep/brep-check-geometry.js';
import { checkBrep, BrepError } from '../brep/brep-core.js';
// Transform and pattern operation cases. Shared geometry/state stays with part-model.ts.
import { fillCutSnapshot, fillCutPlacements } from '../features/fill-cut-pattern.js';
import { curveCutOffsets, priorCurveCutPlan, type RawNurbsPath } from '../features/curve-cut-pattern.js';
import {
  brepBoundingCenter,
  planCurveBodyPattern,
  type CurveBodyPatternAnchor,
  type CurveBodyPatternEdgeRef,
  type CurveBodyPatternOrientation,
  type CurveBodyPatternSpacingMode,
} from '../features/curve-body-pattern.js';
import { certifyPriorCutPlacements, certifyPriorRectangularCut } from './part-prior-rectangular-cut.js';
import { certifyPriorCircularCut, certifyPriorCircularGrid, certifyPriorCircularPlacements } from './part-prior-circular-cut.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import type { Brep, BrepFace } from '../brep/brep-core.js';
import type { BrepAffine } from '../brep/brep-transform.js';
import { add, dot } from '../core/vec3.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { holeFaceGeometry } from './part-model-geometry-utils.js';
import { isRecord, rotationAboutVector } from './part-runtime.js';
import type { SheetReport } from './part-sheet-types.js';
import type { Point } from '../types.js';
import type { CadPartAxis, CadPartDim, CadPartFeature, CadPartPoint3, Part, PatternStep, Result, Solid } from './part-types.js';
import type { Tools } from './part-model.js';

// Private structural dependency contract; the evaluator passes one module-level frozen bag.
interface TransformHelpers {
  readonly boolean: (a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number) => Solid;
  readonly affine: (s: Solid, m: BrepAffine['matrix'], o: readonly number[], rename?: ((n: string) => string) | string) => Solid;
  readonly rotation: (axis: CadPartAxis, deg: number, pivot: Point) => { m: BrepAffine['matrix']; o: Point };
  readonly moveAll: (parts: readonly Part[], m: BrepAffine['matrix'], o: Point, preserveNativeSI?: boolean) => Result;
  readonly brepOf: (part: Part, id: string) => Brep;
  readonly unionAll: (list: Solid[], at: string) => Solid;
  readonly rotate: (s: Solid, axis: CadPartAxis, deg: number, pivot: Point, rename?: (n: string) => string) => Solid;
  readonly empty: (s: Solid) => boolean;
  readonly exactVolume: (s: Solid) => number;
  readonly CadPartLimits: { readonly copies: number; readonly length: number };
}
const many = (parts: Solid[]): Result => ({ kind: 'solid', parts: parts.map(solid => ({ solid })) });
const identity: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Collect all persistent face, cap, wall, and edge names already present on a solid. */
function solidNames(s: Solid): Set<string> {
  const names = new Set<string>();
  if (s.kind === 'upright') {
    for (const slab of s.solid.slabs) {
      for (const region of slab.regions) {
        for (const seg of region.outer) if (seg.tag !== undefined) names.add(seg.tag);
        for (const hole of region.holes) for (const seg of hole) if (seg.tag !== undefined) names.add(seg.tag);
      }
    }
    for (const cap of s.solid.caps ?? []) names.add(cap.tag);
  } else {
    for (const face of s.brep.faces) if (face.name !== undefined) names.add(face.name);
    for (const edge of s.brep.edges) if (edge.name !== undefined) names.add(edge.name);
  }
  return names;
}

/**
 * Resolve deterministic, collision-free copy suffixes for pattern/mirror operations.
 * Keeps the classic `@k` / `@m` / `@i,j` suffix whenever no renamed copy collides with existing
 * names on `seed` or another copy; otherwise scopes suffixes by the stable feature id (`@${at}_...`)
 * so multi-axis or chained patterns/mirrors never collapse into `#1`/`#2` spatial tie-breakers.
 */
function copySuffixes(seed: Solid | readonly Solid[], source: Solid | readonly Solid[], at: string, rawSuffixes: readonly string[]): readonly string[] {
  if (!rawSuffixes.length) return rawSuffixes;
  const seeds = Array.isArray(seed) ? seed : [seed];
  const existing = new Set<string>();
  for (const s of seeds) for (const name of solidNames(s)) existing.add(name);
  const sources = Array.isArray(source) ? source : [source];
  const sourceNames = new Set<string>();
  for (const s of sources) {
    for (const name of seeds.length === 1 && s === seeds[0] ? existing : solidNames(s)) sourceNames.add(name);
  }
  const collides = (candidate: readonly string[]): boolean => {
    const used = new Set(existing);
    for (const suffix of candidate) {
      for (const name of sourceNames) {
        const next = name + suffix;
        if (used.has(next)) return true;
        used.add(next);
      }
    }
    return false;
  };
  const classic = rawSuffixes.map(raw => `@${raw}`);
  if (!collides(classic)) return classic;
  let prefix = `@${at}_`;
  let scoped = rawSuffixes.map(raw => `${prefix}${raw}`);
  while (collides(scoped)) {
    prefix += '_';
    scoped = rawSuffixes.map(raw => `${prefix}${raw}`);
  }
  return scoped;
}

function axisAngleRotation(axisDir: Point, deg: number, pivot: Point): { m: BrepAffine['matrix']; o: Point } {
  const rad = (deg * Math.PI) / 180;
  const snap = (v: number) => Math.abs(v) < 1e-12 ? 0 : v;
  const c = snap(Math.cos(rad)), s = snap(Math.sin(rad)), t = 1 - c;
  const [ux, uy, uz] = axisDir;
  const m: BrepAffine['matrix'] = [
    snap(t * ux * ux + c), snap(t * ux * uy - s * uz), snap(t * ux * uz + s * uy),
    snap(t * ux * uy + s * uz), snap(t * uy * uy + c), snap(t * uy * uz - s * ux),
    snap(t * ux * uz - s * uy), snap(t * uy * uz + s * ux), snap(t * uz * uz + c),
  ];
  const o: Point = [
    pivot[0] - (dot(m, pivot)),
    pivot[1] - (m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2]),
    pivot[2] - (m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2]),
  ];
  return { m, o };
}

/**
 * Apply patterned feature steps (difference/union/hole/detail) across copy transforms and emit
 * a non-fatal diagnostic when copies produce zero volume change or detached bodies.
 */
function applyFeaturePatternSteps(
  seed: Part,
  steps: readonly PatternStep[],
  copies: readonly { readonly matrix?: BrepAffine['matrix']; readonly offset: Point; readonly rawSuffix: string }[],
  requestedMultiple: boolean,
  at: string,
  k: TransformHelpers,
): Result {
  const { boolean, affine, brepOf, empty, exactVolume } = k;
  if (!steps.length) return { kind: 'solid', parts: [seed] };
  if (!copies.length) {
    if (!requestedMultiple) return { kind: 'solid', parts: [seed] };
    return {
      kind: 'solid',
      parts: [{
        ...seed,
        diagnostics: [{
          code: 'FEATURE_PATTERN_NO_EFFECT',
          message: `Feature pattern (${at}) produced 0 copies inside its mask or path; the target solid is unchanged.`,
          warning: true,
        }],
      }],
    };
  }
  const volumeBefore = empty(seed.solid) ? 0 : exactVolume(seed.solid);
  const bodiesBefore = brepOf(seed, at).bodies.length;
  const suffixes = copySuffixes(seed.solid, steps.map(s => s.solid), at, copies.map(c => c.rawSuffix));
  let current = seed.solid;
  for (let idx = 0; idx < copies.length; idx++) {
    const matrix = copies[idx].matrix ?? identity;
    const offset = copies[idx].offset, suffix = suffixes[idx];
    for (const step of steps) {
      current = boolean(current, affine(step.solid, matrix, offset, n => `${n}${suffix}`), step.op, at);
    }
  }
  return {
    kind: 'solid',
    parts: [{
      solid: current,
      patternAudit: {
        featureId: at,
        volumeBefore,
        bodiesBefore,
        copyCount: copies.length,
        hasUnion: steps.some(s => s.op === 'union'),
      },
    }],
  };
}

/** Resolve each sheet face uniquely using the same piece suffix convention as the unfolder. */
function hasSheetFaces(brep: Brep, sheet: SheetReport): boolean {
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') return false;
  const baseName = (name: string) => name.replace(/#\d+$/, '');
  const bendFaces = sheet.bends.flatMap(bend => [baseName(bend.inner), baseName(bend.outer)]);
  const fixed = baseName(sheet.fixedFace);
  const names = new Set([fixed, ...bendFaces]);
  if (names.size !== bendFaces.length + 1) return false;
  const faces = new Map<string, BrepFace>();
  for (const face of brep.faces) {
    if (!face.name) continue;
    const name = baseName(face.name);
    if (!names.has(name)) continue;
    if (faces.has(name) || face.surface.kind === 'facets') return false;
    faces.set(name, face);
  }
  const fixedFace = faces.get(fixed);
  return fixedFace !== undefined && faceGeometry(fixedFace).kind === 'plane' && bendFaces.every(name => {
    const face = faces.get(name);
    return face !== undefined && faceGeometry(face).kind === 'cylinder';
  });
}

/** Preserve sheet metadata after an admitted whole-body isometry. */
function carryRigidSheet(result: Result, brepOf: TransformHelpers['brepOf'], at: string): Result {
  if (result.kind !== 'solid' || result.parts.length !== 1) return result;
  const [part] = result.parts, move = part.moved, sheet = move?.from.sheet;
  if (!move || !sheet) return result;
  const { from, m, o } = move;
  const sourceBrep = from.brep ?? brepOf({ solid: from.solid }, at);
  if (!hasSheetFaces(sourceBrep, sheet) || !hasSheetFaces(brepOf(part, at), sheet)) return result;
  // An identity linear map preserves the source components, including signed zero.
  const orient = m.every((entry, index) => entry === identity[index])
    ? (point: Point): Point => [...point]
    : ([x, y, z]: Point): Point => [
      m[0] * x + m[1] * y + m[2] * z,
      m[3] * x + m[4] * y + m[5] * z,
      m[6] * x + m[7] * y + m[8] * z,
    ];
  const bends = sheet.bends.map(bend => {
    const carried = { ...bend, axis: { origin: add(orient(bend.axis.origin), o), direction: orient(bend.axis.direction) } };
    // Authored editing ownership is not a transformed-body editing contract.
    delete carried.authoredFlange;
    return carried;
  });
  const movePt = (p: readonly [number, number, number]): Point => add(orient([p[0], p[1], p[2]]), o);
  const detSign = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]) < 0;
  const curvedBends = sheet.curvedBends?.map(cb => ({
    ...cb,
    center: movePt(cb.center),
    axis: orient([cb.axis[0], cb.axis[1], cb.axis[2]]),
    spanStart: movePt(cb.spanStart),
    spanEnd: movePt(cb.spanEnd),
    sweepRad: detSign ? -cb.sweepRad : cb.sweepRad,
  }));
  const mapSegs = (segs: NonNullable<SheetReport['forms']>[number]['centerline3D']) =>
    segs.map(s => s.kind === 'line'
      ? { kind: 'line' as const, from: movePt(s.from), to: movePt(s.to) }
      : { kind: 'arc' as const, from: movePt(s.from), to: movePt(s.to), center: movePt(s.center), normal: orient([s.normal[0], s.normal[1], s.normal[2]]), radius: s.radius, ccw: detSign ? !s.ccw : s.ccw });
  const forms = sheet.forms?.map(fm => ({
    ...fm,
    centerline3D: mapSegs(fm.centerline3D),
    footprint3D: fm.footprint3D.map(mapSegs),
    ...(fm.lanceCuts3D ? { lanceCuts3D: fm.lanceCuts3D.map(mapSegs) } : {}),
  }));
  return {
    kind: 'solid',
    parts: [{
      ...part,
      sheet: {
        ...sheet,
        bends,
        ...(curvedBends ? { curvedBends } : {}),
        ...(forms ? { forms } : {}),
        ...(sheet.perforations ? { perforations: sheet.perforations } : {}),
      },
    }],
  };
}

/** Resolve the same inputs now and return the same deferred operation closure. */
export function transformOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: TransformHelpers): () => Result {
  const { dim, xyz, integer, axisOf, solids, fail, at } = t;
  const { boolean, affine, rotation, moveAll, brepOf, unionAll, rotate, CadPartLimits } = k;
  switch (f.kind) {
    case 'translate': {
      const target = solids(f.target, 'target'), o = xyz(f.offset as CadPartPoint3, 'offset');
      return () => carryRigidSheet(moveAll(target, identity, o, true), brepOf, at);
    }
    case 'rotate': {
      const target = solids(f.target, 'target');
      const axisVec = f.axisVector !== undefined ? xyz(f.axisVector as CadPartPoint3, 'axisVector') : null;
      if (axisVec !== null && !(Math.hypot(axisVec[0], axisVec[1], axisVec[2]) > 1e-12)) {
        fail('INPUT', 'axisVector must be a non-zero 3D vector');
      }
      const axis = axisVec === null ? axisOf(f.axis) : null;
      const deg = isRecord(f.angle) ? dim(f.angle as CadPartDim, 'angle') : f.angle as number;
      const pivot = f.pivot === undefined ? [0, 0, 0] as Point : xyz(f.pivot as CadPartPoint3, 'pivot');
      if (typeof deg !== 'number' || !Number.isFinite(deg) || Math.abs(deg) > 3600) fail('INPUT', 'angle must be a finite number of degrees');
      return () => {
        const { m, o } = axisVec !== null ? rotationAboutVector(axisVec, deg, pivot) : rotation(axis!, deg, pivot);
        return carryRigidSheet(moveAll(target, m, o), brepOf, at);
      };
    }
    case 'mirror': {
      const target = solids(f.target, 'target'), plane = f.plane;
      if (f.result !== undefined && f.result !== 'combined' && f.result !== 'separate' && f.result !== 'reflected') {
        fail('INPUT', 'mirror result must be "combined", "separate", or "reflected"');
      }
      const buildHouseholder = (p0: Point, nRaw: Point) => {
        const nLen = Math.hypot(nRaw[0], nRaw[1], nRaw[2]);
        if (!(nLen > 1e-12)) fail('INPUT', 'mirror plane normal must be non-zero');
        const nx = nRaw[0] / nLen, ny = nRaw[1] / nLen, nz = nRaw[2] / nLen;
        const d2 = 2 * (p0[0] * nx + p0[1] * ny + p0[2] * nz);
        const m: BrepAffine['matrix'] = [
          1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * nz,
          -2 * ny * nx, 1 - 2 * ny * ny, -2 * ny * nz,
          -2 * nz * nx, -2 * nz * ny, 1 - 2 * nz * nz,
        ];
        const o: Point = [d2 * nx, d2 * ny, d2 * nz];
        return { p0, nx, ny, nz, m, o };
      };
      let staticReflection: ReturnType<typeof buildHouseholder> | null = null;
      let dynamicFaceName: string | null = null;
      if (f.planeRef !== undefined) {
        if (typeof f.planeRef !== 'string' || !f.planeRef) fail('INPUT', 'planeRef must be a construction plane feature id');
        const owner = t.ref(f.planeRef, 'planeRef');
        if (owner.part !== null || owner.result.kind !== 'plane') {
          fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
        }
        const pf = (owner.result as Extract<Result, { kind: 'plane' }>).frame;
        staticReflection = buildHouseholder(pf.o, [pf.m[2], pf.m[5], pf.m[8]]);
      } else if (f.planeFace !== undefined) {
        if (typeof f.planeFace !== 'string' || !f.planeFace) fail('INPUT', 'planeFace must be a planar face name');
        dynamicFaceName = f.planeFace;
      } else if (plane === 'xy' || plane === 'xz' || plane === 'yz') {
        const nRaw: Point = plane === 'xy' ? [0, 0, 1] : plane === 'xz' ? [0, 1, 0] : [1, 0, 0];
        staticReflection = buildHouseholder([0, 0, 0], nRaw);
      } else if (isRecord(plane) && Array.isArray(plane.origin) && Array.isArray(plane.normal)) {
        const p0 = xyz(plane.origin as CadPartPoint3, 'plane.origin');
        const nRaw = xyz(plane.normal as CadPartPoint3, 'plane.normal');
        staticReflection = buildHouseholder(p0, nRaw);
      } else {
        return fail('INPUT', 'plane must be xy, xz, yz, { origin, normal }, planeFace, or planeRef');
      }
      const resolveReflection = () => {
        if (staticReflection) return staticReflection;
        if (!target.length) return buildHouseholder([0, 0, 0], [1, 0, 0]);
        const srcBrep = brepOf(target[0], `${at}_src`);
        const exact = srcBrep.faces.filter(x => x.name === dynamicFaceName);
        const matched = exact.length ? exact : srcBrep.faces.filter(x => (x.name ?? '').split('#')[0] === dynamicFaceName);
        if (!matched.length) return fail('REFERENCE', `no face ${dynamicFaceName} on the mirror target`);
        const g = holeFaceGeometry(matched[0]);
        if (g.kind !== 'plane') return fail('SELECTION', `${dynamicFaceName} is not a planar face`);
        return buildHouseholder(g.o, g.n);
      };
      const reflectedOnly = f.keep === false || f.result === 'reflected';
      if (reflectedOnly) {
        return () => {
          const { m, o } = resolveReflection();
          return carryRigidSheet(moveAll(target, m, o), brepOf, at);
        };
      }
      if (!f.keep && f.result === undefined) {
        return () => {
          const { m, o } = resolveReflection();
          return moveAll(target, m, o);
        };
      }
      if (f.result === 'separate') {
        return () => {
          const { m, o } = resolveReflection();
          return many(target.flatMap(p => {
            const [suffix] = copySuffixes(p.solid, p.solid, at, ['m']);
            const mirrored = affine(p.solid, m, o, n => n + suffix);
            return [p.solid, mirrored];
          }));
        };
      }
      return () => {
        const { p0, nx, ny, nz, m, o } = resolveReflection();
        return many(target.flatMap(p => {
          const [suffix] = copySuffixes(p.solid, p.solid, at, ['m']);
          const mirrored = affine(p.solid, m, o, n => n + suffix);
          const merged = boolean(p.solid, mirrored, 'union', at);
          const mergedBrep = brepOf({ solid: merged }, at);
          const rep = checkBrep(mergedBrep, { strict: true });
          if (!rep.valid) {
            const fatal = rep.issues.find(issue => /self-touches|loops cross|sliver/i.test(issue));
            if (fatal) fail('GEOMETRY', `mirror produced a non-manifold solid: ${fatal}`);
          }
          if (mergedBrep.bodies.length > 1) {
            const onPlane = (pt: Point): boolean =>
              Math.abs((pt[0] - p0[0]) * nx + (pt[1] - p0[1]) * ny + (pt[2] - p0[2]) * nz) <= 1e-4;
          let tangentTouch = false;
          for (let vi = 0; vi < mergedBrep.vertices.length && !tangentTouch; vi++) {
            if (onPlane(mergedBrep.vertices[vi].point)) tangentTouch = true;
          }
          if (!tangentTouch) {
            for (let ei = 0; ei < mergedBrep.edges.length && !tangentTouch; ei++) {
              const e = mergedBrep.edges[ei];
              const [t0, t1] = curveDomain(e.curve);
              for (let k = 1; k < 8; k++) {
                if (onPlane(evaluateCurve(e.curve, t0 + ((t1 - t0) * k) / 8))) {
                  tangentTouch = true;
                  break;
                }
              }
            }
          }
            if (tangentTouch) return [p.solid, mirrored];
          }
          return [merged];
        }));
      };
    }
    case 'scale': {
      const target = solids(f.target, 'target');
      const resolveFactor = (val: unknown, label: string): number => {
        const resolved = isRecord(val) ? dim(val as CadPartDim, label, true) : val as number;
        if (typeof resolved !== 'number' || !(resolved > 0 && resolved <= 1000 && Number.isFinite(resolved))) {
          fail('INPUT', `${label} must be a positive number at most 1000`);
        }
        return resolved;
      };
      const k = resolveFactor(f.factor, 'factor');
      const pivot = f.pivot === undefined ? [0, 0, 0] as Point : xyz(f.pivot as CadPartPoint3, 'pivot');
      const kx = f.scaleX === undefined ? k : resolveFactor(f.scaleX, 'scaleX');
      const ky = f.scaleY === undefined ? k : resolveFactor(f.scaleY, 'scaleY');
      const kz = f.scaleZ === undefined ? k : resolveFactor(f.scaleZ, 'scaleZ');
      return () => {
        const result = moveAll(target, [kx, 0, 0, 0, ky, 0, 0, 0, kz], [pivot[0] * (1 - kx), pivot[1] * (1 - ky), pivot[2] * (1 - kz)]);
        const reject = (why: string): never => fail('GEOMETRY', `Scale cannot preserve valid geometry for this body. Increase Factor and try again; the usable factor depends on the body and pivot. ${why}`);
        if (result.kind !== 'solid' || !result.parts.length) return reject('No output body.');
        for (const part of result.parts) {
          let brep: Brep;
          // Admission must not cache under the feature id: output pieces own distinct ids.
          try { brep = brepOf({ solid: part.solid }, at); }
          catch (error) {
            if (error instanceof BrepError || (error instanceof TypeError && /reading ['"]cap['"]/.test(error.message))) return reject('The scaled topology could not be constructed.');
            throw error;
          }
          if (!brep.bodies.length || !brep.faces.length || !brep.vertices.length) return reject('The scaled topology is empty.');
          const finite = (point: readonly number[]) => point.every(Number.isFinite);
          if (brep.vertices.some(v => !finite(v.point)) || brep.edges.some(e => e.curve.controlPoints.some(p => !finite(p)))
            || brep.faces.some(f => f.surface.kind === 'facets' ? !Array.from(f.surface.positions).every(Number.isFinite) : f.surface.controlPoints.some(row => row.some(p => !finite(p))))) return reject('The scaled coordinates are not finite.');
          const report = checkBrep(brep);
          if (!report.valid) return reject(report.issues[0] ?? 'The scaled topology is invalid.');
          const sliver = planarScaleSliver(brep); if (sliver) return reject(sliver);
        }
        return result;
      };
    }
    case 'linear-pattern': {
      // (A pattern of an empty result — an intersection that met nothing — is empty, as the Booleans take it: D190.)
      const target = solids(f.target, 'target', true);
      let unitDir: Point;
      if (f.direction !== undefined) {
        const rawDir = xyz(f.direction as CadPartPoint3, 'direction');
        const dirLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
        if (!(dirLen > 1e-12)) fail('INPUT', 'direction must be a non-zero 3D vector');
        unitDir = [rawDir[0] / dirLen, rawDir[1] / dirLen, rawDir[2] / dirLen];
      } else {
        const axis = axisOf(f.axis);
        const dir: Point = [0, 0, 0];
        dir['xyz'.indexOf(axis)] = 1;
        unitDir = dir;
      }
      const spacing = dim(f.spacing as CadPartDim, 'spacing'), count = integer(f.count, 'count', 1, CadPartLimits.copies);
      if (spacing === 0) fail('PARAMETER', 'spacing must not be zero');
      if (f.result !== undefined && f.result !== 'one' && f.result !== 'separate') fail('INPUT', 'result must be "one" or "separate"');
      return () => {
        const all = target.map(p => p.solid);
        const suffixes = all.length ? copySuffixes(all, all, at, Array.from({ length: count - 1 }, (_, i) => String(i + 1))) : [];
        const out = target.flatMap(p =>
          Array.from({ length: count }, (_, k) => {
            if (!k) return p.solid;
            const o: Point = [unitDir[0] * spacing * k, unitDir[1] * spacing * k, unitDir[2] * spacing * k];
            return affine(p.solid, identity, o, n => `${n}${suffixes[k - 1]}`);
          }),
        );
        return many(f.result === 'separate' || !out.length ? out : [unionAll(out, at)]);
      };
    }
    case 'linear-feature-pattern': {
      const { seed, resolveSteps, prior, priorCircular } = t.cutSource(f.target, f.source, 'linear'), axis = axisOf(f.axis), spacing = dim(f.spacing as CadPartDim, 'spacing'), count = integer(f.count, 'count', 1, CadPartLimits.copies);
      if (spacing === 0) fail('PARAMETER', 'spacing must not be zero');
      // One member in the unused direction reuses the exact same native interior/disjointness proof.
      if (prior) certifyPriorRectangularCut(prior, 'xyz'.indexOf(axis), spacing, count, axis === 'x' ? 1 : 0, 0, 1, fail, 'linear');
      if (priorCircular) certifyPriorCircularCut(priorCircular, 'xyz'.indexOf(axis), spacing, count, fail);
      return () => applyFeaturePatternSteps(
        seed,
        resolveSteps(at),
        Array.from({ length: count - 1 }, (_, i) => {
          const offset: Point = [0, 0, 0];
          offset['xyz'.indexOf(axis)] = spacing * (i + 1);
          return { offset, rawSuffix: String(i + 1) };
        }),
        count > 1,
        at,
        k,
      );
    }
    case 'rectangular-feature-pattern': {
      const axis = axisOf(f.axis), axis2 = axisOf(f.axis2);
      if (axis === axis2) fail('INPUT', 'rectangular feature pattern axes must be distinct');
      const spacing = dim(f.spacing as CadPartDim, 'spacing'), spacing2 = dim(f.spacing2 as CadPartDim, 'spacing2');
      if (spacing === 0 || spacing2 === 0) fail('PARAMETER', 'rectangular feature pattern spacing must not be zero');
      const count = integer(f.count, 'count', 1, CadPartLimits.copies), count2 = integer(f.count2, 'count2', 1, CadPartLimits.copies);
      const cells = count * count2;
      if (!Number.isSafeInteger(cells) || cells > CadPartLimits.copies) fail('INPUT', `rectangular feature pattern must have at most ${CadPartLimits.copies} cells`);
      const { seed, resolveSteps, prior, priorCircular } = t.cutSource(f.target, f.source), first = 'xyz'.indexOf(axis), second = 'xyz'.indexOf(axis2);
      if (prior) certifyPriorRectangularCut(prior, first, spacing, count, second, spacing2, count2, fail);
      if (priorCircular) certifyPriorCircularGrid(priorCircular, first, spacing, count, second, spacing2, count2, fail);
      return () => {
        const copies: { offset: Point; rawSuffix: string }[] = [];
        for (let j = 0; j < count2; j++) {
          for (let i = 0; i < count; i++) {
            if (i === 0 && j === 0) continue;
            const offset: Point = [0, 0, 0];
            offset[first] = spacing * i;
            offset[second] = spacing2 * j;
            copies.push({ offset, rawSuffix: `${i},${j}` });
          }
        }
        return applyFeaturePatternSteps(seed, resolveSteps(at), copies, cells > 1, at, k);
      };
    }
    case 'fill-feature-pattern': {
      const spacing = dim(f.spacing as CadPartDim, 'spacing'), spacing2 = dim(f.spacing2 as CadPartDim, 'spacing2');
      if (spacing === 0 || spacing2 === 0) fail('PARAMETER', 'fill feature pattern spacing must not be zero');
      const margin = f.margin === undefined ? 0 : dim(f.margin as CadPartDim, 'margin');
      if (margin < 0 || margin > CadPartLimits.length) fail('PARAMETER', 'fill feature pattern margin must be between 0 and 10000 mm');
      const count = integer(f.count, 'count', 1, CadPartLimits.copies), count2 = integer(f.count2, 'count2', 1, CadPartLimits.copies);
      if (count * count2 > CadPartLimits.copies) fail('INPUT', `fill feature pattern must have at most ${CadPartLimits.copies} candidate cells`);
      const snapshot = fillCutSnapshot(f.region, f.anchor, fail);
      const placements = fillCutPlacements(snapshot.region, snapshot.anchor, spacing, count, spacing2, count2, margin);
      const { seed, resolveSteps, prior, priorCircular } = t.cutSource(f.target, f.source, 'fill');
      if (prior) certifyPriorCutPlacements(prior, placements.map(placement => placement.offset), fail);
      if (priorCircular) certifyPriorCircularPlacements(priorCircular, placements.map(placement => placement.offset), fail, 'fill');
      return () => applyFeaturePatternSteps(
        seed,
        resolveSteps(at),
        placements.map(placement => ({ offset: placement.offset, rawSuffix: placement.suffix.replace(/^@/, '') })),
        count * count2 > 1,
        at,
        k,
      );
    }
    case 'curve-feature-pattern': {
      const spacing = dim(f.spacing as CadPartDim, 'spacing', true), count = integer(f.count, 'count', 1, CadPartLimits.copies);
      const source = f.source;
      const priorPlan = source === undefined ? undefined : priorCurveCutPlan(f.path, spacing, count, CadPartLimits.length, fail);
      const offsets = priorPlan ? priorPlan.offsets : curveCutOffsets(f.path, spacing, count, CadPartLimits.length, fail);
      const { seed, resolveSteps, prior, priorCircular } = t.cutSource(f.target, source, 'path');
      if (prior) certifyPriorCutPlacements(prior, offsets.slice(1), fail, 'path');
      if (priorCircular) {
        if (!priorPlan) fail('CAPABILITY', 'path feature pattern source with an original circular cut needs an admitted XY path');
        certifyPriorCircularPlacements(priorCircular, offsets.slice(1), fail, 'path');
      }
      return () => applyFeaturePatternSteps(
        seed,
        resolveSteps(at),
        Array.from({ length: count - 1 }, (_, i) => ({ offset: offsets[i + 1], rawSuffix: String(i + 1) })),
        count > 1,
        at,
        k,
      );
    }
    case 'curve-body-pattern': {
      const target = solids(f.target, 'target', true);
      const spacingMode = f.spacingMode as CurveBodyPatternSpacingMode;
      const orientation = f.orientation as CurveBodyPatternOrientation;
      const anchor = (f.anchor ?? 'center') as CurveBodyPatternAnchor;
      const resultMode = f.result === 'separate' ? 'separate' : 'one';
      const count = f.count === undefined ? undefined : integer(f.count, 'count', 1, CadPartLimits.copies);
      const spacing = f.spacing === undefined ? undefined : dim(f.spacing as CadPartDim, 'spacing', true);
      const startOffset = f.startOffset === undefined ? 0 : dim(f.startOffset as CadPartDim, 'startOffset');
      const endOffset = f.endOffset === undefined ? 0 : dim(f.endOffset as CadPartDim, 'endOffset');
      const ratios = f.ratios === undefined ? undefined : Array.isArray(f.ratios) ? f.ratios as readonly number[] : fail('INPUT', 'ratios must be an array of numbers in [0, 1]');
      const bankDeg = f.bank === undefined ? 0 : typeof f.bank === 'number' ? f.bank : fail('INPUT', 'bank must be a finite number of degrees');
      const referenceNormal = f.referenceNormal === undefined ? undefined : xyz(f.referenceNormal as CadPartPoint3, 'referenceNormal');

      // Read optional guide B-rep via t.ref without consuming the guide body.
      let guidePart: Part | undefined;
      let edgeRef: CurveBodyPatternEdgeRef | undefined;
      if (f.edgeRef !== undefined) {
        const rawRef = f.edgeRef as Record<string, unknown>;
        if (!rawRef || typeof rawRef !== 'object' || typeof rawRef.target !== 'string' || !Array.isArray(rawRef.edges) || !rawRef.edges.every(e => typeof e === 'string')) {
          fail('INPUT', 'edgeRef must specify target and edges');
        }
        edgeRef = {
          target: rawRef.target as string,
          edges: rawRef.edges as readonly string[],
          ...(typeof rawRef.face === 'string' ? { face: rawRef.face } : {}),
        };
        const resolved = t.ref(edgeRef.target, 'edgeRef.target');
        if (resolved.result.kind !== 'solid') return fail('REFERENCE', `edgeRef.target: ${resolved.id} is not a solid`);
        const guideResult = resolved.result;
        const guideParts = resolved.part === null ? guideResult.parts : [guideResult.parts[resolved.part]];
        if (!guideParts.length) return fail('SELECTION', `edgeRef.target: ${edgeRef.target} is empty`);
        guidePart = guideParts[0];
      }
      const curves: readonly RawNurbsPath[] | undefined = f.path === undefined
        ? undefined
        : Array.isArray(f.path) ? f.path as readonly RawNurbsPath[] : [f.path as RawNurbsPath];

      return () => {
        const guideBrep = guidePart && edgeRef ? brepOf(guidePart, `${at}_guide`) : undefined;
        const allOut: Solid[] = [];
        for (const p of target) {
          const seedBrep = brepOf(p, `${at}_seed`);
          const seedCenter = brepBoundingCenter(seedBrep);
          const plan = planCurveBodyPattern({
            ...(curves ? { curves } : {}),
            ...(guideBrep && edgeRef ? { brepEdge: { brep: guideBrep, edges: edgeRef.edges, face: edgeRef.face } } : {}),
            spacingMode,
            count,
            spacing,
            ratios,
            startOffset,
            endOffset,
            orientation,
            bankDeg,
            referenceNormal,
            anchor,
            seedCenter,
            maxCopies: CadPartLimits.copies,
            lengthLimit: CadPartLimits.length,
          }, fail);
          const suffixes = copySuffixes(p.solid, p.solid, at, Array.from({ length: Math.max(0, plan.stations.length - 1) }, (_, i) => String(i + 1)));
          const copies = plan.stations.map((st, idx) =>
            affine(p.solid, st.matrix, st.offset, idx === 0 ? undefined : n => `${n}${suffixes[idx - 1]}`),
          );
          if (resultMode === 'separate') allOut.push(...copies);
          else allOut.push(unionAll(copies, at));
        }
        return many(allOut);
      };
    }
    case 'circular-feature-pattern': {
      const { seed, resolveSteps } = t.cutSource(f.target, f.source, 'circular');
      const count = integer(f.count, 'count', 1, CadPartLimits.copies);
      const span = f.span === undefined ? 360 : dim(f.span as CadPartDim, 'span', true);
      if (!(span > 0 && span <= 360)) fail('PARAMETER', 'circular feature pattern span must be in (0, 360] degrees');
      const isFull = f.full !== undefined ? Boolean(f.full) : span >= 360;
      const pivot: Point = f.pivot === undefined ? [0, 0, 0] : xyz(f.pivot as CadPartPoint3, 'pivot');
      let axisDir: Point;
      if (f.axisVector !== undefined) {
        const raw = xyz(f.axisVector as CadPartPoint3, 'axisVector');
        const len = Math.hypot(raw[0], raw[1], raw[2]);
        if (!(len > 1e-9)) fail('INPUT', 'circular feature pattern axisVector must have nonzero length');
        axisDir = [raw[0] / len, raw[1] / len, raw[2] / len];
      } else {
        const axis = axisOf(f.axis);
        axisDir = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      }
      return () => {
        const copies = Array.from({ length: Math.max(0, count - 1) }, (_, idx) => {
          const i = idx + 1;
          const angleDeg = isFull ? (360 * i) / count : (span * i) / (count - 1);
          const { m, o } = axisAngleRotation(axisDir, angleDeg, pivot);
          return { matrix: m, offset: o, rawSuffix: String(i) };
        });
        return applyFeaturePatternSteps(seed, resolveSteps(at), copies, count > 1, at, k);
      };
    }
    case 'circular-pattern': {
      const target = solids(f.target, 'target', true);
      const axisVec = f.axisVector !== undefined ? xyz(f.axisVector as CadPartPoint3, 'axisVector') : null;
      if (axisVec !== null && !(Math.hypot(axisVec[0], axisVec[1], axisVec[2]) > 1e-12)) {
        fail('INPUT', 'axisVector must be a non-zero 3D vector');
      }
      const axis = axisVec === null ? axisOf(f.axis) : null;
      const deg = f.angle as number, count = integer(f.count, 'count', 1, CadPartLimits.copies);
      const pivot = f.pivot === undefined ? [0, 0, 0] as Point : xyz(f.pivot as CadPartPoint3, 'pivot');
      if (typeof deg !== 'number' || !Number.isFinite(deg) || deg === 0 || Math.abs(deg) > 360) fail('INPUT', 'angle must be a nonzero step of at most 360°');
      if (f.result !== undefined && f.result !== 'one' && f.result !== 'separate') fail('INPUT', 'result must be "one" or "separate"');
      return () => {
        const rotateCopy = (solid: Solid, stepDeg: number, rename: (n: string) => string): Solid => {
          if (axisVec !== null) {
            const { m, o } = rotationAboutVector(axisVec, stepDeg, pivot);
            return affine(solid, m, o, rename);
          }
          return rotate(solid, axis!, stepDeg, pivot, rename);
        };
        if (f.result === 'separate') {
          const all = target.map(p => p.solid);
          const suffixes = all.length ? copySuffixes(all, all, at, Array.from({ length: count - 1 }, (_, i) => String(i + 1))) : [];
          return many(target.flatMap(p =>
            Array.from({ length: count }, (_, k) => k ? rotateCopy(p.solid, deg * k, n => `${n}${suffixes[k - 1]}`) : p.solid),
          ));
        }
        return many(target.map(p => {
          const suffixes = copySuffixes(p.solid, p.solid, at, Array.from({ length: count - 1 }, (_, i) => String(i + 1)));
          return unionAll(Array.from({ length: count }, (_, k) => k ? rotateCopy(p.solid, deg * k, n => `${n}${suffixes[k - 1]}`) : p.solid), at);
        }));
      };
    }
    default: return fail('INPUT', `unknown transform or pattern kind ${f.kind}`);
  }
}

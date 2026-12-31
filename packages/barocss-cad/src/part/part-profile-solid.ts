// Sketch-driven solid operation cases, moved unchanged from part-model.ts. Shared geometry/state stays with its owner.
import { BrepError, type Brep, checkBrepStrict } from '../brep/brep-core.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { bindAuthoredPrismaticCircle } from '../brep/authored-circle-nominal.js';
import { prismaticFromProfile, brepFromPrismatic } from '../features/prismatic-solid.js';
import { draftAnnularWallsIfAdmitted } from '../features/bored-cap-offset.js';
import { draftedExtrusion } from '../features/drafted-extrusion.js';
import { revolveProfile, revolveMassProperties } from '../features/revolve.js';
import {
  isThinExtrudeError,
  thinExtrude,
  type ThinChainSegmentInput,
  type ThinEndCap,
  type ThinExtrudeBooleanOp,
  type ThinExtrudeExtent,
  type ThinExtrudeToObjectTarget,
  type ThinWallSide,
} from '../features/thin-extrude.js';
import { extractPlanarSupport } from '../features/construction-planes.js';
import {
  resolveRevolveTerminationAngles,
  solveExtrudeWithTermination,
  type ExtrudeToSpec,
  type RevolveBoundarySpec,
} from '../features/termination-helpers.js';
import { validateCurve, makeCurve } from '../core/math.js';
import { transformBrep } from '../brep/brep-transform.js';
import { loftSolid, type LoftInput, type LoftSectionFrame, type LoftSectionInput } from '../features/loft.js';
import { productionLoftSolid } from '../features/production-loft-sweep.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { loftGuidesFromFeature, skinLoftSolid } from '../features/skin-loft-solid.js';
import { sketchToWorldCurves } from '../features/surface-extrude.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Curve } from '../types.js';
import type {
  CadPartDim, CadPartFeature, CadPartPoint2, CadPartSketchPlane, Frame, Part, Result, Solid, SweepStep,
} from './part-types.js';
import type { Tools } from './part-model.js';
import { resolvePlaneOrPointBoundary } from './part-model-geometry-utils.js';
import { boolean as partBoolean, brepOf, volumeOfSolid } from './part-runtime.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

import { profileLine2 } from '../core/vec3.js';

// Private structural dependency contract; the evaluator passes one module-level frozen bag.
interface ProfileSolidHelpers {
  readonly isRecord: (value: unknown) => value is Record<string, unknown>;
  readonly CadPartLimits: { readonly copies: number; readonly edges?: number };
  readonly placed: (frame: Frame | undefined, compute: () => Result) => () => Result;
  readonly sweepBrep: (profile: readonly ProfileSegmentInput[], steps: readonly SweepStep[], at: string, fail: Tools['fail'], through?: XY, sideTags?: readonly string[], holes?: readonly (readonly ProfileSegmentInput[])[], holeTags?: readonly (readonly string[])[]) => { brep: Brep; mass: (density: number) => MassProperties };
  readonly guideInFrame: (guide: Record<string, unknown>, frame: Frame | undefined) => Record<string, unknown>;
  readonly frameOf: (plane: CadPartSketchPlane, xyz: Tools['xyz'], fail: Tools['fail']) => Frame;
  readonly empty: (solid: Solid) => boolean;
}
const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });

function assertClosedSketch(sketch: Extract<Result, { kind: 'sketch' }>, featureName: string, fail: Tools['fail']): void {
  if (sketch.open || sketch.openCurves?.length) {
    fail('INPUT', `${featureName} requires a closed sketch loop (use thin-extrude for open chains or splines)`);
  }
}

function thinExtrudeOperation(
  f: Record<string, unknown>,
  t: Tools,
  k: ProfileSolidHelpers,
  thinConfig?: Record<string, unknown>,
): () => Result {
  const { dim, xy, xyz, ref, solids, fail, at } = t;
  const { isRecord, frameOf, empty } = k;
  const cfg = thinConfig ?? f;

  const wallThickness = dim(cfg.wallThickness as CadPartDim, 'wallThickness', true);
  const rawSide = cfg.wallSide === undefined ? 'one-side' : cfg.wallSide;
  if (rawSide !== 'one-side' && rawSide !== 'other-side' && rawSide !== 'symmetric') {
    fail('INPUT', 'wallSide must be one-side, other-side, or symmetric');
  }
  const wallSide = rawSide as ThinWallSide;

  const rawEndCap = cfg.endCap === undefined ? 'miter' : cfg.endCap;
  if (rawEndCap !== 'miter' && rawEndCap !== 'round' && rawEndCap !== 'square') {
    fail('INPUT', 'endCap must be miter, round, or square');
  }
  const endCap = rawEndCap as ThinEndCap;

  const rawExtent = cfg.extent === undefined ? 'blind' : cfg.extent;
  if (rawExtent !== 'blind' && rawExtent !== 'symmetric' && rawExtent !== 'two-sided' && rawExtent !== 'to-object') {
    fail('INPUT', 'extent must be blind, symmetric, two-sided, or to-object');
  }
  const extent = rawExtent as ThinExtrudeExtent;

  const from = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
  const draft = f.draft === undefined ? 0 : (f.draft as unknown);
  if (typeof draft !== 'number' || !Number.isFinite(draft) || !(Math.abs(draft) < 89)) {
    fail('INPUT', 'draft must be a finite number of degrees below 89 in size');
  }
  const draft2Raw = cfg.draft2 === undefined ? draft : (cfg.draft2 as unknown);
  if (typeof draft2Raw !== 'number' || !Number.isFinite(draft2Raw) || !(Math.abs(draft2Raw) < 89)) {
    fail('INPUT', 'draft2 must be a finite number of degrees below 89 in size');
  }
  const draft2 = draft2Raw as number;

  let height: number | undefined;
  let height2: number | undefined;
  if (extent === 'two-sided') {
    height = f.height === undefined ? 0 : dim(f.height as CadPartDim, 'height');
    height2 = cfg.height2 === undefined ? 0 : dim(cfg.height2 as CadPartDim, 'height2');
    if (height < 0 || height2 < 0 || !(height + height2 > 0)) {
      fail('PARAMETER', 'two-sided thin-extrude requires non-negative height and height2 summing above 0');
    }
  } else if (extent !== 'to-object') {
    height = dim((cfg.height ?? f.height) as CadPartDim, 'height');
    if (height === 0) fail('PARAMETER', 'height must not be zero');
    if (extent === 'symmetric' && !(height > 0)) fail('PARAMETER', 'symmetric height must be positive');
  }

  let segments: readonly ThinChainSegmentInput[] | undefined;
  let curves: readonly Curve[] | undefined;
  let closed: boolean | undefined;
  let regions: readonly (readonly ProfileSegmentInput[])[] | undefined;
  let frame: Frame | undefined;

  const hasSketch = f.sketch !== undefined;
  const hasCurves = f.curves !== undefined;
  const hasPath = f.path !== undefined;
  if ((hasSketch ? 1 : 0) + (hasCurves ? 1 : 0) + (hasPath ? 1 : 0) !== 1) {
    fail('INPUT', 'thin-extrude requires exactly one of sketch, curves, or path');
  }

  if (hasSketch) {
    if (f.plane !== undefined || f.planeRef !== undefined) {
      fail('INPUT', 'thin-extrude with sketch cannot also specify plane or planeRef');
    }
    const sketchOwner = ref(f.sketch, 'sketch');
    if (sketchOwner.result.kind !== 'sketch') fail('REFERENCE', `${String(f.sketch)} is not a sketch`);
    const sk = sketchOwner.result as Extract<Result, { kind: 'sketch' }>;
    frame = sk.frame;
    if (sk.openCurves?.length) {
      curves = sk.openCurves;
      closed = !sk.open;
    } else if (sk.openChain?.length) {
      segments = sk.openChain;
      closed = false;
    } else {
      if (sk.holes?.length) {
        fail('CAPABILITY', 'thin-extrude operates on open chains or single/disjoint closed outer loops without holes');
      }
      segments = sk.outer;
      regions = sk.regions;
      closed = true;
    }
  } else {
    if (f.plane !== undefined && f.planeRef !== undefined) {
      fail('INPUT', 'thin-extrude cannot specify both plane and planeRef');
    }
    if (f.planeRef !== undefined) {
      const planeOwner = ref(f.planeRef, 'planeRef');
      if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') {
        fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
      }
      frame = (planeOwner.result as Extract<Result, { kind: 'plane' }>).frame;
    } else if (f.plane !== undefined) {
      frame = frameOf(f.plane as CadPartSketchPlane, xyz, fail);
    }

    if (hasCurves) {
      const list = Array.isArray(f.curves) ? f.curves : [f.curves];
      if (!list.length || list.length > 64) fail('INPUT', 'curves must list 1 to 64 NURBS curves');
      curves = (list as Record<string, unknown>[]).map((c, idx) => {
        if (!isRecord(c) || !Array.isArray(c.knots) || !Array.isArray(c.controlPoints) || !Array.isArray(c.weights) || typeof c.degree !== 'number') {
          fail('INPUT', `curves[${idx}] must be a NURBS curve { degree, knots, controlPoints, weights }`);
        }
        const curve: Curve = makeCurve(`${at}_c${idx}`, c.degree as number, [...(c.knots as number[])], (c.controlPoints as unknown[]).map(p => xyz(p as [CadPartDim, CadPartDim, CadPartDim], `curves[${idx}].controlPoints`)), [...(c.weights as number[])]);
        try { validateCurve(curve); } catch (cause) {
          fail('INPUT', `curves[${idx}]: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
        return curve;
      });
    } else {
      const rawPath = f.path;
      if (!Array.isArray(rawPath) || rawPath.length < 2 || rawPath.length > 1024) {
        return fail('INPUT', 'path must list 2 to 1024 [x, y] points');
      }
      const pts = (rawPath as unknown[]).map((p, idx) => xy(p as CadPartPoint2, `path[${idx}]`));
      segments = pts.slice(0, -1).map((start, idx) => (profileLine2(start, pts[idx + 1])));
      closed = false;
    }
  }

  // Optional non-consuming to-object target resolution.
  let toObjPart: Part | undefined;
  let toObjFaces: readonly string[] | undefined;
  let toObjPlane: { readonly point: [number, number, number]; readonly normal: [number, number, number] } | undefined;
  if (extent === 'to-object') {
    const rawTo = cfg.toObject;
    if (typeof rawTo === 'string') {
      const owner = ref(rawTo, 'toObject');
      if (owner.result.kind === 'plane') {
        const pf = (owner.result as Extract<Result, { kind: 'plane' }>).frame;
        toObjPlane = { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]] };
      } else if (owner.result.kind === 'solid') {
        const parts = owner.result.parts;
        const picked: readonly Part[] = owner.part === null ? parts : [parts[owner.part]];
        if (!picked.length || picked.every(p => empty(p.solid))) return fail('SELECTION', `toObject: ${rawTo} is empty`);
        toObjPart = picked[0];
      } else {
        return fail('REFERENCE', `toObject: ${rawTo} is not a solid or plane`);
      }
    } else if (isRecord(rawTo) && typeof rawTo.planeRef === 'string') {
      const owner = ref(rawTo.planeRef, 'toObject.planeRef');
      if (owner.part !== null || owner.result.kind !== 'plane') return fail('REFERENCE', `toObject.planeRef: ${rawTo.planeRef} is not a construction plane`);
      const pf = (owner.result as Extract<Result, { kind: 'plane' }>).frame;
      toObjPlane = { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]] };
    } else if (isRecord(rawTo) && rawTo.plane !== undefined) {
      const pf = frameOf(rawTo.plane as CadPartSketchPlane, xyz, fail);
      toObjPlane = { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]] };
    } else if (isRecord(rawTo) && typeof rawTo.target === 'string') {
      const owner = ref(rawTo.target, 'toObject.target');
      if (owner.result.kind !== 'solid') return fail('REFERENCE', `toObject.target: ${rawTo.target} is not a solid`);
      const parts = owner.result.parts;
      const picked: readonly Part[] = owner.part === null ? parts : [parts[owner.part]];
      if (!picked.length || picked.every(p => empty(p.solid))) return fail('SELECTION', `toObject.target: ${rawTo.target} is empty`);
      toObjPart = picked[0];
      if (rawTo.faces !== undefined) {
        if (!Array.isArray(rawTo.faces) || !rawTo.faces.every(name => typeof name === 'string')) {
          return fail('INPUT', 'toObject.faces must be an array of face names');
        }
        toObjFaces = rawTo.faces as string[];
      }
    } else {
      return fail('INPUT', 'to-object extent requires toObject feature id or { target, faces }');
    }
  }

  const rawOp = cfg.op === undefined ? 'new' : cfg.op;
  if (rawOp !== 'new' && rawOp !== 'join' && rawOp !== 'cut' && rawOp !== 'intersect') {
    fail('INPUT', 'op must be new, join, cut, or intersect');
  }
  const op = rawOp as ThinExtrudeBooleanOp;
  let boolTargets: Part[] | undefined;
  if (op !== 'new') {
    if (typeof cfg.target !== 'string') {
      fail('REFERENCE', `thin-extrude with op '${op}' requires target solid`);
    }
    boolTargets = solids(cfg.target, 'target');
  }

  return () => {
    let toObject: ThinExtrudeToObjectTarget | undefined;
    if (toObjPlane) {
      toObject = { plane: toObjPlane };
    } else if (toObjPart) {
      const tBrep = brepOf(toObjPart, `${at}_toObj`);
      if (toObjFaces?.length) {
        try {
          const sup = extractPlanarSupport(tBrep, toObjFaces);
          toObject = { plane: { point: sup.origin, normal: sup.normal } };
        } catch {
          toObject = { brep: tBrep, solid: toObjPart.solid };
        }
      } else {
        toObject = { brep: tBrep, solid: toObjPart.solid };
      }
    }

    let built: ReturnType<typeof thinExtrude>;
    try {
      built = thinExtrude({
        id: at,
        tag: at,
        ...(segments ? { segments } : {}),
        ...(curves ? { curves } : {}),
        ...(closed !== undefined ? { closed } : {}),
        ...(regions ? { regions } : {}),
        ...(frame ? { frame } : {}),
        wallThickness,
        wallSide,
        endCap,
        extent,
        ...(height !== undefined ? { height } : {}),
        ...(height2 !== undefined ? { height2 } : {}),
        from,
        draft: draft as number,
        draft2,
        ...(toObject ? { toObject } : {}),
      });
    } catch (cause) {
      if (isThinExtrudeError(cause)) {
        const msg = cause.message.replace(/^thin extrude: /, '');
        if (cause.refusal === 'OFFSET_FOLDS') fail('GEOMETRY', `[OFFSET_FOLDS] ${msg}`);
        const cat = cause.refusal === 'INPUT' ? 'INPUT'
          : cause.refusal === 'PARAMETER' ? 'PARAMETER'
          : cause.refusal === 'CAPABILITY' ? 'CAPABILITY'
          : cause.refusal === 'SELECTION' ? 'SELECTION'
          : 'GEOMETRY';
        fail(cat, msg);
      }
      throw cause;
    }

    if (!boolTargets) {
      return one(built.solid);
    }

    const boolKind = op === 'join' ? 'union' : op === 'cut' ? 'difference' : 'intersection';
    const outParts: Solid[] = [];
    for (const targetPart of boolTargets) {
      const combined = partBoolean(targetPart.solid, built.solid, boolKind, at);
      if (empty(combined)) {
        fail('SELECTION', `thin-extrude ${op} produced an empty solid`);
      }
      const cBrep = combined.kind === 'brep' ? combined.brep : brepOf({ solid: combined }, at);
      const report = checkBrepStrict(cBrep);
      if (!report.valid) {
        fail('GEOMETRY', `thin-extrude ${op} produced an invalid solid: ${report.issues[0]}`);
      }
      outParts.push(combined);
    }
    return { kind: 'solid', parts: outParts.map(solid => ({ solid })) };
  };
}

/** The existing sketch compiler owns loop validity; this gate binds the new path to one literal original recipe. */
function literalAnnularExtrudeSketch(reference: unknown, owner: ReturnType<Tools['ref']>): boolean {
  const source = owner.author;
  if (reference !== owner.id || owner.part !== null || source?.kind !== 'sketch' || source.profile !== 'circle' || source.plane !== undefined
    || source.regions?.length || source.holes?.length !== 1 || source.holes[0].length !== 1
    || typeof source.radius !== 'number' || !Number.isFinite(source.radius) || !(source.radius > 0)
    || !source.center.every(value => isFiniteNum(value))
    || owner.result.kind !== 'sketch' || !owner.result.authoredCircle || owner.result.frame || owner.result.regions?.length || owner.result.holes?.length !== 1) return false;
  const hole = source.holes[0][0];
  return hole.kind === 'arc' && hole.center.every((value, axis) => isFiniteNum(value) && value === source.center[axis])
    && hole.start.every(value => isFiniteNum(value));
}

/** Resolve the same inputs now and return the same deferred operation closure. */
export function profileSolidOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: ProfileSolidHelpers): () => Result {
  const { dim, xy, ref, solids, fail, at } = t;
  const { isRecord, CadPartLimits, placed, sweepBrep, guideInFrame, empty } = k;
  switch (f.kind) {
    case 'extrude': {
      if (f.thin !== undefined) {
        if (!isRecord(f.thin)) fail('INPUT', 'extrude.thin must be an object with wallThickness');
        return thinExtrudeOperation(f, t, k, f.thin);
      }
      const sketchOwner = ref(f.sketch, 'sketch'), sketch = sketchOwner.result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      assertClosedSketch(sketch as Extract<Result, { kind: 'sketch' }>, 'extrude', fail);
      const { outer, frame, regions, holes, tags, authoredCircle } = sketch as Extract<Result, { kind: 'sketch' }>;
      const from = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const draft = f.draft === undefined ? 0 : f.draft as unknown;
      if (typeof draft !== 'number' || !Number.isFinite(draft) || !(Math.abs(draft) < 89)) fail('INPUT', 'draft must be a number of degrees below 89 in size');
      const rawDir = f.direction;
      if (rawDir !== undefined && rawDir !== 1 && rawDir !== -1) {
        fail('INPUT', 'extrude.direction must be 1 or -1');
      }
      const direction = rawDir as (1 | -1 | undefined);

      const hasTermination = f.to !== undefined || f.fromObject !== undefined || (f.op !== undefined && f.op !== 'new') || f.target !== undefined;
      if (hasTermination) {
        const rawOp = f.op === undefined ? 'new' : f.op;
        if (rawOp !== 'new' && rawOp !== 'join' && rawOp !== 'cut' && rawOp !== 'intersect') {
          fail('INPUT', 'extrude.op must be new, join, cut, or intersect');
        }
        const op = rawOp as 'new' | 'join' | 'cut' | 'intersect';
        const hOpt = f.height === undefined ? undefined : dim(f.height as CadPartDim, 'height');
        if (f.to === undefined && (hOpt === undefined || Math.abs(hOpt) < 1e-6)) {
          fail('PARAMETER', 'height must be at least 1e-6 mm in magnitude when to is not specified');
        }
        const fromObject = f.fromObject === undefined ? undefined : resolvePlaneOrPointBoundary(f.fromObject, 'extrude.fromObject', t);
        let toSpec: ExtrudeToSpec | undefined;
        if (f.to === 'next') {
          toSpec = { kind: 'next' };
        } else if (f.to !== undefined) {
          const rawTo = f.to as unknown;
          if (isRecord(rawTo) && typeof rawTo.target === 'string') {
            const owner = ref(rawTo.target, 'extrude.to.target');
            if (owner.result.kind !== 'solid') return fail('REFERENCE', `extrude.to.target: ${rawTo.target} is not a solid`);
            const solidRes = owner.result as Extract<Result, { kind: 'solid' }>;
            const parts = owner.part === null ? solidRes.parts : [solidRes.parts[owner.part]];
            if (!parts.length || parts.every(p => empty(p.solid))) return fail('SELECTION', `extrude.to.target: ${rawTo.target} is empty`);
            let faces: readonly string[] | undefined;
            if (rawTo.faces !== undefined) {
              if (!Array.isArray(rawTo.faces) || !rawTo.faces.every((n: unknown) => typeof n === 'string')) {
                return fail('INPUT', 'extrude.to.faces must be an array of face names');
              }
              faces = rawTo.faces as string[];
            }
            toSpec = { kind: 'object', part: parts[0], ...(faces ? { faces } : {}) };
          } else {
            toSpec = resolvePlaneOrPointBoundary(rawTo, 'extrude.to', t);
          }
        }
        const explicitTargets = f.target !== undefined ? solids(f.target, 'target') : undefined;
        if (op !== 'new' && !explicitTargets && toSpec?.kind !== 'next') {
          fail('REFERENCE', `extrude with op '${op}' requires target solid (or to: "next")`);
        }
        // Register active solids as dependencies during input resolution so parametric reevaluate invalidates cleanly.
        const activeSolids = toSpec?.kind === 'next' && !explicitTargets ? t.activeSolids() : [];
        const consumeActive = (id: string, partIndex: number) => t.consumePart(id, partIndex);
        return () => {
          const parts = solveExtrudeWithTermination({
            at,
            outer,
            ...(regions ? { regions } : {}),
            ...(holes ? { holes } : {}),
            ...(tags ? { sideTags: tags } : {}),
            ...(frame ? { frame } : {}),
            draft: draft as number,
            from,
            ...(hOpt !== undefined ? { height: hOpt } : {}),
            ...(direction !== undefined ? { direction } : {}),
            ...(fromObject ? { fromObject } : {}),
            ...(toSpec ? { to: toSpec } : {}),
            op,
            ...(explicitTargets ? { targetParts: explicitTargets } : {}),
            activeSolids,
            consumeActive,
            ops: { boolean: partBoolean, brepOf, volumeOfSolid, empty },
            fail,
          });
          return { kind: 'solid', parts };
        };
      }

      const rawH = dim(f.height as CadPartDim, 'height');
      if (Math.abs(rawH) < 1e-6) fail('PARAMETER', 'height must be at least 1e-6 mm in magnitude');
      const h = direction !== undefined ? direction * Math.abs(rawH) : rawH;
      if (draft === 0) return placed(frame, () => {
        const solid = prismaticFromProfile({ outer, ...(regions ? { regions } : {}), ...(holes ? { holes } : {}),
          ...(tags ? { sideTags: tags } : {}), height: Math.abs(h), from: h > 0 ? from : from + h, tag: at });
        if (authoredCircle && !frame && !holes?.length && !regions?.length) bindAuthoredPrismaticCircle(solid, authoredCircle);
        return one({ kind: 'upright', solid });
      });
      if (h > 0 && typeof f.height === 'number' && (f.from === undefined || typeof f.from === 'number')
        && !frame && !regions?.length && holes?.length === 1 && literalAnnularExtrudeSketch(f.sketch, sketchOwner)) {
        if (!(Math.abs(draft as number) < 45)) fail('INPUT', 'Annular Extrude Draft must be below 45 degrees in size.', {
          diagnosticCode: 'DRAFT_ANNULAR_ANGLE_RANGE',
          ...(isFiniteNum(draft) ? { measured: draft } : {}),
          limit: 45,
          unit: 'deg',
          recoveryHint: 'Use an angle greater than −45° and less than 45°. Use 0° to keep straight walls.',
        });
        return () => {
          const solid = prismaticFromProfile({ outer, holes, ...(tags ? { sideTags: tags } : {}), height: h, from, tag: at });
          const original = brepFromPrismatic(solid, { id: at });
          const names = original.faces.flatMap(face => {
            const support = faceGeometry(face); return support.kind === 'cylinder' && face.name !== undefined ? [face.name] : [];
          });
          const brep = draftAnnularWallsIfAdmitted(original, names, (draft as number) * Math.PI / 180, 'z', from);
          if (!brep) return fail('CAPABILITY', 'Annular Extrude Draft needs one original upright coaxial circle and one complete circular hole.');
          return one({ kind: 'brep', brep });
        };
      }
      if (regions?.length) fail('CAPABILITY', 'a drafted extrude takes one loop (holes allowed, no separate regions) yet');
      // Built upwards from the sketch plane, then turned over for a downward extrude (the walls lean
      // away from the sketch plane either way).
      return placed(frame, () => {
        let brep: Brep;
        try {
          brep = draftedExtrusion({
            profile: outer,
            ...(holes?.length ? { holes } : {}),
            z0: 0,
            z1: Math.abs(h),
            draft: draft as number,
            tag: at,
            id: at,
            ...(tags ? { sideTags: tags.outer, ...(tags.holes?.length ? { holeTags: tags.holes } : {}) } : {}),
          });
        } catch (cause) {
          if (cause instanceof BrepError) fail(/not supported yet/.test(cause.message) ? 'CAPABILITY' : 'PARAMETER', cause.message.replace(/^B-rep: drafted extrusion: /, ''), kernelDiagnosticOf(cause));
          throw cause;
        }
        return one({ kind: 'brep', brep: transformBrep(brep!, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, h > 0 ? 1 : -1], offset: [0, 0, from] }) });
      });
    }
    case 'thin-extrude':
      return thinExtrudeOperation(f, t, k);
    case 'revolve': {
      const sketch = ref(f.sketch, 'sketch').result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      assertClosedSketch(sketch as Extract<Result, { kind: 'sketch' }>, 'revolve', fail);
      const sk = sketch as Extract<Result, { kind: 'sketch' }>;
      if (sk.regions?.length) fail('CAPABILITY', 'revolve takes one outer loop with optional holes (no regions)');
      const ax = f.axis as { origin?: CadPartPoint2; direction?: unknown } | undefined;
      // The axis lies in the sketch plane: along its X or Y, or any direction [dx, dy] there.
      const free = Array.isArray(ax?.direction) && ax!.direction.length === 2 && ax!.direction.every(v => isFiniteNum(v)) && Math.hypot(...(ax!.direction as number[])) > 1e-12;
      if (!isRecord(ax) || (ax.direction !== 'x' && ax.direction !== 'y' && !free)) fail('INPUT', 'axis must be { origin: [x, y], direction: "x" | "y" | [dx, dy] }');
      const origin = xy(ax!.origin, 'axis origin');
      const axisDir = (free ? ax!.direction : ax!.direction === 'x' ? [1, 0] : [0, 1]) as XY;
      const hasBound = f.to !== undefined || f.fromObject !== undefined;
      let deg = f.angle === undefined ? 360 : f.angle as number;
      let startDeg = f.startAngle === undefined ? 0 : f.startAngle as number;
      if (hasBound) {
        if (f.direction !== undefined && f.direction !== 1 && f.direction !== -1) {
          fail('INPUT', 'revolve.direction must be 1 or -1');
        }
        const fromObject: RevolveBoundarySpec | undefined = f.fromObject === undefined ? undefined : resolvePlaneOrPointBoundary(f.fromObject, 'revolve.fromObject', t);
        const to: RevolveBoundarySpec | undefined = f.to === undefined ? undefined : resolvePlaneOrPointBoundary(f.to, 'revolve.to', t);
        const resolved = resolveRevolveTerminationAngles({
          profile: sk.outer,
          axisOrigin: origin,
          axisDirection: axisDir,
          ...(sk.frame ? { frame: sk.frame } : {}),
          ...(fromObject ? { fromObject } : {}),
          ...(to ? { to } : {}),
          ...(f.angle !== undefined ? { explicitAngle: f.angle as number } : {}),
          ...(f.startAngle !== undefined ? { explicitStartAngle: f.startAngle as number } : {}),
          ...(f.direction !== undefined ? { direction: f.direction as 1 | -1 } : {}),
          fail,
        });
        deg = resolved.angle;
        startDeg = resolved.startAngle;
      } else {
        if (typeof deg !== 'number' || !(deg > 0 && deg <= 360)) fail('INPUT', 'angle must be in (0, 360]');
        if (deg < 1e-5) fail('PARAMETER', `revolve angle must be at least 1e-5 deg (got ${deg})`);
        if (typeof startDeg !== 'number' || !Number.isFinite(startDeg) || Math.abs(startDeg) >= 360) fail('INPUT', 'startAngle must be in (-360, 360)');
      }
      const rtags = sk.tags;
      const input = { id: at, profile: sk.outer, axis: { origin, direction: axisDir }, angle: deg, ...(startDeg !== 0 ? { startAngle: startDeg } : {}), ...(sk.holes?.length ? { holes: sk.holes } : {}), ...(rtags ? { sideTags: rtags.outer, holeTags: rtags.holes } : {}) };
      return placed(sk.frame, () => ({ kind: 'solid', parts: [{ solid: { kind: 'brep', brep: revolveProfile(input) }, mass: (density: number) => revolveMassProperties(input, density), revolved: input }] }));
    }
    case 'sweep': {
      const sketch = ref(f.sketch, 'sketch').result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      const s = sketch as Extract<Result, { kind: 'sketch' }>;
      assertClosedSketch(s, 'sweep', fail);
      if (s.regions?.length) fail('CAPABILITY', 'sweep takes a sketch of one loop (no regions) yet');
      const path = f.path as unknown;
      if (!Array.isArray(path) || !path.length || path.length > CadPartLimits.copies) fail('INPUT', `path must list 1 to ${CadPartLimits.copies} steps`);
      const steps = (path as unknown[]).map((st, i): { kind: 'straight'; length: number } | { kind: 'bend'; radius: number; angle: number; toward: 'x' | '-x' | 'y' | '-y' } => {
        if (!isRecord(st)) return fail('INPUT', `path[${i}] must be a step`);
        if (st.kind === 'straight') return { kind: 'straight', length: dim(st.length as CadPartDim, `path[${i}].length`, true) };
        if (st.kind === 'bend') {
          const a = st.angle, toward = st.toward;
          if (typeof a !== 'number' || !(a > 0 && a <= 180)) fail('INPUT', `path[${i}].angle must be in (0, 180]`);
          if (toward !== 'x' && toward !== '-x' && toward !== 'y' && toward !== '-y') fail('INPUT', `path[${i}].toward must be x, -x, y or -y`);
          return { kind: 'bend', radius: dim(st.radius as CadPartDim, `path[${i}].radius`, true), angle: a as number, toward: toward as 'x' | '-x' | 'y' | '-y' };
        }
        return fail('INPUT', `path[${i}].kind must be straight or bend`);
      });
      const { outer, holes, frame, tags } = s;
      return placed(frame, () => {
        const { brep, mass } = sweepBrep(outer, steps, at, fail, undefined, tags?.outer, holes, tags?.holes);
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass, swept: { profile: outer, ...(holes?.length ? { holes } : {}), steps, ...(tags ? { sideTags: tags.outer, ...(tags.holes ? { holeTags: tags.holes } : {}) } : {}) } }] };
      });
    }
    case 'loft': {
      const list = f.sections as unknown;
      if (!Array.isArray(list) || list.length < 2 || list.length > CadPartLimits.copies) fail('INPUT', `sections must list 2 to ${CadPartLimits.copies} sections`);
      const closedLoft = f.closed === true;
      if (f.closed !== undefined && typeof f.closed !== 'boolean') fail('INPUT', 'closed must be true or false');
      const parseEndCont = (v: unknown, key: 'startContinuity' | 'endContinuity'): 'free' | 'normal-to-profile' | undefined => {
        if (v === undefined) return undefined;
        if (v === 'free' || v === 'normal-to-profile') return v;
        return fail('INPUT', `${key} must be 'free' or 'normal-to-profile'`);
      };
      const startContinuity = parseEndCont(f.startContinuity, 'startContinuity');
      const endContinuity = parseEndCont(f.endContinuity, 'endContinuity');
      const hasContinuity = startContinuity !== undefined || endContinuity !== undefined;
      if (hasContinuity && (closedLoft || Object.hasOwn(f, 'guide') || Object.hasOwn(f, 'guides'))) {
        fail('CAPABILITY', 'loft: startContinuity/endContinuity cannot be combined with closed or guide curves');
      }
      const twoGuides = Object.hasOwn(f, 'guides');
      const multiGuides = twoGuides && Array.isArray(f.guides) && f.guides.length >= 3;
      const framedSections = (list as unknown[]).some(sec => isRecord(sec)
        && (sec.frame !== undefined || Object.hasOwn(sec, 'profile') || (twoGuides && Object.hasOwn(sec, 'frame'))));
      const sketchPlaneSections = !framedSections && (list as unknown[]).every(sec =>
        isRecord(sec) && typeof sec.sketch === 'string' && sec.z === undefined && sec.frame === undefined && !Object.hasOwn(sec, 'profile'),
      );
      if (closedLoft || sketchPlaneSections) {
        if (hasContinuity) fail('CAPABILITY', 'loft: startContinuity/endContinuity require parallel z-stacked sections');
        if (closedLoft && (f.guide !== undefined || twoGuides)) {
          fail('INPUT', 'loft: closed 3D skin loft cannot be combined with guide curves');
        }
        if (f.smooth !== undefined && typeof f.smooth !== 'boolean') fail('INPUT', 'smooth must be true or false');
        if (closedLoft && (list as unknown[]).length < 3) fail('PARAMETER', 'loft: closed loft requires at least 3 sections');
        const guideCurves = loftGuidesFromFeature(f, fail);
        const resolvedSketches = (list as unknown[]).map((sec, i) => {
          if (!isRecord(sec) || typeof sec.sketch !== 'string') return fail('INPUT', `sections[${i}] must name a sketch`);
          const sketch = ref(sec.sketch, 'sketch').result;
          if (sketch.kind !== 'sketch') return fail('REFERENCE', `${sec.sketch} is not a sketch`);
          const s = sketch as Extract<Result, { kind: 'sketch' }>;
          assertClosedSketch(s, 'loft', fail);
          if (s.regions?.length || s.holes?.length) fail('CAPABILITY', 'loft: non-parallel or closed 3D skin loft sections need one closed loop without holes');
          return s;
        });
        return () => {
          const worldSections = resolvedSketches.map((sk, idx) => sketchToWorldCurves(`${at}_s${idx}`, sk));
          const { brep, mass } = skinLoftSolid({
            id: at,
            name: at,
            sections: worldSections,
            ...(guideCurves ? { guides: guideCurves } : {}),
            smooth: f.smooth === true,
            closed: closedLoft,
          });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass }] };
        };
      }
      // Smooth + guide(s) or closed-spline + guide(s) on z-stacked or framed sketch sections (#6038):
      // convert sections and guides directly to world 3D curves and use Gordon-blended skinLoftSolid.
      const hasAnyGuide = f.guide !== undefined || twoGuides;
      const allSketchRefs = (list as unknown[]).every(
        sec => isRecord(sec) && typeof sec.sketch === 'string' && !Object.hasOwn(sec, 'profile'),
      );
      if (hasAnyGuide && allSketchRefs) {
        const resolvedSketches = (list as unknown[]).map((sec) => {
          const sObj = sec as Record<string, unknown>;
          const sketch = ref(sObj.sketch as string, 'sketch').result;
          if (sketch.kind !== 'sketch') return fail('REFERENCE', `${String(sObj.sketch)} is not a sketch`);
          return sketch as Extract<Result, { kind: 'sketch' }>;
        });
        const hasSplineProfile = resolvedSketches.some(sk => sk.outer.some(seg => seg.kind === 'nurbs'));
        if (f.smooth === true || hasSplineProfile) {
          if (f.smooth !== undefined && typeof f.smooth !== 'boolean') fail('INPUT', 'smooth must be true or false');
          const guideCurves = loftGuidesFromFeature(f, fail);
          const placedSketches = resolvedSketches.map((sk, i) => {
            assertClosedSketch(sk, 'loft', fail);
            if (sk.regions?.length || sk.holes?.length) {
              fail('CAPABILITY', 'loft: smooth or spline guided loft sections need one closed loop without holes');
            }
            const secObj = (list as Record<string, unknown>[])[i];
            if (secObj.frame !== undefined) {
              if (!isRecord(secObj.frame) || !Array.isArray(secObj.frame.origin) || !Array.isArray(secObj.frame.xAxis) || !Array.isArray(secObj.frame.yAxis)) {
                return fail('INPUT', `sections[${i}].frame must specify origin, xAxis, and yAxis`);
              }
              const o = secObj.frame.origin as [number, number, number];
              const ux = secObj.frame.xAxis as [number, number, number];
              const vy = secObj.frame.yAxis as [number, number, number];
              if (![...o, ...ux, ...vy].every(isFiniteNum)) {
                return fail('INPUT', `sections[${i}].frame coordinates must be finite`);
              }
              const nz: [number, number, number] = [
                ux[1] * vy[2] - ux[2] * vy[1],
                ux[2] * vy[0] - ux[0] * vy[2],
                ux[0] * vy[1] - ux[1] * vy[0],
              ];
              const m: [number, number, number, number, number, number, number, number, number] = [
                ux[0], vy[0], nz[0],
                ux[1], vy[1], nz[1],
                ux[2], vy[2], nz[2],
              ];
              return { ...sk, frame: { m, o: [o[0], o[1], o[2]] as [number, number, number] } };
            }
            const zVal = secObj.z !== undefined ? dim(secObj.z as CadPartDim, `sections[${i}].z`) : 0;
            const base = sk.frame;
            const fn: readonly [number, number, number] = base ? [base.m[2], base.m[5], base.m[8]] : [0, 0, 1];
            const shiftedFrame: Frame = base
              ? { m: base.m, o: [base.o[0] + fn[0] * zVal, base.o[1] + fn[1] * zVal, base.o[2] + fn[2] * zVal] }
              : { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, zVal] };
            return { ...sk, frame: shiftedFrame };
          });
          return () => {
            const worldSections = placedSketches.map((sk, idx) => sketchToWorldCurves(`${at}_s${idx}`, sk));
            const { brep, mass } = skinLoftSolid({
              id: at,
              name: at,
              sections: worldSections,
              ...(guideCurves ? { guides: guideCurves } : {}),
              smooth: f.smooth === true,
              closed: false,
            });
            return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass }] };
          };
        }
      }
      if (twoGuides && !multiGuides) {
        if (Object.hasOwn(f, 'guide')) fail('INPUT', 'loft: two guides cannot be combined with the single guide');
        if (f.smooth !== undefined && f.smooth !== false) fail('INPUT', 'loft: two guides require ruled sections');
        const count = (list as unknown[]).length;
        if (count !== 2 && count !== 3) fail('INPUT', 'loft: two guides require two or three sections');
      }
      if (multiGuides && Object.hasOwn(f, 'guide')) {
        fail('INPUT', 'loft: multi-guide cannot be combined with the single guide');
      }
      if (twoGuides && !framedSections) {
        const sections = (list as unknown[]).map((sec, i) => {
          if (!isRecord(sec) || typeof sec.sketch !== 'string' || Object.hasOwn(sec, 'frame') || Object.hasOwn(sec, 'profile'))
            return fail('INPUT', `loft: sections[${i}] needs a sketch and z height for two guides`);
          const sketch = ref(sec.sketch, 'sketch').result;
          if (sketch.kind !== 'sketch') return fail('REFERENCE', `${sec.sketch} is not a sketch`);
          assertClosedSketch(sketch as Extract<Result, { kind: 'sketch' }>, 'loft', fail);
          if (sketch.regions?.length || sketch.holes?.length) return fail('CAPABILITY', 'loft: two-guide sections need one closed loop without holes');
          return { z: dim(sec.z as CadPartDim, `sections[${i}].z`), sketch };
        });
        const frame = sections[0].sketch.frame;
        if (sections.some(s => JSON.stringify(s.sketch.frame) !== JSON.stringify(frame)) ||
          (frame && !frame.m.every((x, i) => x === (i % 4 === 0 ? 1 : 0))))
          fail('INPUT', 'loft: two guides need a common world XY sketch frame');
        const [x, y, z] = frame?.o ?? [0, 0, 0];
        const placedSections = sections.map(s => ({ z: s.z + z, profile: s.sketch.outer.map((seg): ProfileSegmentInput => (
          // Place sections in world coordinates once. The two guides keep their authored world-mm controls.
          seg.kind === 'line'
            ? { kind: 'line', start: [seg.start[0] + x, seg.start[1] + y] }
            : seg.kind === 'arc'
              ? { kind: 'arc', start: [seg.start[0] + x, seg.start[1] + y], center: [seg.center[0] + x, seg.center[1] + y], direction: seg.direction }
              : {
                  ...seg,
                  start: [seg.start[0] + x, seg.start[1] + y],
                  controlPoints: seg.controlPoints.map(p => [p[0] + x, p[1] + y] as XY),
                }
        )) }));
        const tags = sections[0].sketch.tags?.outer;
        return () => {
          const { brep, mass } = loftSolid({ id: at, name: at, sections: placedSections, guides: f.guides, ...(tags ? { sideTags: tags } : {}) });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass }] };
        };
      }
      // (CG1.3: a general guide — kind nurbs — on sketches stacked along their plane's normal takes the z path.)
      const nurbsGuide = isRecord(f.guide) && (f.guide as { kind?: unknown }).kind === 'nurbs' && !framedSections;
      if ((f.guide !== undefined && !nurbsGuide) || framedSections) {
        if (hasContinuity) fail('CAPABILITY', 'loft: startContinuity/endContinuity require parallel z-stacked sections');
        if (f.smooth !== undefined && typeof f.smooth !== 'boolean') fail('INPUT', 'smooth must be true or false');
        const framed = (list as unknown[]).map((sec, i) => {
          if (!isRecord(sec) || sec.frame === undefined || sec.z !== undefined) return fail('INPUT', `sections[${i}] need an explicit frame without z`);
          if (twoGuides && Object.hasOwn(sec, 'z'))
            return fail('INPUT', 'loft: two guides need framed sketches without z heights');
          if (Object.hasOwn(sec, 'profile')) {
            if (Object.hasOwn(sec, 'sketch') || !isRecord(sec.profile) || sec.profile.kind !== 'ellipse') return fail('INPUT', `sections[${i}] must provide an ellipse profile or a sketch, never both`);
            return { profile: sec.profile as unknown as Exclude<LoftSectionInput['profile'], readonly ProfileSegmentInput[]>, frame: sec.frame as unknown as LoftSectionFrame, tags: undefined };
          }
          if (typeof sec.sketch !== 'string') return fail('INPUT', `sections[${i}] must name a sketch or an inline ellipse profile`);
          const sketch = ref(sec.sketch, 'sketch').result;
          if (sketch.kind !== 'sketch') return fail('REFERENCE', `${sec.sketch} is not a sketch`);
          assertClosedSketch(sketch as Extract<Result, { kind: 'sketch' }>, 'loft', fail);
          if (sketch.regions?.length || sketch.holes?.length) return fail('CAPABILITY', 'oriented loft sections need one loop without holes');
          return { profile: sketch.outer, frame: sec.frame as unknown as LoftSectionFrame, tags: sketch.tags };
        });
        return () => {
          const guide = twoGuides ? { guides: f.guides } : f.guide === undefined ? {} : { guide: f.guide as LoftInput['guide'] };
          const { brep, mass } = loftSolid({ id: at, name: at, sections: framed, smooth: f.smooth === true, ...guide, ...(framed[0].tags ? { sideTags: framed[0].tags.outer } : {}) });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass }] };
        };
      }
      const sections = (list as unknown[]).map((sec, i) => {
        if (!isRecord(sec) || typeof sec.sketch !== 'string') return fail('INPUT', `sections[${i}] must name a sketch`);
        const sketch = ref(sec.sketch, 'sketch').result;
        if (sketch.kind !== 'sketch') fail('REFERENCE', `${sec.sketch} is not a sketch`);
        const s = sketch as Extract<Result, { kind: 'sketch' }>;
        assertClosedSketch(s, 'loft', fail);
        if (s.regions?.length) fail('CAPABILITY', 'loft sections cannot contain disjoint outer regions yet');
        const { outer, holes, frame, tags } = s;
        return { profile: outer, ...(holes?.length ? { holes } : {}), z: dim(sec.z as CadPartDim, `sections[${i}].z`), frame, tags };
      });
      // The sections stack along one sketch plane's normal.
      const frame = sections[0].frame;
      if (sections.some(x => JSON.stringify(x.frame) !== JSON.stringify(frame))) fail('INPUT', 'loft sections must be sketched on the same plane (share one base sketch plane when using section z-offsets, or provide oriented section frames)');
      const holeCount = sections[0].holes?.length ?? 0;
      const fn: readonly [number, number, number] = frame ? [frame.m[2], frame.m[5], frame.m[8]] : [0, 0, 1];
      const axisLabel = Math.abs(fn[0]) > 1 - 1e-6 && Math.abs(fn[1]) < 1e-6 && Math.abs(fn[2]) < 1e-6 ? 'x'
        : Math.abs(fn[1]) > 1 - 1e-6 && Math.abs(fn[0]) < 1e-6 && Math.abs(fn[2]) < 1e-6 ? 'y'
          : Math.abs(fn[2]) > 1 - 1e-6 && Math.abs(fn[0]) < 1e-6 && Math.abs(fn[1]) < 1e-6 ? 'z'
            : 'offset';
      sections.forEach((s, i) => {
        if ((s.holes?.length ?? 0) !== holeCount) {
          fail('INPUT', `sections[${i}] has ${s.holes?.length ?? 0} hole(s), expected ${holeCount} to match sections[0]`);
        }
        if (i && !(s.z > sections[i - 1].z)) {
          fail('PARAMETER', `sections[${i}] must lie above sections[${i - 1}] (${axisLabel} ${s.z} ≤ ${sections[i - 1].z}); reorder sections in ascending ${axisLabel} order`);
        }
      });
      if (f.smooth !== undefined && typeof f.smooth !== 'boolean') fail('INPUT', 'smooth must be true or false');
      if (holeCount > 0 && nurbsGuide) fail('CAPABILITY', 'loft sections with holes do not support guide curves yet');
      if (hasContinuity) {
        if (holeCount > 0) fail('CAPABILITY', 'loft: startContinuity/endContinuity do not support sections with holes yet');
        return placed(frame, () => {
          const { brep } = productionLoftSolid({
            id: at,
            name: at,
            sections: sections.map(({ profile, z }) => ({ profile, z })),
            ...(startContinuity ? { startCondition: { kind: startContinuity } } : {}),
            ...(endContinuity ? { endCondition: { kind: endContinuity } } : {}),
          });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass: (density: number) => brepMassProperties(brep, density) }] };
        });
      }
      const guide = nurbsGuide ? { guide: guideInFrame(f.guide as Record<string, unknown>, frame) as LoftInput['guide'] } : {};
      return placed(frame, () => {
        const { brep, mass } = loftSolid({
          id: at,
          name: at,
          sections: sections.map(({ profile, holes, z }) => ({ profile, ...(holes ? { holes } : {}), z })),
          smooth: f.smooth === true,
          ...guide,
          ...(sections[0].tags ? {
            sideTags: sections[0].tags.outer,
            ...(sections[0].tags.holes ? { holeTags: sections[0].tags.holes } : {}),
          } : {}),
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass }] };
      });
    }
    default: return fail('INPUT', `unknown profile solid kind ${f.kind}`);
  }
}

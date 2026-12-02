// Sketch-driven solid operation cases, moved unchanged from part-model.ts. Shared geometry/state stays with its owner.
import { BrepError, type Brep } from '../brep/brep-core.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { bindAuthoredPrismaticCircle } from '../brep/authored-circle-nominal.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import { draftAnnularWallsIfAdmitted } from '../features/bored-cap-offset.js';
import { draftedExtrusion } from '../features/drafted-extrusion.js';
import { revolveProfile, revolveMassProperties } from '../features/revolve.js';
import { transformBrep } from '../brep/brep-transform.js';
import { loftSolid, type LoftInput, type LoftSectionFrame, type LoftSectionInput } from '../features/loft.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { MassProperties } from '../brep/solid-mass.js';
import type { CadPartDim, CadPartFeature, CadPartPoint2, Frame, Result, Solid, SweepStep } from './part-types.js';
import type { Tools } from './part-model.js';

// Private structural dependency contract; the evaluator passes one module-level frozen bag.
interface ProfileSolidHelpers {
  readonly isRecord: (value: unknown) => value is Record<string, unknown>;
  readonly CadPartLimits: { readonly copies: number };
  readonly placed: (frame: Frame | undefined, compute: () => Result) => () => Result;
  readonly sweepBrep: (profile: readonly ProfileSegmentInput[], steps: readonly SweepStep[], at: string, fail: Tools['fail'], through?: XY, sideTags?: readonly string[], holes?: readonly (readonly ProfileSegmentInput[])[], holeTags?: readonly (readonly string[])[]) => { brep: Brep; mass: (density: number) => MassProperties };
  readonly guideInFrame: (guide: Record<string, unknown>, frame: Frame | undefined) => Record<string, unknown>;
}
const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });

/** The existing sketch compiler owns loop validity; this gate binds the new path to one literal original recipe. */
function literalAnnularExtrudeSketch(reference: unknown, owner: ReturnType<Tools['ref']>): boolean {
  const source = owner.author;
  if (reference !== owner.id || owner.part !== null || source?.kind !== 'sketch' || source.profile !== 'circle' || source.plane !== undefined
    || source.regions?.length || source.holes?.length !== 1 || source.holes[0].length !== 1
    || typeof source.radius !== 'number' || !Number.isFinite(source.radius) || !(source.radius > 0)
    || !source.center.every(value => typeof value === 'number' && Number.isFinite(value))
    || owner.result.kind !== 'sketch' || !owner.result.authoredCircle || owner.result.frame || owner.result.regions?.length || owner.result.holes?.length !== 1) return false;
  const hole = source.holes[0][0];
  return hole.kind === 'arc' && hole.center.every((value, axis) => typeof value === 'number' && Number.isFinite(value) && value === source.center[axis])
    && hole.start.every(value => typeof value === 'number' && Number.isFinite(value));
}

/** Resolve the same inputs now and return the same deferred operation closure. */
export function profileSolidOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: ProfileSolidHelpers): () => Result {
  const { dim, xy, ref, fail, at } = t;
  const { isRecord, CadPartLimits, placed, sweepBrep, guideInFrame } = k;
  switch (f.kind) {
    case 'extrude': {
      const sketchOwner = ref(f.sketch, 'sketch'), sketch = sketchOwner.result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      const h = dim(f.height as CadPartDim, 'height'), from = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      if (h === 0) fail('PARAMETER', 'height must not be zero');
      const { outer, frame, regions, holes, tags, authoredCircle } = sketch as Extract<Result, { kind: 'sketch' }>;
      const draft = f.draft === undefined ? 0 : f.draft as unknown;
      if (typeof draft !== 'number' || !Number.isFinite(draft) || !(Math.abs(draft) < 89)) fail('INPUT', 'draft must be a number of degrees below 89 in size');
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
          ...(typeof draft === 'number' && Number.isFinite(draft) ? { measured: draft } : {}),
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
    case 'revolve': {
      const sketch = ref(f.sketch, 'sketch').result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      if ((sketch as Extract<Result, { kind: 'sketch' }>).regions?.length) fail('CAPABILITY', 'revolve takes one outer loop with optional holes (no regions)');
      const ax = f.axis as { origin?: CadPartPoint2; direction?: unknown } | undefined;
      // The axis lies in the sketch plane: along its X or Y, or any direction [dx, dy] there.
      const free = Array.isArray(ax?.direction) && ax!.direction.length === 2 && ax!.direction.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(...(ax!.direction as number[])) > 1e-12;
      if (!isRecord(ax) || (ax.direction !== 'x' && ax.direction !== 'y' && !free)) fail('INPUT', 'axis must be { origin: [x, y], direction: "x" | "y" | [dx, dy] }');
      const origin = xy(ax!.origin, 'axis origin'), deg = f.angle === undefined ? 360 : f.angle as number;
      if (typeof deg !== 'number' || !(deg > 0 && deg <= 360)) fail('INPUT', 'angle must be in (0, 360]');
      const rtags = (sketch as Extract<Result, { kind: 'sketch' }>).tags;
      const input = { id: at, profile: (sketch as Extract<Result, { kind: 'sketch' }>).outer, axis: { origin, direction: (free ? ax!.direction : ax!.direction === 'x' ? [1, 0] : [0, 1]) as XY }, angle: deg, ...((sketch as Extract<Result, { kind: 'sketch' }>).holes?.length ? { holes: (sketch as Extract<Result, { kind: 'sketch' }>).holes } : {}), ...(rtags ? { sideTags: rtags.outer, holeTags: rtags.holes } : {}) };
      return placed((sketch as Extract<Result, { kind: 'sketch' }>).frame, () => ({ kind: 'solid', parts: [{ solid: { kind: 'brep', brep: revolveProfile(input) }, mass: (density: number) => revolveMassProperties(input, density), revolved: input }] }));
    }
    case 'sweep': {
      const sketch = ref(f.sketch, 'sketch').result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      const s = sketch as Extract<Result, { kind: 'sketch' }>;
      if (s.regions?.length) fail('CAPABILITY', 'sweep takes a sketch of one loop (no regions) yet');
      const path = f.path as unknown;
      if (!Array.isArray(path) || !path.length || path.length > CadPartLimits.copies) fail('INPUT', 'path must list 1 to 64 steps');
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
      if (!Array.isArray(list) || list.length < 2 || list.length > CadPartLimits.copies) fail('INPUT', 'sections must list 2 to 64 sections');
      const twoGuides = Object.hasOwn(f, 'guides');
      const framedSections = (list as unknown[]).some(sec => isRecord(sec)
        && (sec.frame !== undefined || Object.hasOwn(sec, 'profile') || (twoGuides && Object.hasOwn(sec, 'frame'))));
      if (twoGuides) {
        if (Object.hasOwn(f, 'guide')) fail('INPUT', 'loft: two guides cannot be combined with the single guide');
        if (f.smooth !== undefined && f.smooth !== false) fail('INPUT', 'loft: two guides require ruled sections');
        const count = (list as unknown[]).length;
        if (count !== 2 && count !== 3) fail('INPUT', 'loft: two guides require two or three sections');
      }
      if (twoGuides && !framedSections) {
        const sections = (list as unknown[]).map((sec, i) => {
          if (!isRecord(sec) || typeof sec.sketch !== 'string' || Object.hasOwn(sec, 'frame') || Object.hasOwn(sec, 'profile'))
            return fail('INPUT', `loft: sections[${i}] needs a sketch and z height for two guides`);
          const sketch = ref(sec.sketch, 'sketch').result;
          if (sketch.kind !== 'sketch') return fail('REFERENCE', `${sec.sketch} is not a sketch`);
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
        if (s.regions?.length) fail('CAPABILITY', 'loft sections cannot contain disjoint outer regions yet');
        const { outer, holes, frame, tags } = s;
        return { profile: outer, ...(holes?.length ? { holes } : {}), z: dim(sec.z as CadPartDim, `sections[${i}].z`), frame, tags };
      });
      // The sections stack along one sketch plane's normal.
      const frame = sections[0].frame;
      if (sections.some(x => JSON.stringify(x.frame) !== JSON.stringify(frame))) fail('INPUT', 'loft sections must be sketched on the same plane');
      const holeCount = sections[0].holes?.length ?? 0;
      sections.forEach((s, i) => {
        if ((s.holes?.length ?? 0) !== holeCount) {
          fail('INPUT', `sections[${i}] has ${s.holes?.length ?? 0} hole(s), expected ${holeCount} to match sections[0]`);
        }
        if (i && !(s.z > sections[i - 1].z)) fail('PARAMETER', `sections[${i}] must lie above sections[${i - 1}] (z ${s.z} ≤ ${sections[i - 1].z})`);
      });
      if (f.smooth !== undefined && typeof f.smooth !== 'boolean') fail('INPUT', 'smooth must be true or false');
      if (holeCount > 0 && nurbsGuide) fail('CAPABILITY', 'loft sections with holes do not support guide curves yet');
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

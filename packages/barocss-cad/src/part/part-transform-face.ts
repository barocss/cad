import { BrepError, type Brep } from '../brep/brep-core.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { resizeCylindricalFeature } from '../features/direct-modeling.js';
import { transformFaceBrep, type TransformFaceSpec } from '../features/transform-face.js';
import type { Point } from '../types.js';
import type { Tools } from './part-model.js';
import { CadPartLimits } from './part-runtime.js';
import type { CadPartFeature, CadPartPoint3, Part, Result, Solid } from './part-types.js';

interface TransformFaceHelpers {
  namedFaceTargetBrep(tools: Tools, target: unknown, part: Part): Brep;
  one(solid: Solid): Result;
}

const AXIS_VECTORS: Readonly<Record<string, Point>> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

/** Transform one or more solid faces (translate or rotate about a pivot and axis) and re-intersect adjacent faces. */
export function transformFaceOperation(
  f: Extract<CadPartFeature, { kind: 'transform-face' }>,
  t: Tools,
  helpers: TransformFaceHelpers,
): () => Result {
  const { solids, xyz, dim, fail, at } = t;
  const { namedFaceTargetBrep, one } = helpers;

  const target = solids(f.target, 'target');
  if (target.length !== 1) return fail('REFERENCE', 'transform-face requires a single solid target');

  const rawFaces = f.faces as unknown;
  if (!Array.isArray(rawFaces) || !rawFaces.length || rawFaces.length > CadPartLimits.edges
    || rawFaces.some(name => typeof name !== 'string' || !name.trim())) {
    return fail('INPUT', 'transform-face faces must list 1 to 64 non-empty face names');
  }
  const faces = rawFaces as string[];
  if (new Set(faces).size !== faces.length) {
    return fail('INPUT', 'transform-face faces must be distinct');
  }

  if (f.mode === 'resize-cylinder') {
    if (f.radius === undefined) {
      return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode="resize-cylinder" requires radius in mm');
    }
    const radius = dim(f.radius, 'radius');
    if (!(Number.isFinite(radius) && radius > 1e-4)) {
      return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode="resize-cylinder" requires a positive finite radius in mm');
    }
    const [part] = target;
    return () => {
      const brep = namedFaceTargetBrep(t, f.target, part);
      try {
        const out = resizeCylindricalFeature(brep, faces, radius, at);
        return one({ kind: 'brep', brep: out.brep });
      } catch (cause) {
        if (cause instanceof BrepError) {
          const msg = cause.message.replace(/^B-rep: /, '');
          const code = cause.code === 'INPUT' ? 'INPUT'
            : msg.startsWith('SELECTION:') ? 'SELECTION'
            : msg.startsWith('CAPABILITY:') ? 'CAPABILITY'
            : 'GEOMETRY';
          return fail(code, msg.replace(/^(SELECTION|CAPABILITY|PARAMETER|GEOMETRY):\s*/, ''), kernelDiagnosticOf(cause));
        }
        throw cause;
      }
    };
  }

  let spec: TransformFaceSpec;
  if (f.mode === 'normal-offset') {
    if (f.distance === undefined) return fail('INPUT', 'normal offset requires distance');
    spec = { faces, mode: f.mode, distance: dim(f.distance, 'distance') };
  } else if (f.mode === 'translate') {
    if (f.offset === undefined) return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode="translate" requires offset: [dx, dy, dz]');
    const offset = xyz(f.offset, 'offset') as Point;
    spec = { faces, mode: 'translate', offset };
  } else if (f.mode === 'rotate') {
    if (f.angle === undefined) return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode="rotate" requires angle in degrees');
    const angle = typeof f.angle === 'number' ? f.angle : dim(f.angle, 'angle');
    if (!Number.isFinite(angle)) return fail('INPUT', '[TRANSFORM_FACE_INPUT] angle must be finite');
    const pivot = f.pivot === undefined ? ([0, 0, 0] as Point) : (xyz(f.pivot, 'pivot') as Point);
    let axis: Point;
    if (typeof f.axis === 'string' && Object.hasOwn(AXIS_VECTORS, f.axis)) {
      axis = AXIS_VECTORS[f.axis];
    } else if (f.axis !== undefined) {
      axis = xyz(f.axis as CadPartPoint3, 'axis') as Point;
    } else {
      return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode="rotate" requires axis');
    }
    spec = { faces, mode: 'rotate', pivot, axis, angle };
  } else {
    return fail('INPUT', '[TRANSFORM_FACE_INPUT] transform-face mode must be "translate", "rotate", "normal-offset", or "resize-cylinder"');
  }

  const [part] = target;
  return () => {
    const brep = namedFaceTargetBrep(t, f.target, part);
    try {
      const out = transformFaceBrep(brep, spec, at);
      return one({ kind: 'brep', brep: out });
    } catch (cause) {
      if (cause instanceof BrepError) {
        const msg = cause.message.replace(/^B-rep: /, '');
        const code = cause.code === 'INPUT' ? 'INPUT'
          : msg.startsWith('SELECTION:') ? 'SELECTION'
          : msg.startsWith('CAPABILITY:') ? 'CAPABILITY'
          : 'GEOMETRY';
        return fail(code, msg.replace(/^(SELECTION|CAPABILITY|PARAMETER|GEOMETRY):\s*/, ''), kernelDiagnosticOf(cause));
      }
      throw cause;
    }
  };
}

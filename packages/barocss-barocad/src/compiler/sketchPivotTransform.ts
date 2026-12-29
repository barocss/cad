import { resolvePointRefOrVec3, type AnchorLookupScope } from './anchorHelpers.js';
import { eulerXYZToMat3, parseAngleVec3, parseVec3 } from './parseHelpers.js';
import type { SliceEvaluatorContext } from './types.js';

export interface SketchOpPivotInput {
  readonly opName: 'extrude' | 'revolve';
  readonly rawPivot: string | undefined;
  readonly rot: readonly [number, number, number];
  readonly at: readonly [number, number, number];
  readonly sketchOrigin: readonly [number, number, number];
  readonly env: Record<string, number>;
  readonly getCenterPivot?: () => readonly [number, number, number];
}

/**
 * Resolves the effective world translation for `extrude` / `revolve` when `rot=[rx,ry,rz]`
 * is specified. Defaults to `pivot=sketch` so non-origin sketches (`sketch ... at=[x,y,z]`)
 * rotate in place about their own sketch origin instead of orbiting world `[0,0,0]` (#6179).
 *
 * Also supports explicit `pivot=origin` (world `[0,0,0]`), `pivot=center` (body bbox center),
 * and `pivot=[px,py,pz]`.
 */
export function resolveSketchOpTransformAt(input: SketchOpPivotInput): [number, number, number] {
  const { opName, rawPivot, rot, at, sketchOrigin, env, getCenterPivot } = input;
  let pivot: readonly [number, number, number] = sketchOrigin;
  if (rawPivot !== undefined) {
    const cleaned = rawPivot.trim().replace(/^["']|["']$/g, '');
    const lower = cleaned.toLowerCase();
    if (lower === 'sketch') {
      pivot = sketchOrigin;
    } else if (lower === 'origin') {
      pivot = [0, 0, 0];
    } else if (lower === 'center') {
      if (!getCenterPivot) {
        throw new Error(`${opName} pivot=center is unavailable for this operation`);
      }
      pivot = getCenterPivot();
    } else if (cleaned.startsWith('[')) {
      pivot = parseVec3(cleaned, env, [0, 0, 0], 'length', `${opName} pivot`);
    } else {
      throw new Error(`Invalid ${opName} pivot "${rawPivot}" (expected sketch | origin | center | [px,py,pz])`);
    }
  }
  const hasRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
  const hasPivot = Math.abs(pivot[0]) > 1e-9 || Math.abs(pivot[1]) > 1e-9 || Math.abs(pivot[2]) > 1e-9;
  if (!hasRot || !hasPivot) {
    return [at[0], at[1], at[2]];
  }
  const m = eulerXYZToMat3(rot);
  const rpx = m[0] * pivot[0] + m[1] * pivot[1] + m[2] * pivot[2];
  const rpy = m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2];
  const rpz = m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2];
  return [at[0] + pivot[0] - rpx, at[1] + pivot[1] - rpy, at[2] + pivot[2] - rpz];
}

export function applySketchOpTransform(
  sliceCtx: SliceEvaluatorContext,
  opName: 'extrude' | 'revolve',
  id: string,
  opIdx: number,
  kv: Record<string, string>,
  sketchOrigin: readonly [number, number, number],
  env: Record<string, number>,
  anchorScope: AnchorLookupScope,
): number {
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], `${opName} rot`);
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', `${opName} at`, anchorScope);
  const effectiveAt = resolveSketchOpTransformAt({
    opName,
    rawPivot: kv.pivot,
    rot,
    at,
    sketchOrigin,
    env,
    getCenterPivot: () => {
      const s = sliceCtx.evaluateTargetSlice(opIdx, 'solid');
      if (!s.ok) throw new Error(`${opName} pivot=center cannot inspect "${id}": ${s.errorMessage}`);
      const { min, max } = s.body.mesh.bounds;
      return [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
    },
  });
  return sliceCtx.applyTransforms(opIdx, rot, effectiveAt);
}

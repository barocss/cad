// A polynomial guide on explicit parallel frames reuses the existing height-section loft once.
import { BrepError, brepInput, brepGeometry } from '../brep/brep-core.js';
import { buildProfileLoop, ExtrudedProfileLimits, type ProfileSegmentInput } from './extruded-profile-solid.js';
import { admitLoftCommonFrame, loftFrameOffset, loftFramePoint, loftFrameLocal, placeLoftInFrame, type LoftFrameBasis, type LoftCommonFrame } from './loft-common-frame.js';
import type { LoftInput } from './loft.js';
import type { LoftLegacyBuilder } from './loft-guide.js';
import type { LoftNurbsGuideInput } from './loft-nurbs-guide.js';
import type { Point, XY } from '../types.js';
import { dist, add2 } from '../core/vec3.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

const fail = (detail: string): never => { brepInput(`loft: framed polynomial guide ${detail}`); };
const separation = 'loft: framed polynomial guides need positive plane separation';
const QUARTER_KNOTS = Object.freeze([0, 0, 0, 1, 1, 1] as const);
const QUARTER_WEIGHTS = Object.freeze([1, Math.SQRT1_2, 1] as const);

function shiftedPoint(p: readonly [number, number], shift: XY): XY {
  return shift[0] === 0 && shift[1] === 0 ? [p[0], p[1]] : add2(p, shift);
}

/** Convert an inline ellipse profile into 4 exact rational quadratic NURBS quarter-ellipses in CCW order from +X. */
export function inlineEllipseToNurbsSegments(
  profile: unknown,
  shift: XY,
  onFail: (detail: string) => never = fail,
): ProfileSegmentInput[] {
  if (!profile || typeof profile !== 'object' || (profile as { kind?: unknown }).kind !== 'ellipse') {
    return onFail('needs line/arc profile arrays or an inline ellipse profile');
  }
  const value = profile as Exclude<LoftInput['sections'][number]['profile'], readonly ProfileSegmentInput[]>;
  const pair = (p: unknown, label: string): XY => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(x => isFiniteNum(x))) {
      return onFail(`needs a finite two-component ellipse ${label}`);
    }
    return [p[0], p[1]];
  };
  const center = pair(value.center, 'center');
  const radii = pair(value.radii, 'radii');
  if (value.direction !== undefined && value.direction !== 'ccw' && value.direction !== 'cw') {
    return onFail('needs ellipse direction ccw or cw');
  }
  const limit = ExtrudedProfileLimits.coordinateMM;
  if (radii[0] < ExtrudedProfileLimits.minimumRadiusMM || radii[1] < ExtrudedProfileLimits.minimumRadiusMM
    || radii[0] > limit || radii[1] > limit) {
    return onFail('needs positive ellipse radii within the existing profile radius bounds');
  }
  if (Math.abs(center[0]) > limit || Math.abs(center[1]) > limit) {
    return onFail('ellipse center leaves the existing modeling coordinate range');
  }
  const cx = center[0] + shift[0], cy = center[1] + shift[1];
  const rx = radii[0], ry = radii[1];
  if (!Number.isFinite(cx) || !Number.isFinite(cy)
    || Math.abs(cx) + rx > limit || Math.abs(cy) + ry > limit) {
    return onFail('shifted ellipse leaves the existing modeling coordinate range');
  }
  const p0: XY = [cx + rx, cy];
  const p1: XY = [cx, cy + ry];
  const p2: XY = [cx - rx, cy];
  const p3: XY = [cx, cy - ry];
  const segments: ProfileSegmentInput[] = [
    { kind: 'nurbs', start: p0, degree: 2, knots: QUARTER_KNOTS, controlPoints: [p0, [cx + rx, cy + ry], p1], weights: QUARTER_WEIGHTS },
    { kind: 'nurbs', start: p1, degree: 2, knots: QUARTER_KNOTS, controlPoints: [p1, [cx - rx, cy + ry], p2], weights: QUARTER_WEIGHTS },
    { kind: 'nurbs', start: p2, degree: 2, knots: QUARTER_KNOTS, controlPoints: [p2, [cx - rx, cy - ry], p3], weights: QUARTER_WEIGHTS },
    { kind: 'nurbs', start: p3, degree: 2, knots: QUARTER_KNOTS, controlPoints: [p3, [cx + rx, cy - ry], p0], weights: QUARTER_WEIGHTS },
  ];
  const loop = buildProfileLoop(segments);
  if (loop.reversed) return onFail('loses ellipse orientation under the frame translation');
  return segments;
}

function localProfile(profile: LoftInput['sections'][number]['profile'], shift: XY): ProfileSegmentInput[] {
  if (!Array.isArray(profile)) return inlineEllipseToNurbsSegments(profile, shift, fail);
  const source = profile as readonly ProfileSegmentInput[], original = buildProfileLoop(source), copy: ProfileSegmentInput[] = [];
  for (const segment of source) copy.push(segment.kind === 'line'
    ? { ...segment, start: shiftedPoint(segment.start, shift) }
    : segment.kind === 'arc'
      ? { ...segment, start: shiftedPoint(segment.start, shift), center: shiftedPoint(segment.center, shift) }
      : { ...segment, start: shiftedPoint(segment.start, shift), controlPoints: segment.controlPoints.map(p => shiftedPoint(p, shift)) });
  const moved = buildProfileLoop(copy);
  if (moved.reversed !== original.reversed) return fail('loses profile orientation under the frame translation');
  for (let i = 0; i < original.segments.length; i++) {
    const a = original.segments[i], b = moved.segments[i];
    if (a.kind !== b.kind || (a.kind === 'arc' && (b.kind !== 'arc' || a.startAngle !== b.startAngle || a.sweep !== b.sweep))) return fail('loses arc correspondence under the frame translation');
  }
  return copy;
}
function localGuide(value: LoftInput['guide'], frame: LoftCommonFrame): LoftNurbsGuideInput {
  if (!value || value.kind !== 'nurbs') return fail('needs one polynomial nurbs guide');
  const g = value as unknown as Record<string, unknown>, points = g.controlPoints;
  // Bound adapter copies before the original degree/knot admission. These are the same source limits.
  if (!Array.isArray(points) || points.length < 2 || points.length > 64) return fail('needs 2 to 64 finite three-component world guide controls');
  if (!Array.isArray(g.knots) || g.knots.length > 70) return fail('needs knots within the existing guide count limit');
  const copy: Point[] = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 3) return fail('needs finite three-component world guide controls');
    for (let c = 0; c < 3; c++) if (typeof point[c] !== 'number' || !Number.isFinite(point[c]) || Math.abs(point[c]) > ExtrudedProfileLimits.coordinateMM) return fail('needs finite world guide controls within the existing coordinate range');
    const local = loftFrameLocal(frame, point as Point), world = loftFramePoint(frame, local);
    for (let c = 0; c < 3; c++) if (world[c] !== point[c]) return fail('needs an exact world/local guide reconstruction');
    copy.push(local);
  }
  // Keep extra/malformed fields for the original guide admission; never discard caller-supplied weights.
  return { ...g, controlPoints: copy, knots: Array.isArray(g.knots) ? [...g.knots] : g.knots } as unknown as LoftNurbsGuideInput;
}

export function framedNurbsLoftSolid(input: LoftInput, frames: readonly LoftFrameBasis[], legacy: LoftLegacyBuilder) {
  const common = admitLoftCommonFrame(frames, fail), sections: { profile: ProfileSegmentInput[]; z: number }[] = [];
  for (let i = 0; i < frames.length; i++) {
    const offset = i === 0 ? { shift: [0, 0] as XY, height: 0 } : loftFrameOffset(common, frames[i].origin, fail, separation);
    const restored = loftFramePoint(common, [offset.shift[0], offset.shift[1], offset.height]);
    for (let c = 0; c < 3; c++) if (restored[c] !== frames[i].origin[c]) return fail('needs an exact world/local frame reconstruction');
    if (i > 0) {
      const a = frames[i - 1].origin, b = frames[i].origin, delta = dist(b, a);
      if (!(offset.height - sections[i - 1].z > 1e-9 * Math.max(1, delta))) brepGeometry(separation);
    }
    sections.push({ profile: localProfile(input.sections[i].profile, offset.shift), z: offset.height });
  }
  const guide = localGuide(input.guide, common);
  const local = legacy({ id: input.id, name: input.name, sections, ...(input.sideTags ? { sideTags: input.sideTags } : {}) }, undefined, guide);
  return placeLoftInFrame(local, common, fail);
}

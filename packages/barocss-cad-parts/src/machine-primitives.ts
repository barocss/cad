// Direct sketch-extrude and sketch-revolve B-rep builders for machine elements.
// Mirrors part-model.ts's frame snapping and solid construction without depending on part/.
import type { Brep } from '@barocss/cad/internal/part-kernel';
import { transformBrep, type BrepAffine } from '@barocss/cad/internal/part-kernel';
import type { XY } from '@barocss/cad/internal/part-kernel';
import { cross, dot, scale, sub, unit } from '@barocss/cad/internal/part-kernel';
import type { SideTags } from '@barocss/cad/internal/part-kernel';
import type { ProfileSegmentInput } from '@barocss/cad/internal/part-kernel';
import { brepFromPrismatic, prismaticFromProfile, transformPrismatic } from '@barocss/cad/internal/part-kernel';
import { revolveProfile } from '@barocss/cad/internal/part-kernel';
import type { Point } from '@barocss/cad/internal/part-kernel';

export interface MachineSketchPlane {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}

export type MachineLoopSegment =
  | { readonly kind: 'line'; readonly start: readonly [number, number] }
  | { readonly kind: 'arc'; readonly start: readonly [number, number]; readonly center: readonly [number, number]; readonly direction: 'ccw' | 'cw' };

export type MachineSketchSpec = (
  | { readonly profile: 'circle'; readonly center: readonly [number, number]; readonly radius: number }
  | { readonly profile: 'rectangle'; readonly min: readonly [number, number]; readonly max: readonly [number, number] }
  | { readonly profile: 'loop'; readonly segments: readonly MachineLoopSegment[] }
) & {
  readonly holes?: readonly (readonly MachineLoopSegment[])[];
  readonly plane?: MachineSketchPlane;
  readonly sideTags?: SideTags;
};

function planeFrame(plane: MachineSketchPlane): { readonly m: BrepAffine['matrix']; readonly o: Point } {
  const direction = (v: readonly [number, number, number]): Point => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const snap = (v: Point): Point =>
    v.map(c => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c)) as Point;
  const n = snap(direction(plane.normal));
  const x0 = direction(plane.xAxis);
  const x = snap(unit(sub(x0, scale(n, dot(x0, n)))));
  const y = snap(cross(n, x));
  return {
    m: [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]],
    o: [plane.origin[0], plane.origin[1], plane.origin[2]],
  };
}

function toSegments(list: readonly MachineLoopSegment[]): ProfileSegmentInput[] {
  return list.map(s =>
    s.kind === 'line'
      ? { kind: 'line', start: [s.start[0], s.start[1]] as XY }
      : { kind: 'arc', start: [s.start[0], s.start[1]] as XY, center: [s.center[0], s.center[1]] as XY, direction: s.direction },
  );
}

function sketchOuter(sketch: MachineSketchSpec): ProfileSegmentInput[] {
  if (sketch.profile === 'circle') {
    const [cx, cy] = sketch.center;
    return [{ kind: 'arc', start: [cx + sketch.radius, cy], center: [cx, cy], direction: 'ccw' }];
  }
  if (sketch.profile === 'rectangle') {
    const [x0, y0] = sketch.min;
    const [x1, y1] = sketch.max;
    return [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ];
  }
  return toSegments(sketch.segments);
}

/** Extrude a single machine-element sketch along its plane's normal. */
export function extrudeSketchBrep(id: string, sketch: MachineSketchSpec, height: number): Brep {
  const outer = sketchOuter(sketch);
  const holes = sketch.holes?.map(toSegments);
  const solid = prismaticFromProfile({
    outer,
    ...(holes ? { holes } : {}),
    ...(sketch.sideTags ? { sideTags: sketch.sideTags } : {}),
    height: Math.abs(height),
    from: height > 0 ? 0 : height,
    tag: id,
  });
  if (!sketch.plane) return brepFromPrismatic(solid, { id });
  const { m, o } = planeFrame(sketch.plane);
  if (m[2] === 0 && m[5] === 0 && m[6] === 0 && m[7] === 0) {
    return brepFromPrismatic(
      transformPrismatic(solid, { matrix: [m[0], m[1], m[3], m[4]], offset: [o[0], o[1]], zScale: m[8], zOffset: o[2] }),
      { id },
    );
  }
  return transformBrep(brepFromPrismatic(solid), { matrix: m, offset: o });
}

/** Revolve a single machine-element sketch around an axis in its sketch plane. */
export function revolveSketchBrep(
  id: string,
  sketch: MachineSketchSpec,
  axis: { readonly origin: readonly [number, number]; readonly direction: 'x' | 'y' | readonly [number, number] },
  angle = 360,
): Brep {
  const outer = sketchOuter(sketch);
  const holes = sketch.holes?.map(toSegments);
  const direction: XY =
    axis.direction === 'x' ? [1, 0] : axis.direction === 'y' ? [0, 1] : [axis.direction[0], axis.direction[1]];
  const brep = revolveProfile({
    id,
    profile: outer,
    axis: { origin: [axis.origin[0], axis.origin[1]], direction },
    angle,
    ...(holes ? { holes } : {}),
    ...(sketch.sideTags ? { sideTags: sketch.sideTags.outer, holeTags: sketch.sideTags.holes } : {}),
  });
  if (!sketch.plane) return brep;
  const { m, o } = planeFrame(sketch.plane);
  return transformBrep(brep, { matrix: m, offset: o });
}

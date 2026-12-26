import {
  assertFrameObject,
  assertFramePlacement,
  assertFrameSpecObject,
  circleHoleProfile as circleProfile,
  fmtVal,
  resolveFrameFail,
  resolveFrameTag,
} from './profile-helpers.js';
// Structural bolted Tube Clamp / Pipe Saddle (U-strap & single-ear P-clip) builder (#2833).
//
// Builds exact watertight analytical B-rep DIN 3567-style bolted U-strap and P-clip clamps with
// coaxial cylindrical tube arches, flat mounting ears, and perpendicular anchor bolt clearance holes
// placed flush on any planar frame member face or base plate.
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import type { XY } from '@barocss/cad/plugin';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/plugin';
import type { ProfileSegmentInput } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';

export type FrameClampStyle = 'u-strap' | 'p-clip';

export interface FrameClampParams {
  readonly center: XY;
  readonly style: FrameClampStyle;
  readonly tubeDiameter: number;
  readonly bandWidth: number;
  readonly thickness: number;
  readonly earLength: number;
  readonly boltHoleDiameter: number;
  readonly standoff: number;
  readonly angleDeg: number;
  readonly embed: number;
}

const CLAMP_EXTRUSION_MATRIX: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

function clampSectionProfile(
  style: FrameClampStyle,
  rIn: number,
  thickness: number,
  earLength: number,
  zC: number,
  zMin: number,
): ProfileSegmentInput[] {
  const rOut = rIn + thickness;
  const xRight = rOut + earLength;
  const xLeft = style === 'u-strap' ? -(rOut + earLength) : -rOut;

  const segs: ProfileSegmentInput[] = [];
  // Right mounting foot outer perimeter (CCW)
  segs.push({ kind: 'line', start: [rIn, zMin] });
  segs.push({ kind: 'line', start: [xRight, zMin] });
  segs.push({ kind: 'line', start: [xRight, thickness] });
  segs.push({ kind: 'line', start: [rOut, thickness] });
  // Outer semicircular arch (CCW around [0, zC], starting at [rOut, zC] which closes the right leg)
  segs.push({ kind: 'arc', start: [rOut, zC], center: [0, zC], direction: 'ccw' });
  // Left side descending from [-rOut, zC]
  if (style === 'u-strap') {
    segs.push({ kind: 'line', start: [-rOut, zC] });
    segs.push({ kind: 'line', start: [-rOut, thickness] });
    segs.push({ kind: 'line', start: [xLeft, thickness] });
    segs.push({ kind: 'line', start: [xLeft, zMin] });
  } else {
    segs.push({ kind: 'line', start: [-rOut, zC] });
    segs.push({ kind: 'line', start: [-rOut, zMin] });
  }
  // Inner saddle profile hugging the tube (CW concave arch around [0, zC])
  segs.push({ kind: 'line', start: [-rIn, zMin] });
  segs.push({ kind: 'arc', start: [-rIn, zC], center: [0, zC], direction: 'cw' });
  segs.push({ kind: 'line', start: [rIn, zC] });
  return segs;
}

/**
 * Build an exact watertight B-rep bolted U-strap or P-clip tube clamp solid on `frame` (#2833).
 */
export function buildFrameClampSolid(
  frame: EnclosureFaceFrame,
  params: FrameClampParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  fail = resolveFrameFail(fail, 'frame-clamp');
  assertFrameObject(frame, 'frame-clamp', fail);
  assertFrameSpecObject<FrameClampParams>(params, 'frame-clamp', fail);
  at = resolveFrameTag(at, 'clamp', 'frame-clamp', fail);
  const {
    center,
    style,
    tubeDiameter,
    bandWidth,
    thickness,
    earLength,
    boltHoleDiameter,
    standoff,
    angleDeg,
    embed,
  } = params;

  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'frame-clamp center must be finite [u, v] coordinates');
  }
  if (style !== 'u-strap' && style !== 'p-clip') {
    fail('PARAMETER', `frame-clamp style must be u-strap or p-clip (got ${fmtVal(style)})`);
  }
  if (!Number.isFinite(tubeDiameter) || tubeDiameter < 6) fail('PARAMETER', 'frame-clamp tubeDiameter must be a finite number at least 6 mm');
  if (!Number.isFinite(bandWidth) || bandWidth < 4) fail('PARAMETER', 'frame-clamp bandWidth must be a finite number at least 4 mm');
  if (!Number.isFinite(thickness) || thickness < 1) fail('PARAMETER', 'frame-clamp thickness must be a finite number at least 1 mm');
  if (!Number.isFinite(earLength) || earLength < 4) fail('PARAMETER', 'frame-clamp earLength must be a finite number at least 4 mm');
  if (!Number.isFinite(boltHoleDiameter) || boltHoleDiameter < 0) fail('PARAMETER', 'frame-clamp boltHoleDiameter must be a finite non-negative number');
  if (!Number.isFinite(standoff) || standoff < 0) fail('PARAMETER', 'frame-clamp standoff must be a finite non-negative number');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'frame-clamp angle must be a finite number');
  if (!Number.isFinite(embed) || embed < 0) fail('PARAMETER', 'frame-clamp embed must be a finite non-negative number');

  const rIn = tubeDiameter / 2;
  const rOut = rIn + thickness;
  const zC = rIn + standoff;
  if (!(zC >= thickness + 0.5)) {
    fail('PARAMETER', `frame-clamp thickness (${thickness} mm) must be at least 0.5 mm less than tube radius + standoff (${zC.toFixed(1)} mm)`);
  }

  const hasBolts = boltHoleDiameter > 1e-4;
  if (hasBolts) {
    if (!(boltHoleDiameter <= earLength - 2.0)) {
      fail('PARAMETER', `frame-clamp boltHoleDiameter (${boltHoleDiameter} mm) leaves less than 1 mm radial margin on earLength (${earLength} mm)`);
    }
    if (!(boltHoleDiameter <= bandWidth - 2.0)) {
      fail('PARAMETER', `frame-clamp boltHoleDiameter (${boltHoleDiameter} mm) leaves less than 1 mm radial margin on bandWidth (${bandWidth} mm)`);
    }
  }

  assertFramePlacement(frame, 'frame-clamp', fail);
  // Extrude the (u, z) cross-section symmetrically along v in [-bandWidth/2, +bandWidth/2].
  const section = clampSectionProfile(style, rIn, thickness, earLength, zC, -embed);
  const strapPrism = prismaticFromProfile({
    outer: section,
    from: -bandWidth / 2,
    height: bandWidth,
    tag: `${at}.strap`,
  });
  const strapRaw = brepFromPrismatic(strapPrism, { id: `${at}_strap_raw` });
  let local = transformBrep(strapRaw, { matrix: CLAMP_EXTRUSION_MATRIX, offset: ZERO_OFFSET });

  if (hasBolts) {
    const rBolt = boltHoleDiameter / 2;
    const boltOffsetU = rOut + earLength / 2;
    const boltCenters: XY[] = style === 'u-strap'
      ? [[boltOffsetU, 0], [-boltOffsetU, 0]]
      : [[boltOffsetU, 0]];
    for (let i = 0; i < boltCenters.length; i++) {
      const holePrism = prismaticFromProfile({
        outer: circleProfile(boltCenters[i], rBolt),
        from: -embed - 1,
        height: thickness + embed + 2,
        tag: `${at}.bolt${i}`,
      });
      const holeBrep = brepFromPrismatic(holePrism, { id: `${at}_bolt_${i}` });
      local = booleanAnalytic(local, holeBrep, 'difference', { id: `${at}_bolt_cut_${i}` });
    }
  }

  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const placed = transformBrep(local, placement);

  const check = checkBrep(placed, { strict: true });
  if (!check.valid || placed.bodies.length !== 1) {
    fail('GEOMETRY', `frame-clamp geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return placed;
}

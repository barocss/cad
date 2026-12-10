// Structural weldment bolted base plate / mounting foot builder (#2785).
//
// Builds an exact analytical rounded-rectangle plate with optional 4-bolt or 2-bolt anchor clearance holes
// placed flush on any planar frame-member or column end face.
import { checkBrep, type Brep } from '@barocss/cad/internal/part-kernel';
import { transformBrep } from '@barocss/cad/internal/part-kernel';
import type { XY } from '@barocss/cad/internal/part-kernel';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/internal/part-kernel';
import type { ProfileSegmentInput } from '@barocss/cad/internal/part-kernel';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/internal/part-kernel';

export type FrameBasePlateBoltPattern = '4-bolt' | '2-bolt' | 'none';

export interface FrameBasePlateParams {
  readonly center: XY;
  readonly width: number;
  readonly length: number;
  readonly thickness: number;
  readonly cornerRadius: number;
  readonly boltPattern: FrameBasePlateBoltPattern;
  readonly boltHoleDiameter: number;
  readonly boltMargin: number;
  readonly angleDeg: number;
  readonly embed: number;
}

function roundedRectOuter(width: number, length: number, cornerRadius: number): ProfileSegmentInput[] {
  const hw = width / 2;
  const hl = length / 2;
  const r = Math.max(0, cornerRadius);
  if (r <= 1e-4) {
    return [
      { kind: 'line', start: [-hw, -hl] },
      { kind: 'line', start: [hw, -hl] },
      { kind: 'line', start: [hw, hl] },
      { kind: 'line', start: [-hw, hl] },
    ];
  }
  return [
    { kind: 'line', start: [-hw + r, -hl] },
    { kind: 'arc', start: [hw - r, -hl], center: [hw - r, -hl + r], direction: 'ccw' },
    { kind: 'line', start: [hw, -hl + r] },
    { kind: 'arc', start: [hw, hl - r], center: [hw - r, hl - r], direction: 'ccw' },
    { kind: 'line', start: [hw - r, hl] },
    { kind: 'arc', start: [-hw + r, hl], center: [-hw + r, hl - r], direction: 'ccw' },
    { kind: 'line', start: [-hw, hl - r] },
    { kind: 'arc', start: [-hw, -hl + r], center: [-hw + r, -hl + r], direction: 'ccw' },
  ];
}

function circleHoleProfile(center: XY, radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [center[0] + radius, center[1]], center, direction: 'ccw' },
    { kind: 'arc', start: [center[0] - radius, center[1]], center, direction: 'ccw' },
  ];
}

/**
 * Build an exact watertight B-rep bolted base plate positioned on `frame` at `center` (#2785).
 */
export function buildFrameBasePlate(
  frame: EnclosureFaceFrame,
  params: FrameBasePlateParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  const {
    center,
    width,
    length,
    thickness,
    cornerRadius,
    boltPattern,
    boltHoleDiameter,
    boltMargin,
    angleDeg,
    embed,
  } = params;

  if (!(width >= 4)) fail('PARAMETER', 'frame-base-plate width must be at least 4 mm');
  if (!(length >= 4)) fail('PARAMETER', 'frame-base-plate length must be at least 4 mm');
  if (!(thickness >= 0.5)) fail('PARAMETER', 'frame-base-plate thickness must be at least 0.5 mm');
  if (cornerRadius < 0) fail('PARAMETER', 'frame-base-plate cornerRadius must be non-negative');
  if (cornerRadius > Math.min(width, length) / 2 - 0.1) {
    fail('PARAMETER', 'frame-base-plate cornerRadius must be less than half of the smaller plate dimension');
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'frame-base-plate angle must be a finite number');

  const holes: ProfileSegmentInput[][] = [];
  if (boltPattern !== 'none') {
    if (!(boltHoleDiameter >= 1)) {
      fail('PARAMETER', 'frame-base-plate boltHoleDiameter must be at least 1 mm');
    }
    const r = boltHoleDiameter / 2;
    if (!(boltMargin >= r + 0.5)) {
      fail('PARAMETER', `frame-base-plate boltMargin (${boltMargin} mm) must exceed bolt hole radius (${r} mm) by at least 0.5 mm`);
    }
    const bx = width / 2 - boltMargin;
    const by = length / 2 - boltMargin;
    if (boltPattern === '4-bolt') {
      if (!(bx > r + 0.25) || !(by > r + 0.25)) {
        fail('PARAMETER', 'frame-base-plate dimensions are too small for 4-bolt pattern at this boltMargin and boltHoleDiameter');
      }
      const centers: readonly XY[] = [
        [-bx, -by],
        [bx, -by],
        [bx, by],
        [-bx, by],
      ];
      for (const c of centers) {
        holes.push(circleHoleProfile(c, r));
      }
    } else {
      // '2-bolt': 2 opposite anchor holes centered along the wider dimension.
      if (width >= length) {
        if (!(bx > r + 0.25) || length / 2 <= r + 0.5) {
          fail('PARAMETER', 'frame-base-plate dimensions are too small for 2-bolt pattern at this boltMargin and boltHoleDiameter');
        }
        holes.push(circleHoleProfile([-bx, 0], r));
        holes.push(circleHoleProfile([bx, 0], r));
      } else {
        if (!(by > r + 0.25) || width / 2 <= r + 0.5) {
          fail('PARAMETER', 'frame-base-plate dimensions are too small for 2-bolt pattern at this boltMargin and boltHoleDiameter');
        }
        holes.push(circleHoleProfile([0, -by], r));
        holes.push(circleHoleProfile([0, by], r));
      }
    }
  }

  const outer = roundedRectOuter(width, length, cornerRadius);
  const prism = prismaticFromProfile({
    outer,
    ...(holes.length ? { holes } : {}),
    from: -embed,
    height: thickness + embed,
    tag: `${at}.plate`,
    names: {
      bottom: `${at}.seat`,
      top: `${at}.face`,
    },
  });
  const localBrep = brepFromPrismatic(prism, { id: `${at}_base_plate` });
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const placed = transformBrep(localBrep, placement);
  const check = checkBrep(placed, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `frame-base-plate geometry is invalid: ${check.issues[0]}`);
  }
  return placed;
}

import {
  assertFrameObject,
  assertFramePlacement,
  assertFrameSpecObject,
  circleHoleProfile,
  fmtVal,
  resolveFrameFail,
  resolveFrameTag,
} from './profile-helpers.js';
// Structural weldment bolted base plate / mounting foot builder (#2785).
//
// Builds an exact analytical rounded-rectangle plate with optional 4-bolt or 2-bolt anchor clearance holes
// placed flush on any planar frame-member or column end face.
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

/**
 * Build an exact watertight B-rep bolted base plate positioned on `frame` at `center` (#2785).
 */
export function buildFrameBasePlate(
  frame: EnclosureFaceFrame,
  params: FrameBasePlateParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  fail = resolveFrameFail(fail, 'frame-base-plate');
  assertFrameObject(frame, 'frame-base-plate', fail);
  assertFrameSpecObject<FrameBasePlateParams>(params, 'frame-base-plate', fail);
  at = resolveFrameTag(at, 'base_plate', 'frame-base-plate', fail);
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

  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'frame-base-plate center must be finite [u, v] coordinates');
  }
  if (!Number.isFinite(width) || width < 4) fail('PARAMETER', 'frame-base-plate width must be a finite number at least 4 mm');
  if (!Number.isFinite(length) || length < 4) fail('PARAMETER', 'frame-base-plate length must be a finite number at least 4 mm');
  if (!Number.isFinite(thickness) || thickness < 0.5) fail('PARAMETER', 'frame-base-plate thickness must be a finite number at least 0.5 mm');
  if (!Number.isFinite(cornerRadius) || cornerRadius < 0) fail('PARAMETER', 'frame-base-plate cornerRadius must be a finite non-negative number');
  if (cornerRadius > Math.min(width, length) / 2 - 0.1) {
    fail('PARAMETER', 'frame-base-plate cornerRadius must be less than half of the smaller plate dimension');
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'frame-base-plate angle must be a finite number');
  if (!Number.isFinite(embed) || embed < 0) fail('PARAMETER', 'frame-base-plate embed must be a finite non-negative number');
  if (boltPattern !== '4-bolt' && boltPattern !== '2-bolt' && boltPattern !== 'none') {
    fail('PARAMETER', `frame-base-plate boltPattern must be 4-bolt, 2-bolt, or none (got ${fmtVal(boltPattern)})`);
  }

  const holes: ProfileSegmentInput[][] = [];
  if (boltPattern !== 'none') {
    if (!Number.isFinite(boltHoleDiameter) || boltHoleDiameter < 1) {
      fail('PARAMETER', 'frame-base-plate boltHoleDiameter must be a finite number at least 1 mm');
    }
    const r = boltHoleDiameter / 2;
    if (!Number.isFinite(boltMargin) || boltMargin < r + 0.5) {
      fail('PARAMETER', `frame-base-plate boltMargin (${boltMargin} mm) must exceed bolt hole radius (${r} mm) by at least 0.5 mm`);
    }
    const bx = width / 2 - boltMargin;
    const by = length / 2 - boltMargin;
    if (boltPattern === '4-bolt') {
      if (!(bx > r + 0.25) || !(by > r + 0.25)) {
        fail('PARAMETER', 'frame-base-plate dimensions are too small for 4-bolt pattern at this boltMargin and boltHoleDiameter');
      }
      if (cornerRadius > 0) {
        const dx = Math.max(0, bx - (width / 2 - cornerRadius));
        const dy = Math.max(0, by - (length / 2 - cornerRadius));
        const clearanceToCornerArc = cornerRadius - Math.hypot(dx, dy);
        if (clearanceToCornerArc < r + 0.5) {
          fail(
            'PARAMETER',
            `frame-base-plate cornerRadius (${cornerRadius} mm) interferes with 4-bolt holes at boltMargin=${boltMargin} mm and boltHoleDiameter=${boltHoleDiameter} mm`,
          );
        }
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
  assertFramePlacement(frame, 'frame-base-plate', fail);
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

import {
  assertFrameObject,
  assertFramePlacement,
  assertFrameSpecObject,
  circleHoleProfile,
  fmtVal,
  resolveFrameFail,
  resolveFrameTag,
} from './profile-helpers.js';
// Structural weldment lifting lug / mounting ear & twin clevis bracket builder (#2801).
//
// Builds exact analytical B-rep rounded-tip mounting lugs (single ear or twin-ear clevis bracket with
// welded base strap) with coaxial pin through-bores placed flush on any planar structural member face.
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

export type FrameLugStyle = 'single' | 'clevis';

export interface FrameLugParams {
  readonly center: XY;
  readonly style: FrameLugStyle;
  readonly width: number;
  readonly height: number;
  readonly thickness: number;
  readonly holeDiameter: number;
  readonly clevisGap: number;
  readonly angleDeg: number;
  readonly embed: number;
}

export interface FrameLugBuildResult {
  readonly ears: readonly Brep[];
  readonly basePad: Brep | null;
}

const LUG_EAR_MATRIX: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

function roundedEarOuter(width: number, height: number, zMin: number): ProfileSegmentInput[] {
  const rTip = width / 2;
  return [
    { kind: 'line', start: [-rTip, zMin] },
    { kind: 'line', start: [rTip, zMin] },
    { kind: 'arc', start: [rTip, height], center: [0, height], direction: 'ccw' },
    { kind: 'line', start: [-rTip, height] },
  ];
}

function roundedBasePadProfile(w: number, l: number, r: number): ProfileSegmentInput[] {
  const hw = w / 2;
  const hl = l / 2;
  const cr = Math.min(r, hw - 0.1, hl - 0.1);
  if (cr <= 1e-4) {
    return [
      { kind: 'line', start: [-hw, -hl] },
      { kind: 'line', start: [hw, -hl] },
      { kind: 'line', start: [hw, hl] },
      { kind: 'line', start: [-hw, hl] },
    ];
  }
  return [
    { kind: 'line', start: [-hw + cr, -hl] },
    { kind: 'arc', start: [hw - cr, -hl], center: [hw - cr, -hl + cr], direction: 'ccw' },
    { kind: 'line', start: [hw, -hl + cr] },
    { kind: 'arc', start: [hw, hl - cr], center: [hw - cr, hl - cr], direction: 'ccw' },
    { kind: 'line', start: [hw - cr, hl] },
    { kind: 'arc', start: [-hw + cr, hl], center: [-hw + cr, hl - cr], direction: 'ccw' },
    { kind: 'line', start: [-hw, hl - cr] },
    { kind: 'arc', start: [-hw, -hl + cr], center: [-hw + cr, -hl + cr], direction: 'ccw' },
  ];
}

/**
 * Build exact watertight B-rep lifting lug / twin clevis mounting bracket solids on `frame` (#2801).
 */
export function buildFrameLugSolids(
  frame: EnclosureFaceFrame,
  params: FrameLugParams,
  at: string,
  fail: EnclosureFail,
): FrameLugBuildResult {
  fail = resolveFrameFail(fail, 'frame-lug');
  assertFrameObject(frame, 'frame-lug', fail);
  assertFrameSpecObject<FrameLugParams>(params, 'frame-lug', fail);
  at = resolveFrameTag(at, 'lug', 'frame-lug', fail);
  const {
    center,
    style,
    width,
    height,
    thickness,
    holeDiameter,
    clevisGap,
    angleDeg,
    embed,
  } = params;

  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'frame-lug center must be finite [u, v] coordinates');
  }
  if (style !== 'single' && style !== 'clevis') {
    fail('PARAMETER', `frame-lug style must be single or clevis (got ${fmtVal(style)})`);
  }
  if (!Number.isFinite(width) || width < 6) fail('PARAMETER', 'frame-lug width must be a finite number at least 6 mm');
  if (!Number.isFinite(height) || height < 4) fail('PARAMETER', 'frame-lug height must be a finite number at least 4 mm');
  if (!Number.isFinite(thickness) || thickness < 1) fail('PARAMETER', 'frame-lug thickness must be a finite number at least 1 mm');
  if (!Number.isFinite(holeDiameter) || holeDiameter < 1) fail('PARAMETER', 'frame-lug holeDiameter must be a finite number at least 1 mm');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'frame-lug angle must be a finite number');
  if (!Number.isFinite(embed) || embed < 0) fail('PARAMETER', 'frame-lug embed must be a finite non-negative number');

  const rTip = width / 2;
  const rHole = holeDiameter / 2;
  if (!(rHole <= rTip - 1)) {
    fail('PARAMETER', `frame-lug holeDiameter (${holeDiameter} mm) leaves less than 1 mm radial wall around width (${width} mm)`);
  }
  if (!(height >= rHole + 1.5)) {
    fail('PARAMETER', `frame-lug height (${height} mm) must exceed pin hole radius (${rHole} mm) by at least 1.5 mm`);
  }
  if (style === 'clevis' && (!Number.isFinite(clevisGap) || clevisGap < 2)) {
    fail('PARAMETER', 'frame-lug clevisGap must be a finite number at least 2 mm in clevis style');
  }

  assertFramePlacement(frame, 'frame-lug', fail);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const holes = [circleHoleProfile([0, height], rHole)];

  const makeEar = (vFrom: number, zMin: number, suffix: string): Brep => {
    const outer = roundedEarOuter(width, height, zMin);
    const prism = prismaticFromProfile({
      outer,
      holes,
      from: vFrom,
      height: thickness,
      tag: `${at}.${suffix}`,
    });
    const raw = brepFromPrismatic(prism, { id: `${at}_${suffix}_raw` });
    const local = transformBrep(raw, { matrix: LUG_EAR_MATRIX, offset: ZERO_OFFSET });
    const placed = transformBrep(local, placement);
    const check = checkBrep(placed, { strict: true });
    if (!check.valid) fail('GEOMETRY', `frame-lug ear geometry is invalid: ${check.issues[0]}`);
    return placed;
  };

  if (style === 'single') {
    const ear = makeEar(-thickness / 2, -embed, 'lug');
    return { ears: [ear], basePad: null };
  }

  // Twin clevis bracket: two symmetric parallel ears united on a flush rectangular weld base strap.
  const baseThick = Math.min(thickness, Math.max(2, Math.min(5, height - rHole - 1.2)));
  const earEmbed = Math.min(0.4, baseThick * 0.35);
  const ear1 = makeEar(clevisGap / 2, baseThick - earEmbed, 'ear1');
  const ear2 = makeEar(-(clevisGap / 2 + thickness), baseThick - earEmbed, 'ear2');

  const padMargin = 2.5;
  const padWidth = width + 2 * padMargin;
  const padSpan = clevisGap + 2 * thickness + 2 * padMargin;
  const padPrism = prismaticFromProfile({
    outer: roundedBasePadProfile(padWidth, padSpan, 2),
    from: -embed,
    height: baseThick + embed,
    tag: `${at}.clevis_base`,
  });
  const padLocal = brepFromPrismatic(padPrism, { id: `${at}_clevis_base` });
  const padPlaced = transformBrep(padLocal, placement);
  const padCheck = checkBrep(padPlaced, { strict: true });
  if (!padCheck.valid) fail('GEOMETRY', `frame-lug clevis base geometry is invalid: ${padCheck.issues[0]}`);

  return { ears: [ear1, ear2], basePad: padPlaced };
}

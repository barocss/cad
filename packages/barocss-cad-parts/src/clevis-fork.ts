import { circleOriginProfile as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric DIN 71752 / ISO 8140 Clevis Fork (U-yoke rod end) (#2911).
//
// Builds an exact watertight analytical B-rep clevis fork seated cleanly on Z = 0:
// - Rounded-tip U-yoke extending along +X from X = 0 to X = forkLength
// - Milled mating tang slot (slotWidth x slotDepth) opening at the +X fork end
// - Transverse clevis pin bore along Y through both fork cheeks at the rounded ear center
// - Coaxial cylindrical rear shank along -X (solid male stud when rodBoreDiameter = 0,
//   or DIN 71752 female internal rod bore when rodBoreDiameter > 0)
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad/plugin';

export interface ClevisForkSpec {
  readonly forkLength: number;
  readonly forkWidth: number;
  readonly forkHeight: number;
  readonly slotWidth: number;
  readonly slotDepth: number;
  readonly pinBoreDiameter: number;
  readonly shankDiameter: number;
  readonly shankLength: number;
  readonly rodBoreDiameter: number;
  readonly rodBoreDepth: number;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Right-handed +90° about X: (u, v, w) -> (u, -w, v) maps 2D (X, Z) ear profile extruded along [-W/2, W/2] to (X, Y, Z).
const XZ_PROFILE_TO_Y_EXTRUSION_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

// Right-handed -90° about X: (u, v, w) -> (u, w, -v) aligns a Z-extruded cylinder along the Y axis.
const Z_CYLINDER_TO_Y_AXIS_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, 1,
  0, -1, 0,
];

// Right-handed cyclic permutation: (u, v, w) -> (w, u, v) aligns a Z-extruded cylinder along the X axis.
const Z_CYLINDER_TO_X_AXIS_MATRIX: Matrix3x3 = [
  0, 0, 1,
  1, 0, 0,
  0, 1, 0,
];

const ZERO_OFFSET: readonly [number, number, number] = [0, 0, 0];

function rectProfile(x0: number, y0: number, x1: number, y1: number): ProfileSegmentInput[] {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function roundedYokeProfile(forkLength: number, forkHeight: number, zCenter: number): ProfileSegmentInput[] {
  const earR = forkHeight / 2;
  const xPin = forkLength - earR;
  const zBot = zCenter - earR;
  const zTop = zCenter + earR;
  // Counter-clockwise closed loop in (X, Z): flat rear face at X = 0, rounded semicircular tip at +X.
  const segs: ProfileSegmentInput[] = [
    { kind: 'line', start: [0, zBot] },
    { kind: 'line', start: [xPin, zBot] },
    { kind: 'arc', start: [xPin, zBot], center: [xPin, zCenter], direction: 'ccw' },
  ];
  // Wait: prismaticFromProfile arc segment connects `start` to the next segment's `start`!
  // Let's make the exact segment starts unambiguous:
  //   0: line from [0, zBot] -> [xPin, zBot]
  //   1: arc  from [xPin, zBot] -> [xPin, zTop] (CCW around [xPin, zCenter])
  //   2: line from [xPin, zTop] -> [0, zTop]
  //   3: line from [0, zTop] -> [0, zBot]
  segs.length = 0;
  segs.push(
    { kind: 'line', start: [0, zBot] },
    { kind: 'arc', start: [xPin, zBot], center: [xPin, zCenter], direction: 'ccw' },
    { kind: 'line', start: [xPin, zTop] },
    { kind: 'line', start: [0, zTop] },
  );
  return segs;
}

/**
 * Build an exact watertight analytical B-rep DIN 71752 / ISO 8140 clevis fork seated on Z = 0 (#2911).
 */
export function buildClevisFork(
  spec: ClevisForkSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    forkLength,
    forkWidth,
    forkHeight,
    slotWidth,
    slotDepth,
    pinBoreDiameter,
    shankDiameter,
    shankLength,
    rodBoreDiameter,
    rodBoreDepth,
  } = spec;

  assertFinitePartFields(
    'clevis-fork',
    {
      forkLength,
      forkWidth,
      forkHeight,
      slotWidth,
      slotDepth,
      pinBoreDiameter,
      shankDiameter,
      shankLength,
      rodBoreDiameter,
      rodBoreDepth,
    },
    fail,
  );
  if (!(forkLength >= 16)) fail('PARAMETER', 'clevis-fork forkLength must be at least 16 mm');
  if (!(forkWidth >= 8)) fail('PARAMETER', 'clevis-fork forkWidth must be at least 8 mm');
  if (!(forkHeight >= 8)) fail('PARAMETER', 'clevis-fork forkHeight must be at least 8 mm');
  if (!(slotWidth >= 3)) fail('PARAMETER', 'clevis-fork slotWidth must be at least 3 mm');
  if (slotWidth > forkWidth - 3) {
    fail('PARAMETER', `clevis-fork slotWidth (${slotWidth} mm) leaves insufficient cheek wall inside forkWidth (${forkWidth} mm)`);
  }
  const earR = forkHeight / 2;
  if (forkLength <= earR + 4) {
    fail('PARAMETER', `clevis-fork forkLength (${forkLength} mm) must exceed forkHeight/2 + 4 mm (${(earR + 4).toFixed(1)} mm)`);
  }
  if (!(slotDepth >= earR + 2)) {
    fail('PARAMETER', `clevis-fork slotDepth (${slotDepth} mm) must reach past the clevis pin center (>= ${(earR + 2).toFixed(1)} mm)`);
  }
  const bridgeThickness = forkLength - slotDepth;
  if (bridgeThickness < 4) {
    fail('PARAMETER', `clevis-fork slotDepth (${slotDepth} mm) leaves insufficient yoke bridge behind slot (min 4 mm, got ${bridgeThickness.toFixed(1)} mm)`);
  }
  if (pinBoreDiameter < 0) fail('PARAMETER', 'clevis-fork pinBoreDiameter must be non-negative');
  if (pinBoreDiameter > 0) {
    if (pinBoreDiameter < 2) fail('PARAMETER', 'clevis-fork pinBoreDiameter must be at least 2 mm when enabled');
    const maxPin = Math.min(forkHeight - 3, (slotDepth - earR) * 2 + forkHeight - 4);
    if (pinBoreDiameter > maxPin) {
      fail('PARAMETER', `clevis-fork pinBoreDiameter (${pinBoreDiameter} mm) exceeds safe ear wall limit (${maxPin.toFixed(1)} mm)`);
    }
  }
  if (shankLength < 0) fail('PARAMETER', 'clevis-fork shankLength must be non-negative');
  if (shankLength > 0) {
    if (shankLength < 4) fail('PARAMETER', 'clevis-fork shankLength must be at least 4 mm when enabled');
    if (!(shankDiameter >= 6)) fail('PARAMETER', 'clevis-fork shankDiameter must be at least 6 mm');
  }
  if (rodBoreDiameter < 0) fail('PARAMETER', 'clevis-fork rodBoreDiameter must be non-negative');
  if (rodBoreDiameter > 0) {
    if (shankLength <= 0) {
      fail('PARAMETER', 'clevis-fork rodBoreDiameter requires a positive shankLength');
    }
    if (rodBoreDiameter < 2) fail('PARAMETER', 'clevis-fork rodBoreDiameter must be at least 2 mm when enabled');
    if (rodBoreDiameter > shankDiameter - 2.4) {
      fail('PARAMETER', `clevis-fork rodBoreDiameter (${rodBoreDiameter} mm) leaves insufficient shank wall (max ${(shankDiameter - 2.4).toFixed(1)} mm)`);
    }
    if (!(rodBoreDepth >= 3)) fail('PARAMETER', 'clevis-fork rodBoreDepth must be at least 3 mm when rod bore is enabled');
    const maxRodDepth = shankLength + bridgeThickness - 2;
    if (rodBoreDepth > maxRodDepth) {
      fail('PARAMETER', `clevis-fork rodBoreDepth (${rodBoreDepth} mm) breaks through the yoke slot bridge (max ${maxRodDepth.toFixed(1)} mm)`);
    }
  }

  const zCenter = Math.max(forkHeight, shankLength > 0 ? shankDiameter : 0) / 2;
  const xPin = forkLength - earR;
  const xSlotBack = forkLength - slotDepth;

  // 1. Rounded-tip U-yoke blank extruded symmetrically across Y = [-forkWidth/2, +forkWidth/2].
  const yokePrism = prismaticFromProfile({
    outer: roundedYokeProfile(forkLength, forkHeight, zCenter),
    from: -forkWidth / 2,
    height: forkWidth,
    tag: `${at}.yoke`,
  });
  let body: Brep = transformBrep(brepFromPrismatic(yokePrism, { id: `${at}_yoke` }), {
    matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
    offset: ZERO_OFFSET,
  });

  // 2. Coaxial cylindrical rear shank along -X (overlapping cleanly into the solid yoke bridge).
  if (shankLength > 0) {
    // Avoid exact tangent grazing when shankDiameter === forkWidth or forkHeight by applying a tiny radial safety offset only when strictly equal.
    const tangentEqual = Math.abs(shankDiameter - forkWidth) < 1e-4 || Math.abs(shankDiameter - forkHeight) < 1e-4;
    const effectiveShankDia = tangentEqual ? shankDiameter - 0.04 : shankDiameter;
    const overlap = Math.min(2, bridgeThickness * 0.4);
    const shankPrism = prismaticFromProfile({
      outer: circleProfile(effectiveShankDia / 2),
      from: -shankLength,
      height: shankLength + overlap,
      tag: `${at}.shank`,
    });
    const shankBrep = transformBrep(brepFromPrismatic(shankPrism, { id: `${at}_shank` }), {
      matrix: Z_CYLINDER_TO_X_AXIS_MATRIX,
      offset: [0, 0, zCenter],
    });
    body = booleanAnalytic(body, shankBrep, 'union', { id: `${at}_yoke_shank` });
  }

  // 3. Milled tang slot opening along +X through both top/bottom faces of the fork.
  const slotPrism = prismaticFromProfile({
    outer: rectProfile(xSlotBack, -slotWidth / 2, forkLength + 2, slotWidth / 2),
    from: zCenter - earR - 2,
    height: forkHeight + 4,
    tag: `${at}.slot`,
  });
  body = booleanAnalytic(
    body,
    brepFromPrismatic(slotPrism, { id: `${at}_slot` }),
    'difference',
    { id: `${at}_slot_cut` },
  );

  // 4. Transverse clevis pin bore along Y through both fork ears.
  if (pinBoreDiameter > 0) {
    const pinPrism = prismaticFromProfile({
      outer: circleProfile(pinBoreDiameter / 2),
      from: -(forkWidth / 2 + 2),
      height: forkWidth + 4,
      tag: `${at}.pin`,
    });
    const pinBrep = transformBrep(brepFromPrismatic(pinPrism, { id: `${at}_pin` }), {
      matrix: Z_CYLINDER_TO_Y_AXIS_MATRIX,
      offset: [xPin, 0, zCenter],
    });
    body = booleanAnalytic(body, pinBrep, 'difference', { id: `${at}_pin_cut` });
  }

  // 5. Optional female axial rod bore entering from the -X shank end face.
  if (rodBoreDiameter > 0 && shankLength > 0) {
    const borePrism = prismaticFromProfile({
      outer: circleProfile(rodBoreDiameter / 2),
      from: -shankLength - 2,
      height: rodBoreDepth + 2,
      tag: `${at}.rodBore`,
    });
    const boreBrep = transformBrep(brepFromPrismatic(borePrism, { id: `${at}_rod_bore` }), {
      matrix: Z_CYLINDER_TO_X_AXIS_MATRIX,
      offset: [0, 0, zCenter],
    });
    body = booleanAnalytic(body, boreBrep, 'difference', { id: `${at}_rod_bore_cut` });
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `clevis-fork geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}

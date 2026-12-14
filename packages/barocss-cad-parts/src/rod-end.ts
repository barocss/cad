import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric ISO 12240-4 Spherical Rod End Bearing / Heim Joint (#2975).
//
// Builds an exact watertight analytical B-rep rod end combining a G1-tangent forged eye & neck,
// a protruding double-beveled inner spherical ball race seated at Z = 0 with a coaxial through-bore,
// an optional hexagonal wrench collar, and either a male cylindrical stud shank or a female
// internally bored shank extending along +X.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export type RodEndShankStyle = 'male' | 'female';

export interface RodEndSpec {
  readonly shankStyle: RodEndShankStyle;
  readonly boreDiameter: number;
  readonly ballWidth: number;
  readonly headDiameter: number;
  readonly headThickness: number;
  readonly centerToEnd: number;
  readonly shankDiameter: number;
  readonly shankBoreDiameter: number;
  readonly shankBoreDepth: number;
  readonly wrenchFlat: number;
}

const IDENTITY_MAT: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 1, 0,
  0, 0, 1,
];

/** Maps local +Z -> world +X, local +Y -> world +Y, local +X -> world -Z (right-handed). */
const PLUS_X_FROM_Z: readonly [number, number, number, number, number, number, number, number, number] = [
  0, 0, 1,
  0, 1, 0,
  -1, 0, 0,
];

/** Revolve axis along Y in the 2D profile plane; transformed to Z via Z_FROM_REVOLVE_Y. */
const REVOLVE_Y_AXIS = { origin: [0, 0] as XY, direction: [0, 1] as XY };
const Z_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

function hexProfile(acrossFlats: number): ProfileSegmentInput[] {
  const r = acrossFlats / Math.sqrt(3);
  const segs: ProfileSegmentInput[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    segs.push({ kind: 'line', start: [r * Math.cos(a), r * Math.sin(a)] });
  }
  return segs;
}

function safeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, '_');
}

/**
 * Build an exact watertight analytical B-rep ISO 12240-4 Rod End (Heim Joint) seated at Z = 0 (#2975).
 */
export function buildRodEnd(
  spec: RodEndSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    shankStyle,
    boreDiameter,
    ballWidth,
    headDiameter,
    headThickness,
    centerToEnd,
    shankDiameter,
    shankBoreDiameter,
    shankBoreDepth,
    wrenchFlat,
  } = spec;

  if (shankStyle !== 'male' && shankStyle !== 'female') {
    fail('PARAMETER', `rod-end shankStyle must be male or female (got ${String(shankStyle)})`);
  }
  assertFinitePartFields(
    'rod-end',
    {
      boreDiameter,
      ballWidth,
      headDiameter,
      headThickness,
      centerToEnd,
      shankDiameter,
      shankBoreDiameter,
      shankBoreDepth,
      wrenchFlat,
    },
    fail,
  );
  if (!(boreDiameter >= 3)) fail('PARAMETER', 'rod-end boreDiameter must be at least 3 mm');
  if (!(headThickness >= 4)) fail('PARAMETER', 'rod-end headThickness must be at least 4 mm');
  if (!(ballWidth >= headThickness)) {
    fail('PARAMETER', `rod-end ballWidth (${ballWidth} mm) must be at least headThickness (${headThickness} mm)`);
  }
  if (!(headDiameter >= boreDiameter + 6)) {
    fail('PARAMETER', `rod-end headDiameter (${headDiameter} mm) must be at least 6 mm larger than boreDiameter (${boreDiameter} mm)`);
  }
  if (!(shankDiameter >= 4)) fail('PARAMETER', 'rod-end shankDiameter must be at least 4 mm');
  if (!(shankDiameter <= headDiameter - 2)) {
    fail('PARAMETER', `rod-end shankDiameter (${shankDiameter} mm) must be at least 2 mm narrower than headDiameter (${headDiameter} mm)`);
  }

  const rHead = headDiameter / 2;
  const rShank = shankDiameter / 2;
  const zMid = ballWidth / 2;

  if (!(centerToEnd >= rHead + 10)) {
    fail('PARAMETER', `rod-end centerToEnd (${centerToEnd} mm) must be at least headRadius + 10 mm (${(rHead + 10).toFixed(1)} mm)`);
  }
  if (wrenchFlat < 0) fail('PARAMETER', 'rod-end wrenchFlat must be >= 0');
  if (wrenchFlat > 0) {
    if (!(wrenchFlat >= shankDiameter + 1)) {
      fail('PARAMETER', `rod-end wrenchFlat (${wrenchFlat} mm) must be at least 1 mm wider than shankDiameter (${shankDiameter} mm)`);
    }
    if (!(wrenchFlat <= headDiameter * 0.96)) {
      fail('PARAMETER', `rod-end wrenchFlat (${wrenchFlat} mm) must not exceed 96% of headDiameter (${(headDiameter * 0.96).toFixed(1)} mm)`);
    }
  }

  if (shankStyle === 'female') {
    if (!(shankBoreDiameter >= 3)) fail('PARAMETER', 'rod-end shankBoreDiameter must be at least 3 mm in female style');
    if (!(shankBoreDiameter <= shankDiameter - 2.5)) {
      fail('PARAMETER', `rod-end shankBoreDiameter (${shankBoreDiameter} mm) leaves less than 1.25 mm radial wall in shankDiameter (${shankDiameter} mm)`);
    }
    if (!(shankBoreDepth >= 4)) fail('PARAMETER', 'rod-end shankBoreDepth must be at least 4 mm in female style');
    const maxBoreDepth = centerToEnd - rHead - 2;
    if (!(shankBoreDepth <= maxBoreDepth)) {
      fail('PARAMETER', `rod-end shankBoreDepth (${shankBoreDepth} mm) exceeds available shank length (${maxBoreDepth.toFixed(1)} mm)`);
    }
  }

  const tag = safeId(at);

  // 1. G1-tangent forged eye housing + tapered neck transition into the shank.
  const neckHalfY = Math.min(rHead * 0.62, Math.max(rShank * 0.92, wrenchFlat > 0 ? wrenchFlat * 0.44 : rShank * 0.92));
  const xNeckEnd = Math.min(centerToEnd - 4, rHead + Math.max(4, Math.min(7, (centerToEnd - rHead) * 0.25)));
  const dTan = Math.hypot(xNeckEnd, neckHalfY);
  const thetaTan = Math.atan2(neckHalfY, xNeckEnd) + Math.acos(Math.min(0.9999, rHead / dTan));
  const tx = rHead * Math.cos(thetaTan);
  const ty = rHead * Math.sin(thetaTan);

  const eyeNeckProfile: ProfileSegmentInput[] = [
    { kind: 'arc', start: [tx, ty], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [tx, -ty] },
    { kind: 'line', start: [xNeckEnd, -neckHalfY] },
    { kind: 'line', start: [xNeckEnd, neckHalfY] },
  ];
  let body = brepFromPrismatic(
    prismaticFromProfile({
      outer: eyeNeckProfile,
      from: zMid - headThickness / 2,
      height: headThickness,
      tag: `${tag}_eye`,
    }),
    { id: `${tag}_eye` },
  );

  // 2. Protruding double-beveled inner spherical ball race seated cleanly at Z = 0 .. ballWidth.
  const ballOD = Math.min(headDiameter - 2.6, Math.max(boreDiameter + 3.2, headDiameter * 0.66));
  const rBall = ballOD / 2;
  const bevel = Math.min(1.2, (ballOD - boreDiameter) * 0.22, (ballWidth - headThickness) * 0.45 + 0.35);
  const rFlat = Math.max(boreDiameter / 2 + 0.6, rBall - bevel);
  const ballSection: ProfileSegmentInput[] = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [rFlat, 0] },
    { kind: 'line', start: [rBall, bevel] },
    { kind: 'line', start: [rBall, ballWidth - bevel] },
    { kind: 'line', start: [rFlat, ballWidth] },
    { kind: 'line', start: [0, ballWidth] },
  ];
  const ballRevolved = revolveProfile({
    id: `${tag}_ball_rev`,
    profile: ballSection,
    axis: REVOLVE_Y_AXIS,
    angle: 360,
  });
  const ballBrep = transformBrep(ballRevolved, { matrix: Z_FROM_REVOLVE_Y, offset: [0, 0, 0] });
  const withBall = booleanAnalytic(body, ballBrep, 'union', { id: `${tag}_u_ball` });
  if (!withBall) fail('GEOMETRY', `${at}: failed to union spherical ball race with rod-end eye`);
  body = withBall;

  // 3. Cylindrical shank extending along +X from inside the eye neck to centerToEnd.
  const shankStartX = Math.max(rHead * 0.68, boreDiameter / 2 + 1.5);
  const shankLenTotal = centerToEnd - shankStartX;
  const shankRaw = brepFromPrismatic(
    prismaticFromProfile({
      outer: circleProfile([0, 0], rShank),
      from: 0,
      height: shankLenTotal,
      tag: `${tag}_shank`,
    }),
    { id: `${tag}_shank` },
  );
  const shankBrep = transformBrep(shankRaw, { matrix: PLUS_X_FROM_Z, offset: [shankStartX, 0, zMid] });
  const withShank = booleanAnalytic(body, shankBrep, 'union', { id: `${tag}_u_shank` });
  if (!withShank) fail('GEOMETRY', `${at}: failed to union rod-end shank`);
  body = withShank;

  // 4. Optional hexagonal wrench collar at the neck-to-shank junction.
  if (wrenchFlat > 0) {
    const hexLen = Math.min(Math.max(4, shankDiameter * 0.55), Math.max(3, (centerToEnd - xNeckEnd) * 0.42));
    const hexStartX = Math.max(rHead + 1.5, xNeckEnd - 1.5);
    if (hexStartX + hexLen <= centerToEnd - 1.5) {
      const hexRaw = brepFromPrismatic(
        prismaticFromProfile({
          outer: hexProfile(wrenchFlat),
          from: 0,
          height: hexLen,
          tag: `${tag}_hex`,
        }),
        { id: `${tag}_hex` },
      );
      const hexBrep = transformBrep(hexRaw, { matrix: PLUS_X_FROM_Z, offset: [hexStartX, 0, zMid] });
      const withHex = booleanAnalytic(body, hexBrep, 'union', { id: `${tag}_u_hex` });
      if (!withHex) fail('GEOMETRY', `${at}: failed to union hex wrench collar`);
      body = withHex;
    }
  }

  // 5. Female style: subtract coaxial tapped blind bore from the +X shank end.
  if (shankStyle === 'female') {
    const boreStart = centerToEnd - shankBoreDepth;
    const femaleCutterRaw = brepFromPrismatic(
      prismaticFromProfile({
        outer: circleProfile([0, 0], shankBoreDiameter / 2),
        from: 0,
        height: shankBoreDepth + 2,
        tag: `${tag}_fbore`,
      }),
      { id: `${tag}_fbore` },
    );
    const femaleCutter = transformBrep(femaleCutterRaw, { matrix: PLUS_X_FROM_Z, offset: [boreStart, 0, zMid] });
    const withFemaleBore = booleanAnalytic(body, femaleCutter, 'difference', { id: `${tag}_d_fbore` });
    if (!withFemaleBore) fail('GEOMETRY', `${at}: failed to cut female shank bore`);
    body = withFemaleBore;
  }

  // 6. Final coaxial eye through-bore along Z cutting cleanly through ball & eye housing.
  const eyeBoreCutter = brepFromPrismatic(
    prismaticFromProfile({
      outer: circleProfile([0, 0], boreDiameter / 2),
      from: -2,
      height: ballWidth + 4,
      tag: `${tag}_eyebore`,
    }),
    { id: `${tag}_eyebore` },
  );
  const finalBody = booleanAnalytic(body, eyeBoreCutter, 'difference', { id: `${tag}_d_eyebore` });
  if (!finalBody) fail('GEOMETRY', `${at}: failed to cut coaxial rod-end eye bore`);

  // Verify watertight strict B-rep integrity.
  const check = checkBrep(finalBody, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `${at}: rod-end B-rep check failed: ${check.issues.join('; ')}`);
  }

  return transformBrep(finalBody, { matrix: IDENTITY_MAT, offset: [0, 0, 0] });
}

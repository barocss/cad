import { assertFinitePartFields } from './part-validation.js';
// Parametric Lovejoy / Rotex Curved-Jaw Spider Coupling Hub (#2925).
//
// Builds an exact watertight analytical B-rep jaw coupling hub seated on Z = 0:
// - Full-diameter cylindrical hub machined down from Z = 0 to Z = hubLength + jawHeight
// - 3 or 4 axial interlocking annular-sector drive jaws milled cleanly flush with the hub OD
// - Central elastomer-spider clearance pocket (jawInnerDiameter) above Z = hubLength
// - Coaxial shaft bore with optional rectangular shaft keyway
// - Optional radial set-screw bore through the hub wall into the shaft bore
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad/plugin';

export interface JawCouplingSpec {
  readonly outerDiameter: number;
  readonly hubLength: number;
  readonly jawHeight: number;
  readonly jawCount: number;
  readonly jawInnerDiameter: number;
  readonly jawFillRatio: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
  readonly setScrewDiameter: number;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Right-handed cyclic permutation: (u, v, w) -> (w, u, v) maps Z-extruded cylinder onto the +X axis.
const Z_AXIS_TO_X_AXIS_MATRIX: Matrix3x3 = [
  0, 0, 1,
  1, 0, 0,
  0, 1, 0,
];

function circleProfile(radius: number, direction: 'ccw' | 'cw' = 'ccw'): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [radius, 0], center: [0, 0], direction },
    { kind: 'arc', start: [-radius, 0], center: [0, 0], direction },
  ];
}

function keyedBoreSegmentsCW(boreRadius: number, keyWidth: number, keyDepth: number): ProfileSegmentInput[] {
  const halfW = keyWidth / 2;
  const yInt = Math.sqrt(boreRadius * boreRadius - halfW * halfW);
  const yTop = boreRadius + keyDepth;
  // Each segment connects `start` to the next segment's `start` in CW order around the bore hole:
  //   0: line [-halfW, yInt] -> [-halfW, yTop]
  //   1: line [-halfW, yTop] -> [+halfW, yTop]
  //   2: line [+halfW, yTop] -> [+halfW, yInt]
  //   3: arc  [+halfW, yInt] -> [0, -boreRadius] (CW)
  //   4: arc  [0, -boreRadius] -> [-halfW, yInt] (CW)
  return [
    { kind: 'line', start: [-halfW, yInt] },
    { kind: 'line', start: [-halfW, yTop] },
    { kind: 'line', start: [halfW, yTop] },
    { kind: 'arc', start: [halfW, yInt], center: [0, 0], direction: 'cw' },
    { kind: 'arc', start: [0, -boreRadius], center: [0, 0], direction: 'cw' },
  ];
}

function annularSectorProfile(rIn: number, rOut: number, a0: number, a1: number): ProfileSegmentInput[] {
  const c0 = Math.cos(a0), s0 = Math.sin(a0);
  const c1 = Math.cos(a1), s1 = Math.sin(a1);
  // CCW annular sector:
  //   0: line [rIn*c0, rIn*s0] -> [rOut*c0, rOut*s0]
  //   1: arc  [rOut*c0, rOut*s0] -> [rOut*c1, rOut*s1] (CCW)
  //   2: line [rOut*c1, rOut*s1] -> [rIn*c1, rIn*s1]
  //   3: arc  [rIn*c1, rIn*s1] -> [rIn*c0, rIn*s0] (CW)
  return [
    { kind: 'line', start: [rIn * c0, rIn * s0] },
    { kind: 'arc', start: [rOut * c0, rOut * s0], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [rOut * c1, rOut * s1] },
    { kind: 'arc', start: [rIn * c1, rIn * s1], center: [0, 0], direction: 'cw' },
  ];
}

/**
 * Build an exact watertight analytical B-rep Lovejoy / Rotex jaw coupling hub seated on Z = 0 (#2925).
 */
export function buildJawCoupling(
  spec: JawCouplingSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    outerDiameter,
    hubLength,
    jawHeight,
    jawCount,
    jawInnerDiameter,
    jawFillRatio,
    boreDiameter,
    keywayWidth,
    keywayDepth,
    setScrewDiameter,
  } = spec;

  assertFinitePartFields(
    'jaw-coupling',
    {
      outerDiameter,
      hubLength,
      jawHeight,
      jawCount,
      jawInnerDiameter,
      jawFillRatio,
      boreDiameter,
      keywayWidth,
      keywayDepth,
      setScrewDiameter,
    },
    fail,
  );
  if (!(outerDiameter >= 18)) fail('PARAMETER', 'jaw-coupling outerDiameter must be at least 18 mm');
  if (!(hubLength >= 6)) fail('PARAMETER', 'jaw-coupling hubLength must be at least 6 mm');
  if (!(jawHeight >= 4)) fail('PARAMETER', 'jaw-coupling jawHeight must be at least 4 mm');
  if (!Number.isInteger(jawCount) || jawCount < 2 || jawCount > 6) {
    fail('PARAMETER', 'jaw-coupling jawCount must be an integer between 2 and 6');
  }
  if (!(jawInnerDiameter >= 6)) fail('PARAMETER', 'jaw-coupling jawInnerDiameter must be at least 6 mm');
  if (jawInnerDiameter > outerDiameter - 5) {
    fail('PARAMETER', `jaw-coupling jawInnerDiameter (${jawInnerDiameter} mm) leaves insufficient radial jaw wall inside outerDiameter (${outerDiameter} mm)`);
  }
  if (!Number.isFinite(jawFillRatio) || jawFillRatio < 0.25 || jawFillRatio > 0.65) {
    fail('PARAMETER', 'jaw-coupling jawFillRatio must be between 0.25 and 0.65');
  }
  if (boreDiameter < 0) fail('PARAMETER', 'jaw-coupling boreDiameter must be non-negative');
  if (boreDiameter > 0) {
    if (boreDiameter < 3) fail('PARAMETER', 'jaw-coupling boreDiameter must be at least 3 mm when enabled');
    const maxBore = Math.min(jawInnerDiameter - 1.5, outerDiameter - 6);
    if (boreDiameter > maxBore) {
      fail('PARAMETER', `jaw-coupling boreDiameter (${boreDiameter} mm) exceeds safe hub/jaw inner limit (max ${maxBore.toFixed(1)} mm)`);
    }
  }
  const hasKeyway = boreDiameter > 0 && keywayWidth > 0 && keywayDepth > 0;
  if (keywayWidth < 0 || keywayDepth < 0) fail('PARAMETER', 'jaw-coupling keyway dimensions must be non-negative');
  if (hasKeyway) {
    if (keywayWidth < 1.5 || keywayWidth >= boreDiameter - 1.2) {
      fail('PARAMETER', `jaw-coupling keywayWidth (${keywayWidth} mm) is invalid for boreDiameter ${boreDiameter} mm`);
    }
    if (boreDiameter / 2 + keywayDepth > Math.min(jawInnerDiameter, outerDiameter) / 2 - 1.2) {
      fail('PARAMETER', `jaw-coupling keywayDepth (${keywayDepth} mm) breaks through hub/spider pocket wall`);
    }
  }
  if (setScrewDiameter < 0) fail('PARAMETER', 'jaw-coupling setScrewDiameter must be non-negative');
  if (setScrewDiameter > 0) {
    if (setScrewDiameter < 2) fail('PARAMETER', 'jaw-coupling setScrewDiameter must be at least 2 mm when enabled');
    if (setScrewDiameter > hubLength - 2.4) {
      fail('PARAMETER', `jaw-coupling setScrewDiameter (${setScrewDiameter} mm) exceeds safe hubLength (${hubLength} mm)`);
    }
  }

  const rOut = outerDiameter / 2;
  const rJawIn = jawInnerDiameter / 2;
  const totalHeight = hubLength + jawHeight;

  // 1. Full-height turned blank with native shaft bore (+ optional keyway) carved as exact hole loop.
  const holes: ProfileSegmentInput[][] = [];
  if (boreDiameter > 0) {
    holes.push(
      hasKeyway
        ? keyedBoreSegmentsCW(boreDiameter / 2, keywayWidth, keywayDepth)
        : circleProfile(boreDiameter / 2, 'cw'),
    );
  }
  const blankPrism = prismaticFromProfile({
    outer: circleProfile(rOut, 'ccw'),
    ...(holes.length ? { holes } : {}),
    from: 0,
    height: totalHeight,
    tag: `${at}.hub`,
  });
  let body: Brep = brepFromPrismatic(blankPrism, { id: `${at}_hub` });

  // 2. Mill central spider pocket from Z = hubLength to top.
  const pocketPrism = prismaticFromProfile({
    outer: circleProfile(rJawIn, 'ccw'),
    from: hubLength,
    height: jawHeight + 2,
    tag: `${at}.spider_pocket`,
  });
  body = booleanAnalytic(body, brepFromPrismatic(pocketPrism, { id: `${at}_pocket` }), 'difference', { id: `${at}_pocket_cut` });

  // 3. Mill `jawCount` radial inter-jaw gaps so the remaining jaws are flush with the hub OD.
  const pitch = (2 * Math.PI) / jawCount;
  const gapAngle = pitch * (1 - jawFillRatio);
  const rCutIn = Math.max(1, rJawIn - 2.5);
  const rCutOut = rOut + 3;
  for (let i = 0; i < jawCount; i++) {
    const centerAngle = i * pitch + pitch / 2;
    const a0 = centerAngle - gapAngle / 2;
    const a1 = centerAngle + gapAngle / 2;
    const gapPrism = prismaticFromProfile({
      outer: annularSectorProfile(rCutIn, rCutOut, a0, a1),
      from: hubLength,
      height: jawHeight + 2,
      tag: `${at}.gap_${i}`,
    });
    body = booleanAnalytic(body, brepFromPrismatic(gapPrism, { id: `${at}_gap_${i}` }), 'difference', { id: `${at}_gap_cut_${i}` });
  }

  // 4. Optional radial set-screw bore through the hub wall along +X (into the shaft bore at Z = hubLength / 2).
  if (setScrewDiameter > 0) {
    const startX = boreDiameter > 0 ? Math.max(0, boreDiameter / 2 - 1.5) : rOut * 0.25;
    const screwPrism = prismaticFromProfile({
      outer: circleProfile(setScrewDiameter / 2, 'ccw'),
      from: startX,
      height: rOut + 2 - startX,
      tag: `${at}.setscrew`,
    });
    const screwBrep = transformBrep(brepFromPrismatic(screwPrism, { id: `${at}_setscrew` }), {
      matrix: Z_AXIS_TO_X_AXIS_MATRIX,
      offset: [0, 0, hubLength / 2],
    });
    body = booleanAnalytic(body, screwBrep, 'difference', { id: `${at}_setscrew_cut` });
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `jaw-coupling geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}

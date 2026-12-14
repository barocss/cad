import { circleOriginProfile as circleSegments } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric Butterfly Wing Nut builder (#2946).
//
// Exact analytical watertight B-rep featuring:
// - Cylindrical central tapped barrel with optional integral bottom seating washer flange
// - Symmetric twin sweeping G1-tangent rounded butterfly grip wings (zero coplanar seams)
// - Coaxial through or blind bottom tapped bore
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type EnclosureFail,
  type Point,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export interface WingNutParams {
  /** Coaxial bore diameter in mm (0 = solid thumb knob without bore). */
  readonly boreDiameter: number;
  /** Blind bore depth from bottom face in mm (0 = through bore). */
  readonly boreDepth: number;
  /** Central cylindrical hub outer diameter in mm. */
  readonly hubDiameter: number;
  /** Central hub height in mm. */
  readonly hubHeight: number;
  /** Optional integral bottom washer flange outer diameter in mm (<= hubDiameter or flangeHeight <= 0 omits flange). */
  readonly flangeDiameter: number;
  /** Optional integral bottom washer flange thickness in mm (0 = no flange). */
  readonly flangeHeight: number;
  /** Overall butterfly wing tip-to-tip span along X in mm. */
  readonly wingSpan: number;
  /** Overall wing crest height above base Z = 0 in mm. */
  readonly wingHeight: number;
  /** Wing blade thickness along Y in mm (strictly < hubDiameter). */
  readonly wingThickness: number;
  /** Rounded outer ear tip radius in mm. */
  readonly wingTipRadius: number;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Maps prismatic (u=X, v=Z, w=-Y) -> world (X, Y, Z), det = +1.
const XZ_TO_WORLD_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

function makeCylinderZ(radius: number, z0: number, z1: number, tag: string, id: string): Brep {
  const pr = prismaticFromProfile({
    outer: circleSegments(radius),
    from: z0,
    height: z1 - z0,
    tag,
  });
  return brepFromPrismatic(pr, { id });
}

/**
 * Build an exact watertight analytical B-rep for a DIN 315-style ergonomic butterfly Wing Nut (#2946).
 */
export function buildWingNut(
  params: WingNutParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  const {
    boreDiameter,
    boreDepth,
    hubDiameter,
    hubHeight,
    flangeDiameter,
    flangeHeight,
    wingSpan,
    wingHeight,
    wingThickness,
    wingTipRadius,
  } = params;

  assertFinitePartFields(
    'wing-nut',
    {
      boreDiameter,
      boreDepth,
      hubDiameter,
      hubHeight,
      flangeDiameter,
      flangeHeight,
      wingSpan,
      wingHeight,
      wingThickness,
      wingTipRadius,
    },
    fail,
  );
  if (!(hubDiameter >= 6)) fail('PARAMETER', 'wing-nut hubDiameter must be at least 6 mm');
  if (!(hubHeight >= 4)) fail('PARAMETER', 'wing-nut hubHeight must be at least 4 mm');
  if (!(boreDiameter >= 0)) fail('PARAMETER', 'wing-nut boreDiameter must be non-negative');
  if (boreDiameter > 0 && boreDiameter >= hubDiameter - 1.6) {
    fail('PARAMETER', 'wing-nut boreDiameter must leave at least 0.8 mm radial hub wall');
  }
  if (!(boreDepth >= 0)) fail('PARAMETER', 'wing-nut boreDepth must be non-negative');
  if (boreDiameter > 0 && boreDepth > 0 && boreDepth >= hubHeight - 1.0) {
    fail('PARAMETER', 'wing-nut blind boreDepth must leave at least 1.0 mm top cap (use 0 for through bore)');
  }
  if (!(flangeHeight >= 0)) fail('PARAMETER', 'wing-nut flangeHeight must be non-negative');
  if (!(flangeDiameter >= 0)) fail('PARAMETER', 'wing-nut flangeDiameter must be non-negative');
  const hasFlange = flangeHeight > 0 && flangeDiameter > hubDiameter + 0.4;
  if (hasFlange && flangeHeight >= hubHeight - 1.5) {
    fail('PARAMETER', 'wing-nut flangeHeight must be at least 1.5 mm below hubHeight');
  }
  if (!(wingSpan >= hubDiameter + 8)) {
    fail('PARAMETER', 'wing-nut wingSpan must exceed hubDiameter by at least 8 mm');
  }
  if (!(wingHeight >= hubHeight * 0.85)) {
    fail('PARAMETER', 'wing-nut wingHeight must be at least 85% of hubHeight');
  }
  if (!(wingThickness >= 1.5)) fail('PARAMETER', 'wing-nut wingThickness must be at least 1.5 mm');
  if (wingThickness >= hubDiameter - 0.8) {
    fail('PARAMETER', 'wing-nut wingThickness must be at least 0.8 mm narrower than hubDiameter');
  }
  if (!(wingTipRadius >= 1.5)) fail('PARAMETER', 'wing-nut wingTipRadius must be at least 1.5 mm');

  const hubRadius = hubDiameter / 2;
  const halfSpan = wingSpan / 2;
  const maxTipR = Math.min((halfSpan - hubRadius * 0.6) * 0.65, wingHeight * 0.45);
  if (wingTipRadius > maxTipR) {
    fail('PARAMETER', `wing-nut wingTipRadius must be at most ${maxTipR.toFixed(1)} mm for this span and height`);
  }

  const safeId = at.replace(/[^A-Za-z0-9_]/g, '_');

  // 1. Central hub + optional integral washer flange (embedded overlap avoids coplanar Z seams).
  let body: Brep;
  if (hasFlange) {
    const flange = makeCylinderZ(flangeDiameter / 2, 0, flangeHeight, `${at}.flange`, `${safeId}_flange`);
    const hub = makeCylinderZ(hubRadius, flangeHeight * 0.5, hubHeight, `${at}.hub`, `${safeId}_hub`);
    body = booleanAnalytic(flange, hub, 'union', { id: `${safeId}_hub_union` });
  } else {
    body = makeCylinderZ(hubRadius, 0, hubHeight, `${at}.hub`, `${safeId}_hub`);
  }

  // 2. Twin sweeping G1-tangent butterfly wings in XZ plane extruded strictly inside hubDiameter along Y.
  const cx = halfSpan - wingTipRadius;
  const cz = wingHeight - wingTipRadius;
  const zBase = hasFlange
    ? Math.min(flangeHeight + 0.8, hubHeight * 0.35)
    : Math.max(1.0, Math.min(2.2, hubHeight * 0.16));
  const zSaddle = Math.min(hubHeight - 0.9, Math.max(zBase + 2.5, hubHeight * 0.72));
  const xRoot = Math.max(0.8, Math.min(hubRadius * 0.45, cx - wingTipRadius - 0.8));

  const dxLo = xRoot - cx;
  const dzLo = zBase - cz;
  const dLo = Math.hypot(dxLo, dzLo);
  const dxHi = xRoot - cx;
  const dzHi = zSaddle - cz;
  const dHi = Math.hypot(dxHi, dzHi);
  if (!(dLo > wingTipRadius + 0.25 && dHi > wingTipRadius + 0.25)) {
    fail('PARAMETER', 'wing-nut wing geometry leaves insufficient clearance between hub and wing tip circle');
  }

  const phiLo = Math.atan2(dzLo, dxLo);
  const alphaLo = Math.acos(wingTipRadius / dLo);
  const thetaLo = phiLo + alphaLo;
  const tLoX = cx + wingTipRadius * Math.cos(thetaLo);
  const tLoZ = cz + wingTipRadius * Math.sin(thetaLo);

  const phiHi = Math.atan2(dzHi, dxHi);
  const alphaHi = Math.acos(wingTipRadius / dHi);
  const thetaHi = phiHi - alphaHi;
  const tHiX = cx + wingTipRadius * Math.cos(thetaHi);
  const tHiZ = cz + wingTipRadius * Math.sin(thetaHi);

  const wingSegments: ProfileSegmentInput[] = [
    // Bottom hub bridge (buried strictly above z = 0 and above flangeHeight)
    { kind: 'line', start: [-xRoot, zBase] as XY },
    // Right lower sweep (G1 tangent into right ear arc)
    { kind: 'line', start: [xRoot, zBase] as XY },
    // Right rounded ear arc (CCW around (+cx, cz) from lower-right tangent to upper-left tangent)
    { kind: 'arc', start: [tLoX, tLoZ] as XY, center: [cx, cz] as XY, direction: 'ccw' },
    // Right upper sweep down into central saddle (strictly below hubHeight)
    { kind: 'line', start: [tHiX, tHiZ] as XY },
    // Center saddle bridge across hub
    { kind: 'line', start: [xRoot, zSaddle] as XY },
    // Left upper sweep out to left ear arc
    { kind: 'line', start: [-xRoot, zSaddle] as XY },
    // Left rounded ear arc (CCW around (-cx, cz) from upper-right tangent to lower-left tangent)
    { kind: 'arc', start: [-tHiX, tHiZ] as XY, center: [-cx, cz] as XY, direction: 'ccw' },
    // Left lower sweep back to hub root
    { kind: 'line', start: [-tLoX, tLoZ] as XY },
  ];

  const wingPr = prismaticFromProfile({
    outer: wingSegments,
    from: -wingThickness / 2,
    height: wingThickness,
    tag: `${at}.wings`,
  });
  const wingBrep = transformBrep(brepFromPrismatic(wingPr, { id: `${safeId}_wings` }), {
    matrix: XZ_TO_WORLD_MATRIX,
    offset: ZERO_OFFSET,
  });

  body = booleanAnalytic(body, wingBrep, 'union', { id: `${safeId}_wings_union` });

  // 3. Coaxial through or blind bottom tapped bore (subtracted last with generous overshoot).
  if (boreDiameter > 0) {
    const zTop = boreDepth > 0 ? boreDepth : Math.max(hubHeight, wingHeight) + 2;
    const bore = makeCylinderZ(boreDiameter / 2, -2, zTop, `${at}.bore`, `${safeId}_bore`);
    body = booleanAnalytic(body, bore, 'difference', { id: `${safeId}_bore_cut` });
  }

  const check = checkBrep(body);
  if (!check.valid) {
    fail('GEOMETRY', `${at}: wing-nut B-rep check failed: ${check.issues.join('; ')}`);
  }
  return body;
}

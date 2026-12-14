import { assertFinitePartFields } from './part-validation.js';
// Parametric UCP-style Bolted Pillow Block Bearing Housing (#2930).
//
// Builds an exact watertight analytical B-rep pedestal pillow-block housing seated on Z = 0:
// - Rounded-corner mounting base plate along X with twin circular or obround mounting bolt slots
// - Coaxial arch bearing housing rising to shaft center height `centerHeight` with native through bore along Y
// - Optional top cylindrical lubrication / grease-fitting boss with recessed oil port
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad/plugin';

export interface PillowBlockSpec {
  readonly boreDiameter: number;
  readonly housingOuterDiameter: number;
  readonly centerHeight: number;
  readonly housingWidth: number;
  readonly baseLength: number;
  readonly baseWidth: number;
  readonly baseThickness: number;
  readonly boltSpacing: number;
  readonly boltHoleDiameter: number;
  readonly boltSlotLength: number;
  readonly greaseBossHeight: number;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Right-handed +90° about X: (u, v, w) -> (u, -w, v) maps 2D (X, Z) arch silhouette extruded along Y to world (X, Y, Z).
const XZ_PROFILE_TO_Y_EXTRUSION_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: readonly [number, number, number] = [0, 0, 0];

function circleProfile(cx: number, cy: number, radius: number, direction: 'ccw' | 'cw' = 'ccw'): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction },
    { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction },
  ];
}

function roundedRectProfile(hx: number, hy: number, r: number): ProfileSegmentInput[] {
  if (!(r > 1e-4)) {
    return [
      { kind: 'line', start: [-hx, -hy] },
      { kind: 'line', start: [hx, -hy] },
      { kind: 'line', start: [hx, hy] },
      { kind: 'line', start: [-hx, hy] },
    ];
  }
  const ix = hx - r;
  const iy = hy - r;
  return [
    { kind: 'line', start: [-ix, -hy] },
    { kind: 'arc', start: [ix, -hy], center: [ix, -iy], direction: 'ccw' },
    { kind: 'line', start: [hx, -iy] },
    { kind: 'arc', start: [hx, iy], center: [ix, iy], direction: 'ccw' },
    { kind: 'line', start: [ix, hy] },
    { kind: 'arc', start: [-ix, hy], center: [-ix, iy], direction: 'ccw' },
    { kind: 'line', start: [-hx, iy] },
    { kind: 'arc', start: [-hx, -iy], center: [-ix, -iy], direction: 'ccw' },
  ];
}

function boltHoleOrSlotLoop(cx: number, diameter: number, slotLength: number, direction: 'ccw' | 'cw'): ProfileSegmentInput[] {
  const r = diameter / 2;
  if (!(slotLength > 1e-4)) {
    return circleProfile(cx, 0, r, direction);
  }
  const half = slotLength / 2;
  const xL = cx - half;
  const xR = cx + half;
  if (direction === 'cw') {
    // Clockwise inner hole loop in XY:
    // bottom-right -> bottom-left -> left semicircle CW -> top-left -> top-right -> right semicircle CW
    return [
      { kind: 'line', start: [xR, -r] },
      { kind: 'arc', start: [xL, -r], center: [xL, 0], direction: 'cw' },
      { kind: 'line', start: [xL, r] },
      { kind: 'arc', start: [xR, r], center: [xR, 0], direction: 'cw' },
    ];
  }
  return [
    { kind: 'line', start: [xL, -r] },
    { kind: 'arc', start: [xR, -r], center: [xR, 0], direction: 'ccw' },
    { kind: 'line', start: [xR, r] },
    { kind: 'arc', start: [xL, r], center: [xL, 0], direction: 'ccw' },
  ];
}

function archPedestalProfile(housingR: number, zBottom: number, centerHeight: number): ProfileSegmentInput[] {
  // CCW loop in (X, Z): flat bottom at zBottom, vertical cheeks up to centerHeight, semicircular arch over top.
  return [
    { kind: 'line', start: [-housingR, zBottom] },
    { kind: 'line', start: [housingR, zBottom] },
    { kind: 'arc', start: [housingR, centerHeight], center: [0, centerHeight], direction: 'ccw' },
    { kind: 'line', start: [-housingR, centerHeight] },
  ];
}

function monolithicSilhouetteProfile(
  baseHalfLen: number,
  baseThickness: number,
  housingR: number,
  centerHeight: number,
): ProfileSegmentInput[] {
  // Single CCW loop in (X, Z): bottom base foot + vertical steps + arch cheeks + semicircular crown.
  return [
    { kind: 'line', start: [-baseHalfLen, 0] },
    { kind: 'line', start: [baseHalfLen, 0] },
    { kind: 'line', start: [baseHalfLen, baseThickness] },
    { kind: 'line', start: [housingR, baseThickness] },
    { kind: 'arc', start: [housingR, centerHeight], center: [0, centerHeight], direction: 'ccw' },
    { kind: 'line', start: [-housingR, centerHeight] },
    { kind: 'line', start: [-housingR, baseThickness] },
    { kind: 'line', start: [-baseHalfLen, baseThickness] },
  ];
}

/**
 * Build an exact watertight analytical B-rep pedestal pillow-block bearing housing seated on Z = 0 (#2930).
 */
export function buildPillowBlock(
  spec: PillowBlockSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    boreDiameter,
    housingOuterDiameter,
    centerHeight,
    housingWidth,
    baseLength,
    baseWidth,
    baseThickness,
    boltSpacing,
    boltHoleDiameter,
    boltSlotLength,
    greaseBossHeight,
  } = spec;

  assertFinitePartFields(
    'pillow-block',
    {
      boreDiameter,
      housingOuterDiameter,
      centerHeight,
      housingWidth,
      baseLength,
      baseWidth,
      baseThickness,
      boltSpacing,
      boltHoleDiameter,
      boltSlotLength,
      greaseBossHeight,
    },
    fail,
  );
  if (!(boreDiameter >= 6)) fail('PARAMETER', 'pillow-block boreDiameter must be at least 6 mm');
  if (!(housingOuterDiameter >= boreDiameter + 8)) {
    fail('PARAMETER', `pillow-block housingOuterDiameter (${housingOuterDiameter} mm) must exceed boreDiameter + 8 mm (${(boreDiameter + 8).toFixed(1)} mm)`);
  }
  if (!(housingWidth >= 8)) fail('PARAMETER', 'pillow-block housingWidth must be at least 8 mm');
  if (!(baseThickness >= 4)) fail('PARAMETER', 'pillow-block baseThickness must be at least 4 mm');
  if (!(baseWidth >= housingWidth)) {
    fail('PARAMETER', `pillow-block baseWidth (${baseWidth} mm) must be at least housingWidth (${housingWidth} mm)`);
  }
  const boreR = boreDiameter / 2;
  const housingR = housingOuterDiameter / 2;
  const minCenterHeight = Math.max(baseThickness + 3, boreR + Math.max(4, baseThickness * 0.6) + 2);
  if (centerHeight < minCenterHeight) {
    fail('PARAMETER', `pillow-block centerHeight (${centerHeight} mm) must be at least ${minCenterHeight.toFixed(1)} mm to clear the base plate and bearing bore`);
  }
  if (!(baseLength >= housingOuterDiameter + 16)) {
    fail('PARAMETER', `pillow-block baseLength (${baseLength} mm) must exceed housingOuterDiameter + 16 mm (${(housingOuterDiameter + 16).toFixed(1)} mm)`);
  }
  if (boltHoleDiameter < 0) fail('PARAMETER', 'pillow-block boltHoleDiameter must be non-negative');
  if (boltSlotLength < 0) fail('PARAMETER', 'pillow-block boltSlotLength must be non-negative');
  if (boltHoleDiameter > 0) {
    if (boltHoleDiameter < 2.5) fail('PARAMETER', 'pillow-block boltHoleDiameter must be at least 2.5 mm when enabled');
    if (boltHoleDiameter > baseWidth - 4) {
      fail('PARAMETER', `pillow-block boltHoleDiameter (${boltHoleDiameter} mm) leaves insufficient base width margin inside baseWidth (${baseWidth} mm)`);
    }
    const minBoltSpacing = housingOuterDiameter + boltHoleDiameter + boltSlotLength + 6;
    const maxBoltSpacing = baseLength - boltHoleDiameter - boltSlotLength - 6;
    if (boltSpacing < minBoltSpacing) {
      fail('PARAMETER', `pillow-block boltSpacing (${boltSpacing} mm) is too tight for housing and bolt slots (min ${minBoltSpacing.toFixed(1)} mm)`);
    }
    if (boltSpacing > maxBoltSpacing) {
      fail('PARAMETER', `pillow-block boltSpacing (${boltSpacing} mm) exceeds base length margin (max ${maxBoltSpacing.toFixed(1)} mm)`);
    }
  }
  if (greaseBossHeight < 0) fail('PARAMETER', 'pillow-block greaseBossHeight must be non-negative');
  if (greaseBossHeight > 0 && greaseBossHeight < 1.5) {
    fail('PARAMETER', 'pillow-block greaseBossHeight must be 0 or at least 1.5 mm');
  }

  const baseHalfLen = baseLength / 2;
  const baseHalfWid = baseWidth / 2;
  const boreHoleLoop = circleProfile(0, centerHeight, boreR, 'cw');

  let body: Brep;
  if (baseWidth <= housingWidth + 0.05) {
    // Monolithic flush-width pedestal + arch + native bearing bore in one extrusion, then subtract bolt holes/slots.
    const monoPrism = prismaticFromProfile({
      outer: monolithicSilhouetteProfile(baseHalfLen, baseThickness, housingR, centerHeight),
      holes: [boreHoleLoop],
      from: -housingWidth / 2,
      height: housingWidth,
      tag: `${at}.housing`,
    });
    body = transformBrep(brepFromPrismatic(monoPrism, { id: `${at}_housing` }), {
      matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
      offset: ZERO_OFFSET,
    });
    if (boltHoleDiameter > 0) {
      const halfSpan = boltSpacing / 2;
      for (const [idx, cx] of ([-halfSpan, halfSpan] as const).entries()) {
        const boltPrism = prismaticFromProfile({
          outer: boltHoleOrSlotLoop(cx, boltHoleDiameter, boltSlotLength, 'ccw'),
          from: -2,
          height: baseThickness + 4,
          tag: `${at}.bolt${idx + 1}`,
        });
        body = booleanAnalytic(
          body,
          brepFromPrismatic(boltPrism, { id: `${at}_bolt_${idx + 1}` }),
          'difference',
          { id: `${at}_bolt_cut_${idx + 1}` },
        );
      }
    }
  } else {
    // Wider flanged UCP mounting base plate with rounded corners and native twin bolt slots/holes.
    const cornerR = Math.min(6, baseWidth * 0.18, (baseLength - boltSpacing) * 0.25);
    const baseHoles: ProfileSegmentInput[][] = [];
    if (boltHoleDiameter > 0) {
      const halfSpan = boltSpacing / 2;
      baseHoles.push(
        boltHoleOrSlotLoop(-halfSpan, boltHoleDiameter, boltSlotLength, 'cw'),
        boltHoleOrSlotLoop(halfSpan, boltHoleDiameter, boltSlotLength, 'cw'),
      );
    }
    const basePrism = prismaticFromProfile({
      outer: roundedRectProfile(baseHalfLen, baseHalfWid, cornerR),
      ...(baseHoles.length > 0 ? { holes: baseHoles } : {}),
      from: 0,
      height: baseThickness,
      tag: `${at}.base`,
    });
    const baseBrep = brepFromPrismatic(basePrism, { id: `${at}_base` });

    // Arch housing embeds cleanly halfway into the solid base plate (strictly interior -> zero coplanar Z faces).
    const archBottomZ = Math.min(baseThickness * 0.5, centerHeight - boreR - 2);
    const archPrism = prismaticFromProfile({
      outer: archPedestalProfile(housingR, archBottomZ, centerHeight),
      holes: [boreHoleLoop],
      from: -housingWidth / 2,
      height: housingWidth,
      tag: `${at}.arch`,
    });
    const archBrep = transformBrep(brepFromPrismatic(archPrism, { id: `${at}_arch` }), {
      matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
      offset: ZERO_OFFSET,
    });
    body = booleanAnalytic(baseBrep, archBrep, 'union', { id: `${at}_body` });
  }

  // Optional top lubrication / grease-fitting boss on the arch crown.
  if (greaseBossHeight > 0) {
    const radialWall = housingR - boreR;
    const bossDia = Math.max(6, Math.min(housingWidth - 4, housingOuterDiameter * 0.26, 14));
    const bossR = bossDia / 2;
    const crownZ = centerHeight + housingR;
    // Embed bottom of boss strictly below the cylindrical crown arc (past sagitta drop) without reaching the bore.
    const sagitta = housingR - Math.sqrt(Math.max(1, housingR * housingR - bossR * bossR));
    const embed = Math.min(radialWall * 0.45, sagitta + 1.5);
    const bossStartZ = crownZ - embed;
    const bossTopZ = crownZ + greaseBossHeight;
    const bossPrism = prismaticFromProfile({
      outer: circleProfile(0, 0, bossR, 'ccw'),
      from: bossStartZ,
      height: bossTopZ - bossStartZ,
      tag: `${at}.greaseBoss`,
    });
    body = booleanAnalytic(body, brepFromPrismatic(bossPrism, { id: `${at}_grease_boss` }), 'union', {
      id: `${at}_with_boss`,
    });

    // Recessed coaxial M4/M5 lubrication port on the boss top (never breaks into the bore unless radial wall permits).
    const portDia = Math.max(2.6, Math.min(bossDia - 3, bossDia * 0.45));
    const portDepth = Math.min(greaseBossHeight + 1.2, bossTopZ - (centerHeight + boreR + 2));
    if (portDepth >= 1.5 && portDia >= 2.6) {
      const portPrism = prismaticFromProfile({
        outer: circleProfile(0, 0, portDia / 2, 'ccw'),
        from: bossTopZ - portDepth,
        height: portDepth + 2,
        tag: `${at}.greasePort`,
      });
      body = booleanAnalytic(
        body,
        brepFromPrismatic(portPrism, { id: `${at}_grease_port` }),
        'difference',
        { id: `${at}_with_port` },
      );
    }
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `pillow-block geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}

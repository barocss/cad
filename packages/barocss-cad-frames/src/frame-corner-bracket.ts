// Parametric 90° Gusseted Structural Frame Corner Bracket (#2936).
//
// Builds an exact watertight analytical B-rep 90° L-bracket seated on Z = 0:
// - `twin-side` (default, 80/20 & Bosch Rexroth style): full triangular gusseted prism milled
//   with a clean central recessed pocket (zero coplanar Y-face booleans) leaving twin flush side ribs
// - `center`: monolithic L-body with one centered interior triangular stiffening web
// - `none`: clean monolithic bent/machined 90° L-bracket
// - Both perpendicular legs support 1 or 2 circular clearance holes or obround adjustment slots.
import {
  assertFrameSpecObject,
  fmtVal,
  resolveFrameFail,
  resolveFrameTag,
  type FrameHardwareFail,
} from './profile-helpers.js';
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad/plugin';

export type FrameCornerBracketGussetStyle = 'twin-side' | 'center' | 'none';

export interface FrameCornerBracketSpec {
  readonly gussetStyle: FrameCornerBracketGussetStyle;
  readonly legLength: number;
  readonly legHeight: number;
  readonly width: number;
  readonly wallThickness: number;
  readonly gussetThickness: number;
  readonly boltDiameter: number;
  readonly slotLength: number;
  readonly holesPerLeg: 1 | 2;
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Right-handed +90° about X: (u, v, w) -> (u, -w, v) maps 2D (X, Z) profile extruded along Y to world (X, Y, Z).
const XZ_PROFILE_TO_Y_EXTRUSION_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

// Right-handed +90° about Y: (u, v, w) -> (w, v, -u) maps 2D (u, v) hole profile extruded along w to X-axis cut (with u -> -Z, v -> Y).
// Use cyclic permutation (u, v, w) -> (w, u, v) so 2D (Y, Z) hole extruded along w maps directly to world (X, Y, Z)!
const YZ_HOLE_TO_X_AXIS_MATRIX: Matrix3x3 = [
  0, 0, 1,
  1, 0, 0,
  0, 1, 0,
];

const ZERO_OFFSET: readonly [number, number, number] = [0, 0, 0];

function circleProfile(cx: number, cy: number, radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function stadiumAlongX(cx: number, cy: number, diameter: number, slotLength: number): ProfileSegmentInput[] {
  const r = diameter / 2;
  if (!(slotLength > 1e-4)) return circleProfile(cx, cy, r);
  const half = slotLength / 2;
  const xL = cx - half;
  const xR = cx + half;
  return [
    { kind: 'line', start: [xL, cy - r] },
    { kind: 'arc', start: [xR, cy - r], center: [xR, cy], direction: 'ccw' },
    { kind: 'line', start: [xR, cy + r] },
    { kind: 'arc', start: [xL, cy + r], center: [xL, cy], direction: 'ccw' },
  ];
}

function stadiumAlongY(cx: number, cy: number, diameter: number, slotLength: number): ProfileSegmentInput[] {
  const r = diameter / 2;
  if (!(slotLength > 1e-4)) return circleProfile(cx, cy, r);
  const half = slotLength / 2;
  const yB = cy - half;
  const yT = cy + half;
  return [
    { kind: 'line', start: [cx + r, yB] },
    { kind: 'arc', start: [cx + r, yT], center: [cx, yT], direction: 'ccw' },
    { kind: 'line', start: [cx - r, yT] },
    { kind: 'arc', start: [cx - r, yB], center: [cx, yB], direction: 'ccw' },
  ];
}

function lBracketProfile(legLength: number, legHeight: number, wallThickness: number): ProfileSegmentInput[] {
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [legLength, 0] },
    { kind: 'line', start: [legLength, wallThickness] },
    { kind: 'line', start: [wallThickness, wallThickness] },
    { kind: 'line', start: [wallThickness, legHeight] },
    { kind: 'line', start: [0, legHeight] },
  ];
}

function gussetedOuterProfile(legLength: number, legHeight: number, wallThickness: number): ProfileSegmentInput[] {
  // Full 90° triangular gusseted silhouette with square leg end lands.
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [legLength, 0] },
    { kind: 'line', start: [legLength, wallThickness] },
    { kind: 'line', start: [wallThickness, legHeight] },
    { kind: 'line', start: [0, legHeight] },
  ];
}

function pocketCutProfile(legLength: number, legHeight: number, wallThickness: number): ProfileSegmentInput[] {
  // Oversized upper-right cutting box extending strictly outside the hypotenuse so boolean subtraction is clean.
  const maxX = legLength + 4;
  const maxZ = legHeight + 4;
  return [
    { kind: 'line', start: [wallThickness, wallThickness] },
    { kind: 'line', start: [maxX, wallThickness] },
    { kind: 'line', start: [maxX, maxZ] },
    { kind: 'line', start: [wallThickness, maxZ] },
  ];
}

function centerWebProfile(legLength: number, legHeight: number, wallThickness: number): ProfileSegmentInput[] {
  const overlap = Math.min(1.5, wallThickness * 0.4);
  const x0 = wallThickness - overlap;
  const z0 = wallThickness - overlap;
  const tipX = legLength - Math.max(2, wallThickness * 0.4);
  const tipZ = legHeight - Math.max(2, wallThickness * 0.4);
  return [
    { kind: 'line', start: [x0, z0] },
    { kind: 'line', start: [tipX, z0] },
    { kind: 'line', start: [x0, tipZ] },
  ];
}

function legHolePositions(
  legSpan: number,
  wallThickness: number,
  boltDiameter: number,
  slotLength: number,
  holesPerLeg: 1 | 2,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
  legLabel: string,
): number[] {
  const usableStart = wallThickness + 3;
  const usableEnd = legSpan - 3;
  const usableSpan = usableEnd - usableStart;
  const slotFootprint = boltDiameter + slotLength;
  if (!Number.isFinite(usableSpan) || !Number.isFinite(slotFootprint)) {
    fail('PARAMETER', `frame-corner-bracket ${legLabel} hole layout overflowed finite bounds`);
  }
  if (holesPerLeg === 1) {
    if (slotFootprint > usableSpan) {
      fail('PARAMETER', `frame-corner-bracket ${legLabel} (${legSpan} mm) is too short for Ø${boltDiameter} mm bolt + ${slotLength} mm slot`);
    }
    return [(usableStart + usableEnd) / 2];
  }
  const requiredSpan = 2 * slotFootprint + 3;
  if (!Number.isFinite(requiredSpan) || requiredSpan > usableSpan) {
    fail('PARAMETER', `frame-corner-bracket ${legLabel} (${legSpan} mm) cannot fit 2 holes/slots (need at least ${(wallThickness + 6 + requiredSpan).toFixed(1)} mm)`);
  }
  const pitch = (usableSpan - slotFootprint) / 2;
  const first = usableStart + slotFootprint / 2 + pitch * 0.25;
  const second = usableEnd - slotFootprint / 2 - pitch * 0.25;
  return [first, second];
}

/**
 * Build an exact watertight analytical B-rep 90° gusseted structural frame corner bracket seated on Z = 0 (#2936).
 */
export function buildFrameCornerBracket(
  spec: FrameCornerBracketSpec,
  at: string,
  fail: FrameHardwareFail,
): Brep {
  const resolvedFail: FrameHardwareFail = resolveFrameFail(fail, 'frame-corner-bracket');
  fail = resolvedFail;
  assertFrameSpecObject<FrameCornerBracketSpec>(spec, 'frame-corner-bracket', fail);
  at = resolveFrameTag(at, 'corner_bracket', 'frame-corner-bracket', fail);
  const {
    gussetStyle,
    legLength,
    legHeight,
    width,
    wallThickness,
    gussetThickness,
    boltDiameter,
    slotLength,
    holesPerLeg,
  } = spec;

  if (gussetStyle !== 'twin-side' && gussetStyle !== 'center' && gussetStyle !== 'none') {
    fail('PARAMETER', `frame-corner-bracket gussetStyle must be twin-side, center, or none (got ${fmtVal(gussetStyle)})`);
  }
  if (!Number.isFinite(legLength) || legLength < 18) {
    fail('PARAMETER', 'frame-corner-bracket legLength must be a finite number at least 18 mm');
  }
  if (!Number.isFinite(legHeight) || legHeight < 18) {
    fail('PARAMETER', 'frame-corner-bracket legHeight must be a finite number at least 18 mm');
  }
  if (!Number.isFinite(width) || width < 12) {
    fail('PARAMETER', 'frame-corner-bracket width must be a finite number at least 12 mm');
  }
  if (!Number.isFinite(wallThickness) || wallThickness < 2.5) {
    fail('PARAMETER', 'frame-corner-bracket wallThickness must be a finite number at least 2.5 mm');
  }
  if (wallThickness > Math.min(legLength, legHeight) * 0.4) {
    fail('PARAMETER', `frame-corner-bracket wallThickness (${wallThickness} mm) is too thick for legs (${legLength} × ${legHeight} mm)`);
  }
  if (!Number.isFinite(gussetThickness)) {
    fail('PARAMETER', 'frame-corner-bracket gussetThickness must be a finite number');
  }
  if (gussetStyle !== 'none') {
    if (gussetThickness < 2) {
      fail('PARAMETER', 'frame-corner-bracket gussetThickness must be at least 2 mm when gussets are enabled');
    }
    if (gussetStyle === 'twin-side' && gussetThickness * 2 >= width - 4) {
      fail('PARAMETER', `frame-corner-bracket twin-side gussetThickness (2 × ${gussetThickness} mm) leaves insufficient pocket inside width (${width} mm)`);
    }
    if (gussetStyle === 'center' && gussetThickness >= width - 6) {
      fail('PARAMETER', `frame-corner-bracket center gussetThickness (${gussetThickness} mm) leaves insufficient clearance inside width (${width} mm)`);
    }
  }
  if (!Number.isFinite(boltDiameter) || boltDiameter < 0) {
    fail('PARAMETER', 'frame-corner-bracket boltDiameter must be a finite non-negative number');
  }
  if (!Number.isFinite(slotLength) || slotLength < 0) {
    fail('PARAMETER', 'frame-corner-bracket slotLength must be a finite non-negative number');
  }
  if (holesPerLeg !== 1 && holesPerLeg !== 2) {
    fail('PARAMETER', `frame-corner-bracket holesPerLeg must be 1 or 2 (got ${fmtVal(holesPerLeg)})`);
  }

  // Compute Y offsets for mounting holes so bolts clear side gussets or straddle a center rib cleanly.
  const yOffsets: number[] = [];
  if (boltDiameter > 0) {
    if (boltDiameter < 2) fail('PARAMETER', 'frame-corner-bracket boltDiameter must be at least 2 mm when enabled');
    if (gussetStyle === 'twin-side') {
      const clearPocket = width - 2 * gussetThickness;
      if (boltDiameter > clearPocket - 2.4) {
        fail('PARAMETER', `frame-corner-bracket boltDiameter (${boltDiameter} mm) exceeds clear pocket width between side gussets (${clearPocket.toFixed(1)} mm)`);
      }
      yOffsets.push(0);
    } else if (gussetStyle === 'center') {
      const halfBay = (width - gussetThickness) / 2;
      if (boltDiameter > halfBay - 2.4) {
        fail('PARAMETER', `frame-corner-bracket boltDiameter (${boltDiameter} mm) exceeds side bay beside center gusset (${halfBay.toFixed(1)} mm)`);
      }
      const bayCenter = gussetThickness / 2 + halfBay / 2;
      yOffsets.push(-bayCenter, bayCenter);
    } else {
      if (boltDiameter > width - 3) {
        fail('PARAMETER', `frame-corner-bracket boltDiameter (${boltDiameter} mm) exceeds bracket width (${width} mm)`);
      }
      yOffsets.push(0);
    }
  }

  // 1. Build main structural L-bracket body (with flush twin-side gussets or interior center web).
  let body: Brep;
  if (gussetStyle === 'twin-side') {
    const outerPrism = prismaticFromProfile({
      outer: gussetedOuterProfile(legLength, legHeight, wallThickness),
      from: -width / 2,
      height: width,
      tag: `${at}.outer`,
    });
    const outerBrep = transformBrep(brepFromPrismatic(outerPrism, { id: `${at}_outer` }), {
      matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
      offset: ZERO_OFFSET,
    });
    const pocketWidth = width - 2 * gussetThickness;
    const pocketPrism = prismaticFromProfile({
      outer: pocketCutProfile(legLength, legHeight, wallThickness),
      from: -pocketWidth / 2,
      height: pocketWidth,
      tag: `${at}.pocket`,
    });
    const pocketBrep = transformBrep(brepFromPrismatic(pocketPrism, { id: `${at}_pocket` }), {
      matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
      offset: ZERO_OFFSET,
    });
    body = booleanAnalytic(outerBrep, pocketBrep, 'difference', { id: `${at}_body` });
  } else {
    const lPrism = prismaticFromProfile({
      outer: lBracketProfile(legLength, legHeight, wallThickness),
      from: -width / 2,
      height: width,
      tag: `${at}.body`,
    });
    body = transformBrep(brepFromPrismatic(lPrism, { id: `${at}_body` }), {
      matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
      offset: ZERO_OFFSET,
    });
    if (gussetStyle === 'center') {
      const webPrism = prismaticFromProfile({
        outer: centerWebProfile(legLength, legHeight, wallThickness),
        from: -gussetThickness / 2,
        height: gussetThickness,
        tag: `${at}.web`,
      });
      const webBrep = transformBrep(brepFromPrismatic(webPrism, { id: `${at}_web` }), {
        matrix: XZ_PROFILE_TO_Y_EXTRUSION_MATRIX,
        offset: ZERO_OFFSET,
      });
      body = booleanAnalytic(body, webBrep, 'union', { id: `${at}_with_web` });
    }
  }

  // 2. Subtract mounting bolt holes / adjustment slots through both perpendicular legs.
  if (boltDiameter > 0) {
    const bottomXs = legHolePositions(legLength, wallThickness, boltDiameter, slotLength, holesPerLeg, fail, 'legLength');
    const verticalZs = legHolePositions(legHeight, wallThickness, boltDiameter, slotLength, holesPerLeg, fail, 'legHeight');

    let holeIdx = 0;
    for (const cx of bottomXs) {
      for (const cy of yOffsets) {
        holeIdx++;
        const holePrism = prismaticFromProfile({
          outer: stadiumAlongX(cx, cy, boltDiameter, slotLength),
          from: -2,
          height: wallThickness + 4,
          tag: `${at}.bottomHole${holeIdx}`,
        });
        body = booleanAnalytic(
          body,
          brepFromPrismatic(holePrism, { id: `${at}_b_hole_${holeIdx}` }),
          'difference',
          { id: `${at}_b_cut_${holeIdx}` },
        );
      }
    }

    for (const cz of verticalZs) {
      for (const cy of yOffsets) {
        holeIdx++;
        // In local 2D (u=Y, v=Z) extruded along w=X via YZ_HOLE_TO_X_AXIS_MATRIX, stadium along v=Z runs vertically along the leg.
        const holePrism = prismaticFromProfile({
          outer: stadiumAlongY(cy, cz, boltDiameter, slotLength),
          from: -2,
          height: wallThickness + 4,
          tag: `${at}.vertHole${holeIdx}`,
        });
        const holeBrep = transformBrep(brepFromPrismatic(holePrism, { id: `${at}_v_hole_${holeIdx}` }), {
          matrix: YZ_HOLE_TO_X_AXIS_MATRIX,
          offset: ZERO_OFFSET,
        });
        body = booleanAnalytic(body, holeBrep, 'difference', { id: `${at}_v_cut_${holeIdx}` });
      }
    }
  }

  const check = checkBrep(body, { strict: true });
  if (!check.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `frame-corner-bracket geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return body;
}

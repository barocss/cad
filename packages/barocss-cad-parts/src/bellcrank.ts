import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric Bellcrank / Rocker Lever Arm builder (#2858).
//
// Builds an exact watertight analytical B-rep 2-arm bellcrank or straight rocker lever (60°–180°)
// using a single exact tangent-hull closed 2D plate profile (zero coplanar boolean seams),
// optional raised coaxial pivot hub, through bores at pivot & both arm ends, optional pivot
// shaft keyway, and an optional longitudinal stroke-adjustment slot along Arm 1.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  type Brep,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export interface BellcrankSpec {
  /** Included angle between Arm 1 (+X) and Arm 2 in degrees (`60..180`, default 90° L-bellcrank). */
  readonly armAngle: number;
  /** Center-to-center length of Arm 1 from pivot to end pin bore in mm. */
  readonly arm1Length: number;
  /** Center-to-center length of Arm 2 from pivot to end pin bore in mm. */
  readonly arm2Length: number;
  /** Plate thickness in mm. */
  readonly thickness: number;
  /** Pivot outer diameter in mm. */
  readonly pivotOuterDiameter: number;
  /** Pivot through-bore diameter in mm (`0` = solid). */
  readonly pivotBoreDiameter: number;
  /** End clevis / pin boss outer diameter in mm. */
  readonly endOuterDiameter: number;
  /** End pin through-bore diameter in mm (`0` = solid). */
  readonly endBoreDiameter: number;
  /** Coaxial raised pivot hub height above plate in mm (`0` = flush laser-cut plate). */
  readonly hubHeight: number;
  /** Optional stroke-adjustment slot length along Arm 1 in mm (`0` = solid arm). */
  readonly slotLength: number;
  /** Optional stroke-adjustment slot width in mm (used when `slotLength > 0`). */
  readonly slotWidth: number;
  /** Optional pivot shaft keyway width in mm (`0` = plain bore). */
  readonly keywayWidth: number;
  /** Optional pivot shaft keyway radial depth in mm. */
  readonly keywayDepth: number;
}

const TAU = 2 * Math.PI;

function normAngle(a: number): number {
  let r = a % TAU;
  if (r < 0) r += TAU;
  return r;
}

function ccwSpan(a0: number, a1: number): number {
  const d = normAngle(a1 - a0);
  return d < 1e-9 ? TAU : d;
}

function stadiumProfile(xCenter: number, yCenter: number, length: number, width: number): ProfileSegmentInput[] {
  const r = width / 2;
  const halfSpan = (length - width) / 2;
  const xL = xCenter - halfSpan;
  const xR = xCenter + halfSpan;
  return [
    { kind: 'line', start: [xL, yCenter - r] },
    { kind: 'arc', start: [xR, yCenter - r], center: [xR, yCenter], direction: 'ccw' },
    { kind: 'line', start: [xR, yCenter + r] },
    { kind: 'arc', start: [xL, yCenter + r], center: [xL, yCenter], direction: 'ccw' },
  ];
}

function boreWithKeywayProfile(rBore: number, kwW: number, kwD: number): ProfileSegmentInput[] {
  const halfW = kwW / 2;
  const yIntercept = Math.sqrt(Math.max(1e-6, rBore * rBore - halfW * halfW));
  const yTop = rBore + kwD;
  return [
    { kind: 'arc', start: [-halfW, yIntercept], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [halfW, yIntercept] },
    { kind: 'line', start: [halfW, yTop] },
    { kind: 'line', start: [-halfW, yTop] },
  ];
}

function intersectLines2D(p0: XY, p1: XY, q0: XY, q1: XY): XY | null {
  const dx1 = p1[0] - p0[0], dy1 = p1[1] - p0[1];
  const dx2 = q1[0] - q0[0], dy2 = q1[1] - q0[1];
  const det = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(det) < 1e-10) return null;
  const t = ((q0[0] - p0[0]) * dy2 - (q0[1] - p0[1]) * dx2) / det;
  return [p0[0] + t * dx1, p0[1] + t * dy1];
}

function ptOnCircle(c: XY, r: number, ang: number): XY {
  return [c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)];
}

/**
 * Build an exact watertight analytical B-rep Bellcrank / Rocker Lever Arm centered at the pivot origin along +Z (#2858).
 */
export function buildBellcrank(
  spec: BellcrankSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    armAngle,
    arm1Length,
    arm2Length,
    thickness,
    pivotOuterDiameter,
    pivotBoreDiameter,
    endOuterDiameter,
    endBoreDiameter,
    hubHeight,
    slotLength,
    slotWidth,
    keywayWidth,
    keywayDepth,
  } = spec;

  assertFinitePartFields(
    'bellcrank',
    {
      armAngle,
      arm1Length,
      arm2Length,
      thickness,
      pivotOuterDiameter,
      pivotBoreDiameter,
      endOuterDiameter,
      endBoreDiameter,
      hubHeight,
      slotLength,
      slotWidth,
      keywayWidth,
      keywayDepth,
    },
    fail,
  );
  if (!Number.isFinite(armAngle) || armAngle < 60 || armAngle > 180) {
    fail('PARAMETER', 'bellcrank armAngle must be between 60° and 180°');
  }
  if (!(arm1Length >= 16) || !(arm2Length >= 16)) {
    fail('PARAMETER', 'bellcrank arm1Length and arm2Length must be at least 16 mm');
  }
  if (!(thickness >= 2)) {
    fail('PARAMETER', 'bellcrank thickness must be at least 2 mm');
  }
  if (!(pivotOuterDiameter >= 10) || !(endOuterDiameter >= 6)) {
    fail('PARAMETER', 'bellcrank pivotOuterDiameter (≥ 10 mm) and endOuterDiameter (≥ 6 mm) must be positive');
  }
  if (!(pivotBoreDiameter >= 0) || !(endBoreDiameter >= 0)) {
    fail('PARAMETER', 'bellcrank bore diameters must be non-negative');
  }
  if (!(hubHeight >= 0)) {
    fail('PARAMETER', 'bellcrank hubHeight must be non-negative');
  }
  if (!(slotLength >= 0) || !(slotWidth >= 0)) {
    fail('PARAMETER', 'bellcrank slot dimensions must be non-negative');
  }
  if (!(keywayWidth >= 0) || !(keywayDepth >= 0)) {
    fail('PARAMETER', 'bellcrank keyway dimensions must be non-negative');
  }

  const rP = pivotOuterDiameter / 2;
  const rE = endOuterDiameter / 2;
  const minCenter = Math.abs(rP - rE) + 4;
  if (arm1Length <= minCenter || arm2Length <= minCenter) {
    fail('PARAMETER', `bellcrank arm lengths must exceed |rPivot - rEnd| + 4 mm (${minCenter.toFixed(1)} mm)`);
  }
  if (arm1Length <= rP + rE - 2 || arm2Length <= rP + rE - 2) {
    fail('PARAMETER', 'bellcrank arm length is too short relative to pivot and end boss diameters');
  }
  if (endBoreDiameter > 0 && endBoreDiameter >= endOuterDiameter - 2.4) {
    fail('PARAMETER', `bellcrank endBoreDiameter (${endBoreDiameter} mm) leaves insufficient end boss wall`);
  }

  const rHub = hubHeight > 0 ? rP - 0.6 : rP;
  const effectiveWallD = hubHeight > 0 ? rHub * 2 : pivotOuterDiameter;
  const hasKeyway = pivotBoreDiameter > 0 && keywayWidth > 0 && keywayDepth > 0;
  if (pivotBoreDiameter > 0) {
    const maxBore = effectiveWallD - 3.0;
    if (pivotBoreDiameter > maxBore) {
      fail('PARAMETER', `bellcrank pivotBoreDiameter (${pivotBoreDiameter} mm) leaves insufficient pivot wall`);
    }
    if (hasKeyway) {
      if (keywayWidth >= pivotBoreDiameter * 0.7) {
        fail('PARAMETER', 'bellcrank keywayWidth is too wide for pivotBoreDiameter');
      }
      if (pivotBoreDiameter / 2 + keywayDepth >= effectiveWallD / 2 - 1.2) {
        fail('PARAMETER', 'bellcrank keywayDepth breaks through the pivot hub wall');
      }
    }
  }

  const theta = (armAngle * Math.PI) / 180;
  const c0: XY = [0, 0];
  const c1: XY = [arm1Length, 0];
  const c2: XY = [arm2Length * Math.cos(theta), arm2Length * Math.sin(theta)];

  const alpha1 = Math.asin((rP - rE) / arm1Length);
  const alpha2 = Math.asin((rP - rE) / arm2Length);

  // Tangent normal angles for Arm 1 (along 0) and Arm 2 (along theta).
  const phi1Bot = -(Math.PI / 2 - alpha1);
  const phi1Top = Math.PI / 2 - alpha1;
  const phi2Bot = theta - (Math.PI / 2 - alpha2);
  const phi2Top = theta + (Math.PI / 2 - alpha2);

  const p1BotPivot = ptOnCircle(c0, rP, phi1Bot);
  const p1BotEnd = ptOnCircle(c1, rE, phi1Bot);
  const p1TopEnd = ptOnCircle(c1, rE, phi1Top);
  const p1TopPivot = ptOnCircle(c0, rP, phi1Top);

  const p2BotPivot = ptOnCircle(c0, rP, phi2Bot);
  const p2BotEnd = ptOnCircle(c2, rE, phi2Bot);
  const p2TopEnd = ptOnCircle(c2, rE, phi2Top);
  const p2TopPivot = ptOnCircle(c0, rP, phi2Top);

  // Ensure the end bosses themselves do not collide at small angles.
  const endDist = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]);
  if (endDist <= 2 * rE + 2.0) {
    fail('PARAMETER', 'bellcrank arm ends are too close — increase armAngle or arm lengths');
  }

  // Assemble single exact closed CCW outer contour for the bellcrank plate.
  const outer: ProfileSegmentInput[] = [];
  // 1. Arm 1 bottom flank: p1BotPivot -> p1BotEnd
  outer.push({ kind: 'line', start: p1BotPivot });
  // 2. Arm 1 end cap CCW arc: p1BotEnd -> p1TopEnd (split if > 180°)
  const spanEnd1 = ccwSpan(phi1Bot, phi1Top);
  if (spanEnd1 > Math.PI + 1e-4) {
    const mid1 = phi1Bot + spanEnd1 / 2;
    outer.push({ kind: 'arc', start: p1BotEnd, center: c1, direction: 'ccw' });
    outer.push({ kind: 'arc', start: ptOnCircle(c1, rE, mid1), center: c1, direction: 'ccw' });
  } else {
    outer.push({ kind: 'arc', start: p1BotEnd, center: c1, direction: 'ccw' });
  }
  // 3. Inner crotch between Arm 1 top flank and Arm 2 bottom flank
  if (phi2Bot > phi1Top + 1e-3) {
    // Open pivot arc between the two flanks
    outer.push({ kind: 'line', start: p1TopEnd });
    const innerSpan = ccwSpan(phi1Top, phi2Bot);
    if (innerSpan > Math.PI + 1e-4) {
      const midIn = phi1Top + innerSpan / 2;
      outer.push({ kind: 'arc', start: p1TopPivot, center: c0, direction: 'ccw' });
      outer.push({ kind: 'arc', start: ptOnCircle(c0, rP, midIn), center: c0, direction: 'ccw' });
    } else {
      outer.push({ kind: 'arc', start: p1TopPivot, center: c0, direction: 'ccw' });
    }
    outer.push({ kind: 'line', start: p2BotPivot });
  } else {
    // Two inner flanks intersect cleanly outside the pivot circle
    const qCrotch = intersectLines2D(p1TopEnd, p1TopPivot, p2BotPivot, p2BotEnd);
    if (!qCrotch) {
      fail('GEOMETRY', 'bellcrank inner flanks failed to intersect cleanly');
    }
    outer.push({ kind: 'line', start: p1TopEnd });
    outer.push({ kind: 'line', start: qCrotch });
  }
  // 4. Arm 2 end cap CCW arc: p2BotEnd -> p2TopEnd
  const spanEnd2 = ccwSpan(phi2Bot, phi2Top);
  if (spanEnd2 > Math.PI + 1e-4) {
    const mid2 = phi2Bot + spanEnd2 / 2;
    outer.push({ kind: 'arc', start: p2BotEnd, center: c2, direction: 'ccw' });
    outer.push({ kind: 'arc', start: ptOnCircle(c2, rE, mid2), center: c2, direction: 'ccw' });
  } else {
    outer.push({ kind: 'arc', start: p2BotEnd, center: c2, direction: 'ccw' });
  }
  // 5. Arm 2 top flank: p2TopEnd -> p2TopPivot
  outer.push({ kind: 'line', start: p2TopEnd });
  // 6. Outer pivot back arc CCW: p2TopPivot -> p1BotPivot (always > 0; split into <= 180° segments)
  const backSpan = ccwSpan(phi2Top, phi1Bot);
  if (backSpan > Math.PI + 1e-4) {
    const midBack = phi2Top + backSpan / 2;
    outer.push({ kind: 'arc', start: p2TopPivot, center: c0, direction: 'ccw' });
    outer.push({ kind: 'arc', start: ptOnCircle(c0, rP, midBack), center: c0, direction: 'ccw' });
  } else {
    outer.push({ kind: 'arc', start: p2TopPivot, center: c0, direction: 'ccw' });
  }

  const holes: ProfileSegmentInput[][] = [];
  if (hubHeight === 0 && pivotBoreDiameter > 0) {
    holes.push(
      hasKeyway
        ? boreWithKeywayProfile(pivotBoreDiameter / 2, keywayWidth, keywayDepth)
        : circleProfile(c0, pivotBoreDiameter / 2),
    );
  }
  if (endBoreDiameter > 0) {
    holes.push(circleProfile(c1, endBoreDiameter / 2));
    holes.push(circleProfile(c2, endBoreDiameter / 2));
  }

  // Optional longitudinal stroke-adjustment slot along Arm 1 (+X axis).
  if (slotLength > 0) {
    if (!(slotWidth >= 2)) {
      fail('PARAMETER', 'bellcrank slotWidth must be at least 2 mm when slotLength > 0');
    }
    if (!(slotLength >= slotWidth + 1.0)) {
      fail('PARAMETER', `bellcrank slotLength (${slotLength} mm) must exceed slotWidth + 1 mm`);
    }
    const xSlotMin = rP + 2.5;
    const xSlotMax = arm1Length - rE - 2.5;
    const availLen = xSlotMax - xSlotMin;
    if (slotLength > availLen) {
      fail('PARAMETER', `bellcrank slotLength (${slotLength} mm) exceeds clear span along Arm 1 (${Math.max(0, availLen).toFixed(1)} mm)`);
    }
    const xSlotCenter = (xSlotMin + xSlotMax) / 2;
    const localHalfWidth = rP + ((rE - rP) * (xSlotCenter + slotLength / 2)) / arm1Length;
    if (slotWidth / 2 > localHalfWidth - 1.8) {
      fail('PARAMETER', `bellcrank slotWidth (${slotWidth} mm) leaves insufficient Arm 1 side wall`);
    }
    holes.push(stadiumProfile(xSlotCenter, 0, slotLength, slotWidth));
  }

  const platePrism = prismaticFromProfile({
    outer,
    ...(holes.length > 0 ? { holes } : {}),
    from: 0,
    height: thickness,
    tag: `${at}.plate`,
  });
  let body = brepFromPrismatic(platePrism, { id: `${at}_plate` });

  if (hubHeight > 0) {
    const embed = Math.min(1.0, thickness * 0.45);
    const hubPrism = prismaticFromProfile({
      outer: circleProfile(c0, rHub),
      from: thickness - embed,
      height: hubHeight + embed,
      tag: `${at}.hub`,
    });
    const hubBrep = brepFromPrismatic(hubPrism, { id: `${at}_hub` });
    body = booleanAnalytic(body, hubBrep, 'union', { id: `${at}_u_hub` });

    if (pivotBoreDiameter > 0) {
      const boreProfile = hasKeyway
        ? boreWithKeywayProfile(pivotBoreDiameter / 2, keywayWidth, keywayDepth)
        : circleProfile(c0, pivotBoreDiameter / 2);
      const borePrism = prismaticFromProfile({
        outer: boreProfile,
        from: -1,
        height: thickness + hubHeight + 2,
        tag: `${at}.pivot_bore`,
      });
      const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_pivot_bore` });
      body = booleanAnalytic(body, boreBrep, 'difference', { id: `${at}_d_bore` });
    }
  }

  const chk = checkBrep(body, { strict: true });
  if (!chk.valid || body.bodies.length !== 1) {
    fail('GEOMETRY', `bellcrank did not produce one strict manifold solid${chk.issues.length ? `: ${chk.issues[0]}` : ''}`);
  }
  return body;
}

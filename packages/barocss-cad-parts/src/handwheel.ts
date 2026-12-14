import { circleProfileAt as circleProfile } from './profile-helpers.js';
import { assertFinitePartFields } from './part-validation.js';
// Parametric DIN 950 Spoked Machine Handwheel with optional revolving crank handle (#2838).
//
// Builds an exact watertight analytical B-rep handwheel combining a chamfered circular rim,
// 2–6 equally spaced radial spokes, a central coaxial mounting hub with optional keyed shaft bore,
// and an optional tapered revolving crank handle on the rim.
import { booleanAnalytic } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { transformBrep } from '@barocss/cad/plugin';
import type { ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { revolveProfile } from '@barocss/cad/plugin';

export interface HandwheelSpec {
  readonly outerDiameter: number;
  readonly rimDiameter: number;
  readonly spokeCount: number;
  readonly spokeWidth: number;
  readonly spokeThickness: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
  readonly handleHeight: number;
  readonly handleDiameter: number;
}

const UPRIGHT_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];
const REVOLVE_Y_AXIS = { origin: [0, 0] as XY, direction: [0, 1] as XY };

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

function rotatedRectProfile(x0: number, x1: number, halfW: number, angleRad: number): ProfileSegmentInput[] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const pt = (x: number, y: number): XY => [x * c - y * s, x * s + y * c];
  return [
    { kind: 'line', start: pt(x0, -halfW) },
    { kind: 'line', start: pt(x1, -halfW) },
    { kind: 'line', start: pt(x1, halfW) },
    { kind: 'line', start: pt(x0, halfW) },
  ];
}

/**
 * Build an exact watertight analytical B-rep DIN 950 spoked machine handwheel centered at the origin along +Z (#2838).
 */
export function buildHandwheel(
  spec: HandwheelSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    outerDiameter,
    rimDiameter,
    spokeCount,
    spokeWidth,
    spokeThickness,
    hubDiameter,
    hubHeight,
    boreDiameter,
    keywayWidth,
    keywayDepth,
    handleHeight,
    handleDiameter,
  } = spec;

  assertFinitePartFields(
    'handwheel',
    {
      outerDiameter,
      rimDiameter,
      spokeCount,
      spokeWidth,
      spokeThickness,
      hubDiameter,
      hubHeight,
      boreDiameter,
      keywayWidth,
      keywayDepth,
      handleHeight,
      handleDiameter,
    },
    fail,
  );
  if (!(outerDiameter >= 40)) fail('PARAMETER', 'handwheel outerDiameter must be at least 40 mm');
  if (!(rimDiameter >= 6)) fail('PARAMETER', 'handwheel rimDiameter must be at least 6 mm');
  if (!Number.isInteger(spokeCount) || spokeCount < 2 || spokeCount > 6) {
    fail('PARAMETER', 'handwheel spokeCount must be an integer between 2 and 6');
  }
  if (!(spokeWidth >= 4)) fail('PARAMETER', 'handwheel spokeWidth must be at least 4 mm');
  if (!(spokeThickness >= 3)) fail('PARAMETER', 'handwheel spokeThickness must be at least 3 mm');
  if (!(hubDiameter >= 12)) fail('PARAMETER', 'handwheel hubDiameter must be at least 12 mm');
  if (!(hubHeight >= 8)) fail('PARAMETER', 'handwheel hubHeight must be at least 8 mm');
  if (!(boreDiameter >= 0)) fail('PARAMETER', 'handwheel boreDiameter must be non-negative');
  if (!(keywayWidth >= 0) || !(keywayDepth >= 0)) {
    fail('PARAMETER', 'handwheel keywayWidth and keywayDepth must be non-negative');
  }
  if (!(handleHeight >= 0)) fail('PARAMETER', 'handwheel handleHeight must be non-negative');

  const rOut = outerDiameter / 2;
  const rRimInner = rOut - rimDiameter;
  const rRimCenter = rOut - rimDiameter / 2;
  const rHub = hubDiameter / 2;

  if (!(rRimInner >= rHub + 4)) {
    fail('PARAMETER', `handwheel rim inner radius (${rRimInner.toFixed(1)} mm) must clear hub radius (${rHub.toFixed(1)} mm) by at least 4 mm`);
  }
  if (!(spokeWidth <= hubDiameter - 2)) {
    fail('PARAMETER', `handwheel spokeWidth (${spokeWidth} mm) must be at least 2 mm narrower than hubDiameter (${hubDiameter} mm)`);
  }

  const ch = Math.min(rimDiameter * 0.24, 3.5);
  const rimFlatWall = rimDiameter - 2 * ch;
  if (!(spokeThickness <= Math.min(rimFlatWall + ch * 0.6, hubHeight - 1.5))) {
    fail('PARAMETER', 'handwheel spokeThickness must stay within rim height and hubHeight');
  }

  const rBore = boreDiameter / 2;
  const hasBore = rBore > 1e-4;
  const hasKeyway = hasBore && keywayWidth > 1e-4 && keywayDepth > 1e-4;
  if (hasBore) {
    if (!(rBore <= rHub - 2.0)) {
      fail('PARAMETER', 'handwheel boreDiameter leaves less than 2 mm radial hub wall thickness');
    }
    if (hasKeyway) {
      if (!(keywayWidth < boreDiameter - 0.5)) {
        fail('PARAMETER', 'handwheel keywayWidth must be narrower than boreDiameter');
      }
      if (!(rBore + keywayDepth <= rHub - 1.5)) {
        fail('PARAMETER', 'handwheel keywayDepth leaves less than 1.5 mm radial hub wall thickness');
      }
    }
  }

  const hasHandle = handleHeight > 1e-4;
  if (hasHandle) {
    if (!(handleDiameter >= 6)) {
      fail('PARAMETER', 'handwheel handleDiameter must be at least 6 mm when handleHeight > 0');
    }
    if (!(handleHeight >= 10)) {
      fail('PARAMETER', 'handwheel handleHeight must be at least 10 mm when enabled');
    }
  }

  // Rim vertical placement: aligned near top of hub (authentic DIN 950 cast handwheel stance).
  const zRimCenter = Math.max(rimDiameter / 2, hubHeight - rimDiameter / 2);
  const zRimBot = zRimCenter - rimDiameter / 2;
  const zRimTop = zRimCenter + rimDiameter / 2;

  // 1. Chamfered circular rim via exact 360° revolve around +Z.
  const rimSection: ProfileSegmentInput[] = [
    { kind: 'line', start: [rRimInner + ch, zRimBot] },
    { kind: 'line', start: [rOut - ch, zRimBot] },
    { kind: 'line', start: [rOut, zRimBot + ch] },
    { kind: 'line', start: [rOut, zRimTop - ch] },
    { kind: 'line', start: [rOut - ch, zRimTop] },
    { kind: 'line', start: [rRimInner + ch, zRimTop] },
    { kind: 'line', start: [rRimInner, zRimTop - ch] },
    { kind: 'line', start: [rRimInner, zRimBot + ch] },
  ];
  const rimRevolved = revolveProfile({
    id: `${at}_rim_rev`,
    profile: rimSection,
    axis: REVOLVE_Y_AXIS,
    angle: 360,
  });
  let current = transformBrep(rimRevolved, { matrix: UPRIGHT_FROM_REVOLVE_Y, offset: [0, 0, 0] });

  // 2. Central coaxial hub (cylinder from Z=0 to Z=hubHeight).
  const hubPrism = prismaticFromProfile({
    outer: circleProfile([0, 0], rHub),
    from: 0,
    height: hubHeight,
    tag: `${at}.hub`,
  });
  const hubBrep = brepFromPrismatic(hubPrism, { id: `${at}_hub` });

  // 3. Radial spokes uniting hub to rim cleanly.
  const zSpokeBot = Math.max(0.5, Math.min(hubHeight - spokeThickness - 0.5, zRimCenter - spokeThickness / 2));
  const spokeStartR = Math.max(rBore + 1.0, rHub * 0.65);
  const spokeEndR = rRimCenter;
  let hubAndSpokes = hubBrep;
  for (let i = 0; i < spokeCount; i++) {
    // Half-step offset avoids the revolve seam at theta = 0 while placing a spoke cleanly under the handle.
    const theta = (2 * Math.PI * (i + 0.5)) / spokeCount;
    const spokePrism = prismaticFromProfile({
      outer: rotatedRectProfile(spokeStartR, spokeEndR, spokeWidth / 2, theta),
      from: zSpokeBot,
      height: spokeThickness,
      tag: `${at}.spoke${i}`,
    });
    const spokeBrep = brepFromPrismatic(spokePrism, { id: `${at}_spoke_${i}` });
    hubAndSpokes = booleanAnalytic(hubAndSpokes, spokeBrep, 'union', { id: `${at}_hs_${i}` });
  }

  // Unite rim with hub+spokes.
  current = booleanAnalytic(current, hubAndSpokes, 'union', { id: `${at}_wheel_union` });

  // 4. Optional tapered ergonomic revolving crank handle seated on top of the rim over spoke 0.
  if (hasHandle) {
    const rGrip = handleDiameter / 2;
    const flatHalf = (rimDiameter - 2 * ch) / 2;
    const rNeck = Math.max(1.8, Math.min(rGrip * 0.55, flatHalf * 0.72));
    const embed = Math.min(2.0, rimDiameter * 0.25);
    const neckH = Math.min(5.0, handleHeight * 0.18);
    const tipCh = Math.min(2.0, rGrip * 0.35);
    const handleSection: ProfileSegmentInput[] = [
      { kind: 'line', start: [0, zRimTop - embed] },
      { kind: 'line', start: [rNeck, zRimTop - embed] },
      { kind: 'line', start: [rNeck, zRimTop + neckH] },
      { kind: 'line', start: [rGrip * 0.88, zRimTop + neckH + 2] },
      { kind: 'line', start: [rGrip, zRimTop + handleHeight - tipCh] },
      { kind: 'line', start: [rGrip - tipCh, zRimTop + handleHeight] },
      { kind: 'line', start: [0, zRimTop + handleHeight] },
    ];
    const handleRev = revolveProfile({
      id: `${at}_handle_rev`,
      profile: handleSection,
      axis: REVOLVE_Y_AXIS,
      angle: 360,
    });
    const handleUpright = transformBrep(handleRev, {
      matrix: UPRIGHT_FROM_REVOLVE_Y,
      offset: [rRimCenter * Math.cos(Math.PI / spokeCount), rRimCenter * Math.sin(Math.PI / spokeCount), 0],
    });
    current = booleanAnalytic(current, handleUpright, 'union', { id: `${at}_handle_union` });
  }

  // 5. Optional through shaft bore + keyway cut cleanly through the hub.
  if (hasBore) {
    const boreOuter = hasKeyway
      ? boreWithKeywayProfile(rBore, keywayWidth, keywayDepth)
      : circleProfile([0, 0], rBore);
    const borePrism = prismaticFromProfile({
      outer: boreOuter,
      from: -1,
      height: Math.max(hubHeight, zRimTop) + 2,
      tag: `${at}.bore`,
    });
    const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_bore` });
    current = booleanAnalytic(current, boreBrep, 'difference', { id: `${at}_bore_cut` });
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid || current.bodies.length !== 1) {
    fail('GEOMETRY', `handwheel geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}

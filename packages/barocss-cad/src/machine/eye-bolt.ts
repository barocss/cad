// Parametric DIN 580 Forged Shoulder Lifting Eye Bolt & DIN 582 Lifting Eye Nut (#2846).
//
// Builds an exact watertight analytical B-rep lifting eye combining an upright forged ring
// (octagonal chamfered cross-section in the XZ plane), a coaxial circular seating shoulder collar
// resting at Z = 0, and either a downward chamfered stud shank (DIN 580 bolt) or a base mounting
// bore (DIN 582 nut).
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { transformBrep } from '../brep/brep-transform.js';
import type { ProfileSegmentInput, XY } from '../features/extruded-profile-solid.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import { revolveProfile } from '../features/revolve.js';

export type EyeBoltStyle = 'bolt' | 'nut';

export interface EyeBoltSpec {
  readonly style: EyeBoltStyle;
  readonly eyeInnerDiameter: number;
  readonly ringDiameter: number;
  readonly shoulderDiameter: number;
  readonly shoulderHeight: number;
  readonly shankDiameter: number;
  readonly shankLength: number;
  readonly boreDiameter: number;
  readonly boreDepth: number;
}

const IDENTITY_MAT: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 1, 0,
  0, 0, 1,
];
const UPRIGHT_FROM_REVOLVE_Y: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];
const REVOLVE_Y_AXIS = { origin: [0, 0] as XY, direction: [0, 1] as XY };

function circleProfile(center: XY, radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [center[0] + radius, center[1]], center, direction: 'ccw' },
    { kind: 'arc', start: [center[0] - radius, center[1]], center, direction: 'ccw' },
  ];
}

/**
 * Build an exact watertight analytical B-rep DIN 580 Eye Bolt or DIN 582 Eye Nut seated at Z = 0 (#2846).
 */
export function buildEyeBolt(
  spec: EyeBoltSpec,
  at: string,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never,
): Brep {
  const {
    style,
    eyeInnerDiameter,
    ringDiameter,
    shoulderDiameter,
    shoulderHeight,
    shankDiameter,
    shankLength,
    boreDiameter,
    boreDepth,
  } = spec;

  if (style !== 'bolt' && style !== 'nut') {
    fail('PARAMETER', `eye-bolt style must be bolt or nut (got ${String(style)})`);
  }
  if (!(eyeInnerDiameter >= 8)) fail('PARAMETER', 'eye-bolt eyeInnerDiameter must be at least 8 mm');
  if (!(ringDiameter >= 4)) fail('PARAMETER', 'eye-bolt ringDiameter must be at least 4 mm');
  if (!(shoulderDiameter >= 10)) fail('PARAMETER', 'eye-bolt shoulderDiameter must be at least 10 mm');
  if (!(shoulderHeight >= 4)) fail('PARAMETER', 'eye-bolt shoulderHeight must be at least 4 mm');

  const rRing = ringDiameter / 2;
  const rInner = eyeInnerDiameter / 2;
  const rMajor = rInner + rRing;
  const rShoulder = shoulderDiameter / 2;

  if (!(shoulderDiameter >= ringDiameter + 3)) {
    fail('PARAMETER', `eye-bolt shoulderDiameter (${shoulderDiameter} mm) must be at least 3 mm wider than ringDiameter (${ringDiameter} mm)`);
  }

  if (style === 'bolt') {
    if (!(shankDiameter >= 3)) fail('PARAMETER', 'eye-bolt shankDiameter must be at least 3 mm in bolt style');
    if (!(shankLength >= 4)) fail('PARAMETER', 'eye-bolt shankLength must be at least 4 mm in bolt style');
    if (!(shankDiameter <= shoulderDiameter - 2)) {
      fail('PARAMETER', `eye-bolt shankDiameter (${shankDiameter} mm) must be at least 2 mm narrower than shoulderDiameter (${shoulderDiameter} mm)`);
    }
  } else {
    if (!(boreDiameter >= 3)) fail('PARAMETER', 'eye-bolt boreDiameter must be at least 3 mm in nut style');
    if (!(boreDepth >= 3)) fail('PARAMETER', 'eye-bolt boreDepth must be at least 3 mm in nut style');
    if (!(boreDiameter <= shoulderDiameter - 3)) {
      fail('PARAMETER', `eye-bolt boreDiameter (${boreDiameter} mm) leaves less than 1.5 mm radial wall in shoulderDiameter (${shoulderDiameter} mm)`);
    }
  }

  // 1. Forged circular lifting ring standing upright in XZ plane (axis along Y from revolveProfile).
  const ch = rRing * 0.34;
  const ringSection: ProfileSegmentInput[] = [
    { kind: 'line', start: [rMajor - rRing + ch, -rRing] },
    { kind: 'line', start: [rMajor + rRing - ch, -rRing] },
    { kind: 'line', start: [rMajor + rRing, -rRing + ch] },
    { kind: 'line', start: [rMajor + rRing, rRing - ch] },
    { kind: 'line', start: [rMajor + rRing - ch, rRing] },
    { kind: 'line', start: [rMajor - rRing + ch, rRing] },
    { kind: 'line', start: [rMajor - rRing, rRing - ch] },
    { kind: 'line', start: [rMajor - rRing, -rRing + ch] },
  ];
  const ringRaw = revolveProfile({
    id: `${at}_ring_rev`,
    profile: ringSection,
    axis: REVOLVE_Y_AXIS,
    angle: 360,
  });

  // Embed lower ring arch cleanly into the top of the shoulder collar for a solid forged root.
  const embed = Math.min(shoulderHeight * 0.45, rRing * 0.65);
  const zEyeCenter = shoulderHeight - embed + rMajor;
  const ringPlaced = transformBrep(ringRaw, { matrix: IDENTITY_MAT, offset: [0, 0, zEyeCenter] });

  // 2. Coaxial seating shoulder collar (Z = 0..shoulderHeight) + optional downward DIN 580 stud shank.
  const topCh = Math.min(1.5, shoulderHeight * 0.16, (rShoulder - rRing) * 0.45);
  const baseCh = Math.min(1.0, shoulderHeight * 0.12);
  let bodySection: ProfileSegmentInput[];
  if (style === 'bolt') {
    const rShank = shankDiameter / 2;
    const tipCh = Math.min(1.5, rShank * 0.25, shankLength * 0.25);
    bodySection = [
      { kind: 'line', start: [0, -shankLength] },
      { kind: 'line', start: [rShank - tipCh, -shankLength] },
      { kind: 'line', start: [rShank, -shankLength + tipCh] },
      { kind: 'line', start: [rShank, 0] },
      { kind: 'line', start: [rShoulder - baseCh, 0] },
      { kind: 'line', start: [rShoulder, baseCh] },
      { kind: 'line', start: [rShoulder, shoulderHeight - topCh] },
      { kind: 'line', start: [rShoulder - topCh, shoulderHeight] },
      { kind: 'line', start: [0, shoulderHeight] },
    ];
  } else {
    bodySection = [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [rShoulder - baseCh, 0] },
      { kind: 'line', start: [rShoulder, baseCh] },
      { kind: 'line', start: [rShoulder, shoulderHeight - topCh] },
      { kind: 'line', start: [rShoulder - topCh, shoulderHeight] },
      { kind: 'line', start: [0, shoulderHeight] },
    ];
  }

  const bodyRev = revolveProfile({
    id: `${at}_body_rev`,
    profile: bodySection,
    axis: REVOLVE_Y_AXIS,
    angle: 360,
  });
  const bodyUpright = transformBrep(bodyRev, { matrix: UPRIGHT_FROM_REVOLVE_Y, offset: [0, 0, 0] });

  let current = booleanAnalytic(bodyUpright, ringPlaced, 'union', { id: `${at}_union` });

  // 3. DIN 582 Eye Nut blind mounting bore from Z = 0 upward into the shoulder.
  if (style === 'nut') {
    const maxSafeDepth = zEyeCenter - rInner - 1.5;
    if (!(boreDepth <= maxSafeDepth)) {
      fail('PARAMETER', `eye-bolt boreDepth (${boreDepth} mm) exceeds safe shoulder depth (${maxSafeDepth.toFixed(1)} mm)`);
    }
    const borePrism = prismaticFromProfile({
      outer: circleProfile([0, 0], boreDiameter / 2),
      from: -1,
      height: boreDepth + 1,
      tag: `${at}.bore`,
    });
    const boreBrep = brepFromPrismatic(borePrism, { id: `${at}_bore` });
    current = booleanAnalytic(current, boreBrep, 'difference', { id: `${at}_bore_cut` });
  }

  const check = checkBrep(current, { strict: true });
  if (!check.valid || current.bodies.length !== 1) {
    fail('GEOMETRY', `eye-bolt geometry is invalid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
  }
  return current;
}

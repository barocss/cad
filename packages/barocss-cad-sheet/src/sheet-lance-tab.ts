// Sheet-metal Lance Tab forming tool builder (#2940).
//
// Forms a 3-sided sheared U-cut opening with a single-hinged bent retaining / wire-clip / grounding
// tab (`bendAngle` 20°–90°) and optional centered mounting/tie-down hole on any planar sheet skin face.
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  frameAffine,
  prismaticFromProfile,
  transformBrep,
  type Brep,
  type EnclosureFaceFrame,
  type EnclosureFail,
  type Point,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export type SheetLanceTabDirection = 'up' | 'down';

export interface SheetLanceTabParams {
  readonly center: readonly [number, number];
  /** Tab blade length from hinge root to tip in mm. */
  readonly length: number;
  /** Tab blade width across Y in mm. */
  readonly width: number;
  /** Bend lift angle in degrees (20°–90°). */
  readonly bendAngle: number;
  /** Optional mounting / wire-tie hole diameter centered on the lifted blade (`0` = solid). */
  readonly holeDiameter: number;
  /** Lift direction relative to the picked sheet skin face normal. */
  readonly direction: SheetLanceTabDirection;
  /** In-plane orientation angle in degrees. */
  readonly angleDeg: number;
  /** Parent sheet thickness in mm. */
  readonly sheetThickness: number;
}

export interface SheetLanceTabBuildResult {
  readonly cutters: readonly Brep[];
  readonly additions: readonly Brep[];
}

type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

// Maps prismatic (u=X, v=Z, w=-Y) -> local frame (X, Y, Z), det = +1.
const XZ_TO_LOCAL_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

// Right-handed 180° rotation about X: (x, y, z) -> (x, -y, -z) for downward-bent tabs.
const FLIP_X_180_MATRIX: Matrix3x3 = [
  1, 0, 0,
  0, -1, 0,
  0, 0, -1,
];

const ZERO_OFFSET: Point = [0, 0, 0];

function circleProfile(radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-radius, 0], center: [0, 0], direction: 'ccw' },
  ];
}

/**
 * Build exact analytical B-rep cutter and bent tab solid for a sheet-metal Lance Tab (#2940).
 */
export function buildSheetLanceTabTools(
  frame: EnclosureFaceFrame,
  params: SheetLanceTabParams,
  at: string,
  fail: EnclosureFail,
): SheetLanceTabBuildResult {
  const { center, length, width, bendAngle, holeDiameter, direction, angleDeg, sheetThickness } = params;

  if (direction !== 'up' && direction !== 'down') {
    fail('PARAMETER', `sheet-lance-tab direction must be up or down (got "${String(direction)}")`);
  }
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    fail('PARAMETER', 'sheet-lance-tab center must be finite [u, v] coordinates');
  }
  if (!Number.isFinite(sheetThickness) || !(sheetThickness > 0)) {
    fail('PARAMETER', 'sheet-lance-tab sheetThickness must be finite and positive');
  }
  if (!Number.isFinite(length) || !(length >= 4)) fail('PARAMETER', 'sheet-lance-tab length must be a finite number at least 4 mm');
  if (!Number.isFinite(width) || !(width >= 2.5)) fail('PARAMETER', 'sheet-lance-tab width must be a finite number at least 2.5 mm');
  if (!Number.isFinite(bendAngle) || !(bendAngle >= 20 && bendAngle <= 90)) {
    fail('PARAMETER', `sheet-lance-tab bendAngle (${bendAngle}°) must be between 20° and 90°`);
  }
  if (!Number.isFinite(holeDiameter) || holeDiameter < 0) fail('PARAMETER', 'sheet-lance-tab holeDiameter must be a finite non-negative number');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-lance-tab angle must be finite');

  const t = Math.max(0.3, sheetThickness);
  if (holeDiameter > 0) {
    if (holeDiameter < 1.2) fail('PARAMETER', 'sheet-lance-tab holeDiameter must be at least 1.2 mm when enabled');
    if (holeDiameter > width - 2.0) {
      fail('PARAMETER', `sheet-lance-tab holeDiameter (${holeDiameter} mm) leaves insufficient side margin inside width (${width} mm)`);
    }
    if (holeDiameter > length - t - 2.5) {
      fail('PARAMETER', `sheet-lance-tab holeDiameter (${holeDiameter} mm) exceeds safe blade length margin for length (${length} mm)`);
    }
  }

  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);

  const halfL = length / 2;
  const halfW = width / 2;
  const sideSlit = Math.max(0.35, Math.min(1.0, t * 0.25));
  const tipClearance = Math.max(0.4, Math.min(1.2, t * 0.3));
  const foot = Math.max(t, 1.4);
  const embed = Math.min(0.45, t * 0.35);

  // 1. Punched 3-sided U-cut aperture starting cleanly at the hinge line x = -halfL.
  const xCut0 = -halfL;
  const xCut1 = halfL + tipClearance;
  const yCut = halfW + sideSlit;
  const cutProfile: ProfileSegmentInput[] = [
    { kind: 'line', start: [xCut0, -yCut] },
    { kind: 'line', start: [xCut1, -yCut] },
    { kind: 'line', start: [xCut1, yCut] },
    { kind: 'line', start: [xCut0, yCut] },
  ];
  const cutPrism = prismaticFromProfile({
    outer: cutProfile,
    from: -(t + 0.5),
    height: t + 1.0,
    tag: `${at}.lt_cut`,
  });
  const cutPlaced = transformBrep(brepFromPrismatic(cutPrism, { id: `${at}_lt_cut_raw` }), placement);
  const cutChk = checkBrep(cutPlaced, { strict: true });
  if (!cutChk.valid) fail('GEOMETRY', `sheet-lance-tab cutout is invalid: ${cutChk.issues[0]}`);

  // 2. Single-hinge bent lance tab blade in local (X, Z) extruded across Y in [-halfW, +halfW].
  // Outer skin lies at Z = 0, inner skin at Z = -t (for `up`). Hinge sits at x = -halfL.
  const theta = (bendAngle * Math.PI) / 180;
  const cs = Math.cos(theta);
  const sn = Math.sin(theta);
  // Along-blade unit direction (cs, sn), thickness normal pointing toward hinge-back (-sn, cs).
  const tipOuterX = -halfL + cs * length;
  const tipOuterZ = sn * length;
  const tipBackX = tipOuterX - sn * t;
  const tipBackZ = tipOuterZ + cs * t;

  // Inner root corner where the back face of the blade meets the Z = 0 sheet top face cleanly.
  const rootBackX = -halfL - t / Math.tan(theta / 2) * 0.0 - sn * t;
  const rootBackZ = cs * t;
  // Connect anchored sheet foot [-halfL - foot, -halfL] at depth -embed into the lifted blade cleanly (CCW in XZ).
  const xFootBack = Math.min(-halfL - foot, rootBackX - 0.6);
  const pts: XY[] = [
    [xFootBack, -embed],
    [-halfL, -embed],
    [-halfL, 0],
    [tipOuterX, tipOuterZ],
    [tipBackX, tipBackZ],
  ];
  // If bendAngle < 90°, include the back hinge knee at (-halfL - sn*t, cs*t) -> (xFootBack, 0) smoothly.
  if (rootBackZ > 0.05) {
    pts.push([rootBackX, rootBackZ], [xFootBack, 0]);
  } else {
    pts.push([tipBackX, 0], [xFootBack, 0]);
  }

  const tabPrism = prismaticFromProfile({
    outer: pts.map(p => ({ kind: 'line', start: p })),
    from: -halfW,
    height: width,
    tag: `${at}.lt_tab`,
  });
  let tabLocal = transformBrep(brepFromPrismatic(tabPrism, { id: `${at}_lt_tab_raw` }), {
    matrix: XZ_TO_LOCAL_MATRIX,
    offset: ZERO_OFFSET,
  });

  // 3. Optional centered hole drilled cleanly perpendicular through the lifted blade.
  if (holeDiameter > 0) {
    const holeDist = Math.max(t + holeDiameter / 2 + 1.0, length * 0.56);
    const holeCenterX = -halfL + cs * holeDist - sn * (t * 0.5);
    const holeCenterZ = sn * holeDist + cs * (t * 0.5);
    // Blade normal n = (-sn, 0, cs); map cylinder Z -> n, X -> blade-dir (cs, 0, sn), Y -> (0, 1, 0), det = cs^2 + sn^2 = +1.
    const holeMatrix: Matrix3x3 = [
      cs, 0, -sn,
      0, 1, 0,
      sn, 0, cs,
    ];
    const holePrism = prismaticFromProfile({
      outer: circleProfile(holeDiameter / 2),
      from: -(t + 2.0),
      height: t * 2 + 4.0,
      tag: `${at}.lt_hole`,
    });
    const holeBrep = transformBrep(brepFromPrismatic(holePrism, { id: `${at}_lt_hole_raw` }), {
      matrix: holeMatrix,
      offset: [holeCenterX, 0, holeCenterZ],
    });
    tabLocal = booleanAnalytic(tabLocal, holeBrep, 'difference', { id: `${at}_lt_tab_holed` });
  }

  // Flip cleanly across sheet midplane (z -> -t - z) when direction === 'down'.
  const tabOriented = direction === 'down'
    ? transformBrep(tabLocal, { matrix: FLIP_X_180_MATRIX, offset: [0, 0, -t] })
    : tabLocal;

  const tabPlaced = transformBrep(tabOriented, placement);
  const tabChk = checkBrep(tabPlaced, { strict: true });
  if (!tabChk.valid) fail('GEOMETRY', `sheet-lance-tab solid is invalid: ${tabChk.issues[0]}`);

  return {
    cutters: [cutPlaced],
    additions: [tabPlaced],
  };
}

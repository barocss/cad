// Sheet-metal Card Guide forming tool builder (#2824).
//
// Forms twin parallel raised PCB / slide-panel guide rails flanking a clear slot channel on a planar
// sheet skin face:
// - `lanced`: stamped sheet-metal bridge-arch guide rails with punched-through relief slots underneath.
// - `embossed`: sealed closed-bottom raised guide rails with sloped entry lead-in and rear stop.
import { checkBrep, type Brep } from '@barocss/cad/internal/part-kernel';
import { transformBrep } from '@barocss/cad/internal/part-kernel';
import {
  frameAffine,
  type EnclosureFaceFrame,
  type EnclosureFail,
} from '@barocss/cad/internal/part-kernel';
import type { ProfileSegmentInput, XY } from '@barocss/cad/internal/part-kernel';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/internal/part-kernel';
import type { Point } from '@barocss/cad/internal/part-kernel';

export type SheetCardGuideStyle = 'lanced' | 'embossed';

export interface SheetCardGuideParams {
  readonly center: XY;
  readonly style: SheetCardGuideStyle;
  readonly length: number;
  readonly slotWidth: number;
  readonly railHeight: number;
  readonly railWidth: number;
  readonly leadIn: number;
  readonly angleDeg: number;
  readonly sheetThickness: number;
}

export interface SheetCardGuideBuildResult {
  readonly cutters: readonly Brep[];
  readonly additions: readonly Brep[];
}

// Maps prismatic (u=X, v=Z, w=-Y) -> local frame (X, Y, Z), det = +1.
const RAIL_TO_LOCAL_MATRIX: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

/**
 * Build exact analytical B-rep cutter(s) and raised rail solid(s) for a sheet-metal Card Guide (#2824).
 */
export function buildSheetCardGuideTools(
  frame: EnclosureFaceFrame,
  params: SheetCardGuideParams,
  at: string,
  fail: EnclosureFail,
): SheetCardGuideBuildResult {
  const { center, style, length, slotWidth, railHeight, railWidth, leadIn, angleDeg, sheetThickness } = params;

  if (!(length >= 10)) fail('PARAMETER', 'sheet-card-guide length must be at least 10 mm');
  if (!(slotWidth >= 0.8)) fail('PARAMETER', 'sheet-card-guide slotWidth must be at least 0.8 mm');
  if (!(railWidth >= 1.0)) fail('PARAMETER', 'sheet-card-guide railWidth must be at least 1.0 mm');
  if (!(leadIn >= 0)) fail('PARAMETER', 'sheet-card-guide leadIn must be non-negative');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-card-guide angle must be a finite number');

  const t = Math.max(0.3, sheetThickness);
  if (style === 'lanced') {
    if (!(railHeight >= t + 0.8)) {
      fail('PARAMETER', `sheet-card-guide railHeight (${railHeight} mm) must exceed sheet thickness + 0.8 mm (${(t + 0.8).toFixed(1)} mm) in lanced style`);
    }
  } else if (!(railHeight >= 1.0)) {
    fail('PARAMETER', 'sheet-card-guide railHeight must be at least 1.0 mm');
  }

  const halfL = length / 2;
  const foot = Math.max(t, 1.5);
  const maxRamp = Math.max(0, (length - 2 * foot - 2.0) / 2);
  if (style === 'lanced' && length < 2 * foot + 3.0) {
    fail('PARAMETER', `sheet-card-guide length (${length} mm) is too short for a lanced bridge arch`);
  }
  const ramp = Math.min(leadIn, maxRamp);
  const embed = Math.min(0.45, t * 0.35);

  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);

  const yOffset = slotWidth / 2;
  const sides: readonly [number, number][] = [
    [yOffset, yOffset + railWidth],
    [-(yOffset + railWidth), -yOffset],
  ];

  const cutters: Brep[] = [];
  const additions: Brep[] = [];

  for (let sIdx = 0; sIdx < sides.length; sIdx++) {
    const [yMin, yMax] = sides[sIdx];
    // Because RAIL_TO_LOCAL_MATRIX maps w -> -Y, extrude w in [-yMax, -yMin].
    const wFrom = -yMax;

    if (style === 'lanced') {
      // 1. Punch-through relief slot under the arch span between the two feet.
      const xCut0 = -halfL + foot;
      const xCut1 = halfL - foot;
      const cutProfile: ProfileSegmentInput[] = [
        { kind: 'line', start: [xCut0, yMin] },
        { kind: 'line', start: [xCut1, yMin] },
        { kind: 'line', start: [xCut1, yMax] },
        { kind: 'line', start: [xCut0, yMax] },
      ];
      const cutPrism = prismaticFromProfile({
        outer: cutProfile,
        from: -(t + 0.4),
        height: t + 0.8,
        tag: `${at}.cg_cut${sIdx}`,
      });
      const cutRaw = brepFromPrismatic(cutPrism, { id: `${at}_cg_cut_raw_${sIdx}` });
      const cutPlaced = transformBrep(cutRaw, placement);
      const cutChk = checkBrep(cutPlaced, { strict: true });
      if (!cutChk.valid) fail('GEOMETRY', `sheet-card-guide cutter ${sIdx} is invalid: ${cutChk.issues[0]}`);
      cutters.push(cutPlaced);

      // 2. Arched sheet-metal lanced bridge guide rail spanning the slot.
      const innerH = railHeight - t;
      const pts: XY[] = [
        [-halfL, -embed],
        [-halfL + foot, -embed],
        [-halfL + foot, 0],
      ];
      if (ramp > 1e-3) {
        pts.push(
          [-halfL + foot + ramp, innerH],
          [halfL - foot - ramp, innerH],
        );
      } else {
        pts.push(
          [-halfL + foot, innerH],
          [halfL - foot, innerH],
        );
      }
      pts.push(
        [halfL - foot, 0],
        [halfL - foot, -embed],
        [halfL, -embed],
        [halfL, 0],
      );
      if (ramp > 1e-3) {
        pts.push(
          [halfL - ramp, railHeight],
          [-halfL + ramp, railHeight],
        );
      } else {
        pts.push(
          [halfL, railHeight],
          [-halfL, railHeight],
        );
      }
      pts.push([-halfL, 0]);

      const railPrism = prismaticFromProfile({
        outer: pts.map(p => ({ kind: 'line', start: p })),
        from: wFrom,
        height: railWidth,
        tag: `${at}.cg_rail${sIdx}`,
      });
      const railRaw = brepFromPrismatic(railPrism, { id: `${at}_cg_rail_raw_${sIdx}` });
      const railLocal = transformBrep(railRaw, { matrix: RAIL_TO_LOCAL_MATRIX, offset: ZERO_OFFSET });
      const railPlaced = transformBrep(railLocal, placement);
      const railChk = checkBrep(railPlaced, { strict: true });
      if (!railChk.valid) fail('GEOMETRY', `sheet-card-guide rail ${sIdx} is invalid: ${railChk.issues[0]}`);
      additions.push(railPlaced);
    } else {
      // Embossed closed-bottom guide rail: sloped front entry ramp (-X) + solid top + vertical rear stop (+X).
      const frontRamp = Math.min(leadIn, Math.max(0, length - 2.5));
      const pts: XY[] = [
        [-halfL, -embed],
        [halfL, -embed],
        [halfL, railHeight],
      ];
      if (frontRamp > 1e-3) {
        pts.push([-halfL + frontRamp, railHeight], [-halfL, 0]);
      } else {
        pts.push([-halfL, railHeight]);
      }

      const railPrism = prismaticFromProfile({
        outer: pts.map(p => ({ kind: 'line', start: p })),
        from: wFrom,
        height: railWidth,
        tag: `${at}.cg_emboss${sIdx}`,
      });
      const railRaw = brepFromPrismatic(railPrism, { id: `${at}_cg_emboss_raw_${sIdx}` });
      const railLocal = transformBrep(railRaw, { matrix: RAIL_TO_LOCAL_MATRIX, offset: ZERO_OFFSET });
      const railPlaced = transformBrep(railLocal, placement);
      const railChk = checkBrep(railPlaced, { strict: true });
      if (!railChk.valid) fail('GEOMETRY', `sheet-card-guide rail ${sIdx} is invalid: ${railChk.issues[0]}`);
      additions.push(railPlaced);
    }
  }

  return { cutters, additions };
}

// Public face-edit capability queries, exact semicylinder edit replay, and geometry admission receipts.
import type { Brep } from './brep-core.js';
import type { Curve, Point, Surface } from '../types.js';
import {
  boxCapOffsetFrame,
  boxFaceReplacementFrame,
  boxWallOffsetFrame,
  draftedCapReplacementFrame,
  draftedFaceOffsetFrame,
  draftedWallReplacementFrame,
} from '../features/drafted-cap-offset.js';
import {
  annularCapReplacementFrame,
  boredCapOffsetFrame,
  boredCapReplacementFrame,
  boredPlateWallOffsetFrame,
  boreWallOffsetFrame,
  circularCapReplacementFrame,
  circularWallOffsetFrame,
  readTwoThroughBorePlate,
} from '../features/bored-cap-offset.js';
import {
  exactSemicylinderBoredOuterWallOffsetFrame,
  exactSemicylinderCapOffsetFrame,
  exactSemicylinderCapReplacementAfterWallFrame,
  exactSemicylinderCapReplacementFrame,
  exactSemicylinderMixedOffsetFrame,
  exactSemicylinderSecondWallOffsetFrame,
  exactSemicylinderWallOffsetAfterReplacementFrame,
  exactSemicylinderWallOffsetFrame,
  offsetExactSemicylinderCapIfAdmitted,
  offsetExactSemicylinderMixedOffsetIfAdmitted,
  offsetExactSemicylinderSecondWallIfAdmitted,
  offsetExactSemicylinderWallAfterReplacementIfAdmitted,
  offsetExactSemicylinderWallIfAdmitted,
  replaceExactSemicylinderCapAfterWallIfAdmitted,
  replaceExactSemicylinderCapIfAdmitted,
} from '../features/exact-cylinder-cap-offset.js';
import {
  prismCapReplacementFrame,
  prismWallOffsetFrame,
  prismWallReplacementFrame,
} from '../features/prism-wall-offset.js';
import { closedLShellWallLimit } from '../features/closed-l-shell-profile.js';
import {
  exactPairedElbowOutletOffsetFrame,
  exactPerpendicularAnnularInletOffsetFrame,
  exactPerpendicularAnnularOutletOffsetFrame,
  exactPerpendicularAnnularSweepReceipt,
  type ExactPerpendicularAnnularCapReceipt,
  type ExactPerpendicularAnnularSweepReceipt,
} from './exact-sweep-cap-offset.js';
import { convexPolygonScrewAxisTolerance } from '../internal/convex-polygon-screw-axis.js';
import { triangleClearsScrewAxis, triangleScrewAxisTolerance } from '../internal/triangular-screw-axis.js';

export type { ExactPerpendicularAnnularCapReceipt, ExactPerpendicularAnnularSweepReceipt };

export type FaceEditFamily =
  | 'box-cap'
  | 'box-wall'
  | 'box-face'
  | 'drafted-face'
  | 'drafted-cap'
  | 'drafted-wall'
  | 'prism-wall'
  | 'prism-cap'
  | 'bored-cap'
  | 'bored-plate-wall'
  | 'bore-wall'
  | 'circular-wall'
  | 'circular-cap'
  | 'annular-cap'
  | 'exact-semicylinder-cap'
  | 'exact-semicylinder-wall'
  | 'exact-semicylinder-second-wall'
  | 'exact-semicylinder-mixed'
  | 'exact-semicylinder-wall-after-replacement'
  | 'exact-semicylinder-cap-after-wall'
  | 'exact-semicylinder-bored-outer-wall'
  | 'exact-paired-elbow-outlet'
  | 'exact-perpendicular-annular-inlet'
  | 'exact-perpendicular-annular-outlet';

export interface FaceEditFrame {
  readonly family: FaceEditFamily;
  readonly anchor: Point;
  readonly normal: Point;
  /** For paired cylindrical walls or bores, the participating native face names. */
  readonly faces?: readonly string[];
}

export interface FaceEditCapabilities {
  readonly face: string;
  readonly offset?: FaceEditFrame;
  readonly replacement?: FaceEditFrame;
}

export interface ExactSemicylinderSourceContext {
  readonly id: string;
  readonly surface: Surface;
  readonly thickness: number;
  readonly side?: 'normal' | 'reverse' | 'both';
}

export interface ExactSweepSourceContext {
  readonly id: string;
  readonly mode: 'exact';
  readonly path: Curve;
}

export interface FaceReplacementPlane {
  readonly origin: Point;
  readonly normal: Point;
}

export interface FaceEditCapabilityOptions {
  /** Which capability channels to probe (defaults to 'both'). */
  readonly mode?: 'both' | 'offset' | 'replacement';
  /** Restrict probing to specific families, checked in the given order. */
  readonly families?: readonly FaceEditFamily[];
  /** Admit original non-hexagonal convex polygon walls for prism-wall offsets. */
  readonly allowOriginalPolygon?: boolean;
  /** Authored source for exact-cylinder Thicken face edits. */
  readonly exactSemicylinder?: ExactSemicylinderSourceContext;
  /** Prior wall offset for chained exact-semicylinder edits. */
  readonly priorWallOffset?: { readonly face: string; readonly distance: number };
  /** Prior cap replacement for chained exact-semicylinder wall offsets. */
  readonly priorCapReplacement?: { readonly face: string; readonly plane: FaceReplacementPlane };
  /** Stock & tool B-reps plus cap face for radial-bored exact-semicylinder outer-wall offsets. */
  readonly exactSemicylinderBore?: { readonly stock: Brep; readonly tool: Brep; readonly capFace: string };
  /** Authored sweep context for exact paired-elbow and perpendicular-annular sweep end edits. */
  readonly exactSweep?: ExactSweepSourceContext;
}

const DEFAULT_OFFSET_FAMILIES: readonly FaceEditFamily[] = [
  'exact-perpendicular-annular-inlet',
  'exact-perpendicular-annular-outlet',
  'exact-paired-elbow-outlet',
  'exact-semicylinder-bored-outer-wall',
  'exact-semicylinder-wall-after-replacement',
  'exact-semicylinder-mixed',
  'exact-semicylinder-second-wall',
  'exact-semicylinder-wall',
  'exact-semicylinder-cap',
  'bore-wall',
  'circular-wall',
  'bored-cap',
  'bored-plate-wall',
  'box-cap',
  'box-wall',
  'drafted-face',
  'prism-wall',
];

const DEFAULT_REPLACEMENT_FAMILIES: readonly FaceEditFamily[] = [
  'exact-semicylinder-cap-after-wall',
  'exact-semicylinder-cap',
  'exact-paired-elbow-outlet',
  'box-face',
  'drafted-cap',
  'drafted-wall',
  'prism-cap',
  'prism-wall',
  'bored-cap',
  'circular-cap',
  'annular-cap',
];

function probeOffsetFamily(
  brep: Brep,
  faceName: string,
  family: FaceEditFamily,
  options: FaceEditCapabilityOptions,
): FaceEditFrame | undefined {
  let raw: { anchor: Point; normal: Point; faces?: readonly string[] } | undefined;
  switch (family) {
    case 'exact-perpendicular-annular-inlet':
      raw = options.exactSweep ? exactPerpendicularAnnularInletOffsetFrame(brep, faceName, options.exactSweep) : undefined;
      break;
    case 'exact-perpendicular-annular-outlet':
      raw = options.exactSweep ? exactPerpendicularAnnularOutletOffsetFrame(brep, faceName, options.exactSweep) : undefined;
      break;
    case 'exact-paired-elbow-outlet':
      raw = options.exactSweep ? exactPairedElbowOutletOffsetFrame(brep, faceName, options.exactSweep) : undefined;
      break;
    case 'exact-semicylinder-bored-outer-wall':
      raw = options.exactSemicylinderBore
        ? exactSemicylinderBoredOuterWallOffsetFrame(
          brep,
          options.exactSemicylinderBore.stock,
          options.exactSemicylinderBore.tool,
          faceName,
          options.exactSemicylinderBore.capFace,
        )
        : undefined;
      break;
    case 'exact-semicylinder-wall-after-replacement':
      raw = options.exactSemicylinder && options.priorCapReplacement
        ? exactSemicylinderWallOffsetAfterReplacementFrame(brep, faceName, options.exactSemicylinder, options.priorCapReplacement)
        : undefined;
      break;
    case 'exact-semicylinder-mixed':
      raw = options.exactSemicylinder && options.priorWallOffset
        ? exactSemicylinderMixedOffsetFrame(brep, faceName, options.exactSemicylinder, options.priorWallOffset)
        : undefined;
      break;
    case 'exact-semicylinder-second-wall':
      raw = options.exactSemicylinder && options.priorWallOffset
        ? exactSemicylinderSecondWallOffsetFrame(brep, faceName, options.exactSemicylinder, options.priorWallOffset)
        : undefined;
      break;
    case 'exact-semicylinder-wall':
      raw = options.exactSemicylinder ? exactSemicylinderWallOffsetFrame(brep, faceName, options.exactSemicylinder) : undefined;
      break;
    case 'exact-semicylinder-cap':
      raw = options.exactSemicylinder ? exactSemicylinderCapOffsetFrame(brep, faceName, options.exactSemicylinder) : undefined;
      break;
    case 'bore-wall':
      raw = boreWallOffsetFrame(brep, faceName);
      break;
    case 'circular-wall':
      raw = circularWallOffsetFrame(brep, faceName);
      break;
    case 'bored-cap':
      raw = boredCapOffsetFrame(brep, faceName);
      break;
    case 'bored-plate-wall':
      raw = boredPlateWallOffsetFrame(brep, faceName);
      break;
    case 'box-cap':
      raw = boxCapOffsetFrame(brep, faceName);
      break;
    case 'box-wall':
      raw = boxWallOffsetFrame(brep, faceName);
      break;
    case 'drafted-face':
      raw = draftedFaceOffsetFrame(brep, faceName);
      break;
    case 'prism-wall':
      raw = prismWallOffsetFrame(brep, faceName, options.allowOriginalPolygon ?? false);
      break;
    default:
      return undefined;
  }
  if (!raw) return undefined;
  return raw.faces !== undefined
    ? { family, anchor: raw.anchor, normal: raw.normal, faces: raw.faces }
    : { family, anchor: raw.anchor, normal: raw.normal };
}

function probeReplacementFamily(
  brep: Brep,
  faceName: string,
  family: FaceEditFamily,
  options: FaceEditCapabilityOptions,
): FaceEditFrame | undefined {
  let raw: { anchor: Point; normal: Point } | undefined;
  switch (family) {
    case 'exact-semicylinder-cap-after-wall':
      raw = options.exactSemicylinder && options.priorWallOffset
        ? exactSemicylinderCapReplacementAfterWallFrame(brep, faceName, options.exactSemicylinder, options.priorWallOffset)
        : undefined;
      break;
    case 'exact-semicylinder-cap':
      raw = options.exactSemicylinder ? exactSemicylinderCapReplacementFrame(brep, faceName, options.exactSemicylinder) : undefined;
      break;
    case 'exact-paired-elbow-outlet':
      raw = options.exactSweep ? exactPairedElbowOutletOffsetFrame(brep, faceName, options.exactSweep) : undefined;
      break;
    case 'box-face':
      raw = boxFaceReplacementFrame(brep, faceName);
      break;
    case 'drafted-cap':
      raw = draftedCapReplacementFrame(brep, faceName);
      break;
    case 'drafted-wall':
      raw = draftedWallReplacementFrame(brep, faceName);
      break;
    case 'prism-cap':
      raw = prismCapReplacementFrame(brep, faceName);
      break;
    case 'prism-wall':
      raw = prismWallReplacementFrame(brep, faceName);
      break;
    case 'bored-cap':
      raw = boredCapReplacementFrame(brep, faceName);
      break;
    case 'circular-cap':
      raw = circularCapReplacementFrame(brep, faceName);
      break;
    case 'annular-cap':
      raw = annularCapReplacementFrame(brep, faceName);
      break;
    default:
      return undefined;
  }
  return raw ? { family, anchor: raw.anchor, normal: raw.normal } : undefined;
}

/**
 * Query whether a named B-rep face admits direct offset and/or replacement edits,
 * returning the certified anchor point, outward unit normal, and (for paired cylindrical walls)
 * participating face names.
 */
export function queryFaceEditCapabilities(
  brep: Brep,
  faceName: string,
  options: FaceEditCapabilityOptions = {},
): FaceEditCapabilities {
  const mode = options.mode ?? 'both';
  let offset: FaceEditFrame | undefined;
  let replacement: FaceEditFrame | undefined;
  if (mode === 'both' || mode === 'offset') {
    const families = options.families ?? DEFAULT_OFFSET_FAMILIES;
    for (let i = 0; i < families.length; i++) {
      const hit = probeOffsetFamily(brep, faceName, families[i], options);
      if (hit) { offset = hit; break; }
    }
  }
  if (mode === 'both' || mode === 'replacement') {
    const families = options.families ?? DEFAULT_REPLACEMENT_FAMILIES;
    for (let i = 0; i < families.length; i++) {
      const hit = probeReplacementFamily(brep, faceName, families[i], options);
      if (hit) { replacement = hit; break; }
    }
  }
  return {
    face: faceName,
    ...(offset ? { offset } : {}),
    ...(replacement ? { replacement } : {}),
  };
}

export type ExactSemicylinderFaceEdit =
  | { readonly kind: 'offset-cap'; readonly face: string; readonly distance: number }
  | { readonly kind: 'offset-wall'; readonly face: string; readonly distance: number }
  | { readonly kind: 'offset-second-wall'; readonly face: string; readonly prior: { readonly face: string; readonly distance: number }; readonly distance: number }
  | { readonly kind: 'offset-mixed'; readonly face: string; readonly prior: { readonly face: string; readonly distance: number }; readonly distance: number }
  | { readonly kind: 'offset-wall-after-replacement'; readonly face: string; readonly prior: { readonly face: string; readonly plane: FaceReplacementPlane }; readonly distance: number }
  | { readonly kind: 'replace-cap'; readonly face: string; readonly plane: FaceReplacementPlane }
  | { readonly kind: 'replace-cap-after-wall'; readonly face: string; readonly prior: { readonly face: string; readonly distance: number }; readonly plane: FaceReplacementPlane };

/** Replay an admitted exact-cylinder Thicken face edit directly on its native B-rep. */
export function applyExactSemicylinderFaceEdit(
  brep: Brep,
  source: ExactSemicylinderSourceContext,
  edit: ExactSemicylinderFaceEdit,
): Brep | undefined {
  switch (edit.kind) {
    case 'offset-cap':
      return offsetExactSemicylinderCapIfAdmitted(brep, edit.face, source, edit.distance);
    case 'offset-wall':
      return offsetExactSemicylinderWallIfAdmitted(brep, edit.face, source, edit.distance);
    case 'offset-second-wall':
      return offsetExactSemicylinderSecondWallIfAdmitted(brep, edit.face, source, edit.prior, edit.distance);
    case 'offset-mixed':
      return offsetExactSemicylinderMixedOffsetIfAdmitted(brep, edit.face, source, edit.prior, edit.distance);
    case 'offset-wall-after-replacement':
      return offsetExactSemicylinderWallAfterReplacementIfAdmitted(brep, edit.face, source, edit.prior, edit.distance);
    case 'replace-cap':
      return replaceExactSemicylinderCapIfAdmitted(brep, edit.face, source, edit.plane);
    case 'replace-cap-after-wall':
      return replaceExactSemicylinderCapAfterWallIfAdmitted(brep, edit.face, source, edit.prior, edit.plane);
  }
}

/** Maximum wall thickness bound for an exact cardinal L-shaped closed shell profile. */
export function queryClosedLShellWallLimit(
  points: readonly (readonly [number, number])[],
  height: number,
): number | undefined {
  return closedLShellWallLimit(points as readonly [number, number][], height);
}

export interface ScrewAxisClearance {
  readonly clears: boolean;
  readonly tolerance?: number;
}

/** Check whether a local 2D triangle or strictly convex polygon clears the external screw axis at the origin. */
export function queryScrewAxisClearance(
  local: readonly (readonly [number, number])[],
  kind: 'triangle' | 'convex-polygon' = 'convex-polygon',
): ScrewAxisClearance {
  if (kind === 'triangle') {
    const tolerance = triangleScrewAxisTolerance(local);
    const clears = triangleClearsScrewAxis(local);
    return tolerance === undefined ? { clears } : { clears, tolerance };
  }
  const tolerance = convexPolygonScrewAxisTolerance(local);
  return tolerance === undefined ? { clears: false } : { clears: true, tolerance };
}

export interface TwoThroughBorePlateOpening {
  readonly face: string;
  readonly z: number;
}

export interface TwoThroughBorePlateBore {
  readonly center: readonly [number, number];
  readonly diameter: number;
  readonly faces: readonly string[];
}

export interface TwoThroughBorePlateReceipt {
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly openings: readonly [TwoThroughBorePlateOpening, TwoThroughBorePlateOpening];
  readonly bores: readonly TwoThroughBorePlateBore[];
}

/** Verify and read two circular through-bores and their common exterior caps in a rectangular plate. */
export function inspectTwoThroughBorePlate(brep: Brep): TwoThroughBorePlateReceipt | undefined {
  return readTwoThroughBorePlate(brep) as TwoThroughBorePlateReceipt | undefined;
}

/** Verify and read the end-cap and junction receipt for a perpendicular annular exact sweep. */
export function inspectPerpendicularAnnularSweep(
  brep: Brep,
  sweep: ExactSweepSourceContext,
): ExactPerpendicularAnnularSweepReceipt | undefined {
  return exactPerpendicularAnnularSweepReceipt(brep, sweep);
}

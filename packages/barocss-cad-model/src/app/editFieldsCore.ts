// Core feature-editor fields for sketches, extrusions, sweeps, lofts, holes, finishes, shells, transforms, and patterns.
import { withExtrusionHeight } from '../doc/graph';
import { dimNumber, HOLE_PLANE, type Axis, type Dim, type HolePattern, type ModelNode } from '../doc/types';
import { circularPatternCountRange, circularPatternStep } from '../engine/circularPatternSpan';
import { eligibleCurvePatternPaths } from '../engine/curveFeaturePattern';
import { eligibleFillPatternRegions, fillRegionSnapshot } from '../engine/fillFeaturePattern';
import { isJoinedBossPatternSource } from '../engine/joinedBossPattern';
import { SEW_TOLERANCE_LABEL, sewTolerance } from '../engine/sew';
import { boxShellWalls, perFaceWallKey, perFaceWallLabel, sameWallNormal } from '../engine/shellWalls';
import { setSplitOutputSide } from '../engine/splitOutput';
import { add, dot, scale, sub } from '../engine/vec3';
import { circularPatternDirection, setCircularPatternDirection } from './circularPatternDirection';
import { axes, EMPTY_DIM_CONTEXT, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import {
  anchoredCut, cutDepthModeField, editableCutDepth, editableHoleEnd, editableRevolveSketchAxis,
  filletSection, filletSectionField, holeEndField, holeThreadField, isSketchAnchoredCut,
  revolveSketchAxisField, shellCornerField, shellOpening, shellOpeningField, sketchFields,
} from './editFieldHelpers';
import { filletRadiusMode, setFilletRadiusMode } from './filletRadiusMode';
import { fixedRevolveAxisPosition, setFixedRevolveAxisPosition } from './fixedRevolveAxisPosition';
import { hasLineArcScrewSections, hasLineArcTurnSections } from './lineArcScrew';
import { copyLoftGuide } from './loftGuides';
import { loftSectionSourceFields } from './loftSectionEdit';
import {
  closedCubic, defaultSweepDirection, racetrackPathPattern, sweepFixedAxes,
  sweepFrameOptions, sweepGuideChoices, sweepMidpointScale, sweepMidpointTwist, sweepPath,
} from './profileCommands';
import type { StudioDoc } from '../engine/doc';
import { canSetShellCorner, shellCornerOptions } from './shellCorner';
import { smoothLoftHeightField } from './smoothLoftHeight';
import { hasExternalScrewSections, hasTriangularTurnSections, smoothLoftTurnAngleField, smoothLoftTurnWidthField } from './smoothLoftTurn';
import { splitNormalComponentsField } from './splitNormalComponents';

type OpenSweepRail = { degree: number; controlPoints: readonly unknown[]; knots: readonly number[]; weights: readonly number[] };

const AXIS_XYZ_OPTIONS = axes(['x', 'y', 'z']);
const PLANE_PLACEMENT_OPTIONS = [{ value: 'ratio', label: 'Ratio (0–1)' }, { value: 'distance', label: 'Distance (mm)' }] as const;
const MEASURE_FROM_OPTIONS = [{ value: 'start', label: 'Start' }, { value: 'end', label: 'End' }] as const;
const TANGENT_FLIP_OPTIONS = [{ value: 'forward', label: 'Along tangent (+T)' }, { value: 'flipped', label: 'Flipped (−T)' }] as const;
const OPPOSITE_FLIP_OPTIONS = [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Opposite / Flipped' }] as const;
const ANGLE_FLIP_OPTIONS = [{ value: 'forward', label: 'Forward (+angle)' }, { value: 'flipped', label: 'Reversed (−angle)' }] as const;
const DEFAULT_FLIP_OPTIONS = [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Flipped' }] as const;
const MIDPLANE_BRANCH_OPTIONS = [{ value: 'primary', label: 'Internal / primary' }, { value: 'alternate', label: 'Alternate (orthogonal)' }] as const;
const THIN_EXTRUDE_SIDE_OPTIONS = [
  { value: 'one-side', label: 'One side' },
  { value: 'other-side', label: 'Other side' },
  { value: 'symmetric', label: 'Symmetric' },
] as const;
const THIN_EXTRUDE_CAP_OPTIONS = [
  { value: 'miter', label: 'Miter' },
  { value: 'round', label: 'Round' },
  { value: 'square', label: 'Square' },
] as const;
const REVOLVE_DIRECTION_OPTIONS = [
  { value: 'one-side', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two-sided', label: 'Two-sided' },
] as const;
const BEND_TOWARD_OPTIONS = [
  { value: 'x', label: '+X' },
  { value: '-x', label: '−X' },
  { value: 'y', label: '+Y' },
  { value: '-y', label: '−Y' },
] as const;
const FILLET_RADIUS_MODE_OPTIONS = [{ value: 'constant', label: 'Constant' }, { value: 'varying', label: 'Varying' }] as const;
const OVERFLOW_ROLL_OPTIONS = [{ value: 'no', label: 'Strict' }, { value: 'yes', label: 'Roll over step' }] as const;
const KEEP_EDGE_OPTIONS = [{ value: 'no', label: 'Off' }, { value: 'yes', label: 'Keep edge' }] as const;
const OVERFLOW_MODE_OPTIONS = Object.freeze([{ value: 'none', label: 'Strict' }, { value: 'auto', label: 'Auto consume' }]);
const CHAMFER_PROFILE_OPTIONS = [
  { value: 'equal', label: 'Equal (45°)' },
  { value: 'two-distance', label: 'Two distances' },
  { value: 'distance-angle', label: 'Distance & angle' },
] as const;
const NO_YES_DEFAULT_FLIPPED_OPTIONS = [{ value: 'no', label: 'Default' }, { value: 'yes', label: 'Flipped' }] as const;
const THICKEN_SIDE_OPTIONS = [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }, { value: 'both', label: 'Both' }] as const;
const EMBOSS_ENGRAVE_OPTIONS = [{ value: 'emboss', label: 'Emboss' }, { value: 'engrave', label: 'Engrave' }] as const;
const TEXT_ORIENTATION_OPTIONS = [{ value: 'auto', label: 'Longer side' }, { value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] as const;
const PLACE_ORIENTATION_OPTIONS = [{ value: 'flush', label: 'Flush (opposing)' }, { value: 'coplanar', label: 'Coplanar (same side)' }] as const;
const PLACE_LINEUP_OPTIONS = [{ value: 'touch', label: 'Touch only' }, { value: 'centre', label: 'Touch, middles lined up' }] as const;
const OUTWARD_FLIPPED_OPTIONS = [{ value: 'no', label: 'Outward' }, { value: 'yes', label: 'Flipped' }] as const;
const CURVE_PATTERN_MODE_OPTIONS = [{ value: 'count', label: 'Count' }, { value: 'spacing', label: 'Spacing (mm)' }, { value: 'ratios', label: 'Ratios' }] as const;
const CURVE_PATTERN_ORIENTATION_OPTIONS = [
  { value: 'follow-tangent', label: 'Follow tangent (RMF)' },
  { value: 'keep-orientation', label: 'Keep orientation' },
  { value: 'surface-normal', label: 'Surface normal' },
] as const;
const PATTERN_RESULT_OPTIONS = [{ value: 'one', label: 'One body' }, { value: 'separate', label: 'Separate bodies' }] as const;
const KEEP_TOOL_OPTIONS = [{ value: 'consume', label: 'Consume tool' }, { value: 'keep', label: 'Keep tool body' }] as const;
const SPLIT_OUTPUT_SIDE_OPTIONS = [{ value: 'both', label: 'Both' }, { value: 'negative', label: 'Negative' }, { value: 'positive', label: 'Positive' }] as const;
const LIP_GROOVE_MODE_OPTIONS = [{ value: 'lip', label: 'Lip' }, { value: 'groove', label: 'Groove' }] as const;
const INNER_OUTER_OPTIONS = [{ value: 'inner', label: 'Inner' }, { value: 'outer', label: 'Outer' }] as const;
const VENT_PATTERN_OPTIONS = [{ value: 'linear', label: 'Linear' }, { value: 'honeycomb', label: 'Honeycomb' }, { value: 'radial', label: 'Radial' }] as const;
const WEB_PATTERN_OPTIONS = [
  { value: 'grid', label: 'Grid' },
  { value: 'cross', label: 'Cross (+)' },
  { value: 'diagonal', label: 'Diagonal (×)' },
  { value: 'radial', label: 'Radial spokes' },
] as const;
const PLASTIC_REST_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised pad' },
  { value: 'recessed', label: 'Recessed pocket' },
  { value: 'stepped', label: 'Stepped PCB seat' },
] as const;
const PLASTIC_REST_SHAPE_OPTIONS = [
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'stadium', label: 'Stadium / slot' },
  { value: 'circle', label: 'Circle' },
] as const;
const LIVING_HINGE_PATTERN_OPTIONS = [
  { value: 'staggered', label: 'Staggered kerf' },
  { value: 'straight', label: 'Parallel slots' },
  { value: 'lattice', label: 'Lattice (2-3 split)' },
] as const;
const SNAP_GROOVE_STYLE_OPTIONS = [
  { value: 'pocket', label: 'Recessed pocket' },
  { value: 'window', label: 'Through window' },
  { value: 'loop', label: 'Raised catch loop' },
] as const;
const KEYHOLE_SLOT_STYLE_OPTIONS = [
  { value: 'through', label: 'Through keyhole' },
  { value: 'stepped', label: 'Stepped locking undercut' },
] as const;
const CAPTIVE_NUT_ENTRY_OPTIONS = [
  { value: 'top', label: 'Drop-in hex pocket' },
  { value: 'side', label: 'Side-entry slide trap' },
] as const;
const PANEL_CUTOUT_STYLE_OPTIONS = [
  { value: 'double-d', label: 'Double-D flats' },
  { value: 'd-flat', label: 'Single D-flat' },
  { value: 'keyed', label: 'Keyed notch' },
] as const;
const CABLE_GROMMET_STYLE_OPTIONS = [
  { value: 'round', label: 'Round cable bore' },
  { value: 'slot', label: 'Stadium cable slot' },
  { value: 'twin', label: 'Twin parallel bores' },
] as const;
const CELL_GRID_MODE_OPTIONS = [{ value: 'raised', label: 'Raised' }, { value: 'cut', label: 'Cut' }] as const;
const CELL_GRID_SHAPE_OPTIONS = [
  { value: 'diamond', label: 'Diamond' },
  { value: 'hex', label: 'Hexagon' },
  { value: 'square', label: 'Square' },
  { value: 'circle', label: 'Circle' },
  { value: 'sketch', label: 'Custom sketch' },
] as const;
const CELL_GRID_CLIP_OPTIONS = [
  { value: 'whole', label: 'Whole cells only' },
  { value: 'free', label: 'Trim at boundary (free)' },
] as const;
const CELL_GRID_FLIP_OPTIONS = [
  { value: 'false', label: 'No mirror' },
  { value: 'true', label: 'Alternating mirror (row+col odd)' },
] as const;
const CELL_GRID_THROUGH_OPTIONS = [{ value: 'false', label: 'Blind pocket' }, { value: 'true', label: 'Through wall' }] as const;
const CONTINUITY_C0_G1_OPTIONS = [{ value: 'C0', label: 'C0 (position)' }, { value: 'G1', label: 'G1 (tangent)' }] as const;
const SURFACE_EXTENT_OPTIONS = [
  { value: 'one', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two', label: 'Two sides' },
] as const;
const SURFACE_NORMAL_FLIP_OPTIONS = [{ value: 'normal', label: 'Along normal' }, { value: 'flip', label: 'Flipped' }] as const;
const SURFACE_REVOLVE_FLIP_OPTIONS = [{ value: 'normal', label: 'Counter-clockwise' }, { value: 'flip', label: 'Clockwise (flipped)' }] as const;
const RAIL_REVOLVE_SCALE_OPTIONS = [{ value: 'radial-proportional', label: 'Radial proportional' }, { value: 'rigid-offset', label: 'Rigid offset' }] as const;
const RAIL_REVOLVE_CAP_OPTIONS = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No (open)' }] as const;
const RAIL_REVOLVE_SOLID_OPTIONS = [{ value: 'yes', label: 'Solid body' }, { value: 'no', label: 'Sheet surface' }] as const;
const SURFACE_LOFT_TRANSITION_OPTIONS = [{ value: 'ruled', label: 'Ruled (linear)' }, { value: 'smooth', label: 'Smooth (cubic)' }] as const;
const SURFACE_LOFT_CLOSED_OPTIONS = [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed ring' }] as const;
const SURFACE_SWEEP_ORIENTATION_OPTIONS = [
  { value: 'perpendicular', label: 'Perpendicular (follow path)' },
  { value: 'parallel', label: 'Parallel (keep angle)' },
] as const;
const OFFSET_SURFACE_FLIP_OPTIONS = [{ value: 'normal', label: 'Outward normal' }, { value: 'flip', label: 'Flipped (inward)' }] as const;
const RULED_SURFACE_DIR_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'tangent', label: 'Tangent' },
  { value: 'direction', label: 'Direction vector' },
] as const;
const RULED_CORNER_OPTIONS = [{ value: 'miter', label: 'Miter' }, { value: 'split', label: 'Split' }] as const;
const NO_YES_OPTIONS = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;
const TRIM_KEEP_SIDE_OPTIONS = [
  { value: 'positive', label: 'Positive (+normal)' },
  { value: 'negative', label: 'Negative (-normal)' },
  { value: 'outside', label: 'Outside tool' },
  { value: 'inside', label: 'Inside tool' },
  { value: 'both', label: 'Keep both split regions' },
] as const;
const EXTEND_SURFACE_MODE_OPTIONS = [{ value: 'natural', label: 'Natural (G2 curved)' }, { value: 'linear', label: 'Linear (G1 tangent)' }] as const;
const EXTEND_SURFACE_SIDE_OPTIONS = [
  { value: 'u-max', label: 'U max' },
  { value: 'u-min', label: 'U min' },
  { value: 'v-max', label: 'V max' },
  { value: 'v-min', label: 'V min' },
] as const;
const CAP_SURFACE_MODE_OPTIONS = [{ value: 'solid', label: 'Solid (close volume)' }, { value: 'sheet', label: 'Sheet (keep surface)' }] as const;
const UNTRIM_SURFACE_MODE_OPTIONS = [{ value: 'internal', label: 'Internal holes' }, { value: 'all', label: 'All edges (full surface)' }] as const;
const BLEND_SURFACE_CONTINUITY_OPTIONS = [
  { value: 'g1', label: 'G1 Tangent' },
  { value: 'g2', label: 'G2 Curvature' },
  { value: 'g0', label: 'G0 Position' },
] as const;
const NETWORK_SURFACE_MODE_OPTIONS = [{ value: 'smooth', label: 'Smooth (G2)' }, { value: 'ruled', label: 'Ruled (C0)' }] as const;
const BLEND_SURFACE_TOGGLE_OPTIONS = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;
const FACE_KNURL_PATTERN_OPTIONS = [
  { value: 'diamond', label: 'Diamond (RGE)' },
  { value: 'straight', label: 'Straight (RAA)' },
  { value: 'diagonal-right', label: 'Diagonal R (RBL)' },
  { value: 'diagonal-left', label: 'Diagonal L (RBR)' },
] as const;
const FACE_KNURL_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised (proud)' },
  { value: 'cut', label: 'Cut (flush OD)' },
] as const;
const FACE_KNURL_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
const CRUSH_RIB_PROFILE_OPTIONS = [
  { value: 'pointed', label: 'Pointed (triangular)' },
  { value: 'flat', label: 'Flat (trapezoidal)' },
] as const;
const CRUSH_RIB_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
const SUBD_STEPS_OPTIONS = [{ value: '1', label: '1 step (standard)' }, { value: '2', label: '2 steps (finer G1 caps)' }] as const;
const POINT_CLOUD_COLORMAP_OPTIONS = [
  { value: 'turbo', label: 'Turbo' },
  { value: 'viridis', label: 'Viridis' },
  { value: 'coolwarm', label: 'Cool-Warm' },
  { value: 'grayscale', label: 'Grayscale' },
] as const;
const FACE_DOME_SHAPE_OPTIONS = [
  { value: 'elliptical', label: 'Elliptical' },
  { value: 'spherical', label: 'Spherical' },
] as const;
const FACE_DOME_DIRECTION_OPTIONS = [
  { value: 'convex', label: 'Convex (dome)' },
  { value: 'concave', label: 'Concave (dish)' },
] as const;
const FACE_DOME_STYLE_OPTIONS = [
  { value: 'continuous', label: 'Smooth' },
  { value: 'faceted', label: 'Faceted' },
] as const;

function openNurbsRail(path: OpenSweepRail): boolean {
  if (path.degree < 3 || path.degree > 5) return false;
  const first = path.controlPoints[0], last = path.controlPoints.at(-1);
  if (Array.isArray(first) && Array.isArray(last) && first.length === 3 && last.length === 3
    && first.every((x, i) => Number.isFinite(x) && x === last[i])) return false;
  return true;
}

function sweepOpenPathChoices(doc: Pick<StudioDoc, 'direct'>) {
  return doc.direct?.objects.flatMap(({ id, hidden }) => {
    if (hidden) return [];
    const copy = sweepPath(doc, [id]);
    return typeof copy !== 'string' && openNurbsRail(copy.path)
      ? [{ value: id, label: copy.name, copied: copy }] : [];
  }) ?? [];
}

export function editFieldsCore(
  nodes: Nodes,
  i: number,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] {
  const node = nodes[i], out: RawEditField[] = [];
  if (!node) return out;
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);

  switch (node.kind) {
    case 'plane-along-path': {
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Position by',
        options: PLANE_PLACEMENT_OPTIONS,
        get: n => self<typeof node>(n).distanceMm !== undefined ? 'distance' : 'ratio',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'distance') {
            delete next.t;
            next.distanceMm = cur.distanceMm ?? 0;
          } else {
            delete next.distanceMm;
            next.t = cur.t ?? 0.5;
          }
          return replace(n, i, next);
        },
      });
      if (node.distanceMm !== undefined) {
        number('distanceMm', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distanceMm ?? 0), (n, v) => {
          const cur = n as typeof node;
          const next = { ...cur, distanceMm: Math.max(0, v) };
          delete next.t;
          return next;
        });
      } else {
        number('t', 'Ratio t', undefined, n => (n as typeof node).t ?? 0.5, (n, v) => {
          const cur = n as typeof node;
          const next = { ...cur, t: Math.min(1, Math.max(0, v)) };
          delete next.distanceMm;
          return next;
        });
      }
      out.push({
        kind: 'choice',
        key: 'fromEnd',
        label: 'Measure from',
        options: MEASURE_FROM_OPTIONS,
        get: n => self<typeof node>(n).fromEnd ? 'end' : 'start',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'end') next.fromEnd = true;
          else delete next.fromEnd;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: TANGENT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'tangent-plane': {
      if (node.angleDeg !== undefined || (!node.referencePoint && !node.parallelPlane)) {
        number('angleDeg', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angleDeg ?? 0), (n, angleDeg) => ({
          ...(n as typeof node),
          angleDeg,
        }));
      }
      if (node.elevationDeg !== undefined) {
        number('elevationDeg', 'Elevation', '°', (n, ctx) => ctx.num((n as typeof node).elevationDeg ?? 0), (n, elevationDeg) => ({
          ...(n as typeof node),
          elevationDeg,
        }));
      }
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Orientation',
        options: OPPOSITE_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'plane-at-angle': {
      number('angleDeg', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angleDeg), (n, angleDeg) => ({
        ...(n as typeof node),
        angleDeg,
      }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Direction',
        options: ANGLE_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'three-point-plane': {
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'midplane': {
      out.push({
        kind: 'choice',
        key: 'alternate',
        label: 'Bisector',
        options: MIDPLANE_BRANCH_OPTIONS,
        get: n => self<typeof node>(n).alternate ? 'alternate' : 'primary',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'alternate') next.alternate = true;
          else delete next.alternate;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'offset-plane': {
      number('offset', 'Offset', 'mm', (n, ctx) => ctx.num((n as typeof node).offset), (n, offset) => ({ ...(n as typeof node), offset }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'driven-sketch': case 'sketch': return sketchFields(nodes, i, '', parameters);
    case 'region-extrude':
      number('h', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      break;
    case 'extrude': {
      if (editableCutDepth(nodes, i)) out.push(cutDepthModeField(i));
      out.push(...sketchFields(nodes, node.sketch, '', parameters));
      if (node.cutDepth === 'through' || (node.to !== undefined && node.height === undefined)) break;
      out.push({
        kind: 'number', key: 'h', label: 'Distance', unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => {
          const height = ctx.num(self<typeof node>(n).height ?? 0);
          return isSketchAnchoredCut(n, i) ? Math.abs(height) : height;
        },
        set: (n, height) => {
          const current = self<typeof node>(n);
          if (isSketchAnchoredCut(n, i)) {
            return Number.isFinite(height) && height > 0 ? replace(n, i, anchoredCut(current, height, current.draft ?? 0)) : [...n];
          }
          return replace(n, i, withExtrusionHeight(current, n[current.sketch], height));
        },
      });
      // An extrusion starts at this distance along the sketch normal, not at a world Z coordinate.
      const profile = nodes[node.sketch];
      const n = profile?.kind === 'sketch' ? profile.plane?.normal : undefined;
      const startLabel = n && (n[0] !== 0 || n[1] !== 0) ? 'Start offset' : 'Start Z';
      number('from', startLabel, 'mm', (n, ctx) => ctx.num((n as typeof node).from ?? 0), (n, v) => ({ ...(n as typeof node), from: v }));
      out.push({
        kind: 'number', key: 'draft', label: 'Draft', unit: '°',
        get: n => self<typeof node>(n).draft ?? 0,
        set: (n, draft) => {
          const tool = self<typeof node>(n);
          if (!Number.isFinite(draft)) return [...n];
          return replace(n, i, isSketchAnchoredCut(n, i) ? anchoredCut(tool, Math.abs(Number(tool.height)), draft) : { ...tool, draft });
        },
      });
      break;
    }
    case 'thin-extrude':
      if (node.sketch !== undefined) out.push(...sketchFields(nodes, node.sketch, '', parameters));
      number('wallThickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).wallThickness), (n, wallThickness) => (wallThickness > 0 ? { ...(n as typeof node), wallThickness } : n));
      out.push({
        kind: 'choice', key: 'wallSide', label: 'Side',
        options: THIN_EXTRUDE_SIDE_OPTIONS,
        get: n => self<typeof node>(n).wallSide ?? 'one-side',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), wallSide: v as typeof node['wallSide'] }),
      });
      out.push({
        kind: 'choice', key: 'endCap', label: 'End cap',
        options: THIN_EXTRUDE_CAP_OPTIONS,
        get: n => self<typeof node>(n).endCap ?? 'miter',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), endCap: v as typeof node['endCap'] }),
      });
      if ((node.extent ?? 'blind') !== 'to-object') {
        number('h', node.extent === 'two-sided' ? 'Distance 1' : 'Distance', 'mm',
          (n, ctx) => ctx.num((n as typeof node).height ?? 10),
          (n, height) => ({ ...(n as typeof node), height }));
      }
      if (node.extent === 'two-sided') {
        number('height2', 'Distance 2', 'mm',
          (n, ctx) => ctx.num((n as typeof node).height2 ?? 0),
          (n, height2) => (height2 >= 0 ? { ...(n as typeof node), height2 } : n));
      }
      number('from', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).from ?? 0), (n, from) => ({ ...(n as typeof node), from }));
      number('draft', 'Draft', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      if (node.extent === 'two-sided') {
        number('draft2', 'Draft 2', '°', n => (n as typeof node).draft2 ?? (n as typeof node).draft ?? 0, (n, draft2) => ({ ...(n as typeof node), draft2 }));
      }
      break;
    case 'revolve': {
      const fixedAxis = scope?.doc?.direct === undefined && !scope?.doc?.instances?.length ? fixedRevolveAxisPosition(nodes, i) : undefined;
      if (fixedAxis) out.push({
        kind: 'number', key: 'fixedAxisPosition', label: fixedAxis.coordinate === 0 ? 'Axis X' : 'Axis Y', unit: 'mm',
        get: ns => fixedRevolveAxisPosition(ns, i)?.value ?? NaN, set: (ns, value) => setFixedRevolveAxisPosition(ns, i, value),
      });
      if (editableRevolveSketchAxis(nodes, i)) out.push(revolveSketchAxisField(i));
      out.push(...sketchFields(nodes, node.sketch, '', parameters));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: REVOLVE_DIRECTION_OPTIONS,
        get: n => {
          const d = self<typeof node>(n).direction;
          return d === 'symmetric' || d === 'two-sided' ? d : 'one-side';
        },
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const curAngle = cur.angle ?? 360;
          if (value === 'symmetric') {
            const next: typeof node = { ...cur, direction: 'symmetric', angle: curAngle >= 360 ? 180 : curAngle };
            delete next.angle2;
            return replace(n, i, next);
          }
          if (value === 'two-sided') {
            const angle = curAngle >= 360 ? 120 : curAngle;
            const angle2 = cur.angle2 && cur.angle2 > 0 ? Math.min(cur.angle2, Math.max(1, 360 - angle)) : Math.min(60, Math.max(1, 360 - angle));
            return replace(n, i, { ...cur, direction: 'two-sided', angle, angle2 });
          }
          const next: typeof node = { ...cur };
          delete next.direction;
          delete next.angle2;
          return replace(n, i, next);
        },
      });
      const angleLabel = node.direction === 'symmetric' ? 'Total angle' : node.direction === 'two-sided' ? 'Angle 1' : 'Angle';
      number('deg', angleLabel, '°', n => (n as typeof node).angle ?? 360, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.direction === 'two-sided') {
        number('deg2', 'Angle 2', '°', n => (n as typeof node).angle2 ?? 60, (n, v) => ({ ...(n as typeof node), angle2: v }));
      }
      break;
    }
    case 'sweep-curve': {
      if (!node.mode) return [];
      const sketch = nodes[node.sketch];
      const rectangle = node.mode === 'exact' && sketch?.kind === 'sketch' && sketch.profile === 'rectangle'
        && !sketch.holes?.length && racetrackPathPattern(node.path);
      const fields = sketchFields(nodes, node.sketch, '', parameters).filter(({ key }) => key === 'dia' || (rectangle && (key === 'w' || key === 'd')));
      if ((node.sectionLaw || node.frameLaw) && !node.guide && closedCubic(node.path)) fields.push({
        kind: 'choice', key: 'sweepFrame', label: 'Section frame', options: sweepFrameOptions,
        get: n => {
          const law = self<typeof node>(n).frameLaw;
          return typeof law === 'string' ? law : law?.kind ?? 'automatic';
        },
        set: (n, value) => {
          const current = self<typeof node>(n);
          if (value === 'frenet' || value === 'binormal') return replace(n, i, { ...current, frameLaw: value });
          if (value === 'fixed') {
            if (typeof current.frameLaw === 'object' && current.frameLaw?.kind === 'fixed') return [...n];
            return replace(n, i, { ...current, frameLaw: { kind: 'fixed', direction: defaultSweepDirection } });
          }
          if (value !== 'automatic') return [...n];
          const updated = { ...current, sectionLaw: current.sectionLaw ?? { twist: 0, scale: 1 } };
          delete updated.frameLaw;
          return replace(n, i, updated);
        },
      });
      if (typeof node.frameLaw === 'object' && node.frameLaw?.kind === 'fixed') fields.push(...sweepFixedAxes.map(({ key, label }, axis): RawEditField => ({
        kind: 'number', key, label,
        get: n => {
          const law = self<typeof node>(n).frameLaw;
          return typeof law === 'object' && law?.kind === 'fixed' ? law.direction[axis] : defaultSweepDirection[axis];
        },
        set: (n, value) => {
          const current = self<typeof node>(n), law = current.frameLaw;
          if (typeof law !== 'object' || law?.kind !== 'fixed') return [...n];
          const direction: typeof law.direction = [law.direction[0], law.direction[1], law.direction[2]];
          direction[axis] = value;
          return replace(n, i, { ...current, frameLaw: { kind: 'fixed', direction } });
        },
      })));
      if (node.sectionLaw || node.guide || node.frameLaw) {
        fields.push({
          kind: 'number', key: sweepMidpointTwist.key, label: sweepMidpointTwist.label, unit: '°',
          get: n => self<typeof node>(n).sectionLaw?.twist ?? 0,
          set: (n, twist) => {
            const current = self<typeof node>(n);
            return replace(n, i, { ...current, sectionLaw: { twist, scale: current.sectionLaw?.scale ?? 1 } });
          },
        }, {
          kind: 'number', key: sweepMidpointScale.key, label: sweepMidpointScale.label,
          get: n => self<typeof node>(n).sectionLaw?.scale ?? 1,
          set: (n, scaleVal) => {
            const current = self<typeof node>(n);
            return replace(n, i, { ...current, sectionLaw: { twist: current.sectionLaw?.twist ?? 0, scale: scaleVal } });
          },
        });
      }
      if (node.mode === 'exact' && openNurbsRail(node.path) && scope?.doc) {
        const saved = scope.doc.nodes?.[i];
        const original = saved?.kind === 'sweep-curve' ? { name: saved.name, path: saved.path } : { name: node.name, path: node.path };
        const originalKey = JSON.stringify(original);
        const openPaths = sweepOpenPathChoices(scope.doc).filter(item => JSON.stringify(item.copied) !== originalKey);
        if (openPaths.length) fields.push({
          kind: 'choice', key: 'sweepOpenPath', label: 'Path (copied)',
          options: [{ value: '', label: original.name + ' (copied)' }, ...openPaths.map(({ value, label }) => ({ value, label }))],
          get: n => {
            const current = self<typeof node>(n), key = JSON.stringify({ name: current.name, path: current.path });
            return key === originalKey ? '' : openPaths.find(item => JSON.stringify(item.copied) === key)?.value ?? '';
          },
          set: (n, value) => {
            const chosen = value === '' ? original : openPaths.find(item => item.value === value)?.copied;
            return chosen ? replace(n, i, { ...self<typeof node>(n), name: chosen.name, path: chosen.path }) : [...n];
          },
        });
      }
      if (!node.guide || !scope?.doc) return fields;
      const available = sweepGuideChoices(scope.doc, node.path);
      const saved = scope.doc.nodes?.[i], original = (saved?.kind === 'sweep-curve' ? saved.guide : undefined) ?? node.guide;
      if (available.length) fields.push({
        kind: 'choice', key: 'sweepGuide', label: 'Section guide',
        options: [{ value: '', label: original.name + ' (copied)' }, ...available.map(({ value, label }) => ({ value, label }))],
        get: n => {
          const guide = JSON.stringify(self<typeof node>(n).guide);
          return guide === JSON.stringify(original) ? '' : available.find(item => JSON.stringify(item.guide) === guide)?.value ?? '';
        },
        set: (n, value) => {
          const guide = value === '' ? original : available.find(item => item.value === value)?.guide;
          return guide ? replace(n, i, { ...self<typeof node>(n), guide }) : [...n];
        },
      });
      return fields;
    }
    case 'sweep':
      out.push(...sketchFields(nodes, node.sketch, '', parameters));
      node.path.forEach((st, k) => {
        const step = (n: ModelNode) => (n as typeof node).path[k], put = (n: ModelNode, s: typeof st) => ({ ...(n as typeof node), path: (n as typeof node).path.map((x, j) => j === k ? s : x) });
        if (st.kind === 'straight') number('run' + k, `Run ${k + 1}`, 'mm', (n, ctx) => ctx.num((step(n) as typeof st).length), (n, v) => put(n, { ...(step(n) as typeof st), length: v }));
        else {
          number('bend' + k, `Bend ${k + 1} radius`, 'mm', (n, ctx) => ctx.num((step(n) as typeof st).radius), (n, v) => {
            const cur = step(n) as typeof st;
            const hasSpec = Boolean(cur.spec ?? (n as typeof node).spec);
            return put(n, { ...cur, radius: v, ...(hasSpec ? { radiusOverride: true } : {}) });
          });
          number('bendAngle' + k, `Bend ${k + 1} angle`, '°', n => (step(n) as typeof st).angle, (n, v) => put(n, { ...(step(n) as typeof st), angle: v }));
          out.push({
            kind: 'choice', key: 'toward' + k, label: `Bend ${k + 1} toward`, options: BEND_TOWARD_OPTIONS,
            get: n => (self<typeof node>(n).path[k] as typeof st).toward, set: (n, v) => replace(n, i, put(self(n), { ...(self<typeof node>(n).path[k] as typeof st), toward: v as typeof st.toward })),
          });
        }
      });
      break;
    case 'loft': {
      const height = smoothLoftHeightField(node, i);
      if (height) out.push(height);
      const angle = smoothLoftTurnAngleField(nodes, i);
      if (angle) {
        out.push(angle);
        const width = smoothLoftTurnWidthField(nodes, i);
        if (width) out.push(width);
      }
      if (hasTriangularTurnSections(nodes, i) || hasExternalScrewSections(nodes, i)
        || hasLineArcScrewSections(nodes, i) || hasLineArcTurnSections(nodes, i)) break;
      out.push(...loftSectionSourceFields(nodes, i, node, parameters));
      if (!node.guides && !angle) node.sections.forEach((sec, k) => {
        out.push(...sketchFields(nodes, sec.sketch, `Section ${k + 1} · `, parameters));
        if (!Object.hasOwn(sec, 'frame')) number('z' + k, `Section ${k + 1} · height`, 'mm', (n, ctx) => ctx.num((n as typeof node).sections[k].z), (n, v) => ({ ...(n as typeof node), sections: (n as typeof node).sections.map((x, j) => j === k && !Object.hasOwn(x, 'frame') && x.frame === undefined ? { ...x, z: v } : x) }));
      });
      if (node.guides) {
        const frame = node.sections[0].frame, second = node.sections[1]?.frame;
        const middleOrigin = frame && second && (node.sections.length === 3 ? second.origin
          : add(frame.origin, scale(sub(second.origin, frame.origin), 0.5)));
        for (const slot of [0, 1] as const) for (const axis of [0, 1] as const) {
          const direction = frame && (axis === 0 ? frame.xAxis : frame.yAxis);
          const coordinate = (point: readonly number[]) => middleOrigin && direction ? dot(sub(point, middleOrigin), direction) : point[axis];
          number(`loftGuideControl${slot}${axis}`, `Guide ${slot + 1} middle ${frame ? 'section ' : ''}${axis === 0 ? 'X' : 'Y'}`, 'mm',
            n => coordinate((n as typeof node).guides![slot].controlPoints[1]),
            (n, value) => {
              const current = n as typeof node, guides = structuredClone(current.guides!);
              const guide = guides[slot], [start, middle, end] = guide.controlPoints;
              const moved = direction ? add(middle, scale(direction, value - coordinate(middle))) : [...middle] as [number, number, number];
              if (!direction) moved[axis] = value;
              const next = { ...guide, controlPoints: [start, moved, end] as const };
              return { ...current, guides: slot === 0 ? [next, guides[1]] : [guides[0], next] };
            });
        }
      }
      if (node.sections.length >= 3 && !node.guide && !node.guides && node.sections.every(section => section.frame === undefined))
        out.push({ kind: 'toggle', key: 'smooth', label: 'Smooth', get: n => !!self<typeof node>(n).smooth, set: (n, v) => replace(n, i, { ...self<typeof node>(n), smooth: v }) });
      if (node.guide?.kind === 'nurbs' && node.sections.every(section => section.frame === undefined) && scope?.doc?.direct) {
        const source = scope.doc;
        const available = source.direct?.objects.flatMap(object => {
          if (object.hidden) return [];
          const copied = copyLoftGuide(source, object.id);
          return copied.ok && copied.guide.kind === 'nurbs' ? [{ value: object.id, label: copied.name, guide: copied.guide }] : [];
        }) ?? [];
        if (available.length) {
          const original = scope.originalLoft?.guide?.kind === 'nurbs' ? scope.originalLoft.guide : node.guide;
          const same = (a: typeof original, b: typeof original) => JSON.stringify(a) === JSON.stringify(b);
          out.push({
            kind: 'choice', key: 'loftGuide', label: 'Guide (copied)',
            options: [{ value: '', label: 'Current copied guide' }, ...available.map(({ value, label }) => ({ value, label }))],
            get: n => {
              const guide = self<typeof node>(n).guide;
              return guide?.kind === 'nurbs' && !same(guide, original) ? available.find(item => same(guide, item.guide))?.value ?? '' : '';
            },
            set: (n, value) => {
              const guide = value === '' ? original : available.find(item => item.value === value)?.guide;
              if (!guide) return [...n];
              const current = self<typeof node>(n);
              if (current.guide?.kind === 'nurbs' && same(guide, current.guide)) return [...n];
              return replace(n, i, { ...current, guide });
            },
          });
        }
      }
      break;
    }
    case 'blind-drill-hole':
      number('dia', 'Diameter', 'mm', (n, ctx) => ctx.num((n as typeof node).radius) * 2, (n, v) => ({ ...(n as typeof node), radius: v / 2 }));
      (['X', 'Y'] as const).forEach((axis, k) => number('c' + k, 'Centre ' + axis, 'mm', (n, ctx) => ctx.num((n as typeof node).center[k]), (n, v) => {
        const center: [Dim, Dim] = [...(n as typeof node).center];
        center[k] = v;
        return { ...(n as typeof node), center };
      }));
      number('depth', 'Cylindrical depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, v) => ({ ...(n as typeof node), depth: v }));
      number('pointAngle', 'Drill point angle', '°', n => (n as typeof node).pointAngle ?? 118, (n, v) => ({ ...(n as typeof node), pointAngle: v }));
      break;
    case 'hole':
      if (editableHoleEnd(nodes, i)) out.push(holeEndField(i));
      if (node.thread) out.push(holeThreadField(nodes, i, scope));
      number('dia', 'Diameter', 'mm', (n, ctx) => ctx.num((n as typeof node).radius) * 2, (n, v) => ({ ...(n as typeof node), radius: v / 2 }));
      HOLE_PLANE[node.axis ?? 'z'].forEach((axis, k) => number('c' + k, 'Centre ' + axis.toUpperCase(), 'mm', (n, ctx) => ctx.num((n as typeof node).center[k]), (n, v) => { const c = [...(n as typeof node).center] as [Dim, Dim]; c[k] = v; return { ...(n as typeof node), center: c }; }));
      if (node.depth !== undefined) number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, v) => ({ ...(n as typeof node), depth: v }));
      if (node.countersink !== undefined) {
        number('csk', 'Countersink Ø', 'mm', n => (n as typeof node).countersink ?? 0, (n, v) => ({ ...(n as typeof node), countersink: v }));
        number('csa', 'Countersink angle', '°', n => (n as typeof node).countersinkAngle ?? 90, (n, v) => ({ ...(n as typeof node), countersinkAngle: v }));
      }
      if (node.pattern) {
        number('count', 'Copies', undefined, n => (n as typeof node).pattern?.count ?? 1, (n, v) => ({ ...(n as typeof node), pattern: { ...(n as typeof node).pattern!, count: v } }), { min: 1, max: 64 });
        const selector = 'step' in node.pattern ? 'step' : 'about';
        const label = selector === 'step' ? 'Step ' : 'Circle centre ';
        const coordinates = (pattern: HolePattern | undefined) => {
          if (!pattern) return undefined;
          if (selector === 'step') return 'step' in pattern ? pattern.step : undefined;
          return 'about' in pattern ? pattern.about : undefined;
        };
        HOLE_PLANE[node.axis ?? 'z'].forEach((axis, k) => number(selector + k, label + axis.toUpperCase(), 'mm',
          n => coordinates((n as typeof node).pattern)?.[k] ?? NaN,
          (n, value) => {
            const hole = n as typeof node, pattern = hole.pattern;
            const previous = coordinates(pattern);
            if (!pattern || !previous || !Number.isFinite(value)) return hole;
            const point: [number, number] = [...previous];
            point[k] = value;
            return { ...hole, pattern: { ...pattern, [selector]: point } };
          }));
      }
      break;
    case 'fillet':
      if (scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && filletRadiusMode(nodes, i)) out.push({ kind: 'choice', key: 'filletRadiusMode', label: 'Radius mode', options: FILLET_RADIUS_MODE_OPTIONS, get: ns => filletRadiusMode(ns, i)?.mode ?? '', set: (ns, value) => setFilletRadiusMode(ns, i, value) });
      if (scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && filletSection(nodes, i)) out.push(filletSectionField(i));
      if (node.radii) {
        const k = (n: ModelNode) => n as typeof node, last = node.radii.length - 1;
        const hasPositionedRadii = node.edges.length >= 3 && node.radii.length === node.edges.length && node.radii.every(p => !p.atEnd && p.fraction === undefined);
        if (hasPositionedRadii) {
          node.radii.forEach((point, idx) => {
            number(`r${idx}`, `Radius at ${point.at.join(', ')}`, 'mm', (n, ctx) => ctx.num(k(n).radii![idx].radius), (n, v) => ({
              ...k(n), radii: k(n).radii!.map((p, j) => j === idx ? { ...p, radius: v } : p),
            }));
          });
        } else {
          number('r', 'Start radius', 'mm', (n, ctx) => ctx.num(k(n).radii![0].radius), (n, v) => ({ ...k(n), radius: v, radii: k(n).radii!.map((p, idx) => idx === 0 ? { ...p, radius: v } : p) }));
          number('r1', 'End radius', 'mm', (n, ctx) => ctx.num(k(n).radii![last].radius), (n, v) => ({ ...k(n), radii: k(n).radii!.map((p, idx) => idx === last ? { ...p, radius: v } : p) }));
          const interior = node.radii.slice(1, last);
          if ((interior.length === 1 || interior.length === 2) && interior.every(point => point.fraction !== undefined)) {
            interior.forEach((_, index) => {
              const station = index + 1, key = index === 0 ? 'station' : 'station2';
              const label = interior.length === 1 ? 'Interior' : `Interior ${station}`;
              number(key + 'At', label + ' position (%)', undefined, n => k(n).radii![station].fraction! * 100, (n, v) => ({
                ...k(n), radii: k(n).radii!.map((p, idx) => idx === station ? { ...p, fraction: v / 100 } : p),
              }));
              number(key + 'Radius', label + ' radius', 'mm', (n, ctx) => ctx.num(k(n).radii![station].radius), (n, v) => ({
                ...k(n), radii: k(n).radii!.map((p, idx) => idx === station ? { ...p, radius: v } : p),
              }));
            });
          }
        }
      } else number('r', 'Radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius), (n, v) => ({ ...(n as typeof node), radius: v }));
      if (node.section?.kind === 'conic') number('rho', 'Rho', undefined, n => ((n as typeof node).section as { rho: number }).rho, (n, v) => ({ ...(n as typeof node), section: { kind: 'conic', rho: v } }));
      if (node.section?.kind === 'g2') number('tension', 'Tension', undefined, n => ((n as typeof node).section as { tension?: number }).tension ?? 0.5, (n, v) => ({ ...(n as typeof node), section: { kind: 'g2', tension: v } }));
      out.push({
        kind: 'choice', key: 'rollOver', label: 'Step roll-over',
        options: OVERFLOW_ROLL_OPTIONS,
        get: ns => self<typeof node>(ns).rollOver ? 'yes' : 'no',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'yes') next.rollOver = true; else delete next.rollOver;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'keepTopEdge', label: 'Keep top edge',
        options: KEEP_EDGE_OPTIONS,
        get: ns => self<typeof node>(ns).keepTopEdge ? 'yes' : 'no',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'yes') next.keepTopEdge = true; else delete next.keepTopEdge;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'overflow', label: 'Face overflow',
        options: OVERFLOW_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).overflow ?? 'none',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') next.overflow = 'auto'; else delete next.overflow;
          return replace(ns, i, next);
        },
      });
      break;
    case 'keyway': {
      const k = (n: ModelNode) => n as typeof node;
      number('b', 'Width', 'mm', (n, ctx) => ctx.num(k(n).width), (n, v) => ({ ...k(n), width: v }));
      number('t2', 'Depth', 'mm', (n, ctx) => ctx.num(k(n).depth), (n, v) => ({ ...k(n), depth: v }));
      number('angle', 'Angle', '°', n => k(n).angle ?? 0, (n, v) => {
        const next = { ...k(n) }; if (v === 0) delete next.angle; else next.angle = v; return next;
      });
      break;
    }
    case 'face-fillet': number('r', 'Radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius), (n, v) => ({ ...(n as typeof node), radius: v })); break;
    case 'chamfer': {
      const k = (n: ModelNode) => n as typeof node;
      const modeOf = (c: typeof node): 'equal' | 'two-distance' | 'distance-angle' =>
        c.distance2 !== undefined ? 'two-distance' : c.angle !== undefined ? 'distance-angle' : 'equal';
      out.push({
        kind: 'choice', key: 'chamferProfile', label: 'Type',
        options: CHAMFER_PROFILE_OPTIONS,
        get: ns => modeOf(self<typeof node>(ns)),
        set: (ns, value) => {
          if (value !== 'equal' && value !== 'two-distance' && value !== 'distance-angle') return [...ns];
          const cur = self<typeof node>(ns), next = { ...cur };
          const baseD = dimNumber(cur.distance, parameters);
          if (value === 'equal') {
            delete next.distance2; delete next.angle; delete next.flip;
          } else if (value === 'two-distance') {
            delete next.angle;
            if (next.distance2 === undefined) next.distance2 = Number.isFinite(baseD) && baseD > 0 ? baseD : 2;
          } else {
            delete next.distance2;
            if (next.angle === undefined) next.angle = 30;
          }
          return replace(ns, i, next);
        },
      });
      const mode = modeOf(node);
      number('d', mode === 'two-distance' ? 'Distance 1' : 'Distance', 'mm', (n, ctx) => ctx.num(k(n).distance), (n, v) => ({ ...k(n), distance: v }));
      if (mode === 'two-distance') {
        number('d2', 'Distance 2', 'mm', (n, ctx) => ctx.num(k(n).distance2 ?? k(n).distance), (n, v) => ({ ...k(n), distance2: v }));
      }
      if (mode === 'distance-angle') {
        number('angle', 'Angle', '°', n => k(n).angle ?? 30, (n, v) => ({ ...k(n), angle: v }));
      }
      if (mode !== 'equal') {
        out.push({
          kind: 'choice', key: 'flip', label: 'Direction',
          options: NO_YES_DEFAULT_FLIPPED_OPTIONS,
          get: ns => self<typeof node>(ns).flip ? 'yes' : 'no',
          set: (ns, value) => {
            const next = { ...self<typeof node>(ns) };
            if (value === 'yes') next.flip = true; else delete next.flip;
            return replace(ns, i, next);
          },
        });
      }
      out.push({
        kind: 'choice', key: 'overflow', label: 'Face overflow',
        options: OVERFLOW_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).overflow ?? 'none',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') next.overflow = 'auto'; else delete next.overflow;
          return replace(ns, i, next);
        },
      });
      break;
    }
    case 'thicken':
      number('t', 'Thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).thickness), (n, v) => ({ ...(n as typeof node), thickness: v }));
      out.push({
        kind: 'choice', key: 'side', label: 'Side', options: THICKEN_SIDE_OPTIONS,
        get: ns => self<typeof node>(ns).side ?? 'normal', set: (ns, value) => {
          if (!['normal', 'reverse', 'both'].includes(value)) throw new Error('[VALUE] Thicken side is normal, reverse or both.');
          const next = { ...self<typeof node>(ns) };
          if (value === 'normal') delete next.side; else next.side = value as 'reverse' | 'both';
          return replace(ns, i, next);
        },
      });
      break;
    case 'sew': number('tol', SEW_TOLERANCE_LABEL, 'mm', n => (n as typeof node).tolerance ?? 0, (n, v) => { const next = { ...(n as typeof node) }; if (next.targets?.length) { if (!Number.isFinite(v) || v < 0 || v > 1) return next; } else { sewTolerance(next.surfaces ?? [], v); } if (v > 0) next.tolerance = v; else delete next.tolerance; return next; }); break;
    case 'face-thread':
      number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).pitch), (n, pitch) => ({ ...(n as typeof node), pitch }));
      number('len', 'Length (0: whole face)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length === 0) delete next.length; else next.length = length; return next;
      });
      if (node.diameter !== undefined) {
        number('diameter', 'Nominal Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).diameter!), (n, diameter) => ({ ...(n as typeof node), diameter }));
      }
      if (node.diameter === undefined) number('relief', 'Relief groove', 'mm', (n, ctx) => {
        const thread = n as typeof node;
        if (thread.relief !== undefined) return ctx.num(thread.relief);
        return dimNumber(thread.pitch, parameters);
      }, (n, relief) => ({ ...(n as typeof node), relief }));
      number('flankAngle', 'Flank angle', '°', (n, ctx) => ctx.num((n as typeof node).flankAngle ?? 60), (n, flankAngle) => {
        const next = { ...(n as typeof node) }; if (flankAngle === 60) delete next.flankAngle; else next.flankAngle = flankAngle; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0), (n, startOffset) => {
        const next = { ...(n as typeof node) }; if (startOffset === 0) delete next.startOffset; else next.startOffset = startOffset; return next;
      });
      for (const [key, label, options] of [
        ['hand', 'Hand', [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }]],
        ['end', 'From', [{ value: '+', label: 'The + end' }, { value: '-', label: 'The − end' }]],
      ] as const) out.push({
        kind: 'choice', key, label, options: [...options],
        get: ns => self<typeof node>(ns)[key] ?? options[0].value,
        set: (ns, value) => {
          if (!options.some(option => option.value === value)) return [...ns];
          const next = { ...self<typeof node>(ns) };
          if (value === options[0].value) delete next[key];
          else if (key === 'hand') next.hand = 'left'; else next.end = '-';
          return replace(ns, i, next);
        },
      });
      break;
    case 'face-dome':
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({
        ...(n as typeof node),
        height: Math.max(0.2, height),
      }));
      out.push({
        kind: 'choice',
        key: 'shape',
        label: 'Profile',
        options: FACE_DOME_SHAPE_OPTIONS,
        get: ns => self<typeof node>(ns).shape ?? 'elliptical',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'spherical') next.shape = 'spherical';
          else delete next.shape;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Direction',
        options: FACE_DOME_DIRECTION_OPTIONS,
        get: ns => self<typeof node>(ns).direction ?? 'convex',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'concave') next.direction = 'concave';
          else delete next.direction;
          return replace(ns, i, next);
        },
      });
      number('inset', 'Rim inset', 'mm', (n, ctx) => ctx.num((n as typeof node).inset ?? 0), (n, inset) => {
        const next = { ...(n as typeof node) };
        if (inset <= 0) delete next.inset;
        else next.inset = inset;
        return next;
      });
      out.push({
        kind: 'choice',
        key: 'style',
        label: 'Style',
        options: FACE_DOME_STYLE_OPTIONS,
        get: ns => (self<typeof node>(ns).continuous === false ? 'faceted' : 'continuous'),
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'faceted') next.continuous = false;
          else delete next.continuous;
          return replace(ns, i, next);
        },
      });
      break;
    case 'crush-rib':
      out.push({
        kind: 'choice', key: 'profile', label: 'Profile',
        options: CRUSH_RIB_PROFILE_OPTIONS,
        get: ns => self<typeof node>(ns).profile ?? 'pointed',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), profile: v === 'flat' ? 'flat' : 'pointed' }),
      });
      number('count', 'Ribs', undefined, n => (n as typeof node).count ?? 3, (n, v) => ({ ...(n as typeof node), count: Math.max(3, Math.min(12, Math.round(v))) }), { min: 3, max: 12 });
      number('height', 'Protrusion', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 0.5), (n, height) => ({ ...(n as typeof node), height: Math.max(0.1, height) }));
      number('width', 'Base width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 1.2), (n, width) => ({ ...(n as typeof node), width: Math.max(0.3, width) }));
      number('leadIn', 'Lead-in chamfer', 'mm', (n, ctx) => ctx.num((n as typeof node).leadIn ?? 1.2), (n, leadIn) => ({ ...(n as typeof node), leadIn: Math.max(0, leadIn) }));
      number('len', 'Length (0: auto)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length <= 0) delete next.length; else next.length = length; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0.5), (n, startOffset) => ({ ...(n as typeof node), startOffset: Math.max(0, startOffset) }));
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      out.push({
        kind: 'choice', key: 'end', label: 'Entry end',
        options: CRUSH_RIB_END_OPTIONS,
        get: ns => self<typeof node>(ns).end ?? '+',
        set: (ns, v) => {
          const next = { ...self<typeof node>(ns) };
          if (v === '-') next.end = '-'; else delete next.end;
          return replace(ns, i, next);
        },
      });
      break;
    case 'face-knurl':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: FACE_KNURL_PATTERN_OPTIONS,
        get: ns => self<typeof node>(ns).pattern ?? 'diamond',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), pattern: (v === 'straight' || v === 'diagonal-right' || v === 'diagonal-left' ? v : 'diamond') }),
      });
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: FACE_KNURL_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).mode ?? 'raised',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), mode: v === 'cut' ? 'cut' : 'raised' }),
      });
      number('count', 'Teeth', undefined, n => (n as typeof node).count ?? 24, (n, v) => ({ ...(n as typeof node), count: Math.max(8, Math.min(64, Math.round(v))) }), { min: 8, max: 64 });
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 0.6), (n, depth) => ({ ...(n as typeof node), depth: Math.max(0.15, depth) }));
      if ((node.pattern ?? 'diamond') !== 'straight') {
        number('helixAngle', 'Helix angle', '°', n => (n as typeof node).helixAngle ?? 30, (n, v) => ({ ...(n as typeof node), helixAngle: Math.max(15, Math.min(45, v)) }), { min: 15, max: 45 });
      }
      number('len', 'Length (0: auto)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length <= 0) delete next.length; else next.length = length; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 1), (n, startOffset) => ({ ...(n as typeof node), startOffset: Math.max(0, startOffset) }));
      out.push({
        kind: 'choice', key: 'end', label: 'From',
        options: FACE_KNURL_END_OPTIONS,
        get: ns => self<typeof node>(ns).end ?? '+',
        set: (ns, v) => {
          const next = { ...self<typeof node>(ns) };
          if (v === '-') next.end = '-'; else delete next.end;
          return replace(ns, i, next);
        },
      });
      break;
    case 'transform-face':
      if (node.mode === 'normal-offset') {
        number('distance', 'Normal distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 0), (n, distance) => ({ ...(n as typeof node), distance }));
      } else if (node.mode === 'resize-cylinder') {
        number('radius', 'New radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius ?? 5), (n, radius) => ({ ...(n as typeof node), radius }));
      } else if (node.mode === 'translate') {
        number('dx', 'Offset X', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[0]), (n, x) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [x, cur[1], cur[2]] }; });
        number('dy', 'Offset Y', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[1]), (n, y) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], y, cur[2]] }; });
        number('dz', 'Offset Z', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[2]), (n, z) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], cur[1], z] }; });
      } else {
        number('angle', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angle ?? 0), (n, angle) => ({ ...(n as typeof node), angle }));
      }
      break;
    case 'direct-move-edge':
      if (node.mode === 'fillet') {
        number('radius', 'Fillet radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius ?? 1), (n, radius) => ({ ...(n as typeof node), radius }));
      } else if (node.mode === 'chamfer') {
        number('distance', 'Chamfer distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 1), (n, distance) => ({ ...(n as typeof node), distance }));
        if (node.distance2 !== undefined) {
          number('distance2', 'Second distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance2 ?? 1), (n, distance2) => ({ ...(n as typeof node), distance2 }));
        }
      } else if (node.mode === 'slide') {
        number('distance', 'Slide distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 0), (n, distance) => ({ ...(n as typeof node), distance }));
      } else if (node.mode === 'tilt') {
        number('angle', 'Tilt angle', '°', (n, ctx) => ctx.num((n as typeof node).angle ?? 0), (n, angle) => ({ ...(n as typeof node), angle }));
      } else {
        number('dx', 'Offset X', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[0]), (n, x) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [x, cur[1], cur[2]] }; });
        number('dy', 'Offset Y', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[1]), (n, y) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], y, cur[2]] }; });
        number('dz', 'Offset Z', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[2]), (n, z) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], cur[1], z] }; });
      }
      break;
    case 'profile-relief':
      out.push({
        kind: 'choice', key: 'mode', label: 'Operation',
        options: EMBOSS_ENGRAVE_OPTIONS,
        get: n => self<typeof node>(n).mode,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'engrave' ? 'engrave' : 'emboss' }),
      });
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, depth) => ({ ...(n as typeof node), depth }));
      number('clearance', 'Clearance', 'mm', n => (n as typeof node).clearance ?? 0, (n, v) => {
        const next = { ...(n as typeof node) };
        if (v > 0) next.clearance = v; else delete next.clearance;
        return next;
      });
      node.sketches.forEach((s, k) => out.push(...sketchFields(nodes, s, node.sketches.length > 1 ? `Profile ${k + 1} · ` : '', parameters)));
      break;
    case 'full-round':
      out.push({
        kind: 'choice', key: 'along', label: 'Along',
        options: TEXT_ORIENTATION_OPTIONS,
        get: ns => self<typeof node>(ns).along ?? 'auto', set: (ns, value) => {
          if (value !== 'auto' && value !== 'x' && value !== 'y') return [...ns];
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') delete next.along; else next.along = value;
          return replace(ns, i, next);
        },
      });
      break;
    case 'draft':
      number('deg', 'Angle', '°', n => (n as typeof node).angle, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.neutral !== undefined) number('neutral', 'Neutral coordinate', 'mm', (n, ctx) => ctx.num((n as typeof node).neutral!), (n, v) => ({ ...(n as typeof node), neutral: v }));
      break;
    case 'decimate': {
      type D = Extract<ModelNode, { kind: 'decimate' }>;
      const without = (n: D, k: 'maxError' | 'featureAngle' | 'ratio' | 'triangles') => { const o = { ...n }; delete o[k]; return o; };
      if (node.triangles !== undefined) {
        number('triangles', 'Target triangles', undefined, n => (n as D).triangles ?? 100, (n, v) => ({ ...without(n as D, 'ratio'), triangles: Math.max(4, Math.round(v)) }), { min: 4, max: 1_000_000 });
      } else {
        number('keep', 'Keep', '%', n => +(100 * ((n as D).ratio ?? 0.25)).toPrecision(6), (n, v) => ({ ...without(n as D, 'triangles'), ratio: v / 100 }));
      }
      number('maxError', 'Max error', 'mm', n => (n as D).maxError ?? 0, (n, v) => v > 0 ? { ...(n as D), maxError: v } : without(n as D, 'maxError'));
      number('crease', 'Crease angle', '°', n => (n as D).featureAngle ?? 0, (n, v) => v > 0 ? { ...(n as D), featureAngle: v } : without(n as D, 'featureAngle'));
      break;
    }
    case 'convert-mesh-to-cad': {
      type C = Extract<ModelNode, { kind: 'convert-mesh-to-cad' }>;
      number('planarAngle', 'Planar angle', '°', n => (n as C).planarAngle ?? 2.5, (n, v) => ({ ...(n as C), planarAngle: v }));
      number('smoothAngle', 'Smooth angle', '°', n => (n as C).smoothAngle ?? 42, (n, v) => ({ ...(n as C), smoothAngle: v }));
      break;
    }
    case 'fit-mesh-section': {
      type F = Extract<ModelNode, { kind: 'fit-mesh-section' }>;
      number('offset', 'Offset', 'mm', (n, ctx) => ctx.num((n as F).offset ?? 0), (n, v) => ({ ...(n as F), offset: v }));
      break;
    }
    case 'shell':
    case 'shell-corner':
      if (node.kind === 'shell' && scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && shellOpening(nodes, i)) out.push(shellOpeningField(i));
      number('t', 'Wall', 'mm', (n, ctx) => ctx.num((n as typeof node).thickness), (n, v) => ({ ...(n as typeof node), thickness: v }));
      if (node.floorThickness !== undefined)
        number('floorThickness', 'Floor thickness', 'mm', n => (n as typeof node).floorThickness!,
          (n, v) => ({ ...(n as typeof node), floorThickness: v }));
      if (node.ceilingThickness !== undefined)
        number('ceilingThickness', 'Ceiling thickness', 'mm', n => (n as typeof node).ceilingThickness!,
          (n, v) => ({ ...(n as typeof node), ceilingThickness: v }));
      if (node.join !== undefined || canSetShellCorner(nodes, node.parent, node.open)) out.push(shellCornerField(i));
      break;
    case 'shell-walls':
      if ('version' in node && node.version === 2) {
        const wallNames = Object.keys(node.walls);
        for (const faceName of wallNames) {
          number(
            perFaceWallKey(faceName),
            perFaceWallLabel(faceName, wallNames),
            'mm',
            n => (n as Extract<ModelNode, { kind: 'shell-walls'; version: 2 }>).walls[faceName],
            (n, value) => {
              const cur = n as Extract<ModelNode, { kind: 'shell-walls'; version: 2 }>;
              return { ...cur, walls: { ...cur.walls, [faceName]: value } };
            },
          );
        }
        if (node.join !== undefined || canSetShellCorner(nodes, node.parent, node.open)) {
          out.push({
            kind: 'choice',
            key: 'join',
            label: 'Inner corner',
            options: shellCornerOptions,
            get: n => {
              const cur = self<ModelNode>(n);
              return cur.kind === 'shell-walls' && 'version' in cur && cur.version === 2 ? cur.join ?? 'default' : 'default';
            },
            set: (n, value) => {
              const cur = self<ModelNode>(n);
              if (cur.kind !== 'shell-walls' || !('version' in cur) || cur.version !== 2 || (value !== 'default' && value !== 'sharp' && value !== 'arc')) {
                return [...n];
              }
              const next = { ...cur };
              if (value === 'default') delete next.join;
              else next.join = value;
              return replace(n, i, next);
            },
          });
        }
        break;
      }
      for (const side of boxShellWalls) {
        const face = Object.keys(node.walls).find(name => sameWallNormal(node.sigs[name]?.d, side.normal));
        if (!face) continue;
        number(side.key, side.label, 'mm', n => (n as typeof node).walls[face],
          (n, value) => ({ ...(n as typeof node), walls: { ...(n as typeof node).walls, [face]: value } }));
      }
      break;
    case 'translate': [0, 1, 2].forEach(k => number('o' + k, 'Δ' + 'XYZ'[k], 'mm', (n, ctx) => ctx.num((n as typeof node).offset[k]), (n, v) => { const o = [...(n as typeof node).offset] as [Dim, Dim, Dim]; o[k] = v; return { ...(n as typeof node), offset: o }; })); break;
    case 'rotate':
      out.push({ kind: 'choice', key: 'axis', label: 'Axis', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('deg', 'Angle', '°', n => (n as typeof node).angle, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.pivot) [0, 1, 2].forEach(k => number('p' + k, 'Pivot ' + 'XYZ'[k], 'mm', (n, ctx) => ctx.num((n as typeof node).pivot![k]), (n, v) => { const p = [...(n as typeof node).pivot!] as [Dim, Dim, Dim]; p[k] = v; return { ...(n as typeof node), pivot: p }; }));
      break;
    case 'mirror': {
      const options = [{ value: 'yz', label: 'YZ' }, { value: 'xz', label: 'XZ' }, { value: 'xy', label: 'XY' }];
      out.push({ kind: 'choice', key: 'plane', label: 'Plane', options, get: n => self<typeof node>(n).plane, set: (n, v) => replace(n, i, { ...self<typeof node>(n), plane: v as typeof node.plane }) });
      break;
    }
    case 'align':
      number('gap', 'Gap', 'mm', n => (n as typeof node).gap, (n, gap) => ({ ...(n as typeof node), gap }));
      number('spinDeg', 'Spin', '°', n => (n as typeof node).spinDeg ?? 0, (n, spinDeg) => {
        const next = { ...(n as typeof node) };
        if (spinDeg === 0) delete next.spinDeg;
        else next.spinDeg = spinDeg;
        return next;
      });
      out.push({
        kind: 'choice', key: 'orientation', label: 'Orientation', options: PLACE_ORIENTATION_OPTIONS,
        get: n => self<typeof node>(n).orientation ?? 'flush', set: (n, value) => {
          if (value !== 'flush' && value !== 'coplanar') return [...n];
          const next = { ...self<typeof node>(n) };
          if (value === 'flush') delete next.orientation;
          else next.orientation = value;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'lineUp', label: 'Line up', options: PLACE_LINEUP_OPTIONS,
        get: n => self<typeof node>(n).lineUp, set: (n, value) => {
          if (value !== 'touch' && value !== 'centre') return [...n];
          return replace(n, i, { ...self<typeof node>(n), lineUp: value });
        },
      });
      break;
    case 'place-on-face':
      number('gap', 'Gap / Embed', 'mm', n => (n as typeof node).gap, (n, gap) => ({ ...(n as typeof node), gap }));
      number('spinDeg', 'Spin', '°', n => (n as typeof node).spinDeg, (n, spinDeg) => ({ ...(n as typeof node), spinDeg }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: OUTWARD_FLIPPED_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'yes' : 'no',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'yes') next.flip = true; else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'scale':
      if (node.scaleX !== undefined || node.scaleY !== undefined || node.scaleZ !== undefined) {
        number('sx', 'Scale X', undefined, n => (n as typeof node).scaleX ?? (n as typeof node).factor, (n, scaleX) => ({ ...(n as typeof node), scaleX }));
        number('sy', 'Scale Y', undefined, n => (n as typeof node).scaleY ?? (n as typeof node).factor, (n, scaleY) => ({ ...(n as typeof node), scaleY }));
        number('sz', 'Scale Z', undefined, n => (n as typeof node).scaleZ ?? (n as typeof node).factor, (n, scaleZ) => ({ ...(n as typeof node), scaleZ }));
      } else {
        number('k', 'Factor', undefined, n => (n as typeof node).factor, (n, factor) => ({ ...(n as typeof node), factor }));
      }
      [0, 1, 2].forEach(k => number('p' + k, 'Pivot ' + 'XYZ'[k], 'mm',
        (n, ctx) => ctx.num((n as typeof node).pivot?.[k] ?? 0), (n, v) => {
          const sc = n as typeof node;
          const pivot: [Dim, Dim, Dim] = sc.pivot ? [...sc.pivot] : [0, 0, 0];
          pivot[k] = v;
          return { ...sc, pivot };
        }));
      break;
    case 'fill-feature-pattern':
      out.push({ kind: 'choice', key: 'region', label: 'Region snapshot', options: [{ value: '', label: 'Current region snapshot' }, ...eligibleFillPatternRegions({ nodes: [...nodes], parameters })], get: () => '', set: (n, v) => v === '' ? [...n] : replace(n, i, { ...self<typeof node>(n), region: fillRegionSnapshot({ nodes: [...n], parameters }, Number(v)) }) });
      [0, 1].forEach(k => number('anchor' + 'XY'[k], 'Reference ' + 'XY'[k], undefined, n => (n as typeof node).anchor[k], (n, v) => { const anchor = [...(n as typeof node).anchor] as [number, number]; anchor[k] = v; return { ...(n as typeof node), anchor }; }));
      number('spacing', 'X spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Columns', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      number('spacing2', 'Y spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing2), (n, v) => ({ ...(n as typeof node), spacing2: v }));
      number('count2', 'Rows', undefined, n => (n as typeof node).count2, (n, v) => ({ ...(n as typeof node), count2: v }));
      break;
    case 'curve-feature-pattern':
      out.push({ kind: 'choice', key: 'path', label: 'Path', options: [...('objectId' in node.path ? [] : [{ value: '', label: 'Inline path' }]), ...eligibleCurvePatternPaths(scope?.doc ?? {})], get: n => { const p = self<typeof node>(n).path; return 'objectId' in p ? p.objectId : ''; }, set: (n, v) => v === '' ? [...n] : replace(n, i, { ...self<typeof node>(n), path: { objectId: v } }) });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      break;
    case 'rectangular-feature-pattern': {
      const directions = axes(node.source ? ['x', 'y'] : ['x', 'y', 'z']);
      out.push({ kind: 'choice', key: 'axis', label: 'First direction', options: directions, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'First spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'First count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      out.push({ kind: 'choice', key: 'axis2', label: 'Second direction', options: directions, get: n => self<typeof node>(n).axis2, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis2: v as Axis }) });
      number('spacing2', 'Second spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing2), (n, v) => ({ ...(n as typeof node), spacing2: v }));
      number('count2', 'Second count', undefined, n => (n as typeof node).count2, (n, v) => ({ ...(n as typeof node), count2: v }));
      break;
    }
    case 'linear-feature-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: axes(node.source ? ['x', 'y'] : ['x', 'y', 'z']), get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      break;
    case 'linear-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: axes(isJoinedBossPatternSource(nodes, i) ? ['x', 'y'] : ['x', 'y', 'z']), get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      if (!isJoinedBossPatternSource(nodes, i)) {
        out.push({
          kind: 'choice', key: 'result', label: 'Result',
          options: PATTERN_RESULT_OPTIONS,
          get: n => self<typeof node>(n).result ?? 'one',
          set: (n, v) => {
            const { result: _prev, ...rest } = self<typeof node>(n);
            void _prev;
            return replace(n, i, v === 'separate' ? { ...rest, result: 'separate' as const } : rest);
          },
        });
      }
      break;
    case 'linear-span-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('span', 'Total span', 'mm', n => (n as typeof node).span, (n, v) => ({ ...(n as typeof node), span: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }));
      break;
    case 'curve-body-pattern':
      out.push({
        kind: 'choice', key: 'spacingMode', label: 'Spacing mode',
        options: CURVE_PATTERN_MODE_OPTIONS,
        get: n => self<typeof node>(n).spacingMode,
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur, spacingMode: v as typeof node.spacingMode };
          if (v === 'count' && next.count === undefined) next.count = 5;
          if (v === 'spacing' && next.spacing === undefined) next.spacing = 15;
          if (v === 'ratios' && !next.ratios?.length) next.ratios = [0, 0.25, 0.5, 0.75, 1];
          return replace(n, i, next);
        },
      });
      if (node.spacingMode === 'count') {
        number('count', 'Count', undefined, n => (n as typeof node).count ?? 1, (n, v) => ({ ...(n as typeof node), count: v }), { min: 1, max: 64 });
      }
      if (node.spacingMode === 'spacing') {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing ?? 15), (n, v) => ({ ...(n as typeof node), spacing: v }));
      }
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0), (n, v) => ({ ...(n as typeof node), startOffset: v }));
      number('endOffset', 'End offset', 'mm', (n, ctx) => ctx.num((n as typeof node).endOffset ?? 0), (n, v) => ({ ...(n as typeof node), endOffset: v }));
      out.push({
        kind: 'choice', key: 'orientation', label: 'Orientation',
        options: CURVE_PATTERN_ORIENTATION_OPTIONS,
        get: n => self<typeof node>(n).orientation,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), orientation: v as typeof node.orientation }),
      });
      if (node.orientation !== 'keep-orientation') {
        number('bankDeg', 'Bank angle', '°', n => (n as typeof node).bankDeg ?? 0, (n, v) => ({ ...(n as typeof node), bankDeg: v }));
      }
      out.push({
        kind: 'choice', key: 'result', label: 'Result',
        options: PATTERN_RESULT_OPTIONS,
        get: n => self<typeof node>(n).result ?? 'one',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), result: v as 'one' | 'separate' }),
      });
      break;
    case 'circular-pattern':
      if (scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && circularPatternDirection(nodes, i)) out.push({
        kind: 'choice', key: 'patternAxis', label: 'Axis', options: AXIS_XYZ_OPTIONS,
        get: current => circularPatternDirection(current, i)?.axis ?? '',
        set: (current, value) => setCircularPatternDirection(current, i, value),
      });
      if (node.axis === 'z' && typeof node.span === 'number' && Number.isFinite(node.span)) {
        number('span', 'Spread over', '°',
          n => n.kind === 'circular-pattern' && n.axis === 'z' && typeof n.span === 'number' ? n.span : NaN,
          (n, span) => {
            if (n.kind !== 'circular-pattern' || n.axis !== 'z' || typeof n.span !== 'number' || !Number.isFinite(n.span) || !Number.isFinite(span) || n.span === span) return n;
            return { ...n, span, angle: circularPatternStep(span, n.count) };
          });
      }
      if (node.axis === 'z') [0, 1].forEach(k => number('axisAt' + k, 'Axis at ' + 'XY'[k], 'mm',
        (n, ctx) => n.kind === 'circular-pattern' && n.axis === 'z' ? ctx.num(n.pivot?.[k] ?? 0) : NaN,
        (n, value) => {
          if (n.kind !== 'circular-pattern' || n.axis !== 'z' || !Number.isFinite(value)) return n;
          if ((n.pivot?.[k] ?? 0) === value) return n;
          const pivot: [Dim, Dim, Dim] = n.pivot ? [...n.pivot] : [0, 0, 0];
          pivot[k] = value;
          return { ...n, pivot };
        }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, count) => {
        const pattern = n as typeof node;
        if (pattern.axis === 'z' && pattern.span !== undefined) return { ...pattern, count, angle: circularPatternStep(pattern.span, count) };
        return { ...pattern, count, ...(pattern.axis === 'z' ? { angle: 360 / count } : {}) };
      }, circularPatternCountRange(node.axis));
      break;
    case 'difference':
      out.push({
        kind: 'choice',
        key: 'keepTool',
        label: 'Tool body',
        options: KEEP_TOOL_OPTIONS,
        get: n => {
          const cur = self<typeof node>(n);
          return cur.keepTool ? 'keep' : 'consume';
        },
        set: (n, v) => {
          const cur = { ...self<typeof node>(n) };
          if (v === 'keep') cur.keepTool = true;
          else delete cur.keepTool;
          return replace(n, i, cur);
        },
      });
      number('offset', 'Clearance offset', 'mm', (n, ctx) => (n as typeof node).offset !== undefined ? ctx.num((n as typeof node).offset!) : 0, (n, v) => {
        if (!Number.isFinite(v)) return n;
        const cur = { ...(n as typeof node) };
        if (v !== 0) cur.offset = v;
        else {
          delete cur.offset;
          delete cur.offsetFaces;
          delete cur.facesToOffset;
          delete cur.offsetEdges;
          delete cur.roundRadius;
        }
        return cur;
      });
      break;
    case 'intersect':
      out.push({
        kind: 'choice',
        key: 'keepTool',
        label: 'Tool body',
        options: KEEP_TOOL_OPTIONS,
        get: n => {
          const cur = self<typeof node>(n);
          return cur.keepTool ? 'keep' : 'consume';
        },
        set: (n, v) => {
          const cur = { ...self<typeof node>(n) };
          if (v === 'keep') cur.keepTool = true;
          else delete cur.keepTool;
          return replace(n, i, cur);
        },
      });
      break;
    case 'carve-views':
      number('softFilletRadius', 'Soft fillet R', 'mm', (n, ctx) => (n as typeof node).softFilletRadius !== undefined ? ctx.num((n as typeof node).softFilletRadius!) : 0, (n, v) => {
        if (!Number.isFinite(v) || v < 0 || v > 100) return n;
        const cur = { ...(n as typeof node) };
        if (v > 0) cur.softFilletRadius = v;
        else delete cur.softFilletRadius;
        return cur;
      });
      break;
    case 'split':
      if (i === nodes.length - 1) out.push({
        kind: 'choice', key: 'outputSide', label: 'Output side', options: SPLIT_OUTPUT_SIDE_OPTIONS, get: n => n[i]?.kind === 'split' ? n[i].outputSide ?? 'both' : 'both', set: (n, value) => setSplitOutputSide(n, i, value),
      });
      if (node.normal) (['x', 'y', 'z'] as const).forEach((a, k) => number('n' + a, `Normal ${a.toUpperCase()}`, undefined, n => (n as typeof node).normal?.[k] ?? 0, (n, v) => { const was = (n as typeof node).normal ?? [0, 0, 0], next = was.map((c, j) => j === k ? v : c) as [number, number, number]; return { ...(n as typeof node), normal: next }; }));
      else out.push(splitNormalComponentsField(scope?.doc, nodes, i) ?? { kind: 'choice', key: 'axis', label: 'Normal', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('at', 'At', 'mm', (n, ctx) => ctx.num((n as typeof node).at), (n, v) => ({ ...(n as typeof node), at: v }));
      break;
    case 'mounting-boss':
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).outerDiameter), (n, outerDiameter) => ({ ...(n as typeof node), outerDiameter }));
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      number('holeDiameter', 'Pilot hole Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).holeDiameter ?? 0), (n, holeDiameter) => ({ ...(n as typeof node), holeDiameter }));
      if (node.holeDiameter !== undefined) {
        number('holeDepth', 'Hole depth', 'mm', (n, ctx) => ctx.num((n as typeof node).holeDepth ?? (n as typeof node).height), (n, holeDepth) => ({ ...(n as typeof node), holeDepth }));
      }
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      number('ribCount', 'Radial ribs', undefined, n => (n as typeof node).ribCount ?? 0, (n, ribCount) => ({ ...(n as typeof node), ribCount }), { min: 0, max: 12 });
      if ((node.ribCount ?? 0) > 0) {
        number('ribThickness', 'Rib thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).ribThickness ?? 1.6), (n, ribThickness) => ({ ...(n as typeof node), ribThickness }));
        number('ribHeight', 'Rib height', 'mm', (n, ctx) => ctx.num((n as typeof node).ribHeight ?? (n as typeof node).height), (n, ribHeight) => ({ ...(n as typeof node), ribHeight }));
        number('ribLength', 'Rib length', 'mm', (n, ctx) => ctx.num((n as typeof node).ribLength ?? 5), (n, ribLength) => ({ ...(n as typeof node), ribLength }));
        number('ribAngle', 'Rib angle', '°', n => (n as typeof node).ribAngle ?? 0, (n, ribAngle) => ({ ...(n as typeof node), ribAngle }));
      }
      break;
    case 'lip-groove':
      out.push({
        kind: 'choice', key: 'mode', label: 'Type',
        options: LIP_GROOVE_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode ?? 'lip',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'groove' ? 'groove' : 'lip' }),
      });
      out.push({
        kind: 'choice', key: 'side', label: 'Side',
        options: INNER_OUTER_OPTIONS,
        get: n => self<typeof node>(n).side ?? 'inner',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), side: v === 'outer' ? 'outer' : 'inner' }),
      });
      number('lipHeight', 'Lip height', 'mm', (n, ctx) => ctx.num((n as typeof node).lipHeight), (n, lipHeight) => ({ ...(n as typeof node), lipHeight }));
      number('lipThickness', 'Lip thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).lipThickness), (n, lipThickness) => ({ ...(n as typeof node), lipThickness }));
      number('clearance', 'Clearance', 'mm', (n, ctx) => ctx.num((n as typeof node).clearance ?? 0), (n, clearance) => ({ ...(n as typeof node), clearance }));
      break;
    case 'snap-fit':
      number('beamLength', 'Beam length', 'mm', (n, ctx) => ctx.num((n as typeof node).beamLength), (n, beamLength) => ({ ...(n as typeof node), beamLength }));
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      number('baseThickness', 'Base thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).baseThickness), (n, baseThickness) => ({ ...(n as typeof node), baseThickness }));
      number('tipThickness', 'Tip thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).tipThickness), (n, tipThickness) => ({ ...(n as typeof node), tipThickness }));
      number('hookUndercut', 'Hook undercut', 'mm', (n, ctx) => ctx.num((n as typeof node).hookUndercut), (n, hookUndercut) => ({ ...(n as typeof node), hookUndercut }));
      number('entryAngle', 'Entry angle', '°', n => (n as typeof node).entryAngle ?? 30, (n, entryAngle) => ({ ...(n as typeof node), entryAngle }));
      number('retentionAngle', 'Retention angle', '°', n => (n as typeof node).retentionAngle ?? 85, (n, retentionAngle) => ({ ...(n as typeof node), retentionAngle }));
      number('direction', 'Direction', '°', n => (n as typeof node).direction ?? 0, (n, direction) => ({ ...(n as typeof node), direction }));
      break;
    case 'vent':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: VENT_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), pattern: v === 'honeycomb' || v === 'radial' ? v : 'linear' }),
      });
      if (node.sketch === undefined) {
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 40), (n, width) => ({ ...(n as typeof node), width }));
        if ((node.boundary ?? 'rectangle') === 'rectangle') {
          number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 24), (n, height) => ({ ...(n as typeof node), height }));
        }
      }
      number('rimWidth', 'Rim width', 'mm', (n, ctx) => ctx.num((n as typeof node).rimWidth ?? 2), (n, rimWidth) => ({ ...(n as typeof node), rimWidth }));
      number('sparWidth', 'Spar width', 'mm', (n, ctx) => ctx.num((n as typeof node).sparWidth), (n, sparWidth) => ({ ...(n as typeof node), sparWidth }));
      number('slotWidth', 'Slot width', 'mm', (n, ctx) => ctx.num((n as typeof node).slotWidth), (n, slotWidth) => ({ ...(n as typeof node), slotWidth }));
      number('depth', 'Cut depth (0: through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      if (node.pattern === 'radial') {
        number('spokeCount', 'Radial spars', undefined, n => (n as typeof node).spokeCount ?? 6, (n, spokeCount) => ({ ...(n as typeof node), spokeCount }), { min: 3, max: 16 });
      }
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      break;
    case 'web':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: WEB_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), pattern: v === 'cross' || v === 'diagonal' || v === 'radial' ? v : 'grid' }),
      });
      if (node.pattern === 'grid') {
        number('rows', 'Rows', undefined, n => (n as typeof node).rows ?? 2, (n, rows) => ({ ...(n as typeof node), rows: Math.round(rows) }), { min: 0, max: 12 });
        number('columns', 'Columns', undefined, n => (n as typeof node).columns ?? 2, (n, columns) => ({ ...(n as typeof node), columns: Math.round(columns) }), { min: 0, max: 12 });
      }
      if (node.pattern === 'radial') {
        number('spokeCount', 'Spokes', undefined, n => (n as typeof node).spokeCount ?? 6, (n, spokeCount) => ({ ...(n as typeof node), spokeCount: Math.round(spokeCount) }), { min: 3, max: 16 });
      }
      number('ribThickness', 'Rib thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).ribThickness), (n, ribThickness) => ({ ...(n as typeof node), ribThickness }));
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => {
        const next = { ...(n as typeof node) };
        if (draft > 0) next.draft = draft;
        else delete next.draft;
        return next;
      }, { min: 0, max: 15 });
      number('margin', 'Wall inset', 'mm', (n, ctx) => (n as typeof node).margin !== undefined ? ctx.num((n as typeof node).margin!) : 0, (n, margin) => {
        const next = { ...(n as typeof node) };
        if (margin > 0) next.margin = margin;
        else delete next.margin;
        return next;
      });
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      break;
    case 'plastic-rest':
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: PLASTIC_REST_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode ?? 'raised',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const mode = v === 'recessed' || v === 'stepped' ? v : 'raised';
          return replace(n, i, {
            ...cur,
            mode,
            ...(mode === 'stepped' ? { rimWidth: cur.rimWidth ?? 2, recessDepth: cur.recessDepth ?? 1.5 } : {}),
          });
        },
      });
      out.push({
        kind: 'choice', key: 'shape', label: 'Shape',
        options: PLASTIC_REST_SHAPE_OPTIONS,
        get: n => self<typeof node>(n).shape ?? 'rectangle',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const shape = v === 'stadium' || v === 'circle' ? v : 'rectangle';
          return replace(n, i, {
            ...cur,
            shape,
            ...(shape !== 'circle' && cur.length === undefined ? { length: cur.width } : {}),
          });
        },
      });
      number('width', 'Width / Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      if ((node.shape ?? 'rectangle') !== 'circle') {
        number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? (n as typeof node).width), (n, length) => ({ ...(n as typeof node), length }));
      }
      number('height', 'Height / depth', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      if ((node.shape ?? 'rectangle') === 'rectangle') {
        number('cornerRadius', 'Corner radius', 'mm', (n, ctx) => (n as typeof node).cornerRadius !== undefined ? ctx.num((n as typeof node).cornerRadius!) : 0, (n, cornerRadius) => {
          const next = { ...(n as typeof node) };
          if (cornerRadius > 0) next.cornerRadius = cornerRadius;
          else delete next.cornerRadius;
          return next;
        });
      }
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => {
        const next = { ...(n as typeof node) };
        if (draft > 0) next.draft = draft;
        else delete next.draft;
        return next;
      }, { min: 0, max: 25 });
      if (node.mode === 'stepped') {
        number('rimWidth', 'Rim width', 'mm', (n, ctx) => ctx.num((n as typeof node).rimWidth ?? 2), (n, rimWidth) => ({ ...(n as typeof node), rimWidth }));
        number('recessDepth', 'Seat depth', 'mm', (n, ctx) => ctx.num((n as typeof node).recessDepth ?? 1.5), (n, recessDepth) => ({ ...(n as typeof node), recessDepth }));
      }
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'living-hinge':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: LIVING_HINGE_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern ?? 'staggered',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const pattern = v === 'straight' || v === 'lattice' ? v : 'staggered';
          return replace(n, i, { ...cur, pattern });
        },
      });
      number('hingeLength', 'Bend length', 'mm', (n, ctx) => ctx.num((n as typeof node).hingeLength), (n, hingeLength) => ({ ...(n as typeof node), hingeLength }));
      number('hingeWidth', 'Zone width', 'mm', (n, ctx) => ctx.num((n as typeof node).hingeWidth), (n, hingeWidth) => ({ ...(n as typeof node), hingeWidth }));
      number('slitWidth', 'Slit kerf', 'mm', (n, ctx) => ctx.num((n as typeof node).slitWidth), (n, slitWidth) => ({ ...(n as typeof node), slitWidth }));
      number('slitPitch', 'Slit pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).slitPitch), (n, slitPitch) => ({ ...(n as typeof node), slitPitch }));
      number('bridgeWidth', 'Bridge width', 'mm', (n, ctx) => ctx.num((n as typeof node).bridgeWidth), (n, bridgeWidth) => ({ ...(n as typeof node), bridgeWidth }));
      number('depth', 'Depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'snap-groove':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: SNAP_GROOVE_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'pocket',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'window' || v === 'loop' ? v : 'pocket';
          return replace(n, i, { ...cur, style });
        },
      });
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      number('height', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      if (node.style !== 'window') {
        number('depth', 'Depth / clearance', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 2.5), (n, depth) => ({ ...(n as typeof node), depth }));
      }
      if (node.style === 'loop') {
        number('wallThickness', 'Loop thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).wallThickness ?? 2), (n, wallThickness) => ({ ...(n as typeof node), wallThickness }));
      } else {
        number('leadIn', 'Entry lead-in', 'mm', (n, ctx) => ctx.num((n as typeof node).leadIn ?? 1.5), (n, leadIn) => ({ ...(n as typeof node), leadIn }));
      }
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'keyhole-slot':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: KEYHOLE_SLOT_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'through',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'stepped' ? 'stepped' : 'through';
          return replace(n, i, { ...cur, style, ...(style === 'stepped' && cur.ledgeThickness === undefined ? { ledgeThickness: 2 } : {}) });
        },
      });
      number('headDiameter', 'Entry head Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).headDiameter), (n, headDiameter) => ({ ...(n as typeof node), headDiameter }));
      number('neckWidth', 'Neck width', 'mm', (n, ctx) => ctx.num((n as typeof node).neckWidth), (n, neckWidth) => ({ ...(n as typeof node), neckWidth }));
      number('slotLength', 'Slot length', 'mm', (n, ctx) => ctx.num((n as typeof node).slotLength), (n, slotLength) => ({ ...(n as typeof node), slotLength }));
      if (node.style === 'stepped') {
        number('ledgeThickness', 'Locking ledge', 'mm', (n, ctx) => ctx.num((n as typeof node).ledgeThickness ?? 2), (n, ledgeThickness) => ({ ...(n as typeof node), ledgeThickness }));
      }
      number('depth', 'Depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Direction', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Entry U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Entry V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'captive-nut-slot':
      out.push({
        kind: 'choice', key: 'entry', label: 'Entry',
        options: CAPTIVE_NUT_ENTRY_OPTIONS,
        get: n => self<typeof node>(n).entry ?? 'top',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const entry = v === 'side' ? 'side' : 'top';
          return replace(n, i, {
            ...cur,
            entry,
            ...(entry === 'side'
              ? {
                  ...(cur.seatDepth === undefined ? { seatDepth: 2.0 } : {}),
                  ...(cur.slotLength === undefined ? { slotLength: 18 } : {}),
                }
              : {}),
          });
        },
      });
      number('acrossFlats', 'Nut across flats', 'mm', (n, ctx) => ctx.num((n as typeof node).acrossFlats), (n, acrossFlats) => ({ ...(n as typeof node), acrossFlats }));
      number('nutDepth', 'Nut depth', 'mm', (n, ctx) => ctx.num((n as typeof node).nutDepth), (n, nutDepth) => ({ ...(n as typeof node), nutDepth }));
      number('boltDiameter', 'Bolt bore Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).boltDiameter ?? 0), (n, boltDiameter) => ({ ...(n as typeof node), boltDiameter }));
      if (node.entry === 'side') {
        number('seatDepth', 'Retaining roof', 'mm', (n, ctx) => ctx.num((n as typeof node).seatDepth ?? 2.0), (n, seatDepth) => ({ ...(n as typeof node), seatDepth }));
        number('slotLength', 'Slide length', 'mm', (n, ctx) => ctx.num((n as typeof node).slotLength ?? 18), (n, slotLength) => ({ ...(n as typeof node), slotLength }));
      }
      number('depth', 'Bore depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Direction', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'panel-cutout':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: PANEL_CUTOUT_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'double-d',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'd-flat' ? 'd-flat' : v === 'keyed' ? 'keyed' : 'double-d';
          const dia = dimNumber(cur.diameter, parameters);
          return replace(n, i, {
            ...cur,
            style,
            ...(style !== 'keyed' && cur.flatSpan === undefined ? { flatSpan: Math.round(dia * 0.85 * 10) / 10 } : {}),
            ...(style === 'keyed'
              ? {
                  ...(cur.keyWidth === undefined ? { keyWidth: 3.2 } : {}),
                  ...(cur.keyDepth === undefined ? { keyDepth: 1.8 } : {}),
                }
              : {}),
          });
        },
      });
      number('diameter', 'Bore Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).diameter), (n, diameter) => ({ ...(n as typeof node), diameter }));
      if ((node.style ?? 'double-d') !== 'keyed') {
        number('flatSpan', node.style === 'd-flat' ? 'Flat to arc span' : 'Across flats', 'mm', (n, ctx) => ctx.num((n as typeof node).flatSpan ?? ctx.num((n as typeof node).diameter) * 0.85), (n, flatSpan) => ({ ...(n as typeof node), flatSpan }));
      } else {
        number('keyWidth', 'Keyway width', 'mm', (n, ctx) => ctx.num((n as typeof node).keyWidth ?? 3.2), (n, keyWidth) => ({ ...(n as typeof node), keyWidth }));
        number('keyDepth', 'Keyway depth', 'mm', (n, ctx) => ctx.num((n as typeof node).keyDepth ?? 1.8), (n, keyDepth) => ({ ...(n as typeof node), keyDepth }));
      }
      number('mountHoleDiameter', 'Mount holes Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).mountHoleDiameter ?? 0), (n, mountHoleDiameter) => {
        const cur = n as typeof node;
        if (mountHoleDiameter > 0) return { ...cur, mountHoleDiameter, mountHoleSpacing: cur.mountHoleSpacing ?? Math.round((dimNumber(cur.diameter, parameters) + 10) * 10) / 10 };
        const next = { ...cur, mountHoleDiameter: 0 };
        delete next.mountHoleSpacing;
        return next;
      });
      if ((node.mountHoleDiameter !== undefined ? dimNumber(node.mountHoleDiameter, parameters) : 0) > 0) {
        number('mountHoleSpacing', 'Mount hole spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).mountHoleSpacing ?? ctx.num((n as typeof node).diameter) + 10), (n, mountHoleSpacing) => ({ ...(n as typeof node), mountHoleSpacing }));
      }
      number('depth', 'Cut depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'cable-grommet':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: CABLE_GROMMET_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'round',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'slot' ? 'slot' : v === 'twin' ? 'twin' : 'round';
          const bore = dimNumber(cur.boreDiameter, parameters);
          return replace(n, i, {
            ...cur,
            style,
            ...(style !== 'round' && cur.span === undefined ? { span: style === 'slot' ? Math.round(bore * 2.2) : Math.round(bore + 6) } : {}),
          });
        },
      });
      number('boreDiameter', 'Cable bore Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).boreDiameter), (n, boreDiameter) => ({ ...(n as typeof node), boreDiameter }));
      if ((node.style ?? 'round') !== 'round') {
        number('span', node.style === 'slot' ? 'Slot length' : 'Twin pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).span ?? (node.style === 'slot' ? ctx.num((n as typeof node).boreDiameter) * 2.2 : ctx.num((n as typeof node).boreDiameter) + 6)), (n, span) => ({ ...(n as typeof node), span }));
      }
      number('flangeDepth', 'Recess flange depth (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).flangeDepth ?? 0), (n, flangeDepth) => {
        const cur = n as typeof node;
        if (flangeDepth > 0) return { ...cur, flangeDepth, flangeDiameter: cur.flangeDiameter ?? Math.round((dimNumber(cur.boreDiameter, parameters) + 10) * 10) / 10 };
        const next = { ...cur, flangeDepth: 0 };
        delete next.flangeDiameter;
        return next;
      });
      if ((node.flangeDepth !== undefined ? dimNumber(node.flangeDepth, parameters) : 0) > 0) {
        number('flangeDiameter', 'Recess flange Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).flangeDiameter ?? ctx.num((n as typeof node).boreDiameter) + 10), (n, flangeDiameter) => ({ ...(n as typeof node), flangeDiameter }));
      }
      number('collarHeight', 'Anti-chafe collar height (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).collarHeight ?? 0), (n, collarHeight) => {
        const cur = n as typeof node;
        if (collarHeight > 0) return { ...cur, collarHeight, collarWall: cur.collarWall ?? 2.2 };
        return { ...cur, collarHeight: 0 };
      });
      if ((node.collarHeight !== undefined ? dimNumber(node.collarHeight, parameters) : 0) > 0) {
        number('collarWall', 'Collar wall thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).collarWall ?? 2.2), (n, collarWall) => ({ ...(n as typeof node), collarWall }));
      }
      number('depth', 'Cut depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'cell-grid':
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: CELL_GRID_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode,
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const nextMode = v === 'cut' ? 'cut' : 'raised';
          const next: typeof node = { ...cur, mode: nextMode };
          if (nextMode === 'raised') {
            delete next.through;
            if (next.depth === undefined) next.depth = 1.2;
          }
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'cellShape', label: 'Cell shape',
        options: node.cellSketch !== undefined
          ? CELL_GRID_SHAPE_OPTIONS
          : CELL_GRID_SHAPE_OPTIONS.filter(o => o.value !== 'sketch'),
        get: n => self<typeof node>(n).cellShape,
        set: (n, v) => replace(n, i, {
          ...self<typeof node>(n),
          cellShape: v === 'hex' || v === 'square' || v === 'circle' || v === 'sketch' ? v : 'diamond',
        }),
      });
      if (node.cellShape !== 'sketch' && node.cellSize !== undefined) {
        number('cellSize', 'Cell size', 'mm', (n, ctx) => ctx.num((n as typeof node).cellSize ?? 3.5), (n, cellSize) => ({ ...(n as typeof node), cellSize }));
      }
      if (node.web !== undefined || node.wallWidth !== undefined || node.ribWidth !== undefined || (node.cellShape !== 'sketch' && node.cellSize === undefined)) {
        const wallKey = node.web !== undefined ? 'web' : (node.ribWidth !== undefined && node.wallWidth === undefined ? 'ribWidth' : 'wallWidth');
        number(
          wallKey,
          node.web !== undefined ? 'Min web' : 'Wall width',
          'mm',
          (n, ctx) => ctx.num((n as typeof node).web ?? (n as typeof node).wallWidth ?? (n as typeof node).ribWidth ?? 1.5),
          (n, w) => {
            const cur = n as typeof node;
            if (cur.web !== undefined) return { ...cur, web: w };
            return cur.ribWidth !== undefined && cur.wallWidth === undefined ? { ...cur, ribWidth: w } : { ...cur, wallWidth: w };
          },
        );
      }
      if (node.pitch !== undefined) {
        number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).pitch ?? 5), (n, pitch) => ({ ...(n as typeof node), pitch }));
      }
      if (node.pitchX !== undefined || node.cellShape === 'sketch') {
        number('pitchX', 'Pitch X', 'mm', (n, ctx) => ctx.num((n as typeof node).pitchX ?? (n as typeof node).pitch ?? 10), (n, pitchX) => ({ ...(n as typeof node), pitchX }));
      }
      if (node.pitchY !== undefined || node.cellShape === 'sketch') {
        number('pitchY', 'Pitch Y', 'mm', (n, ctx) => ctx.num((n as typeof node).pitchY ?? (n as typeof node).pitch ?? 10), (n, pitchY) => ({ ...(n as typeof node), pitchY }));
      }
      if (node.stagger !== undefined || node.cellShape === 'sketch') {
        number('stagger', 'Row stagger', undefined, n => (n as typeof node).stagger ?? 0, (n, stagger) => ({ ...(n as typeof node), stagger }));
      }
      if (node.cellAngle !== undefined || node.cellShape === 'sketch') {
        number('cellAngle', 'Cell angle', '°', n => (n as typeof node).cellAngle ?? 0, (n, cellAngle) => ({ ...(n as typeof node), cellAngle }));
      }
      if (node.flip !== undefined || node.cellShape === 'sketch') {
        out.push({
          kind: 'choice', key: 'flip', label: 'Alternating mirror',
          options: CELL_GRID_FLIP_OPTIONS,
          get: n => String(Boolean(self<typeof node>(n).flip)),
          set: (n, v) => replace(n, i, { ...self<typeof node>(n), flip: v === 'true' }),
        });
      }
      out.push({
        kind: 'choice', key: 'clip', label: 'Boundary clip',
        options: CELL_GRID_CLIP_OPTIONS,
        get: n => self<typeof node>(n).clip ?? 'whole',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), clip: v === 'free' ? 'free' : 'whole' }),
      });
      if (node.mode === 'cut') {
        out.push({
          kind: 'choice', key: 'through', label: 'Through cut',
          options: CELL_GRID_THROUGH_OPTIONS,
          get: n => String(Boolean(self<typeof node>(n).through)),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next: typeof node = { ...cur };
            if (v === 'true') {
              next.through = true;
            } else {
              delete next.through;
              if (next.depth === undefined) next.depth = 1.2;
            }
            return replace(n, i, next);
          },
        });
      }
      if (!node.through) {
        number('depth', node.mode === 'cut' ? 'Cut depth' : 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 1.2), (n, depth) => ({ ...(n as typeof node), depth }));
      }
      number('draft', 'Draft', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      number('margin', 'Margin', 'mm', (n, ctx) => ctx.num((n as typeof node).margin ?? 0), (n, margin) => ({ ...(n as typeof node), margin }));
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      if (node.sketch === undefined && (node.boundary !== undefined || node.width !== undefined || node.height !== undefined)) {
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 30), (n, width) => ({ ...(n as typeof node), width }));
        if ((node.boundary ?? 'rectangle') === 'rectangle') {
          number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 30), (n, height) => ({ ...(n as typeof node), height }));
        }
      }
      break;
    case 'surface-patch':
      out.push({
        kind: 'choice',
        key: 'continuity',
        label: 'Continuity',
        options: CONTINUITY_C0_G1_OPTIONS,
        get: n => self<typeof node>(n).continuity ?? 'C0',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), continuity: v === 'G1' ? 'G1' : 'C0' }),
      });
      number('bulge', 'Bulge', undefined, n => (n as typeof node).bulge ?? 0, (n, bulge) => ({ ...(n as typeof node), bulge }));
      break;
    case 'surface-extrude':
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Extent',
        options: SURFACE_EXTENT_OPTIONS,
        get: n => self<typeof node>(n).direction ?? 'one',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'one') {
            delete next.direction;
            delete next.distance2;
          } else if (v === 'symmetric') {
            next.direction = 'symmetric';
            delete next.distance2;
            delete next.flip;
          } else {
            next.direction = 'two';
            next.distance2 ??= cur.distance;
            delete next.flip;
          }
          return replace(n, i, next);
        },
      });
      if (node.direction === 'two') {
        number('distance2', 'Second side', 'mm', (n, ctx) => ctx.num((n as typeof node).distance2 ?? (n as typeof node).distance), (n, distance2) => ({ ...(n as typeof node), distance2 }));
      }
      number('draftAngle', 'Draft angle', '°', n => (n as typeof node).draftAngle ?? 0, (n, draftAngle) => ({ ...(n as typeof node), draftAngle }));
      if (!node.direction || node.direction === 'one') {
        out.push({
          kind: 'choice',
          key: 'flip',
          label: 'Direction',
          options: SURFACE_NORMAL_FLIP_OPTIONS,
          get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'flip') next.flip = true;
            else delete next.flip;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'surface-revolve':
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 360, (n, angle) => ({ ...(n as typeof node), angle }));
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Extent',
        options: SURFACE_EXTENT_OPTIONS,
        get: n => self<typeof node>(n).direction ?? 'one',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'one') {
            delete next.direction;
            delete next.angle2;
          } else if (v === 'symmetric') {
            next.direction = 'symmetric';
            delete next.angle2;
            delete next.flip;
          } else {
            next.direction = 'two';
            const a1 = Math.min(270, cur.angle ?? 180);
            next.angle = a1;
            next.angle2 ??= Math.min(90, 360 - a1);
            delete next.flip;
          }
          return replace(n, i, next);
        },
      });
      if (node.direction === 'two') {
        number('angle2', 'Second side', '°', n => (n as typeof node).angle2 ?? 90, (n, angle2) => ({ ...(n as typeof node), angle2 }));
      }
      if (!node.direction || node.direction === 'one') {
        out.push({
          kind: 'choice',
          key: 'flip',
          label: 'Direction',
          options: SURFACE_REVOLVE_FLIP_OPTIONS,
          get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'flip') next.flip = true;
            else delete next.flip;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'rail-revolve':
      out.push({
        kind: 'choice',
        key: 'scaleMode',
        label: 'Scale mode',
        options: RAIL_REVOLVE_SCALE_OPTIONS,
        get: n => self<typeof node>(n).scaleMode ?? 'radial-proportional',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'rigid-offset') next.scaleMode = 'rigid-offset';
          else delete next.scaleMode;
          return replace(n, i, next);
        },
      });
      if (node.referenceRadius !== undefined) {
        number('referenceRadius', 'Reference radius', 'mm', (n, ctx) => ctx.num((n as typeof node).referenceRadius!), (n, referenceRadius) => ({ ...(n as typeof node), referenceRadius }));
      }
      out.push({
        kind: 'choice',
        key: 'capEnds',
        label: 'Cap ends',
        options: RAIL_REVOLVE_CAP_OPTIONS,
        get: n => (self<typeof node>(n).capEnds === false ? 'no' : 'yes'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'no') next.capEnds = false;
          else delete next.capEnds;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'solid',
        label: 'Output',
        options: RAIL_REVOLVE_SOLID_OPTIONS,
        get: n => (self<typeof node>(n).solid === false ? 'no' : 'yes'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'no') next.solid = false;
          else delete next.solid;
          return replace(n, i, next);
        },
      });
      break;
    case 'surface-loft':
      if (node.sections.length >= 3) {
        out.push({
          kind: 'choice',
          key: 'smooth',
          label: 'Transition',
          options: SURFACE_LOFT_TRANSITION_OPTIONS,
          get: n => (self<typeof node>(n).smooth ? 'smooth' : 'ruled'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'smooth') next.smooth = true;
            else delete next.smooth;
            return replace(n, i, next);
          },
        });
        out.push({
          kind: 'choice',
          key: 'closed',
          label: 'Closed loop',
          options: SURFACE_LOFT_CLOSED_OPTIONS,
          get: n => (self<typeof node>(n).closed ? 'closed' : 'open'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'closed') next.closed = true;
            else delete next.closed;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'surface-sweep':
      out.push({
        kind: 'choice',
        key: 'orientation',
        label: 'Orientation',
        options: SURFACE_SWEEP_ORIENTATION_OPTIONS,
        get: n => (self<typeof node>(n).orientation === 'parallel' ? 'parallel' : 'perpendicular'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'parallel') next.orientation = 'parallel';
          else delete next.orientation;
          return replace(n, i, next);
        },
      });
      number('twistAngle', 'Twist angle', '°', n => (n as typeof node).twistAngle ?? 0, (n, twistAngle) => {
        const cur = { ...(n as typeof node) };
        if (Math.abs(twistAngle) > 1e-6) cur.twistAngle = twistAngle;
        else delete cur.twistAngle;
        return cur;
      }, { min: -720, max: 720 });
      number('endScale', 'End scale', undefined, n => (n as typeof node).endScale ?? 1, (n, endScale) => {
        const cur = { ...(n as typeof node) };
        if (Math.abs(endScale - 1) > 1e-6) cur.endScale = endScale;
        else delete cur.endScale;
        return cur;
      }, { min: 0.1, max: 5 });
      break;
    case 'offset-surface':
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Direction',
        options: OFFSET_SURFACE_FLIP_OPTIONS,
        get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'flip') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'ruled-surface':
      out.push({
        kind: 'choice',
        key: 'directionMode',
        label: 'Direction',
        options: RULED_SURFACE_DIR_OPTIONS,
        get: n => {
          const m = self<typeof node>(n).directionMode;
          return m === 'direction' ? 'direction' : m === 'tangent' ? 'tangent' : 'normal';
        },
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'direction') {
            next.directionMode = 'direction';
            if (!next.direction) next.direction = [0, 0, 1];
          } else {
            next.directionMode = v === 'tangent' ? 'tangent' : 'normal';
            delete next.direction;
          }
          return replace(n, i, next);
        },
      });
      if (node.directionMode === 'direction') {
        number('dx', 'Dir X', undefined, n => (n as typeof node).direction?.[0] ?? 0, (n, dx) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [dx, d[1], d[2]] };
        });
        number('dy', 'Dir Y', undefined, n => (n as typeof node).direction?.[1] ?? 0, (n, dy) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [d[0], dy, d[2]] };
        });
        number('dz', 'Dir Z', undefined, n => (n as typeof node).direction?.[2] ?? 1, (n, dz) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [d[0], d[1], dz] };
        });
      }
      number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).length), (n, length) => ({ ...(n as typeof node), length }));
      number('draftAngle', 'Draft', '°', n => (n as typeof node).draftAngle ?? 0, (n, draftAngle) => ({ ...(n as typeof node), draftAngle }));
      out.push({
        kind: 'choice',
        key: 'cornerMode',
        label: 'Corners',
        options: RULED_CORNER_OPTIONS,
        get: n => self<typeof node>(n).cornerMode === 'split' ? 'split' : 'miter',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), cornerMode: v === 'split' ? 'split' : 'miter' }),
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Flip direction',
        options: NO_YES_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'yes' : 'no',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'trim-surface': {
      if (typeof node.keep !== 'object') {
        out.push({
          kind: 'choice',
          key: 'keep',
          label: 'Keep side',
          options: TRIM_KEEP_SIDE_OPTIONS,
          get: n => {
            const k = self<typeof node>(n).keep;
            return typeof k === 'string' ? k : 'positive';
          },
          set: (n, v) => replace(n, i, {
            ...self<typeof node>(n),
            keep: (v === 'negative' || v === 'inside' || v === 'outside' || v === 'both' ? v : 'positive'),
          }),
        });
      }
      if (node.tool.kind === 'plane') {
        const axisIdx = node.tool.normal.findIndex(c => Math.abs(c) > 0.99);
        if (axisIdx >= 0) {
          number(
            'offset',
            'Plane offset',
            'mm',
            n => {
              const cur = n as typeof node;
              return cur.tool.kind === 'plane' ? cur.tool.origin[axisIdx] : 0;
            },
            (n, offset) => {
              const cur = n as typeof node;
              if (cur.tool.kind !== 'plane') return cur;
              const origin: [number, number, number] = [...cur.tool.origin];
              origin[axisIdx] = offset;
              return { ...cur, tool: { ...cur.tool, origin } };
            },
          );
        }
      }
      break;
    }
    case 'extend-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Mode',
        options: EXTEND_SURFACE_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode === 'linear' ? 'linear' : 'natural',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'linear' ? 'linear' : 'natural' }),
      });
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      if (!node.edges?.length) {
        out.push({
          kind: 'choice',
          key: 'side',
          label: 'Boundary side',
          options: EXTEND_SURFACE_SIDE_OPTIONS,
          get: n => self<typeof node>(n).side ?? 'u-max',
          set: (n, v) => replace(n, i, {
            ...self<typeof node>(n),
            side: (v === 'u-min' || v === 'v-min' || v === 'v-max' ? v : 'u-max'),
          }),
        });
      }
      break;
    case 'cap-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Result',
        options: CAP_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'sheet' ? 'sheet' : 'solid'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'sheet') next.mode = 'sheet';
          else delete next.mode;
          return replace(n, i, next);
        },
      });
      break;
    case 'untrim-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Mode',
        options: UNTRIM_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'all' ? 'all' : 'internal'),
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'all' ? 'all' : 'internal' }),
      });
      break;
    case 'network-surface':
      if (!node.uCurves?.length && !node.uSides?.length) {
        number('width', 'Width (U)', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 80), (n, width) => ({ ...(n as typeof node), width: Math.max(2, width) }), { min: 2, max: 10000 });
        number('depth', 'Depth (V)', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 60), (n, depth) => ({ ...(n as typeof node), depth: Math.max(2, depth) }), { min: 2, max: 10000 });
        number('uCrown', 'U crown', 'mm', (n, ctx) => ctx.num((n as typeof node).uCrown ?? 12), (n, uCrown) => ({ ...(n as typeof node), uCrown }), { min: -500, max: 500 });
        number('vCrown', 'V crown', 'mm', (n, ctx) => ctx.num((n as typeof node).vCrown ?? 8), (n, vCrown) => ({ ...(n as typeof node), vCrown }), { min: -500, max: 500 });
        number('centerHeight', 'Center peak', 'mm', (n, ctx) => ctx.num((n as typeof node).centerHeight ?? 16), (n, centerHeight) => ({ ...(n as typeof node), centerHeight }), { min: -500, max: 500 });
        number('twist', 'Twist', '°', n => (n as typeof node).twist ?? 0, (n, twist) => ({ ...(n as typeof node), twist: Math.max(-45, Math.min(45, twist)) }), { min: -45, max: 45 });
      }
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Blending',
        options: NETWORK_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'ruled' ? 'ruled' : 'smooth'),
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'ruled' ? 'ruled' : 'smooth' }),
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Flip normal',
        options: BLEND_SURFACE_TOGGLE_OPTIONS,
        get: n => (self<typeof node>(n).flip ? 'yes' : 'no'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'blend-surface':
      out.push({
        kind: 'choice',
        key: 'continuity',
        label: 'Continuity',
        options: BLEND_SURFACE_CONTINUITY_OPTIONS,
        get: n => self<typeof node>(n).continuity ?? 'g1',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), continuity: v === 'g0' || v === 'g2' ? v : 'g1' }),
      });
      number('bulge1', 'Bulge A', undefined, n => (n as typeof node).bulge1 ?? 1, (n, bulge1) => ({ ...(n as typeof node), bulge1: Math.max(0.1, Math.min(3, bulge1)) }));
      number('bulge2', 'Bulge B', undefined, n => (n as typeof node).bulge2 ?? 1, (n, bulge2) => ({ ...(n as typeof node), bulge2: Math.max(0.1, Math.min(3, bulge2)) }));
      out.push({
        kind: 'choice',
        key: 'reverse',
        label: 'Reverse pairing',
        options: BLEND_SURFACE_TOGGLE_OPTIONS,
        get: n => (self<typeof node>(n).reverse ? 'yes' : 'no'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.reverse = true;
          else delete next.reverse;
          return replace(n, i, next);
        },
      });
      break;
    case 'subd':
      out.push({
        kind: 'choice',
        key: 'steps',
        label: 'Refinement steps',
        options: SUBD_STEPS_OPTIONS,
        get: n => String(self<typeof node>(n).steps ?? 1),
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === '2') next.steps = 2;
          else delete next.steps;
          return replace(n, i, next);
        },
      });
      break;
    case 'point-cloud': {
      const scalarKeys = Object.keys(node.scalarRanges ?? {});
      const colorOptions: { value: string; label: string }[] = [
        ...(node.hasRgb ? [{ value: 'rgb', label: 'Source RGB' }] : []),
        { value: 'elevation', label: 'Elevation ramp' },
        ...(node.hasIntensity ? [{ value: 'intensity', label: 'Intensity' }] : []),
        ...scalarKeys.filter(k => k !== 'intensity').map(k => ({ value: `scalar:${k}`, label: `Scalar: ${k}` })),
        { value: 'uniform', label: 'Uniform color' },
      ];
      out.push({
        kind: 'choice',
        key: 'colorMode',
        label: 'Color by',
        options: colorOptions,
        get: n => {
          const d = self<typeof node>(n).display ?? {};
          if (d.colorMode === 'scalar' && d.colorProperty) return `scalar:${d.colorProperty}`;
          return d.colorMode ?? (node.hasRgb ? 'rgb' : node.hasIntensity ? 'intensity' : 'elevation');
        },
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const d = { ...(cur.display ?? {}) };
          if (value.startsWith('scalar:')) {
            d.colorMode = 'scalar';
            d.colorProperty = value.slice(7);
          } else {
            d.colorMode = value as NonNullable<typeof d.colorMode>;
            delete d.colorProperty;
          }
          return replace(n, i, { ...cur, display: d });
        },
      });
      out.push({
        kind: 'choice',
        key: 'colormap',
        label: 'Colormap',
        options: POINT_CLOUD_COLORMAP_OPTIONS,
        get: n => self<typeof node>(n).display?.colormap ?? 'turbo',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          return replace(n, i, { ...cur, display: { ...(cur.display ?? {}), colormap: value as NonNullable<NonNullable<typeof cur.display>['colormap']> } });
        },
      });
      number('pointSize', 'Point size (px)', undefined, n => (n as typeof node).display?.pointSize ?? 3, (n, value) => {
        const cur = n as typeof node;
        const clamped = Number.isFinite(value) ? Math.max(1, Math.min(20, value)) : 3;
        return { ...cur, display: { ...(cur.display ?? {}), pointSize: clamped } };
      }, { min: 1, max: 20 });
      number('subsample', 'Subsample', '%', n => Math.round(((n as typeof node).display?.subsample ?? 1) * 100), (n, value) => {
        const cur = n as typeof node;
        const ratio = Number.isFinite(value) ? Math.max(0.01, Math.min(1, value / 100)) : 1;
        return { ...cur, display: { ...(cur.display ?? {}), subsample: ratio } };
      }, { min: 1, max: 100 });
      break;
    }
  }
  return out;
}

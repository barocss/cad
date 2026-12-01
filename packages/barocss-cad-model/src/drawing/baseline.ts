import type { BrepProjection } from '@barocss/cad';
import { nextFreeId } from '../util/ids';
import type { DrawingBodyMassSource } from './centerOfMass';
import { applyDimensionTemplate, inView, resolvePoint } from './dimensions';
import { add, arrow, sub, unit, type Mark } from './sheetTypes';
import { lengthFormats, type StandardPreset } from './standard';
import { textWidth } from './text';
import {
  SECTION_VIEWS,
  type BaselineAxis,
  type DimView,
  type DrawingBaselineGroup,
  type DrawingBaselineMember,
  type SectionViewId,
  type Vec3,
  type XY,
} from './types';
import { toSheet, type ViewPlacement } from './views';

export const BASELINE_GAP_MM = 1;
export const BASELINE_EXT_PAST_MM = 2;
export const BASELINE_MIN_SPACING_MM = 4;
export const BASELINE_MAX_SPACING_MM = 40;
const ZERO_EPS = 1e-6;

export interface ResolvedBaselineMemberOk {
  readonly ok: true;
  readonly member: DrawingBaselineMember;
  readonly point3: Vec3;
  readonly point: XY;
  /** Positive distance from datum origin along the chosen axis in model mm. */
  readonly value: number;
  /** Signed offset relative to origin in view mm. */
  readonly signedValue: number;
  readonly text: string;
  readonly alt?: string;
  /** Zero-based stacking tier from innermost (0) to outermost. */
  readonly tier: number;
}

export interface ResolvedBaselineMemberLost {
  readonly ok: false;
  readonly member: DrawingBaselineMember;
  readonly reason: string;
}

export type ResolvedBaselineMember = ResolvedBaselineMemberOk | ResolvedBaselineMemberLost;

export interface ResolvedBaselineGroupOk {
  readonly ok: true;
  readonly group: DrawingBaselineGroup;
  readonly origin3: Vec3;
  readonly origin: XY;
  readonly spacing: number;
  readonly members: readonly ResolvedBaselineMember[];
}

export interface ResolvedBaselineGroupLost {
  readonly ok: false;
  readonly group: DrawingBaselineGroup;
  readonly reason: string;
}

export type ResolvedBaselineGroup = ResolvedBaselineGroupOk | ResolvedBaselineGroupLost;

export function defaultBaselineSpacing(preset: StandardPreset): number {
  return Math.max(7, Math.ceil((preset.text * 2.4 + 2) * 2) / 2);
}

export function baselineSpacingOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= BASELINE_MIN_SPACING_MM && value <= BASELINE_MAX_SPACING_MM;
}

export function newBaselineGroupId(existing?: readonly DrawingBaselineGroup[]): string {
  return nextFreeId('bg', new Set((existing ?? []).map(g => g.id)));
}

export function newBaselineMemberId(existing?: readonly DrawingBaselineMember[]): string {
  return nextFreeId('bm', new Set((existing ?? []).map(m => m.id)));
}

export function baselineAxisFor(origin: XY, click: XY): BaselineAxis {
  const dx = Math.abs(click[0] - origin[0]);
  const dy = Math.abs(click[1] - origin[1]);
  return dy >= dx ? 'horizontal' : 'vertical';
}

/** Resolve a baseline dimension group against its orthographic view projection. */
export function resolveBaselineGroup(
  pr: BrepProjection,
  group: DrawingBaselineGroup,
  view: DimView,
  preset: StandardPreset,
  comSources?: ReadonlyMap<string, DrawingBodyMassSource>,
): ResolvedBaselineGroup {
  if (!SECTION_VIEWS.includes(view as SectionViewId)) {
    return { ok: false, group, reason: 'Baseline dimension sets are supported only on ordinary front, top, and right views.' };
  }
  const origin3 = resolvePoint(pr, group.origin, comSources);
  if (!origin3) {
    return { ok: false, group, reason: 'The baseline datum origin reference is no longer in the part.' };
  }
  const origin = inView(pr, origin3);
  const coordIndex = group.axis === 'horizontal' ? 0 : 1;
  const originCoord = origin[coordIndex];
  const { primary: fmtPrimary, secondary: fmtAlt } = lengthFormats(preset);
  const spacing = group.spacing !== undefined && baselineSpacingOk(group.spacing)
    ? group.spacing
    : defaultBaselineSpacing(preset);

  const prelim = group.members.map((member, index) => {
    const point3 = resolvePoint(pr, member.point, comSources);
    if (!point3) {
      return { ok: false as const, member, index, reason: `Member ${member.id}'s reference is no longer in the part.` };
    }
    const point = inView(pr, point3);
    const signedValue = point[coordIndex] - originCoord;
    const value = Math.abs(signedValue);
    if (value <= ZERO_EPS) {
      return { ok: false as const, member, index, reason: `Member ${member.id} coincides with the baseline datum origin along this axis.` };
    }
    const text = applyDimensionTemplate(fmtPrimary(value), member.template);
    const alt = fmtAlt ? fmtAlt(value) : undefined;
    return { ok: true as const, member, index, point3, point, value, signedValue, text, ...(alt !== undefined ? { alt } : {}) };
  });

  // Sort valid members by increasing absolute distance so inner dimension lines never cross outer extension lines.
  const okOrder = prelim
    .filter((m): m is Extract<typeof m, { ok: true }> => m.ok)
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const tierByIndex = new Map<number, number>();
  okOrder.forEach((m, tier) => tierByIndex.set(m.index, tier));

  const members: ResolvedBaselineMember[] = prelim.map(m =>
    m.ok
      ? { ok: true, member: m.member, point3: m.point3, point: m.point, value: m.value, signedValue: m.signedValue, text: m.text, ...(m.alt !== undefined ? { alt: m.alt } : {}), tier: tierByIndex.get(m.index)! }
      : { ok: false, member: m.member, reason: m.reason },
  );

  return { ok: true, group, origin3, origin, spacing, members };
}

/**
 * Compute parallel dimension-line sheet coordinates for each baseline tier, guaranteeing non-overlapping spacing.
 */
export function baselineTierCoordsSheet(vp: ViewPlacement, resolved: ResolvedBaselineGroupOk): ReadonlyMap<string, number> {
  const isHoriz = resolved.group.axis === 'horizontal';
  const originSheet = toSheet(vp, resolved.origin);
  const baseSample = toSheet(vp, isHoriz ? [resolved.origin[0], resolved.group.lineCoord] : [resolved.group.lineCoord, resolved.origin[1]]);
  const baseSheet = isHoriz ? baseSample[1] : baseSample[0];
  const dir = isHoriz ? (baseSheet >= originSheet[1] ? 1 : -1) : (baseSheet >= originSheet[0] ? 1 : -1);
  const map = new Map<string, number>();
  for (const m of resolved.members) {
    if (!m.ok) continue;
    map.set(m.member.id, baseSheet + dir * m.tier * resolved.spacing);
  }
  return map;
}

/** Render a baseline dimension set in sheet mm (y-down) with shared datum extension and auto-spaced stacked tiers. */
export function baselineGroupMarks(vp: ViewPlacement, resolved: ResolvedBaselineGroupOk, preset: StandardPreset): Mark[] {
  const marks: Mark[] = [];
  const isHoriz = resolved.group.axis === 'horizontal';
  const originSheet = toSheet(vp, resolved.origin);
  const baseSample = toSheet(vp, isHoriz ? [resolved.origin[0], resolved.group.lineCoord] : [resolved.group.lineCoord, resolved.origin[1]]);
  const baseSheet = isHoriz ? baseSample[1] : baseSample[0];
  const dir = isHoriz ? (baseSheet >= originSheet[1] ? 1 : -1) : (baseSheet >= originSheet[0] ? 1 : -1);
  const tierCoords = baselineTierCoordsSheet(vp, resolved);
  const healthy = resolved.members.filter((m): m is ResolvedBaselineMemberOk => m.ok);
  if (!healthy.length) return marks;

  const maxTier = Math.max(...healthy.map(m => m.tier));
  const outerSheet = baseSheet + dir * maxTier * resolved.spacing;
  const textH = preset.text;

  // Shared datum extension line from origin edge out past the outermost baseline tier.
  if (isHoriz) {
    const startY = originSheet[1] + dir * BASELINE_GAP_MM;
    const endY = outerSheet + dir * BASELINE_EXT_PAST_MM;
    marks.push({ kind: 'line', a: [originSheet[0], startY], b: [originSheet[0], endY], pen: 'thin', role: 'extension' });
  } else {
    const startX = originSheet[0] + dir * BASELINE_GAP_MM;
    const endX = outerSheet + dir * BASELINE_EXT_PAST_MM;
    marks.push({ kind: 'line', a: [startX, originSheet[1]], b: [endX, originSheet[1]], pen: 'thin', role: 'extension' });
  }

  for (const m of healthy) {
    const P = toSheet(vp, m.point);
    const tierCoord = tierCoords.get(m.member.id)!;
    const label = m.alt !== undefined ? `${m.text} [${m.alt}]` : m.text;
    const w = textWidth(label, textH, false);

    if (isHoriz) {
      const mDir = tierCoord >= P[1] ? 1 : -1;
      marks.push({ kind: 'line', a: [P[0], P[1] + mDir * BASELINE_GAP_MM], b: [P[0], tierCoord + mDir * BASELINE_EXT_PAST_MM], pen: 'thin', role: 'extension' });
      const a: XY = [originSheet[0], tierCoord];
      const b: XY = [P[0], tierCoord];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const e = span > 1e-6 ? unit(sub(b, a)) : [1, 0] as XY;
      const mid: XY = [(a[0] + b[0]) / 2, tierCoord];
      marks.push(arrow(a, e, preset), arrow(b, [-e[0], -e[1]], preset));
      if (preset.dimensionText === 'unidirectional' && span >= w + 2 * preset.arrowLength + 2) {
        const halfGap = w / 2 + 1;
        const leftPt = a[0] < b[0] ? a : b;
        const rightPt = a[0] < b[0] ? b : a;
        marks.push({ kind: 'line', a: leftPt, b: [mid[0] - halfGap, tierCoord], pen: 'thin', role: 'dimension' });
        marks.push({ kind: 'line', a: [mid[0] + halfGap, tierCoord], b: rightPt, pen: 'thin', role: 'dimension' });
        marks.push({ kind: 'text', at: [mid[0], tierCoord + textH * 0.35], text: label, size: textH, anchor: 'middle' });
      } else {
        marks.push({ kind: 'line', a, b, pen: 'thin', role: 'dimension' });
        const textAt: XY = span >= w + 2 * preset.arrowLength + 2
          ? [mid[0], tierCoord - 1.1]
          : add(b, e, w / 2 + 2);
        marks.push({ kind: 'text', at: [textAt[0], span >= w + 2 * preset.arrowLength + 2 ? textAt[1] : tierCoord - 1.1], text: label, size: textH, anchor: 'middle' });
      }
    } else {
      const mDir = tierCoord >= P[0] ? 1 : -1;
      marks.push({ kind: 'line', a: [P[0] + mDir * BASELINE_GAP_MM, P[1]], b: [tierCoord + mDir * BASELINE_EXT_PAST_MM, P[1]], pen: 'thin', role: 'extension' });
      const a: XY = [tierCoord, originSheet[1]];
      const b: XY = [tierCoord, P[1]];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const e = span > 1e-6 ? unit(sub(b, a)) : [0, 1] as XY;
      const mid: XY = [tierCoord, (a[1] + b[1]) / 2];
      marks.push(arrow(a, e, preset), arrow(b, [-e[0], -e[1]], preset));
      if (preset.dimensionText === 'unidirectional') {
        if (span >= textH + 2 * preset.arrowLength + 2) {
          const halfGap = textH * 0.65 + 0.8;
          const topPt = a[1] < b[1] ? a : b;
          const botPt = a[1] < b[1] ? b : a;
          marks.push({ kind: 'line', a: topPt, b: [tierCoord, mid[1] - halfGap], pen: 'thin', role: 'dimension' });
          marks.push({ kind: 'line', a: [tierCoord, mid[1] + halfGap], b: botPt, pen: 'thin', role: 'dimension' });
          marks.push({ kind: 'text', at: [tierCoord, mid[1] + textH * 0.35], text: label, size: textH, anchor: 'middle' });
        } else {
          marks.push({ kind: 'line', a, b, pen: 'thin', role: 'dimension' });
          marks.push({ kind: 'text', at: add(b, e, textH + 2), text: label, size: textH, anchor: 'middle' });
        }
      } else {
        marks.push({ kind: 'line', a, b, pen: 'thin', role: 'dimension' });
        const at: XY = span >= w + 2 * preset.arrowLength + 2
          ? [tierCoord - 1.1, mid[1]]
          : [tierCoord - 1.1, add(b, e, w / 2 + 2)[1]];
        marks.push({ kind: 'text', at, text: label, size: textH, angle: 90, anchor: 'middle' });
      }
    }
  }

  return marks;
}

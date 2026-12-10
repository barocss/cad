import { openChainGuidance } from '../app/sketchOpenGuidance';
import type { SketchShape, SketchState } from '@barocss/cad-model/sketch/types';
import type { SolveResult } from '@barocss/cad-model/sketch/profile';
import { wellFormedBezier } from '@barocss/cad-model/sketch/bezier';
import { evaluateEquationCurveShape, liveBand, sketchTextShapeError, wellFormedEquationCurve } from '@barocss/cad-model/sketch';
import { ellipseMatches } from '@barocss/cad-model/sketch/ellipse';
import { redundancy } from '@barocss/cad-model/sketch/rules';

export type SketchBadgeTone = 'ok' | 'warn' | 'error' | 'muted';

export interface SketchProfileSummary {
  closedProfiles: number;
  openEnds: number;
  profileLabel: string;
  profileTone: SketchBadgeTone;
  constraintLabel: string | null;
  constraintTone: SketchBadgeTone;
  readyToExtrude: boolean;
}

const PROFILE_NONE = { closed: false, openEnds: 0 } as const;
const PROFILE_CLOSED = { closed: true, openEnds: 0 } as const;
const PROFILE_OPEN_TWO = { closed: false, openEnds: 2 } as const;
const EMPTY_PARAMETERS: Readonly<Record<string, number>> = {};
const EMPTY_SHAPES: readonly SketchShape[] = [];

function classifyShapeProfile(
  shape: SketchShape,
  parameters: Readonly<Record<string, number>>,
): { closed: boolean; openEnds: number } {
  if ((shape as { construction?: boolean }).construction) {
    return PROFILE_NONE;
  }
  switch (shape.kind) {
    case 'rectangle': {
      const w = Math.abs(shape.b[0] - shape.a[0]);
      const h = Math.abs(shape.b[1] - shape.a[1]);
      return w > 1e-6 && h > 1e-6 ? PROFILE_CLOSED : PROFILE_NONE;
    }
    case 'circle':
      return shape.r > 0 ? PROFILE_CLOSED : PROFILE_NONE;
    case 'slot':
      return shape.r > 0 ? PROFILE_CLOSED : PROFILE_OPEN_TWO;
    case 'polygon':
      if (shape.closed && !shape.pending && shape.points.length >= 3) {
        return PROFILE_CLOSED;
      }
      return shape.points.length >= 2 ? PROFILE_OPEN_TWO : PROFILE_NONE;
    case 'bezier':
      return wellFormedBezier(shape) ? PROFILE_OPEN_TWO : PROFILE_NONE;
    case 'equation-curve': {
      if (!wellFormedEquationCurve(shape)) return PROFILE_OPEN_TWO;
      const ev = evaluateEquationCurveShape(shape, parameters);
      if (!ev.ok) return PROFILE_OPEN_TWO;
      return ev.result.closedProfile ? PROFILE_CLOSED : PROFILE_OPEN_TWO;
    }
    case 'text':
    default:
      return PROFILE_NONE;
  }
}

/**
 * Summarizes the active sketch's profile readiness (closed loops vs open ends)
 * and constraint/DOF status for the Sketch Inspector badge strip and quick-Extrude CTA.
 */
export function sketchProfileSummary(
  sketch: Pick<SketchState, 'shape' | 'done' | 'band'>,
  solved: SolveResult | null,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMETERS,
): SketchProfileSummary {
  const shapes: SketchShape[] = [
    ...(sketch.done ?? EMPTY_SHAPES),
    ...(sketch.shape ? [sketch.shape] : []),
  ];
  let closedProfiles = 0;
  let openEnds = 0;
  let validBand = false;
  if (sketch.band) {
    const lb = liveBand(sketch as SketchState);
    if (lb && !('error' in lb)) {
      closedProfiles += 1;
      validBand = true;
    }
  }
  for (const item of shapes) {
    const info = classifyShapeProfile(item, parameters);
    if (info.closed) closedProfiles += 1;
    openEnds += info.openEnds;
  }

  let profileLabel: string;
  let profileTone: SketchBadgeTone;
  if (closedProfiles > 0 && openEnds === 0) {
    profileLabel = `Closed profile ready (${closedProfiles})`;
    profileTone = 'ok';
  } else if (openEnds > 0) {
    profileLabel = closedProfiles > 0
      ? `${closedProfiles} closed · ${openEnds} open ends`
      : `Open contour (${openEnds} open ends)`;
    profileTone = 'warn';
  } else {
    profileLabel = 'Draw a profile';
    profileTone = 'muted';
  }

  let constraintLabel: string | null = null;
  let constraintTone: SketchBadgeTone = 'muted';
  const active = sketch.shape;
  if (validBand) {
    constraintLabel = 'Band profile';
    constraintTone = 'ok';
  } else if (active) {
    if (active.kind === 'polygon') {
      if (active.closed && !active.pending) {
        if (active.ellipse && ellipseMatches(active)) {
          constraintLabel = 'Ellipse';
          constraintTone = 'ok';
        } else if (solved) {
          if (!solved.ok) {
            if (/too many points|64 segments/i.test(solved.reason ?? '')) {
              constraintLabel = 'Complex outline (64+ seg)';
              constraintTone = 'muted';
            } else {
              constraintLabel = 'Constraint conflict';
              constraintTone = 'error';
            }
          } else {
            const extra = redundancy(solved);
            if (extra > 0) {
              constraintLabel = `Over-constrained (${extra} redundant)`;
              constraintTone = 'error';
            } else if (solved.dof === 0) {
              constraintLabel = 'Fully constrained';
              constraintTone = 'ok';
            } else {
              constraintLabel = `Under-constrained (${solved.dof} DOF)`;
              constraintTone = 'warn';
            }
          }
        } else {
          constraintLabel = 'Fully constrained';
          constraintTone = 'ok';
        }
      }
    } else if (active.kind === 'rectangle' || active.kind === 'circle' || active.kind === 'slot') {
      constraintLabel = 'Fully constrained';
      constraintTone = 'ok';
    }
  }
  if (openEnds > 0 && constraintLabel === 'Fully constrained') {
    constraintLabel = 'Active shape constrained';
    constraintTone = 'muted';
  }

  return {
    closedProfiles,
    openEnds,
    profileLabel,
    profileTone,
    constraintLabel,
    constraintTone,
    readyToExtrude: closedProfiles > 0 && openEnds === 0,
  };
}

const STATUS_EMPTY = { text: '', warn: false } as const;
const STATUS_SLOT = { text: 'Slot', warn: false } as const;
const STATUS_SLOT_DRAFT = { text: 'Click the second centre, then the width', warn: true } as const;
const STATUS_BEZIER_INVALID = { text: 'Invalid Bézier control points', warn: true } as const;
const STATUS_BEZIER_QUAD_ACTIVE = { text: 'Quadratic Bézier · click 4th point for cubic', warn: true } as const;
const STATUS_BEZIER_QUAD = { text: 'Quadratic Bézier', warn: false } as const;
const STATUS_BEZIER_CUBIC = { text: 'Cubic Bézier', warn: false } as const;
const STATUS_EQ_INCOMPLETE = { text: 'Equation curve · incomplete formula or bounds', warn: true } as const;
const STATUS_FULLY_DEFINED = { text: 'Fully defined', warn: false } as const;
const STATUS_OPEN_CONSTRUCTION = { text: 'Open construction line', warn: false } as const;
const STATUS_PENDING_ARC = { text: 'Move to bend closing arc, click to place', warn: true } as const;
const STATUS_ELLIPSE = { text: 'Ellipse', warn: false } as const;
const STATUS_OUTLINE_CLOSED = { text: 'Outline closed', warn: false } as const;

export function sketchStatus(s: SketchShape | null, solved: SolveResult | null, tool?: string, parameters: Readonly<Record<string, number>> = {}): { readonly text: string; readonly warn: boolean } {
  if (!s) return STATUS_EMPTY;
  if (s.kind === 'slot') return s.r > 0 ? STATUS_SLOT : STATUS_SLOT_DRAFT;
  if (s.kind === 'text') {
    const err = sketchTextShapeError(s);
    return err ? { text: err, warn: true } : { text: `Text "${s.text.slice(0, 18)}" · Explode text to edit curves`, warn: false };
  }
  if (s.kind === 'bezier') return !wellFormedBezier(s) ? STATUS_BEZIER_INVALID
    : s.poles.length === 3 ? (tool === 'bezier' ? STATUS_BEZIER_QUAD_ACTIVE : STATUS_BEZIER_QUAD) : STATUS_BEZIER_CUBIC;
  if (s.kind === 'equation-curve') {
    if (!wellFormedEquationCurve(s)) return STATUS_EQ_INCOMPLETE;
    const ev = evaluateEquationCurveShape(s, parameters);
    if (!ev.ok) return { text: ev.error, warn: true };
    return ev.result.closedProfile
      ? { text: `Equation curve · closed (${s.mode === 'parametric' ? 'x(t), y(t)' : 'y = f(x)'})`, warn: false }
      : { text: `Equation curve · open (${s.mode === 'parametric' ? 'x(t), y(t)' : 'y = f(x)'})`, warn: !s.construction };
  }
  if (s.kind !== 'polygon') return STATUS_FULLY_DEFINED;
  if (!s.closed && !s.pending && s.construction) return STATUS_OPEN_CONSTRUCTION;
  if (!s.closed) return { text: openChainGuidance(s, tool), warn: true };
  if (s.pending) return STATUS_PENDING_ARC;
  if (s.ellipse && ellipseMatches(s)) return STATUS_ELLIPSE;
  if (!solved) return STATUS_OUTLINE_CLOSED;
  if (!solved.ok) return { text: solved.reason, warn: true };
  const extra = redundancy(solved);
  if (extra > 0) return { text: `Over-defined · ${extra} redundant`, warn: true };
  return solved.dof === 0 ? STATUS_FULLY_DEFINED
    : { text: `Under-defined · ${solved.dof} DOF`, warn: true };
}

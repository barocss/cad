import { openChainGuidance } from '../app/sketchOpenGuidance';
import type { SketchShape } from '@barocss/cad-model/sketch/types';
import type { SolveResult } from '@barocss/cad-model/sketch/profile';
import { wellFormedBezier } from '@barocss/cad-model/sketch/bezier';
import { evaluateEquationCurveShape, wellFormedEquationCurve } from '@barocss/cad-model/sketch';
import { ellipseMatches } from '@barocss/cad-model/sketch/ellipse';
import { sketchTextShapeError } from '@barocss/cad-model/sketch';
import { redundancy } from '@barocss/cad-model/sketch/rules';

export function sketchStatus(s: SketchShape | null, solved: SolveResult | null, tool?: string, parameters: Readonly<Record<string, number>> = {}): { text: string; warn: boolean } {
  if (!s) return { text: '', warn: false };
  if (s.kind === 'slot') return s.r > 0 ? { text: 'Slot', warn: false } : { text: 'Click the second centre, then the width', warn: true };
  if (s.kind === 'text') {
    const err = sketchTextShapeError(s);
    return err ? { text: err, warn: true } : { text: `Text "${s.text.slice(0, 18)}" · Explode text to edit curves`, warn: false };
  }
  if (s.kind === 'bezier') return !wellFormedBezier(s) ? { text: 'Invalid Bézier control points', warn: true }
    : s.poles.length === 3 ? { text: tool === 'bezier' ? 'Quadratic Bézier · click 4th point for cubic' : 'Quadratic Bézier', warn: tool === 'bezier' } : { text: 'Cubic Bézier', warn: false };
  if (s.kind === 'equation-curve') {
    if (!wellFormedEquationCurve(s)) return { text: 'Equation curve · incomplete formula or bounds', warn: true };
    const ev = evaluateEquationCurveShape(s, parameters);
    if (!ev.ok) return { text: ev.error, warn: true };
    return ev.result.closedProfile
      ? { text: `Equation curve · closed (${s.mode === 'parametric' ? 'x(t), y(t)' : 'y = f(x)'})`, warn: false }
      : { text: `Equation curve · open (${s.mode === 'parametric' ? 'x(t), y(t)' : 'y = f(x)'})`, warn: !s.construction };
  }
  if (s.kind !== 'polygon') return { text: 'Fully defined', warn: false };
  if (!s.closed && !s.pending && s.construction) return { text: 'Open construction line', warn: false };
  if (!s.closed) return { text: openChainGuidance(s, tool), warn: true };
  if (s.pending) return { text: 'Move to bend closing arc, click to place', warn: true };
  if (s.ellipse && ellipseMatches(s)) return { text: 'Ellipse', warn: false };
  if (!solved) return { text: 'Outline closed', warn: false };
  if (!solved.ok) return { text: solved.reason, warn: true };
  const extra = redundancy(solved);
  if (extra > 0) return { text: `Over-defined · ${extra} redundant`, warn: true };
  return solved.dof === 0 ? { text: 'Fully defined', warn: false }
    : { text: `Under-defined · ${solved.dof} DOF`, warn: true };
}

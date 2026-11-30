import { add, scale, sub } from '../core/vec3.js';
import type { Point } from '../types.js';

/** Midpoint values at half the original knot domain. The seam keeps the original orientation and size. */
export interface ClosedSweepSectionLaw {
  readonly twist: number;
  readonly scale: number;
}

export function closedSweepSectionLawValid(law: ClosedSweepSectionLaw): boolean {
  return Number.isFinite(law.twist) && Math.abs(law.twist) <= 180
    && Number.isFinite(law.scale) && law.scale > 0;
}

type SectionFrame = { x: Point; y: Point; dx: Point; dy: Point };

export function varyClosedSweepSection(frame: SectionFrame, law: ClosedSweepSectionLaw, t: number, span: number): SectionFrame {
  const phase = 2 * Math.PI * t;
  const weight = (1 - Math.cos(phase)) / 2, derivative = Math.PI * Math.sin(phase) / span;
  const turn = law.twist * Math.PI / 180;
  const angle = turn * weight, angularRate = turn * derivative;
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  const size = (1 - weight) + law.scale * weight, sizeRate = (law.scale - 1) * derivative;
  const x = add(scale(frame.x, cosine), scale(frame.y, sine));
  const y = sub(scale(frame.y, cosine), scale(frame.x, sine));
  const dx = add(add(scale(frame.dx, cosine), scale(frame.dy, sine)), scale(y, angularRate));
  const dy = sub(sub(scale(frame.dy, cosine), scale(frame.dx, sine)), scale(x, angularRate));
  return {
    x: scale(x, size), y: scale(y, size),
    dx: add(scale(dx, size), scale(x, sizeRate)), dy: add(scale(dy, size), scale(y, sizeRate)),
  };
}

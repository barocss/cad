import { isObj as record } from '../util/guards';
/** The authored Z spread: partial spreads include both endpoints; full turns share the turn. */
export function circularPatternStep(span: number, count: number): number {
  if (count === 1) return 360;
  return Math.round((span >= 360 ? 360 / count : span / (count - 1)) * 1e6) / 1e6;
}


/** Validate optional intent metadata without changing legacy nodes or native pattern admission. */
export function circularPatternSpanProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const doc = stack.pop();
    if (!record(doc) || seen.has(doc)) continue;
    seen.add(doc);
    if (Array.isArray(doc.nodes)) for (const node of doc.nodes) {
      if (!record(node) || node.kind !== 'circular-pattern' || node.span === undefined) continue;
      if (typeof node.span !== 'number' || !Number.isFinite(node.span) || (node.axis !== 'z' && node.axis !== 'x' && node.axis !== 'y')) {
        return '[VALUE] Circular body pattern spread must be a finite number on axis X, Y or Z.';
      }
      if (node.axisVector !== undefined) {
        const av = node.axisVector;
        if (!Array.isArray(av) || av.length !== 3 || !av.every(x => typeof x === 'number' && Number.isFinite(x)) || !(Math.hypot(av[0], av[1], av[2]) > 1e-12)) {
          return '[VALUE] Circular body pattern axisVector must be a non-zero 3D vector.';
        }
      }
      // Count admission belongs to the native pattern. Metadata must not admit or clamp invalid counts.
      if (typeof node.count !== 'number' || !Number.isInteger(node.count) || node.count < 1 || node.count > 64) continue;
      if (typeof node.angle !== 'number' || !Number.isFinite(node.angle) || node.angle !== circularPatternStep(node.span, node.count)) return '[VALUE] Circular body pattern spread does not match its count and angle.';
    }
    if (Array.isArray(doc.instances)) for (const instance of doc.instances) if (record(instance)) stack.push(instance.doc);
    if (record(doc.pendingParts)) for (const pending of Object.values(doc.pendingParts)) if (record(pending)) stack.push(pending.doc);
  }
  return null;
}
/** Count limits for authored circular body-pattern inputs. Saved native nodes have their own admission. */
export function circularPatternCountRange(_axis: string) {
  return { min: 2, max: 36 };
}

export interface CircularPatternOverlapDiagnostic {
  readonly code: 'CIRCULAR_PATTERN_STEP_OVERLAP';
  readonly angle: number;
  readonly count: number;
  readonly suggestedStep: number;
  readonly text: string;
  readonly warning: true;
}

/**
 * Diagnose circular patterns whose per-copy step angle is a multiple of 360° (causing all copies
 * to collapse onto the original body). Existing saved documents still load cleanly while surfacing
 * an explicit warning instead of silently succeeding.
 */
export function circularPatternOverlapDiagnostic(
  node: { readonly kind: 'circular-pattern'; readonly angle: number; readonly count: number; readonly span?: number },
): CircularPatternOverlapDiagnostic | null {
  if (node.count <= 1 || !Number.isFinite(node.angle) || node.angle === 0) return null;
  const mod = ((node.angle % 360) + 360) % 360;
  if (Math.min(mod, 360 - mod) > 1e-6) return null;
  const suggestedStep = circularPatternStep(360, node.count);
  return {
    code: 'CIRCULAR_PATTERN_STEP_OVERLAP',
    angle: node.angle,
    count: node.count,
    suggestedStep,
    text: `Circular pattern step angle ${node.angle}° is a multiple of 360°: all ${node.count} copies overlap the original. Use step angle ${suggestedStep}° (or spread over 360°) for an even full turn.`,
    warning: true,
  };
}

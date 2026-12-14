// Undo / redo of edits to a closed outline while sketching (constraints, dimensions, typed values). Each
// step remembers the outline before and after; a step applies only while the sketch still shows the shape
// it left, so a new shape or a cleared profile never brings an old one back over it.
import type { SketchShape } from './types';

interface Step { before: SketchShape; after: SketchShape }

function deepValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepValueEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  let aDefined = 0;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i];
    if (aRec[k] === undefined) continue;
    aDefined += 1;
    if (!deepValueEqual(aRec[k], bRec[k])) return false;
  }
  let bDefined = 0;
  for (let i = 0; i < bKeys.length; i++) {
    if (bRec[bKeys[i]] !== undefined) bDefined += 1;
  }
  return aDefined === bDefined;
}

function sameSketchShape(a: SketchShape | null, b: SketchShape | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return deepValueEqual(a, b);
}

export class SketchHistory {
  private done: Step[] = [];
  private undone: Step[] = [];

  /** An edit of an outline that took `before` to `after`. */
  push(before: SketchShape, after: SketchShape) {
    if (sameSketchShape(before, after)) return;
    this.done.push({ before, after }); this.undone = [];
    if (this.done.length > 100) this.done.shift();
  }
  /** The shape before the last edit, when `current` structurally matches what that edit left (null: nothing to undo). */
  undo(current: SketchShape | null): SketchShape | null {
    const step = this.done[this.done.length - 1];
    if (!step) return null;
    if (!sameSketchShape(step.after, current)) { this.clear(); return null; }
    this.done.pop(); this.undone.push(step); return step.before;
  }
  /** The shape after the last undone edit, when `current` structurally matches what the undo left (null: nothing to redo). */
  redo(current: SketchShape | null): SketchShape | null {
    const step = this.undone[this.undone.length - 1];
    if (!step || !sameSketchShape(step.before, current)) { this.undone = []; return null; }
    this.undone.pop(); this.done.push(step); return step.after;
  }
  clear() { this.done = []; this.undone = []; }
  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }
}

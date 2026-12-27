// Pure occurrence rigidity and saved-placement helpers shared across engine and assembly layers.
import { splitPart } from '../doc/occurrencePath';
import type { InstanceRigidity, PartInstance } from '../doc/types';

/** Normalized rigidity mode of an occurrence (`'rigid'` when unset). */
export function instanceRigidity(inst: Pick<PartInstance, 'rigidity' | 'flexible'>): InstanceRigidity {
  if (inst.rigidity === 'flexible') return 'flexible';
  if (inst.rigidity === 'rigid') return 'rigid';
  return inst.flexible === true ? 'flexible' : 'rigid';
}

/** Whether the occurrence is marked flexible so its internal child DOFs solve live inside the parent assembly. */
export function isFlexibleInstance(inst: Pick<PartInstance, 'rigidity' | 'flexible'>): boolean {
  return instanceRigidity(inst) === 'flexible';
}

/** Whether the occurrence was explicitly locked to rigid (freezing internal articulation even if `joints` was present). */
export function isExplicitlyRigidInstance(inst: Pick<PartInstance, 'rigidity' | 'flexible'>): boolean {
  return inst.rigidity === 'rigid' || (inst.rigidity !== 'flexible' && inst.flexible === false);
}

/**
 * A part of a posed sub-assembly as the sub-assembly saved it. Its assembly cuts are in the part's own frame at its saved placement
 * (roadmap 10 ⑤), so they travel with the part as the joints move it: the tool is made from this, then posed with the part.
 */
export const savedInstanceOf = (inst: PartInstance): PartInstance =>
  inst.savedPlacement ? { ...inst, ...inst.savedPlacement } : inst;

/** Top-level child link id within a sub-assembly for an occurrence part reference. */
export function linkOfPart(part: string): string {
  const { path } = splitPart(part);
  return path.length ? path[0] : 'base';
}

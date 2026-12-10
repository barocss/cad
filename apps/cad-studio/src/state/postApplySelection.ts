import { SHARED_HOLE_LAYOUT_EDIT } from '../app/sharedHoleLayout';

const CLEAR_SELECTION_AFTER_APPLY = new Set<string>([
  'offset-face',
  'offset-face-edit',
  'delete-face',
  'replace-face',
  'replace-face-edit',
  'fill-feature-pattern',
  'curve-feature-pattern',
  'hole',
  SHARED_HOLE_LAYOUT_EDIT,
  'fillet',
  'face-fillet',
  'full-round',
  'chamfer',
  'shell',
  'draft',
  'transform-face',
  'pivot-face',
  'extrude',
  'thin-extrude',
  'revolve',
  'sweep',
  'loft',
  'pipe',
  'mounting-boss',
  'snap-fit',
  'snap-groove',
  'keyhole-slot',
  'captive-nut-slot',
  'panel-cutout',
  'cable-grommet',
  'lip-groove',
  'vent',
  'web',
  'plastic-rest',
  'living-hinge',
  'frame-base-plate',
  'frame-lug',
  'frame-clamp',
  'frame-splice',
  'attached-rib',
  'rib',
  'thicken',
  'mirror',
  'linear-pattern',
  'circular-pattern',
]);

/**
 * Returns true when applying a modeling command should clear the pre-Apply face/edge/body/sketch
 * selection so the user can immediately pick the next target without deselecting first.
 * Body-positioning commands (align, distribute, snap-move, move, rotate, scale, place-on-face)
 * intentionally preserve body selection for chained placement edits.
 */
export function shouldClearSelectionAfterApply(commandId: string): boolean {
  return CLEAR_SELECTION_AFTER_APPLY.has(commandId);
}

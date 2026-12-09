import { movedInstance, turnedInstance, type InstanceDrag } from '@barocss/cad-model/assembly';
import type { PartInstance } from '@barocss/cad-model/doc';

export interface LiveInstanceDrag {
  id: string;
  drag: InstanceDrag;
}

const roundDisplay = (v: number) => Math.round(v * 100) / 100 || 0;

/**
 * Computes the live preview placement of `inst` while it is being dragged with the 3D gizmo,
 * so the right-hand inspector X/Y/Z Position and Rotation inputs update continuously during the drag.
 */
export function liveDraggedInstance(
  inst: PartInstance,
  liveDrag: LiveInstanceDrag | null | undefined,
): PartInstance {
  if (!liveDrag || liveDrag.id !== inst.id) return inst;
  const next = liveDrag.drag.kind === 'move'
    ? movedInstance(inst, liveDrag.drag.delta)
    : liveDrag.drag.kind === 'turn'
      ? turnedInstance(inst, liveDrag.drag.axis, liveDrag.drag.degrees, liveDrag.drag.centre)
      : {
          ...inst,
          position: [...liveDrag.drag.to.position] as [number, number, number],
          rotation: [...liveDrag.drag.to.rotation] as [number, number, number],
        };
  return {
    ...next,
    position: [
      roundDisplay(next.position[0]),
      roundDisplay(next.position[1]),
      roundDisplay(next.position[2]),
    ],
    rotation: [
      roundDisplay(next.rotation[0]),
      roundDisplay(next.rotation[1]),
      roundDisplay(next.rotation[2]),
    ],
  };
}

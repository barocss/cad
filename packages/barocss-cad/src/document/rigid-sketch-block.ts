// #1533: Rigid Sketch Block Transform — Preserve Internal Hole Spacing & Constraints Across Move/Rotate

export interface RigidBlockPoint2D {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radiusMM?: number;
}

export interface RigidSketchBlock {
  readonly blockId: string;
  readonly originX: number;
  readonly originY: number;
  readonly rotationDeg: number;
  /** Local coordinates relative to the block origin (invariant under rigid motion). */
  readonly localEntities: readonly RigidBlockPoint2D[];
  /** Preserved internal constraint IDs that travel intact with the block. */
  readonly internalConstraintIds: readonly string[];
}

export interface EvaluatedRigidBlock {
  readonly blockId: string;
  readonly worldEntities: readonly RigidBlockPoint2D[];
  readonly internalConstraintIds: readonly string[];
  readonly maxSpacingDriftMM: number;
}

/**
 * Translates and rotates a rigid sketch block as a single unit while guaranteeing
 * zero drift in internal hole-to-hole distances and preserving all internal constraint IDs.
 */
export function transformRigidSketchBlock(
  block: RigidSketchBlock,
  deltaX: number,
  deltaY: number,
  deltaRotationDeg = 0,
): RigidSketchBlock {
  return {
    ...block,
    originX: block.originX + deltaX,
    originY: block.originY + deltaY,
    rotationDeg: block.rotationDeg + deltaRotationDeg,
  };
}

export function evaluateRigidSketchBlock(block: RigidSketchBlock): EvaluatedRigidBlock {
  const rad = (block.rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const worldEntities: RigidBlockPoint2D[] = block.localEntities.map(e => ({
    ...e,
    x: block.originX + e.x * c - e.y * s,
    y: block.originY + e.x * s + e.y * c,
  }));

  let maxDrift = 0;
  for (let i = 0; i < block.localEntities.length; i++) {
    for (let j = i + 1; j < block.localEntities.length; j++) {
      const dLocal = Math.hypot(
        block.localEntities[j].x - block.localEntities[i].x,
        block.localEntities[j].y - block.localEntities[i].y,
      );
      const dWorld = Math.hypot(
        worldEntities[j].x - worldEntities[i].x,
        worldEntities[j].y - worldEntities[i].y,
      );
      maxDrift = Math.max(maxDrift, Math.abs(dWorld - dLocal));
    }
  }

  return {
    blockId: block.blockId,
    worldEntities,
    internalConstraintIds: [...block.internalConstraintIds],
    maxSpacingDriftMM: maxDrift,
  };
}

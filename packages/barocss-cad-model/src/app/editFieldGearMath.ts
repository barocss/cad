// Pure gear/bevel geometry calculation helpers extracted from editFields.ts.
import { bevelGearDimensions, internalGearCenterDistance, spurGearCenterDistance } from '@barocss/cad-parts';
import type { ModelNode } from '../doc/types';
import { helixOf, pressureAngleOf } from '../engine/part';
import type { DimContext, Nodes } from './editFieldContext';

/** A bevel gear's mean cone distance R − b/2 (R12b.4: a spiral one's cutter radius by default, an estimate); 0 where the kernel refuses the gear. */
export function meanConeDistance(b: Extract<ModelNode, { kind: 'bevel-gear' }>, ctx: DimContext): number {
  try {
    const d = bevelGearDimensions({ module: ctx.num(b.module), teeth: b.teeth, mateTeeth: b.mateTeeth, shaftAngle: b.shaftAngle ?? 90, faceWidth: ctx.num(b.faceWidth), ...(b.pressureAngle !== undefined ? { pressureAngle: b.pressureAngle } : {}) });
    return +((d.Re + d.Ri) / 2).toFixed(3);
  } catch { return 0; }
}

/** A pinion's working distance inside a ring (R12b.2a). */
export function insideDistance(ring: Extract<ModelNode, { kind: 'internal-gear' }>, b: Extract<ModelNode, { kind: 'gear' }>, nodes: Nodes, ctx: DimContext): number {
  try {
    const h = helixOf(b, nodes), m = ctx.num(ring.module), mod = h ? { normalModule: m, helixAngle: h.angle, hand: h.hand } : { module: m };
    const paB = pressureAngleOf(b, nodes), paR = ring.pressureAngle;
    return internalGearCenterDistance(
      { ...mod, teeth: b.teeth, faceWidth: ctx.num(b.faceWidth), ...(paB !== undefined ? { pressureAngle: paB } : {}), ...(b.profileShift ? { profileShiftCoefficient: b.profileShift } : {}), ...(b.generator === 'spur-gear@1' ? { rootPolicy: 'generated' as const } : {}) },
      { ...(ring.helixAngle ? { normalModule: m, helixAngle: ring.helixAngle, hand: ring.hand ?? 'right' } : { module: m }), teeth: ring.teeth, faceWidth: ctx.num(ring.faceWidth), rimDiameter: ctx.num(ring.rim), ...(paR !== undefined ? { pressureAngle: paR } : {}), ...(ring.profileShift ? { profileShiftCoefficient: ring.profileShift } : {}) },
    );
  } catch { return 0; }
}

/** The centre distance two gear nodes mesh at without backlash (the kernel's: shifted and helical pairs too); 0 when they do not mesh. */
export function meshDistance(a: Extract<ModelNode, { kind: 'gear' }>, b: Extract<ModelNode, { kind: 'gear' }>, nodes: Nodes, ctx: DimContext): number {
  const spec = (n: Extract<ModelNode, { kind: 'gear' }>) => {
    const h = helixOf(n, nodes), pa = pressureAngleOf(n, nodes);
    return { ...(h ? { normalModule: ctx.num(n.module), helixAngle: h.angle, hand: h.hand } : { module: ctx.num(n.module) }), teeth: n.teeth, faceWidth: ctx.num(n.faceWidth), ...(pa !== undefined ? { pressureAngle: pa } : {}), ...(n.profileShift ? { profileShiftCoefficient: n.profileShift } : {}) };
  };
  try { return spurGearCenterDistance(spec(a), spec(b)); } catch { return 0; }
}

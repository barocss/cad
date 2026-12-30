import type { Brep } from './brep-core.js';
import { brepMassProperties } from './solid-mass.js';

/** Safely compute unit-density volume of a B-Rep solid, returning `0` on invalid or open geometry. */
export function safeBrepVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

import { makeAdjacencyBoxSnapshot } from './proof-own-helpers.js';
import { validateAxisBoxShell } from './box-shell.js';
import type { AxisBoxShell } from './box-shell.js';
import type { Point } from '../types.js';

export interface AxisBoxSolidValidationReport {
  valid: true;
  geometryFamily: 'exact-axis-box-solid-v0';
  closed: true;
  solid: true;
  volumeMM3: number;
  areaMM2: number;
  boundsMM: { min: Point; max: Point };
}

function requireValue(condition: boolean, message: string): asserts condition { if (!condition) throw new Error('Axis box solid gate: '+message); }
const snapshot = makeAdjacencyBoxSnapshot((detail: string): never => { throw new Error('Axis box solid gate: ' + detail); }, { nonfiniteDetail: 'finite numbers required', stringDetail: 'string exceeds128', fieldsDetail: 'own field bound exceeded', symbolsDetail: 'accessors, symbols or nonenumerable fields', denseDetail: 'bounded dense array required', sparseDetail: 'sparse or foreign array field' });

/** One caller snapshot, actual shell validation, then calculation from that same copy. */
export function validateAxisBoxSolid(input: unknown): AxisBoxSolidValidationReport {
  const owned = snapshot(input);
  const boundary = validateAxisBoxShell(owned);
  requireValue(boundary.incidenceValid === true && boundary.geometryFamily === 'exact-axis-box-shell-v0' && boundary.closed === true && boundary.solid === false && boundary.solidProductImplemented === false, 'actual restricted shell report required');
  const shell = owned as AxisBoxShell;
  const [x,y,z] = shell.sides;
  const volumeMM3 = x*y*z;
  const areaMM2 = 2*(x*y+y*z+z*x);
  requireValue(Number.isSafeInteger(volumeMM3) && volumeMM3 > 0 && volumeMM3 <= 1e12 && Number.isSafeInteger(areaMM2) && areaMM2 > 0 && areaMM2 <= 6e8, 'exact safe integer analysis required');
  const min: Point = [...shell.origin];
  const max = shell.origin.map((value,axis)=>value+shell.sides[axis]) as Point;
  requireValue(max.every(Number.isSafeInteger) && min.every(Number.isSafeInteger), 'exact integer bounds required');
  return {valid:true,geometryFamily:'exact-axis-box-solid-v0',closed:true,solid:true,volumeMM3,areaMM2,boundsMM:{min,max}};
}

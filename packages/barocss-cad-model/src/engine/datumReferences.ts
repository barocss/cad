// Pure reference-set readers and datum world transforms (moved out of chat/references.ts to break assembly <-> chat cycle).
import type { Vec3 } from '../doc/refTypes';
import { rotationMatrix } from './placement';
import type { Datum, Placement, ReferenceSet } from './schema/references';

export const readReferences = (raw: unknown): ReferenceSet => {
  const r = raw as ReferenceSet | undefined;
  return r && r.version === 1 && Array.isArray(r.references)
    ? { version: 1, references: r.references, datums: Array.isArray(r.datums) ? r.datums : [], keepouts: Array.isArray(r.keepouts) ? r.keepouts : [] }
    : { version: 1, references: [], datums: [], keepouts: [] };
};

/** A reference's id prefix: its faces are named `<id>.face<k>` (STEP) or `<id>.region<k>` (a mesh). */
export const REFERENCE_PREFIX = /^ref\d+[._]/;
/** Whether a name is a reference's face, edge or body: no feature may use it (REFERENCE_LOCKED). */
export const isReferenceName = (name: unknown) => typeof name === 'string' && (REFERENCE_PREFIX.test(name) || /^ref\d+$/.test(name));

const matrixOf = (at: Placement) => rotationMatrix(at.rotation) as unknown as number[];
const turn = (m: readonly number[], v: readonly number[]): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** A datum where its reference is placed (the part's coordinates). */
export function datumWorld(set: ReferenceSet, d: Datum): Datum {
  const ref = d.of ? set.references.find(r => r.id === d.of!.reference) : undefined;
  if (!ref) return d;
  const m = matrixOf(ref.at);
  return {
    ...d,
    origin: add(turn(m, d.origin), ref.at.position),
    ...(d.normal ? { normal: turn(m, d.normal) } : {}),
    ...(d.xAxis ? { xAxis: turn(m, d.xAxis) } : {}),
    ...(d.direction ? { direction: turn(m, d.direction) } : {}),
  };
}

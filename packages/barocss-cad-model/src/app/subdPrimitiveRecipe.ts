import { refusal } from '../engine/refusal';
import type { Values } from './commands';
export type SubdPrimitiveKind = 'subd-torus' | 'subd-tube' | 'subd-plane';
/** Bound the allocation before building a cage, including when inspecting saved recipes. */
export function subdPrimitiveValues(kind: SubdPrimitiveKind, input: Values, saved = false): Record<string, number> {
  const torus = kind === 'subd-torus';
  const plane = kind === 'subd-plane';
  const keys = torus ? ['R', 'r', 'nu', 'nv', 'x', 'y', 'z']
    : plane ? ['w', 'd', 'nx', 'ny', 'x', 'y', 'z']
    : ['r', 'ri', 'h', 'nu', 'nh', 'x', 'y', 'z'];
  const fail = (message = 'SubD primitive: enter finite dimensions and bounded whole-number cage counts.'): never => {
    throw refusal('PRIMITIVE_SIZE', message);
  };
  if (saved && Object.keys(input).some(key => !keys.includes(key))) return fail();
  const values: Record<string, number> = {};
  for (const key of keys) {
    const raw = input[key];
    if ((saved && typeof raw !== 'number') || (typeof raw !== 'number' && typeof raw !== 'string') || String(raw).trim() === '' || !Number.isFinite(Number(raw))) return fail();
    values[key] = Number(raw);
  }
  const count = (key: string, min: number, max: number) => Number.isInteger(values[key]) && values[key] >= min && values[key] <= max;
  if (plane) {
    if (!count('nx', 1, 24) || !count('ny', 1, 24)) return fail('Enter whole-number grid counts between 1 and 24.');
    if (values.w < 1 || values.d < 1) return fail();
    return values;
  }
  if (!count('nu', torus ? 4 : 6, 64) || !(torus ? count('nv', 4, 32) : count('nh', 1, 24)))
    return fail('Enter whole-number cage counts within the allowed ranges.');
  if (torus ? values.R < 1 || values.r < .5 : values.r < 1 || values.ri < .5 || values.h < 1) return fail();
  if (torus ? values.r >= values.R : values.ri >= values.r)
    return fail(torus ? 'Tube radius must be smaller than Ring radius.' : 'Inner radius must be smaller than Outer radius.');
  return values;
}

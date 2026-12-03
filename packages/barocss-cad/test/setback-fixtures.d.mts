import type { buildBrep, lineCurve } from '../src/index.js';

export function saddleBlock(
  kernel: { buildBrep: typeof buildBrep; lineCurve: typeof lineCurve },
  tag: string, side: number, height: number, rise: number,
): ReturnType<typeof buildBrep>;

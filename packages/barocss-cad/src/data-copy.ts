import type { Point } from './types.js';

/** Fast 3-element binary64 point clone preserving `-0`. */
export function copyPoint3(p: readonly [number, number, number]): Point {
  return [p[0], p[1], p[2]];
}

/** Fast flat numeric array clone preserving `-0`. */
export function copyNumberArray(arr: readonly number[]): number[] {
  return arr.slice();
}

/** Fast 2D control-point grid clone preserving `-0`. */
export function copyPointGrid2D(grid: readonly (readonly (readonly [number, number, number])[])[]): Point[][] {
  const rows = grid.length;
  const out = new Array<Point[]>(rows);
  for (let i = 0; i < rows; i++) {
    const row = grid[i];
    const cols = row.length;
    const dst = new Array<Point>(cols);
    for (let j = 0; j < cols; j++) {
      const p = row[j];
      dst[j] = [p[0], p[1], p[2]];
    }
    out[i] = dst;
  }
  return out;
}

/** Compiler-owned plain data: copy each occurrence and retain binary64/-0 without tuple/closure allocations (#5155). */
export function copyCadData<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return [] as unknown as T;
    if (len === 3 && typeof value[0] === 'number' && typeof value[1] === 'number' && typeof value[2] === 'number') {
      return [value[0], value[1], value[2]] as unknown as T;
    }
    if (len === 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
      return [value[0], value[1]] as unknown as T;
    }
    if (typeof value[0] === 'number') {
      let allNumbers = true;
      for (let i = 1; i < len; i++) {
        if (typeof value[i] !== 'number') {
          allNumbers = false;
          break;
        }
      }
      if (allNumbers) return value.slice() as unknown as T;
    }
    const out = new Array<unknown>(len);
    for (let i = 0; i < len; i++) out[i] = copyCadData(value[i]);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const keys = Object.keys(src);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const copied = copyCadData(src[key]);
    if (key === '__proto__') {
      Object.defineProperty(out, key, { value: copied, writable: true, enumerable: true, configurable: true });
    } else {
      out[key] = copied;
    }
  }
  return out as T;
}

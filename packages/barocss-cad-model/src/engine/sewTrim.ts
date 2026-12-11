type Interval = [number, number];
type Rectangle = { uInterval: Interval; vInterval: Interval };

function own(value: object, key: PropertyKey): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function array(value: unknown, length: number): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
    && value.length === length && Reflect.ownKeys(value).length === length + 1;
}

/** Empty trims use the whole support. A single four-corner inside loop can be restricted exactly. */
export function sewTrimRegion(trims: unknown): Rectangle | 'whole' | null {
  if (trims === undefined || array(trims, 0)) return 'whole';
  if (!array(trims, 1)) return null;
  const loop = own(trims, 0);
  if (!loop || typeof loop !== 'object' || Reflect.ownKeys(loop).length !== 2 || own(loop, 'keep') !== 'inside') return null;
  const uv = own(loop, 'uv');
  if (!array(uv, 4)) return null;
  const corners: Interval[] = [];
  for (let i = 0; i < 4; i++) {
    const p = own(uv, i);
    if (!array(p, 2)) return null;
    const u = own(p, 0), v = own(p, 1);
    if (typeof u !== 'number' || typeof v !== 'number' || !Number.isFinite(u) || !Number.isFinite(v)) return null;
    corners.push([u, v]);
  }
  // Opposite corners set the intervals. The other two must visit both remaining corners in order.
  const [[a,b], [c,d], [e,f], [g,h]] = corners;
  if (a === e || b === f) return null;
  if (!(a === c && d === f && e === g && h === b || b === d && c === e && f === h && g === a)) return null;
  return { uInterval: [Math.min(a,e), Math.max(a,e)], vInterval: [Math.min(b,f), Math.max(b,f)] };
}

/** Whether a Direct object has a trim shape that can be snapshotted by Sew. */
export function supportsSewTrim(trims: unknown): boolean { return sewTrimRegion(trims) !== null; }

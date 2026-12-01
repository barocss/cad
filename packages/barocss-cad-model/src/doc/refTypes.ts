// Pure document-level reference, signature, and geometry-binding types (zero upward dependencies).

export type Vec3 = [number, number, number];

/**
 * What a stored name looked like: a face's kind, normal and centroid, or an edge's straightness, direction and midpoint.
 * `shared`: how many of the kernel's names one display face or edge carried, when more than one (O19).
 */
export interface Signature { kind: string; at: Vec3; dir: Vec3 | null; size: number; radius?: number; shared?: number }

/** A stored signature (rounded: positions to 1e-6 mm, directions to 1e-9, sizes to 1e-6). */
export interface Sig {
  k: string;
  p: Vec3;
  d?: Vec3;
  s: number;
  r?: number;
  n?: number;
}

const round = (x: number, q: number) => Math.round(x / q) * q;
export const roundVec3 = (v: Vec3, q: number): Vec3 => [round(v[0], q), round(v[1], q), round(v[2], q)];

export const toSig = (s: Signature): Sig => ({
  k: s.kind,
  p: roundVec3(s.at, 1e-6),
  ...(s.dir ? { d: roundVec3(s.dir, 1e-9) } : {}),
  s: round(s.size, 1e-6),
  ...(s.radius !== undefined ? { r: round(s.radius, 1e-9) } : {}),
  ...(s.shared !== undefined ? { n: s.shared } : {}),
});

export const fromSig = (s: Sig): Signature => ({
  kind: s.k,
  at: s.p,
  dir: s.d ?? null,
  size: s.s,
  ...(s.r !== undefined ? { radius: s.r } : {}),
  ...(s.n !== undefined ? { shared: s.n } : {}),
});

/** Exact rounded source geometry for a datum target; direction sign and shared-name metadata do not identify an endpoint. */
export function sameDatumTargetSourceSig(a: Sig, b: Sig): boolean {
  const same = (p: Vec3, q: Vec3, sign = 1) => p[0] === sign * q[0] && p[1] === sign * q[1] && p[2] === sign * q[2];
  return a.k === b.k && same(a.p, b.p) && a.s === b.s && a.r === b.r
    && (a.d === undefined || b.d === undefined ? a.d === b.d : same(a.d, b.d) || same(a.d, b.d, -1));
}

export type RevolveAxisRef = { version: 1; sourceFeature: string; edge: string; side: number };

export interface PocketFloorBinding {
  readonly version: 1;
  readonly sourceFeature: string;
  readonly face: string;
  readonly min: readonly [number, number];
  readonly max: readonly [number, number];
}

export interface BearingHousingRef {
  part: string;
  body: string;
}

import type { BarocadFaceDirection } from '../types.js';
import type { BodyRecord, PlaceCoaxialSpec, PlaceStatement, SliceEvaluatorContext } from './types.js';

export interface CoaxialAabb3Tuple {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

const COAXIAL_HOST_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COAXIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_#-]*$/;
const INNER_REF_TOKENS: ReadonlySet<string> = new Set(['bore', 'hole', 'inner']);
const OUTER_REF_TOKENS: ReadonlySet<string> = new Set(['shaft', 'outer', 'cylinder', 'boss']);
const INDEXED_BORE_RE = /^(bore|hole)_(\d+)$/i;

export interface CoaxialAxisInfo {
  readonly origin: [number, number, number];
  readonly axis: [number, number, number];
}

export type CoaxialAxisResult =
  | { readonly ok: true; readonly info: CoaxialAxisInfo }
  | { readonly ok: false; readonly reason: 'missing_host' | 'missing_ref'; readonly message: string };

export interface PlaceCoaxialResolutionHooks {
  readonly measureTargetCoaxialAxis?: (
    prefix: string,
    ref: string,
    preferredAxis?: 'x' | 'y' | 'z',
  ) => CoaxialAxisResult;
  readonly measureTemplateRotatedAabb?: (
    partName: string,
    rot: readonly [number, number, number],
    mirror?: 'xy' | 'xz' | 'yz',
  ) => CoaxialAabb3Tuple | null;
}

export function faceDirectionToAxis(face: BarocadFaceDirection): 'x' | 'y' | 'z' {
  if (face === 'front' || face === 'back') return 'x';
  if (face === 'left' || face === 'right') return 'y';
  return 'z';
}

function coaxialAxisUnitVec(axis: 'x' | 'y' | 'z'): [number, number, number] {
  if (axis === 'x') return [1, 0, 0];
  if (axis === 'y') return [0, 1, 0];
  return [0, 0, 1];
}

/**
 * Parses `coaxial=<host>.<ref>` where `<host>` is a placed instance alias or part name
 * and `<ref>` is `axis` or a named/semantic cylindrical bore or shaft reference.
 */
export function parsePlaceCoaxialOpt(raw: string | undefined): PlaceCoaxialSpec | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx <= 0 || dotIdx === cleaned.length - 1 || cleaned.indexOf('.', dotIdx + 1) >= 0) {
    throw new Error(
      `Invalid place coaxial target "${raw}" (expected coaxial=<host>.<axis|bore|name>)`,
    );
  }
  const hostRef = cleaned.slice(0, dotIdx);
  const ref = cleaned.slice(dotIdx + 1);
  if (!COAXIAL_HOST_RE.test(hostRef)) {
    throw new Error(
      `Invalid place coaxial host identifier "${hostRef}" (expected [A-Za-z_][A-Za-z0-9_]*)`,
    );
  }
  if (!COAXIAL_REF_RE.test(ref)) {
    throw new Error(
      `Invalid place coaxial reference "${ref}" (expected axis | bore | bore_<n> | cylinder face name)`,
    );
  }
  return { hostRef, ref };
}

interface CylinderAxisCandidate {
  readonly name: string;
  readonly origin: [number, number, number];
  readonly axis: [number, number, number];
  readonly radius: number;
  readonly outward: 1 | -1;
}

function coaxialNorm3(v: readonly [number, number, number]): [number, number, number] | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12) || !Number.isFinite(len)) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function coaxialDot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function coaxialLineDist(
  p: readonly [number, number, number],
  lineOrigin: readonly [number, number, number],
  lineAxis: readonly [number, number, number],
): number {
  const d: [number, number, number] = [p[0] - lineOrigin[0], p[1] - lineOrigin[1], p[2] - lineOrigin[2]];
  const t = coaxialDot3(d, lineAxis);
  const rx = d[0] - t * lineAxis[0];
  const ry = d[1] - t * lineAxis[1];
  const rz = d[2] - t * lineAxis[2];
  return Math.hypot(rx, ry, rz);
}

/**
 * Deduplicates split cylindrical face halves (e.g. `n1.side0#1`, `n1.side0#2`) that share
 * the same world axis line and radius within tolerance.
 */
function dedupeCylinderAxes(candidates: readonly CylinderAxisCandidate[]): CylinderAxisCandidate[] {
  const unique: CylinderAxisCandidate[] = [];
  for (const c of candidates) {
    const exists = unique.some((u) => {
      if (u.outward !== c.outward) return false;
      if (Math.abs(u.radius - c.radius) > 1e-3) return false;
      const align = Math.abs(coaxialDot3(u.axis, c.axis));
      if (align < 1 - 1e-4) return false;
      return coaxialLineDist(c.origin, u.origin, u.axis) < 1e-3;
    });
    if (!exists) unique.push(c);
  }
  return unique;
}

function collectCylinderAxisCandidates(
  hostRecords: readonly BodyRecord[],
  sliceCtx: SliceEvaluatorContext,
): CylinderAxisCandidate[] {
  const candidates: CylinderAxisCandidate[] = [];
  for (const rec of hostRecords) {
    if (rec.decalOf) continue;
    const brep = sliceCtx.getTargetBrep?.(rec.nodeIdx, rec.side ?? 'solid');
    if (!brep) continue;
    for (const f of brep.faces) {
      if (f.analytic?.kind !== 'cylinder') continue;
      const axis = coaxialNorm3(f.analytic.axis);
      if (!axis || !(f.analytic.radius > 1e-6)) continue;
      const o = f.analytic.origin;
      if (!Number.isFinite(o[0]) || !Number.isFinite(o[1]) || !Number.isFinite(o[2])) continue;
      candidates.push({
        name: f.name ?? '',
        origin: [o[0], o[1], o[2]],
        axis,
        radius: f.analytic.radius,
        outward: f.analytic.outward,
      });
    }
  }
  return candidates;
}

/**
 * Infers the sole or dominant analytic cylinder axis from a host body's cylindrical faces.
 * Returns `null` when the host has no usable analytic cylinders.
 */
function inferDominantCylinderAxis(
  candidates: readonly CylinderAxisCandidate[],
): [number, number, number] | null {
  const unique = dedupeCylinderAxes(candidates);
  if (unique.length === 0) return null;
  if (unique.length === 1) return unique[0].axis;

  // Group parallel axes (ignoring sign flip) and select the dominant direction
  // by preferring outward cylinders, then largest max radius, then highest count.
  const groups: { axis: [number, number, number]; hasOutward: boolean; maxRadius: number; count: number }[] = [];
  for (const c of unique) {
    const g = groups.find((grp) => Math.abs(coaxialDot3(grp.axis, c.axis)) >= 1 - 1e-4);
    if (g) {
      if (c.outward === 1) g.hasOutward = true;
      if (c.radius > g.maxRadius) g.maxRadius = c.radius;
      g.count += 1;
    } else {
      groups.push({ axis: c.axis, hasOutward: c.outward === 1, maxRadius: c.radius, count: 1 });
    }
  }
  groups.sort((a, b) => {
    if (a.hasOutward !== b.hasOutward) return a.hasOutward ? -1 : 1;
    if (Math.abs(a.maxRadius - b.maxRadius) > 1e-6) return b.maxRadius - a.maxRadius;
    return b.count - a.count;
  });
  return groups[0].axis;
}

/**
 * Measures the world-space coaxial axis of an emitted host body/assembly for `coaxial=<host>.<ref>`.
 */
export function measureEmittedCoaxialAxis(
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  sliceCtx: SliceEvaluatorContext,
  prefix: string,
  ref: string,
  preferredAxis?: 'x' | 'y' | 'z',
  measureHostAabb?: (targetPrefix: string) => CoaxialAabb3Tuple | null,
): CoaxialAxisResult {
  const childPrefix = `${prefix}.`;
  const hostRecords: BodyRecord[] = [];
  for (const [key, rec] of emittedBodies) {
    const matchesKey = key === prefix || key.startsWith(childPrefix);
    const matchesImportAlias =
      rec.importAlias !== undefined &&
      (rec.importAlias === prefix || rec.importAlias.startsWith(childPrefix));
    if (matchesKey || matchesImportAlias) {
      hostRecords.push(rec);
    }
  }
  if (hostRecords.length === 0) {
    return {
      ok: false,
      reason: 'missing_host',
      message: `target host "${prefix}" has not been placed yet`,
    };
  }

  const lower = ref.toLowerCase();
  if (lower === 'axis') {
    const box = measureHostAabb?.(prefix) ?? null;
    if (!box) {
      return {
        ok: false,
        reason: 'missing_ref',
        message: `could not evaluate bounding box centerline for "${prefix}.axis"`,
      };
    }
    const inferredAxis = preferredAxis
      ? coaxialAxisUnitVec(preferredAxis)
      : (inferDominantCylinderAxis(collectCylinderAxisCandidates(hostRecords, sliceCtx)) ?? coaxialAxisUnitVec('z'));
    return {
      ok: true,
      info: {
        origin: [
          0.5 * (box.min[0] + box.max[0]),
          0.5 * (box.min[1] + box.max[1]),
          0.5 * (box.min[2] + box.max[2]),
        ],
        axis: inferredAxis,
      },
    };
  }

  const candidates = collectCylinderAxisCandidates(hostRecords, sliceCtx);

  if (candidates.length === 0) {
    return {
      ok: false,
      reason: 'missing_ref',
      message: `cylindrical reference "${ref}" not found on "${prefix}" (host has no cylindrical faces)`,
    };
  }

  const uniqueCyls = dedupeCylinderAxes(candidates);

  // 1. Exact or normalized face name match.
  const reqNorm = ref.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*').replace(/#\d+$/, '').toLowerCase();
  const exactMatch = candidates.find((c) => c.name === ref)
    ?? candidates.find((c) => c.name.toLowerCase() === lower)
    ?? candidates.find((c) => {
      if (!c.name) return false;
      const norm = c.name.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*').replace(/#\d+$/, '').toLowerCase();
      return norm === reqNorm || norm.endsWith(`.${reqNorm}`);
    });
  if (exactMatch) {
    return { ok: true, info: { origin: exactMatch.origin, axis: exactMatch.axis } };
  }

  // 2. Indexed bore/hole reference (e.g. bore_1, bore_2).
  const idxMatch = INDEXED_BORE_RE.exec(ref);
  if (idxMatch) {
    const idx = Number.parseInt(idxMatch[2], 10);
    const inward = uniqueCyls.filter((c) => c.outward === -1);
    const pool = (inward.length > 0 ? inward : uniqueCyls).slice().sort((a, b) => {
      if (Math.abs(a.origin[0] - b.origin[0]) > 1e-3) return a.origin[0] - b.origin[0];
      if (Math.abs(a.origin[1] - b.origin[1]) > 1e-3) return a.origin[1] - b.origin[1];
      return a.origin[2] - b.origin[2];
    });
    if (idx < 1 || idx > pool.length) {
      return {
        ok: false,
        reason: 'missing_ref',
        message: `cylindrical reference "${ref}" not found on "${prefix}" (found ${pool.length} candidate bore axis/axes)`,
      };
    }
    const chosen = pool[idx - 1];
    return { ok: true, info: { origin: chosen.origin, axis: chosen.axis } };
  }

  // 3. Semantic inner bore/hole token.
  if (INNER_REF_TOKENS.has(lower)) {
    const inward = uniqueCyls.filter((c) => c.outward === -1);
    const pool = (inward.length > 0 ? inward : uniqueCyls).slice().sort((a, b) => {
      const aHole = /(?:^|\.)(?:hole|inner|bore)/i.test(a.name) ? 0 : 1;
      const bHole = /(?:^|\.)(?:hole|inner|bore)/i.test(b.name) ? 0 : 1;
      if (aHole !== bHole) return aHole - bHole;
      return a.radius - b.radius;
    });
    const chosen = pool[0];
    return { ok: true, info: { origin: chosen.origin, axis: chosen.axis } };
  }

  // 4. Semantic outer shaft/cylinder token.
  if (OUTER_REF_TOKENS.has(lower)) {
    const outward = uniqueCyls.filter((c) => c.outward === 1);
    const pool = (outward.length > 0 ? outward : uniqueCyls).slice().sort((a, b) => b.radius - a.radius);
    const chosen = pool[0];
    return { ok: true, info: { origin: chosen.origin, axis: chosen.axis } };
  }

  return {
    ok: false,
    reason: 'missing_ref',
    message: `cylindrical reference "${ref}" not found on "${prefix}"`,
  };
}

/**
 * Aligns a template's rotated AABB center onto `hostAxis` along the two perpendicular axes.
 * When `preserveAxial` is true (because `on` or `at=` was given), the axial coordinate from
 * `baseAt` is preserved; otherwise the axial coordinate also centers on `hostAxis.origin`.
 */
export function alignPoseToCoaxialAxis(
  baseAt: readonly [number, number, number],
  tpl: CoaxialAabb3Tuple,
  hostAxis: CoaxialAxisInfo,
  preserveAxial: boolean,
): [number, number, number] {
  const tplCx = 0.5 * (tpl.min[0] + tpl.max[0]);
  const tplCy = 0.5 * (tpl.min[1] + tpl.max[1]);
  const tplCz = 0.5 * (tpl.min[2] + tpl.max[2]);
  const axis = coaxialNorm3(hostAxis.axis) ?? [0, 0, 1];

  // Fast exact path for cardinal axes (X, Y, Z).
  if (Math.abs(axis[2]) > 1 - 1e-6) {
    return [
      hostAxis.origin[0] - tplCx,
      hostAxis.origin[1] - tplCy,
      preserveAxial ? baseAt[2] : hostAxis.origin[2] - tplCz,
    ];
  }
  if (Math.abs(axis[0]) > 1 - 1e-6) {
    return [
      preserveAxial ? baseAt[0] : hostAxis.origin[0] - tplCx,
      hostAxis.origin[1] - tplCy,
      hostAxis.origin[2] - tplCz,
    ];
  }
  if (Math.abs(axis[1]) > 1 - 1e-6) {
    return [
      hostAxis.origin[0] - tplCx,
      preserveAxial ? baseAt[1] : hostAxis.origin[1] - tplCy,
      hostAxis.origin[2] - tplCz,
    ];
  }

  // General non-cardinal axis projection.
  const curCenter: [number, number, number] = [baseAt[0] + tplCx, baseAt[1] + tplCy, baseAt[2] + tplCz];
  const t = preserveAxial
    ? coaxialDot3(
        [
          curCenter[0] - hostAxis.origin[0],
          curCenter[1] - hostAxis.origin[1],
          curCenter[2] - hostAxis.origin[2],
        ],
        axis,
      )
    : 0;
  return [
    hostAxis.origin[0] + t * axis[0] - tplCx,
    hostAxis.origin[1] + t * axis[1] - tplCy,
    hostAxis.origin[2] + t * axis[2] - tplCz,
  ];
}

/**
 * Resolves `place ... coaxial=<host>.<ref>` onto the host's world axis/bore centerline.
 * Returns `baseAt` unchanged when `pl.coaxial` is absent or measurement hooks are unavailable.
 */
export function resolvePlaceCoaxialAt(
  pl: PlaceStatement,
  baseAt: [number, number, number],
  plRot: readonly [number, number, number],
  placedTargets: ReadonlyMap<string, string>,
  hooks?: PlaceCoaxialResolutionHooks,
  scopePrefix?: string,
  scopeOffset?: readonly [number, number, number],
): [number, number, number] {
  if (!pl.coaxial) return baseAt;
  if (!hooks?.measureTargetCoaxialAxis || !hooks?.measureTemplateRotatedAabb) return baseAt;

  const preferredAxis = pl.on ? faceDirectionToAxis(pl.on.face) : undefined;
  const scopedKey = scopePrefix ? `${scopePrefix}.${pl.coaxial.hostRef}` : pl.coaxial.hostRef;
  const resolvedPrefix = placedTargets.get(pl.coaxial.hostRef) ?? scopedKey;
  let axisRes = hooks.measureTargetCoaxialAxis(resolvedPrefix, pl.coaxial.ref, preferredAxis);
  if (!axisRes.ok && axisRes.reason === 'missing_host' && !placedTargets.has(pl.coaxial.hostRef) && scopePrefix) {
    axisRes = hooks.measureTargetCoaxialAxis(pl.coaxial.hostRef, pl.coaxial.ref, preferredAxis);
  }
  if (!axisRes.ok) {
    throw new Error(
      `place ${pl.partName} coaxial="${pl.coaxial.hostRef}.${pl.coaxial.ref}": ${axisRes.message}`,
    );
  }

  const tplAabb = hooks.measureTemplateRotatedAabb(pl.partName, plRot, pl.mirror);
  if (!tplAabb) {
    throw new Error(
      `place ${pl.partName} coaxial="${pl.coaxial.hostRef}.${pl.coaxial.ref}": could not evaluate bounding box for "${pl.partName}"`,
    );
  }

  const ox = scopeOffset?.[0] ?? 0;
  const oy = scopeOffset?.[1] ?? 0;
  const oz = scopeOffset?.[2] ?? 0;
  const localInfo: CoaxialAxisInfo = ox !== 0 || oy !== 0 || oz !== 0
    ? {
        origin: [axisRes.info.origin[0] - ox, axisRes.info.origin[1] - oy, axisRes.info.origin[2] - oz],
        axis: axisRes.info.axis,
      }
    : axisRes.info;

  const preserveAxial = pl.on !== undefined || pl.atRaw !== undefined;
  return alignPoseToCoaxialAxis(baseAt, tplAabb, localInfo, preserveAxial);
}

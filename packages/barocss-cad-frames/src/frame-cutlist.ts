import type { Brep } from '@barocss/cad/plugin';
import type { FrameEndReport, FrameMemberReport } from './frame-section.js';
import { fmtVal } from './profile-helpers.js';
import { curveDomain, evaluateCurve } from '@barocss/cad/plugin';
import { dot } from '@barocss/cad/plugin';
import { KernelError } from '@barocss/cad/plugin';
import { massPropertiesOf, type CadPartOutput } from '@barocss/cad/plugin';

// FR4a (D127): a frame's cut list. Each member as a piece to cut — its axis length (the centroidal line between its two
// end planes, in closed form where both ends are planes; else its volume over its section's area), its long point (its
// extent along its line, from the body), each end's cut (mitre about the section's y, bevel about its x), its mass — and
// identical pieces grouped on one row. Densities are the caller's (the studio's materials are estimates, D67).

/** One end of a piece as cut: what finishes it, and for a plane its angles from square (degrees). */
export interface CutEnd {
  readonly end: 'start' | 'end';
  /** square (or a through member's run-on, cut square), mitre, butt or trim to a plane — planes; cope or trim to an envelope or a body — not. */
  readonly kind: FrameEndReport['kind'];
  readonly gap?: number;
  readonly notch?: FrameEndReport['notch'];
  readonly point: number;
  /** The plane's tilt about the section's y (a mitre box's angle) and about its x (the saw's bevel); null where the end is no plane. */
  readonly mitre: number | null; readonly bevel: number | null;
  readonly with?: number;
}
/** A member as a piece to cut (`cutPiece`). */
export interface CutPiece {
  /** The output it is. */
  readonly id: string;
  readonly curve?: FrameMemberReport['curve'];
  readonly section: string; readonly area: number;
  /** Turned over across its section's y axis (FR2). */
  readonly mirrored: boolean;
  /** Whether a reversed piece is the same piece: its section symmetric about its own x or y through its centroid (a tube, a channel); else (an angle) its ends are told apart in order. */
  readonly reversible: boolean;
  /** Its centroidal axis between its end planes (closed form), or its volume over its area where an end is no plane (`fromVolume`). */
  readonly axisLength: number; readonly fromVolume: boolean;
  /** Its extent along its line, from the body (vertices, and curved edges at 64 points each). */
  readonly longPoint: number;
  readonly volume: number;
  readonly ends: readonly [CutEnd, CutEnd];
  /** Its own material and density (g/cm³), where the caller gives one (a body's material): grouped by it, its mass by it. */
  readonly material?: string; readonly density?: number;
}
/** One row of a cut list: identical pieces. */
export interface CutRow {
  readonly item: number; readonly section: string; readonly mirrored: boolean; readonly quantity: number; readonly pieces: readonly string[];
  readonly material?: string;
  readonly axisLength: number; readonly fromVolume: boolean; readonly longPoint: number; readonly ends: readonly [CutEnd, CutEnd];
  /** A piece's mass: ρ·A·L (closed form) where both ends are planes, else ρ·V (the body's volume); and the row's. */
  /** Each piece's mass and the row's (g, R7.3b). */
  readonly mass: number; readonly totalMass: number;
}
export interface CutList {
  readonly rows: readonly CutRow[];
  readonly totals: { readonly quantity: number; readonly axisLength: number; readonly mass: number };
  readonly density: number; readonly material?: string;
}

/** A cut list refused: its message starts with `[CODE]`. */
export class CutListError extends KernelError {
  constructor(detail: string) { super(detail.slice(0, 1024), { code: /^\[([A-Z][A-Z0-9_]+)\]/.exec(detail)?.[1] ?? 'CUT_LIST' }); this.name = 'CutListError'; }
}

type V3 = readonly [number, number, number];
const PLANE_KINDS = new Set(['square', 'through', 'mitre', 'butt']);

/** An end's angles from square: its plane's normal against the section's x, y and the line u. */
function endCut(e: FrameEndReport, m: FrameMemberReport): CutEnd {
  const base = { end: e.end, kind: e.kind, point: e.point, ...(e.gap !== undefined ? { gap: e.gap } : {}), ...(e.notch ? { notch: e.notch } : {}), ...(e.with !== undefined ? { with: e.with } : {}) };
  if (!e.plane) return { ...base, mitre: e.kind === 'square' || e.kind === 'through' ? 0 : null, bevel: e.kind === 'square' || e.kind === 'through' ? 0 : null };
  const axis = m.curve ? (e.end === 'start' ? m.curve.startTangent : m.curve.endTangent) : m.axis;
  let x = m.xAxis, y = m.yAxis;
  if (m.curve && e.end === 'end') {
    const n = m.curve.axis, a = Math.acos(Math.max(-1, Math.min(1, dot(m.curve.startTangent, m.curve.endTangent)))), sign = dot(n, [m.curve.startTangent[1] * m.curve.endTangent[2] - m.curve.startTangent[2] * m.curve.endTangent[1], m.curve.startTangent[2] * m.curve.endTangent[0] - m.curve.startTangent[0] * m.curve.endTangent[2], m.curve.startTangent[0] * m.curve.endTangent[1] - m.curve.startTangent[1] * m.curve.endTangent[0]]) < 0 ? -1 : 1;
    const rotate = (v: V3): V3 => { const c = [n[1] * v[2] - n[2] * v[1], n[2] * v[0] - n[0] * v[2], n[0] * v[1] - n[1] * v[0]]; return [0, 1, 2].map(i => v[i] * Math.cos(a) + sign * c[i] * Math.sin(a) + n[i] * dot(n, v) * (1 - Math.cos(a))) as unknown as V3; };
    x = rotate(x); y = rotate(y);
  }
  // Orient plane normal outward from the member end (start: -axis, end: +axis) so miter/bevel carry exact sign.
  const outAxis: V3 = e.end === 'start' ? [-axis[0], -axis[1], -axis[2]] : axis;
  const rawNu = dot(e.plane.normal, outAxis);
  const orient = rawNu < 0 ? -1 : 1;
  const n: V3 = [e.plane.normal[0] * orient, e.plane.normal[1] * orient, e.plane.normal[2] * orient];
  const nu = Math.abs(rawNu);
  const rawMitre = Math.atan2(dot(n, x), nu) * 180 / Math.PI;
  const rawBevel = Math.atan2(dot(n, y), nu) * 180 / Math.PI;
  const mitre = Math.abs(rawMitre) <= 1e-12 ? 0 : rawMitre;
  const bevel = Math.abs(rawBevel) <= 1e-12 ? 0 : rawBevel;
  return { ...base, mitre, bevel };
}
/** Where an end lies along the centroidal line (mm past its start), or null where it is no plane. */
function endAt(e: FrameEndReport | undefined, m: FrameMemberReport, which: 0 | 1): number | null {
  const c0 = m.centroidLine.start, u = m.axis;
  if (!e || e.kind === 'square') return which ? m.length : 0;
  if (e.kind === 'through') return which ? m.length + (e.extended ?? 0) : -(e.extended ?? 0);
  if (!e.plane) return null;
  // The line c0 + s·u meets the plane n·(x − o) = 0.
  const n = e.plane.normal, o = e.plane.origin, nu = dot(n, u);
  if (!Number.isFinite(nu) || Math.abs(nu) <= 1e-12) return null;
  return (dot(n, [o[0] - c0[0], o[1] - c0[1], o[2] - c0[2]])) / nu;
}
/** A body's extent along a direction: its vertices, and its curved edges at 64 points each. */
function extentAlong(brep: Brep, u: V3): number {
  let lo = Infinity, hi = -Infinity;
  for (const v of brep.vertices) { const s = dot(v.point, u); lo = Math.min(lo, s); hi = Math.max(hi, s); }
  for (const e of brep.edges) {
    if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) continue;
    const [a, b] = curveDomain(e.curve);
    for (let k = 1; k < 64; k++) { const s = dot(evaluateCurve(e.curve, a + (b - a) * k / 64), u); lo = Math.min(lo, s); hi = Math.max(hi, s); }
  }
  return hi - lo;
}

function isFiniteVec3(v: unknown): v is V3 {
  return (
    Array.isArray(v)
    && v.length >= 3
    && Number.isFinite(v[0])
    && Number.isFinite(v[1])
    && Number.isFinite(v[2])
  );
}

function assertValidCutEnd(end: unknown, caller: string): asserts end is CutEnd {
  if (!end || typeof end !== 'object' || Array.isArray(end)) {
    throw new CutListError(`[INVALID_INPUT] ${caller} end entry must be an object`);
  }
  const e = end as Partial<CutEnd>;
  if ((e.end !== 'start' && e.end !== 'end') || typeof e.kind !== 'string') {
    throw new CutListError(`[INVALID_INPUT] ${caller} end entry must carry valid end ('start'|'end') and kind`);
  }
  if ((e.mitre !== null && !Number.isFinite(e.mitre)) || (e.bevel !== null && !Number.isFinite(e.bevel))) {
    throw new CutListError(`[INVALID_INPUT] ${caller} end mitre/bevel angles must be finite numbers or null`);
  }
}

function assertValidMemberEndReport(end: unknown, idx: number): asserts end is FrameEndReport {
  if (!end || typeof end !== 'object' || Array.isArray(end)) {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}] must be an object`);
  }
  const e = end as Partial<FrameEndReport>;
  if ((e.end !== 'start' && e.end !== 'end') || typeof e.kind !== 'string') {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}] must have end ('start'|'end') and string kind`);
  }
  if (!Number.isFinite(e.point)) {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}].point must be a finite number`);
  }
  if (e.extended !== undefined && !Number.isFinite(e.extended)) {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}].extended must be a finite number`);
  }
  if (e.gap !== undefined && !Number.isFinite(e.gap)) {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}].gap must be a finite number`);
  }
  if (e.angle !== undefined && !Number.isFinite(e.angle)) {
    throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}].angle must be a finite number`);
  }
  if (e.plane !== undefined) {
    if (
      !e.plane
      || typeof e.plane !== 'object'
      || Array.isArray(e.plane)
      || !isFiniteVec3(e.plane.origin)
      || !isFiniteVec3(e.plane.normal)
      || Math.hypot(e.plane.normal[0], e.plane.normal[1], e.plane.normal[2]) <= 1e-12
    ) {
      throw new CutListError(`[INVALID_INPUT] cutPiece member.ends[${idx}].plane requires finite 3D origin and non-zero normal`);
    }
  }
}

function assertValidCutList(list: unknown, caller: string): asserts list is CutList {
  if (!list || typeof list !== 'object' || Array.isArray(list)) {
    throw new CutListError(`[INVALID_INPUT] ${caller} requires a CutList object`);
  }
  const l = list as Partial<CutList>;
  if (
    !Array.isArray(l.rows)
    || !l.totals
    || typeof l.totals !== 'object'
    || Array.isArray(l.totals)
    || !(typeof l.density === 'number' && Number.isFinite(l.density) && l.density > 0)
    || !Number.isFinite(l.totals.quantity)
    || !Number.isFinite(l.totals.axisLength)
    || !Number.isFinite(l.totals.mass)
  ) {
    throw new CutListError(`[INVALID_INPUT] ${caller} requires a valid CutList with rows, positive finite density, and finite totals`);
  }
  for (let i = 0; i < l.rows.length; i++) {
    const r = l.rows[i] as Partial<CutRow> | null | undefined;
    if (
      !r
      || typeof r !== 'object'
      || Array.isArray(r)
      || !Number.isFinite(r.item)
      || typeof r.section !== 'string'
      || !Array.isArray(r.pieces)
      || !Array.isArray(r.ends)
      || r.ends.length < 2
      || !Number.isFinite(r.axisLength)
      || !Number.isFinite(r.longPoint)
      || !Number.isFinite(r.mass)
      || !Number.isFinite(r.totalMass)
      || !Number.isFinite(r.quantity)
    ) {
      throw new CutListError(`[INVALID_INPUT] ${caller} row[${i}] is not a valid CutRow`);
    }
    assertValidCutEnd(r.ends[0], caller);
    assertValidCutEnd(r.ends[1], caller);
  }
}

/** A frame member's output as a piece to cut; refused `[NOT_A_MEMBER]` for a body that is no member. */
export function cutPiece(output: CadPartOutput & { readonly member?: FrameMemberReport }, options?: { readonly volume?: number }): CutPiece {
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    throw new CutListError('[INVALID_INPUT] cutPiece requires a CadPartOutput object');
  }
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) {
    throw new CutListError('[INVALID_INPUT] cutPiece options must be an object');
  }
  if (options?.volume !== undefined && (typeof options.volume !== 'number' || !Number.isFinite(options.volume) || options.volume < 0)) {
    throw new CutListError('[INVALID_INPUT] cutPiece options.volume must be a finite non-negative number');
  }
  const m = output.member;
  if (!m) throw new CutListError(`[NOT_A_MEMBER] ${fmtVal(output.id ?? '<unnamed>')} is not a frame member`);
  if (typeof m !== 'object' || Array.isArray(m)) {
    throw new CutListError('[INVALID_INPUT] cutPiece output.member must be a FrameMemberReport object');
  }
  if (typeof output.id !== 'string' || typeof m.section !== 'string' || !Number.isFinite(m.area) || !(m.area > 0)) {
    throw new CutListError('[INVALID_INPUT] cutPiece requires string id, member.section, and positive finite member.area');
  }
  if (!isFiniteVec3(m.axis) || !isFiniteVec3(m.xAxis) || !isFiniteVec3(m.yAxis) || !m.centroidLine || typeof m.centroidLine !== 'object' || !isFiniteVec3(m.centroidLine.start)) {
    throw new CutListError('[INVALID_INPUT] cutPiece member requires finite axis, xAxis, yAxis, and centroidLine.start');
  }
  if (m.curve !== undefined) {
    if (
      !m.curve
      || typeof m.curve !== 'object'
      || Array.isArray(m.curve)
      || !(typeof m.curve.developedLength === 'number' && Number.isFinite(m.curve.developedLength) && m.curve.developedLength > 0)
      || !isFiniteVec3(m.curve.axis)
      || !isFiniteVec3(m.curve.startTangent)
      || !isFiniteVec3(m.curve.endTangent)
    ) {
      throw new CutListError('[INVALID_INPUT] cutPiece member.curve requires positive finite developedLength and finite axis/tangents');
    }
  } else if (!(typeof m.length === 'number' && Number.isFinite(m.length) && m.length > 0)) {
    throw new CutListError('[INVALID_INPUT] cutPiece straight member requires positive finite member.length');
  }
  if (m.ends !== undefined) {
    if (!Array.isArray(m.ends)) {
      throw new CutListError('[INVALID_INPUT] cutPiece member.ends must be an array when provided');
    }
    for (let i = 0; i < m.ends.length; i++) {
      assertValidMemberEndReport(m.ends[i], i);
    }
  }
  if (m.frame !== undefined) {
    if (
      !m.frame
      || typeof m.frame !== 'object'
      || Array.isArray(m.frame)
      || (m.frame.from !== undefined && !Number.isFinite(m.frame.from))
      || (m.frame.to !== undefined && !Number.isFinite(m.frame.to))
    ) {
      throw new CutListError('[INVALID_INPUT] cutPiece member.frame endpoints must be finite numbers');
    }
  }
  const needsBrep = options?.volume === undefined || !m.curve;
  if (needsBrep && (!output.brep || typeof output.brep !== 'object' || !Array.isArray(output.brep.vertices) || !Array.isArray(output.brep.edges) || !Array.isArray(output.brep.faces))) {
    throw new CutListError('[INVALID_INPUT] cutPiece requires a valid output.brep');
  }
  // (The volume when the caller has it already: the body's own mass, worked out once.)
  const ends = m.ends ?? [], start = ends.find(e => e.end === 'start'), end = ends.find(e => e.end === 'end'), volume = options?.volume ?? massPropertiesOf(output).volume;
  const s0 = endAt(start, m, 0), s1 = endAt(end, m, 1), planar = s0 !== null && s1 !== null && ends.every(e => PLANE_KINDS.has(e.kind) || (e.kind === 'trim' && !!e.plane));
  const square = (which: 'start' | 'end', point: number): FrameEndReport => ({ end: which, kind: 'square', point });
  return {
    id: output.id, ...(m.curve ? { curve: m.curve } : {}), section: m.section, area: m.area, mirrored: !!m.mirrored, reversible: m.reversible ?? false,
    axisLength: m.curve?.developedLength ?? (planar ? s1! - s0! : volume / m.area), fromVolume: m.curve ? ends.some(e => (e.angle ?? 0) !== 0 || e.kind === 'trim' || e.kind === 'cope') : !planar, longPoint: m.curve?.developedLength ?? extentAlong(output.brep, m.axis), volume: volume,
    ends: [endCut(start ?? square('start', m.frame?.from ?? 0), m), endCut(end ?? square('end', m.frame?.to ?? 0), m)],
  };
}

const cleanZero = (x: number) => Math.abs(x) < 1e-12 ? 0 : x;
const r6 = (x: number | null) => x === null ? 'n' : (Math.round(cleanZero(x) * 1e6) / 1e6).toFixed(6);
const flipAngle = (x: number | null, s: 1 | -1) => x === null ? null : cleanZero(x * s);
/** An end as a cut, for telling pieces apart: a through end is cut square. */
const endKeyWith = (e: CutEnd, sx: 1 | -1, sy: 1 | -1) =>
  `${e.kind === 'through' ? 'square' : e.kind}:${r6(flipAngle(e.mitre, sx))}:${r6(flipAngle(e.bevel, sy))}${e.gap ? `:gap${r6(e.gap)}` : ''}${e.notch ? `:${JSON.stringify(e.notch)}` : ''}`;
/**
 * Canonicalizes a `(start, end)` cut pair under proper 3D rigid rotations (D2 symmetry group)
 * when `reversible` is true, and keeps signed `(mitre, bevel)` in exact `(start, end)` order
 * when `reversible` is false so chiral asymmetric profiles never merge.
 */
const endPairKey = (ends: readonly [CutEnd, CutEnd], reversible: boolean): string => {
  const [e0, e1] = ends;
  if (!reversible) {
    return `${endKeyWith(e0, 1, 1)}|${endKeyWith(e1, 1, 1)}`;
  }
  const candidates = [
    `${endKeyWith(e0, 1, 1)}|${endKeyWith(e1, 1, 1)}`,
    `${endKeyWith(e0, -1, -1)}|${endKeyWith(e1, -1, -1)}`,
    `${endKeyWith(e1, 1, -1)}|${endKeyWith(e0, 1, -1)}`,
    `${endKeyWith(e1, -1, 1)}|${endKeyWith(e0, -1, 1)}`,
  ];
  candidates.sort();
  return candidates[0];
};
/**
 * The cut list of pieces (FR4a, D127): identical pieces on one row — the same section (mirrored apart), axis length and
 * long point to 1e-6 mm, and end cuts (kind, signed mitre and bevel to 1e-6°; canonicalized under rigid bar symmetries
 * where the piece is reversible, in exact signed order where it is not); a piece with an end that is no plane also by
 * its volume (to 1e-3 mm³). In first-seen order; pieces of different materials apart. Mass (g) by each piece's density,
 * else `density` (g/cm³), the caller's.
 */
export function cutList(pieces: readonly CutPiece[], options: { readonly density: number; readonly material?: string }): CutList {
  if (!Array.isArray(pieces)) {
    throw new CutListError('[INVALID_INPUT] cutList pieces must be an array of CutPiece objects');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new CutListError('[INVALID_INPUT] cutList options must be an object with positive finite density');
  }
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i] as Partial<CutPiece> | null | undefined;
    if (
      !p
      || typeof p !== 'object'
      || Array.isArray(p)
      || typeof p.id !== 'string'
      || typeof p.section !== 'string'
      || !Number.isFinite(p.area)
      || !Number.isFinite(p.axisLength)
      || !Number.isFinite(p.longPoint)
      || !Number.isFinite(p.volume)
      || !Array.isArray(p.ends)
      || p.ends.length < 2
    ) {
      throw new CutListError(`[INVALID_INPUT] cutList pieces[${i}] must be a valid CutPiece object`);
    }
    assertValidCutEnd(p.ends[0], 'cutList');
    assertValidCutEnd(p.ends[1], 'cutList');
  }
  const rhoOf = (p: CutPiece) => p.density ?? options.density;
  for (const r of [options.density, ...pieces.map(rhoOf)]) {
    if (typeof r !== 'number' || !Number.isFinite(r) || !(r > 0)) {
      throw new CutListError(`[DENSITY] a density above 0 g/cm³ is needed (${fmtVal(r)})`);
    }
  }
  const rows: { key: string; row: { item: number; section: string; mirrored: boolean; material?: string; pieces: string[]; axisLength: number; fromVolume: boolean; longPoint: number; ends: readonly [CutEnd, CutEnd]; mass: number } }[] = [];
  for (const p of pieces) {
    const pair = endPairKey(p.ends, p.reversible), rho = rhoOf(p), material = p.material ?? options.material;
    const curveKey = p.curve ? [p.curve.kind, r6(p.curve.radius), r6(p.curve.angle), ...p.curve.straightLengths.map(r6)].join(':') : '';
    const key = [curveKey, p.section, p.mirrored, material ?? '', rho, r6(p.axisLength), r6(p.longPoint), pair, p.fromVolume ? (Math.round(p.volume * 1e3) / 1e3).toFixed(3) : ''].join('#');
    const hit = rows.find(r => r.key === key);
    if (hit) { hit.row.pieces.push(p.id); continue; }
    const mass = rho * (p.fromVolume ? p.volume : p.area * p.axisLength) * 1e-3;
    rows.push({ key, row: { item: rows.length + 1, section: p.section, mirrored: p.mirrored, ...(material ? { material } : {}), pieces: [p.id], axisLength: p.axisLength, fromVolume: p.fromVolume, longPoint: p.longPoint, ends: p.ends, mass } });
  }
  const out = rows.map(({ row }) => ({ ...row, quantity: row.pieces.length, totalMass: row.mass * row.pieces.length }));
  return {
    rows: out, density: options.density, ...(options.material ? { material: options.material } : {}),
    totals: { quantity: out.reduce((n, r) => n + r.quantity, 0), axisLength: out.reduce((n, r) => n + r.axisLength * r.quantity, 0), mass: out.reduce((n, r) => n + r.totalMass, 0) },
  };
}

/** A cut list as CSV (RFC 4180 quoting; lengths in mm to 1e-3, angles to 1e-3°, mass shown in kg to 1e-6, a person's unit for a cut list). */
export function cutListCsv(list: CutList): string {
  assertValidCutList(list, 'cutListCsv');
  const q = (s: string) => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  const n = (x: number | null, d: number) => x === null ? '' : String(Math.round(x * 10 ** d) / 10 ** d);
  const originalCut = (e: CutEnd) => e.kind === 'square' || e.kind === 'through' ? 'square' : e.mitre === null ? e.kind : `${e.kind} ${n(e.mitre, 3)}°${e.bevel ? ` / bevel ${n(e.bevel, 3)}°` : ''}`;
  const cut = (e: CutEnd) => originalCut(e) + (e.gap ? ` / gap ${n(e.gap, 3)} mm` : '') + (e.notch ? e.notch.kind === 'holesaw' ? ` / holesaw diameter ${n(e.notch.diameter, 3)} mm offset ${n(e.notch.offset, 3)} mm` : ` / v depth ${n(e.notch.depth, 3)} mm angle ${n(e.notch.angle, 3)}°` : '');
  const lines = ['item,quantity,section,material,axis length (mm),long point (mm),start cut,end cut,mass each (kg),mass (kg),pieces'];
  for (const r of list.rows) lines.push([String(r.item), String(r.quantity), q(r.section + (r.mirrored ? ' (mirrored)' : '')), q(r.material ?? list.material ?? ''), n(r.axisLength, 3) + (r.fromVolume ? ' (by volume)' : ''), n(r.longPoint, 3), q(cut(r.ends[0])), q(cut(r.ends[1])), n(r.mass / 1000, 6), n(r.totalMass / 1000, 6), q(r.pieces.join(' '))].join(','));
  lines.push(['total', String(list.totals.quantity), '', '', n(list.totals.axisLength, 3), '', '', '', '', n(list.totals.mass / 1000, 6), ''].join(','));
  return lines.join('\n') + '\n';
}

export interface CutListMemberEntry {
  readonly memberId: string;
  readonly item: number;
  readonly profileCode: string;
  readonly mirrored: boolean;
  readonly material: string;
  readonly cutLengthMm: number;
  readonly longPointMm: number;
  readonly fromVolume: boolean;
  readonly startCutKind: CutEnd['kind'];
  readonly startMiterDeg: number | null;
  readonly startBevelDeg: number | null;
  readonly endCutKind: CutEnd['kind'];
  readonly endMiterDeg: number | null;
  readonly endBevelDeg: number | null;
  readonly massKg: number;
}

export interface CutListBomEntry {
  readonly item: number;
  readonly profileCode: string;
  readonly mirrored: boolean;
  readonly quantity: number;
  readonly memberIds: readonly string[];
  readonly material: string;
  readonly cutLengthMm: number;
  readonly longPointMm: number;
  readonly startCutKind: CutEnd['kind'];
  readonly startMiterDeg: number | null;
  readonly startBevelDeg: number | null;
  readonly endCutKind: CutEnd['kind'];
  readonly endMiterDeg: number | null;
  readonly endBevelDeg: number | null;
  readonly unitMassKg: number;
  readonly totalMassKg: number;
}

export interface CutListJsonReport {
  readonly format: 'barocss-frame-cutlist';
  readonly version: 1;
  readonly densityGcm3: number;
  readonly material: string;
  readonly members: readonly CutListMemberEntry[];
  readonly bom: readonly CutListBomEntry[];
  readonly totals: {
    readonly uniqueProfiles: number;
    readonly totalMembers: number;
    readonly totalCutLengthMm: number;
    readonly totalMassKg: number;
  };
}

export interface CutListExportOptions {
  /** Emit one row per individual member (`'per-member'`, default) or one grouped BOM row per unique cut (`'grouped'`). */
  readonly mode?: 'per-member' | 'grouped';
  /** Include pretty indentation in JSON output (default: `2`). */
  readonly indent?: number;
}

const roundDec = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const roundNullableDec = (value: number | null, decimals: number): number | null =>
  value === null ? null : roundDec(value, decimals);

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Converts a `CutList` into a deterministic, machine-readable cut-list & BOM report
 * containing per-member cut rows, grouped BOM rows, miter/bevel angles, and mass totals (kg).
 */
export function cutListToReport(list: CutList): CutListJsonReport {
  assertValidCutList(list, 'cutListToReport');
  const members: CutListMemberEntry[] = [];
  const bom: CutListBomEntry[] = [];
  const uniqueProfiles = new Set<string>();

  for (const row of list.rows) {
    uniqueProfiles.add(row.section);
    const material = row.material ?? list.material ?? '';
    const cutLengthMm = roundDec(row.axisLength, 3);
    const longPointMm = roundDec(row.longPoint, 3);
    const startEnd = row.ends[0];
    const finishEnd = row.ends[1];
    const startMiterDeg = roundNullableDec(startEnd.mitre, 3);
    const startBevelDeg = roundNullableDec(startEnd.bevel, 3);
    const endMiterDeg = roundNullableDec(finishEnd.mitre, 3);
    const endBevelDeg = roundNullableDec(finishEnd.bevel, 3);
    const unitMassKg = roundDec(row.mass / 1000, 6);
    const totalMassKg = roundDec(row.totalMass / 1000, 6);

    bom.push({
      item: row.item,
      profileCode: row.section,
      mirrored: row.mirrored,
      quantity: row.quantity,
      memberIds: [...row.pieces],
      material,
      cutLengthMm,
      longPointMm,
      startCutKind: startEnd.kind,
      startMiterDeg,
      startBevelDeg,
      endCutKind: finishEnd.kind,
      endMiterDeg,
      endBevelDeg,
      unitMassKg,
      totalMassKg,
    });

    for (const memberId of row.pieces) {
      members.push({
        memberId,
        item: row.item,
        profileCode: row.section,
        mirrored: row.mirrored,
        material,
        cutLengthMm,
        longPointMm,
        fromVolume: row.fromVolume,
        startCutKind: startEnd.kind,
        startMiterDeg,
        startBevelDeg,
        endCutKind: finishEnd.kind,
        endMiterDeg,
        endBevelDeg,
        massKg: unitMassKg,
      });
    }
  }

  return {
    format: 'barocss-frame-cutlist',
    version: 1,
    densityGcm3: roundDec(list.density, 6),
    material: list.material ?? '',
    members,
    bom,
    totals: {
      uniqueProfiles: uniqueProfiles.size,
      totalMembers: list.totals.quantity,
      totalCutLengthMm: roundDec(list.totals.axisLength, 3),
      totalMassKg: roundDec(list.totals.mass / 1000, 6),
    },
  };
}

/**
 * Exports a deterministic structured Cut-List JSON string (with per-member rows, grouped BOM, and totals).
 */
export function exportCutListJson(list: CutList, options: CutListExportOptions = {}): string {
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) {
    throw new CutListError('[INVALID_INPUT] exportCutListJson options must be an object');
  }
  const indent = options.indent ?? 2;
  return `${JSON.stringify(cutListToReport(list), null, indent)}\n`;
}

/**
 * Exports a deterministic RFC-4180 Cut-List CSV with explicit columns for member ID, profile code,
 * cut length (mm), long point (mm), miter & bevel start/end angles (deg), mass (kg), and BOM totals.
 */
export function exportCutListCsv(list: CutList, options: CutListExportOptions = {}): string {
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) {
    throw new CutListError('[INVALID_INPUT] exportCutListCsv options must be an object');
  }
  const mode = options.mode ?? 'per-member';
  const report = cutListToReport(list);
  const numStr = (v: number | null) => (v === null ? '' : String(v));
  const lines: string[] = [
    'item,member_id,profile_code,quantity,material,cut_length_mm,long_point_mm,start_cut,start_miter_deg,start_bevel_deg,end_cut,end_miter_deg,end_bevel_deg,unit_mass_kg,total_mass_kg',
  ];

  if (mode === 'grouped') {
    for (const row of report.bom) {
      lines.push(
        [
          String(row.item),
          csvCell(row.memberIds.join(';')),
          csvCell(row.profileCode),
          String(row.quantity),
          csvCell(row.material),
          String(row.cutLengthMm),
          String(row.longPointMm),
          row.startCutKind,
          numStr(row.startMiterDeg),
          numStr(row.startBevelDeg),
          row.endCutKind,
          numStr(row.endMiterDeg),
          numStr(row.endBevelDeg),
          String(row.unitMassKg),
          String(row.totalMassKg),
        ].join(','),
      );
    }
  } else {
    for (const m of report.members) {
      lines.push(
        [
          String(m.item),
          csvCell(m.memberId),
          csvCell(m.profileCode),
          '1',
          csvCell(m.material),
          String(m.cutLengthMm),
          String(m.longPointMm),
          m.startCutKind,
          numStr(m.startMiterDeg),
          numStr(m.startBevelDeg),
          m.endCutKind,
          numStr(m.endMiterDeg),
          numStr(m.endBevelDeg),
          String(m.massKg),
          String(m.massKg),
        ].join(','),
      );
    }
  }

  lines.push(
    [
      'TOTAL',
      '',
      csvCell(`${report.totals.uniqueProfiles} profile(s)`),
      String(report.totals.totalMembers),
      csvCell(report.material),
      String(report.totals.totalCutLengthMm),
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      String(report.totals.totalMassKg),
    ].join(','),
  );

  return `${lines.join('\n')}\n`;
}

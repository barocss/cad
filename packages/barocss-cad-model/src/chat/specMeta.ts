// Pure requirement metadata, formatting, hashing, and schema-validation helpers split out of `chat/spec.ts`
// so UI and planning callers do not pull physics stability, printability, drawing issues, or B-Rep evaluation.
import type { StudioDoc } from '../doc/types';
import { isStabilityCheck, type Predicate, type RequirementCheck } from '../engine/schema/spec';
import { MM_PER_INCH } from '../util/units';

const hashes = new WeakMap<object, { parameters: unknown; bodies: unknown; hash: string }>();

/** A short hash of the model (its features, parameters and looks): a report says which model it is about. */
export function modelHash(doc: StudioDoc): string {
  // (Kept by the objects it reads — an edit makes new nodes; a selection, a view or a proposal keeps them — so the
  // checks, the proposals' staleness and the history share one walk of the document per edit, PERF3 A6.)
  const have = hashes.get(doc.nodes);
  if (have && have.parameters === doc.parameters && have.bodies === doc.bodies) return have.hash;
  const s = JSON.stringify([doc.nodes, doc.parameters, doc.bodies]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const hash = h.toString(16).padStart(8, '0');
  hashes.set(doc.nodes, { parameters: doc.parameters, bodies: doc.bodies, hash });
  return hash;
}

export const checkNameOf = (p: RequirementCheck): string => isStabilityCheck(p) ? 'stability' : p.query.fn;

export const expectedOf = (p: RequirementCheck) => {
  if (isStabilityCheck(p)) {
    const min = p.minMarginMm ?? 0;
    return `stable (margin >= ${min} mm)`;
  }
  return (p.op === '==' ? `${p.value} ± ${p.tol ?? 0}` : p.op === 'between' ? `${p.min} … ${p.max}` : `${p.op} ${p.value}${p.tol ? ` (± ${p.tol})` : ''}`) + (p.unit ? ` ${p.unit}` : '');
};

export const PREDICATE_EPSILON = 1e-9;

/** Whether `x` meets the predicate, and by how much it misses (signed: positive over). */
export function meets(x: number, p: Predicate): { ok: boolean; delta: number } {
  const t = (p.tol ?? 0) + PREDICATE_EPSILON * Math.max(1, Math.abs(p.value ?? 0));
  switch (p.op) {
    case '==': return { ok: Math.abs(x - p.value!) <= t, delta: x - p.value! };
    case '<=': return { ok: x <= p.value! + t, delta: Math.max(0, x - p.value!) };
    case '>=': return { ok: x >= p.value! - t, delta: Math.min(0, x - p.value!) };
    case 'between': return { ok: x >= p.min! - PREDICATE_EPSILON && x <= p.max! + PREDICATE_EPSILON, delta: x < p.min! ? x - p.min! : x > p.max! ? x - p.max! : 0 };
  }
}

/** Convert an exact, explicitly authored hole diameter and its tolerance for the native millimetre model. */
export function holeDiameterRequirementMm(p: Predicate): { diameterMm: number; toleranceMm: number } | undefined {
  if (p.query.fn !== 'hole_diameter' || p.op !== '==' || (p.unit !== 'mm' && p.unit !== 'in')
    || typeof p.value !== 'number' || !Number.isFinite(p.value) || p.value <= 0) return;
  const tolerance = p.tol === undefined ? 0 : p.tol;
  if (!Number.isFinite(tolerance) || tolerance < 0) return;
  const factor = p.unit === 'in' ? MM_PER_INCH : 1;
  const diameterMm = p.value * factor, toleranceMm = tolerance * factor;
  if (!Number.isFinite(diameterMm + toleranceMm)) return;
  return { diameterMm, toleranceMm };
}

/** Compare the raw native diameter and express the signed delta in the authored unit. */
export function meetsHoleDiameterMm(diameterMm: number, p: Predicate): ReturnType<typeof meets> | undefined {
  const bound = holeDiameterRequirementMm(p);
  if (!bound || !Number.isFinite(diameterMm) || diameterMm <= 0) return;
  const { ok, delta } = meets(diameterMm, { ...p, value: bound.diameterMm, tol: bound.toleranceMm });
  return { ok, delta: p.unit === 'in' ? delta / MM_PER_INCH : delta };
}

const FNS = ['bbox', 'volume', 'mass', 'count_solids', 'count_faces_of_kind', 'distance_between', 'radius', 'hole_diameter', 'radial_wall', 'planar_wall', 'min_wall', 'draft_min', 'clearance', 'gear_center_distance', 'gear_backlash', 'gear_contact_ratio', 'gear_clearance', 'library_check', 'hole_alignment', 'overhang_area', 'print_rule', 'subd_deviation', 'keepout', 'datum_distance', 'stability', 'fea_safety_factor', 'dfm_score', 'unit_cost', 'max_temp', 'strain_energy'];

function isThickenWallFn(fn: unknown): boolean {
  return fn === 'radial_wall' || fn === 'planar_wall';
}

export function thickenWallPredicateProblem(p: { op?: unknown; unit?: unknown; value?: unknown; min?: unknown; max?: unknown; tol?: unknown }, q: { fn?: unknown; a?: unknown; b?: unknown }) {
  const fn = String(q.fn);
  if (typeof q.a !== 'string' || !q.a.trim() || typeof q.b !== 'string' || !q.b.trim() || q.a === q.b)
    return `${fn} takes two distinct exact native face names a and b`;
  if (p.unit !== undefined && p.unit !== 'mm') return `${fn} uses mm`;
  const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (p.op === 'between') {
    if (!finite(p.min) || !finite(p.max) || p.min > p.max || p.tol !== undefined) return `${fn} between needs ordered finite limits and no tolerance`;
  } else if (!['==', '<=', '>='].includes(String(p.op)) || !finite(p.value) || (p.tol !== undefined && (!finite(p.tol) || p.tol < 0))) {
    return `${fn} needs a finite limit and a nonnegative finite tolerance, if supplied`;
  }
}

/** Why a requirement cannot be kept (malformed), or null. */
export function checkRequirement(r: unknown): string | null {
  if (typeof r !== 'object' || r === null) return 'a requirement is an object';
  const q = r as Record<string, unknown>, c = q.check as Record<string, unknown> | undefined, f = c?.query as Record<string, unknown> | undefined;
  if (typeof q.id !== 'string' || !q.id) return 'a requirement needs an id';
  if (typeof q.source !== 'string') return `${q.id}: quote its source text ("source")`;
  if (typeof q.hard !== 'boolean') return `${q.id}: say whether it is hard (true) or soft (false)`;
  if (c && c.kind === 'stability') {
    for (const k of Object.keys(c)) if (!['kind', 'minMarginMm', 'datumZ', 'includeInstances'].includes(k)) return `${q.id}: stability check does not take "${k}"`;
    if (c.minMarginMm !== undefined && (typeof c.minMarginMm !== 'number' || !Number.isFinite(c.minMarginMm))) return `${q.id}: minMarginMm is a number`;
    if (c.datumZ !== undefined && (typeof c.datumZ !== 'number' || !Number.isFinite(c.datumZ))) return `${q.id}: datumZ is a number`;
    if (c.includeInstances !== undefined && typeof c.includeInstances !== 'boolean') return `${q.id}: includeInstances is a boolean`;
    if (q.invariant === true && (typeof q.invariant_reason !== 'string' || !q.invariant_reason)) return `${q.id}: an invariant requirement says why (invariant_reason)`;
    return null;
  }
  if (!c || !['==', '<=', '>=', 'between'].includes(String(c.op))) return `${q.id}: a check is {op: "==" | "<=" | ">=" | "between", query, value | min, max, tol?, unit?} or {kind: "stability", minMarginMm?, datumZ?}`;
  if (!f || !FNS.includes(String(f.fn))) return `${q.id}: query.fn is one of ${FNS.join(', ')}`;
  for (const k of ['value', 'tol', 'min', 'max']) if (c[k] !== undefined && (typeof c[k] !== 'number' || !Number.isFinite(c[k]))) return `${q.id}: ${k} is a number`;
  if (c.op === 'between' ? c.min === undefined || c.max === undefined : c.value === undefined) return `${q.id}: ${c.op === 'between' ? 'between takes min and max' : `${c.op} takes a value`}`;
  if (f.fn === 'bbox' && !['x', 'y', 'z'].includes(String(f.axis))) return `${q.id}: bbox takes an axis (x, y or z)`;
  if (f.fn === 'count_faces_of_kind' && !['plane', 'curved'].includes(String(f.kind))) return `${q.id}: count_faces_of_kind takes kind plane or curved`;
  if (f.fn === 'distance_between' && (f.a === undefined || f.b === undefined)) return `${q.id}: distance_between takes a and b (faces or edges)`;
  if ((f.fn === 'radius' || f.fn === 'hole_diameter') && f.face === undefined) return `${q.id}: ${f.fn} takes a face`;
  const wallProblem = isThickenWallFn(f.fn) ? thickenWallPredicateProblem(c, f) : undefined;
  if (wallProblem) return `${q.id}: ${wallProblem}`;
  if (f.fn === 'clearance' && (typeof f.a !== 'string' || typeof f.b !== 'string')) return `${q.id}: clearance takes two body keys a and b`;
  if (f.fn === 'hole_alignment' && (typeof f.board !== 'string' || (f.features !== undefined && (!Array.isArray(f.features) || f.features.some(x => typeof x !== 'string'))))) return `${q.id}: hole_alignment takes board (base or a part id) and features? (library part ids)`;
  if (f.fn === 'library_check' && (typeof f.feature !== 'string' || typeof f.check !== 'string')) return `${q.id}: library_check takes a library part's feature id (n<k>) and the rule's id (check)`;
  if (String(f.fn).startsWith('gear_') && (typeof f.a !== 'string' || typeof f.b !== 'string')) return `${q.id}: ${f.fn} takes two spur gears' feature ids a and b (n<k>)`;
  if (q.invariant === true && (typeof q.invariant_reason !== 'string' || !q.invariant_reason)) return `${q.id}: an invariant requirement says why (invariant_reason)`;
  return null;
}

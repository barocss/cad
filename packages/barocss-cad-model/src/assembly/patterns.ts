// Patterns of instances (roadmap row 10 ③, RS7.4): CRUD operations over instancePatterns and instanceMirrors.
import type { InstanceMirror, InstanceMirrorPlane, InstancePattern, PartInstance, StudioDoc } from "../doc/types";
import { firstProblem, refusal } from "../engine/refusal";
import { mirrorPlaneProblem } from "../engine/linkedDesignCheck";
import { takenInstanceIds } from "./takenIds";
import { freshPartId, revisionOf } from "./partIds";
import { patternProblem, patternsProblem } from "./patternCheck";
import { solveDoc, type Edited } from "./edit";
import { checkPartDelete } from "../frames/skeleton";
import { BASE, type Vec3 } from "./mates";
import { hostOf } from "../doc/occurrencePath";
import { nameOfStep, stepHolding } from "./steps";
import {
  PATTERN_MAX, PATTERN_MIN, PATTERN_SPACING_MAX,
  expandPatterns, drivenRefusal, bothFixedRefusal, patternDeleteRefusal, seedMateRefusal, unsettledProblems, unsettledRefusal,
} from "./patternExpand";
export {
  PATTERN_MAX, PATTERN_MIN, PATTERN_SPACING_MAX,
  expandPatterns, drivenRefusal, bothFixedRefusal, patternDeleteRefusal, seedMateRefusal, unsettledProblems, unsettledRefusal,
};

const copy3 = <T>(v: T): T => Array.isArray(v) ? [...v] as T : v;

const names = (doc: StudioDoc) => (doc.instancePatterns ?? []).map(p => p.id).join(', ') || 'none';
const nameOf = (doc: StudioDoc, id: string) => { const i = doc.instances?.find(x => x.id === id); return i ? `${i.name} (${id})` : id; };

/** A pattern's values checked, each refusal naming the part and the bound. */
function check(who: string, p: InstancePattern): void {
  const why = patternProblem(who, p);
  if (why) throw refusal('PATTERN_VALUE', why);
}
/** The document's patterns checked together (a copy numbered as a placed part is). */
function checkAll(doc: Parameters<typeof patternsProblem>[0]): void {
  const why = patternsProblem(doc);
  if (why) throw refusal('PATTERN_VALUE', why);
}

// The live fields of the document that name a placed part by id (and so stop its removal): the robot's base, joints and
// frames, the inputs' bindings and the drawing's scope and balloons. The mates and the features (a base frame following a
// part's sketch) are read apart. Past records and text — history, baselines, proposals, the brief — never block.
const REFERRERS: readonly (readonly [string, (doc: StudioDoc) => unknown])[] = [['robot', d => d.robot], ['variability', d => d.variability], ['drawing.scope', d => d.drawing?.scope], ['drawing.balloons', d => (d.drawing as { balloons?: unknown } | undefined)?.balloons], ['assemblyCuts', d => d.assemblyCuts?.map(c => c.targets)]];
const SEPARATORS = /[~/:,\s]/;
/** Where a string in `value` (or a key; a joint's `a~b`, a face's `id/face` read by its parts) satisfies `named`: its path, or undefined. */
function mention(value: unknown, named: (token: string) => boolean, path: string, depth = 0): string | undefined {
  if (typeof value === 'string') return value.split(SEPARATORS).some(named) ? path : undefined;
  if (!value || typeof value !== 'object' || depth > 8) return undefined;
  if (Array.isArray(value)) {
    for (const [i, x] of value.entries()) { const at = mention(x, named, `${path}[${i}]`, depth + 1); if (at) return at; }
    return undefined;
  }
  for (const [k, x] of Object.entries(value)) {
    if (k.split(SEPARATORS).some(named)) return `${path}.${k}`;
    const at = mention(x, named, `${path}.${k}`, depth + 1); if (at) return at;
  }
  return undefined;
}
/** What names a part by id in the document, as words: a mate (its id), or the robot, drawing … field's path; undefined when nothing does. */
function referrerOf(doc: StudioDoc, named: (token: string) => boolean): string | undefined {
  const m = (doc.mates ?? []).find(x => named(hostOf(x.a.part)) || named(hostOf(x.b.part)));
  if (m) return `mate ${m.id}`;
  const step = stepHolding(doc, t => named(hostOf(t))); if (step) return `step ${nameOfStep(step)} lists it`;
  for (const [path, of] of REFERRERS) { const at = mention(of(doc), named, path); if (at) return at; }
  return undefined;
}

/** What is named in the document stops its removal: a mate or another field that holds one of `gone`. */
function referenced(doc: StudioDoc, gone: readonly PartInstance[], what: string): void {
  for (const o of gone) {
    // (The features: a base frame following a copy's sketch is the part-delete rule's to say.)
    const by = referrerOf(doc, t => t === o.id) ?? firstProblem(checkPartDelete(doc, o.id));
    if (by) throw refusal('PATTERN_REFERENCED', `${what} would remove ${nameOf(doc, o.id)}, and ${/^mate /.test(by) ? `${by} holds it` : /\s/.test(by) ? by : `${by} refers to it`}: change that first.`, { by, part: o.id });
  }
}

/** The least `pat<n>` that no pattern, placed part, mate or other field of the document has or names (a deleted pattern's id is not taken again while a frame still points at its copies). */
function freshPatternId(doc: StudioDoc): string {
  const used = (t: string, id: string) => t === id || t.startsWith(`${id}-`);
  // Held drawing and bearing references survive removal. A new pattern is not their old owner.
  const reserved = [...takenInstanceIds(doc)];
  for (let n = 1; ; n++) {
    const id = `pat${n}`;
    if (!(doc.instancePatterns ?? []).some(p => p.id === id) && !reserved.some(t => used(t, id)) && !referrerOf(doc, t => used(t, id))) return id;
  }
}

/** The occurrences `doc` has that `next` no longer has. */
const lost = (doc: StudioDoc, next: StudioDoc) => (doc.instances ?? []).filter(i => i.pattern && !next.instances?.some(x => x.id === i.id));

const find = (doc: StudioDoc, id: string) => {
  const p = doc.instancePatterns?.find(x => x.id === id);
  if (!p) throw refusal('NO_PATTERN', `No pattern "${String(id)}"; patterns: ${names(doc)}.`);
  return p;
};

export type PatternOrientation = 'rotate' | 'keep';

type LinearPattern = Extract<InstancePattern, { kind: 'linear' }>;
type CircularPattern = Exclude<InstancePattern, LinearPattern>;
/** A pattern to add: the seed, the count with the seed, and a line or an axis. */
export type AddPatternOptions = (Omit<LinearPattern, 'id'> | (Omit<CircularPattern, 'id' | 'kind'> & { kind: 'circular' }))
  & { orientation?: PatternOrientation };

function checkOrientation(who: string, circular: boolean, orientation: unknown): void {
  if (orientation !== undefined && (!circular || (orientation !== 'rotate' && orientation !== 'keep'))) {
    throw refusal('PATTERN_VALUE', `Pattern of ${who}: orientation must be rotate or keep for a circular pattern.`);
  }
}

/** add_pattern: `seed` repeated (its first occurrences k = 1 … count − 1 beside it); the seed becomes a shared definition when it was not. */
export function addInstancePattern(doc: StudioDoc, o: AddPatternOptions): Edited & { id: string } {
  const instances = doc.instances ?? [], seed = instances.find(i => i.id === o.seed);
  if (!seed) throw refusal('PATTERN_VALUE', `No part "${String(o.seed)}" to repeat; parts: ${instances.filter(i => !i.pattern).map(i => i.id).join(', ') || `none (${BASE} is the fixed base part)`}.`);
  if (seed.pattern) throw refusal('PATTERN_VALUE', `${nameOf(doc, seed.id)} is itself occurrence ${seed.pattern.k} of pattern ${seed.pattern.id}: repeat its seed, or edit that pattern.`);
  const was = (doc.instancePatterns ?? []).find(p => p.seed === seed.id);
  if (was) throw refusal('PATTERN_VALUE', `${nameOf(doc, seed.id)} is the seed of pattern ${was.id} already: edit that pattern.`);
  const id = freshPatternId(doc);
  const { orientation, ...shape } = o;
  if (shape.kind !== 'linear' && shape.kind !== 'circular') throw refusal('PATTERN_VALUE', `Pattern of ${seed.name}: kind is linear or circular.`);
  checkOrientation(seed.name, shape.kind === 'circular', orientation);
  const p: InstancePattern = shape.kind === 'linear'
    ? { ...shape, id, dir: copy3(shape.dir) }
    : { ...shape, id, kind: orientation === 'keep' ? 'circular-fixed' : 'circular', axis: copy3(shape.axis), origin: copy3(shape.origin) };
  if (o.skip?.length) p.skip = [...new Set(o.skip)].sort((a, b) => a - b);
  else delete p.skip;
  check(seed.name, p);
  checkAll({ instances, instancePatterns: [...(doc.instancePatterns ?? []), p] });
  // (The occurrences are the seed's part: one definition, so the BOM and the revisions see one part placed count times.)
  const shared = seed.part ? instances : instances.map((i): PartInstance => i === seed ? { ...i, part: { id: freshPartId(doc), rev: revisionOf(i.doc) } } : i);
  return { ...solveDoc({ ...doc, instances: shared, instancePatterns: [...(doc.instancePatterns ?? []), p] }, instances), id };
}

export interface EditPatternOptions { id: string; count?: number; skip?: number[]; spacing?: number; dir?: Vec3; angle?: number; axis?: Vec3; origin?: Vec3; orientation?: PatternOrientation }
/** edit_pattern: a pattern's count, skipped occurrences and line or axis changed (each left out: kept); occurrences a mate holds stay. */
export function editInstancePattern(doc: StudioDoc, o: EditPatternOptions): Edited {
  const old = find(doc, o.id), who = doc.instances?.find(i => i.id === old.seed)?.name ?? old.seed;
  checkOrientation(who, old.kind !== 'linear', o.orientation);
  const alien = old.kind === 'linear' ? (['angle', 'axis', 'origin'] as const).filter(k => o[k] !== undefined) : (['spacing', 'dir'] as const).filter(k => o[k] !== undefined);
  if (alien.length) throw refusal('PATTERN_VALUE', `Pattern of ${who}: a ${old.kind} pattern has no ${alien.join(' or ')}${old.kind === 'linear' ? ' (angle, axis and origin are a circular pattern\'s)' : ' (spacing and dir are a linear pattern\'s)'}.`);
  // (A lower count leaves the skipped numbers it no longer has out of the list, unless the same call gives the list.)
  const kept = o.skip !== undefined ? o.skip : o.count !== undefined && Number.isInteger(o.count) ? (old.skip ?? []).filter(k => k < o.count!) : undefined;
  const next = { ...old, ...(o.count !== undefined ? { count: o.count } : {}), ...(kept !== undefined ? { skip: [...new Set(kept)].sort((a, b) => a - b) } : {}),
    ...(old.kind === 'linear' ? { ...(o.spacing !== undefined ? { spacing: o.spacing } : {}), ...(o.dir !== undefined ? { dir: copy3(o.dir) } : {}) } : { ...(o.orientation !== undefined ? { kind: o.orientation === 'keep' ? 'circular-fixed' : 'circular' } : {}), ...(o.angle !== undefined ? { angle: o.angle } : {}), ...(o.axis !== undefined ? { axis: copy3(o.axis) } : {}), ...(o.origin !== undefined ? { origin: copy3(o.origin) } : {}) }) } as InstancePattern;
  if (!next.skip?.length) delete next.skip;
  check(who, next);
  const list = doc.instancePatterns!.map(p => p === old ? next : p);
  checkAll({ instances: doc.instances, instancePatterns: list });
  const after = expandPatterns({ ...doc, instancePatterns: list });
  referenced(doc, lost(doc, after), `Changing pattern ${old.id}`);
  return solveDoc(after, doc.instances);
}

/** delete_pattern: the pattern and its occurrences removed (the seed stays); refused while a mate holds an occurrence. */
export function deleteInstancePattern(doc: StudioDoc, id: string): Edited {
  const p = find(doc, id), rest = doc.instancePatterns!.filter(x => x !== p);
  const next: StudioDoc = { ...doc, instancePatterns: rest.length ? rest : undefined };
  if (!rest.length) delete next.instancePatterns;
  const after = expandPatterns(next);
  referenced(doc, lost(doc, after), `Deleting pattern ${p.id}`);
  return solveDoc(after, doc.instances);
}

/** skip_occurrence: one occurrence left out of its pattern (edit_pattern's skip restores it); refused while a mate holds it. */
export function skipOccurrence(doc: StudioDoc, occurrence: string): Edited {
  const inst = doc.instances?.find(i => i.id === occurrence);
  if (!inst?.pattern) throw refusal('NO_PATTERN', `${inst ? nameOf(doc, inst.id) : `"${String(occurrence)}"`} is not an occurrence of a pattern; occurrences: ${(doc.instances ?? []).filter(i => i.pattern).map(i => i.id).join(', ') || 'none'}.`);
  const p = find(doc, inst.pattern.id);
  return editInstancePattern(doc, { id: p.id, skip: [...(p.skip ?? []), inst.pattern.k] });
}

/** Options for adding an assembly-level occurrence mirror (`addInstanceMirror`, #3870). */
export interface AddMirrorOptions {
  seed: string;
  plane: InstanceMirrorPlane;
  handed?: boolean;
}

function freshMirrorId(doc: StudioDoc): string {
  const used = (t: string, id: string) => t === id || t.startsWith(`${id}-`);
  const reserved = [...takenInstanceIds(doc)];
  for (let n = 1; ; n++) {
    const id = `mir${n}`;
    if (!(doc.instanceMirrors ?? []).some(m => m.id === id) && !reserved.some(t => used(t, id)) && !referrerOf(doc, t => used(t, id))) return id;
  }
}

/** Adds an assembly-level mirror derived from `o.seed` across `o.plane` (#3870). */
export function addInstanceMirror(doc: StudioDoc, o: AddMirrorOptions): Edited & { id: string; copyId: string } {
  const instances = doc.instances ?? [];
  const seed = instances.find(i => i.id === o.seed);
  if (!seed) {
    throw refusal('MIRROR_VALUE', `No part "${String(o.seed)}" to mirror; parts: ${instances.filter(i => !i.pattern && !i.mirror).map(i => i.id).join(', ') || `none (${BASE} is the fixed base part)`}.`);
  }
  if (seed.pattern || seed.mirror) {
    throw refusal('MIRROR_VALUE', `${nameOf(doc, seed.id)} is a derived occurrence: mirror its seed instead.`);
  }
  const planeErr = mirrorPlaneProblem(o.plane, `Mirror of ${seed.name}`);
  if (planeErr) throw refusal('MIRROR_VALUE', planeErr);
  if (o.handed && seed.doc.instances?.length) {
    throw refusal('MIRROR_VALUE', `Mirror of ${seed.name}: opposite-hand geometry mirroring (handed: true) is only supported for single-part occurrences; omit handed or set handed: false for sub-assemblies.`);
  }
  const id = freshMirrorId(doc);
  const plane: InstanceMirrorPlane = typeof o.plane === 'string'
    ? o.plane
    : { origin: copy3(o.plane.origin), normal: copy3(o.plane.normal) };
  const mirror: InstanceMirror = {
    id,
    seed: seed.id,
    plane,
    ...(o.handed ? { handed: true } : {}),
  };
  const shared = seed.part
    ? instances
    : instances.map((i): PartInstance => i === seed ? { ...i, part: { id: freshPartId(doc), rev: revisionOf(i.doc) } } : i);
  const solved = solveDoc({ ...doc, instances: shared, instanceMirrors: [...(doc.instanceMirrors ?? []), mirror] }, instances);
  return { ...solved, id, copyId: `${id}-1` };
}

/** Removes an assembly-level mirror and its derived copy; refused while a mate or downstream reference holds the copy (#3870). */
export function deleteInstanceMirror(doc: StudioDoc, id: string): Edited {
  const m = doc.instanceMirrors?.find(x => x.id === id);
  if (!m) {
    throw refusal('NO_MIRROR', `No mirror "${String(id)}"; mirrors: ${(doc.instanceMirrors ?? []).map(x => x.id).join(', ') || 'none'}.`);
  }
  const rest = doc.instanceMirrors!.filter(x => x !== m);
  const next: StudioDoc = { ...doc, instanceMirrors: rest.length ? rest : undefined };
  if (!rest.length) delete next.instanceMirrors;
  const after = expandPatterns(next);
  const dropped = (doc.instances ?? []).filter(i => i.mirror && !after.instances?.some(x => x.id === i.id));
  referenced(doc, dropped, `Deleting mirror ${m.id}`);
  return solveDoc(after, doc.instances);
}

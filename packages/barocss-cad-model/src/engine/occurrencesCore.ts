// Occurrence path mapping parameterized on flattenPlan so engine/occurrences stays acyclic.
import type { StudioDoc } from "../doc/types";
import { hostOf, occurrenceProblem, splitPart } from "../doc/occurrencePath";
import { renameFeatureIds, featureIdsOf } from "../doc/ids";
import type { Brep } from "@barocss/cad";

export { hostOf, occurrenceProblem, splitPart };
export type FlattenPlanFn = (doc: StudioDoc) => { doc: StudioDoc; placed: { id: string; serial: number }[] };

interface OccurrencesContext {
  readonly flattenPlan: FlattenPlanFn;
  readonly plans: WeakMap<StudioDoc, { doc: StudioDoc; placed: { id: string; serial: number }[] }>;
  readonly tables: WeakMap<object, WeakMap<StudioDoc, Map<string, Record<string, unknown>>>>;
}

function occPlanOf(ctx: OccurrencesContext, doc: StudioDoc) {
  let plan = ctx.plans.get(doc);
  if (!plan) {
    plan = ctx.flattenPlan(doc);
    ctx.plans.set(doc, plan);
  }
  return plan;
}

function occMoveIds(name: string, by: number): string {
  return renameFeatureIds(name, (id) =>
    id.replace(/^n(\d+)/, (_, d: string) => `n${Math.max(0, Number(d) + by)}`),
  );
}

function occFlatFaceOf(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  path: readonly string[],
  face: string,
): string | null {
  if (!path.length) return face;
  const inst = doc.instances?.find((i) => i.id === path[0]);
  if (!inst || inst.hidden) return null;
  const at = occPlanOf(ctx, doc).placed.find((p) => p.id === inst.id);
  const inner = at ? occFlatFaceOf(ctx, inst.doc, path.slice(1), face) : null;
  return inner === null || !at ? null : occMoveIds(inner, at.serial);
}

function occFaceOriginOf(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  flatName: string,
): { path: string[]; face: string } {
  const first = featureIdsOf(flatName)[0];
  const m = first === undefined ? null : /^n(\d+)/.exec(first);
  if (!m) return { path: [], face: flatName };
  const x = Number(m[1]);
  const placed = occPlanOf(ctx, doc).placed;
  let owner: { id: string; serial: number } | undefined;
  for (const p of placed) if (p.serial <= x) owner = p;
  const inst = owner && doc.instances?.find((i) => i.id === owner!.id);
  if (!owner || !inst) return { path: [], face: flatName };
  const inner = occFaceOriginOf(ctx, inst.doc, occMoveIds(flatName, -owner.serial));
  return { path: [owner.id, ...inner.path], face: inner.face };
}

function occRenameStable(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  name: string | undefined,
): string | undefined {
  if (name === undefined) return name;
  const o = occFaceOriginOf(ctx, doc, name);
  return o.path.length ? `${o.path.join('/')}/${o.face}` : name;
}

function occStableNames(ctx: OccurrencesContext, brep: Brep, doc: StudioDoc): Brep {
  return {
    ...brep,
    faces: brep.faces.map((f) =>
      f.name === undefined ? f : { ...f, name: occRenameStable(ctx, doc, f.name) },
    ),
    edges: brep.edges.map((e) =>
      e.name === undefined ? e : { ...e, name: occRenameStable(ctx, doc, e.name) },
    ),
  };
}

function occNestedParts(
  doc: StudioDoc,
  under: readonly string[] = [],
): { path: string; name: string; hidden?: true }[] {
  return (doc.instances ?? []).flatMap((i) => [
    { path: [...under, i.id].join('/'), name: i.name, ...(i.hidden ? { hidden: true as const } : {}) },
    ...(i.hidden ? [] : occNestedParts(i.doc, [...under, i.id])),
  ]);
}

function occBodyOriginOf(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  faceNames: readonly string[],
): string[] | null {
  let common: string[] | null = null;
  for (const name of faceNames) {
    if (!featureIdsOf(name).length) continue;
    const path = occFaceOriginOf(ctx, doc, name).path;
    if (!common) { common = path; continue; }
    let k = 0;
    while (k < common.length && k < path.length && common[k] === path[k]) k++;
    common = common.slice(0, k);
  }
  return common;
}

function occSerialOriginOf(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  serial: number,
): { path: string[]; serial: number } {
  if (!doc.instances?.length) return { path: [], serial };
  let owner: { id: string; serial: number } | undefined;
  for (const p of occPlanOf(ctx, doc).placed) if (p.serial <= serial) owner = p;
  const inst = owner && doc.instances.find((i) => i.id === owner!.id);
  if (!owner || !inst) return { path: [], serial };
  const inner = occSerialOriginOf(ctx, inst.doc, serial - owner.serial);
  return { path: [owner.id, ...inner.path], serial: inner.serial };
}

function occPathWithin(origin: readonly string[], path: readonly string[]): boolean {
  return path.length <= origin.length && path.every((id, k) => origin[k] === id);
}

function occBodiesWithin(
  ctx: OccurrencesContext,
  doc: StudioDoc,
  bodies: readonly (readonly string[])[],
  path: readonly string[],
): number[] {
  const out: number[] = [];
  bodies.forEach((names, k) => {
    const o = occBodyOriginOf(ctx, doc, names);
    if (o && occPathWithin(o, path)) out.push(k);
  });
  return out;
}

function occPathTable<T>(
  ctx: OccurrencesContext,
  flat: Record<string, T>,
  doc: StudioDoc,
  path: readonly string[],
): Record<string, T> {
  const key = path.join('/');
  let byDoc = ctx.tables.get(flat);
  if (!byDoc) ctx.tables.set(flat, byDoc = new WeakMap());
  let byPath = byDoc.get(doc);
  if (!byPath) byDoc.set(doc, byPath = new Map());
  const had = byPath.get(key);
  if (had) return had as Record<string, T>;
  const out: Record<string, T> = {};
  byPath.set(key, out);
  for (const [name, face] of Object.entries(flat)) {
    const o = occFaceOriginOf(ctx, doc, name);
    if (o.path.length === path.length && o.path.every((id, k) => id === path[k]) && !(path.length && name.startsWith('origin:'))) {
      out[o.face] = face;
    }
  }
  return out;
}

function occRoundTrips(ctx: OccurrencesContext, doc: StudioDoc, name: string): boolean {
  const o = occFaceOriginOf(ctx, doc, name);
  return occFlatFaceOf(ctx, doc, o.path, o.face) === name;
}

export function createOccurrencesCore(flattenPlan: FlattenPlanFn) {
  const ctx: OccurrencesContext = {
    flattenPlan,
    plans: new WeakMap(),
    tables: new WeakMap(),
  };
  return {
    flatOf: (doc: StudioDoc): StudioDoc => (doc.instances?.length ? occPlanOf(ctx, doc).doc : doc),
    flatFaceOf: (doc: StudioDoc, path: readonly string[], face: string) => occFlatFaceOf(ctx, doc, path, face),
    faceOriginOf: (doc: StudioDoc, flatName: string) => occFaceOriginOf(ctx, doc, flatName),
    stableNames: (brep: Brep, doc: StudioDoc) => occStableNames(ctx, brep, doc),
    nestedParts: occNestedParts,
    bodyOriginOf: (doc: StudioDoc, faceNames: readonly string[]) => occBodyOriginOf(ctx, doc, faceNames),
    serialOriginOf: (doc: StudioDoc, serial: number) => occSerialOriginOf(ctx, doc, serial),
    pathWithin: occPathWithin,
    bodiesWithin: (doc: StudioDoc, bodies: readonly (readonly string[])[], path: readonly string[]) => occBodiesWithin(ctx, doc, bodies, path),
    pathTable: <T>(flat: Record<string, T>, doc: StudioDoc, path: readonly string[]) => occPathTable(ctx, flat, doc, path),
    roundTrips: (doc: StudioDoc, name: string) => occRoundTrips(ctx, doc, name),
  };
}

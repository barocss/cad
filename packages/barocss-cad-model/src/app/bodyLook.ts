// Body look and material lookup kept separate from command labels so analysis/CAM workers do not pull app/commands.
import type { BodyLook, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { lookKey, rootOf } from './lookKey';
import { briefMaterial, materialData, materialOf } from '../doc/materials';

/** The colours offered for bodies (the theme's grey is no colour). */
export const BODY_COLOURS = ['#d9534f', '#f0ad4e', '#e8d44d', '#5cb85c', '#3fb6a8', '#4a90d9', '#8e6bd8', '#d26fa9', '#8d6e63', '#5b6470'] as const;

export { lookKey, rootOf };
export const lookOf = (doc: StudioDoc, body: BodyResult): BodyLook => doc.bodies?.[lookKey(doc.nodes, body)] ?? {};
function authoredMaterialId(doc: StudioDoc, body: BodyResult): string | undefined {
  const id = lookOf(doc, body).material;
  return id === '' ? undefined : id;
}
/** A body's material id: its own, else the brief's stated library material (A6.1), else none (the default, assumed). */
export const materialIdOf = (doc: StudioDoc, body: BodyResult): string | undefined => authoredMaterialId(doc, body) ?? briefMaterial(doc);
/** Material for physical reports. Keep the requested ID when the catalogue cannot resolve it. */
export function bodyMaterialOf(doc: StudioDoc, body: BodyResult) {
  const own: unknown = authoredMaterialId(doc, body);
  const requested = own === undefined ? briefMaterial(doc) : own;
  const known = typeof requested === 'string' ? materialData(requested) : undefined;
  const unresolved = !known && typeof requested === 'string' ? requested : undefined;
  return { material: known ?? materialOf(undefined), assumed: !known, unresolved, invalid: requested !== undefined && typeof requested !== 'string' };
}
/** The part's one material: the id every body has (null when they differ, or none is set); `mixed` when they differ. */
export function partMaterial(doc: StudioDoc, bodies: readonly BodyResult[]): { id: string | null; mixed: boolean } {
  const ids = [...new Set(bodies.map(b => materialIdOf(doc, b) ?? null))];
  return { id: ids.length === 1 ? ids[0] : null, mixed: ids.length > 1 };
}
/** The document with a body's look changed (empty fields dropped). */
export function withLook(doc: StudioDoc, body: BodyResult, patch: BodyLook): StudioDoc {
  const key = lookKey(doc.nodes, body), next: BodyLook = { ...doc.bodies?.[key], ...patch };
  if (next.opacity !== undefined) {
    if (typeof next.opacity !== 'number' || !Number.isFinite(next.opacity)) delete next.opacity;
    else {
      const clamped = Math.max(0.1, Math.min(1, next.opacity));
      if (clamped >= 1) delete next.opacity;
      else next.opacity = clamped;
    }
  }
  (Object.keys(next) as (keyof BodyLook)[]).forEach(k => { if (next[k] === undefined || next[k] === '' || next[k] === false) delete next[k]; });
  const bodies = { ...doc.bodies }; if (Object.keys(next).length) bodies[key] = next; else delete bodies[key];
  const out: StudioDoc = { ...doc, bodies }; if (!Object.keys(bodies).length) delete out.bodies;
  return out;
}

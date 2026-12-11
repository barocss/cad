// Pure drawing scope & body-owner validation (moved out of drawing/scope.ts to break engine <-> drawing runtime cycle).
import type { DrawingBodySelector } from '../doc/drawingScopeTypes';
import type { StudioDoc } from '../doc/types';
import { problem, type Problem } from './refusal';

/** What is wrong with a drawing's scope: none, or its one problem. */
export function checkDrawingScope(value: unknown): Problem[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [problem('DRAWING_SCOPE', 'scope is {kind: part, part?: id} or {kind: assembly}')];
  const s = value as Record<string, unknown>;
  if (s.kind !== 'part' && s.kind !== 'assembly') return [problem('DRAWING_SCOPE', 'kind is part or assembly')];
  if (Object.keys(s).some(k => k !== 'kind' && !(s.kind === 'part' && (k === 'part' || k === 'body')))) return [problem('DRAWING_SCOPE', 'unknown scope field')];
  if (s.part !== undefined && (typeof s.part !== 'string' || !s.part.trim())) return [problem('DRAWING_SCOPE', 'part is a nonempty instance id')];
  if (s.body !== undefined) {
    const b = s.body as Record<string, unknown>;
    if (s.part !== undefined || !b || typeof b !== 'object' || Array.isArray(b)
      || Object.keys(b).some(k => !['key', 'feature', 'kind'].includes(k))
      || typeof b.feature !== 'string' || !/^n(0|[1-9]\d*)$/.test(b.feature)
      || b.key !== `b${b.feature.slice(1)}` || !['extrude', 'revolve'].includes(String(b.kind)))
      return [problem('DRAWING_SCOPE', 'body requires an exact base-part key, stable feature id and supported extrude/revolve owner')];
  }
  return [];
}

/** No positional fallback: saved identity must still name the same supported source feature. */
export function checkDrawingBodyOwner(doc: StudioDoc, body: DrawingBodySelector): Problem[] {
  const invalid = checkDrawingScope({ kind: 'part', body });
  if (invalid.length) return invalid;
  const matches = doc.nodes.filter(n => n.id === body.feature);
  const node = matches[0];
  if (matches.length !== 1 || !node || node.kind !== body.kind || node.held || node.suppressed)
    return [problem('DRAWING_SCOPE', 'The selected body source is missing, replaced, held or suppressed; explicitly select a current supported body.')];
  return [];
}

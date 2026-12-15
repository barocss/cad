import { brepToSubdCage } from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { partBreps } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field, Values } from './commands';

const OK = { ok: true as const };
const CONVERT_TO_SUBD_FIELDS: readonly Field[] = [
  { key: 'spansPerFace', label: 'Spans per face', kind: 'count', min: 1, max: 4 },
  { key: 'creaseAngleDeg', label: 'Crease angle', kind: 'deg', min: 0, max: 180, step: 5 },
];
const CONVERT_TO_SUBD_DEFAULTS: Values = { spansPerFace: 2, creaseAngleDeg: 30 };

function pickedSingleBodyIndex(ctx: Ctx): number | null {
  const bodies = new Set<number>(ctx.selection.bodies);
  ctx.selection.faces.forEach(f => bodies.add(f.body));
  ctx.selection.edges.forEach(e => bodies.add(e.body));
  return bodies.size === 1 ? [...bodies][0] : null;
}

/**
 * Parametric B-Rep → SubD conversion: converts a selected B-Rep solid or sheet body
 * into an editable Catmull-Clark SubD control cage with welded seams and dihedral creases.
 */
export const convertToSubdCommand: Command = {
  id: 'subd-from-body',
  label: 'Convert to SubD',
  icon: 'cad-subd',
  group: 'create',
  keywords: 'tosubd convert subd cage organic brep solid sheet mesh',
  hint: 'Convert a selected B-Rep solid or sheet into an editable SubD control cage with automatic crease detection along sharp edges.',
  available: ctx => {
    const idx = pickedSingleBodyIndex(ctx);
    if (idx === null) return { ok: false, reason: 'Select one B-Rep body to convert to SubD.' };
    const body = ctx.bodies[idx];
    if (!body) return { ok: false, reason: 'Selected body is not evaluated.' };
    if (body.family === 'faceted') return { ok: false, reason: 'Convert mesh to B-Rep first before converting to SubD.' };
    return OK;
  },
  fields: () => CONVERT_TO_SUBD_FIELDS,
  defaults: () => CONVERT_TO_SUBD_DEFAULTS,
  build(ctx, values: Values) {
    const idx = pickedSingleBodyIndex(ctx);
    if (idx === null) throw refusal('BAD_REFERENCE', 'Select one B-Rep body to convert to SubD.');
    const body = ctx.bodies[idx];
    if (!body) throw refusal('BAD_REFERENCE', 'Selected body is not evaluated.');
    if (body.family === 'faceted') throw refusal('BAD_REFERENCE', 'Convert mesh to B-Rep first before converting to SubD.');

    const outputs = partBreps(ctx.doc);
    const match = outputs[idx];
    if (!match?.brep) throw refusal('BAD_REFERENCE', 'Could not resolve B-Rep geometry for the selected body.');

    const spansPerFace = Math.max(1, Math.min(4, Math.round(Number(values.spansPerFace ?? 2))));
    const creaseAngleDeg = Number(values.creaseAngleDeg ?? 30);
    if (!Number.isFinite(creaseAngleDeg) || creaseAngleDeg < 0 || creaseAngleDeg > 180) {
      throw refusal('VALUE', 'Crease angle must be between 0° and 180°.');
    }

    const result = brepToSubdCage(match.brep, { spansPerFace, creaseAngleDeg });
    const creases = result.cage.creases?.length
      ? result.cage.creases.map(([a, b]) => [a, b] as [number, number])
      : undefined;
    const node: Extract<ModelNode, { kind: 'subd' }> = {
      kind: 'subd',
      name: 'B-Rep Cage',
      cage: {
        positions: Array.from(result.cage.positions),
        faces: result.cage.faces.map(f => [...f]),
        ...(creases ? { creases } : {}),
      },
    };
    const nextDoc = withNode(ctx.doc, node);
    // Hide the source B-Rep non-destructively so the new SubD body does not Z-fight with it (#4185).
    return {
      ...nextDoc,
      bodies: {
        ...(nextDoc.bodies ?? {}),
        [body.key]: {
          ...(nextDoc.bodies?.[body.key] ?? {}),
          hidden: true,
        },
      },
    };
  },
};

import {
  brepToSubdCage,
  convertMeshToQuadCage,
  type Brep,
  type MeshQuadSymmetryOption,
} from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field, Values } from './commands';

const OK = { ok: true as const };
const CONVERT_TO_SUBD_FIELDS: readonly Field[] = [
  { key: 'spansPerFace', label: 'Spans per face', kind: 'count', min: 1, max: 4 },
  { key: 'creaseAngleDeg', label: 'Crease angle', kind: 'deg', min: 0, max: 180, step: 5 },
];
const CONVERT_TO_SUBD_DEFAULTS: Values = { spansPerFace: 2, creaseAngleDeg: 30 };

const MESH_TO_SUBD_FIELDS: readonly Field[] = [
  { key: 'targetQuadCount', label: 'Target quads', kind: 'count', min: 6, max: 20000 },
  { key: 'hardEdgeAngleDeg', label: 'Hard edge angle', kind: 'deg', min: 1, max: 179, step: 5 },
  {
    key: 'symmetry',
    label: 'Symmetry',
    kind: 'choice',
    options: [
      { value: 'none', label: 'None' },
      { value: 'auto', label: 'Auto' },
      { value: 'x', label: 'X (YZ plane)' },
      { value: 'y', label: 'Y (XZ plane)' },
      { value: 'z', label: 'Z (XY plane)' },
    ],
  },
  {
    key: 'adaptiveDensity',
    label: 'Density',
    kind: 'choice',
    options: [
      { value: 'uniform', label: 'Uniform' },
      { value: 'adaptive', label: 'Adaptive (curvature)' },
    ],
  },
];

function pickedSingleBodyIndex(ctx: Ctx): number | null {
  const bodies = new Set<number>(ctx.selection.bodies);
  ctx.selection.faces.forEach(f => bodies.add(f.body));
  ctx.selection.edges.forEach(e => bodies.add(e.body));
  return bodies.size === 1 ? [...bodies][0] : null;
}

function isFacetedMeshBody(ctx: Ctx, body: BodyResult | undefined): boolean {
  if (!body) return false;
  return body.family === 'faceted'
    || body.family === 'mesh'
    || (body.ref !== undefined && ctx.doc.nodes[body.ref.node]?.kind === 'mesh');
}

function extractFacetTriangles(body: BodyResult, brep: Brep | undefined): { positions: Float64Array; indices: Uint32Array } {
  if (brep && brep.faces.length > 0 && brep.faces.every(f => f.surface.kind === 'facets')) {
    let totalP = 0, totalI = 0;
    for (const f of brep.faces) {
      if (f.surface.kind !== 'facets') continue;
      totalP += f.surface.positions.length;
      totalI += f.surface.indices.length;
    }
    if (totalP >= 9 && totalI >= 3) {
      const positions = new Float64Array(totalP);
      const indices = new Uint32Array(totalI);
      let pOff = 0, iOff = 0;
      for (const f of brep.faces) {
        if (f.surface.kind !== 'facets') continue;
        const vBase = pOff / 3;
        positions.set(f.surface.positions, pOff);
        for (let k = 0; k < f.surface.indices.length; k++) {
          indices[iOff + k] = vBase + f.surface.indices[k];
        }
        pOff += f.surface.positions.length;
        iOff += f.surface.indices.length;
      }
      return { positions, indices };
    }
  }
  return {
    positions: Float64Array.from(body.mesh.positions),
    indices: Uint32Array.from(body.mesh.indices),
  };
}

function parseSymmetryOption(raw: unknown): MeshQuadSymmetryOption {
  if (raw === 'none' || raw === 'auto' || raw === 'x' || raw === 'y' || raw === 'z') return raw;
  if (raw === undefined || raw === null || raw === '') return 'none';
  throw refusal('VALUE', `Unsupported symmetry option "${String(raw)}". Expected none, auto, x, y, or z.`);
}

/**
 * Parametric B-Rep or Direct Faceted Mesh → SubD conversion:
 * - B-Rep solid/sheet: converts via `brepToSubdCage` with spansPerFace and creaseAngleDeg.
 * - Faceted triangle mesh: converts directly via `convertMeshToQuadCage` (#4899) into an editable
 *   all-quad SubD cage with target quad count, hard-edge creases, symmetry, and adaptive density.
 * In both modes, the original source body is preserved non-destructively (hidden, never deleted).
 */
export const convertToSubdCommand: Command = {
  id: 'subd-from-body',
  label: 'Convert to SubD',
  icon: 'cad-subd',
  group: 'create',
  keywords: 'tosubd convert subd cage quad organic brep solid sheet mesh stl',
  hint: 'Convert a selected B-Rep solid/sheet or faceted mesh body directly into an editable all-quad SubD control cage with automatic crease detection.',
  available: ctx => {
    const idx = pickedSingleBodyIndex(ctx);
    if (idx === null) return { ok: false, reason: 'Select one B-Rep or mesh body to convert to SubD.' };
    const body = ctx.bodies[idx];
    if (!body) return { ok: false, reason: 'Selected body is not evaluated.' };
    if (body.family === 'point-cloud') return { ok: false, reason: 'Point clouds cannot be converted directly to SubD.' };
    return OK;
  },
  fields: ctx => {
    const idx = pickedSingleBodyIndex(ctx);
    const body = idx !== null ? ctx.bodies[idx] : undefined;
    return isFacetedMeshBody(ctx, body) ? MESH_TO_SUBD_FIELDS : CONVERT_TO_SUBD_FIELDS;
  },
  defaults: ctx => {
    const idx = pickedSingleBodyIndex(ctx);
    const body = idx !== null ? ctx.bodies[idx] : undefined;
    if (isFacetedMeshBody(ctx, body)) {
      const tris = body ? Math.floor(body.mesh.indices.length / 3) : 200;
      return {
        targetQuadCount: Math.max(6, Math.min(2000, Math.round(tris / 2))),
        hardEdgeAngleDeg: 30,
        symmetry: 'none',
        adaptiveDensity: 'uniform',
      };
    }
    return CONVERT_TO_SUBD_DEFAULTS;
  },
  build(ctx, values: Values) {
    const idx = pickedSingleBodyIndex(ctx);
    if (idx === null) throw refusal('BAD_REFERENCE', 'Select one B-Rep or mesh body to convert to SubD.');
    const body = ctx.bodies[idx];
    if (!body) throw refusal('BAD_REFERENCE', 'Selected body is not evaluated.');
    if (body.family === 'point-cloud') throw refusal('BAD_REFERENCE', 'Point clouds cannot be converted directly to SubD.');

    const outputs = partBreps(ctx.doc);
    const match = outputs[idx];

    if (isFacetedMeshBody(ctx, body)) {
      const { positions, indices } = extractFacetTriangles(body, match?.brep);
      const rawTarget = values.targetQuadCount !== undefined
        ? Number(values.targetQuadCount)
        : Math.max(6, Math.round(indices.length / 6));
      if (!Number.isFinite(rawTarget) || !Number.isInteger(rawTarget) || rawTarget < 1) {
        throw refusal('VALUE', 'Target quad count must be a positive finite integer.');
      }
      const rawHardAngle = values.hardEdgeAngleDeg !== undefined
        ? Number(values.hardEdgeAngleDeg)
        : (values.creaseAngleDeg !== undefined ? Number(values.creaseAngleDeg) : 30);
      if (!Number.isFinite(rawHardAngle) || rawHardAngle <= 0 || rawHardAngle >= 180) {
        throw refusal('VALUE', 'Hard edge angle must be strictly between 0° and 180°.');
      }
      const symmetry = parseSymmetryOption(values.symmetry);
      const adaptiveDensity = values.adaptiveDensity === 'adaptive' || (values.adaptiveDensity as unknown) === true;

      let result;
      try {
        result = convertMeshToQuadCage(positions, indices, {
          targetQuadCount: rawTarget,
          hardEdgeAngleDeg: rawHardAngle,
          symmetry,
          adaptiveDensity,
          autoRepair: true,
        });
      } catch (err) {
        throw refusal('VALUE', err instanceof Error ? err.message : String(err));
      }

      const creases = result.cage.creases.length > 0
        ? result.cage.creases.map(([a, b]) => [a, b] as [number, number])
        : undefined;
      const node: Extract<ModelNode, { kind: 'subd' }> = {
        kind: 'subd',
        name: 'Mesh Quad Cage',
        cage: {
          positions: Array.from(result.cage.positions),
          faces: result.cage.faces.map(f => [...f]),
          ...(creases ? { creases } : {}),
        },
      };
      const nextDoc = withNode(ctx.doc, node);
      // Preserve original mesh body non-destructively (hidden, never deleted, undoable #4899).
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
    }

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

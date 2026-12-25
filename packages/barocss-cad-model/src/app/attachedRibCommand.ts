import { CadNumericPolicy } from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { Vec3 } from '../engine/mesh';
import { refusal } from '../engine/refusal';
import { boxShellSelection } from './boxShellSelection';
import type { Command, Ctx, Field } from './commands';

const selectionReason = 'Select one horizontal planar face (top, bottom, or shell floor) on a solid body.';
const engagement = 1;

export function ribAttachment(ctx: Ctx) {
  if (ctx.selection.sketches?.length || ctx.selection.vertices?.length || ctx.direct?.length) return;
  const box = boxShellSelection(ctx, 'rib');
  if (box?.opening) {
    const { parent, opening, sigs } = box;
    const source = ctx.doc.nodes[parent.node], signature = sigs[opening], sign = signature.d?.[2];
    if (box.secondOpening && sign !== 1) return;
    if (source?.kind !== 'extrude' || source.draft || source.from !== undefined || (sign !== 1 && sign !== -1)) return;
    const sketch = ctx.doc.nodes[source.sketch];
    if (sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle') return;
    const picked = ctx.selection.faces[0], face = ctx.bodies[picked.body].mesh.faces[picked.face];
    if (face.nativeAxisPlane?.axis !== 'z') return;
    const z = face.nativeAxisPlane.at;
    const p: Vec3 = [signature.p[0], signature.p[1], z];
    return { parent, opening, sign, attachment: { ...signature, p } };
  }

  // General horizontal planar face on a shelled, bossed, or multi-feature solid (e.g. Shell 1 · Floor face at Z = 2.5 mm).
  // Binds directly to the clicked face's exact plane origin & normal rather than snapping to the stock's top Z.
  const { faces, edges, bodies } = ctx.selection;
  if (faces.length !== 1 || edges.length > 0 || bodies.length > 0) return;
  const picked = faces[0];
  const body = ctx.bodies[picked.body];
  const parent = body?.ref;
  const face = body?.mesh.faces[picked.face];
  if (!parent || parent.side !== 'solid' || body.topology?.kind !== 'solid' || body.topology.bodyCount !== 1) return;
  if (!face || face.kind !== 'plane') return;
  const nz = face.normal?.[2];
  if (typeof nz !== 'number' || Math.abs(Math.abs(nz) - 1) > 1e-6) return;
  const sign: 1 | -1 = nz > 0 ? 1 : -1;
  const opening = face.nativePlaneName ?? face.name.split('+')[0];
  if (!opening) return;
  const z = face.nativeAxisPlane?.axis === 'z' ? face.nativeAxisPlane.at : face.centroid[2];
  if (!Number.isFinite(z) || !Number.isFinite(face.area) || !(face.area > 0)) return;
  const p: Vec3 = [face.centroid[0], face.centroid[1], z];
  const d: Vec3 = [0, 0, sign];
  return { parent, opening, sign, attachment: { k: 'plane' as const, p, d, s: face.area } };
}

const OK = { ok: true as const };
const NO_SELECTION = { ok: false as const, reason: selectionReason };
const ATTACHED_RIB_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Length', kind: 'mm', min: 0 },
  { key: 'width', label: 'Width', kind: 'mm', min: 0 },
  { key: 'height', label: 'Protrusion', kind: 'mm', min: 0 },
  { key: 'x', label: 'Centre X', kind: 'mm' },
  { key: 'y', label: 'Centre Y', kind: 'mm' },
];

function ribNormalSafeMax(ctx: Ctx, target: NonNullable<ReturnType<typeof ribAttachment>>): number | undefined {
  const picked = ctx.selection.faces[0];
  const bounds = picked ? ctx.bodies[picked.body]?.mesh.bounds : undefined;
  if (!bounds) return undefined;
  const z = target.attachment.p[2];
  // Measure strictly along the rib extrusion normal (±Z), never max(X, Y, Z) (#5429).
  const interiorSpan = target.sign > 0 ? bounds.max[2] - z : z - bounds.min[2];
  if (Number.isFinite(interiorSpan) && interiorSpan > 0.5) return +interiorSpan.toFixed(3);
  return undefined;
}

export const ATTACHED_RIB: Command = {
  id: 'rib', label: 'Rib', icon: 'cad-extrude', group: 'create', keywords: 'rib reinforce reinforcement top bottom',
  hint: 'Add a straight rib on the selected stock face.',
  available: ctx => ribAttachment(ctx) ? OK : NO_SELECTION,
  defaults: ctx => {
    const target = ribAttachment(ctx);
    return { length: 20, width: 2, height: 5, x: target?.attachment.p[0] ?? 0, y: target?.attachment.p[1] ?? 0 };
  },
  fields: ctx => {
    const target = ribAttachment(ctx);
    const maxHeight = target ? ribNormalSafeMax(ctx, target) : undefined;
    if (maxHeight === undefined) return ATTACHED_RIB_FIELDS;
    return ATTACHED_RIB_FIELDS.map(f => (f.key === 'height' ? { ...f, max: maxHeight } : f));
  },
  steps: ctx => {
    const target = ribAttachment(ctx);
    return target ? [{ label: 'Attachment', text: `${target.sign > 0 ? 'Top · +Z' : 'Bottom · −Z'} · ${target.opening}`, done: true }] : [];
  },
  handles: (ctx, values) => {
    const target = ribAttachment(ctx);
    if (!target) return [];
    const [length, height, x, y] = [values.length, values.height, values.x, values.y].map(Number);
    if (![length, height, x, y].every(Number.isFinite)) return [];
    const z = target.attachment.p[2], s = target.sign;
    return [
      { key: 'x', at: [x, y, z], dir: [1, 0, 0], pair: { key: 'y', dir: [0, 1, 0] } },
      { key: 'height', at: [x, y, z + s * height], dir: [0, 0, s], min: 0.1 },
      { key: 'length', at: [x + length / 2, y, z + s * (height / 2)], dir: [1, 0, 0], min: 0.5, scale: 2 },
    ];
  },
  build: (ctx, values) => {
    const target = ribAttachment(ctx);
    if (!target) throw refusal('BAD_REFERENCE', selectionReason);
    const { parent, opening, sign, attachment } = target;
    const [length, width, height, x, y] = [values.length, values.width, values.height, values.x, values.y].map(Number);
    if (![length, width, height].every(value => Number.isFinite(value) && value > CadNumericPolicy.linearTolerance)
      || !Number.isFinite(x) || !Number.isFinite(y))
      throw refusal('VALUE', 'Enter a positive length, width and protrusion, and a finite centre.');
    const maxHeight = ribNormalSafeMax(ctx, target);
    if (maxHeight !== undefined && height > maxHeight + 1e-4) {
      throw refusal('VALUE', `Rib protrusion (${height} mm) exceeds the housing cavity span along the face normal (safe max ${maxHeight} mm).`, { safeMax: maxHeight });
    }
    const z = attachment.p[2];
    const min: Vec3 = [x - length / 2, y - width / 2, z - (sign > 0 ? engagement : height)];
    const max: Vec3 = [x + length / 2, y + width / 2, z + (sign > 0 ? height : engagement)];
    if (![...min, ...max].every(value => Math.abs(value) <= CadNumericPolicy.coordinateAbs))
      throw refusal('VALUE', 'The rib must fit within the model coordinate range.');
    return withNode(ctx.doc, { kind: 'rib', parent, min, max, sigs: { [opening]: attachment } });
  },
};

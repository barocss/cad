import { isBoredPlateHealSource, isBoredPlateHole, isBoredPlateReplacementSource, isDeleteFaceFilletSource, planarDeleteFaceDirection, planarDeleteFaceTarget, radialBoreDeleteFaces } from '../doc/validateFaceEdits';
import { withNode } from '../doc/graph';
import { featureId } from '../doc/ids';
import { toSig } from '../engine/references';
import { signaturesOf } from '../engine/rematch';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field } from './commands';

const PICK_FACE = 'Select the cylindrical wall of a supported through hole, both distinct bore walls of a flat two-hole plate, a supported cylindrical boss top, one full-span box chamfer or fillet, or one full-height chamfer or fillet of a straight L-bracket.';

function pickedHealFace(ctx: Ctx, pick: Ctx['selection']['faces'][number]) {
  const body = ctx.bodies[pick.body], parent = body?.ref, face = body?.mesh.faces[pick.face];
  if (!parent || parent.side !== 'solid' || !face || face.facet) return;
  if (face.kind === 'plane') {
    const name = face.nativePlaneName;
    if (!name) return;
    const target = planarDeleteFaceTarget(ctx.doc.nodes, parent.node, name);
    if (target?.name !== name) return;
    const signature = signaturesOf(body, 'plane').faces.get(name);
    if (signature?.kind !== 'plane' || !signature.dir || !planarDeleteFaceDirection(signature.dir, target.role) ||
        !Number.isFinite(signature.size) || signature.size <= 0) return;
    return { parent, name, signature: toSig(signature) };
  }
  if (face.kind !== 'curved') return;
  if (isDeleteFaceFilletSource(ctx.doc.nodes, parent.node)) {
    if (face.name !== featureId(ctx.doc.nodes, parent.node) + '.face' || !face.radius ||
        !Number.isFinite(face.radius) || !Number.isFinite(face.area) || face.area <= 0) return;
    return { parent, name: face.name, generalized: false as const,
      signature: toSig({ kind: 'curved', at: face.centroid, dir: null, size: face.area, radius: face.radius }) };
  }
  const parentNode = ctx.doc.nodes[parent.node];
  if (parentNode && parentNode.kind === 'fillet' && face.name && !/[+\0]/.test(face.name)) {
    const filletPrefix = featureId(ctx.doc.nodes, parent.node) + '.';
    if (face.name.startsWith(filletPrefix) && face.name !== filletPrefix + 'face') {
      return { parent, name: face.name, generalized: true as const,
        signature: toSig({ kind: 'curved', at: face.centroid, dir: null, size: face.area, radius: face.radius }) };
    }
  }
  const radialBore = radialBoreDeleteFaces(ctx.doc.nodes, parent.node, ctx.doc.parameters);
  if (!radialBore && !isBoredPlateHealSource(ctx.doc.nodes, parent.node)) return;
  const members = face.nativeFaces ?? [];
  if (members.length !== 2 || members[0].name === members[1].name ||
      members.some(member => member.kind !== 'curved' || !member.name || /[+\0]/.test(member.name) ||
        !Number.isFinite(member.radius) || !Number.isFinite(member.area) || member.area <= 0)) return;
  if (radialBore && !radialBore.every(name => members.some(member => member.name === name))) return;
  const member = members[0].name < members[1].name ? members[0] : members[1];
  return { parent, name: member.name,
    signature: toSig({ kind: 'curved', at: member.centroid, dir: null, size: member.area, radius: member.radius }) };
}

function pickedHealFaces(ctx: Ctx) {
  const { selection } = ctx;
  if ((selection.faces.length !== 1 && selection.faces.length !== 2) || selection.edges.length || selection.bodies.length ||
      selection.sketches?.length || selection.vertices?.length || selection.profileRegions || ctx.direct?.length) return;
  const [first, second] = selection.faces, picked = pickedHealFace(ctx, first);
  if (!picked) return;
  if (!second) return [picked];
  // Batch only the original two-hole plate. Each stored feature still names one native wall.
  if (first.body !== second.body || first.face === second.face ||
      !isBoredPlateReplacementSource(ctx.doc.nodes, picked.parent.node) || isBoredPlateHole(ctx.doc.nodes, picked.parent.node)) return;
  const next = pickedHealFace(ctx, second);
  if (!next) return;
  const faces = ctx.bodies[first.body].mesh.faces;
  const firstNames = new Set(faces[first.face].nativeFaces?.map(member => member.name));
  const secondNames = faces[second.face].nativeFaces?.map(member => member.name) ?? [];
  if (firstNames.size !== 2 || secondNames.length !== 2 || secondNames.some(name => firstNames.has(name))) return;
  return [picked, next];
}

const OK = { ok: true as const };
const NO_PICK_FACE = { ok: false as const, reason: PICK_FACE };
const EMPTY_FIELDS: readonly Field[] = [];

export const deleteFaceCommand: Command = {
  id: 'delete-face', label: 'Delete face', icon: 'delete', group: 'modify',
  hint: 'Heal one supported through hole, both bores of a flat two-hole plate, a cylindrical boss, box chamfer or fillet, or full-height L-bracket chamfer or fillet.',
  keywords: 'delete remove heal fill bore hole boss chamfer fillet direct edit',
  available: ctx => pickedHealFaces(ctx) ? OK : NO_PICK_FACE,
  fields: () => EMPTY_FIELDS,
  build(ctx) {
    const picked = pickedHealFaces(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', PICK_FACE);
    let doc = ctx.doc;
    for (const [index, { parent, name, signature, generalized }] of picked.entries()) {
      doc = withNode(doc, { kind: 'delete-face', parent: index ? { node: doc.nodes.length - 1, side: 'solid' } : parent,
        faces: [name], ...(generalized ? { generalized: true } : { sigs: { [name]: signature } }) });
    }
    return doc;
  },
};

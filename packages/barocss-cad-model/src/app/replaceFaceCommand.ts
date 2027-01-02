import { exactSemicylinderCapAfterWall, exactSemicylinderCapSource, isAnnularReplacementSource, isBoredPlateReplacementSource, isBoxReplacementSource, isCylinderReplacementSource, isDerivedPlanarReplacementSource, isDraftedFaceReplacementSource, isPairedFiveSpanCapPlaneSource, isStraightPolygonReplacementSource, pairedFiveSpanOppositeReplacementSourceIndex } from '../doc/validateFaceEdits';
import { withNode } from '../doc/graph';
import type { BodyRef, StudioDoc } from '../doc/types';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field, Values } from './commands';

const EMPTY_FIELDS: readonly Field[] = [];
const OK = { ok: true as const };
import { captureOffsetPlane, offsetPlaneStep, pickReferencePlane, restoreOffsetPlaneValues } from './offsetPlanePick';

const SOURCE = 'Select a planar face on a solid to replace with a tilted plane or an independent open surface sheet.';
const REFERENCE = 'Pick a tilted planar face on another solid or an independent open surface sheet.';

function pickedSheetTarget(ctx: Ctx, values: Values, parent: { node: number }, before: number) {
  if (values.sheetBody === undefined) return undefined;
  const body = ctx.bodies[Number(values.sheetBody)];
  if (!body?.ref || body.topology?.kind !== 'sheet' || body.ref.node >= before || body.ref.node === parent.node) return undefined;
  return { body, ref: body.ref };
}

function pickReplaceTarget(
  ctx: Ctx,
  values: Values,
  hit: { body: number; face: number } | null,
  parent: BodyRef | undefined,
  before: number,
) {
  if (hit) {
    const body = ctx.bodies[hit.body];
    if (body?.ref && body.topology?.kind === 'sheet' && body.ref.node < before && body.ref.node !== parent?.node) {
      const face = body.mesh.faces[hit.face];
      const next: Values = { ...values, sheetBody: hit.body, sheetFace: face?.name ?? 'sheet', keepPlane: 0 };
      delete next.endBody;
      delete next.endFace;
      return next;
    }
  }
  const planePick = pickReferencePlane(ctx, values, hit, parent, before);
  if ('error' in planePick) return planePick;
  const next: Values = { ...planePick };
  delete next.sheetBody;
  delete next.sheetFace;
  return next;
}

function pickedFace(ctx: Ctx) {
  const { selection } = ctx;
  if (selection.faces.length !== 1 || selection.edges.length || selection.bodies.length || selection.sketches?.length ||
      selection.vertices?.length || selection.profileRegions || ctx.direct?.length) return;
  const pick = selection.faces[0], body = ctx.bodies[pick.body], parent = body?.ref, face = body?.mesh.faces[pick.face];
  if (!parent || (parent.side !== 'solid' && parent.side !== 'negative' && parent.side !== 'positive') ||
      !face?.name || face.exact?.kind !== 'plane') return;
  const hasSheetBodies = ctx.bodies.some(b => b.topology?.kind === 'sheet' && b.ref && b.ref.node !== parent.node);
  if (face.nativePlaneName === face.name) {
    const boxFace = face.nativeAxisPlane && isBoxReplacementSource(ctx.doc.nodes, parent.node);
    const polygonFace = isStraightPolygonReplacementSource(ctx.doc.nodes, ctx.doc.nodes[parent.node]);
    const circularCap = face.nativeAxisPlane?.axis === 'z' &&
      (isBoredPlateReplacementSource(ctx.doc.nodes, parent.node) || isCylinderReplacementSource(ctx.doc.nodes, parent.node) ||
       isAnnularReplacementSource(ctx.doc.nodes, parent.node));
    const semicylinderCap = exactSemicylinderCapSource(ctx.doc.nodes, parent.node, ctx.doc.parameters)?.upperFace === face.name
      || exactSemicylinderCapAfterWall(ctx.doc.nodes, parent.node, ctx.doc.parameters, face.name) !== undefined;
    const sweepCap = isPairedFiveSpanCapPlaneSource(ctx.doc.nodes, parent.node, face.name) ||
      pairedFiveSpanOppositeReplacementSourceIndex(ctx.doc.nodes, parent.node, face.name) !== undefined;
    const derivedFace = isDerivedPlanarReplacementSource(ctx.doc.nodes, parent.node);
    if (boxFace || polygonFace || circularCap || semicylinderCap || sweepCap || derivedFace || isDraftedFaceReplacementSource(ctx.doc.nodes, parent.node)) {
      return { parent, face: face.name };
    }
  }
  if (hasSheetBodies && !face.name.includes('+')) return { parent, face: face.name };
  return;
}

export const replaceFaceCommand: Command = {
  id: 'replace-face', label: 'Replace face', icon: 'cad-offset-face', group: 'modify',
  hint: 'Replace a planar face with a tilted plane or an independent open surface sheet.',
  keywords: 'replace face plane sheet surface tilt wall cap reextend direct edit',
  available: ctx => pickedFace(ctx) ? OK : { ok: false, reason: SOURCE },
  fields: () => EMPTY_FIELDS,
  steps: (ctx, values) => {
    const picked = pickedFace(ctx);
    const sheet = picked && pickedSheetTarget(ctx, values, picked.parent, ctx.doc.nodes.length);
    return [
      { label: 'Face', text: picked?.face ?? SOURCE, done: !!picked },
      sheet
        ? { label: 'Target surface', text: `${sheet.body.key} (open sheet)`, done: true }
        : offsetPlaneStep(values, undefined, ctx, REFERENCE),
    ];
  },
  onPick: (ctx, values, hit) => pickReplaceTarget(ctx, values, hit.face, pickedFace(ctx)?.parent, ctx.doc.nodes.length),
  build(ctx, values) {
    const picked = pickedFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', SOURCE);
    const { parent, face } = picked;
    const sheet = pickedSheetTarget(ctx, values, parent, ctx.doc.nodes.length);
    if (sheet) {
      return captureSignatures(withNode(ctx.doc, { kind: 'replace-face', parent, faces: [face], sheet: sheet.ref }), ctx.bodies);
    }
    const target = captureOffsetPlane(ctx, values, parent, ctx.doc.nodes.length, 'Replace face');
    return captureSignatures(withNode(ctx.doc, { kind: 'replace-face', parent, faces: [face], target }), ctx.bodies);
  },
};

export function editSavedReplaceFaceCommand(doc: StudioDoc, index: number): Command | null {
  const node = doc.nodes[index];
  if (node?.kind !== 'replace-face' || node.suppressed || node.held || Object.keys(node.rematched ?? {}).length) return null;
  return {
    id: 'replace-face-edit', label: 'Edit Replace face', icon: 'cad-offset-face', group: 'modify',
    available: ctx => ctx.doc === doc ? OK : { ok: false, reason: 'Open the current Replace face in History again.' },
    fields: () => EMPTY_FIELDS,
    defaults: ctx => {
      if (node.sheet) {
        const matchIdx = ctx.bodies.findIndex(b => b.ref?.node === node.sheet.node && b.ref.side === node.sheet.side);
        return matchIdx >= 0 ? { sheetBody: matchIdx, sheetFace: 'sheet', keepPlane: 1 } : {};
      }
      return restoreOffsetPlaneValues(ctx, {}, node.target);
    },
    steps: (ctx, values) => {
      const sheet = pickedSheetTarget(ctx, values, node.parent, index);
      return [
        { label: 'Face', text: node.faces[0], done: true },
        sheet
          ? { label: 'Target surface', text: `${sheet.body.key} (open sheet)`, done: true }
          : offsetPlaneStep(values, node.target, ctx, REFERENCE),
      ];
    },
    onPick: (ctx, values, hit) => pickReplaceTarget(ctx, values, hit.face, node.parent, index),
    build(ctx, values) {
      if (ctx.doc !== doc) throw refusal('BAD_REFERENCE', 'Open the current Replace face in History again.');
      if (values.keepPlane === 1) return doc;
      const sheet = pickedSheetTarget(ctx, values, node.parent, index);
      if (sheet) {
        const nodes = [...doc.nodes];
        const { target: _t, ...rest } = node as Record<string, unknown>;
        void _t;
        nodes[index] = { ...rest, kind: 'replace-face', parent: node.parent, faces: node.faces, sheet: sheet.ref } as typeof node;
        return { ...doc, nodes };
      }
      const target = captureOffsetPlane(ctx, values, node.parent, index, 'Replace face');
      const nodes = [...doc.nodes];
      const { sheet: _s, consume: _c, ...rest } = node as Record<string, unknown>;
      void _s;
      void _c;
      nodes[index] = { ...rest, kind: 'replace-face', parent: node.parent, faces: node.faces, target } as typeof node;
      return { ...doc, nodes };
    },
  };
}

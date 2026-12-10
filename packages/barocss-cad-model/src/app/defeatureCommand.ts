// Auto-Defeature command (#2992 / #2234): removes small holes, fillets, chamfers, pockets, and bosses
// for FEA/CAE simplification or IP cleanup while optionally preserving selected load/mating faces.
import { withNode } from '../doc/graph';
import type { DefeatureNode } from '../doc/nodeTypes';
import type { BodyResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';

const OK = { ok: true as const };
const NO_SOLID = { ok: false as const, reason: 'Select one solid body (or faces on a solid body) to defeature.' };

const KEEP_SELECTED_FACES_OPTIONS = [
  { value: 'no', label: 'No (simplify whole body)' },
  { value: 'yes', label: 'Yes (protect picked faces)' },
] as const;

const DEFEATURE_FIELDS: readonly Field[] = [
  { key: 'holeMaxDiameter', label: 'Max hole Ø (0: keep)', kind: 'mm', min: 0, max: 200, step: 1 },
  { key: 'filletMaxRadius', label: 'Max fillet R (0: keep)', kind: 'mm', min: 0, max: 100, step: 0.5 },
  { key: 'chamferMaxWidth', label: 'Max chamfer W (0: keep)', kind: 'mm', min: 0, max: 100, step: 0.5 },
  { key: 'pocketMaxDepth', label: 'Max pocket depth (0: keep)', kind: 'mm', min: 0, max: 200, step: 1 },
  { key: 'bossMaxDiameter', label: 'Max boss Ø (0: keep)', kind: 'mm', min: 0, max: 200, step: 1 },
  { key: 'keepSelectedFaces', label: 'Keep selected faces', kind: 'choice', options: KEEP_SELECTED_FACES_OPTIONS },
];

const DEFEATURE_DEFAULTS: Readonly<Values> = {
  holeMaxDiameter: 10,
  filletMaxRadius: 3,
  chamferMaxWidth: 3,
  pocketMaxDepth: 0,
  bossMaxDiameter: 0,
  keepSelectedFaces: 'no',
};

function defeatureTarget(ctx: Ctx): { body: BodyResult; selectedFaceNames: string[] } | null {
  if (ctx.selection.faces.length > 0) {
    const bodyIndices = new Set(ctx.selection.faces.map(f => f.body));
    if (bodyIndices.size === 1) {
      const [bodyIndex] = bodyIndices;
      const body = ctx.bodies[bodyIndex];
      if (body && body.family !== 'point-cloud') {
        const names: string[] = [];
        for (const f of ctx.selection.faces) {
          const face = body.mesh.faces[f.face];
          const name = face?.nativePlaneName ?? face?.name.split('+')[0];
          if (name && !names.includes(name)) names.push(name);
        }
        return { body, selectedFaceNames: names };
      }
    }
    return null;
  }
  if (ctx.selection.bodies.length === 1) {
    const body = ctx.bodies[ctx.selection.bodies[0]];
    if (body && body.family !== 'point-cloud') return { body, selectedFaceNames: [] };
    return null;
  }
  const solids = ctx.bodies.filter(b => b.family !== 'point-cloud');
  if (solids.length === 1) return { body: solids[0], selectedFaceNames: [] };
  return null;
}

export const defeatureCommand: Command = {
  id: 'defeature',
  label: 'Defeature',
  icon: 'cad-defeature',
  group: 'modify',
  keywords: 'defeature simplify cleanup remove holes fillets chamfers pockets bosses fea cae mesh prep',
  hint: 'Automatically detect and remove small holes, fillets, chamfers, pockets, and bosses below size thresholds for FEA prep or IP cleanup',
  available: ctx => defeatureTarget(ctx) ? OK : NO_SOLID,
  fields: () => DEFEATURE_FIELDS,
  defaults: ctx => {
    const picked = defeatureTarget(ctx);
    return {
      ...DEFEATURE_DEFAULTS,
      keepSelectedFaces: picked && picked.selectedFaceNames.length > 0 ? 'yes' : 'no',
    };
  },
  steps: ctx => {
    const picked = defeatureTarget(ctx);
    return [{
      label: 'Solid',
      text: picked
        ? picked.selectedFaceNames.length > 0
          ? `${picked.body.key} (${picked.selectedFaceNames.length} face${picked.selectedFaceNames.length > 1 ? 's' : ''} picked)`
          : picked.body.key
        : 'pick a solid body',
      done: !!picked,
    }];
  },
  build: (ctx, v) => {
    const picked = defeatureTarget(ctx);
    if (!picked) throw refusal('NO_BODY', 'Select one solid body to defeature.');
    const holeMaxDiameter = Number(v.holeMaxDiameter ?? 0);
    const filletMaxRadius = Number(v.filletMaxRadius ?? 0);
    const chamferMaxWidth = Number(v.chamferMaxWidth ?? 0);
    const pocketMaxDepth = Number(v.pocketMaxDepth ?? 0);
    const bossMaxDiameter = Number(v.bossMaxDiameter ?? 0);
    if (![holeMaxDiameter, filletMaxRadius, chamferMaxWidth, pocketMaxDepth, bossMaxDiameter].every(x => Number.isFinite(x) && x >= 0)) {
      throw refusal('VALUE', 'Defeature thresholds must be non-negative numbers in mm.');
    }
    if (holeMaxDiameter === 0 && filletMaxRadius === 0 && chamferMaxWidth === 0 && pocketMaxDepth === 0 && bossMaxDiameter === 0) {
      throw refusal('VALUE', 'Set at least one positive feature threshold (holes, fillets, chamfers, pockets, or bosses) to remove.');
    }
    const node: DefeatureNode = {
      kind: 'defeature',
      parent: refOf(picked.body),
      ...(holeMaxDiameter > 0 ? { removeHoles: { maxDiameter: holeMaxDiameter } } : {}),
      ...(filletMaxRadius > 0 ? { removeFillets: { maxRadius: filletMaxRadius } } : {}),
      ...(chamferMaxWidth > 0 ? { removeChamfers: { maxWidth: chamferMaxWidth } } : {}),
      ...(pocketMaxDepth > 0 ? { removePockets: { maxDepth: pocketMaxDepth } } : {}),
      ...(bossMaxDiameter > 0 ? { removeBosses: { maxDiameter: bossMaxDiameter } } : {}),
      ...(v.keepSelectedFaces === 'yes' && picked.selectedFaceNames.length > 0 ? { keepFaces: picked.selectedFaceNames } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

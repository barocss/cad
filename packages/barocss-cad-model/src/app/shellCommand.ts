import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { refusal } from '../engine/refusal';
import { canonicalizeShellCornerNode } from '../engine/shellCornerPolicy';
import { oneBody, refOf, selectedBodies } from './bodyRef';
import { boxShellSelection, buildBoxWallShell } from './boxShellSelection';
import { shellOpenFaceProblem, shellSelectionLeavesNoWall } from './commandQualification';
import type { DisplayFace } from '../engine/mesh';
import { buildPerFaceWallShell, perFaceShellSelection } from './perFaceShellSelection';
import type { Command, Field, Values } from './commands';
import { canSetClosedShellCaps, canSetClosedShellCorner, canSetShellCorner, separateShellCap, shellCornerOptions, shellOpenFaces } from './shellCorner';

const OK = { ok: true as const };
const NO_SHELL_SELECTION = { ok: false as const, reason: 'Select the faces to open (Shift-click for more), or a body to hollow closed.' };
const NO_SHELL_SHEET = { ok: false as const, reason: 'Select a solid body to shell: open surfaces cannot be hollowed (use Thicken instead).' };
const wall: Field = { key: 't', label: 'Wall', kind: 'mm', min: 0.1 };
const WALL_ONLY_FIELDS: readonly Field[] = [wall];
const SHELL_PER_FACE_MODE_FIELD: Field = {
  key: 'wallMode',
  label: 'Wall thickness',
  kind: 'choice',
  options: [{ value: 'uniform', label: 'Uniform' }, { value: 'per-face', label: 'Per face' }],
};
const SHELL_FALLBACK_DEFAULTS: Values = { t: 2 };
const floorField: Field = { key: 'floorThickness', label: 'Floor thickness', kind: 'mm', min: 0.1 };
const ceilingField: Field = { key: 'ceilingThickness', label: 'Ceiling thickness', kind: 'mm', min: 0.1 };

export const shellCommand: Command = {
  id: 'shell', label: 'Shell', icon: 'cad-shell', hint: 'Hollow a body, leaving the picked faces open', group: 'modify', keywords: 'hollow wall thickness case enclosure',
  available: ctx => {
    const picked = selectedBodies(ctx.selection);
    if (picked.length !== 1) return NO_SHELL_SELECTION;
    const body = ctx.bodies[picked[0]];
    if (body?.topology?.kind === 'sheet') {
      return NO_SHELL_SHEET;
    }
    if (body) {
      const selectedFaces: DisplayFace[] = [];
      for (const faceSel of ctx.selection.faces) {
        if (faceSel.body !== picked[0]) continue;
        const meshFace = body.mesh.faces[faceSel.face];
        if (!meshFace) continue;
        const why = shellOpenFaceProblem(ctx.doc, body, meshFace);
        if (why) return { ok: false as const, reason: why };
        selectedFaces.push(meshFace);
      }
      if (selectedFaces.length > 0 && shellSelectionLeavesNoWall(ctx.doc, body, selectedFaces)) {
        return { ok: false as const, reason: 'Cannot leave every face open in Shell; keep at least one face to form a wall.' };
      }
    }
    return OK;
  },
  fields: (ctx, values) => {
    const target = boxShellSelection(ctx, 'shell');
    if (!target) {
      const body = oneBody(ctx);
      if (!body) return WALL_ONLY_FIELDS;
      const parent = refOf(body), open = shellOpenFaces(ctx, body);
      const hasCorner = canSetShellCorner(ctx.doc.nodes, parent, open);
      const cap = separateShellCap(ctx.doc.nodes, parent, open);
      const canCaps = !open.length && canSetClosedShellCaps(ctx.doc.nodes, parent);
      const perFace = perFaceShellSelection(ctx);
      if (!hasCorner && !cap && !canCaps && !perFace) return WALL_ONLY_FIELDS;
      const corner: Field = { key: 'join', label: 'Inner corner', kind: 'choice', options: shellCornerOptions };
      const separate = cap ? `separate-${cap}` : cap === undefined && canCaps ? 'separate-caps' : undefined;
      const mode: Field = {
        key: 'wallMode',
        label: 'Wall thickness',
        kind: 'choice',
        options: [
          { value: 'uniform', label: 'Uniform' },
          ...(separate ? [{ value: separate, label: cap ? `Separate ${cap}` : 'Separate floor and ceiling' }] : []),
          ...(perFace ? [{ value: 'per-face', label: 'Per face' }] : []),
        ],
      };
      if (perFace && values?.wallMode === 'per-face') {
        return [
          mode,
          ...perFace.walls.map(side => ({ key: side.key, label: side.label, kind: 'mm' as const, min: 0.1 })),
          ...(perFace.hasConcaveCorner || hasCorner ? [corner] : []),
        ];
      }
      const caps = cap === 'floor' ? [floorField] : cap === 'ceiling' ? [ceilingField] : [floorField, ceilingField];
      return [mode, wall, ...(hasCorner ? [corner] : []), ...(separate && values?.wallMode === separate ? caps : [])];
    }
    return [SHELL_PER_FACE_MODE_FIELD, ...(values?.wallMode === 'per-face' ? target.walls.map(side =>
      ({ key: side.key, label: side.label, kind: 'mm' as const, min: 0.1 })) : [wall])];
  },
  defaults: (ctx): Values => {
    const target = boxShellSelection(ctx, 'shell');
    if (target) return { t: 2, wallMode: 'uniform', ...Object.fromEntries(target.walls.map(side => [side.key, 2])) };
    const body = oneBody(ctx);
    if (!body) return SHELL_FALLBACK_DEFAULTS;
    const parent = refOf(body), open = shellOpenFaces(ctx, body);
    const cap = separateShellCap(ctx.doc.nodes, parent, open);
    const canCaps = !open.length && canSetClosedShellCaps(ctx.doc.nodes, parent);
    const perFace = perFaceShellSelection(ctx);
    const corner: Values = canSetShellCorner(ctx.doc.nodes, parent, open) || perFace?.hasConcaveCorner ? { join: 'default' } : {};
    if (cap) return { t: 2, ...corner, wallMode: 'uniform', [`${cap}Thickness`]: 2 };
    if (!canCaps) return perFace ? { t: 2, ...corner, wallMode: 'uniform' } : { t: 2, ...corner };
    return { t: 2, ...corner, wallMode: 'uniform', floorThickness: 2, ceilingThickness: 2 };
  },
  derive: (ctx, next, changed) => {
    if (!changed.includes('wallMode') || next.wallMode !== 'per-face' || boxShellSelection(ctx, 'shell')) return next;
    const perFace = perFaceShellSelection(ctx);
    if (!perFace) return next;
    const base = Number(next.t);
    const fallback = Number.isFinite(base) && base > 0 ? base : 2;
    const seeded: Values = { ...next };
    for (const side of perFace.walls) {
      if (seeded[side.key] === undefined) seeded[side.key] = fallback;
    }
    return seeded;
  },
  // The wall: an arrow into the body from the (first) open face; deeper is thicker.
  handles: (ctx, v) => {
    if (v.wallMode === 'per-face') return [];
    const f = ctx.selection.faces[0], face = f && ctx.bodies[f.body]?.mesh.faces[f.face]; if (!face || face.kind !== 'plane') return [];
    const n = face.normal, t = Number(v.t);
    return [{ key: 't', at: [face.centroid[0] - n[0] * t, face.centroid[1] - n[1] * t, face.centroid[2] - n[2] * t], dir: [-n[0], -n[1], -n[2]], min: 0.1, step: 0.5 }];
  },
  build: (ctx, v) => {
    const picked = selectedBodies(ctx.selection);
    if (picked.length === 1 && ctx.bodies[picked[0]]?.topology?.kind === 'sheet') {
      throw refusal('VALUE', 'Select a solid body to shell: open surfaces cannot be hollowed (use Thicken instead).');
    }
    const join = v.join === 'default' ? undefined : v.join;
    if (join !== undefined && join !== 'sharp' && join !== 'arc') throw refusal('VALUE', 'Choose Default, Sharp, or Round for the Shell inner corner.');
    if (v.wallMode === 'per-face') {
      if (boxShellSelection(ctx, 'shell')) {
        if (join !== undefined) throw refusal('BAD_REFERENCE', 'An explicit Shell inner corner requires uniform wall thickness.');
        return buildBoxWallShell(ctx, v);
      }
      if (perFaceShellSelection(ctx)) {
        return buildPerFaceWallShell(ctx, v, join);
      }
      if (join !== undefined) throw refusal('BAD_REFERENCE', 'An explicit Shell inner corner requires uniform wall thickness.');
      return buildBoxWallShell(ctx, v);
    }
    const body = ctx.bodies[selectedBodies(ctx.selection)[0]];
    const open = shellOpenFaces(ctx, body);
    const parent = refOf(body);
    const shellNode = (extra: Record<string, unknown> = {}) =>
      canonicalizeShellCornerNode({ kind: 'shell', parent, thickness: Number(v.t), open, ...extra }, join) as ModelNode;
    if (v.wallMode === 'separate-caps') {
      if (open.length || !canSetClosedShellCaps(ctx.doc.nodes, parent))
        throw refusal('BAD_REFERENCE', 'Select one original upright L or cylindrical body with no open faces for a separate Shell floor and ceiling.');
      if (join !== undefined && !canSetClosedShellCorner(ctx.doc.nodes, parent))
        throw refusal('BAD_REFERENCE', 'An explicit Shell inner corner needs an original upright L-shaped extrusion.');
      return withNode(ctx.doc, shellNode({ floorThickness: Number(v.floorThickness), ceilingThickness: Number(v.ceilingThickness) }));
    }
    if (v.wallMode === 'separate-floor' || v.wallMode === 'separate-ceiling') {
      const cap = v.wallMode === 'separate-floor' ? 'floor' : 'ceiling';
      if (separateShellCap(ctx.doc.nodes, parent, open) !== cap) {
        const opening = cap === 'floor' ? 'top' : 'bottom';
        throw refusal('BAD_REFERENCE', `Select the original ${opening} cap of one upright L or circular extrusion for a separate Shell ${cap}.`);
      }
      if (join !== undefined && !canSetShellCorner(ctx.doc.nodes, parent, open))
        throw refusal('BAD_REFERENCE', 'An explicit Shell inner corner needs an original upright L-shaped extrusion.');
      const capThickness = cap === 'floor' ? { floorThickness: Number(v.floorThickness) } : { ceilingThickness: Number(v.ceilingThickness) };
      return withNode(ctx.doc, shellNode(capThickness));
    }
    if (join !== undefined && !canSetShellCorner(ctx.doc.nodes, parent, open))
      throw refusal('BAD_REFERENCE', 'Choose an inner corner on an original upright L-shaped extrusion, closed or with one end cap open.');
    return withNode(ctx.doc, shellNode());
  },
};

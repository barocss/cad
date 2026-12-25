import { CadPartLimits } from '@barocss/cad';
import type { Command, Ctx, Field, Values } from './commands';
import { withNode } from '../doc/graph';
import type { BodyResult } from '../engine/evaluate';
import { SEW_TOLERANCE_LABEL, sewNode, sewSnapshot, type SewSnapshot } from '../engine/sew';
import { refusal } from '../engine/refusal';
import { refOf, selectedBodies } from './bodyRef';

const OK = { ok: true as const };
const SEW_FIELDS: readonly Field[] = [
  { key: 'tol', label: SEW_TOLERANCE_LABEL, kind: 'mm', min: 0, max: 1 },
  { key: 'allowOpenShell', label: 'Allow open surface', kind: 'choice', options: [{ value: 'yes', label: 'Yes (keep open sheet if unclosed)' }, { value: 'no', label: 'No (require closed solid)' }] },
];
const SEW_DEFAULTS: Values = { tol: 0, allowOpenShell: 'yes' };

const MAX_SEW_SHEETS = CadPartLimits.sewTargets ?? 256;

function selectedSheetBodies(ctx: Ctx): BodyResult[] | null {
  if (ctx.sewSnapshot || ctx.direct?.length) return null;
  const picked = selectedBodies(ctx.selection);
  if (picked.length < 2 || picked.length > MAX_SEW_SHEETS) return null;
  const sheets: BodyResult[] = [];
  for (const bi of picked) {
    const body = ctx.bodies[bi];
    if (body?.topology?.kind !== 'sheet') return null;
    sheets.push(body);
  }
  return sheets;
}

function resolveSewSnapshot(ctx: Ctx): SewSnapshot {
  return sewSnapshot(ctx);
}

export const sewCommand: Command = {
  id: 'sew', label: 'Sew', icon: 'cad-shell', group: 'create', keywords: 'surfaces join solid snapshot',
  hint: 'Stitch two or more touching open surfaces into a single joined body or solid',
  available(ctx) {
    if (selectedSheetBodies(ctx)) return OK;
    try { resolveSewSnapshot(ctx); return OK; }
    catch (error) {
      if (!ctx.direct?.length && !ctx.sewSnapshot) {
        return { ok: false, reason: `Select 2 to ${MAX_SEW_SHEETS} open surface bodies (Shift-click to add) to sew into a closed solid.` };
      }
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
  fields: () => SEW_FIELDS,
  defaults: () => SEW_DEFAULTS,
  steps: ctx => {
    const sheets = selectedSheetBodies(ctx);
    if (sheets) return [{ label: 'Surfaces', text: sheets.map(s => s.key).join(', '), done: true }];
    return [{ label: 'Copied sources', text: resolveSewSnapshot(ctx).names.join(', '), done: true }];
  },
  build(ctx, values) {
    const sheets = selectedSheetBodies(ctx);
    if (sheets) {
      const tol = Number(values.tol ?? 0);
      if (!Number.isFinite(tol) || tol < 0 || tol > 1) throw refusal('VALUE', 'Sew: tolerance must be between 0 and 1 mm.');
      const allowOpenShell = values.allowOpenShell !== 'no';
      return withNode(ctx.doc, {
        kind: 'sew',
        names: sheets.map(s => s.key),
        targets: sheets.map(refOf),
        surfaces: [],
        ...(tol > 0 ? { tolerance: tol } : {}),
        ...(allowOpenShell ? { allowOpenShell: true } : {}),
      });
    }
    const snap = sewSnapshot(ctx);
    const next = withNode(ctx.doc, sewNode(snap, values.tol as number));
    if (ctx.sewSnapshot || !ctx.doc.direct) return next;
    const ids = new Set(ctx.direct);
    return { ...next, direct: { ...ctx.doc.direct, objects: ctx.doc.direct.objects.map(o => ids.has(o.id) ? { ...o, hidden: true } : o) } };
  },
};

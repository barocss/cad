import type { Command, Ctx, Field } from './commands';
import type { BodyResult } from '../engine/evaluate';
import { withNode } from '../doc/graph';
import { thickenNode, thickenSnapshot } from '../engine/thicken';
import { refOf } from './bodyRef';
import { THICKEN_HINT } from './thickenHint';

function selectedSheetBody(ctx: Ctx): BodyResult | null {
  const seen = new Set<number>();
  const sheets: BodyResult[] = [];
  const visit = (bi: number) => {
    if (seen.has(bi)) return;
    seen.add(bi);
    const body = ctx.bodies[bi];
    if (body?.topology?.kind === 'sheet') sheets.push(body);
  };
  for (const bi of ctx.selection.bodies) visit(bi);
  for (const f of ctx.selection.faces) visit(f.body);
  for (const e of ctx.selection.edges) visit(e.body);
  return sheets.length === 1 ? sheets[0] : null;
}

const OK = { ok: true as const };
const NO_SHEET_OR_SURFACE = { ok: false as const, reason: 'Select an open surface or sheet body to thicken into a solid.' };
const THICKEN_SIDE_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'reverse', label: 'Reverse' },
  { value: 'both', label: 'Both' },
] as const;
const THICKEN_MODE_OPTIONS = [
  { value: 'sampled', label: 'Sampled' },
  { value: 'exact-planar', label: 'Exact planar' },
  { value: 'exact-cylinder', label: 'Exact cylinder' },
] as const;
const THICKEN_SHEET_FIELDS: readonly Field[] = [
  { key: 't', label: 'Thickness', kind: 'mm', min: 0, max: 10000 },
  { key: 'side', label: 'Side', kind: 'choice', options: THICKEN_SIDE_OPTIONS },
];
const THICKEN_DIRECT_FIELDS: readonly Field[] = [
  ...THICKEN_SHEET_FIELDS,
  { key: 'mode', label: 'Geometry', kind: 'choice', options: THICKEN_MODE_OPTIONS },
];
const THICKEN_DEFAULTS = { t: 2, side: 'normal', mode: 'sampled' } as const;

export const thickenCommand: Command = {
  id: 'thicken', label: 'Thicken', icon: 'cad-shell', group: 'create', keywords: 'surface wall solid snapshot sheet',
  hint: THICKEN_HINT,
  available(ctx) {
    if (selectedSheetBody(ctx)) return OK;
    try { thickenSnapshot(ctx); return OK; }
    catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (ctx.direct?.length) return { ok: false, reason: msg };
      return NO_SHEET_OR_SURFACE;
    }
  },
  fields: ctx => (selectedSheetBody(ctx) ? THICKEN_SHEET_FIELDS : THICKEN_DIRECT_FIELDS),
  defaults: () => THICKEN_DEFAULTS,
  steps: ctx => {
    const sheet = selectedSheetBody(ctx);
    if (sheet) return [{ label: 'Target sheet', text: sheet.key, done: true }];
    return [{ label: 'Copied source', text: thickenSnapshot(ctx).name, done: true }];
  },
  handles: (ctx, values) => {
    const sheet = selectedSheetBody(ctx);
    if (sheet) {
      const pickedFace = ctx.selection.faces.length === 1 && ctx.bodies[ctx.selection.faces[0].body] === sheet
        ? sheet.mesh.faces[ctx.selection.faces[0].face]
        : sheet.mesh.faces.reduce<typeof sheet.mesh.faces[number] | undefined>((best, f) => (!best || f.area > best.area ? f : best), undefined);
      const { min, max } = sheet.mesh.bounds;
      const c: [number, number, number] = pickedFace
        ? [...pickedFace.centroid] as [number, number, number]
        : [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const rawN = pickedFace?.normal ?? [0, 0, 1];
      const nl = Math.hypot(rawN[0], rawN[1], rawN[2]);
      const sign = values.side === 'reverse' ? -1 : 1;
      const dir: [number, number, number] = nl > 1e-9
        ? [(rawN[0] / nl * sign) || 0, (rawN[1] / nl * sign) || 0, (rawN[2] / nl * sign) || 0]
        : [0, 0, sign];
      const t = Number(values.t) || 0;
      const both = values.side === 'both';
      const offset = both ? t / 2 : t;
      return [{ key: 't', at: [c[0] + dir[0] * offset, c[1] + dir[1] * offset, c[2] + dir[2] * offset], dir, min: 0.1, ...(both ? { scale: 2 } : {}) }];
    }
    try {
      const { surface } = thickenSnapshot(ctx);
      const rows = surface.controlPoints;
      if (!rows.length || !rows[0]?.length) return [];
      const uMid = Math.floor(rows.length / 2), vMid = Math.floor(rows[0].length / 2);
      const c = rows[uMid][vMid];
      const du = rows.length > 1 ? rows[Math.min(rows.length - 1, uMid + 1)][vMid].map((v, k) => v - rows[Math.max(0, uMid - 1)][vMid][k]) : [1, 0, 0];
      const dv = rows[0].length > 1 ? rows[uMid][Math.min(rows[0].length - 1, vMid + 1)].map((v, k) => v - rows[uMid][Math.max(0, vMid - 1)][k]) : [0, 1, 0];
      const nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
      const nl = Math.hypot(nx, ny, nz);
      const sign = values.side === 'reverse' ? -1 : 1;
      const dir: [number, number, number] = nl > 1e-9 ? [nx / nl * sign, ny / nl * sign, nz / nl * sign] : [0, 0, sign];
      const t = Number(values.t) || 0;
      return [{ key: 't', at: [c[0] + dir[0] * t, c[1] + dir[1] * t, c[2] + dir[2] * t], dir, min: 0.1 }];
    } catch { return []; }
  },
  build: (ctx, values) => {
    const sheet = selectedSheetBody(ctx);
    if (sheet) {
      const thickness = Number(values.t);
      const side = values.side === 'reverse' || values.side === 'both' ? values.side : undefined;
      return withNode(ctx.doc, {
        kind: 'thicken',
        name: sheet.key,
        parent: refOf(sheet),
        thickness,
        ...(side ? { side } : {}),
      });
    }
    return withNode(ctx.doc, thickenNode(thickenSnapshot(ctx), Number(values.t), String(values.side ?? 'normal'), String(values.mode ?? 'sampled')));
  },
};

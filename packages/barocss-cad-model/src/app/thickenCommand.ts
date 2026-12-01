import type { Command } from './commands';
import { withNode } from '../doc/graph';
import { thickenNode, thickenSnapshot } from '../engine/thicken';
import { THICKEN_HINT } from './thickenHint';

export const thickenCommand: Command = {
  id: 'thicken', label: 'Thicken', icon: 'cad-shell', group: 'create', keywords: 'surface wall solid snapshot',
  hint: THICKEN_HINT,
  available(ctx) {
    try { thickenSnapshot(ctx); return { ok: true }; }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
  },
  fields: () => [
    { key: 't', label: 'Thickness', kind: 'mm', min: 0, max: 10000 },
    { key: 'side', label: 'Side', kind: 'choice', options: [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }, { value: 'both', label: 'Both' }] },
    { key: 'mode', label: 'Geometry', kind: 'choice', options: [
      { value: 'sampled', label: 'Sampled' }, { value: 'exact-planar', label: 'Exact planar' }, { value: 'exact-cylinder', label: 'Exact cylinder' },
    ] },
  ],
  defaults: () => ({ t: 2, side: 'normal', mode: 'sampled' }),
  steps: ctx => [{ label: 'Copied source', text: thickenSnapshot(ctx).name, done: true }],
  handles: (ctx, values) => {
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
  build: (ctx, values) => withNode(ctx.doc, thickenNode(thickenSnapshot(ctx), Number(values.t), String(values.side ?? 'normal'), String(values.mode ?? 'sampled'))),
};

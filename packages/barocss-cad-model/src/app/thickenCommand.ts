import type { Command } from './commands';
import { withNode } from '../engine/doc';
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
  build: (ctx, values) => withNode(ctx.doc, thickenNode(thickenSnapshot(ctx), Number(values.t), String(values.side ?? 'normal'), String(values.mode ?? 'sampled'))),
};

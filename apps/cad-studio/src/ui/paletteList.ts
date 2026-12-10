// The command palette's list for a query (kept out of the component so it can be tested: D157's fix), ranked by
// ui/paletteRank.ts (O134): a command's own label before any keyword or id match, those available here first only
// within a rank.
import { commands as all, type Command, type Ctx } from '@barocss/cad-model/app/commands';
import { studioCommandAvailability } from '../app/starterCatalogs';
import { paletteOrder } from './paletteRank';

const AUTO_FINISH_SKETCH_LAUNCH = new Set(['extrude', 'thin-extrude', 'revolve', 'loft', 'sweep-curve', 'pipe']);
const PALETTE_OK = { ok: true as const };
const PALETTE_NO_SKETCH_TEXT = { ok: false as const, reason: 'Add sketch text first.' };

export function paletteList(
  q: string,
  ctx: Ctx,
  commands: readonly Command[] = all,
  autoFinishSketch?: { hasGeometry: boolean; hasText?: boolean },
): { c: Command; a: ReturnType<Command['available']> }[] {
  const av = new Map(commands.map(c => {
    const base = studioCommandAvailability(c, ctx);
    if (c.id === 'explode-text' && autoFinishSketch) {
      return [c, autoFinishSketch.hasText ? PALETTE_OK : PALETTE_NO_SKETCH_TEXT] as const;
    }
    if (base.ok || !autoFinishSketch || c.action === 'sketch' || c.id === 'sketch' || c.id === 'sketch3d') {
      return [c, base] as const;
    }
    if (AUTO_FINISH_SKETCH_LAUNCH.has(c.id)) {
      return [c, PALETTE_OK] as const;
    }
    return [c, base] as const;
  }));
  return paletteOrder(commands.map(c => ({ c, ok: av.get(c)!.ok })), q).map(({ c }) => ({ c, a: av.get(c)! }));
}

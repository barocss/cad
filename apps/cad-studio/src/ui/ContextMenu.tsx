import { commandIconName } from './commandIcons';
import { useMemo } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app/commands';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { contextualCommandPriority } from '../app/modelRail';
import { Icon, Kbd } from './atoms';

export interface MenuAction { label: string; icon: string; shortcut?: string; run(): void }

/** Right-click menu: commands that apply to what was clicked, then view actions. */
/** `commands`: list the commands that apply (default); off for menus of other things (a history step). */
/** (G12f: shadcn's DropdownMenu, anchored at the click — the arrow keys move through it, a click outside or Escape closes
 *  it. It stays inside the stage below the top bar and clear of the dock's strip or sheet: its height that room's, with its
 *  own scroll, flipped up only where there is more room above in the stage.) */
/** The stage's room for a menu, as Radix's collision boundary and padding: below the top bar, left of the dock's edge. */
function stageRoom() {
  if (typeof document === 'undefined') return { boundary: undefined, padding: 8 };
  const stage = document.querySelector<HTMLElement>('.stage'), bar = document.querySelector<HTMLElement>('.topbar');
  if (!stage) return { boundary: undefined, padding: 8 };
  const s = stage.getBoundingClientRect(), top = bar ? Math.max(0, bar.getBoundingClientRect().bottom - s.top) : 0;
  const dock = parseFloat(getComputedStyle(stage.closest<HTMLElement>('.studio') ?? stage).getPropertyValue('--dock-strip-w')) || 0;
  return { boundary: stage, padding: { top: top + 6, right: dock + 8, bottom: 8, left: 8 } };
}
/** Return commands that genuinely apply to the clicked selection, excluding standalone create generators. */
export function contextMenuCommands(ctx: Ctx): Command[] {
  const priority = contextualCommandPriority(ctx);
  const prioritySet = new Set(priority);
  const hasSelection = ctx.selection.faces.length > 0
    || ctx.selection.edges.length > 0
    || ctx.selection.bodies.length > 0
    || (ctx.selection.sketches?.length ?? 0) > 0
    || (ctx.selection.vertices?.length ?? 0) > 0
    || (ctx.direct?.length ?? 0) > 0;
  const emptyCtx: Ctx = {
    ...ctx,
    selection: { faces: [], edges: [], bodies: [], sketches: [], vertices: [] },
    direct: [],
  };
  return commands
    .filter(c => {
      if (c.id === 'measure' || c.place || !c.available(ctx).ok) return false;
      if (hasSelection && c.group === 'create' && !prioritySet.has(c.id) && c.available(emptyCtx).ok) return false;
      return true;
    })
    .sort((a, b) => {
      const ia = priority.indexOf(a.id);
      const ib = priority.indexOf(b.id);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
}

export function ContextMenu({ at, ctx, title, actions, onRun, onClose, commands: withCommands = true }: {
  at: { x: number; y: number }; ctx: Ctx; title: string; actions: MenuAction[]; onRun(c: Command): void; onClose(): void; commands?: boolean;
}) {
  // (Shapes and standalone generators are made from the ribbon/palette, not a face/edge right-click menu.)
  const usable = withCommands ? contextMenuCommands(ctx) : [];
  // (Measured as it opens, at each new click.)
  const room = useMemo(() => stageRoom(), [at]);
  return <DropdownMenu open modal={false} onOpenChange={open => { if (!open) onClose(); }}>
    <DropdownMenuTrigger asChild><span className="menu-anchor" style={{ left: at.x, top: at.y }} /></DropdownMenuTrigger>
    <DropdownMenuContent className="ctx-menu" aria-label={title} side="bottom" align="start" sideOffset={0} collisionBoundary={room.boundary} collisionPadding={room.padding}>
      <DropdownMenuLabel className="ctx-title">{title}</DropdownMenuLabel>
      {usable.map(c => (
        <DropdownMenuItem key={c.id} className="ctx-item" onSelect={() => onRun(c)}>
          <Icon name={commandIconName(c.id, c.icon)} small /><span>{c.label}</span><span className="grow" />{c.shortcut && <Kbd>{c.shortcut}</Kbd>}
        </DropdownMenuItem>))}
      {usable.length > 0 && <DropdownMenuSeparator className="ctx-sep" />}
      {actions.map(a => (
        <DropdownMenuItem key={a.label} className="ctx-item" onSelect={() => a.run()}>
          <Icon name={a.icon} small /><span>{a.label}</span><span className="grow" />{a.shortcut && <Kbd>{a.shortcut}</Kbd>}
        </DropdownMenuItem>))}
    </DropdownMenuContent>
  </DropdownMenu>;
}

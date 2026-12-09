import { memo } from 'react';
import type { Command, Ctx } from '@barocss/cad-model/app/commands';
import { ShapesStrip } from './ShapesStrip';
import { ToolIconButton } from '@/components/ui/tool-button';
import { classifyCommandPrereq, summarizeCommandHint } from '../app/commandPrereq';
import { studioCommandAvailability } from '../app/starterCatalogs';
import { Icon, Kbd } from './atoms';
import { commandIconName } from './commandIcons';

/**
 * A command's button on the rail or the shapes strip (R1c: memoised — the App's render went through every button and its
 * icon, 20 ms on a pick, G8). `reason` is why it is off ('' when it is not); a placing command's button drags.
 */
export const ToolButton = memo(function ToolButton({ c, ok, reason, on, showLabel, stacked, unlocked, displayLabel, showShortcut, focusHelp, helpText, onStart, onPointerDown, onDragStart, onDragEnd }: {
  c: Command; ok: boolean; reason: string; on: boolean;
  showLabel?: boolean;
  stacked?: boolean;
  unlocked?: boolean;
  displayLabel?: string;
  showShortcut?: boolean;
  focusHelp?: boolean;
  helpText?: string;
  onStart(c: Command, event: React.MouseEvent<HTMLButtonElement>): void;
  onPointerDown?(event: React.PointerEvent<HTMLButtonElement>): void;
  onDragStart(c: Command, e: React.DragEvent): void;
  onDragEnd(c: Command, e: React.DragEvent): void;
}) {
  const showText = showLabel || stacked;
  const prereq = !ok && reason ? classifyCommandPrereq(reason) : null;
  const desc = helpText ?? summarizeCommandHint(c.hint);
  const cta = prereq
    ? prereq.action === 'library'
      ? 'Click to open Library'
      : prereq.action === 'sketch'
        ? 'Click to pick target or start Sketch'
        : 'Click, then pick in viewport to auto-start'
    : '';
  const cls = stacked
    ? `model-command ribbon-tile${unlocked ? ' ribbon-tile-unlocked' : ''}`
    : showLabel
      ? 'model-command justify-start px-1.5'
      : undefined;
  return <ToolIconButton className={cls} state={on ? 'on' : ok ? 'idle' : 'off'} aria-label={c.label}
    data-tip={c.label} data-tip-key={c.shortcut ?? ''} data-tip-off={prereq ? prereq.reason : reason} data-tip-desc={desc}
    data-tip-prereq={prereq ? prereq.pill : undefined} data-tip-ready={ok ? '1' : undefined} data-tip-cta={cta || undefined}
    data-tip-focus={focusHelp || undefined}
    aria-disabled={focusHelp ? !ok : undefined} onClick={event => { if (!focusHelp || ok) onStart(c, event); }} onPointerDown={onPointerDown}
    {...(c.place && ok ? { draggable: true, onDragStart: (e: React.DragEvent) => onDragStart(c, e), onDragEnd: (e: React.DragEvent) => onDragEnd(c, e) } : {})}>
    <Icon name={commandIconName(c.id, c.icon)} />
    {showText && <span className="tool-btn-label">{displayLabel ?? c.label}</span>}
    {stacked && prereq && <span className="ribbon-prereq-badge" aria-hidden="true">{prereq.badge}</span>}
    {showShortcut && c.shortcut && <Kbd>{c.shortcut}</Kbd>}
  </ToolIconButton>;
});

/** A command's availability as its button shows it ('' when it is on). */
export interface CommandState { ok: boolean; reason: string }
interface ListProps {
  list: readonly Command[];
  /** One for each of list; `sig` says when any changed. */
  states: readonly CommandState[];
  sig: string;
  activeId: string | null;
  showLabel?: boolean;
  showShortcut?: boolean;
  onStart(c: Command, event: React.MouseEvent<HTMLButtonElement>): void;
  onDragStart(c: Command, e: React.DragEvent): void;
  onDragEnd(c: Command, e: React.DragEvent): void;
}
/** Two button lists' props alike: the same commands, availability (by its signature), active command and handlers. */
const sameList = (a: ListProps, b: ListProps) =>
  a.list === b.list && a.sig === b.sig && a.activeId === b.activeId && a.showLabel === b.showLabel && a.showShortcut === b.showShortcut && a.onStart === b.onStart && a.onDragStart === b.onDragStart && a.onDragEnd === b.onDragEnd;
function buttonsOf(p: ListProps) {
  return p.list.map((c, i) => <ToolButton key={c.id} c={c} ok={p.states[i].ok} reason={p.states[i].reason} on={p.activeId === c.id} showLabel={p.showLabel} showShortcut={p.showShortcut} onStart={p.onStart} onDragStart={p.onDragStart} onDragEnd={p.onDragEnd} />);
}
/**
 * A group of command buttons (R1c (2)): made again only when a command's availability or the active command changes — the
 * App renders in every frame of a joint played, an explode or a section drag, and made every button again each time.
 */
export const CommandButtons = memo(function CommandButtons(p: ListProps) { return <>{buttonsOf(p)}</>; }, sameList);
/** The shapes strip's buttons, made as CommandButtons is. */
export const CommandStrip = memo(function CommandStrip(p: ListProps) { return <ShapesStrip buttons={buttonsOf(p)} />; }, sameList);

/** The availability of each of a list of commands in a context, and its signature. */
export function commandStates(list: readonly Command[], ctx: Ctx): { states: CommandState[]; sig: string } {
  const states = list.map(c => { const a = studioCommandAvailability(c, ctx); return { ok: a.ok, reason: a.ok ? '' : a.reason }; });
  return { states, sig: states.map(s => (s.ok ? '1' : '0') + s.reason).join('\u0001') };
}

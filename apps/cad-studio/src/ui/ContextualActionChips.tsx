import type { MouseEvent } from 'react';
import type { Command, Ctx } from '@barocss/cad-model/app';
import { contextualActionChips } from '../app/modelRail';
import { Icon, Kbd } from './atoms';
import { commandIconName } from './commandIcons';

export interface ContextualActionChipsProps {
  ctx: Ctx;
  current: boolean;
  onStart(command: Command, event?: MouseEvent<HTMLButtonElement>): void;
  onStartSketch?(event: MouseEvent<HTMLButtonElement>): void;
}

/**
 * Floating Contextual Action Chips centered above the Feature History Bar (#934).
 * Surfaces immediate 1-click commands for the current face, edge, or 2-body selection.
 */
export function ContextualActionChips({ ctx, current, onStart, onStartSketch }: ContextualActionChipsProps) {
  const chips = contextualActionChips(ctx, current);
  if (!chips.length) return null;

  return (
    <div className="context-chips" role="toolbar" aria-label="Selection actions" data-contextual-chips>
      {chips.map(({ command, label }) => (
        <button
          key={command.id}
          type="button"
          className="context-chip"
          title={command.hint ?? command.label}
          onClick={event => {
            if (command.id === 'sketch' && onStartSketch) onStartSketch(event);
            else onStart(command, event);
          }}
        >
          <Icon name={commandIconName(command.id, command.icon)} small />
          <span>{label}</span>
          {command.shortcut && <Kbd>{command.shortcut}</Kbd>}
        </button>
      ))}
    </div>
  );
}

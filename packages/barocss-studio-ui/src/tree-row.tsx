import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

export interface TreeRowProps extends Omit<ComponentProps<'div'>, 'onSelect'> {
  label: ReactNode;
  meta?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  depth?: number;
  selected?: boolean;
  muted?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onSelect?: () => void;
}

/**
 * Shared hierarchical Outliner / Assembly Tree row with left Cobalt selection rail,
 * optional disclose caret, icon slot, muted hidden state, and trailing action controls.
 */
function TreeRow({
  label,
  meta,
  leading,
  actions,
  depth = 0,
  selected = false,
  muted = false,
  expandable = false,
  expanded = false,
  onToggleExpand,
  onSelect,
  className,
  style,
  ...props
}: TreeRowProps) {
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      aria-expanded={expandable ? expanded : undefined}
      data-slot="tree-row"
      data-selected={selected ? 'true' : undefined}
      data-muted={muted ? 'true' : undefined}
      style={{ paddingLeft: `${8 + depth * 14}px`, ...style }}
      className={cn(
        'group relative flex min-h-7 items-center gap-1.5 rounded-md border border-transparent pr-1.5 text-[12px] transition-colors',
        selected
          ? 'border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] text-foreground before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-[var(--studio-accent)]'
          : 'text-[var(--studio-ink-secondary)] hover:bg-accent hover:text-foreground',
        muted && 'opacity-55',
        className,
      )}
      {...props}
    >
      {expandable ? (
        <button
          type="button"
          aria-label={expanded ? 'Collapse' : 'Expand'}
          onClick={e => {
            e.stopPropagation();
            onToggleExpand?.();
          }}
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-transform hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className={cn('text-[10px] leading-none transition-transform', expanded && 'rotate-90')}
          >
            ▸
          </span>
        </button>
      ) : (
        <span aria-hidden="true" className="size-4 shrink-0" />
      )}
      {leading && <span className="inline-flex shrink-0 items-center text-muted-foreground">{leading}</span>}
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-1.5 border-0 bg-transparent py-1 text-left text-inherit outline-none focus-visible:underline"
      >
        <span className={cn('min-w-0 truncate', selected && 'font-medium text-foreground')}>{label}</span>
        {meta && <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{meta}</span>}
      </button>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </div>
  );
}

export { TreeRow };

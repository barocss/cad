import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

export interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title'> {
  icon?: ReactNode;
  title?: ReactNode;
  description: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}

/**
 * Dashed-border empty / guidance state card for CAD inspectors, outliners, and panels.
 */
function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      data-compact={compact ? 'true' : undefined}
      className={cn(
        'flex flex-col items-start gap-1.5 rounded-lg border border-dashed border-border/80 bg-[var(--studio-field)]/60 text-muted-foreground',
        compact ? 'px-2.5 py-2 text-[11.5px]' : 'px-3 py-2.5 text-[12px]',
        className,
      )}
      {...props}
    >
      {(icon || title) && (
        <div className="flex items-center gap-1.5 font-medium text-foreground/90">
          {icon}
          {title && <span>{title}</span>}
        </div>
      )}
      <div className="leading-[1.45]">{description}</div>
      {action && <div className="pt-0.5">{action}</div>}
    </div>
  );
}

export { EmptyState };

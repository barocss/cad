import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

export interface PanelCardProps extends ComponentProps<'div'> {
  /** `default` sits on `--studio-panel`; `inset` sits on recessed `--studio-field`. */
  variant?: 'default' | 'inset';
}

/**
 * Standard bordered surface container for CAD inspector sub-cards (e.g. 3MF options,
 * Send to Slicer, active Lab cards, and study setup blocks).
 */
function PanelCard({ variant = 'default', className, ...props }: PanelCardProps) {
  return (
    <div
      data-slot="panel-card"
      data-variant={variant}
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border/70 px-2.5 py-2',
        variant === 'inset' ? 'bg-[var(--studio-field)]' : 'bg-card',
        className,
      )}
      {...props}
    />
  );
}

export interface PanelHeaderProps extends Omit<ComponentProps<'div'>, 'title'> {
  title: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
}

/** Uppercase 11px CAD panel / card section header with optional status badge and trailing actions. */
function PanelHeader({ title, badge, actions, className, ...props }: PanelHeaderProps) {
  return (
    <div
      data-slot="panel-header"
      className={cn('flex items-center justify-between gap-2', className)}
      {...props}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        <span className="truncate">{title}</span>
        {badge}
      </span>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

export type StatusBannerTone = 'info' | 'ok' | 'warn' | 'danger';

const STATUS_BANNER_CLASS: Record<StatusBannerTone, string> = {
  info: 'border-border/70 bg-[var(--studio-field)] text-[var(--studio-ink-secondary)]',
  ok: 'border-[color-mix(in_srgb,var(--studio-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--studio-ok)_12%,transparent)] text-[var(--studio-ok)]',
  warn: 'border-[color-mix(in_srgb,var(--studio-warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--studio-warn)_12%,transparent)] text-[var(--studio-warn)]',
  danger: 'border-[color-mix(in_srgb,var(--studio-danger)_42%,transparent)] bg-[color-mix(in_srgb,var(--studio-danger)_12%,transparent)] text-[var(--studio-danger)]',
};

export interface StatusBannerProps extends ComponentProps<'div'> {
  tone?: StatusBannerTone;
}

/**
 * Semantic inline status / diagnostic banner (`info`, `ok`, `warn`, `danger`).
 * Automatically sets `role="alert"` for `danger` and `role="status"` otherwise unless overridden.
 */
function StatusBanner({ tone = 'info', role, className, ...props }: StatusBannerProps) {
  return (
    <div
      role={role ?? (tone === 'danger' ? 'alert' : 'status')}
      data-slot="status-banner"
      data-tone={tone}
      className={cn(
        'rounded-md border px-2 py-1.5 text-[11.5px] leading-snug break-words',
        STATUS_BANNER_CLASS[tone],
        className,
      )}
      {...props}
    />
  );
}

export { PanelCard, PanelHeader, StatusBanner };

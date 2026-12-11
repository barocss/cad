import type { ComponentProps } from 'react';
import { cn } from './utils';

export type StatusPillTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';

const PILL_TONE_CLASS: Record<StatusPillTone, string> = {
  neutral: 'border-border/70 bg-[var(--studio-field)] text-[var(--studio-ink-secondary)]',
  accent: 'border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] text-[var(--studio-accent-text)]',
  ok: 'border-[color-mix(in_srgb,var(--studio-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--studio-ok)_14%,transparent)] text-[var(--studio-ok)]',
  warn: 'border-[color-mix(in_srgb,var(--studio-warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--studio-warn)_14%,transparent)] text-[var(--studio-warn)]',
  danger: 'border-[color-mix(in_srgb,var(--studio-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--studio-danger)_14%,transparent)] text-[var(--studio-danger)]',
};

const DOT_TONE_CLASS: Record<StatusPillTone, string> = {
  neutral: 'bg-muted-foreground',
  accent: 'bg-[var(--studio-accent)]',
  ok: 'bg-[var(--studio-ok)]',
  warn: 'bg-[var(--studio-warn)]',
  danger: 'bg-[var(--studio-danger)]',
};

export interface StatusPillProps extends ComponentProps<'span'> {
  tone?: StatusPillTone;
  dot?: boolean;
  pulse?: boolean;
  mono?: boolean;
  size?: 'xs' | 'sm';
}

/**
 * Semantic status pill with optional live dot (`SETUP`, `PASS`, `NO PRINTER`, `NOT FOR PRODUCTION`, `Beta`).
 */
function StatusPill({
  tone = 'neutral',
  dot = false,
  pulse = false,
  mono = true,
  size = 'xs',
  className,
  children,
  ...props
}: StatusPillProps) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border font-semibold whitespace-nowrap leading-none',
        size === 'xs' ? 'h-5 px-2 text-[10.5px]' : 'h-6 px-2.5 text-[11px]',
        mono && 'font-mono',
        PILL_TONE_CLASS[tone],
        className,
      )}
      {...props}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', DOT_TONE_CLASS[tone], pulse && 'animate-pulse')}
        />
      )}
      {children}
    </span>
  );
}

export { StatusPill };

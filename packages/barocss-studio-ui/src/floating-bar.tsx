import type { ComponentProps } from 'react';
import { cn } from './utils';

export type FloatingBarTone = 'default' | 'ok' | 'warn' | 'danger';

const FLOATING_TONE_CLASS: Record<FloatingBarTone, string> = {
  default: 'border-border/80',
  ok: 'border-[color-mix(in_srgb,var(--studio-ok)_45%,transparent)]',
  warn: 'border-[color-mix(in_srgb,var(--studio-warn)_50%,transparent)]',
  danger: 'border-[color-mix(in_srgb,var(--studio-danger)_55%,transparent)]',
};

export interface FloatingBarProps extends ComponentProps<'div'> {
  tone?: FloatingBarTone;
  density?: 'compact' | 'default';
}

/**
 * Translucent viewport-anchored floating HUD / toolbar / review bar
 * (`--studio-panel-translucent` + `backdrop-blur-md` + `--studio-shadow-md`).
 */
function FloatingBar({
  tone = 'default',
  density = 'default',
  className,
  ...props
}: FloatingBarProps) {
  return (
    <div
      data-slot="floating-bar"
      data-tone={tone}
      data-density={density}
      className={cn(
        'flex items-center rounded-lg border bg-[var(--studio-panel-translucent)] text-foreground shadow-[var(--studio-shadow-md)] backdrop-blur-md',
        density === 'compact' ? 'gap-1.5 px-2 py-1 text-[11.5px]' : 'gap-2 px-3 py-1.5 text-[12px]',
        FLOATING_TONE_CLASS[tone],
        className,
      )}
      {...props}
    />
  );
}

export { FloatingBar };

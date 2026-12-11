import type { ComponentProps } from 'react';
import { cn } from './utils';

/** Compact keyboard shortcut keycap chip (`⌘K`, `⇧⌘K`, `⏎`) shared across studio apps. */
function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded border border-border/80 bg-[var(--studio-field)] px-1 font-mono text-[10px] leading-none font-medium text-muted-foreground select-none',
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };

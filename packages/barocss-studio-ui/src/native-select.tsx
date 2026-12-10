import type { ComponentProps } from 'react';
import { cn } from './utils';

function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="native-select"
      className={cn(
        'h-7 w-full min-w-0 truncate rounded-md border border-input bg-[var(--studio-field)] px-2 text-[12px] text-foreground transition-[border-color,box-shadow,background-color] duration-120 outline-none hover:border-[var(--studio-border-strong)] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-55',
        className,
      )}
      {...props}
    />
  );
}

export { NativeSelect };

import type { ComponentProps } from 'react';
import { cn } from './utils';

function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-7 min-w-0 rounded-md border border-input bg-[var(--studio-field)] px-2 py-0 text-[12px] text-foreground transition-[border-color,box-shadow,background-color] duration-120 outline-none hover:border-[var(--studio-border-strong)] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-55 placeholder:text-muted-foreground/85',
        className,
      )}
      {...props}
    />
  );
}

export { Input };

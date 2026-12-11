import type { ComponentProps } from 'react';
import { cn } from './utils';

export interface TextareaProps extends ComponentProps<'textarea'> {
  /** `default` for notes/prompts; `code` for WGSL/GLSL/script/CSV editing (`font-mono`). */
  variant?: 'default' | 'code';
}

function Textarea({ variant = 'default', className, ...props }: TextareaProps) {
  return (
    <textarea
      data-slot="textarea"
      data-variant={variant}
      className={cn(
        'flex min-h-[76px] w-full min-w-0 resize-y rounded-md border border-input bg-[var(--studio-field)] px-2.5 py-1.5 text-foreground placeholder:text-muted-foreground transition-[border-color,box-shadow,background-color] duration-120 outline-none hover:border-[var(--studio-border-strong)] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-55',
        variant === 'code' ? 'font-mono text-[11.5px] leading-[1.45]' : 'text-[12px] leading-[1.45]',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };

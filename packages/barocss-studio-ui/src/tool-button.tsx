import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const toolButtonVariants = cva(
  'tool inline-flex items-center justify-center rounded-md border border-transparent bg-transparent p-0 text-[color:var(--text-2)] cursor-pointer transition-[background-color,border-color,color] duration-120 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45',
  {
    variants: {
      state: {
        idle: '',
        on: 'on bg-primary text-primary-foreground hover:bg-[var(--studio-accent-hover)] hover:text-primary-foreground',
        off: 'off opacity-55',
      },
      size: { default: '', tiny: 'tiny' },
    },
    defaultVariants: { state: 'idle', size: 'default' },
  },
);

function ToolIconButton({
  className,
  state,
  size,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof toolButtonVariants>) {
  return (
    <button
      data-slot="tool-button"
      type="button"
      className={cn(toolButtonVariants({ state, size }), className)}
      {...props}
    />
  );
}

export { ToolIconButton, toolButtonVariants };

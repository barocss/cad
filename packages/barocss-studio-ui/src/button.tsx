import type { ComponentProps } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium leading-none transition-[background-color,border-color,color,box-shadow] duration-120 cursor-pointer disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-xs hover:bg-[var(--studio-accent-hover)] disabled:bg-secondary disabled:text-muted-foreground disabled:border-border disabled:opacity-75',
        secondary:
          'border-border bg-secondary text-secondary-foreground hover:bg-accent hover:border-[var(--studio-border-strong)]',
        outline:
          'border-border bg-[var(--studio-field)]/75 text-foreground hover:bg-accent hover:border-[var(--studio-border-strong)]',
        ghost:
          'bg-transparent text-foreground/90 hover:bg-accent hover:text-foreground',
        destructive:
          'bg-destructive text-white hover:bg-destructive/90',
      },
      size: {
        default: 'h-8 px-3 text-[12.5px]',
        sm: 'h-7 px-2.5 text-[12px]',
        xs: 'h-6 px-2 text-[11px]',
      },
      disabledEvents: {
        none: 'disabled:pointer-events-none',
        auto: 'disabled:pointer-events-auto',
      },
    },
    defaultVariants: { variant: 'outline', size: 'sm', disabledEvents: 'none' },
  },
);

function Button({
  className,
  variant,
  size,
  disabledEvents,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, disabledEvents }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };

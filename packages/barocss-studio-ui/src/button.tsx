import type { ComponentProps } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

// shadcn/ui's Button, sized for dense CAD panels (O16): `sm` a panel's small action, `xs` a row's own.
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border border-transparent font-medium leading-none transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
        outline: 'border-border bg-transparent hover:bg-accent hover:text-accent-foreground',
        ghost: 'bg-transparent hover:bg-accent hover:text-accent-foreground',
        destructive: 'bg-destructive text-white hover:bg-destructive/90',
      },
      size: { default: 'h-7 px-2.5 text-xs', sm: 'h-6 px-2 text-[11px]', xs: 'h-5 px-1.5 text-[10px]' },
      disabledEvents: { none: 'disabled:pointer-events-none', auto: 'disabled:pointer-events-auto' },
    },
    defaultVariants: { variant: 'outline', size: 'sm', disabledEvents: 'none' },
  },
);

function Button({ className, variant, size, disabledEvents, asChild = false, ...props }: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, disabledEvents }), className)} {...props} />;
}

export { Button, buttonVariants };

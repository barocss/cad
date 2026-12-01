import type { ComponentProps } from 'react';
import { Button as SharedButton, buttonVariants } from '@barocss/studio-ui/button';

function Button({ disabledEvents = 'auto', ...props }: ComponentProps<typeof SharedButton>) {
  return <SharedButton disabledEvents={disabledEvents} {...props} />;
}

export { Button, buttonVariants };

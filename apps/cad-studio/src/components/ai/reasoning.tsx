import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// The model's thinking in the chat, after shadcn's AI Reasoning (O17c + #1847):
// collapsed single-line header ("Thinking…"), expanding smoothly to show reasoning text.
function Reasoning({
  text,
  label = 'Thinking…',
  className,
  ...props
}: ComponentProps<'details'> & { text: string; label?: string }) {
  return (
    <details
      data-slot="reasoning"
      className={cn('chat-thinking', 'text-muted-foreground', className)}
      {...props}
    >
      <summary className="chat-thinking-summary cursor-pointer select-none">
        <span className="chat-thinking-chevron" aria-hidden="true">▸</span>
        <span>{label}</span>
      </summary>
      <div className="chat-thinking-body whitespace-pre-wrap">{text}</div>
    </details>
  );
}

export { Reasoning };

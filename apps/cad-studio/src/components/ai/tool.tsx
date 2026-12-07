import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

// One tool call in the chat, after shadcn's AI Tool (O17 + #1847): its name, status badge,
// and result summary in one scannable row, with structured input/output details when expanded.
function Tool({
  failed,
  running = false,
  label,
  summary,
  icon,
  className,
  children,
  ...props
}: ComponentProps<'details'> & {
  failed: boolean;
  running?: boolean;
  label: string;
  summary: string;
  icon: ReactNode;
}) {
  const state = running ? 'running' : failed ? 'error' : 'done';
  return (
    <details
      data-slot="tool"
      data-state={state}
      className={cn('chat-tool', failed && 'err', running && 'running', className)}
      {...props}
    >
      <summary>
        <span className="chat-tool-chevron" aria-hidden="true">▸</span>
        {icon}
        <span className="mono chat-tool-name">{label}</span>
        {summary && <span className="chat-sum">{summary}</span>}
        <span className={`chat-tool-badge ${state}`} aria-hidden="true">
          {running ? 'Running' : failed ? 'Error' : 'Done'}
        </span>
      </summary>
      {children && <div className="chat-tool-body">{children}</div>}
    </details>
  );
}

export { Tool };

import { Fragment, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

function formatInlineMarkdown(line: string, keyPrefix: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(line)) !== null) {
    if (match.index > last) tokens.push(line.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="ai-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="ai-inline-strong">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    last = match.index + token.length;
  }
  if (last < line.length) tokens.push(line.slice(last));
  return tokens;
}

function renderFormattedAssistantText(text: string): ReactNode {
  if (!text.includes('`') && !text.includes('**') && !text.includes('\n- ')) {
    return text;
  }
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const content = bullet ? (
      <span className="ai-md-bullet">
        <span className="ai-md-dot" aria-hidden="true">•</span>
        <span>{formatInlineMarkdown(bullet[1], `l${i}`)}</span>
      </span>
    ) : (
      formatInlineMarkdown(line, `l${i}`)
    );
    return (
      <Fragment key={i}>
        {content}
        {i < lines.length - 1 && !bullet ? '\n' : null}
      </Fragment>
    );
  });
}

// The chat's messages, after shadcn's AI Message (O17 + #1847): a row per part.
// Preserves `chat-msg` and role classes so studio CSS and existing selectors continue to work,
// while rendering crisp inline markdown (`code`, **bold**, bullets) for assistant responses.
function Message({
  from,
  className,
  children,
  ...props
}: ComponentProps<'div'> & { from: 'user' | 'assistant' | 'notice' }) {
  const rendered =
    from === 'assistant' && typeof children === 'string'
      ? renderFormattedAssistantText(children)
      : children;
  return (
    <div data-slot="message" data-role={from} className={cn('chat-msg', from, className)} {...props}>
      {rendered}
    </div>
  );
}

export { Message };

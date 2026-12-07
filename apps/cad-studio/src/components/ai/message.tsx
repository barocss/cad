import { Fragment, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

type TableAlign = 'left' | 'center' | 'right' | undefined;

const SAFE_URL_RE = /^(?:https?:\/\/|mailto:)/i;

function formatInlineMarkdown(line: string, keyPrefix: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  // Match order: inline code > link (with 1-level balanced parens) > bold > strikethrough > italic
  const re = /(`[^`]+`|\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*\s](?:[^*]*[^*\s])?)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(line)) !== null) {
    if (match.index > last) tokens.push(line.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code key={key} className="ai-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const href = match[3];
      if (SAFE_URL_RE.test(href)) {
        tokens.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="ai-md-link"
          >
            {match[2]}
          </a>,
        );
      } else {
        tokens.push(match[2]);
      }
    } else if (match[4] !== undefined) {
      tokens.push(
        <strong key={key} className="ai-inline-strong">
          {formatInlineMarkdown(match[4], `${key}-b`)}
        </strong>,
      );
    } else if (match[5] !== undefined) {
      tokens.push(
        <del key={key} className="ai-md-del">
          {formatInlineMarkdown(match[5], `${key}-s`)}
        </del>,
      );
    } else if (match[6] !== undefined) {
      tokens.push(
        <em key={key} className="ai-md-em">
          {formatInlineMarkdown(match[6], `${key}-i`)}
        </em>,
      );
    } else {
      tokens.push(token);
    }
    last = match.index + token.length;
  }
  if (last < line.length) tokens.push(line.slice(last));
  return tokens;
}

function splitTableRow(raw: string): string[] {
  let trimmed = raw.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return null;
  if (!/^\|?[\s:|-]+\|?$/.test(trimmed)) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    aligns.push(left && right ? 'center' : right ? 'right' : left ? 'left' : undefined);
  }
  return aligns;
}

function isTableStart(lines: readonly string[], index: number): TableAlign[] | null {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index];
  if (!headerLine.includes('|')) return null;
  const aligns = parseTableSeparator(lines[index + 1]);
  if (!aligns) return null;
  const headers = splitTableRow(headerLine);
  if (headers.length < 2 && !headerLine.trim().startsWith('|')) return null;
  return aligns;
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

/**
 * Full GitHub Flavored Markdown block + inline renderer for assistant messages.
 * Supports tables, fenced code blocks, headings, ordered/unordered/task lists,
 * blockquotes, horizontal rules, links, inline code, bold, italic, and strikethrough.
 */
export function renderMarkdownContent(text: string): ReactNode {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block (handles unclosed fences gracefully while streaming)
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1];
      const codeLines: string[] = [];
      const startKey = i;
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && /^```\s*$/.test(lines[i].trim())) i++;
      blocks.push(
        <div key={`code-${startKey}`} className="ai-md-codeblock">
          {lang && <div className="ai-md-code-lang">{lang}</div>}
          <pre className="ai-md-pre">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // 2. GFM Table
    const tableAligns = isTableStart(lines, i);
    if (tableAligns) {
      const startKey = i;
      const headers = splitTableRow(lines[i]);
      const colCount = Math.max(headers.length, tableAligns.length);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i];
        const rowTrim = rowLine.trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        if (parseTableSeparator(rowLine)) {
          i++;
          continue;
        }
        bodyRows.push(splitTableRow(rowLine));
        i++;
      }
      blocks.push(
        <div key={`tbl-${startKey}`} className="ai-md-table-wrap">
          <table className="ai-md-table">
            <thead>
              <tr>
                {Array.from({ length: colCount }, (_, colIdx) => (
                  <th
                    key={colIdx}
                    style={tableAligns[colIdx] ? { textAlign: tableAligns[colIdx] } : undefined}
                  >
                    {formatInlineMarkdown(headers[colIdx] ?? '', `th-${startKey}-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {bodyRows.length > 0 && (
              <tbody>
                {bodyRows.map((row, rowIdx) => (
                  <tr key={rowIdx}>
                    {Array.from({ length: colCount }, (_, colIdx) => (
                      <td
                        key={colIdx}
                        style={tableAligns[colIdx] ? { textAlign: tableAligns[colIdx] } : undefined}
                      >
                        {formatInlineMarkdown(row[colIdx] ?? '', `td-${startKey}-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>,
      );
      continue;
    }

    // 3. Heading (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = formatInlineMarkdown(headingMatch[2], `h-${i}`);
      const Tag = (`h${Math.min(level + 2, 6)}`) as 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(
        <Tag key={`h-${i}`} className={`ai-md-heading ai-md-h${level}`}>
          {content}
        </Tag>,
      );
      i++;
      continue;
    }

    // 4. Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="ai-md-hr" />);
      i++;
      continue;
    }

    // 5. Blockquote
    if (/^>\s?/.test(trimmed)) {
      const startKey = i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote key={`q-${startKey}`} className="ai-md-quote">
          {quoteLines.map((ql, qi) => (
            <Fragment key={qi}>
              {formatInlineMarkdown(ql, `q-${startKey}-${qi}`)}
              {qi < quoteLines.length - 1 ? <br /> : null}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // 6. Unordered / Task list
    if (/^\s*[-*+]\s+/.test(line)) {
      const startKey = i;
      const items: { text: string; checked?: boolean }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*[-*+]\s+(.*)$/);
        if (!m) break;
        const task = m[1].match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          items.push({ text: task[2], checked: task[1].toLowerCase() === 'x' });
        } else {
          items.push({ text: m[1] });
        }
        i++;
      }
      blocks.push(
        <ul key={`ul-${startKey}`} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx} className={item.checked !== undefined ? 'ai-md-task' : 'ai-md-bullet'}>
              {item.checked !== undefined && (
                <span className={'ai-md-check' + (item.checked ? ' checked' : '')} aria-hidden="true">
                  {item.checked ? '✓' : '○'}
                </span>
              )}
              <span>{formatInlineMarkdown(item.text, `ul-${startKey}-${idx}`)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // 7. Ordered list
    const olFirst = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (olFirst) {
      const startKey = i;
      const startNum = Number(olFirst[1]) || 1;
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ol key={`ol-${startKey}`} start={startNum} className="ai-md-list ordered">
          {items.map((item, idx) => (
            <li key={idx}>{formatInlineMarkdown(item, `ol-${startKey}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 8. Paragraph (collect consecutive non-block lines)
    const startKey = i;
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length === 0) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${startKey}`} className="ai-md-p">
        {paraLines.map((pl, pi) => (
          <Fragment key={pi}>
            {formatInlineMarkdown(pl, `p-${startKey}-${pi}`)}
            {pi < paraLines.length - 1 ? <br /> : null}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="ai-md">{blocks}</div>;
}

// The chat's messages, after shadcn's AI Message (O17 + #1847 + #1861): a row per part.
// Preserves `chat-msg` and role classes so studio CSS and existing selectors continue to work,
// while rendering full GFM Markdown (tables, code blocks, lists, headings, inline formatting) for assistant responses.
function Message({
  from,
  className,
  children,
  ...props
}: ComponentProps<'div'> & { from: 'user' | 'assistant' | 'notice' }) {
  const rendered =
    from === 'assistant' && typeof children === 'string'
      ? renderMarkdownContent(children)
      : children;
  return (
    <div data-slot="message" data-role={from} className={cn('chat-msg', from, className)} {...props}>
      {rendered}
    </div>
  );
}

export { Message };

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { Message, renderMarkdownContent } from '../src/components/ai/message.tsx';

test('#1861 Message renders GFM tables, headings, ordered lists, code blocks, quotes, and inline styles', () => {
  const md = [
    '## 엔진 부품별 색상',
    '',
    '1. 엔진 형상 전체를 **조립품 파트 `p1`**으로 복사합니다.',
    '2. 각 바디에 *맞춤 색상*과 ~~임시 재질~~을 적용합니다.',
    '',
    '| 부품 | 색 | 비고 |',
    '|---|---:|:---:|',
    '| 블록 | 짙은 회색 | `al6061` |',
    '| 헤드커버 | **레드** | OK |',
    '',
    '> 참고: 형상과 치수는 바뀌지 않습니다.',
    '',
    '```ts',
    'const color = "#c0392b";',
    '```',
    '',
    '- [x] 색상 지정 완료',
    '- [ ] 최종 검토 ([가이드](https://example.com))',
  ].join('\n');

  const html = renderToStaticMarkup(createElement(Message, { from: 'assistant' }, md));

  // Table rendered as real HTML table with alignments and cells
  assert.match(html, /<div class="ai-md-table-wrap"><table class="ai-md-table">/);
  assert.match(html, /<th>부품<\/th>/);
  assert.match(html, /<th style="text-align:right">색<\/th>/);
  assert.match(html, /<th style="text-align:center">비고<\/th>/);
  assert.match(html, /<td>블록<\/td>/);
  assert.match(html, /<code class="ai-inline-code">al6061<\/code>/);
  assert.match(html, /<strong class="ai-inline-strong">레드<\/strong>/);

  // Heading, ordered list, task list, blockquote, fenced code block, link
  assert.match(html, /<h4 class="ai-md-heading ai-md-h2">엔진 부품별 색상<\/h4>/);
  assert.match(html, /<ol start="1" class="ai-md-list ordered">/);
  assert.match(html, /<em class="ai-md-em">맞춤 색상<\/em>/);
  assert.match(html, /<del class="ai-md-del">임시 재질<\/del>/);
  assert.match(html, /<blockquote class="ai-md-quote">참고: 형상과 치수는 바뀌지 않습니다\.<\/blockquote>/);
  assert.match(html, /<div class="ai-md-code-lang">ts<\/div>/);
  assert.match(html, /<pre class="ai-md-pre"><code>const color = &quot;#c0392b&quot;;<\/code><\/pre>/);
  assert.match(html, /class="ai-md-check checked"/);
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer" class="ai-md-link">가이드<\/a>/);
});

test('#1861 Message leaves user messages as plain text and blocks unsafe link protocols', () => {
  const userHtml = renderToStaticMarkup(createElement(Message, { from: 'user' }, '| a | b |\n|---|---|'));
  assert.doesNotMatch(userHtml, /<table/);

  const xssHtml = renderToStaticMarkup(createElement('div', null, renderMarkdownContent('[click](javascript:alert(1))')));
  assert.doesNotMatch(xssHtml, /javascript:/);
  assert.match(xssHtml, />click</);
});

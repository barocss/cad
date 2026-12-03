import { parser } from '@lezer/markdown';

// Insert the deployment path at Markdown URL positions. Keep the source spelling
// of labels, titles, code examples and link destinations.
export function rebaseMarkdownLinks(markdown, basePrefix) {
  if (!basePrefix) return markdown;
  let result = '';
  let last = 0;
  parser.parse(markdown).iterate({
    enter({ name, from }) {
      if (name !== 'URL') return;
      const start = markdown[from] === '<' ? from + 1 : from;
      if (markdown[start] !== '/' || markdown[start + 1] === '/') return;
      result += markdown.slice(last, start) + basePrefix;
      last = start;
    },
  });
  return result + markdown.slice(last);
}

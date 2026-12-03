// Deterministically generates AI-Ready documentation indexes under docs/public/:
//   - llms.txt       (compact router & package index)
//   - llms-sdk.txt   (TypeScript / React CAD SDK quick reference + verified sample snippets)
//   - llms-mcp.txt   (132 MCP agent actions, autonomy levels, and refusal recovery rules)
//   - llms-full.txt  (consolidated clean public markdown corpus)
// Usage:
//   node scripts/generate-llms.mjs [--check] [--base /] [--out-dir <dir>]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rebaseMarkdownLinks } from './llms-links.mjs';
import { sidebar } from '../docs/.vitepress/sidebar.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const docsRoot = resolve(scriptDir, '../docs');
const outDirIdx = process.argv.indexOf('--out-dir');
const publicDir = outDirIdx >= 0 && process.argv[outDirIdx + 1]
  ? resolve(process.argv[outDirIdx + 1])
  : join(docsRoot, 'public');
const baseIdx = process.argv.indexOf('--base');
const rawBase = baseIdx >= 0 && process.argv[baseIdx + 1] ? process.argv[baseIdx + 1] : '/';
const basePrefix = !rawBase || rawBase.trim() === '/'
  ? ''
  : `/${rawBase.trim().replace(/^\/+|\/+$/g, '')}`;
const withSiteBase = route => (basePrefix ? `${basePrefix}${route}` : route);
const samplesDir = resolve(scriptDir, '../samples');

function fileOf(link) {
  const clean = link.split('#')[0];
  if (clean === '/') return join(docsRoot, 'index.md');
  const candidates = clean.endsWith('/')
    ? [join(docsRoot, clean, 'index.md')]
    : [join(docsRoot, `${clean}.md`), join(docsRoot, clean, 'index.md')];
  return candidates.find(existsSync) ?? null;
}

/** Flatten sidebar links (deduplicating hash-only entries). */
function collectEntries(items, section, out = [], seen = new Set()) {
  for (const item of items) {
    const group = section ?? item.text;
    if (item.link) {
      const route = item.link.split('#')[0];
      if (!seen.has(route)) {
        seen.add(route);
        const file = fileOf(route);
        if (file) out.push({ group, text: item.text, route, file });
      }
    }
    if (item.items) collectEntries(item.items, group, out, seen);
  }
  return out;
}

/** Strip frontmatter, Vue <script setup>, and expand VitePress <<< snippet inclusions cleanly. */
function cleanMarkdown(filePath) {
  let raw = readFileSync(filePath, 'utf8');
  raw = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  raw = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>\r?\n?/gi, '');
  raw = raw.replace(/<!--\s*@include:\s*([^\s]+)\s*-->/g, (_, rel) => {
    const target = resolve(dirname(filePath), rel);
    return existsSync(target) ? readFileSync(target, 'utf8').trim() : '';
  });
  raw = raw.replace(/^<<<\s+@\/\.\.\/samples\/([^\s#]+)(?:#([A-Za-z0-9_-]+))?.*$/gm, (_, sampleFile, region) => {
    const target = join(samplesDir, sampleFile);
    if (!existsSync(target)) return '';
    const src = readFileSync(target, 'utf8');
    if (!region) return '```js\n' + src.trim() + '\n```';
    const re = new RegExp(`//\\s*#region\\s+${region}\\b[\\s\\S]*?//\\s*#endregion\\s+${region}\\b`);
    const match = re.exec(src);
    if (!match) return '';
    const inner = match[0].split('\n').slice(1, -1).join('\n').trim();
    return '```js\n' + inner + '\n```';
  });
  raw = raw.replace(/<[A-Z][A-Za-z0-9]*\b[^>]*\/>/g, '');
  return rebaseMarkdownLinks(raw.replace(/\n{3,}/g, '\n\n').trim(), basePrefix);
}

function firstParagraph(md) {
  for (const block of md.split(/\n\n+/)) {
    const t = block.trim();
    if (!t || t.startsWith('#') || t.startsWith('!') || t.startsWith('|') || t.startsWith('```') || t.startsWith(':::')) continue;
    return t.replace(/\s+/g, ' ').slice(0, 200);
  }
  return '';
}

const entries = collectEntries(sidebar);
const byGroup = new Map();
for (const entry of entries) {
  if (!byGroup.has(entry.group)) byGroup.set(entry.group, []);
  byGroup.get(entry.group).push(entry);
}

// 1. /llms.txt — Compact AI router
const llmsLines = [
  '# BaroCSS CAD',
  '',
  '> The AI-Native Browser CAD — a pure-TypeScript B-rep & NURBS CAD Studio, AI Copilot with Cmd+K 3D Spatial Pin, Generative Variant Explorer, BaroCSS Review, WebGPU renderer, and structured MCP server. Zero WASM.',
  '',
  '## Quick AI Context Endpoints',
  `- [SDK Reference & Runnable Samples](${withSiteBase('/llms-sdk.txt')}): \`@barocss/cad\`, \`@barocss/cad-model\`, \`@barocss/cad-react/sdk\`, \`@barocss/gpu\`, \`@barocss/viewer\``,
  `- [MCP & Agent Tool Contract](${withSiteBase('/llms-mcp.txt')}): All 132 \`cad-mcp\` / \`cad-cli\` / WebMCP actions, autonomy levels (L1–L4), and refusal patterns`,
  `- [Full Documentation Corpus](${withSiteBase('/llms-full.txt')}): Consolidated public markdown documentation`,
  '',
  '## Interactive Browser Apps',
  `- [5-Workspace CAD Studio](${withSiteBase('/app/')}): Zero-install pure-TypeScript B-Rep CAD Studio + Quick-Fit mode`,
  `- [BaroCSS Review](${withSiteBase('/review/')}): Shareable 3D/2D \`.bcad\` pull-request reviewer with Before/After diffs and 2D HLR fallback`,
  '',
  '## 1-Command MCP Setup',
  '```bash',
  'claude mcp add barocss-cad -- node apps/cad-studio/scripts/cad-mcp.mjs --doc ./part.bcad',
  '```',
  '',
  '## Documentation Map',
  '',
];

for (const [group, list] of byGroup.entries()) {
  llmsLines.push(`### ${group}`);
  for (const e of list) {
    const desc = firstParagraph(cleanMarkdown(e.file));
    llmsLines.push(`- [${e.text}](${withSiteBase(e.route)})${desc ? `: ${desc}` : ''}`);
  }
  llmsLines.push('');
}

// 2. /llms-sdk.txt — TypeScript & React SDK context
const sdkGroups = new Set(['CAD', 'CAD Model', 'CAD React', 'GPU', 'Viewer', 'Physics']);
const sdkSections = [
  '# BaroCSS CAD — SDK & Developer Context',
  '',
  '> Pure-TypeScript B-rep CAD kernel, editable document model, React JSX/SDK components (`<CadViewport />`, `<CadDrawing />`), WebGPU renderer, and review SDK.',
  '',
];
for (const e of entries) {
  if (!sdkGroups.has(e.group) || e.route.startsWith('/how/')) continue;
  sdkSections.push(`---\n\n<!-- Route: ${e.route} -->\n\n${cleanMarkdown(e.file)}`);
}

// 3. /llms-mcp.txt — AI Agent & 132 MCP Actions + Refusal Overview
const mcpSections = [
  '# BaroCSS CAD — AI Agent & MCP Tool Contract',
  '',
  '> 132 structured CAD actions for `cad-mcp`, `cad-cli`, Browser AI Runner, and WebMCP, plus autonomy guardrails (L1–L4) and typed refusal codes.',
  '',
];
for (const e of entries) {
  if (e.group !== 'AI agent' && e.route !== '/reference/refusals') continue;
  mcpSections.push(`---\n\n<!-- Route: ${e.route} -->\n\n${cleanMarkdown(e.file)}`);
}

// 4. /llms-full.txt — Complete clean public corpus (excluding deep algorithm visualizers & physics archive to keep signal crisp)
const fullSections = [
  '# BaroCSS CAD — Complete Public Documentation',
  '',
  '> Generated deterministically from `apps/library-docs/docs/`. For kernel algorithm deep dives see `/how/`.',
  '',
];
for (const e of entries) {
  if (e.route === '/' || e.route.startsWith('/how/') || e.route === '/reference/physics-verification') continue;
  fullSections.push(`---\n\n<!-- Group: ${e.group} | Route: ${e.route} -->\n\n${cleanMarkdown(e.file)}`);
}

const outputs = new Map([
  ['llms.txt', llmsLines.join('\n').trim() + '\n'],
  ['llms-sdk.txt', sdkSections.join('\n\n').trim() + '\n'],
  ['llms-mcp.txt', mcpSections.join('\n\n').trim() + '\n'],
  ['llms-full.txt', fullSections.join('\n\n').trim() + '\n'],
]);

const checkOnly = process.argv.includes('--check');
const stale = [];

if (!checkOnly) mkdirSync(publicDir, { recursive: true });

for (const [name, content] of outputs.entries()) {
  const target = join(publicDir, name);
  if (checkOnly) {
    let existing = '';
    try { existing = readFileSync(target, 'utf8'); } catch { /* missing */ }
    if (existing !== content) stale.push(`docs/public/${name}`);
  } else {
    writeFileSync(target, content, 'utf8');
  }
}

if (checkOnly) {
  if (stale.length) {
    console.error(`AI-ready llms files differ from docs sources (${stale.join(', ')}): run node scripts/generate-llms.mjs`);
    process.exit(1);
  }
} else {
  const summary = Object.fromEntries([...outputs.entries()].map(([k, v]) => [k, `${Math.round(Buffer.byteLength(v) / 1024)} KB`]));
  console.log(JSON.stringify({ generated: summary }));
}
